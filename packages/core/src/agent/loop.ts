import { randomUUID } from 'node:crypto';
import { sha256 } from '../security/hash.js';
import type { AgentRun, ConfigPathCandidate, GameInstallation } from '../types.js';
import type { DiscoveryRoots } from '../discovery/config-paths.js';
import type {
  AgentBudget,
  ChatMessage,
  ChatProvider,
  Hypothesis,
  WebPort,
} from './types.js';
import { DEFAULT_AGENT_BUDGET } from './types.js';
import { buildUserPrompt, SYSTEM_PROMPT } from './prompt.js';
import { executeTool, TOOL_SCHEMAS, type AgentToolContext } from './tools.js';

export interface RunAgentInput {
  game: GameInstallation;
  roots: DiscoveryRoots;
  localCandidates: ConfigPathCandidate[];
  knownKeys: string[];
  whitelistSummary: string;
  provider: ChatProvider;
  web: WebPort | null;
  runId?: string;
  budget?: Partial<AgentBudget>;
  now?: () => Date;
  signal?: AbortSignal;
  /** Require at least one search and one fetch before submitting. */
  webFirst?: boolean;
}

export interface RunAgentResult {
  run: AgentRun;
  hypotheses: Hypothesis[];
}

function summarizeArgs(name: string, args: Record<string, unknown>): string {
  if (name === 'web_search') return String(args.query ?? '').slice(0, 200);
  if (name === 'web_fetch') return String(args.url ?? '').slice(0, 300);
  if (name === 'glob') return String(args.pattern ?? '').slice(0, 120);
  if (typeof args.path === 'string') return args.path.slice(0, 300);
  if (name === 'submit_hypotheses') {
    const list = Array.isArray(args.hypotheses) ? args.hypotheses.length : 0;
    return `${list} 个假设`;
  }
  return name;
}

function parseHypotheses(args: Record<string, unknown>): Hypothesis[] {
  const raw = Array.isArray(args.hypotheses) ? args.hypotheses : [];
  const out: Hypothesis[] = [];
  for (const entry of raw.slice(0, 8)) {
    if (entry === null || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const pathValue = typeof record.path === 'string' ? record.path.trim() : null;
    const templateValue = typeof record.template === 'string' ? record.template.trim() : null;
    if (!pathValue && !templateValue) continue;
    const confidenceRaw = typeof record.confidence === 'number' ? record.confidence : 0.5;
    out.push({
      path: pathValue,
      template: templateValue,
      rationale: typeof record.rationale === 'string' ? record.rationale.slice(0, 500) : '',
      confidence: Math.max(0, Math.min(1, confidenceRaw)),
    });
  }
  return out;
}

/**
 * Run the bounded discovery loop.
 *
 * The loop owns all budget checks and audit records; a provider failure is
 * reported as a failed run instead of throwing, so the caller can fall back to
 * local-only discovery.
 */
export async function runConfigDiscoveryAgent(input: RunAgentInput): Promise<RunAgentResult> {
  const now = input.now ?? (() => new Date());
  const budget: AgentBudget = { ...DEFAULT_AGENT_BUDGET, ...input.budget };
  const runId = input.runId ?? `run-${randomUUID()}`;
  const startedAt = now().toISOString();
  const deadline = now().getTime() + budget.timeoutMs;

  const counters = { searches: 0, fetches: 0 };
  const context: AgentToolContext = {
    game: input.game,
    roots: input.roots,
    web: input.web,
    knownKeys: input.knownKeys,
    whitelistSummary: input.whitelistSummary,
    budget,
    counters,
    signal: input.signal,
  };

  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: buildUserPrompt({
        game: input.game,
        roots: input.roots.roots,
        localCandidates: input.localCandidates,
        whitelistSummary: input.whitelistSummary,
        webFirst: input.webFirst === true,
      }),
    },
  ];

  const run: AgentRun = {
    id: runId,
    gameId: input.game.id,
    provider: input.provider.id,
    model: input.provider.model,
    startedAt,
    finishedAt: startedAt,
    steps: [],
    queries: [],
    fetches: [],
    verdict: 'not-found',
    degraded: false,
    tokens: { input: 0, output: 0 },
    error: null,
  };

  let hypotheses: Hypothesis[] = [];
  let nudges = 0;

  try {
    for (let step = 0; step < budget.maxSteps; step += 1) {
      if (now().getTime() > deadline) {
        run.error = 'Agent 运行超时。';
        break;
      }

      const completion = await input.provider.complete({
        messages,
        tools: TOOL_SCHEMAS,
        signal: input.signal,
        maxTokens: budget.maxOutputTokens,
      });

      if (completion.usage) {
        run.tokens = {
          input: (run.tokens?.input ?? 0) + completion.usage.input,
          output: (run.tokens?.output ?? 0) + completion.usage.output,
        };
      }

      run.steps.push({
        tool: 'llm',
        ok: true,
        input: `step ${step + 1}`,
        digest: sha256(completion.content ?? ''),
      });

      if (completion.toolCalls.length === 0) {
        messages.push({ role: 'assistant', content: completion.content ?? '' });
        nudges += 1;
        if (nudges > 1) {
          run.error = '模型没有调用 submit_hypotheses，已停止。';
          break;
        }
        messages.push({
          role: 'user',
          content: '请调用 submit_hypotheses 提交结论；没有把握就提交空数组。',
        });
        continue;
      }

      messages.push({
        role: 'assistant',
        content: completion.content ?? '',
        toolCalls: completion.toolCalls,
      });

      let submitted = false;
      for (const call of completion.toolCalls) {
        if (call.name === 'submit_hypotheses') {
          hypotheses = parseHypotheses(call.arguments);
          submitted = true;
          run.steps.push({
            tool: 'submit_hypotheses',
            ok: true,
            input: summarizeArgs(call.name, call.arguments),
            digest: sha256(JSON.stringify(call.arguments)),
          });
          messages.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: call.name,
            content: '已提交结论。',
          });
          break;
        }

        if (call.name === 'web_search') {
          const query = String(call.arguments.query ?? '').trim();
          if (query !== '') run.queries.push(query.slice(0, 200));
        }
        if (call.name === 'web_fetch') {
          const url = String(call.arguments.url ?? '').trim();
          if (url !== '') run.fetches.push({ url: url.slice(0, 500), status: 0 });
        }

        const execution = await executeTool(call.name, call.arguments, context);
        run.steps.push({
          tool: call.name,
          ok: execution.ok,
          input: summarizeArgs(call.name, call.arguments),
          digest: execution.digest,
        });
        messages.push({
          role: 'tool',
          toolCallId: call.id,
          toolName: call.name,
          content: execution.text,
        });
      }

      if (submitted) break;

      if (step === budget.maxSteps - 1) {
        run.error = '达到最大步数，未提交结论。';
      }
    }
  } catch (error) {
    run.error = (error as Error).message;
    run.degraded = true;
    run.verdict = 'failed';
    run.finishedAt = now().toISOString();
    return { run, hypotheses: [] };
  }

  run.finishedAt = now().toISOString();
  if (run.verdict !== 'failed') {
    run.verdict = hypotheses.length === 0 ? 'not-found' : 'found';
  }
  return { run, hypotheses };
}
