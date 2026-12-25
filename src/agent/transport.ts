/**
 * Agent transport abstraction — decouples the conversation loop from *how* the
 * assistant's reply is obtained. `ManualTransport` (v1, zero API cost) hands
 * the prompt to the UI ("Copy prompt") and resolves when the user pastes the
 * AI's reply back. `ApiTransport` (M-API, later) will POST to `/api/agent`
 * (Worker → Anthropic, SSE) behind this same interface, so the loop, tools,
 * and UI never change when the API lands.
 */
export interface AgentTransport {
  /** Send the prompt for the next turn; resolves with the raw assistant reply. */
  send(prompt: string): Promise<string>;
  /** Abort the in-flight turn (rejects the pending `send`). */
  cancel(): void;
}

/** Thrown by `cancel()` so the loop can distinguish user-abort from failure. */
export class TransportCancelled extends Error {
  constructor() {
    super('agent turn cancelled');
    this.name = 'TransportCancelled';
  }
}

export class ManualTransport implements AgentTransport {
  private pending: { resolve: (reply: string) => void; reject: (err: Error) => void } | null = null;

  /** UI hook: called with each new prompt awaiting a pasted reply. */
  constructor(private readonly onPrompt: (prompt: string) => void) {}

  send(prompt: string): Promise<string> {
    this.cancel(); // a new turn supersedes any stale pending one
    return new Promise<string>((resolve, reject) => {
      this.pending = { resolve, reject };
      this.onPrompt(prompt);
    });
  }

  /** UI hook: the user pasted the AI's reply. No-op when nothing is pending. */
  deliverReply(reply: string): void {
    const p = this.pending;
    this.pending = null;
    p?.resolve(reply);
  }

  cancel(): void {
    const p = this.pending;
    this.pending = null;
    p?.reject(new TransportCancelled());
  }
}
