/**
 * Floating **Dimension Styles** editor (Options ▸ Dimension Styles). A
 * master-detail editor for the reusable dimension styles: the style list on the
 * left, the selected style's graphics on the right — main line width + line
 * type, witness (leader) line width + line type, the end tick's width / angle /
 * length, and the text style the number draws with. A live preview swatch shows
 * the resulting dimension. The seeded "Default" style can be edited but not
 * deleted; every dimension without an explicit style follows it.
 */
import { useEffect, useState } from 'react';
import { useStore } from '@state/store';
import { dashPattern, DEFAULT_DIM_STYLE_ID, type DimStyle, type LineStyle, type Pen } from '@core/index';
import { FloatingPalette } from '../FloatingPalette';
import { NumberInput } from '../NumberInput';

/** Dash array for the preview swatch (scaled up so paper-mm rhythms read). */
const previewDash = (lt: LineStyle | undefined): string | undefined => {
  if (!lt) return undefined;
  const arr = dashPattern(lt);
  if (!arr.length) return undefined;
  return arr.map((n) => (n * 3).toFixed(1)).join(' ');
};

/** Preview stroke for one part: a pen's weight/colour when set, else the fixed px width. */
const previewStroke = (pen: Pen | undefined, fixedPx: number): { width: number; color: string } =>
  pen ? { width: Math.max(0.8, pen.weight * 4), color: pen.color } : { width: fixedPx, color: '#1e293b' };

/** A miniature dimension drawn with the style's graphics. */
const Swatch = ({
  st,
  lineTypes,
  pens,
  textColor,
}: {
  st: DimStyle;
  lineTypes: Record<string, LineStyle>;
  pens: Record<string, Pen>;
  textColor: string;
}) => {
  const w = 230;
  const y = 40; // dimension line
  const ax = 25;
  const bx = w - 25;
  const th = (st.tickAngle * Math.PI) / 180;
  // Screen coords: the line runs +x, the witness/offset side is up (−y).
  const tdx = Math.cos(th) * st.tickLength;
  const tdy = -Math.sin(th) * st.tickLength;
  const main = previewStroke(st.linePenId ? pens[st.linePenId] : undefined, st.lineWidth);
  const witness = previewStroke(st.witnessPenId ? pens[st.witnessPenId] : undefined, st.witnessWidth);
  const tick = previewStroke(st.tickPenId ? pens[st.tickPenId] : undefined, st.tickWidth);
  return (
    <svg className="line-swatch" width={w} height={62} viewBox={`0 0 ${w} 62`}>
      {[ax, bx].map((x) => (
        <line
          key={x}
          x1={x}
          y1={56}
          x2={x}
          y2={y - 4}
          stroke={witness.color}
          strokeWidth={witness.width}
          strokeDasharray={previewDash(st.witnessTypeId ? lineTypes[st.witnessTypeId] : undefined)}
        />
      ))}
      <line
        x1={ax}
        y1={y}
        x2={bx}
        y2={y}
        stroke={main.color}
        strokeWidth={main.width}
        strokeDasharray={previewDash(st.lineTypeId ? lineTypes[st.lineTypeId] : undefined)}
      />
      {[ax, bx].map((x) => (
        <line
          key={`t${x}`}
          x1={x - tdx}
          y1={y - tdy}
          x2={x + tdx}
          y2={y + tdy}
          stroke={tick.color}
          strokeWidth={tick.width}
        />
      ))}
      <text x={(ax + bx) / 2} y={y - 8} textAnchor="middle" fontSize={12} fill={textColor}>
        1 234
      </text>
    </svg>
  );
};

/** A labelled numeric field writing one DimStyle key on Enter or blur. */
const NumField = ({
  label,
  value,
  min,
  max,
  step,
  title,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max?: number;
  step: number;
  title: string;
  onChange: (v: number) => void;
}) => (
  <label className="settings-field">
    <span>{label}</span>
    <NumberInput
      min={min}
      max={max}
      step={step}
      value={value}
      title={title}
      onCommit={(v) => onChange(Math.max(min, max !== undefined ? Math.min(max, v) : v))}
    />
  </label>
);

export const DimStylesWindow = ({ onClose }: { onClose: () => void }) => {
  const dimStyles = useStore((s) => s.model.dimStyles);
  const lineTypes = useStore((s) => s.model.lineTypes);
  const textStyles = useStore((s) => s.model.textStyles);
  const pens = useStore((s) => s.model.pens);
  const addDimStyle = useStore((s) => s.addDimStyle);
  const updateDimStyle = useStore((s) => s.updateDimStyle);
  const deleteDimStyle = useStore((s) => s.deleteDimStyle);

  const list = Object.values(dimStyles);
  const [selectedId, setSelectedId] = useState<string>(list[0]?.id ?? DEFAULT_DIM_STYLE_ID);
  // Keep the selection valid as styles are added/removed.
  useEffect(() => {
    if (!dimStyles[selectedId]) setSelectedId(Object.keys(dimStyles)[0] ?? DEFAULT_DIM_STYLE_ID);
  }, [dimStyles, selectedId]);

  const st = dimStyles[selectedId];
  const lts = Object.values(lineTypes);
  const previewTextColor = (st?.textStyleId && textStyles[st.textStyleId]?.color) || '#1e293b';

  // A line-type select: '' = solid (no dash reference stored).
  const ltSelect = (value: string | undefined, key: 'lineTypeId' | 'witnessTypeId', title: string) => (
    <select
      value={value ?? ''}
      title={title}
      onChange={(e) => updateDimStyle(st.id, { [key]: e.target.value || undefined })}
    >
      <option value="">Solid</option>
      {lts.map((lt) => (
        <option key={lt.id} value={lt.id}>
          {lt.name}
        </option>
      ))}
    </select>
  );

  // A pen select: '' = fixed px width (the numeric field below stays in charge).
  const penSelect = (value: string | undefined, key: 'linePenId' | 'witnessPenId' | 'tickPenId', title: string) => (
    <select
      value={value ?? ''}
      title={title}
      onChange={(e) => updateDimStyle(st.id, { [key]: e.target.value || undefined })}
    >
      <option value="">Fixed width (px)</option>
      {Object.values(pens).map((p) => (
        <option key={p.id} value={p.id}>
          {p.name} ({p.weight} mm)
        </option>
      ))}
    </select>
  );

  return (
    <FloatingPalette
      title="Dimension Styles"
      storageKey="cadd.dimStylesWindow.rect"
      defaultRect={{ x: 320, y: 140, w: 560, h: 440 }}
      minW={460}
      minH={300}
      onClose={onClose}
    >
      <div className="lines-editor">
        {/* Master: the style list. */}
        <div className="lines-list">
          {list.map((s) => (
            <button
              key={s.id}
              className={`lines-list-item${s.id === selectedId ? ' active' : ''}`}
              onClick={() => setSelectedId(s.id)}
              title={s.name}
            >
              <span className="lines-list-name">{s.name}</span>
            </button>
          ))}
          <button className="param-add-btn lines-add" onClick={() => setSelectedId(addDimStyle())} title="Add a dimension style">
            + Style
          </button>
        </div>

        {/* Detail: the selected style's graphics. */}
        {st && (
          <div className="lines-detail">
            <div className="lines-preview">
              <Swatch st={st} lineTypes={lineTypes} pens={pens} textColor={previewTextColor} />
            </div>

            <label className="settings-field">
              <span>Name</span>
              <input
                type="text"
                key={st.id}
                defaultValue={st.name}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== st.name) updateDimStyle(st.id, { name: v });
                  else e.target.value = st.name;
                }}
              />
            </label>

            <label className="settings-field">
              <span>Line pen</span>
              {penSelect(st.linePenId, 'linePenId', 'Main dimension line pen — its plotted weight + colour draw the line')}
            </label>
            {!st.linePenId && (
              <NumField
                label="Line width"
                value={st.lineWidth}
                min={0.2}
                max={8}
                step={0.2}
                title="Main dimension line stroke (screen px)"
                onChange={(v) => updateDimStyle(st.id, { lineWidth: v })}
              />
            )}
            <label className="settings-field">
              <span>Line type</span>
              {ltSelect(st.lineTypeId, 'lineTypeId', 'Main dimension line dash')}
            </label>

            <label className="settings-field">
              <span>Leader pen</span>
              {penSelect(st.witnessPenId, 'witnessPenId', 'Witness / leader line pen — its plotted weight + colour draw the leaders')}
            </label>
            {!st.witnessPenId && (
              <NumField
                label="Leader width"
                value={st.witnessWidth}
                min={0.2}
                max={8}
                step={0.2}
                title="Witness / leader line stroke (screen px)"
                onChange={(v) => updateDimStyle(st.id, { witnessWidth: v })}
              />
            )}
            <label className="settings-field">
              <span>Leader type</span>
              {ltSelect(st.witnessTypeId, 'witnessTypeId', 'Witness / leader line dash')}
            </label>

            <label className="settings-field">
              <span>Tick pen</span>
              {penSelect(st.tickPenId, 'tickPenId', 'End-tick pen — its plotted weight + colour draw the ticks')}
            </label>
            {!st.tickPenId && (
              <NumField
                label="Tick width"
                value={st.tickWidth}
                min={0.2}
                max={8}
                step={0.2}
                title="End-tick stroke (screen px)"
                onChange={(v) => updateDimStyle(st.id, { tickWidth: v })}
              />
            )}
            <NumField
              label="Tick angle"
              value={st.tickAngle}
              min={5}
              max={175}
              step={5}
              title="End-tick angle from the dimension line (degrees)"
              onChange={(v) => updateDimStyle(st.id, { tickAngle: v })}
            />
            <NumField
              label="Tick length"
              value={st.tickLength}
              min={1}
              max={30}
              step={1}
              title="End-tick half-length (screen px)"
              onChange={(v) => updateDimStyle(st.id, { tickLength: v })}
            />

            <label className="settings-field">
              <span>Text style</span>
              <select
                value={st.textStyleId ?? ''}
                title="Text style the number draws with (built-in = constant screen size)"
                onChange={(e) => updateDimStyle(st.id, { textStyleId: e.target.value || undefined })}
              >
                <option value="">Built-in number</option>
                {Object.values(textStyles).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="settings-field">
              <span>Number</span>
              <select
                value={st.numberFormat ?? 'm'}
                title="How the number reads, on screen and in print"
                onChange={(e) => updateDimStyle(st.id, { numberFormat: e.target.value === 'mm' ? 'mm' : undefined })}
              >
                <option value="m">Metres (9.26 m)</option>
                <option value="mm">Millimetres (9,264)</option>
              </select>
            </label>
            <label className="settings-field">
              <span>Text gap</span>
              <input
                type="number"
                min={0}
                step={0.1}
                key={`gap-${st.id}-${st.textGap ?? ''}`}
                defaultValue={st.textGap ?? ''}
                placeholder="Auto"
                title="Gap from the line to the number, paper mm. Empty = 0.8 of the text height."
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                onBlur={(e) => {
                  const raw = e.target.value.trim();
                  const v = raw === '' ? undefined : Number(raw);
                  if (v !== undefined && !(Number.isFinite(v) && v >= 0)) return;
                  if (v !== st.textGap) updateDimStyle(st.id, { textGap: v });
                }}
              />
            </label>

            <div className="lines-detail-foot">
              <button
                className="param-del danger"
                disabled={st.id === DEFAULT_DIM_STYLE_ID}
                title={st.id === DEFAULT_DIM_STYLE_ID ? 'The default style cannot be deleted' : 'Delete this dimension style'}
                onClick={() => deleteDimStyle(st.id)}
              >
                Delete dimension style
              </button>
            </div>
          </div>
        )}
      </div>
    </FloatingPalette>
  );
};
