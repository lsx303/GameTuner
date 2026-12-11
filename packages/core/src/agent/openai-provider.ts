/**
 * OpenAI-compatible chat completion provider.
 *
 * The agent owns this client; it never imports a vendor SDK. Only the subset
 * the loop needs is implemented: tool definitions, assistant tool calls, and
 * token usage.
 */
import type {
  ChatCompletion,
  ChatMessage,
  ChatProvider,
  ChatToolCall,
  ToolSchema,
} from './types.js';

export interface OpenAIProviderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Per-request timeout; the caller's signal also aborts the fetch. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface OpenAIChoice {
  message?: {
    content?: string | null;
    tool_calls?: Array<{
      id?: string;
      type?: string;
      function?: { name?: string; arguments?: string };
    }>;
  };
  finish_reason?: string;
}

interface OpenAIResponse {
  choices?: OpenAIChoice[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string };
}

function toWireMessage(message: ChatMessage): Record<string, unknown> {
  if (message.role === 'tool') {
    return {
      role: 'tool',
      tool_call_id: message.toolCallId,
      content: message.content,
    };
  }
  if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
    return {
      role: 'assistant',
      content: message.content === '' ? null : message.content,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: 'function',
        function: {
          name: call.name,
          arguments: JSON.stringify(call.arguments),
        },
      })),
    };
  }
  return { role: message.role, content: message.content };
}

function parseArguments(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed !== null && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export class OpenAICompatibleProvider implements ChatProvider {
  readonly id = 'openai-compatible';
  readonly model: string;

  private readonly config: OpenAIProviderConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(config: OpenAIProviderConfig) {
    if (!config.apiKey) throw new Error('缺少模型 API Key。');
    if (!config.baseUrl) throw new Error('缺少模型 baseURL。');
    this.config = config;
    this.model = config.model;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  async complete(request: {
    messages: ChatMessage[];
    tools: ToolSchema[];
    signal?: AbortSignal;
    maxTokens?: number;
  }): Promise<ChatCompletion> {
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(new Error('模型调用超时。')),
      this.config.timeoutMs ?? 45_000,
    );
    const onAbort = (): void => controller.abort(request.signal?.reason);
    request.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const response = await this.fetchImpl(`${this.config.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          messages: request.messages.map(toWireMessage),
          tools: request.tools.map((tool) => ({
            type: 'function',
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.parameters,
            },
          })),
          tool_choice: 'auto',
          max_tokens: request.maxTokens ?? 1200,
          temperature: 0.2,
        }),
        signal: controller.signal,
      });

      const text = await response.text();
      let payload: OpenAIResponse;
      try {
        payload = JSON.parse(text) as OpenAIResponse;
      } catch {
        throw new Error(`模型响应不是 JSON（HTTP ${response.status}）。`);
      }
      if (!response.ok) {
        const message = payload.error?.message ?? text.slice(0, 200);
        throw new Error(`模型调用失败 HTTP ${response.status}：${message}`);
      }

      const choice = payload.choices?.[0];
      if (!choice) throw new Error('模型响应缺少 choices。');

      const toolCalls: ChatToolCall[] = [];
      for (const call of choice.message?.tool_calls ?? []) {
        const name = call.function?.name;
        if (!name) continue;
        toolCalls.push({
          id: call.id ?? `call-${toolCalls.length + 1}`,
          name,
          arguments: parseArguments(call.function?.arguments),
        });
      }

      return {
        content: choice.message?.content ?? null,
        toolCalls,
        usage: payload.usage
          ? {
              input: payload.usage.prompt_tokens ?? 0,
              output: payload.usage.completion_tokens ?? 0,
            }
          : undefined,
      };
    } finally {
      clearTimeout(timeout);
      request.signal?.removeEventListener('abort', onAbort);
    }
  }
}

/** Build a provider from environment variables, or null when not configured. */
export function createProviderFromEnv(env: NodeJS.ProcessEnv = process.env): ChatProvider | null {
  const apiKey = env.GAME_TUNER_LLM_API_KEY ?? env.DEEPSEEK_API_KEY ?? '';
  if (apiKey.trim() === '') return null;
  const baseUrl = env.GAME_TUNER_LLM_BASE_URL ?? 'https://api.deepseek.com/v1';
  const model = env.GAME_TUNER_LLM_MODEL ?? 'deepseek-chat';
  return new OpenAICompatibleProvider({ baseUrl, apiKey, model });
}
