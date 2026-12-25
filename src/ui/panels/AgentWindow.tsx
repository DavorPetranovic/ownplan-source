/**
 * AI Assistant window (Window ▸ AI Assistant…) — the chat surface of the agent
 * harness. v1 runs the **manual transport**: give the agent a task, hit
 * **Copy prompt**, paste it into any AI chat, then paste the AI's reply back
 * here — tool calls in the reply execute against the live model exactly as the
 * future API transport will (M-API swaps the transport, not this UI). Open Dev
 * Notes are folded into the prompt as the task queue.
 */
import { useEffect, useRef, useState } from 'react';
import { useStore } from '@state/store';
import type { AgentMessage } from '../../agent/types';
import { FloatingPalette } from '../FloatingPalette';
import { normalizeNotes } from './devNotesModel';

/** Fetch open Dev Notes as task lines; [] when the backend is unavailable. */
const fetchOpenNotes = async (): Promise<string[]> => {
  try {
    const res = await fetch('/api/notes');
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return [];
    return normalizeNotes(await res.json())
      .filter((n) => n.status !== 'done')
      .map((n) => `[${n.kind}] ${n.messages[0].text}`);
  } catch {
    return [];
  }
};

const MessageRow = ({ msg }: { msg: AgentMessage }) => {
  if (msg.role === 'tool') {
    return (
      <div className="agent-msg tool">
        {msg.results.map((r) => (
          <div key={r.callId} className={`agent-tool-card${r.ok ? '' : ' error'}`}>
            <span className="agent-tool-name">{r.tool}</span>
            <span className="agent-tool-output">{r.output}</span>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className={`agent-msg ${msg.role}`}>
      {msg.text && <div className="agent-msg-text">{msg.text}</div>}
      {msg.role === 'assistant' && msg.toolCalls.length > 0 && (
        <div className="agent-msg-calls">
          calling: {msg.toolCalls.map((c) => c.tool).join(', ')}
        </div>
      )}
    </div>
  );
};

export const AgentWindow = ({ onClose }: { onClose: () => void }) => {
  const messages = useStore((s) => s.agentMessages);
  const status = useStore((s) => s.agentStatus);
  const prompt = useStore((s) => s.agentPrompt);
  const error = useStore((s) => s.agentError);
  const sendTask = useStore((s) => s.agentSendTask);
  const deliverReply = useStore((s) => s.agentDeliverReply);
  const cancel = useStore((s) => s.agentCancel);
  const clear = useStore((s) => s.agentClear);

  const [draft, setDraft] = useState('');
  const [reply, setReply] = useState('');
  const [copied, setCopied] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages, status]);

  const send = async () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    sendTask(text, await fetchOpenNotes());
  };

  const copyPrompt = async () => {
    if (!prompt) return;
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable — the textarea fallback below still shows it.
    }
  };

  const deliver = () => {
    if (!reply.trim()) return;
    deliverReply(reply);
    setReply('');
  };

  const awaiting = status === 'awaiting-reply';

  return (
    <FloatingPalette
      title="AI Assistant"
      storageKey="cadd.agentWindow.rect"
      defaultRect={{ x: 420, y: 120, w: 420, h: 520 }}
      minW={320}
      minH={360}
      onClose={onClose}
    >
      <div className="agent-window">
        <div className="agent-list" ref={listRef}>
          {messages.length === 0 && (
            <div className="muted small">
              Give the assistant a task. In manual mode, copy the generated prompt into any AI
              chat and paste the reply back here — tool calls run against the live model.
            </div>
          )}
          {messages.map((m, i) => (
            <MessageRow key={i} msg={m} />
          ))}
        </div>

        {awaiting && (
          <div className="agent-exchange">
            <div className="agent-exchange-head">
              <span>Waiting for the AI's reply</span>
              <button className="param-add-btn" onClick={copyPrompt} title="Copy the full prompt">
                {copied ? 'Copied ✓' : 'Copy prompt'}
              </button>
            </div>
            <textarea
              className="agent-reply"
              value={reply}
              placeholder="Paste the AI's reply here…"
              onChange={(e) => setReply(e.target.value)}
            />
            <div className="agent-exchange-actions">
              <button className="param-add-btn" disabled={!reply.trim()} onClick={deliver}>
                Deliver reply
              </button>
              <button className="param-del" onClick={cancel} title="Abort this task">
                Cancel
              </button>
            </div>
          </div>
        )}

        {!awaiting && (
          <div className="agent-input">
            <input
              value={draft}
              placeholder="Task the assistant…"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void send();
              }}
            />
            <button className="param-add-btn" disabled={!draft.trim()} onClick={() => void send()}>
              Send
            </button>
          </div>
        )}

        <div className="agent-status">
          {status === 'idle' && messages.length > 0 && (
            <button className="linklike" onClick={clear}>
              Clear conversation
            </button>
          )}
          {status === 'running-tools' && 'Running tools…'}
          {status === 'error' && <span className="danger-text">{error}</span>}
        </div>
      </div>
    </FloatingPalette>
  );
};
