/**
 * Floating **Hatch Patterns** editor (Options ▸ Hatch Patterns). Defines + edits
 * user **custom** hatch patterns that extend the six built-ins. A pattern is one or
 * more straight line **families** (angle° + spacing-mm + optional offset + dash);
 * each pattern shows a live preview of its families. Saved patterns appear in the
 * Fills window's pattern dropdown (referenced by a fill's `pattern` id) and render
 * through the same vector hatch library as the built-ins (see `scene2d/Fills2D`).
 */
import { useMemo } from 'react';
import { useStore } from '@state/store';
import { customHatchLines, type HatchFamily, type HatchPattern } from '@core/index';
import { FloatingPalette } from '../FloatingPalette';
import { NumberInput } from '../NumberInput';

/** Parse a dash field ("120 80" / "120, 80") into mm runs; blank = solid (undefined). */
const parseDash = (s: string): number[] | undefined => {
  const nums = s
    .split(/[\s,]+/)
    .map((t) => parseFloat(t))
    .filter((n) => Number.isFinite(n) && n >= 0);
  return nums.length > 0 ? nums : undefined;
};

/** A small SVG swatch rendering a pattern's families across a fixed model window. */
const PatternPreview = ({ families }: { families: HatchFamily[] }) => {
  const W = 72;
  const H = 44;
  const spanX = 1100; // model-mm shown across the swatch width
  const spanY = (spanX * H) / W;
  const lines = useMemo(
    () => customHatchLines({ minX: 0, minY: 0, maxX: spanX, maxY: spanY }, families),
    [families, spanY],
  );
  const sx = W / spanX;
  const sy = H / spanY;
  return (
    <svg width={W} height={H} style={{ border: '1px solid #cbd5e1', background: '#fff', flex: '0 0 auto' }}>
      {lines.map(([a, b], i) => (
        <line
          key={i}
          x1={a[0] * sx}
          y1={H - a[1] * sy}
          x2={b[0] * sx}
          y2={H - b[1] * sy}
          stroke="#334155"
          strokeWidth={0.7}
        />
      ))}
    </svg>
  );
};

const numField = (label: string, value: number, onChange: (n: number) => void, width = 44) => (
  <label style={{ display: 'flex', flexDirection: 'column', fontSize: 10, gap: 2 }}>
    <span className="muted">{label}</span>
    <NumberInput value={value} style={{ width }} onCommit={onChange} />
  </label>
);

/** One editable line family (angle / spacing / offset / dash) of a pattern. */
const FamilyRow = ({
  fam,
  onChange,
  onRemove,
}: {
  fam: HatchFamily;
  onChange: (patch: Partial<HatchFamily>) => void;
  onRemove: () => void;
}) => (
  <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end', marginTop: 4 }}>
    {numField('angle°', fam.angle, (n) => onChange({ angle: n }))}
    {numField('space', fam.spacing, (n) => onChange({ spacing: Math.max(0, n) }), 52)}
    {numField('offset', fam.offset ?? 0, (n) => onChange({ offset: n }))}
    <label style={{ display: 'flex', flexDirection: 'column', fontSize: 10, gap: 2, flex: 1 }}>
      <span className="muted">dash (mm)</span>
      <input
        type="text"
        defaultValue={(fam.dash ?? []).join(' ')}
        placeholder="solid"
        title="Dash run in mm (drawn gap drawn …); blank = solid"
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        onBlur={(e) => onChange({ dash: parseDash(e.target.value) })}
      />
    </label>
    <button className="param-del danger" title="Remove family" onClick={onRemove}>
      {'×'}
    </button>
  </div>
);

/** One custom pattern: preview + name + delete, then its families + "add family". */
const PatternBlock = ({ pattern }: { pattern: HatchPattern }) => {
  const updateHatchPattern = useStore((s) => s.updateHatchPattern);
  const deleteHatchPattern = useStore((s) => s.deleteHatchPattern);

  const setFamilies = (families: HatchFamily[]) => updateHatchPattern(pattern.id, { families });
  const patchFamily = (i: number, patch: Partial<HatchFamily>) =>
    setFamilies(pattern.families.map((f, j) => (j === i ? { ...f, ...patch } : f)));

  return (
    <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: 8, marginTop: 8 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <PatternPreview families={pattern.families} />
        <input
          key={pattern.name}
          className="space-name"
          defaultValue={pattern.name}
          title="Pattern name"
          style={{ flex: 1 }}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          onBlur={(e) => {
            const v = e.target.value.trim();
            if (v && v !== pattern.name) updateHatchPattern(pattern.id, { name: v });
            else e.target.value = pattern.name;
          }}
        />
        <button
          className="param-del danger"
          title="Delete pattern (fills using it revert to Solid)"
          onClick={() => deleteHatchPattern(pattern.id)}
        >
          {'×'}
        </button>
      </div>
      {pattern.families.map((fam, i) => (
        <FamilyRow
          key={i}
          fam={fam}
          onChange={(patch) => patchFamily(i, patch)}
          onRemove={() => setFamilies(pattern.families.filter((_, j) => j !== i))}
        />
      ))}
      <button
        className="param-add-btn"
        style={{ marginTop: 4 }}
        title="Add a line family"
        onClick={() => setFamilies([...pattern.families, { angle: 0, spacing: 200 }])}
      >
        + Family
      </button>
    </div>
  );
};

export const PatternsWindow = ({ onClose }: { onClose: () => void }) => {
  const patterns = useStore((s) => s.model.hatchPatterns);
  const addHatchPattern = useStore((s) => s.addHatchPattern);

  return (
    <FloatingPalette
      title="Hatch Patterns"
      storageKey="cadd.patternsWindow.rect"
      defaultRect={{ x: 440, y: 200, w: 400, h: 380 }}
      onClose={onClose}
    >
      <div className="muted small">
        Custom poché patterns — assign one to a fill in the Fills window.
      </div>
      {Object.values(patterns).map((p) => (
        <PatternBlock key={p.id} pattern={p} />
      ))}
      <div className="pen-row pen-add">
        <button className="param-add-btn" onClick={() => addHatchPattern()} title="Add a pattern">
          + Pattern
        </button>
      </div>
    </FloatingPalette>
  );
};
