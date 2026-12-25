/**
 * Agent slice — conversation state + glue between the store and the agent
 * loop (`src/agent/`). Transient view/session state only (no `commit`): the
 * conversation is not part of the model. v1 wires the **manual transport**:
 * `agentSendTask` starts the loop, which surfaces each prompt in
 * `agentPrompt` ("Copy prompt" in the AgentWindow) and waits; pasting the
 * AI's reply into `agentDeliverReply` advances it. Tool calls execute against
 * the live store (each edit an ordinary undoable commit once write tools land
 * in M2). Swapping in the API transport (M-API) only replaces the transport
 * instance below.
 */
import { ManualTransport } from '../../agent/transport';
import { runAgentLoop } from '../../agent/loop';
import { buildAgentPrompt } from '../../agent/prompt';
import { executeToolCall } from '../../agent/tools';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

export type AgentSlice = Pick<
  AppState,
  | 'agentWindowOpen'
  | 'agentMessages'
  | 'agentStatus'
  | 'agentPrompt'
  | 'agentError'
  | 'agentTasks'
  | 'toggleAgentWindow'
  | 'agentSendTask'
  | 'agentDeliverReply'
  | 'agentCancel'
  | 'agentClear'
>;

export const createAgentSlice: StoreSlice<AgentSlice> = (set, get, _commit) => {
  // One transport per app session; each new prompt lands in `agentPrompt`.
  const transport = new ManualTransport((prompt) =>
    set({ agentPrompt: prompt, agentStatus: 'awaiting-reply' }),
  );

  const startLoop = (): void => {
    void runAgentLoop(transport, {
      buildPrompt: () => buildAgentPrompt(get().agentMessages, get().agentTasks),
      onAssistant: (msg) =>
        set((s) => ({ agentMessages: [...s.agentMessages, msg], agentStatus: 'running-tools' })),
      executeTools: (calls) => calls.map((call) => executeToolCall(call, get())),
      onResults: (results) =>
        set((s) => ({ agentMessages: [...s.agentMessages, { role: 'tool', results }] })),
    })
      .then((outcome) => {
        if (outcome === 'done') set({ agentStatus: 'idle', agentPrompt: null });
        if (outcome === 'max-turns')
          set({ agentStatus: 'error', agentError: 'Turn limit reached — task stopped.' });
        // 'cancelled' state is set by agentCancel itself.
      })
      .catch((err) => set({ agentStatus: 'error', agentError: String(err) }));
  };

  return {
    agentWindowOpen: false,
    agentMessages: [],
    agentStatus: 'idle',
    agentPrompt: null,
    agentError: null,
    agentTasks: [],

    toggleAgentWindow: () => set((s) => ({ agentWindowOpen: !s.agentWindowOpen })),

    agentSendTask: (text, tasks) => {
      const trimmed = text.trim();
      if (!trimmed || get().agentStatus === 'awaiting-reply') return;
      set((s) => ({
        agentMessages: [...s.agentMessages, { role: 'user', text: trimmed }],
        agentTasks: tasks ?? s.agentTasks,
        agentError: null,
      }));
      startLoop();
    },

    agentDeliverReply: (reply) => {
      if (get().agentStatus !== 'awaiting-reply' || !reply.trim()) return;
      set({ agentPrompt: null });
      transport.deliverReply(reply);
    },

    agentCancel: () => {
      transport.cancel();
      set({ agentStatus: 'idle', agentPrompt: null });
    },

    agentClear: () => {
      transport.cancel();
      set({ agentMessages: [], agentStatus: 'idle', agentPrompt: null, agentError: null });
    },
  };
};
