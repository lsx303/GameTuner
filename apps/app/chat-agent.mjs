/**
 * Project-owned chat agent (route 2A).
 *
 * No DSH process: the loop, tool execution, approval gate and history all run
 * inside the desktop app server. The model is an OpenAI-compatible endpoint.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createToolDefinitions } from '../../packages/dsh-bundle/index.js';

const APPROVAL_TOOLS = new Set(['game_apply_patch', 'game_restore_backup']);
const MAX_STEPS = 8;

const SYSTEM_PROMPT = `你是“画质助手”的 AI 助手，运行在 Windows 上的一款单机游戏画质配置工具里。

你能调用游戏工具来：扫描游戏、识别配置、读取设置、分析硬件、生成推荐、自动查找配置路径、
学习游戏自己写入的画质键、试运行并验证。所有写操作都需要用户在界面里批准。

规则：
1. 先读后写。修改前先扫描/读取/预览，把变化说清楚。
2. 不要预测具体 FPS；没有基准数据时只描述“可能降低/提高负载”。
3. 未学习的键会被工具拒绝，不要绕过；引导用户先在游戏里改一次设置以学习。
4. 游戏运行中不要写入；先让用户退出游戏。
5. 回答用中文，简洁，先给结论再给步骤。
6. 工具返回 JSON；失败时如实告诉用户原因，不要编造成功。`;

function toolSchema(definition) {
  return {
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters,
  };
}

function needsApproval(name, args) {
  if (APPROVAL_TOOLS.has(name)) return true;
  return name === 'game_trial' && args && args.action === 'apply';
}

export class LocalChatAgent {
  constructor(options) {
    this.service = options.service;
    this.provider = options.provider;
    this.model = options.model;
    this.onEntry = options.onEntry;
    this.historyPath = options.historyPath;
    this.messages = [];
    this.pending = new Map();
    this.busy = false;
  }

  async load() {
    try {
      const raw = await fs.readFile(this.historyPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) this.messages = parsed;
    } catch {
      this.messages = [];
    }
  }

  async save() {
    try {
      await fs.mkdir(path.dirname(this.historyPath), { recursive: true });
      const temp = `${this.historyPath}.tmp`;
      await fs.writeFile(temp, JSON.stringify(this.messages, null, 2), 'utf8');
      await fs.rename(temp, this.historyPath);
    } catch {
      /* history is best-effort */
    }
  }

  reset() {
    this.messages = [];
    void this.save();
  }

  get ready() {
    return this.provider !== null;
  }

  async send(text) {
    if (!this.provider) throw new Error('未配置模型 Key。');
    if (this.busy) throw new Error('上一条消息还在处理中。');
    this.busy = true;
    const historyPath = this.historyPath;

    try {
      if (this.messages.length === 0) {
        this.messages.push({ role: 'system', content: SYSTEM_PROMPT });
      }
      this.messages.push({ role: 'user', content: text });
      this.onEntry({ kind: 'user', text });
      this.onEntry({ kind: 'status', status: 'running' });

      const definitions = createToolDefinitions(this.service);
      const tools = definitions.map(toolSchema);

      for (let step = 0; step < MAX_STEPS; step += 1) {
        const completion = await this.provider.complete({
          messages: this.messages,
          tools,
          maxTokens: 2000,
        });

        const blocks = [];
        if (completion.content) blocks.push({ type: 'text', text: completion.content });
        for (const call of completion.toolCalls) {
          blocks.push({ type: 'tool-call', name: call.name, arguments: call.arguments });
        }
        if (blocks.length > 0) this.onEntry({ kind: 'assistant', blocks });

        this.messages.push({
          role: 'assistant',
          content: completion.content ?? '',
          ...(completion.toolCalls.length > 0 ? { toolCalls: completion.toolCalls } : {}),
        });

        if (completion.toolCalls.length === 0) break;

        for (const call of completion.toolCalls) {
          const definition = definitions.find((entry) => entry.name === call.name);
          let result;
          if (!definition) {
            result = `未知工具：${call.name}`;
          } else if (needsApproval(call.name, call.arguments)) {
            const outcome = await this.requestApproval(call);
            if (outcome !== 'allowed-once') {
              result = '用户拒绝了此操作，未执行。';
            } else {
              try {
                result = await definition.execute(call.arguments);
              } catch (error) {
                result = `工具执行失败：${error.message}`;
              }
            }
          } else {
            try {
              result = await definition.execute(call.arguments);
            } catch (error) {
              result = `工具执行失败：${error.message}`;
            }
          }

          const textResult = typeof result === 'string' ? result : JSON.stringify(result);
          this.messages.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: call.name,
            content: textResult,
          });
          this.onEntry({
            kind: 'tool-event',
            eventType: 'tool/result',
            summary: `${call.name}: ${textResult.slice(0, 600)}`,
          });
        }

        if (step === MAX_STEPS - 1) {
          this.onEntry({ kind: 'notice', text: '达到单轮工具调用上限，已停止。' });
        }
      }
    } finally {
      this.busy = false;
      this.onEntry({ kind: 'status', status: 'idle' });
      this.onEntry({ kind: 'turn-end', reason: 'completed' });
      void this.save();
    }
  }

  requestApproval(call) {
    const id = `appr-${randomUUID()}`;
    this.onEntry({
      kind: 'approval',
      approvalId: id,
      toolName: call.name,
      reason: `${call.name} 会修改本机游戏配置文件`,
    });
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      setTimeout(() => {
        if (this.pending.delete(id)) {
          this.onEntry({ kind: 'approval-resolved', approvalId: id, outcome: 'rejected' });
          resolve('rejected');
        }
      }, 300_000).unref();
    });
  }

  answerApproval(id, outcome) {
    const resolve = this.pending.get(id);
    if (!resolve) return false;
    this.pending.delete(id);
    this.onEntry({ kind: 'approval-resolved', approvalId: id, outcome });
    resolve(outcome);
    return true;
  }
}
