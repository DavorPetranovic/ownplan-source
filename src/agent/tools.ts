/**
 * Agent tool registry — the AI-facing counterpart of the command registry:
 * every entry is a headless, parameterised action described by a JSON schema
 * and dispatched against the live store. Tools are the *only* way the agent
 * touches the app, so capability discovery (`list_capabilities`, M1) and the
 * plugin gap-check (M4) both read from here. M0 ships the registry machinery;
 * concrete read/write tools land in M1/M2.
 */
import type { AppState } from '@state/store';
import type { AgentToolCall, AgentToolDef, AgentToolResult } from './types';

const registry = new Map<string, AgentToolDef>();

/** Register a tool (or replace one with the same name). Returns it for chaining. */
export const registerAgentTool = (tool: AgentToolDef): AgentToolDef => {
  registry.set(tool.name, tool);
  return tool;
};

export const getAgentTool = (name: string): AgentToolDef | undefined => registry.get(name);

/** Every registered tool, in stable insertion order. */
export const allAgentTools = (): AgentToolDef[] => [...registry.values()];

/**
 * Execute one parsed tool call against the store. Failures (unknown tool,
 * tool threw) are captured as an `ok:false` result echoed back to the AI so
 * it can self-correct — they never take the app down.
 */
export const executeToolCall = (call: AgentToolCall, s: AppState): AgentToolResult => {
  const tool = registry.get(call.tool);
  if (!tool) {
    const known = [...registry.keys()].join(', ') || '(none registered)';
    return {
      callId: call.id,
      tool: call.tool,
      ok: false,
      output: `Unknown tool "${call.tool}". Available tools: ${known}.`,
    };
  }
  try {
    return { callId: call.id, tool: call.tool, ok: true, output: tool.run(call.input, s) };
  } catch (err) {
    return { callId: call.id, tool: call.tool, ok: false, output: String(err) };
  }
};
