/**
 * Floating **Settings** dialog (File ▸ Settings…). Application-level preferences
 * that aren't tied to a selection — currently the move-snap radius (relocated
 * here from the top ribbon), the unit readout and the wheel zoom of 3D views. A floating window rather than a
 * docked panel so it opens only when wanted; drag/resize/persist chrome comes
 * from FloatingPalette.
 */
import { useStore } from '@state/store';
import { useDisplayPrefs, OVERLAY_SCALE_MIN, OVERLAY_SCALE_MAX, type Zoom3D } from '@state/displayPrefs';
import { FloatingPalette } from '../FloatingPalette';
import { NumberInput } from '../NumberInput';

export const SettingsWindow = ({ onClose }: { onClose: () => void }) => {
  const snapTolerance = useStore((s) => s.snapTolerance);
  const setSnapTolerance = useStore((s) => s.setSnapTolerance);
  const lineWeightMode = useDisplayPrefs((s) => s.lineWeightMode);
  const setLineWeightMode = useDisplayPrefs((s) => s.setLineWeightMode);
  const overlayScale = useDisplayPrefs((s) => s.overlayScale);
  const setOverlayScale = useDisplayPrefs((s) => s.setOverlayScale);
  const zoom3d = useDisplayPrefs((s) => s.zoom3d);
  const setZoom3d = useDisplayPrefs((s) => s.setZoom3d);

  return (
    <FloatingPalette
      title="Settings"
      storageKey="cadd.settingsWindow.rect"
      defaultRect={{ x: 320, y: 120, w: 300, h: 320 }}
      onClose={onClose}
    >
      <div className="settings-section-label">General</div>

      <label className="settings-field">
        <span title="Move-snap radius to nearby vertices/edges, in screen pixels (0 = off)">
          Snap radius (px)
        </span>
        <NumberInput min={0} step={1} value={snapTolerance} onCommit={(v) => setSnapTolerance(Math.max(0, v))} />
      </label>

      <label className="settings-field">
        <span title="Display only: True shows plotted pen weights (scaled with zoom); Thin draws every line as a 1px hairline">
          Line weight
        </span>
        <select value={lineWeightMode} onChange={(e) => setLineWeightMode(e.target.value as 'true' | 'thin')}>
          <option value="true">True (plotted weight)</option>
          <option value="thin">Thin (hairline)</option>
        </select>
      </label>

      <label className="settings-field">
        <span title="On-screen size multiplier for selection handles, snap markers and other 2D overlay glyphs (they stay a fixed pixel size at any zoom)">
          Overlay size
        </span>
        <span className="settings-inline">
          <input
            type="range"
            min={OVERLAY_SCALE_MIN}
            max={OVERLAY_SCALE_MAX}
            step={0.05}
            value={overlayScale}
            onChange={(e) => setOverlayScale(Number(e.target.value))}
          />
          <span className="muted small">{overlayScale.toFixed(2)}×</span>
        </span>
      </label>

      <label className="settings-field">
        <span>Units</span>
        <span className="muted small">millimetres (mm)</span>
      </label>

      <div className="settings-section-label">3D view</div>

      <label className="settings-field">
        <span title="How the wheel moves a 3D view. To the cursor: toward what is under the pointer, slower near a surface, then on through it. In trial">
          Wheel zoom
        </span>
        <select value={zoom3d} onChange={(e) => setZoom3d(e.target.value as Zoom3D)}>
          <option value="orbit">To the orbit point</option>
          <option value="cursor">To the cursor, and past it</option>
        </select>
      </label>
    </FloatingPalette>
  );
};
