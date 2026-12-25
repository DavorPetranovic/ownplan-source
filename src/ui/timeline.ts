/**
 * Project timeline shown on the Welcome overlay's Timeline tab: what was built
 * and when, then the dated roadmap.
 *
 * Four lanes (Model, Drawings, Platform, Source release) share one time axis,
 * drawn vertically: time runs top to bottom and each lane is a column.
 * The past is dated from the commit history and drawn as dots; every What's
 * New entry joins it as fine detail. The future is the roadmap
 * (src/ui/roadmap.json through roadmap.ts): each item is a bar over its
 * planned window, coloured by status, on the same axis.
 *
 * Detail by zoom: each item has a level. Level 1 is a key date, level 2 a
 * feature, level 3 a refinement. `layoutTimelineLabels` gives a label to as
 * many dots and bars as fit at the current scale, key dates first, so zooming
 * in on an area reveals the finer items there.
 *
 * CURATED like whatsnew.ts: when a roadmap item ships, record it with
 * `npm run roadmap -- status <id> done`; add a dated milestone here only for
 * work that never was a roadmap item.
 */
import { ROADMAP, ROADMAP_ITEMS, type Lane, type Level, type RoadmapItem } from './roadmap';
import { WHATS_NEW } from './whatsnew';

export type { Lane, Level } from './roadmap';

export interface TimelineItem {
  /** ISO `YYYY-MM-DD` ship date. */
  when: string;
  lane: Lane;
  level: Level;
  title: string;
  body?: string;
}

export interface TimelinePhase {
  from: string;
  to: string;
  title: string;
}

export const LANES: readonly { id: Lane; label: string }[] = [
  { id: 'model', label: 'Model' },
  { id: 'drawings', label: 'Drawings' },
  { id: 'platform', label: 'Platform' },
  { id: 'open', label: 'Source release' },
];

export const TIMELINE_START = '2026-06-18';

/** Whole days from the first commit to an ISO date. */
export const dayNumber = (iso: string): number => {
  const utc = (s: string) => {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((utc(iso) - utc(TIMELINE_START)) / 86_400_000);
};

const m = (when: string, lane: Lane, level: Level, title: string, body?: string): TimelineItem => ({
  when,
  lane,
  level,
  title,
  body,
});

/** Hand-written milestones: the months before What's New began, and the key dates since. */
const MILESTONES: readonly TimelineItem[] = [
  // Model
  m('2026-06-18', 'model', 1, 'First commit', 'A parametric direct-modelling kernel: draw on the plan, the 3D model follows.'),
  m('2026-06-20', 'model', 2, 'Groups and links', 'Elements gather into groups, and links hold edges at a set distance from each other.'),
  m('2026-06-22', 'model', 2, 'Storeys, pens and materials'),
  m('2026-06-26', 'model', 2, 'Solid operations', 'Add, subtract and intersect solids, and walls that join at their corners.'),
  m('2026-06-30', 'model', 2, 'Linked instances', 'Place one definition many times; an edit to one reaches the rest.'),
  m('2026-07-01', 'model', 3, 'Mirror, copy and array'),
  m('2026-07-04', 'model', 2, 'Renovation statuses', 'Existing, demolished and new work, filtered and styled per view.'),
  m('2026-07-07', 'model', 2, 'Arcs and curved edges'),
  m('2026-07-08', 'model', 2, 'Revolve, sweep and loft', 'Curved walls, fillets, tapered extrusions and three new solid types in two days.'),
  m('2026-07-10', 'model', 2, 'Terrain from a survey', "A surveyor's DXF becomes a 3D site, with material regions and an editable boundary."),
  m('2026-07-11', 'model', 2, 'Variables on instances'),
  m('2026-07-12', 'model', 3, 'Corners held by links'),
  m('2026-07-13', 'model', 1, 'Object editor', 'Compose a parametric object from members and variables, then place it as a live instance.'),
  m('2026-07-13', 'model', 3, 'Calculated variables and limits'),
  m('2026-08-07', 'model', 1, 'Doors, windows and stairs', 'Wall openings, stairs and statutory area classes enter the model.'),
  m('2026-11-13', 'model', 2, 'Walls join cleanly', 'Crossings, overshoots and three-way junctions join without holes; one wall per run.'),
  m('2026-11-17', 'model', 1, 'Stairs in 3D', 'Tread, riser and concrete as separate parts, counted from the storey height and the going.'),
  m('2026-11-20', 'model', 2, 'Twenty openings authored by AI', 'An experiment: an agent built twenty door and window types from photos.'),
  m(
    '2026-11-21',
    'model',
    1,
    'Roofs end to end',
    'A Roof element and tool, roofs over walls and on any footprint with a pitch per edge, roof plans, walls trimmed to the roof, gutters, downpipes and skylights.',
  ),
  m('2026-11-21', 'model', 2, 'Rooms, slabs and wall types', 'Rooms with a room schedule, slabs with build-ups and holes, and wall types with skins.'),
  m(
    '2026-11-21',
    'model',
    2,
    'Site envelope, surfaces, cut and fill',
    'Height plane, setbacks, existing and finished ground, surface classes, roof catchment and cut and fill.',
  ),

  // Drawings
  m('2026-06-22', 'drawings', 1, 'Sheets and vector export', 'Views on paper at scale, exported as SVG and PDF, with dimensions, text and area labels.'),
  m('2026-06-22', 'drawings', 3, 'Area schedule and shadow study'),
  m('2026-06-23', 'drawings', 3, 'Text styles and project information'),
  m('2026-06-28', 'drawings', 2, 'Plan fills and hatch patterns'),
  m('2026-07-03', 'drawings', 3, 'Dimension styles'),
  m('2026-07-10', 'drawings', 2, 'Hidden-line plans of curved solids'),
  m('2026-07-11', 'drawings', 3, 'Saved 3D views'),
  m('2026-07-18', 'drawings', 1, 'Layouts and live sections', 'Master layouts with titleblocks, numbered drawings, and section lines that open a live section.'),
  m('2026-07-26', 'drawings', 2, 'Sections on sheets', 'True hidden-line sections, placed on sheets and exported.'),
  m('2026-11-01', 'drawings', 1, 'Documentation workspace', 'One model documented from a Navigator of views, sheets and issue sets, with every issue kept in history.'),
  m('2026-11-10', 'drawings', 2, 'Plan cut and view range', 'Plans are cut from the 3D model at a set height, with a view range and plan regions.'),
  m(
    '2026-11-21',
    'drawings',
    1,
    'Elevations and annotations',
    'Named elevations with markers on the plan, and dimensions, levels, notes, leaders and tags on sections and elevations, all printed.',
  ),

  // Platform
  m('2026-06-22', 'platform', 3, 'Menus, command palette, Navigator'),
  m('2026-07-02', 'platform', 1, 'Live online', 'Deployed with a shared online demo anyone can open.'),
  m('2026-07-06', 'platform', 3, 'Owner sign-in'),
  m('2026-07-07', 'platform', 2, 'Requests and an agent harness', 'Bug reports and requests become threads an AI agent session answers with a commit.'),
  m('2026-08-07', 'platform', 1, 'Goal set: time to sign', 'The measure becomes how long a drawing set takes to reach a signature, tested by reproducing real council sets.'),
  m('2026-08-26', 'platform', 3, 'Harness the Red Pen memo'),
  m('2026-09-06', 'platform', 2, 'Corrections are the AI channel', "The designer marks up in the app; an agent session resolves each correction. No model calls inside the app."),
  m('2026-11-08', 'platform', 1, 'Accounts and projects', 'Invites, private saves, and as many projects as you like.'),
  m('2026-11-09', 'platform', 2, 'Modular block system', 'Geometry engines sit in swappable slots, each tested against open-source candidates.'),
  m('2026-11-20', 'platform', 2, 'A workspace page per project', 'A concept project on its own address: the model, its sheets and its documents on one page.'),
  m(
    '2026-11-21',
    'platform',
    2,
    'Thirty-four merges in a day',
    'Agent sessions closed most of the capability gap map in one day: roofs, elevations, rooms, slabs, site, review and export.',
  ),
  m('2026-11-21', 'platform', 2, 'DXF and IFC export', 'Plans and sheets go out as DXF, and the model as IFC4 for consultants and certifiers.'),
  m('2026-11-21', 'platform', 3, 'Selection table', 'Every selected element in one table, edited together.'),
];

/** Lane and level for What's New entries that are more than a refinement. */
const NEWS_META: Readonly<Record<string, readonly [Lane, Level]>> = {
  'Import 3D models': ['model', 2],
  'Image underlays': ['drawings', 2],
  'Tilted extrusions': ['model', 2],
  'Project-global parameters': ['model', 3],
  'Statutory area classes': ['drawings', 2],
  'Bigger online saves': ['platform', 3],
  'Your saves are private': ['platform', 2],
  'Doors and windows stay with their wall': ['model', 2],
  'Workspace arrangement familiar to BIM users': ['drawings', 2],
  'Trace is a view setting; edit view presets': ['drawings', 2],
  'Terrain in solid operations': ['model', 2],
  'Calculated parameters': ['model', 2],
  'Door and Window tools': ['model', 2],
  'Action palettes move to icons': ['drawings', 2],
  'Tool settings are saved with the project': ['platform', 3],
  'Paste images into requests': ['platform', 3],
  // 2026-11-20..21: the gap closing day.
  'Doors and windows in 3D, as objects you can edit': ['model', 2],
  'A timeline of the project': ['platform', 3],
  'Review corrections and sign-off': ['platform', 1],
  'Printed plans show fills, hatches and placed objects': ['drawings', 2],
  '3D views on sheets': ['drawings', 2],
  'Shadow diagrams for 21 June': ['drawings', 2],
  'Levels on drawings': ['drawings', 3],
  'Fixtures and furniture': ['model', 2],
  'Railings and balustrades': ['model', 2],
  'Section markers, scale bars and north points print': ['drawings', 3],
  'Leaders, keynotes, legends, revision clouds and tags': ['drawings', 3],
  'Dimensions and notes on sections and elevations': ['drawings', 3],
  'Elevations, with markers on the plan': ['drawings', 3],
  'Roof plans': ['drawings', 3],
  'Save never overwrites newer work': ['platform', 3],
  'Number fields apply when you leave them': ['platform', 3],
  'DXF export': ['platform', 3],
  'IFC export': ['platform', 3],
  // 2026-12: waiting on the plan date for the next review.
  'Create your own account': ['platform', 3],
  'Build your own schedules': ['drawings', 3],
  'Text boxes': ['drawings', 3],
  'PDFs as drawn': ['drawings', 3],
  'Choose lines or picture when you place a PDF': ['drawings', 3],
  'Placed PDF pages stay sharp': ['drawings', 3],
  'Place a PDF, image or DXF in a 2D drawing': ['drawings', 3],
  'Bring to front, send to back, and text backgrounds': ['drawings', 3],
  'Plan display by storey, and for placed objects': ['drawings', 3],
  'Realistic light and effects in 3D': ['drawings', 3],
  'Daylight, sky and reflections in 3D': ['drawings', 3],
  'Placed objects stand at their storey in sections': ['drawings', 3],
  'Schedules and markers on sheets read better': ['drawings', 3],
  'Drawings end at the ground line': ['drawings', 3],
  'Stronger cut lines and dashed door swings': ['drawings', 3],
  'Columns have a length in schedules': ['drawings', 3],
};

/** What's New entries already told by a hand-written milestone. */
const NEWS_COVERED: ReadonlySet<string> = new Set([
  'Layout sheets & drawings',
  'Documentation workspace',
  'Projects',
  'Invite colleagues',
  'Walls join cleanly, one wall per run',
  'Stairs in 3D as tread, riser and concrete; a stair editor',
]);

const DRAWINGS_WORDS = /sheet|view|section|plan cut|style|fill|navigator|storey settings/i;

/** Every shipped item: milestones plus What's New. */
export const TIMELINE_ITEMS: readonly TimelineItem[] = [
  ...MILESTONES,
  ...WHATS_NEW.filter((e) => !NEWS_COVERED.has(e.title)).map((e): TimelineItem => {
    const meta = NEWS_META[e.title];
    return {
      // An entry shipped after the plan was last reviewed sits on the plan date
      // until the next review moves it; the Welcome popup still uses its own date.
      when: e.date < ROADMAP.asOf ? e.date : ROADMAP.asOf,
      lane: meta?.[0] ?? (DRAWINGS_WORDS.test(e.title) ? 'drawings' : 'model'),
      level: meta?.[1] ?? 3,
      title: e.title,
      body: e.body,
    };
  }),
];

/** The day the plan was last reviewed: the end of the past, the start of the roadmap. */
export const TIMELINE_NOW: string = ROADMAP.asOf;
/** Axis position of the plan date: the end of that day. */
export const NOW_DAY = dayNumber(TIMELINE_NOW) + 1;

export const TIMELINE_PHASES: readonly TimelinePhase[] = [
  { from: '2026-06-18', to: '2026-07-16', title: 'Modelling kernel' },
  { from: '2026-07-17', to: '2026-07-26', title: 'Sites and sheets' },
  { from: '2026-08-07', to: '2026-09-06', title: 'Review and sign' },
  { from: '2026-10-11', to: '2026-11-08', title: 'Documentation workspace' },
  { from: '2026-11-10', to: '2026-11-19', title: 'Building elements' },
  { from: '2026-11-20', to: '2026-11-22', title: 'Closing the gaps' },
  // The plan.
  { from: '2026-11-23', to: '2026-11-30', title: 'Follow-ups' },
  { from: '2026-12-01', to: '2026-12-19', title: 'Source release and a first project' },
  { from: '2027-01-04', to: '2027-02-26', title: 'First review, project addresses' },
  { from: '2027-03-01', to: '2027-06-30', title: 'Project tools' },
];

/** A phase still running or ahead of the plan date (it ends after `now`). */
export const isFuturePhase = (p: TimelinePhase, now: string = TIMELINE_NOW): boolean => p.to > now;

export interface PlacedItem extends TimelineItem {
  /** Position on the axis, in days from the first commit. */
  t: number;
}

/**
 * Every shipped item with its axis position, in date order. Items of one day
 * in one lane share the day's width, in the order they are written, so a
 * deep zoom separates them.
 */
export const placeItems = (items: readonly TimelineItem[] = TIMELINE_ITEMS): PlacedItem[] => {
  const slots = new Map<string, number>();
  const counts = new Map<string, number>();
  for (const it of items) {
    const key = `${it.when}:${it.lane}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const placed = items.map((it): PlacedItem => {
    const key = `${it.when}:${it.lane}`;
    const i = slots.get(key) ?? 0;
    slots.set(key, i + 1);
    return { ...it, t: dayNumber(it.when) + i / (counts.get(key) ?? 1) };
  });
  return placed.sort((a, b) => a.t - b.t || a.level - b.level);
};

export interface PlacedBar {
  item: RoadmapItem;
  /** Axis span: from the start of the first day to the end of the last. */
  t0: number;
  t1: number;
  /** Bar row inside the lane, 0 on the lane's track. */
  row: number;
}

/**
 * Roadmap items as bars, packed per lane into the fewest rows so no two bars
 * of a row overlap. Dropped items are left out. The packing depends only on
 * the dates, so bars keep their rows through every zoom.
 */
export const placeBars = (items: readonly RoadmapItem[] = ROADMAP_ITEMS): PlacedBar[] => {
  const bars = items
    .filter((it) => it.status !== 'dropped')
    .map((item) => ({ item, t0: dayNumber(item.start), t1: dayNumber(item.end) + 1, row: 0 }))
    .sort((a, b) => a.t0 - b.t0 || a.item.level - b.item.level || a.item.id.localeCompare(b.item.id));
  const rowEnds = new Map<Lane, number[]>();
  for (const bar of bars) {
    const ends = rowEnds.get(bar.item.lane) ?? [];
    let r = ends.findIndex((end) => end <= bar.t0);
    if (r < 0) r = ends.length;
    ends[r] = bar.t1;
    rowEnds.set(bar.item.lane, ends);
    bar.row = r;
  }
  return bars;
};

/** Bar rows per lane (at least one, so every lane keeps its track). */
export const barRows = (bars: readonly PlacedBar[]): Record<Lane, number> => {
  const rows = { model: 1, drawings: 1, platform: 1, open: 1 } as Record<Lane, number>;
  for (const b of bars) rows[b.item.lane] = Math.max(rows[b.item.lane], b.row + 1);
  return rows;
};

/** Axis length in days: the past, then the roadmap to its last planned day. */
export const TOTAL_DAYS = Math.max(
  NOW_DAY,
  ...ROADMAP_ITEMS.map((it) => dayNumber(it.end) + 1),
  ...TIMELINE_PHASES.map((p) => dayNumber(p.to) + 1),
);


/** Scale (pixels per day) from which a level may show its label. */
export const LEVEL_MIN_SCALE: Readonly<Record<Level, number>> = { 1: 0, 2: 8, 3: 18 };

/** An item that waits on a decision from the owner: planned or blocked, with a decision written. */
export const waitsOnDecision = (item: RoadmapItem): boolean =>
  !!item.decision && (item.status === 'planned' || item.status === 'blocked');

/**
 * Whether a roadmap bar is drawn at this scale. A refinement (level 3) shows
 * from the scale of level 2, except an item that waits on a decision, which
 * shows at every scale so the decision is never hidden.
 */
export const barVisible = (item: RoadmapItem, pxPerDay: number): boolean =>
  item.level < 3 || pxPerDay >= LEVEL_MIN_SCALE[2] || waitsOnDecision(item);

/** Estimated text width: key dates are set a size up and semibold. */
export const labelWidth = (title: string, level: Level = 2): number => 4 + title.length * (level === 1 ? 6.9 : 6);

/*
 * Vertical geometry. Time runs top to bottom: the lanes are columns side by
 * side under sticky heads, a month scale runs down the left edge, and labels
 * sit to the right of their dot or bar. TimelinePanel draws with these, and
 * the label layout uses them, so the tests check what is drawn.
 */
/** Height of the sticky row of column heads. */
export const HEAD_H = 28;
/** Room above the first day and under the last. */
export const PAD_TOP = 12;
/** Width of the left edge: the month scale, then the phase brackets. */
export const MONTHS_W = 40;
export const PHASE_W = 16;
export const GUTTER_W = MONTHS_W + PHASE_W;
/** Allowance for the scroll bar of the timeline. */
export const SCROLLBAR_W = 14;
/** The item card: a side panel this wide, or under the timeline when the panel is narrower than NARROW_W. */
export const CARD_W = 270;
export const CARD_GAP = 20;
export const NARROW_W = 700;
/** In a column: the track (dots and bar row 0), the step between bar rows, the gap before labels. */
export const TRACK_X = 10;
export const BAR_COL_W = 10;
export const LABEL_DX = 10;
/** One line of label text, and the space kept between two labels. */
export const LINE_H = 15;
export const LABEL_GAP_Y = 3;
/** A label wraps to two lines at most; the rest is cut with an ellipsis. */
export const MAX_LABEL_LINES = 2;

const EDGE_DAYS = 5;
/** Room after the last bar. */
const TAIL_DAYS = 20;
/** The axis, in days from the first commit. */
export const AXIS_START = -EDGE_DAYS;
export const AXIS_END = TOTAL_DAYS + TAIL_DAYS;

/** Whether the item card goes under the timeline (narrow panel) instead of beside it. */
export const cardBelow = (panelW: number): boolean => panelW < NARROW_W;

export interface ColumnGeometry {
  /** Width of one lane's column. */
  colW: number;
  /** Left of the labels in each column, from the column's left. */
  labelX: Record<Lane, number>;
  /** Room for a label's text in each column. */
  labelMaxW: Record<Lane, number>;
}

/** Column widths and label room for a Timeline panel `panelW` px wide. */
export const columnGeometry = (panelW: number, rows: Record<Lane, number> = barRows(placeBars())): ColumnGeometry => {
  const timelineW = cardBelow(panelW) ? panelW : panelW - CARD_W - CARD_GAP;
  const colW = Math.max(72, Math.floor((timelineW - GUTTER_W - SCROLLBAR_W) / LANES.length));
  const labelX = {} as Record<Lane, number>;
  const labelMaxW = {} as Record<Lane, number>;
  for (const { id } of LANES) {
    labelX[id] = TRACK_X + (Math.max(1, rows[id]) - 1) * BAR_COL_W + LABEL_DX;
    labelMaxW[id] = Math.max(24, colW - labelX[id] - 4);
  }
  return { colW, labelX, labelMaxW };
};

/** Lines a label takes in `maxW` px: one if it fits, else two (cut with an ellipsis if still longer). */
export const labelLines = (title: string, level: Level, maxW: number): number =>
  labelWidth(title, level) <= maxW ? 1 : MAX_LABEL_LINES;

/** Top of the canvas row for day `t` at `scale` px per day. */
export const dayY = (t: number, scale: number): number => (t - AXIS_START) * scale + PAD_TOP;
/** The day at canvas row `y`. */
export const yDay = (y: number, scale: number): number => (y - PAD_TOP) / scale + AXIS_START;
/** Canvas height at a scale: the whole axis. */
export const canvasHeight = (scale: number): number => dayY(AXIS_END, scale) + PAD_TOP;

/** A dot's label: its first line centred on the dot. */
export const dotLabelTop = (t: number, scale: number): number => dayY(t, scale) - LINE_H / 2;
/** A bar's label: level with the top of the bar. */
export const barLabelTop = (t0: number, scale: number): number => dayY(t0, scale) - 2;
/** A bar's extent: from the start of its first day to the end of its last, at the scale. */
export const barExtent = (bar: PlacedBar, scale: number): { top: number; height: number } => ({
  top: dayY(bar.t0, scale),
  height: (bar.t1 - bar.t0) * scale,
});
/** A bar's horizontal place in its column: bar rows stand side by side. */
export const barX = (row: number): number => TRACK_X + row * BAR_COL_W;

/**
 * The scale labels are laid out at: the drawn scale stepped down to a power
 * of 1.1, so labels hold through a zoom and change only at the steps. Laying
 * out at a smaller scale is safe: items only move further apart when drawn at
 * the real one, while label heights stay the same.
 */
export const layoutScaleFor = (pxPerDay: number): number =>
  pxPerDay > 0 ? Math.pow(1.1, Math.floor(Math.log(pxPerDay) / Math.log(1.1))) : 0;

export interface LabelLayout {
  /** One entry per placed item: lines of its label, 0 for a dot without a label. */
  dots: number[];
  /** One entry per bar: lines of its label, 0 for a bar without a label. */
  bars: number[];
  /** One entry per bar: how far its label slid down along the bar, in px from barLabelTop. */
  barShift: number[];
}

/** A bar's label may slide down its bar in steps of one line, so bars that start together each keep a label. */
export const BAR_LABEL_STEP = LINE_H + LABEL_GAP_Y;

/**
 * Which past items and which roadmap bars get a label at this scale, in one
 * collision pass per column, so no two drawn labels (dot or bar) overlap.
 *
 * Each label is a rectangle to the right of its mark: from the column's label
 * edge, as wide as its text (up to the column), one or two lines tall from
 * dotLabelTop or barLabelTop. A dot label has one place and is drawn there
 * or not at all. A bar label tries its bar's top first, then slides down the
 * bar a line at a time while it stays beside the bar. An item without a
 * label keeps its mark and its tooltip.
 *
 * Priority: key dates first (level 1, then 2, then 3). Within a level, bars
 * come before dots, so the plan ahead keeps its labels near the Today line
 * and a past item drops to its tooltip; then by time. The order depends only
 * on the data, so the result is the same wherever the view is scrolled and
 * changes only with the scale and the column width.
 */
export const layoutTimelineLabels = (
  placed: readonly PlacedItem[],
  bars: readonly PlacedBar[],
  pxPerDay: number,
  geom: ColumnGeometry = columnGeometry(980),
): LabelLayout => {
  const out: LabelLayout = {
    dots: new Array<number>(placed.length).fill(0),
    bars: new Array<number>(bars.length).fill(0),
    barShift: new Array<number>(bars.length).fill(0),
  };
  const taken = new Map<Lane, LabelRect[]>();
  type Entry = { kind: 0 | 1; i: number; level: Level; t: number };
  const entries: Entry[] = [
    ...bars.map((b, i): Entry => ({ kind: 0, i, level: b.item.level, t: b.t0 })),
    ...placed.map((p, i): Entry => ({ kind: 1, i, level: p.level, t: p.t })),
  ].sort((a, b) => a.level - b.level || a.kind - b.kind || a.t - b.t);
  for (const e of entries) {
    if (pxPerDay < LEVEL_MIN_SCALE[e.level]) continue;
    const { lane, title, level } = e.kind === 0 ? bars[e.i].item : placed[e.i];
    if (e.kind === 0 && !barVisible(bars[e.i].item, pxPerDay)) continue;
    const list = taken.get(lane) ?? [];
    const top = e.kind === 0 ? barLabelTop(bars[e.i].t0, pxPerDay) : dotLabelTop(placed[e.i].t, pxPerDay);
    const bottom = e.kind === 0 ? dayY(bars[e.i].t1, pxPerDay) : -Infinity;
    for (let shift = 0; ; shift += BAR_LABEL_STEP) {
      const r = labelRect(title, level, lane, top + shift, geom);
      if (shift > 0 && r.y1 > bottom) break;
      if (list.some((q) => rectsMeet(r, q, LABEL_GAP_Y))) {
        if (e.kind === 0) continue;
        break;
      }
      list.push(r);
      taken.set(lane, list);
      if (e.kind === 0) {
        out.bars[e.i] = r.lines;
        out.barShift[e.i] = shift;
      } else out.dots[e.i] = r.lines;
      break;
    }
  }
  return out;
};

export interface LabelRect {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  lines: number;
}

/** The rectangle a label takes in its column, `top` px down the canvas. */
export const labelRect = (title: string, level: Level, lane: Lane, top: number, geom: ColumnGeometry): LabelRect => {
  const maxW = geom.labelMaxW[lane];
  const lines = labelLines(title, level, maxW);
  const x0 = geom.labelX[lane];
  return { x0, x1: x0 + Math.min(maxW, labelWidth(title, level)), y0: top, y1: top + lines * LINE_H, lines };
};

/** Whether two rectangles intersect, or come closer than `gap` px top to bottom. */
export const rectsMeet = (a: LabelRect, b: LabelRect, gap = 0): boolean =>
  a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 + gap && b.y0 < a.y1 + gap;

/*
 * Scroll and zoom. The timeline scrolls natively; Ctrl or Cmd with the wheel
 * zooms the scale about the cursor. A view is the scale and the scroll top.
 */
export interface ScrollView {
  /** Pixels per day. */
  pxPerDay: number;
  /** Scroll top of the timeline, in pixels. */
  top: number;
}

/** The scale the tab opens at: about four months in a laptop-sized overlay. */
export const DEFAULT_SCALE = 5;
export const MAX_SCALE = 1000;
/** The share of the visible height above Today when the tab opens. */
export const TODAY_AT = 0.4;

/** The scale at which the whole axis fits a timeline `viewH` px tall. */
export const fitScale = (viewH: number): number =>
  Math.max(0.05, (viewH - HEAD_H - 2 * PAD_TOP) / (AXIS_END - AXIS_START));

export const clampScale = (scale: number, viewH: number): number =>
  Math.min(MAX_SCALE, Math.max(fitScale(viewH), scale));

/** Keep a scroll top inside the content. */
export const clampTop = (top: number, scale: number, viewH: number): number =>
  Math.max(0, Math.min(canvasHeight(scale) + HEAD_H - viewH, top));

/** The day at `py` px down the timeline's visible area (the heads take the top HEAD_H). */
export const dayAt = (v: ScrollView, py: number): number => yDay(v.top + py - HEAD_H, v.pxPerDay);

/** Zoom by `factor` (over 1 zooms in), keeping the day under `py` in place. */
export const zoomAt = (v: ScrollView, factor: number, py: number, viewH: number): ScrollView => {
  const day = dayAt(v, py);
  const scale = clampScale(v.pxPerDay * factor, viewH);
  return { pxPerDay: scale, top: clampTop(dayY(day, scale) - (py - HEAD_H), scale, viewH) };
};

/** The view the tab opens on: Today at TODAY_AT of the height, the recent past above, the next months below. */
export const openingView = (viewH: number, today: number): ScrollView => {
  const scale = clampScale(DEFAULT_SCALE, viewH);
  return { pxPerDay: scale, top: clampTop(dayY(today, scale) - (viewH - HEAD_H) * TODAY_AT, scale, viewH) };
};

/** The whole axis in view. */
export const fitView = (viewH: number): ScrollView => ({ pxPerDay: fitScale(viewH), top: 0 });

/** A span of days framed with a margin (a phase caption's click). */
export const frameView = (from: number, to: number, viewH: number): ScrollView => {
  const pad = Math.max(2, (to - from) * 0.12);
  const scale = clampScale((viewH - HEAD_H) / (to - from + 2 * pad), viewH);
  return { pxPerDay: scale, top: clampTop(dayY(from - pad, scale), scale, viewH) };
};
