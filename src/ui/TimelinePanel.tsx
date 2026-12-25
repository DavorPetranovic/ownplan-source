/**
 * Timeline tab of the Welcome overlay: the project's history and its dated
 * roadmap on one vertical axis (data and layout rules: src/ui/timeline.ts,
 * roadmap: src/ui/roadmap.json).
 *
 * Time runs top to bottom. Each lane is a column under a sticky head, a month
 * scale runs down the left edge with the phases beside it, and a Today line
 * crosses every column. Shipped work is drawn as dots, the roadmap as bars
 * over each item's planned window, coloured by status. Labels sit to the
 * right of their mark; the overview shows key items only, and finer items
 * appear as the scale makes room for them. The timeline scrolls natively;
 * Ctrl or Cmd with the wheel zooms about the cursor. A click on an item shows
 * it in the card beside the columns (under them in a narrow overlay): its
 * text, and for a roadmap item its window, status, dependencies, gap ids, PRs
 * and any decision it waits on.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PR_URL, ROADMAP_ITEMS, isIsoDate, isoToday, nextItems, type RoadmapItem } from './roadmap';
import {
  AXIS_END,
  AXIS_START,
  DEFAULT_SCALE,
  GUTTER_W,
  HEAD_H,
  LANES,
  LEVEL_MIN_SCALE,
  LINE_H,
  MONTHS_W,
  NOW_DAY,
  TIMELINE_PHASES,
  TIMELINE_START,
  TRACK_X,
  barExtent,
  barLabelTop,
  barVisible,
  barX,
  canvasHeight,
  cardBelow,
  columnGeometry,
  dayNumber,
  dayY,
  dotLabelTop,
  fitScale,
  fitView,
  frameView,
  isFuturePhase,
  layoutScaleFor,
  layoutTimelineLabels,
  openingView,
  placeBars,
  placeItems,
  waitsOnDecision,
  zoomAt,
  type PlacedBar,
  type PlacedItem,
  type ScrollView,
} from './timeline';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86_400_000;

const PLACED: readonly PlacedItem[] = placeItems();
const BARS: readonly PlacedBar[] = placeBars();
const BY_ID = new Map(ROADMAP_ITEMS.map((it) => [it.id, it]));

const START_MS = (() => {
  const [y, mo, d] = TIMELINE_START.split('-').map(Number);
  return Date.UTC(y, mo - 1, d);
})();

const fmtDate = (iso: string, year = true): string =>
  new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(year ? { year: 'numeric' } : {}),
  });

const windowLabel = (it: RoadmapItem): string =>
  it.start === it.end
    ? fmtDate(it.start)
    : `${fmtDate(it.start, it.start.slice(0, 4) !== it.end.slice(0, 4))} to ${fmtDate(it.end)}`;

const STATUS_LABEL: Record<RoadmapItem['status'], string> = {
  planned: 'Planned',
  active: 'In progress',
  blocked: 'Blocked',
  done: 'Done',
  dropped: 'Dropped',
};

type Selection = { kind: 'dot'; index: number } | { kind: 'bar'; id: string };

interface Tick {
  t: number;
  month: string;
  year?: number;
  day?: number;
}

/** Month ticks always (with the year on January); week or day ticks once the scale has room. */
const dateTicks = (scale: number): Tick[] => {
  const step = scale >= 30 ? 1 : scale >= 9 ? 7 : 0;
  const ticks: Tick[] = [];
  for (let t = Math.max(0, Math.ceil(AXIS_START)); t <= AXIS_END; t++) {
    const d = new Date(START_MS + t * DAY_MS);
    const dom = d.getUTCDate();
    const mo = d.getUTCMonth();
    if (dom === 1) ticks.push({ t, month: MONTHS[mo], year: mo === 0 ? d.getUTCFullYear() : undefined });
    else if (step === 1 || (step === 7 && dom % 7 === 1 && dom < 29)) ticks.push({ t, month: '', day: dom });
  }
  return ticks;
};

/** The card opens on the first item that can start now, so the plan is what you see first. */
const initialSelection = (): Selection => {
  const next = nextItems()[0];
  if (next) return { kind: 'bar', id: next.id };
  let best = 0;
  PLACED.forEach((it, i) => {
    if (it.level === 1 && it.t >= PLACED[best].t) best = i;
  });
  return { kind: 'dot', index: best };
};

export const TimelinePanel = () => {
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [panelW, setPanelW] = useState(0);
  const [viewH, setViewH] = useState(0);
  const [view, setViewState] = useState<ScrollView>({ pxPerDay: DEFAULT_SCALE, top: 0 });
  // The ref leads the state, so several wheel events between two renders each
  // build on the one before; `pendingTop` is applied to the scroll after the
  // render that resizes the canvas.
  const viewRef = useRef(view);
  const pendingTop = useRef<number | null>(null);
  const opened = useRef(false);
  const setView = (v: ScrollView) => {
    viewRef.current = v;
    pendingTop.current = v.top;
    setViewState(v);
  };
  const [selected, setSelected] = useState<Selection>(initialSelection);
  const todayDay = useMemo(() => dayNumber(isoToday()) + 0.5, []);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const sc = scrollRef.current;
    if (!root || !sc) return;
    const measure = () => {
      setPanelW(root.clientWidth);
      setViewH(sc.clientHeight);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    ro.observe(sc);
    return () => ro.disconnect();
  }, []);

  // Open centred on Today once the height is known.
  useLayoutEffect(() => {
    if (opened.current || viewH <= 0) return;
    opened.current = true;
    setView(openingView(viewH, todayDay));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewH]);

  useLayoutEffect(() => {
    const sc = scrollRef.current;
    if (sc && pendingTop.current !== null) {
      sc.scrollTop = pendingTop.current;
      pendingTop.current = null;
    }
  });

  // Ctrl or Cmd with the wheel (and a trackpad pinch) zooms about the cursor;
  // a plain wheel scrolls. Bound by hand: React's wheel listener is passive.
  useEffect(() => {
    const sc = scrollRef.current;
    if (!sc) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const h = sc.clientHeight;
      if (h <= 0) return;
      const py = e.clientY - sc.getBoundingClientRect().top;
      setView(zoomAt(viewRef.current, Math.exp(-e.deltaY * 0.0016), py, h));
    };
    sc.addEventListener('wheel', onWheel, { passive: false });
    return () => sc.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onScroll = () => {
    const sc = scrollRef.current;
    if (sc && pendingTop.current === null) viewRef.current = { ...viewRef.current, top: sc.scrollTop };
  };

  const scale = view.pxPerDay;
  const below = panelW > 0 && cardBelow(panelW);
  const geom = useMemo(() => columnGeometry(panelW || 980), [panelW]);
  // Labels are laid out at a stepped scale (never above the real one), so
  // they hold through a zoom and change only at the steps. Dots and bars
  // share one layout per column, so their labels never overlap.
  const layoutScale = layoutScaleFor(scale);
  const labels = useMemo(() => layoutTimelineLabels(PLACED, BARS, layoutScale, geom), [layoutScale, geom]);

  const y = (t: number) => dayY(t, scale);
  const canvasH = canvasHeight(scale);
  const canvasW = GUTTER_W + LANES.length * geom.colW;
  const nowY = y(NOW_DAY);
  const ticks = useMemo(() => dateTicks(scale), [scale]);
  const fit = viewH > 0 ? fitScale(viewH) : 0;
  const zoomedIn = scale > fit * 1.001;
  const zoomBy = (factor: number) => {
    if (viewH > 0) setView(zoomAt(viewRef.current, factor, HEAD_H + (viewH - HEAD_H) / 2, viewH));
  };
  const selectBar = (id: string) => setSelected({ kind: 'bar', id });
  const selDot = selected.kind === 'dot' ? PLACED[selected.index] : undefined;
  const selBar = selected.kind === 'bar' ? BY_ID.get(selected.id) : undefined;
  const ready = panelW > 0;

  return (
    <div ref={rootRef} className={`tl${below ? ' below' : ''}`}>
      <div className="tl-main">
        <div ref={scrollRef} className="tl-scroll" onScroll={onScroll}>
          <div className="tl-heads" style={{ height: HEAD_H, width: canvasW }}>
            {LANES.map((lane, i) => (
              <div key={lane.id} className="tl-head" style={{ left: GUTTER_W + i * geom.colW + TRACK_X - 4, width: geom.colW - TRACK_X }}>
                {lane.label}
              </div>
            ))}
          </div>
          <div className="tl-canvas" style={{ height: canvasH, width: canvasW }}>
            {ready && (
              <>
                <div className="tl-future" style={{ top: nowY, left: GUTTER_W, height: Math.max(0, Math.min(canvasH - nowY, 160)) }} />

                {ticks.map((tk) => (
                  <div key={tk.t} className={`tl-tick${tk.month ? ' major' : ''}`} style={{ top: y(tk.t) }}>
                    <span>
                      {tk.month || tk.day}
                      {tk.year && (
                        <>
                          <br />
                          {tk.year}
                        </>
                      )}
                    </span>
                  </div>
                ))}

                {TIMELINE_PHASES.map((p) => {
                  const a = y(dayNumber(p.from));
                  const b = y(dayNumber(p.to) + 1);
                  return (
                    <button
                      key={p.title}
                      type="button"
                      className={`tl-phase${isFuturePhase(p) ? ' future' : ''}`}
                      style={{ top: a, left: MONTHS_W, height: Math.max(4, b - a - 3) }}
                      title={p.title}
                      onClick={() => viewH > 0 && setView(frameView(dayNumber(p.from), dayNumber(p.to) + 1, viewH))}
                    >
                      {b - a > p.title.length * 5.6 + 10 && <span>{p.title}</span>}
                    </button>
                  );
                })}

                {LANES.map((lane, li) => {
                  const lx = geom.labelX[lane.id];
                  const maxW = geom.labelMaxW[lane.id];
                  return (
                    <div key={lane.id} className="tl-col" style={{ left: GUTTER_W + li * geom.colW, width: geom.colW, height: canvasH }}>
                      <div className="tl-track" style={{ left: TRACK_X, top: y(0), height: Math.max(0, nowY - y(0)) }} />
                      {PLACED.map((it, i) => {
                        if (it.lane !== lane.id) return null;
                        // A refinement shows nothing until the zoom reaches the level before it.
                        if (it.level === 3 && scale < LEVEL_MIN_SCALE[2]) return null;
                        const lines = labels.dots[i];
                        const on = selected.kind === 'dot' && selected.index === i;
                        const select = () => setSelected({ kind: 'dot', index: i });
                        return [
                          <button
                            key={`d${i}`}
                            type="button"
                            className={`tl-dot l${it.level}${on ? ' on' : ''}`}
                            style={{ left: TRACK_X, top: y(it.t) }}
                            title={lines ? undefined : it.title}
                            aria-label={it.title}
                            onClick={select}
                          />,
                          lines > 0 && (
                            <button
                              key={`l${i}`}
                              type="button"
                              className={`tl-label l${it.level}${lines > 1 ? ' two' : ''}${on ? ' on' : ''}`}
                              style={{ left: lx, top: dotLabelTop(it.t, scale), maxWidth: maxW, height: lines * LINE_H }}
                              title={lines > 1 ? it.title : undefined}
                              onClick={select}
                            >
                              {it.title}
                            </button>
                          ),
                        ];
                      })}
                      {BARS.map((bar, i) => {
                        const { item } = bar;
                        if (item.lane !== lane.id || !barVisible(item, scale)) return null;
                        const { top, height } = barExtent(bar, scale);
                        const lines = labels.bars[i];
                        const on = selected.kind === 'bar' && selected.id === item.id;
                        const waits = waitsOnDecision(item);
                        const cls = `l${item.level} s-${item.status}${waits ? ' decision' : ''}${on ? ' on' : ''}`;
                        return [
                          <button
                            key={`b${item.id}`}
                            type="button"
                            className={`tl-bar ${cls}`}
                            style={{ left: barX(bar.row), top, height }}
                            title={lines ? undefined : item.title}
                            aria-label={`${item.title}, ${STATUS_LABEL[item.status]}`}
                            onClick={() => selectBar(item.id)}
                          />,
                          waits && (
                            <span key={`x${item.id}`} className="tl-decision" style={{ left: barX(bar.row), top }} title="Waits on a decision" />
                          ),
                          lines > 0 && (
                            <button
                              key={`t${item.id}`}
                              type="button"
                              className={`tl-label ${cls}${lines > 1 ? ' two' : ''}`}
                              style={{ left: lx, top: barLabelTop(bar.t0, scale) + labels.barShift[i], maxWidth: maxW, height: lines * LINE_H }}
                              title={lines > 1 ? item.title : undefined}
                              onClick={() => selectBar(item.id)}
                            >
                              {item.title}
                            </button>
                          ),
                        ];
                      })}
                    </div>
                  );
                })}

                <div className="tl-now" style={{ top: y(todayDay), width: canvasW }}>
                  <span>Today</span>
                </div>
              </>
            )}
          </div>
        </div>
        <div className="tl-zoom">
          <button type="button" className="tool-btn" aria-label="Zoom out" disabled={!zoomedIn} onClick={() => zoomBy(1 / 1.6)}>
            −
          </button>
          <button type="button" className="tool-btn" aria-label="Zoom in" onClick={() => zoomBy(1.6)}>
            +
          </button>
          {zoomedIn && (
            <button type="button" className="tool-btn" onClick={() => viewH > 0 && setView(fitView(viewH))}>
              Fit
            </button>
          )}
        </div>
      </div>

      <div className="tl-side">
        {selDot && (
          <div className="tl-card">
            <div className="tl-when">{fmtDate(selDot.when)}</div>
            <div className="tl-card-title">{selDot.title}</div>
            {selDot.body && <div className="tl-card-body">{selDot.body}</div>}
          </div>
        )}
        {selBar && <RoadmapCard item={selBar} onSelect={selectBar} />}
      </div>
    </div>
  );
};

/** The card for a roadmap item: what it is, when, its state, and what it waits on. */
const RoadmapCard = ({ item, onSelect }: { item: RoadmapItem; onSelect: (id: string) => void }) => {
  const deps = (item.dependsOn ?? []).map((id) => BY_ID.get(id)).filter((d): d is RoadmapItem => !!d);
  return (
    <div className="tl-card">
      <div className="tl-when">
        {windowLabel(item)}
        <span className={`tl-status s-${item.status}`}>
          {STATUS_LABEL[item.status]}
          {item.status === 'done' && isIsoDate(item.doneOn) ? ` ${fmtDate(item.doneOn)}` : ''}
        </span>
      </div>
      <div className="tl-card-title">{item.title}</div>
      <div className="tl-card-body">{item.body}</div>
      {item.decision && (
        <div className="tl-card-decision">
          <b>Decision</b> {item.decision}
        </div>
      )}
      <div className="tl-card-meta">
        <span className="tl-id">{item.id}</span>
        {deps.length > 0 && (
          <span>
            After{' '}
            {deps.map((d, i) => (
              <span key={d.id}>
                {i > 0 && ', '}
                <button type="button" className={`tl-link s-${d.status}`} onClick={() => onSelect(d.id)}>
                  {d.title}
                </button>
              </span>
            ))}
          </span>
        )}
        {item.gaps && item.gaps.length > 0 && <span>Gaps {item.gaps.join(', ')}</span>}
        {item.prs && item.prs.length > 0 && (
          <span>
            {item.prs.map((n, i) => (
              <span key={n}>
                {i > 0 && ' '}
                <a href={`${PR_URL}${n}`} target="_blank" rel="noreferrer">
                  #{n}
                </a>
              </span>
            ))}
          </span>
        )}
      </div>
    </div>
  );
};
