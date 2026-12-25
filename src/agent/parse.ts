/**
 * Assistant-reply parser for the manual tool-call protocol: the AI is asked to
 * emit fenced ```json blocks of `{ "tool": …, "input": … }` (single object or
 * array). This extracts those into `AgentToolCall`s and returns the remaining
 * prose. JSON blocks that don't parse or don't carry a `tool` key are treated
 * as prose (the AI may legitimately show the user JSON). Pure + unit-tested;
 * the API transport (M-API) bypasses this and delivers structured tool_use.
 */
import type { AgentToolCall } from './types';

export interface ParsedReply {
  /** The reply with tool-call blocks removed (whitespace-collapsed at seams). */
  text: string;
  toolCalls: AgentToolCall[];
}

const FENCED_JSON = /```json\s*\n([\s\S]*?)```/g;

let callCounter = 0;
const nextCallId = (): string => `call-${++callCounter}`;

/** True when a parsed JSON value has the tool-call shape. */
const isToolCallShape = (v: unknown): v is { tool: string; input?: Record<string, unknown> } =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  typeof (v as { tool?: unknown }).tool === 'string';

/** Convert one parsed JSON payload into tool calls, or null if not tool-shaped. */
const toToolCalls = (payload: unknown): AgentToolCall[] | null => {
  const items = Array.isArray(payload) ? payload : [payload];
  if (items.length === 0 || !items.every(isToolCallShape)) return null;
  return items.map((item) => ({
    id: nextCallId(),
    tool: item.tool,
    input: (item.input ?? {}) as Record<string, unknown>,
  }));
};

/** Extract prose + tool calls from a raw assistant reply. */
export const parseAssistantReply = (reply: string): ParsedReply => {
  const toolCalls: AgentToolCall[] = [];
  const text = reply
    .replace(FENCED_JSON, (block, body: string) => {
      try {
        const calls = toToolCalls(JSON.parse(body));
        if (calls) {
          toolCalls.push(...calls);
          return '';
        }
      } catch {
        // Malformed JSON — keep the block as prose.
      }
      return block;
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, toolCalls };
};
