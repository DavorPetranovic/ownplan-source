/**
 * Floating **Stair Styles** editor (Options, Stair Styles). The style list on
 * the left; on the right the live preview of the selected style, one band per
 * storey: its tile, and beside it that storey's settings (break line on or
 * off, the part below and above the break: shown, pen, line type). Under both:
 * the break line's own stroke and the arrow. The tiles draw a sample stair
 * through the plan's own symbol and stroke resolver, so an edit shows at once
 * and as it will plot. Pointing at a row lights its part in the preview.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useStore } from '@state/store';
import {
  DEFAULT_STAIR_STYLE_ID,
  normalizeStairStyle,
  STAIR_HEAD_SIZE_MAX,
  STAIR_HEAD_SIZE_MIN,
  type LineStyle,
  type Pen,
  type StairArrowHead,
  type StairArrowStart,
  type StairLine,
  type StairStoreyDisplay,
  type StairStoreyRole,
  type StairSymbolRole,
} from '@core/index';
import { FloatingPalette } from '../FloatingPalette';
import { NumberInput } from '../NumberInput';
import { StairSymbolSvg, stairSymbolPaperSize } from './StairSymbolSvg';
import { PREVIEW_PLAN_SCALE, previewHeadSizeCap, previewStairSymbols } from './stairStylePreview';

/** The part of the preview a row lights while it is pointed at or focused. */
type Highlight = { storey: StairStoreyRole | 'both'; roles: StairSymbolRole[] } | null;

/** `line` with one id set, or removed when `value` is empty. */
const withId = <T extends StairLine>(line: T, key: 'penId' | 'lineTypeId', value: string): T => {
  const next = { ...line };
  if (value) next[key] = value;
  else delete next[key];
  return next;
};

/** The pen select's tooltip: the picked pen with its weight. */
const penTitle = (pens: Pen[], penId: string | undefined): string => {
  const pen = penId ? pens.find((p) => p.id === penId) : undefined;
  return pen ? `Pen: ${pen.name}, ${pen.weight} mm` : 'Pen';
};

/** A paper length to one decimal at most. */
const formatCap = (mm: number): string => String(Math.round(mm * 10) / 10);

/** One stroke: optional show switch, label, pen, line type. */
const StrokeRow = <T extends StairLine>({
  label,
  aria,
  part,
  line,
  shown,
  onShown,
  onLine,
  pens,
  lineTypes,
  onHighlight,
}: {
  label: string;
  /** Prefix that makes the controls' accessible names unique. */
  aria: string;
  part: string;
  line: T;
  /** Present = the row has a show switch. */
  shown?: boolean;
  onShown?: (v: boolean) => void;
  onLine: (line: T) => void;
  pens: Pen[];
  lineTypes: LineStyle[];
  onHighlight: (on: boolean) => void;
}) => (
  <div
    className="stair-style-row"
    data-part={part}
    onMouseEnter={() => onHighlight(true)}
    onMouseLeave={() => onHighlight(false)}
    onFocus={() => onHighlight(true)}
    onBlur={() => onHighlight(false)}
  >
    {onShown ? (
      <input
        type="checkbox"
        checked={!!shown}
        aria-label={`${aria} shown`}
        title="Show"
        onChange={(e) => onShown(e.target.checked)}
      />
    ) : (
      <span />
    )}
    <span className="stair-style-row-label">{label}</span>
    <select
      value={line.penId ?? ''}
      aria-label={`${aria} pen`}
      // The weight is in the tooltip: the option text stays short enough to read in the closed select.
      title={penTitle(pens, line.penId)}
      onChange={(e) => onLine(withId(line, 'penId', e.target.value))}
    >
      <option value="">Default pen</option>
      {pens.map((p) => (
        <option key={p.id} value={p.id} title={`${p.name}, ${p.weight} mm`}>
          {p.name}
        </option>
      ))}
    </select>
    <select
      value={line.lineTypeId ?? ''}
      aria-label={`${aria} line type`}
      title="Line type"
      onChange={(e) => onLine(withId(line, 'lineTypeId', e.target.value))}
    >
      <option value="">Solid</option>
      {lineTypes.map((lt) => (
        <option key={lt.id} value={lt.id}>
          {lt.name}
        </option>
      ))}
    </select>
  </div>
);

/** The settings of one storey: break line on or off and the strokes that follow from it. */
const StoreyRows = ({
  storey,
  aria,
  display,
  onChange,
  pens,
  lineTypes,
  setHighlight,
}: {
  storey: StairStoreyRole;
  aria: string;
  display: StairStoreyDisplay;
  onChange: (d: StairStoreyDisplay) => void;
  pens: Pen[];
  lineTypes: LineStyle[];
  setHighlight: (h: Highlight) => void;
}) => {
  const hl = (roles: StairSymbolRole[]) => (on: boolean) => setHighlight(on ? { storey, roles } : null);
  return (
    <>
      <label className="stair-style-check">
        <input
          type="checkbox"
          checked={display.breakLine}
          aria-label={`${aria} break line`}
          onChange={(e) => onChange({ ...display, breakLine: e.target.checked })}
        />
        <span>Break line</span>
      </label>
      {display.breakLine ? (
        <>
          <StrokeRow
            label="Below break"
            aria={`${aria} below break`}
            part="lower"
            line={display.lower}
            shown={display.lower.visible}
            onShown={(visible) => onChange({ ...display, lower: { ...display.lower, visible } })}
            onLine={(lower) => onChange({ ...display, lower })}
            pens={pens}
            lineTypes={lineTypes}
            onHighlight={hl(['lower'])}
          />
          <StrokeRow
            label="Above break"
            aria={`${aria} above break`}
            part="upper"
            line={display.upper}
            shown={display.upper.visible}
            onShown={(visible) => onChange({ ...display, upper: { ...display.upper, visible } })}
            onLine={(upper) => onChange({ ...display, upper })}
            pens={pens}
            lineTypes={lineTypes}
            onHighlight={hl(['upper'])}
          />
        </>
      ) : (
        <StrokeRow
          label="Stair"
          aria={`${aria} stair`}
          part="whole"
          line={display.whole}
          onLine={(whole) => onChange({ ...display, whole })}
          pens={pens}
          lineTypes={lineTypes}
          onHighlight={hl(['whole'])}
        />
      )}
    </>
  );
};

const HEADS: [StairArrowHead, string][] = [
  ['none', 'None'],
  ['open', 'Open'],
  ['closed', 'Closed'],
  ['filled', 'Filled'],
];
const STARTS: [StairArrowStart, string][] = [
  ['none', 'None'],
  ['circle', 'Circle'],
  ['tick', 'Tick'],
];

export const StairStylesWindow = ({ onClose }: { onClose: () => void }) => {
  const model = useStore((s) => s.model);
  const addStairStyle = useStore((s) => s.addStairStyle);
  const duplicateStairStyle = useStore((s) => s.duplicateStairStyle);
  const updateStairStyle = useStore((s) => s.updateStairStyle);
  const deleteStairStyle = useStore((s) => s.deleteStairStyle);

  const stairStyles = model.stairStyles ?? {};
  const list = Object.values(stairStyles);
  // "Edit stair styles" on a stair asks for that stair's style; from the menu the window opens on the first.
  const focus = useStore((s) => s.stairStylesFocus);
  const [selectedId, setSelectedId] = useState<string>(
    focus && stairStyles[focus.id] ? focus.id : list[0]?.id ?? DEFAULT_STAIR_STYLE_ID,
  );
  // Asked again while open (the same style or another): the window follows.
  useEffect(() => {
    if (focus && useStore.getState().model.stairStyles?.[focus.id]) setSelectedId(focus.id);
  }, [focus]);
  // Keep the selection valid as styles are added and removed.
  useEffect(() => {
    if (!stairStyles[selectedId]) setSelectedId(Object.keys(stairStyles)[0] ?? DEFAULT_STAIR_STYLE_ID);
  }, [stairStyles, selectedId]);
  const [highlight, setHighlight] = useState<Highlight>(null);

  const stored = stairStyles[selectedId];
  // A stored style may be partial (an older or hand-edited save): read it complete.
  const st = useMemo(() => (stored ? normalizeStairStyle(stored) : null), [stored]);
  const preview = useMemo(() => (st ? previewStairSymbols(st) : null), [st]);
  const pens = Object.values(model.pens ?? {});
  const lineTypes = Object.values(model.lineTypes ?? {});

  const lit = (storey: StairStoreyRole): StairSymbolRole[] | undefined =>
    highlight && (highlight.storey === 'both' || highlight.storey === storey) ? highlight.roles : undefined;

  const tile = (storey: StairStoreyRole, caption: string): ReactNode => {
    if (!preview) return null;
    const symbol = storey === 'home' ? preview.home : preview.above;
    const { w, h } = stairSymbolPaperSize(preview.bounds, PREVIEW_PLAN_SCALE);
    return (
      <>
        <div className="stair-style-caption">{caption}</div>
        <div className="stair-style-tile" data-storey={storey} style={{ aspectRatio: `${w} / ${h}` }}>
          {symbol ? (
            <StairSymbolSvg
              symbol={symbol}
              model={model}
              planScale={PREVIEW_PLAN_SCALE}
              highlight={lit(storey)}
              bounds={preview.bounds}
            />
          ) : (
            <span className="stair-style-off">Off</span>
          )}
        </div>
      </>
    );
  };

  const breakShown = !!st && (st.home.breakLine || (st.showAbove && st.above.breakLine));
  // The sample cannot draw a head longer than this (paper mm): past it the size changes nothing in the tiles.
  const headCap = previewHeadSizeCap();
  const headCapped = !!st && (st.arrow.head !== 'none' || st.arrow.start !== 'none') && st.arrow.headSize > headCap + 1e-9;

  return (
    <FloatingPalette
      title="Stair Styles"
      storageKey="cadd.stairStylesWindow.rect"
      // Wide enough for a storey's tile beside its rows, with every pen and line type name readable.
      defaultRect={{ x: 280, y: 90, w: 800, h: 600 }}
      minW={680}
      minH={340}
      onClose={onClose}
    >
      <div className="lines-editor stair-styles">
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
          <button className="param-add-btn lines-add" onClick={() => setSelectedId(addStairStyle())} title="Add a stair style">
            + Style
          </button>
        </div>

        {/* Detail: one band per storey, its preview tile beside its settings. */}
        {st && (
          <div className="lines-detail">
            <label className="settings-field">
              <span>Name</span>
              <input
                type="text"
                // Remounts when the stored name changes (undo, redo): the field never holds a stale name to write back.
                key={`${st.id}:${st.name}`}
                defaultValue={st.name}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== st.name) updateStairStyle(st.id, { name: v });
                  else e.target.value = st.name;
                }}
              />
            </label>

            <div className="stair-style-storeys">
              <div className="stair-style-col" data-storey="home">
                <div className="lines-preview stair-style-preview">{tile('home', 'Home storey')}</div>
                <div className="stair-style-rows">
                  <StoreyRows
                    storey="home"
                    aria="Home storey"
                    display={st.home}
                    onChange={(home) => updateStairStyle(st.id, { home })}
                    pens={pens}
                    lineTypes={lineTypes}
                    setHighlight={setHighlight}
                  />
                </div>
              </div>
              <div className="stair-style-col" data-storey="above">
                <div className="lines-preview stair-style-preview">{tile('above', 'Storey above')}</div>
                <div className="stair-style-rows">
                  <label className="stair-style-check">
                    <input
                      type="checkbox"
                      checked={st.showAbove}
                      aria-label="Storey above show"
                      onChange={(e) => updateStairStyle(st.id, { showAbove: e.target.checked })}
                    />
                    <span>Show</span>
                  </label>
                  {st.showAbove && (
                    <StoreyRows
                      storey="above"
                      aria="Storey above"
                      display={st.above}
                      onChange={(above) => updateStairStyle(st.id, { above })}
                      pens={pens}
                      lineTypes={lineTypes}
                      setHighlight={setHighlight}
                    />
                  )}
                </div>
              </div>
            </div>

            <div className="stair-style-shared">
              <div className="stair-style-caption">Both storeys</div>
              <div className="stair-style-rows">
                {breakShown && (
                  <StrokeRow
                    label="Break line"
                    aria="Break line"
                    part="break"
                    line={st.breakStroke}
                    onLine={(breakStroke) => updateStairStyle(st.id, { breakStroke })}
                    pens={pens}
                    lineTypes={lineTypes}
                    onHighlight={(on) => setHighlight(on ? { storey: 'both', roles: ['break'] } : null)}
                  />
                )}
                <StrokeRow
                  label="Arrow"
                  aria="Arrow"
                  part="arrow"
                  line={st.arrow}
                  shown={st.arrow.visible}
                  onShown={(visible) => updateStairStyle(st.id, { arrow: { ...st.arrow, visible } })}
                  onLine={(arrow) => updateStairStyle(st.id, { arrow })}
                  pens={pens}
                  lineTypes={lineTypes}
                  onHighlight={(on) => setHighlight(on ? { storey: 'both', roles: ['walk', 'head'] } : null)}
                />
                {st.arrow.visible && (
                  <div
                    className="stair-style-arrow"
                    onMouseEnter={() => setHighlight({ storey: 'both', roles: ['head'] })}
                    onMouseLeave={() => setHighlight(null)}
                    onFocus={() => setHighlight({ storey: 'both', roles: ['head'] })}
                    onBlur={() => setHighlight(null)}
                  >
                    {/* In the grid of the stroke rows: the head shape under the pens, its size under the line types. */}
                    <div className="stair-style-row">
                      <span />
                      <span className="stair-style-row-label">Head</span>
                      <select
                        value={st.arrow.head}
                        aria-label="Arrow head"
                        title="Head shape"
                        onChange={(e) => updateStairStyle(st.id, { arrow: { ...st.arrow, head: e.target.value as StairArrowHead } })}
                      >
                        {HEADS.map(([v, name]) => (
                          <option key={v} value={v}>
                            {name}
                          </option>
                        ))}
                      </select>
                      <span className="stair-style-size">
                        <NumberInput
                          min={STAIR_HEAD_SIZE_MIN}
                          max={STAIR_HEAD_SIZE_MAX}
                          step={0.5}
                          value={st.arrow.headSize}
                          aria-label="Arrow head size"
                          title={
                            headCapped
                              ? `Head length, mm on paper. Limited to 40% of the flight width: ${formatCap(headCap)} mm on this sample`
                              : 'Head length, mm on paper'
                          }
                          onCommit={(v) => {
                            const headSize = Math.min(STAIR_HEAD_SIZE_MAX, Math.max(STAIR_HEAD_SIZE_MIN, v));
                            updateStairStyle(st.id, { arrow: { ...st.arrow, headSize } });
                          }}
                        />
                        {/* Over what the sample can draw the tiles stop following the size: say where that is. */}
                        {headCapped ? (
                          <span
                            className="stair-style-cap"
                            title="The longest head this sample draws: a head is limited to 40% of the flight width. A wider flight or a larger scale draws it longer."
                          >
                            max {formatCap(headCap)}
                          </span>
                        ) : (
                          <span className="stair-style-unit">mm</span>
                        )}
                      </span>
                    </div>
                    <div className="stair-style-row">
                      <span />
                      <span className="stair-style-row-label">Start</span>
                      <select
                        value={st.arrow.start}
                        aria-label="Arrow start"
                        title="Mark at the foot of the walking line"
                        onChange={(e) => updateStairStyle(st.id, { arrow: { ...st.arrow, start: e.target.value as StairArrowStart } })}
                      >
                        {STARTS.map(([v, name]) => (
                          <option key={v} value={v}>
                            {name}
                          </option>
                        ))}
                      </select>
                      <span />
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="lines-detail-foot stair-style-foot">
              <button
                className="param-add-btn"
                title="Copy this stair style"
                onClick={() => {
                  const id = duplicateStairStyle(st.id);
                  if (id) setSelectedId(id);
                }}
              >
                Duplicate
              </button>
              <button
                className="param-del danger"
                disabled={st.id === DEFAULT_STAIR_STYLE_ID}
                title={st.id === DEFAULT_STAIR_STYLE_ID ? 'The default style cannot be deleted' : 'Delete this stair style'}
                onClick={() => deleteStairStyle(st.id)}
              >
                Delete
              </button>
            </div>
          </div>
        )}
      </div>
    </FloatingPalette>
  );
};
