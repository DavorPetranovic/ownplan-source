/**
 * Floating **Fills** editor (Options ▸ Fills). Defines + edits named plan fills
 * (2D poché — a hatch pattern + foreground colour + an optional solid background).
 * Assigning a fill to an element is done from the Properties panel's Fill dropdown
 * (pick the element, choose a fill) — this window only manages the fill *library*.
 * The fill drives the plan poché (`scene2d/Fills2D`).
 */
import { useStore } from '@state/store';
import { BUILTIN_HATCH_PATTERNS } from '@core/index';
import { FloatingPalette } from '../FloatingPalette';
import { GestureColor, GestureRange } from '../GestureInput';

/** Friendlier labels for the built-in pattern ids in the dropdown. */
const BUILTIN_LABELS: Record<string, string> = {
  solid: 'Solid',
  percentBlend: 'Blend %',
  hatch45: 'Hatch 45°',
  crosshatch: 'Crosshatch',
  brick: 'Brick',
  concrete: 'Concrete',
  earth: 'Earth',
};

export const FillsWindow = ({ onClose }: { onClose: () => void }) => {
  const fills = useStore((s) => s.model.fills);
  const hatchPatterns = useStore((s) => s.model.hatchPatterns);
  const addFill = useStore((s) => s.addFill);
  const updateFill = useStore((s) => s.updateFill);
  const deleteFill = useStore((s) => s.deleteFill);
  const toggleResourceWindow = useStore((s) => s.toggleResourceWindow);
  const customPatterns = Object.values(hatchPatterns);

  return (
    <FloatingPalette
      title="Fills"
      storageKey="cadd.fillsWindow.rect"
      defaultRect={{ x: 400, y: 180, w: 360, h: 320 }}
      onClose={onClose}
    >
      {Object.values(fills).map((fill) => {
        const hasBg = fill.background != null;
        return (
          <div className="pen-row" key={fill.id}>
            <GestureColor
              gestureKey={`fill-color:${fill.id}`}
              className="pen-swatch"
              value={fill.color}
              title="Foreground colour (hatch lines / solid fill)"
              onValue={(v) => updateFill(fill.id, { color: v })}
            />
            <input
              key={fill.name}
              className="space-name"
              defaultValue={fill.name}
              title="Fill name"
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v && v !== fill.name) updateFill(fill.id, { name: v });
                else e.target.value = fill.name;
              }}
            />
            <select
              className="pen-linetype"
              value={fill.pattern}
              title="Hatch pattern (solid = flat fill)"
              onChange={(e) => updateFill(fill.id, { pattern: e.target.value })}
            >
              <optgroup label="Built-in">
                {BUILTIN_HATCH_PATTERNS.map((p) => (
                  <option key={p} value={p}>
                    {BUILTIN_LABELS[p] ?? p}
                  </option>
                ))}
              </optgroup>
              {customPatterns.length > 0 && (
                <optgroup label="Custom">
                  {customPatterns.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            {/* Percent blend: the foreground share of the fg/bg colour mix (with a
                transparent background the foreground paints at this share of the
                opacity instead). */}
            {fill.pattern === 'percentBlend' && (
              <label
                className="fill-blend"
                title="Blend percentage — foreground share of the mix"
                style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: '0.72rem', whiteSpace: 'nowrap' }}
              >
                <GestureRange
                  gestureKey={`fill-blend:${fill.id}`}
                  min={0}
                  max={100}
                  step={5}
                  style={{ width: 64 }}
                  value={fill.blendPercent ?? 50}
                  onValue={(v) => updateFill(fill.id, { blendPercent: v })}
                />
                <span style={{ minWidth: 30, textAlign: 'right' }}>{fill.blendPercent ?? 50}%</span>
              </label>
            )}
            {/* Solid background behind the hatch: pick a colour, or tick Transparent
                for none. Setting the colour turns a transparent fill opaque again. */}
            <GestureColor
              gestureKey={`fill-background:${fill.id}`}
              className="pen-swatch"
              value={fill.background ?? '#e2e8f0'}
              title="Background colour (behind the hatch)"
              onValue={(v) => updateFill(fill.id, { background: v })}
            />
            <label
              className="fill-bg-transparent"
              title="No background — transparent behind the hatch"
              style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: '0.72rem', whiteSpace: 'nowrap' }}
            >
              <input
                type="checkbox"
                checked={!hasBg}
                onChange={(e) => updateFill(fill.id, { background: e.target.checked ? null : '#e2e8f0' })}
              />
              Transparent
            </label>
            <button className="param-del danger" title="Delete fill" onClick={() => deleteFill(fill.id)}>
              {'×'}
            </button>
          </div>
        );
      })}
      <div className="pen-row pen-add">
        <button
          className="param-add-btn"
          title="Open the Hatch Patterns editor to define custom patterns"
          onClick={() => toggleResourceWindow('hatchPatterns')}
        >
          Edit patterns…
        </button>
        <button className="param-add-btn" onClick={() => addFill()} title="Add a fill">
          + Fill
        </button>
      </div>
    </FloatingPalette>
  );
};
