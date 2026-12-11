/** Provider-neutral vocabulary for the configuration-discovery agent. */

export interface ChatToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /** Set on assistant messages that request tools. */
  toolCalls?: ChatToolCall[];
  /** Set on tool result messages. */
  toolCallId?: string;
  toolName?: string;
}

export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ChatCompletion {
  content: string | null;
  toolCalls: ChatToolCall[];
  usage?: { input: number; output: number };
}

export interface ChatProvider {
  readonly id: string;
  readonly model: string;
  complete(request: {
    messages: ChatMessage[];
    tools: ToolSchema[];
    signal?: AbortSignal;
    maxTokens?: number;
  }): Promise<ChatCompletion>;
}

export interface WebSearchHit {
  title: string;
  url: string;
  snippet: string;
}

/** Search and fetch port. DSH supplies one in-app; the CLI can supply its own. */
export interface WebPort {
  search(query: string, maxResults: number): Promise<WebSearchHit[]>;
  fetch(url: string): Promise<{ status: number; url: string; text: string }>;
}

export interface AgentBudget {
  maxSteps: number;
  maxSearches: number;
  maxFetches: number;
  timeoutMs: number;
  maxOutputTokens: number;
  /** Characters of a fetched page handed to the model (the digest covers more). */
  maxFetchChars: number;
}

export const DEFAULT_AGENT_BUDGET: AgentBudget = {
  maxSteps: 12,
  maxSearches: 3,
  maxFetches: 6,
  timeoutMs: 60_000,
  maxOutputTokens: 1200,
  maxFetchChars: 8000,
};

export interface Hypothesis {
  path: string | null;
  template: string | null;
  rationale: string;
  confidence: number;
}
