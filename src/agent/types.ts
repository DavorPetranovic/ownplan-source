/**
 * AI harness (M0) — shared agent types. The agent is a conversation loop that
 * lets an AI work the model through a **headless tool layer** (JSON tool calls
 * dispatched against the store, every edit an ordinary undoable `commit()`).
 * Transport is abstracted (`transport.ts`): v1 is a zero-cost **manual
 * transport** (copy the prompt out to any AI chat, paste the reply back); a
 * direct LLM API transport slots in later behind the same interface.
 */
import type { AppState } from '@state/store';

/** One tool invocation requested by the AI (parsed from a ```json block). */
export interface AgentToolCall {
  id: string;
  tool: string;
  input: Record<string, unknown>;
}

/** The outcome of executing one tool call, echoed back to the AI. */
export interface AgentToolResult {
  callId: string;
  tool: string;
  ok: boolean;
  /** Human/AI-readable result text (or the error message when `ok` is false). */
  output: string;
}

/** A conversation entry. Tool results are their own turn (mirrors LLM APIs). */
export type AgentMessage =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; toolCalls: AgentToolCall[] }
  | { role: 'tool'; results: AgentToolResult[] };

/** Where the loop currently stands (drives the AgentWindow status line). */
export type AgentStatus = 'idle' | 'awaiting-reply' | 'running-tools' | 'error';

/**
 * A registered agent tool: a headless, parameterised action the AI may call.
 * `run` executes synchronously against the live store state (dispatch store
 * actions / `commit()` from inside) and returns result text for the AI.
 * Registration lives in `tools.ts`; concrete tools arrive in M1+.
 */
export interface AgentToolDef {
  name: string;
  description: string;
  /** JSON-schema-shaped input description, shown verbatim to the AI. */
  inputSchema: Record<string, unknown>;
  run: (input: Record<string, unknown>, s: AppState) => string;
}
