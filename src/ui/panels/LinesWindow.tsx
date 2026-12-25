/**
 * Floating **Lines** editor (Options ▸ Lines). A master-detail line-type editor:
 * the list of line types on the left, the dash editor for the selected one on the
 * right. You can edit each dash's length + the following gap, add more dashes to
 * compose rich rhythms (e.g. a double-dash of a long + a short), choose whether
 * the lengths are paper- or model-mm, and round the dash ends (a percentage). A
 * live preview swatch shows the resulting pattern; the same definitions drive the
 * plan, the paper sheet, and the SVG/PDF export.
 */
import { useEffect, useState } from 'react';
import { useStore } from '@state/store';
import { dashPattern, SOLID_LINE_ID, type DashSegment, type LineStyle } from '@core/index';
import { FloatingPalette } from '../FloatingPalette';
import { NumberInput } from '../NumberInput';
import { GestureRange } from '../GestureInput';

/**
 * A normalised dash-array preview: the pattern is scaled so a few repeats fit the
 * swatch regardless of its authored unit, so the *rhythm* (and round caps) reads
 * at a glance. Returns `undefined` for a solid line.
 */
const previewDash = (line: Pick<LineStyle, 'segments'>, width: number, repeats = 3): string | undefined => {
  const arr = dashPattern(line as LineStyle);
  const total = arr.reduce((a, b) => a + b, 0);
  if (!arr.length || total === 0) return undefined;
  const scale = width / (repeats * total);
  return arr.map((n) => Number((n * scale).toFixed(2)).toString()).join(' ');
};

const Swatch = ({ line, width, height = 18 }: { line: LineStyle; width: number; height?: number }) => (
  <svg className="line-swatch" width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
    <line
      x1={3}
      y1={height / 2}
      x2={width - 3}
      y2={height / 2}
      stroke="#1e293b"
      strokeWidth={2}
      strokeDasharray={previewDash(line, width - 6)}
      strokeLinecap={line.round > 0 ? 'round' : 'butt'}
    />
  </svg>
);

export const LinesWindow = ({ onClose }: { onClose: () => void }) => {
  const lineTypes = useStore((s) => s.model.lineTypes);
  const addLineType = useStore((s) => s.addLineType);
  const updateLineType = useStore((s) => s.updateLineType);
  const deleteLineType = useStore((s) => s.deleteLineType);

  const list = Object.values(lineTypes);
  const [selectedId, setSelectedId] = useState<string>(list[0]?.id ?? SOLID_LINE_ID);
  // Keep the selection valid as line types are added/removed.
  useEffect(() => {
    if (!lineTypes[selectedId]) setSelectedId(Object.keys(lineTypes)[0] ?? SOLID_LINE_ID);
  }, [lineTypes, selectedId]);

  const line = lineTypes[selectedId];

  const setSegments = (segments: DashSegment[]) => updateLineType(selectedId, { segments });
  const editSegment = (i: number, patch: Partial<DashSegment>) =>
    setSegments(line.segments.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const addSegment = () => setSegments([...line.segments, { dash: 3, gap: 1.5 }]);
  const removeSegment = (i: number) => setSegments(line.segments.filter((_, j) => j !== i));

  const onAdd = () => setSelectedId(addLineType());

  return (
    <FloatingPalette
      title="Lines"
      storageKey="cadd.linesWindow.rect"
      defaultRect={{ x: 300, y: 130, w: 560, h: 380 }}
      minW={460}
      minH={260}
      onClose={onClose}
    >
      <div className="lines-editor">
        {/* Master: the line-type list. */}
        <div className="lines-list">
          {list.map((lt) => (
            <button
              key={lt.id}
              className={`lines-list-item${lt.id === selectedId ? ' active' : ''}`}
              onClick={() => setSelectedId(lt.id)}
              title={lt.name}
            >
              <Swatch line={lt} width={70} height={14} />
              <span className="lines-list-name">{lt.name}</span>
            </button>
          ))}
          <button className="param-add-btn lines-add" onClick={onAdd} title="Add a line type">
            + Line
          </button>
        </div>

        {/* Detail: the dash editor for the selected line type. */}
        {line && (
          <div className="lines-detail">
            <div className="lines-preview">
              <Swatch line={line} width={220} height={26} />
            </div>

            <label className="settings-field">
              <span>Name</span>
              <input
                type="text"
                key={line.id}
                defaultValue={line.name}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== line.name) updateLineType(line.id, { name: v });
                  else e.target.value = line.name;
                }}
              />
            </label>

            <label className="settings-field">
              <span>Size</span>
              <select
                value={line.scale}
                title="Whether dash lengths are fixed on paper or sized in the model"
                onChange={(e) => updateLineType(line.id, { scale: e.target.value as LineStyle['scale'] })}
              >
                <option value="paper">Paper (mm on sheet)</option>
                <option value="model">Model (mm in world)</option>
              </select>
            </label>

            <label className="settings-field">
              <span>End rounding</span>
              <span className="lines-round">
                <GestureRange
                  gestureKey={`line-round:${line.id}`}
                  min={0}
                  max={100}
                  step={5}
                  value={Math.round(line.round * 100)}
                  onValue={(v) => updateLineType(line.id, { round: v / 100 })}
                />
                <span className="muted small">{Math.round(line.round * 100)}%</span>
              </span>
            </label>

            <div className="lines-seg-head">
              <span>Dashes ({line.scale === 'paper' ? 'paper mm' : 'model mm'})</span>
              <button className="nav-mini" title="Add a dash" onClick={addSegment}>
                +
              </button>
            </div>
            {line.segments.length === 0 ? (
              <p className="muted small">Solid line — add a dash to make it dashed.</p>
            ) : (
              line.segments.map((seg, i) => (
                <div className="dash-seg-row" key={i}>
                  <label className="dash-seg-field">
                    <span className="muted small">dash</span>
                    <NumberInput
                      min={0}
                      step={0.5}
                      value={seg.dash}
                      onCommit={(v) => editSegment(i, { dash: Math.max(0, v) })}
                    />
                  </label>
                  <label className="dash-seg-field">
                    <span className="muted small">gap</span>
                    <NumberInput
                      min={0}
                      step={0.5}
                      value={seg.gap}
                      onCommit={(v) => editSegment(i, { gap: Math.max(0, v) })}
                    />
                  </label>
                  <button
                    className="param-del danger"
                    title="Remove this dash"
                    disabled={line.segments.length <= 1}
                    onClick={() => removeSegment(i)}
                  >
                    {'×'}
                  </button>
                </div>
              ))
            )}

            <div className="lines-detail-foot">
              <button
                className="param-del danger"
                disabled={line.id === SOLID_LINE_ID}
                title={line.id === SOLID_LINE_ID ? 'The Solid line type is built in' : 'Delete this line type'}
                onClick={() => deleteLineType(line.id)}
              >
                Delete line type
              </button>
            </div>
          </div>
        )}
      </div>
    </FloatingPalette>
  );
};
