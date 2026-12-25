/**
 * Prompt builder for the manual transport: serialises the system primer, the
 * tool catalogue (from the registry), an optional task list (Dev Notes), and
 * the conversation so far into ONE copy-ready text block the user pastes into
 * any AI chat. The reply comes back through `parse.ts`. The M-API transport
 * will send the same pieces as structured API fields instead; keeping this
 * builder pure (inputs in, string out) makes that swap mechanical.
 */
import type { AgentMessage } from './types';
import { allAgentTools } from './tools';

const SYSTEM_PRIMER = `You are the built-in AI assistant of Ownplan, a browser-based parametric CAD
application for architects. You are given tools to inspect and edit the live
project model. All lengths are in millimetres (mm); the plan is the XY plane
and +Z is up.

Rules:
- To call tools, reply with one fenced \`\`\`json block containing either a
  single object {"tool": "<name>", "input": {…}} or an array of such objects.
  They are executed in order and the results are returned to you in the next
  message. Do not invent tool names or input fields.
- Prose outside the json block is shown to the user — keep it short and
  describe what you are doing and why.
- When the task is complete (no more tool calls needed), reply with prose only.
- If a task cannot be done with the available tools, say so explicitly.`;

const serializeTools = (): string => {
  const tools = allAgentTools();
  if (tools.length === 0) return 'No tools are registered yet — reply with prose only.';
  return tools
    .map((t) => `- ${t.name}: ${t.description}\n  input schema: ${JSON.stringify(t.inputSchema)}`)
    .join('\n');
};

const serializeMessage = (m: AgentMessage): string => {
  if (m.role === 'user') return `## User\n${m.text}`;
  if (m.role === 'assistant') {
    const calls =
      m.toolCalls.length > 0
        ? `\n[requested tool calls: ${m.toolCalls.map((c) => c.tool).join(', ')}]`
        : '';
    return `## Assistant (you)\n${m.text}${calls}`;
  }
  const results = m.results
    .map((r) => `- ${r.tool} → ${r.ok ? 'ok' : 'ERROR'}: ${r.output}`)
    .join('\n');
  return `## Tool results\n${results}`;
};

/** Build the full copy-ready prompt for the next assistant turn. */
export const buildAgentPrompt = (messages: AgentMessage[], tasks: string[] = []): string => {
  const sections = [SYSTEM_PRIMER, `# Available tools\n${serializeTools()}`];
  if (tasks.length > 0) {
    sections.push(`# Open task list (project Dev Notes)\n${tasks.map((t) => `- ${t}`).join('\n')}`);
  }
  sections.push(
    `# Conversation\n${messages.map(serializeMessage).join('\n\n')}`,
    `# Your reply\nRespond as the Assistant now (prose + optional \`\`\`json tool-call block).`,
  );
  return sections.join('\n\n');
};
