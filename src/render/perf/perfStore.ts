/**
 * Performance capture store (always-on, cheap). The in-Canvas {@link PerfRecorder}
 * times every *rendered* frame (under `frameloop="demand"` those fire only during
 * interaction — pan/zoom/drag/edit, never at idle) and, when one busts the frame
 * budget, records a compact sample with the scene composition that explains it
 * (draw calls, active Space, trace on/off, per-underlay text + segment counts).
 *
 * Two buckets are kept, both bounded:
 *  - `worst`  — the slowest auto-captured frames (top-N by frame time). This is
 *    what catches *transient* lag: it happened, we kept the evidence, you review
 *    it later even though the spike is long gone.
 *  - `marks`  — manual "snapshot now" captures (last-N by recency), for when a
 *    frame feels off but stays under budget.
 *
 * Samples are also queued and flushed (debounced) to `/api/perf`, which mirrors
 * the `/api/notes` contract (Worker + vite middleware) — so captures survive a
 * reload and can be pulled with `curl` for periodic scripted review. Flushing is
 * best-effort: a static build with no endpoint, or a visitor signed out of the
 * live site, just keeps everything in memory, where the HUD's "Copy log"
 * button can still reach it.
 */

import { create } from 'zustand';
import { useStore } from '@state/store';

/** One captured frame: timing + renderer counters + the scene composition behind it. */
export interface PerfSample {
  /** Wall-clock capture time (ms since epoch). */
  at: number;
  /** Frame period during interaction (ms). ≥ budget for auto captures. */
  ms: number;
  /** Time inside `gl.render` for the adjacent frame (ms). Splits draw-submission
   *  cost from everything else in the frame — React commits, store work, GC —
   *  which is `ms - renderMs`. Absent on captures from older builds. */
  renderMs?: number;
  /** Draw calls issued for the previous frame (three's `renderer.info.render.calls`). */
  calls: number;
  lines: number;
  triangles: number;
  geometries: number;
  textures: number;
  programs: number;
  /** Live `Object3D` count in the 2D scene graph. */
  objects: number;
  /** Active Space id. */
  space: string;
  /** Whether a trace underlay is enabled (pulls another Space's DXF into this view). */
  trace: boolean;
  /** DXF underlays currently mounted, with the numbers that drive their cost. */
  underlays: Array<{ id: string; source: 'active' | 'trace'; texts: number; segments: number }>;
  /** Live plan zoom (px per model-mm). */
  zoom: number;
  /** Location at capture time (which build / query flags were in play). */
  href: string;
  /** How the sample was taken. */
  reason: 'auto' | 'manual';
}

const WORST_CAP = 30; // slowest auto frames kept
const MARKS_CAP = 20; // manual snapshots kept
const PENDING_CAP = 100; // unsent samples buffered before the oldest are dropped
const FLUSH_DELAY_MS = 8_000; // debounce network writes; captures are rare, no need to be eager

interface PerfState {
  /** Latest frame readout for the HUD (throttled by the recorder). */
  live: { ms: number; calls: number } | null;
  worst: PerfSample[];
  marks: PerfSample[];
  setLive: (ms: number, calls: number) => void;
  /** Record a captured sample (auto budget-buster or manual snapshot). */
  add: (s: PerfSample) => void;
  /** Forget everything held locally (does not touch the server log). */
  clear: () => void;
}

// --- debounced, best-effort flush to /api/perf -------------------------------
let pending: PerfSample[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

const doFlush = () => {
  flushTimer = null;
  if (pending.length === 0) return;
  // A signed-out visitor's post answers 401, which the browser logs as a console
  // error: keep the captures (capped) for a sign-in later in the session.
  const { accountServer, loggedIn } = useStore.getState();
  if (accountServer && !loggedIn) return;
  const batch = pending;
  pending = [];
  fetch('/api/perf', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(batch),
    keepalive: true, // let it complete even if the tab is closing
  }).catch(() => {
    // Endpoint absent (static build) or offline — re-buffer, capped, and stop
    // retrying until the next capture reschedules a flush. Memory copy remains.
    pending = [...batch, ...pending].slice(-PENDING_CAP);
  });
};

const queueForFlush = (s: PerfSample) => {
  pending.push(s);
  if (pending.length > PENDING_CAP) pending = pending.slice(-PENDING_CAP);
  if (flushTimer === null) flushTimer = setTimeout(doFlush, FLUSH_DELAY_MS);
};

// Last-ditch flush when the tab goes away, so a session's captures aren't lost.
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    doFlush();
  });
}

// The "snapshot now" button lives in the DOM HUD (outside the Canvas) but a
// sample can only be built from inside the render loop (needs the renderer +
// scene). The recorder registers its capture fn here on mount; the HUD calls
// `requestSnapshot()`. No-op until the recorder mounts.
let snapshotImpl: (() => void) | null = null;
export const setSnapshotImpl = (fn: (() => void) | null): void => {
  snapshotImpl = fn;
};
export const requestSnapshot = (): void => snapshotImpl?.();

export const usePerf = create<PerfState>((set) => ({
  live: null,
  worst: [],
  marks: [],
  setLive: (ms, calls) => set({ live: { ms, calls } }),
  add: (s) =>
    set((state) => {
      queueForFlush(s);
      if (s.reason === 'manual') {
        return { marks: [s, ...state.marks].slice(0, MARKS_CAP) };
      }
      const worst = [...state.worst, s].sort((a, b) => b.ms - a.ms).slice(0, WORST_CAP);
      return { worst };
    }),
  clear: () => set({ worst: [], marks: [] }),
}));
