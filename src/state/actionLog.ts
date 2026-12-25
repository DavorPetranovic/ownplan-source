/**
 * Client side of the P1 trajectory log: an in-memory buffer of `ActionEvent`s
 * (one per store commit — see store.ts) with a periodic batched flush to the
 * append-only `/api/events` ledger (worker/index.ts; dev middleware mirrors
 * it into dev-saves/events.json).
 *
 * OFF BY DEFAULT: `commit()` only records when `enableActionLog()` has run —
 * `App.tsx` enables it at startup, tests enable it explicitly when they test
 * it, and everything else (the 1,200-test suite, headless imports) pays
 * nothing. Flushing is fire-and-forget: a failed POST re-queues the batch,
 * the buffer is capped, and NOTHING here may ever throw into an edit — losing
 * an event row is always preferable to breaking a commit.
 */

import { newReviewId, type ActionEvent } from '@core/review/types';

const BUFFER_CAP = 1000;
const FLUSH_INTERVAL_MS = 15_000;
const FLUSH_BATCH = 200;

let enabled = false;
let buffer: ActionEvent[] = [];
let droppedCount = 0;
let timer: ReturnType<typeof setInterval> | null = null;

interface ActionLogConfig {
  /** Sent as X-Project-Id; '' = the legacy shared project (no header). */
  projectId: string;
  actor: string;
  endpoint: string;
}

let cfg: ActionLogConfig = { projectId: '', actor: 'anonymous', endpoint: '/api/events' };

export const configureActionLog = (patch: Partial<ActionLogConfig>): void => {
  cfg = { ...cfg, ...patch };
};

export const enableActionLog = (): void => {
  enabled = true;
};

export const isActionLogEnabled = (): boolean => enabled;

/** Fields the commit site provides; identity/timestamps are stamped here. */
export type ActionEventInput = Pick<ActionEvent, 'label' | 'spaceId' | 'touched' | 'schema'>;

export const recordActionEvent = (input: ActionEventInput): void => {
  if (!enabled) return;
  buffer.push({
    id: newReviewId('evt'),
    at: new Date().toISOString(),
    actor: cfg.actor,
    projectId: cfg.projectId,
    ...input,
  });
  if (buffer.length > BUFFER_CAP) {
    droppedCount += buffer.length - BUFFER_CAP;
    buffer = buffer.slice(-BUFFER_CAP);
  }
};

/** Snapshot of the unsent buffer (tests + debugging). */
export const pendingActionEvents = (): ActionEvent[] => [...buffer];

export const droppedActionEvents = (): number => droppedCount;

/**
 * POST up to FLUSH_BATCH buffered events; re-queue the batch on any failure.
 * Returns whether the ledger accepted a batch (false = nothing to send, no
 * fetch available, or the POST failed).
 */
export const flushActionEvents = async (): Promise<boolean> => {
  if (buffer.length === 0 || typeof fetch !== 'function') return false;
  const batch = buffer.slice(0, FLUSH_BATCH);
  buffer = buffer.slice(batch.length);
  try {
    const res = await fetch(cfg.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.projectId ? { 'X-Project-Id': cfg.projectId } : {}),
      },
      body: JSON.stringify(batch),
    });
    if (!res.ok) throw new Error(String(res.status));
    return true;
  } catch {
    buffer = [...batch, ...buffer].slice(-BUFFER_CAP);
    return false;
  }
};

/** Enable capture and start the periodic flush (idempotent). App-entry only. */
export const startActionLogFlush = (): void => {
  enabled = true;
  if (timer !== null) return;
  timer = setInterval(() => {
    void flushActionEvents();
  }, FLUSH_INTERVAL_MS);
};

/** Test hook: full reset to the pristine module state. */
export const _resetActionLogForTests = (): void => {
  enabled = false;
  buffer = [];
  droppedCount = 0;
  if (timer !== null) clearInterval(timer);
  timer = null;
  cfg = { projectId: '', actor: 'anonymous', endpoint: '/api/events' };
};
