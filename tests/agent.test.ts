/**
 * Agent harness M0: reply parser (manual tool-call protocol), tool registry
 * dispatch, prompt builder, and the transport-agnostic loop driven end-to-end
 * through a scripted fake transport.
 */
import { describe, it, expect } from 'vitest';
import { parseAssistantReply } from '../src/agent/parse';
import { registerAgentTool, executeToolCall, allAgentTools } from '../src/agent/tools';
import { buildAgentPrompt } from '../src/agent/prompt';
import { runAgentLoop } from '../src/agent/loop';
import { ManualTransport } from '../src/agent/transport';
import type { AgentMessage, AgentToolCall, AgentToolResult } from '../src/agent/types';
import type { AppState } from '../src/state/store';

const fakeState = {} as AppState;

describe('parseAssistantReply', () => {
  it('returns prose untouched when there are no tool calls', () => {
    const r = parseAssistantReply('Just an answer.\nNo tools needed.');
    expect(r.text).toBe('Just an answer.\nNo tools needed.');
    expect(r.toolCalls).toEqual([]);
  });

  it('extracts a single tool call and strips its block from the prose', () => {
    const reply = 'Creating the wall now.\n```json\n{"tool":"create_wall","input":{"thickness":300}}\n```\nDone soon.';
    const r = parseAssistantReply(reply);
    expect(r.toolCalls).toHaveLength(1);
    expect(r.toolCalls[0].tool).toBe('create_wall');
    expect(r.toolCalls[0].input).toEqual({ thickness: 300 });
    expect(r.text).not.toContain('```json');
    expect(r.text).toContain('Creating the wall now.');
  });

  it('accepts an array of tool calls in one block', () => {
    const reply = '```json\n[{"tool":"a"},{"tool":"b","input":{"x":1}}]\n```';
    const r = parseAssistantReply(reply);
    expect(r.toolCalls.map((c) => c.tool)).toEqual(['a', 'b']);
    expect(r.toolCalls[0].input).toEqual({});
    expect(r.toolCalls[1].input).toEqual({ x: 1 });
  });

  it('collects tool calls across multiple blocks in order', () => {
    const reply = '```json\n{"tool":"first"}\n```\ntext between\n```json\n{"tool":"second"}\n```';
    const r = parseAssistantReply(reply);
    expect(r.toolCalls.map((c) => c.tool)).toEqual(['first', 'second']);
    expect(r.text).toBe('text between');
  });

  it('leaves malformed and non-tool JSON blocks as prose', () => {
    const malformed = '```json\n{not json\n```';
    const plainJson = '```json\n{"data": [1, 2, 3]}\n```';
    expect(parseAssistantReply(malformed).toolCalls).toEqual([]);
    expect(parseAssistantReply(malformed).text).toContain('{not json');
    expect(parseAssistantReply(plainJson).toolCalls).toEqual([]);
    expect(parseAssistantReply(plainJson).text).toContain('"data"');
  });

  it('assigns each call a unique id', () => {
    const r = parseAssistantReply('```json\n[{"tool":"a"},{"tool":"b"}]\n```');
    expect(r.toolCalls[0].id).not.toBe(r.toolCalls[1].id);
  });
});

describe('tool registry', () => {
  it('registers, lists, and executes a tool against the state', () => {
    registerAgentTool({
      name: 'test_echo',
      description: 'echo the input back',
      inputSchema: { type: 'object', properties: { msg: { type: 'string' } } },
      run: (input) => `echo: ${String(input.msg)}`,
    });
    expect(allAgentTools().some((t) => t.name === 'test_echo')).toBe(true);
    const result = executeToolCall(
      { id: 'c1', tool: 'test_echo', input: { msg: 'hi' } },
      fakeState,
    );
    expect(result).toEqual({ callId: 'c1', tool: 'test_echo', ok: true, output: 'echo: hi' });
  });

  it('reports unknown tools as ok:false without throwing', () => {
    const result = executeToolCall({ id: 'c2', tool: 'nope', input: {} }, fakeState);
    expect(result.ok).toBe(false);
    expect(result.output).toContain('Unknown tool "nope"');
  });

  it('captures a throwing tool as ok:false', () => {
    registerAgentTool({
      name: 'test_boom',
      description: 'always throws',
      inputSchema: {},
      run: () => {
        throw new Error('kaboom');
      },
    });
    const result = executeToolCall({ id: 'c3', tool: 'test_boom', input: {} }, fakeState);
    expect(result.ok).toBe(false);
    expect(result.output).toContain('kaboom');
  });
});

describe('buildAgentPrompt', () => {
  it('serialises tools, tasks, and the conversation', () => {
    const messages: AgentMessage[] = [
      { role: 'user', text: 'Add a wall' },
      { role: 'assistant', text: 'On it.', toolCalls: [{ id: 'c1', tool: 'test_echo', input: {} }] },
      { role: 'tool', results: [{ callId: 'c1', tool: 'test_echo', ok: true, output: 'echo:' }] },
    ];
    const prompt = buildAgentPrompt(messages, ['[bug] snapping broken']);
    expect(prompt).toContain('test_echo');
    expect(prompt).toContain('[bug] snapping broken');
    expect(prompt).toContain('## User\nAdd a wall');
    expect(prompt).toContain('[requested tool calls: test_echo]');
    expect(prompt).toContain('test_echo → ok: echo:');
    expect(prompt).toContain('millimetres');
  });

  it('omits the task section when there are no tasks', () => {
    expect(buildAgentPrompt([{ role: 'user', text: 'hi' }])).not.toContain('Open task list');
  });
});

describe('runAgentLoop', () => {
  /** A transport that replays scripted replies, capturing each prompt. */
  const scripted = (replies: string[]) => {
    const prompts: string[] = [];
    let i = 0;
    return {
      prompts,
      transport: {
        send: (prompt: string) => {
          prompts.push(prompt);
          return Promise.resolve(replies[i++]);
        },
        cancel: () => {},
      },
    };
  };

  const collect = () => {
    const messages: AgentMessage[] = [];
    const hooks = {
      buildPrompt: () => buildAgentPrompt(messages),
      onAssistant: (m: Extract<AgentMessage, { role: 'assistant' }>) => messages.push(m),
      executeTools: (calls: AgentToolCall[]): AgentToolResult[] =>
        calls.map((c) => executeToolCall(c, fakeState)),
      onResults: (results: AgentToolResult[]) => messages.push({ role: 'tool', results }),
    };
    return { messages, hooks };
  };

  it('runs tool turns until a prose-only reply, threading results back', async () => {
    const { transport, prompts } = scripted([
      'Working.\n```json\n{"tool":"test_echo","input":{"msg":"one"}}\n```',
      'All done.',
    ]);
    const { messages, hooks } = collect();
    const outcome = await runAgentLoop(transport, hooks);
    expect(outcome).toBe('done');
    expect(messages.map((m) => m.role)).toEqual(['assistant', 'tool', 'assistant']);
    // The second prompt must include the first turn's tool result.
    expect(prompts[1]).toContain('echo: one');
  });

  it('stops at the turn budget', async () => {
    const toolReply = '```json\n{"tool":"test_echo","input":{}}\n```';
    const { transport } = scripted([toolReply, toolReply, toolReply]);
    const { hooks } = collect();
    expect(await runAgentLoop(transport, hooks, 2)).toBe('max-turns');
  });

  it('treats a cancelled manual transport as a normal outcome', async () => {
    const manual = new ManualTransport(() => {});
    const { hooks } = collect();
    const run = runAgentLoop(manual, hooks);
    manual.cancel();
    expect(await run).toBe('cancelled');
  });

  it('resolves a manual turn when the reply is delivered', async () => {
    let sawPrompt = '';
    const manual = new ManualTransport((p) => {
      sawPrompt = p;
    });
    const { messages, hooks } = collect();
    const run = runAgentLoop(manual, hooks);
    // The prompt surfaced synchronously; deliver a prose-only reply.
    expect(sawPrompt).toContain('# Your reply');
    manual.deliverReply('Finished, nothing to do.');
    expect(await run).toBe('done');
    expect(messages).toEqual([{ role: 'assistant', text: 'Finished, nothing to do.', toolCalls: [] }]);
  });
});
