/**
 * Corner performance indicator (opt-in). Shows the live frame period + draw-call
 * count colour-coded against the frame budget, and how many slow frames have been
 * auto-captured this session. It's the always-visible face of the always-on
 * {@link PerfRecorder}: green normally, red when a frame busts budget (e.g. a
 * trace underlay dragging a survey's ~248 text meshes into view).
 *
 * Visibility is opt-in so it never clutters a normal session — shown when the URL
 * carries `?perf`. The recorder + capture run regardless of this HUD, so slow
 * frames are still recorded (and flushed to /api/perf) even when it's hidden.
 *
 * Buttons: "Snapshot" forces a capture of the current frame (for when something
 * feels off but stays under budget); "Copy" puts the full captured log on the
 * clipboard; "Clear" drops the local copy.
 */

import { usePerf, requestSnapshot } from './perfStore';

const HUD_ENABLED =
  typeof location !== 'undefined' && new URLSearchParams(location.search).has('perf');

const AMBER_MS = 24; // ~40fps
const RED_MS = 34; // ~30fps — matches the recorder's capture budget

const colorFor = (ms: number): string => (ms >= RED_MS ? '#ff5a5a' : ms >= AMBER_MS ? '#ffcc44' : '#6ee06e');

const box: React.CSSProperties = {
  position: 'fixed',
  right: 8,
  bottom: 28,
  zIndex: 9999,
  font: '11px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace',
  background: 'rgba(20,20,24,0.86)',
  color: '#e6e6e6',
  border: '1px solid rgba(255,255,255,0.14)',
  borderRadius: 6,
  padding: '6px 8px',
  minWidth: 148,
  pointerEvents: 'auto',
  userSelect: 'none',
};

const btn: React.CSSProperties = {
  font: 'inherit',
  color: '#e6e6e6',
  background: 'rgba(255,255,255,0.08)',
  border: '1px solid rgba(255,255,255,0.16)',
  borderRadius: 4,
  padding: '2px 6px',
  cursor: 'pointer',
};

export const PerfHud = () => {
  const live = usePerf((s) => s.live);
  const worstCount = usePerf((s) => s.worst.length);
  const markCount = usePerf((s) => s.marks.length);
  if (!HUD_ENABLED) return null;

  const ms = live?.ms ?? 0;
  const copyLog = () => {
    const { worst, marks } = usePerf.getState();
    void navigator.clipboard?.writeText(JSON.stringify({ worst, marks }, null, 2));
  };

  return (
    <div style={box} title="Performance monitor (?perf). Green = healthy, red = frame over budget.">
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 4 }}>
        <span style={{ width: 8, height: 8, borderRadius: '50%', background: colorFor(ms), display: 'inline-block' }} />
        <strong>{live ? ms.toFixed(1) : '—'} ms</strong>
        <span style={{ opacity: 0.7 }}>{live ? `${live.calls} calls` : 'idle'}</span>
      </div>
      <div style={{ opacity: 0.7, marginBottom: 6 }}>
        {worstCount} slow · {markCount} marks
      </div>
      <div style={{ display: 'flex', gap: 4 }}>
        <button style={btn} onClick={requestSnapshot}>Snapshot</button>
        <button style={btn} onClick={copyLog}>Copy</button>
        <button style={btn} onClick={() => usePerf.getState().clear()}>Clear</button>
      </div>
    </div>
  );
};
