/**
 * The transport-agnostic agent loop: send prompt → parse reply → execute tool
 * calls → repeat, until a turn arrives with no tool calls (task done) or the
 * turn budget runs out. The loop owns no state — the caller (the `agent` store
 * slice) supplies message access + tool execution through callbacks, so the
 * same loop drives the manual transport today and the API transport later.
 */
import type { AgentMessage, AgentToolCall, AgentToolResult } from './types';
import type { AgentTransport } from './transport';
import { TransportCancelled } from './transport';
import { parseAssistantReply } from './parse';

/** Hard stop so a confused AI can't ping-pong tool calls forever. */
export const MAX_AGENT_TURNS = 25;

export interface AgentLoopHooks {
  /** Current conversation (rebuilt each turn so tool results are included). */
  buildPrompt: () => string;
  /** Append the parsed assistant turn to the conversation. */
  onAssistant: (msg: Extract<AgentMessage, { role: 'assistant' }>) => void;
  /** Execute the turn's tool calls in order; return their results. */
  executeTools: (calls: AgentToolCall[]) => AgentToolResult[];
  /** Append the tool-result turn to the conversation. */
  onResults: (results: AgentToolResult[]) => void;
}

export type AgentLoopOutcome = 'done' | 'cancelled' | 'max-turns';

/**
 * Run turns until the assistant stops calling tools. Cancellation surfaces as
 * a normal outcome (the transport rejects with `TransportCancelled`); any
 * other transport failure propagates to the caller.
 */
export const runAgentLoop = async (
  transport: AgentTransport,
  hooks: AgentLoopHooks,
  maxTurns: number = MAX_AGENT_TURNS,
): Promise<AgentLoopOutcome> => {
  for (let turn = 0; turn < maxTurns; turn++) {
    let reply: string;
    try {
      reply = await transport.send(hooks.buildPrompt());
    } catch (err) {
      if (err instanceof TransportCancelled) return 'cancelled';
      throw err;
    }
    const { text, toolCalls } = parseAssistantReply(reply);
    hooks.onAssistant({ role: 'assistant', text, toolCalls });
    if (toolCalls.length === 0) return 'done';
    hooks.onResults(hooks.executeTools(toolCalls));
  }
  return 'max-turns';
};
