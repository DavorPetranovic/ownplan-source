/**
 * Annotation print primitives (V16): flatten a plan view's annotations —
 * text notes (autotext-resolved), dimensions (linear/aligned/rotated +
 * radius), area labels, room tags, live schedule tables, tags — into a neutral list of
 * LINES and TEXTS that both sheet emitters (svg.ts, pdf.ts) draw verbatim.
 *
 * Everything an annotation *says* is derived through the same core helpers
 * the canvas renders with (`daScheduleRows`, `dimensionValue`,
 * `resolveAutotext`, …), so a printed value can never disagree with the
 * screen. Geometry is emitted in MODEL coordinates (the emitters place it
 * through `placeModelPointOnPaper` like all other plan content, so viewport
 * crops clip annotations exactly like linework); text heights are emitted in
 * PAPER mm — text is the one thing sized to the sheet, not the world.
 *
 * Size semantics mirror `render/scene2d/textSize.ts`: a `model`-space note of
 * height h prints at h/scale paper-mm (constant at the nominal 1:100 plot
 * scale); a `paper`-space note prints at h paper-mm at any drawing scale.
 */
import type { Annotation, SceneModel, Id, View, DimensionAnno, TextAnno, ScheduleTable, Viewport, Sheet } from '../types';
import { drawingNumberOf } from '../doc/numbering';
import { wallTypeScheduleRows, WALL_TYPE_SCHEDULE_COLUMNS, WALL_TYPE_SCHEDULE_WIDTH } from '../wall/wallTypes';
import type { Vec2 } from '../geometry/vec2';
import { buildLevelIndex, isTextOnLevel } from '../model';
import {
  dimensionGeometry,
  dimensionText,
  extrusionAreaMm2,
  extrusionCentroid,
  resolveDimStyle,
  resolveDimTextStyle,
  resolveTextStyle,
  tagText,
} from '../annotation/measure';
import { resolveAutotext } from '../annotation/autotext';
import type { TextFace } from '../text/fonts';
import { hasRuns, layoutNote, underlineOf, UNDERLINE_WEIGHT, type NoteLayout } from '../text/richText';
import { hasBox, noteFrameBoundary } from '../text/textBox';
import { daScheduleRows } from '../schedule/area';
import { siteScheduleTable, SITE_TABLE_TITLES, type ScheduleTableData } from '../schedule/tables';
import { projectScheduleData, scheduleDrawingRect, scheduleDrawingSize } from '../schedule/project';
import { scheduleAnnoTable } from '../schedule/docTables';
import { hiddenLayerMap, resolveViewSettings, viewScaleOf } from '../doc/viewSettings';
import {
  roomLevelId,
  roomScheduleColumns,
  roomScheduleRows,
  roomScheduleWidth,
  roomTagLines,
  roomTagPoint,
  roomsOf,
} from '../rooms';
import { elevationMarkerGlyph, elevationMarkerOnLevel, sectionMarkerGlyph, ELEVATION_MARKER_MM, SECTION_MARKER_MM } from '../view/elevations';
import { viewRefLabel } from '../layout/drawingRefs';
import { renoContext, isRenoHidden, renoStyle, statusOf, type RenoContext } from '../renovation';
import { isRoofPlanView } from '../roofs/roofPlan2d';
import { annoShownInView, hostOf } from '../annotation/viewHost';
import type { IssueTextContext } from '../layout/sheetText';
import { siteMarksPrint, siteWallsPrint, siteLevelsOn, siteLevelsPrint, terrainsOnPlan, sectionGridPrint } from '../site/siteMarks';
import { LEVEL_0_ID } from '../types';
import { isKitAnno, kitAnnoOnLevel, kitAnnoPrintSet, pushKeynoteLegend, pushLeaders, textLeaderHalfExtents } from '../annotation/annoKit';
import { isLevelAnnotation, levelPrimitives, datumOffsetOf, type SpotPlan } from '../annotation/levels';
import type { LevelAnnotation } from '../types';
import {
  printTextCentre,
  textBackgroundPadding,
  textBackgroundRing,
  textHalfExtents,
  textHasBackground,
  textLineWidth,
  textPaperHeight,
  textStyleFace,
  textBoxBackgroundRings,
  TEXT_BG_PAD_MM,
  TEXT_BG_PAPER,
} from '../annotation/textBackground';
import { annoStackOn } from '../view/annoStack';

/** Elevation marker ink on paper (v84). */
export const ELEVATION_MARKER_INK = '#1e293b';

/**
 * The elevation markers a plan view prints (v84): exterior markers on every
 * storey, an interior marker on its own storey, honouring the view's hidden
 * layers and renovation filter like the canvas does.
 */
const pushElevationMarkers = (
  m: SceneModel,
  view: View,
  levelId: Id,
  scale: number,
  hidden: Record<Id, boolean>,
  out: AnnoPrintSet,
  refs: boolean,
  sections: boolean,
  namesWere = false,
): void => {
  const reno = renoContext(m, resolveViewSettings(view, m).renovationFilterId);
  const ink = ELEVATION_MARKER_INK;
  for (const line of Object.values(m.sectionLines)) {
    if ((line.layerId && hidden[line.layerId]) || isRenoHidden(line, reno)) continue;
    // The sheet reference of the drawing the marker drives (G19): "2/A-201".
    const ref = refs ? viewRefLabel(m, line.viewId) : null;
    if (!line.marker) {
      if (!sections) continue;
      // Section markers (G19) show on every storey, as on the canvas.
      const s = sectionMarkerGlyph(line, scale);
      if (!s) continue;
      out.lines.push({ a: s.line[0], b: s.line[1], color: ink, weight: SECTION_MARKER_MM.lineWeight });
      for (const [a, b] of s.stubs) out.lines.push({ a, b, color: ink, weight: SECTION_MARKER_MM.stubWeight });
      for (const h of s.heads) {
        h.circle.forEach((p, i) => out.lines.push({ a: p, b: h.circle[(i + 1) % h.circle.length], color: ink, weight: SECTION_MARKER_MM.weight }));
        out.fills.push({ ring: h.pointer, color: ink });
        out.texts.push({ at: h.label.at, text: h.label.text, height: h.label.height, color: ink, anchor: 'middle' });
        if (ref) out.texts.push({ at: h.refAt, text: ref, height: SECTION_MARKER_MM.ref, color: ink, anchor: 'middle' });
      }
      continue;
    }
    if (!elevationMarkerOnLevel(line, levelId)) continue;
    const g = elevationMarkerGlyph(line, scale);
    if (!g) continue;
    g.circle.forEach((p, i) => out.lines.push({ a: p, b: g.circle[(i + 1) % g.circle.length], color: ink, weight: ELEVATION_MARKER_MM.weight }));
    out.fills.push({ ring: g.pointer, color: ink });
    if (g.extent) out.lines.push({ a: g.extent[0], b: g.extent[1], color: ink, weight: ELEVATION_MARKER_MM.extentWeight });
    out.texts.push({ at: namesWere ? g.labelWas : g.label.at, text: g.label.text, height: g.label.height, color: ink, anchor: 'middle' });
    if (ref) out.texts.push({ at: g.refAt, text: ref, height: SECTION_MARKER_MM.ref, color: ink, anchor: 'middle' });
  }
};

export interface AnnoPrintLine {
  a: Vec2; // model mm
  b: Vec2;
  color: string;
  /** Stroke weight in paper mm. */
  weight: number;
  /** The element the line belongs to, when known (a note's underline). */
  id?: Id;
}

export interface AnnoPrintText {
  at: Vec2; // model mm — the anchor point
  text: string;
  /** Glyph height in paper mm. */
  height: number;
  color: string;
  anchor: 'start' | 'middle' | 'end';
  /** Font, weight and slant (a text style's); absent = regular Sans. */
  face?: TextFace;
  /** CCW rotation about `at` in model space (radians); absent = upright. */
  rotation?: number;
  /** The element the text belongs to, when known: the DXF writer names its layer from it. */
  id?: Id;
}

/** A filled model-space polygon (v84: the elevation marker's pointer). */
export interface AnnoPrintFill {
  ring: Vec2[]; // model mm, first point not repeated
  color: string;
  /** A text background (v106): paper white, which the DXF writer keeps white (ACI 255). */
  paper?: boolean;
  /** The element the fill belongs to, when known. */
  id?: Id;
}

export interface AnnoPrintSet {
  lines: AnnoPrintLine[];
  texts: AnnoPrintText[];
  fills: AnnoPrintFill[];
}

const DIM_INK = '#334155';
const LABEL_INK = '#475569';
const RULE_INK = '#94a3b8';

/**
 * Push the paper background of a text placed at `at` by its baseline (v106):
 * a ring round its estimated box, `pad` paper mm clear, drawn before the text.
 * A styled text's box is as wide as its face measures it.
 */
const pushTextBackground = (
  out: AnnoPrintSet,
  id: Id,
  at: Vec2,
  text: string,
  paperH: number,
  rotation: number,
  pad: number,
  scale: number,
  face?: TextFace,
): void => {
  const hModel = paperH * scale;
  out.fills.push({
    ring: textBackgroundRing(printTextCentre(at, hModel, rotation), rotation, textHalfExtents(text, hModel, face), pad, scale),
    color: TEXT_BG_PAPER,
    paper: true,
    id,
  });
};

/** Push one dimension's full graphic (witness, line, ticks, number). */
const pushDimension = (m: SceneModel, dim: DimensionAnno, scale: number, out: AnnoPrintSet): void => {
  const geo = dimensionGeometry(m, dim);
  if (!geo) return;
  const st = resolveDimStyle(m, dim);
  const inkFor = (penId: string | undefined): string => (penId && m.pens[penId]?.color) || DIM_INK;
  const value = dimensionText(m, dim);
  const ts = resolveDimTextStyle(m, dim);
  const textH = ts ? Math.max(1.8, ts.height / scale) : 2.5;
  // A text style sets the number's face (none for regular Sans, as the built-in number).
  const face = ts ? textStyleFace(ts) : undefined;
  const [ux, uy] = geo.u;
  const [nx, ny] = geo.n;
  let angle = Math.atan2(uy, ux);
  if (angle > Math.PI / 2) angle -= Math.PI;
  else if (angle < -Math.PI / 2) angle += Math.PI;

  if (dim.dimType === 'radius') {
    // Leader from the arc centre (geo.a) through the arc midpoint (geo.b) to
    // the offset label, a small centre cross, and "R value".
    const off = dim.offset ?? 600;
    const label: Vec2 = [geo.b[0] + nx * off, geo.b[1] + ny * off];
    const cross = 1.2 * scale;
    out.lines.push(
      { a: geo.a, b: label, color: inkFor(st.linePenId), weight: 0.18 },
      { a: [geo.a[0] - cross, geo.a[1]], b: [geo.a[0] + cross, geo.a[1]], color: inkFor(st.tickPenId), weight: 0.18 },
      { a: [geo.a[0], geo.a[1] - cross], b: [geo.a[0], geo.a[1] + cross], color: inkFor(st.tickPenId), weight: 0.18 },
    );
    if (dim.textBackground === true) pushTextBackground(out, dim.id, label, `R ${value}`, textH, angle, TEXT_BG_PAD_MM, scale, face);
    out.texts.push({
      at: label,
      text: `R ${value}`,
      height: textH,
      color: ts?.color ?? DIM_INK,
      anchor: 'middle',
      ...(face ? { face } : {}),
      rotation: angle,
    });
    return;
  }

  const { a, b, a2, b2 } = geo;
  const overshoot = 1 * scale; // 1 paper-mm witness overshoot past the line
  const wA: Vec2 = [a2[0] + nx * overshoot, a2[1] + ny * overshoot];
  const wB: Vec2 = [b2[0] + nx * overshoot, b2[1] + ny * overshoot];
  out.lines.push(
    { a, b: wA, color: inkFor(st.witnessPenId), weight: 0.13 },
    { a: b, b: wB, color: inkFor(st.witnessPenId), weight: 0.13 },
    { a: a2, b: b2, color: inkFor(st.linePenId), weight: 0.18 },
  );
  // End ticks: a slash at the style's angle from the line direction.
  const tick = 1.2 * scale;
  const th = (st.tickAngle * Math.PI) / 180;
  const tx = (ux * Math.cos(th) + nx * Math.sin(th)) * tick;
  const ty = (uy * Math.cos(th) + ny * Math.sin(th)) * tick;
  for (const p of [a2, b2])
    out.lines.push({ a: [p[0] - tx, p[1] - ty], b: [p[0] + tx, p[1] + ty], color: inkFor(st.tickPenId), weight: 0.25 });
  // The number, centred above the line on the offset side; its baseline sits the style's gap (v110) above it.
  const lift = (st.textGap ?? textH * 0.8) * scale;
  const at: Vec2 = [(a2[0] + b2[0]) / 2 + nx * lift, (a2[1] + b2[1]) / 2 + ny * lift];
  if (dim.textBackground === true) pushTextBackground(out, dim.id, at, value, textH, angle, TEXT_BG_PAD_MM, scale, face);
  out.texts.push({
    at,
    text: value,
    height: textH,
    color: ts?.color ?? DIM_INK,
    anchor: 'middle',
    ...(face ? { face } : {}),
    rotation: angle,
  });
};

/** Push a level annotation (v94): the same primitives the canvas draws. */
const pushLevelAnnotation = (m: SceneModel, anno: LevelAnnotation, scale: number, out: AnnoPrintSet, plan?: SpotPlan): void => {
  const p = levelPrimitives(m, anno, scale, plan);
  for (const l of p.lines) out.lines.push({ a: l.a, b: l.b, color: DIM_INK, weight: l.weight });
  for (const f of p.fills) out.fills.push({ ring: f.ring, color: DIM_INK });
  for (const t of p.texts)
    out.texts.push({ at: t.at, text: t.text, height: t.height, color: DIM_INK, anchor: t.anchor, ...(t.rotation ? { rotation: t.rotation } : {}) });
};

/** Plain-ASCII units for the sheet fonts (the area table already prints "m2"). */
const asciiUnits = (t: string): string => t.replace(/²/g, '2').replace(/³/g, '3');

/**
 * Push a table from its neutral cells (v88 site tables; v103 the openings,
 * finishes, drawings, planting and materials tables).
 */
const pushTable = (t: ScheduleTableData, pos: Vec2, title: string | undefined, scale: number, out: AnnoPrintSet): void => {
  const pitch = 4.2 * scale;
  const starts: number[] = [];
  let x = 0;
  for (const c of t.columns) {
    starts.push(x);
    x += c.width;
  }
  const width = x * scale;
  let y = pos[1];
  const rule = (atY: number, w = 0.15): void => {
    out.lines.push({ a: [pos[0], atY], b: [pos[0] + width, atY], color: RULE_INK, weight: w });
  };
  const row = (cells: string[], color: string): void => {
    y -= pitch;
    cells.forEach((c, i) => {
      const col = t.columns[i];
      const cx = pos[0] + (col.align === 'end' ? starts[i] + col.width : starts[i]) * scale;
      out.texts.push({ at: [cx, y], text: asciiUnits(c), height: 2.6, color, anchor: col.align });
    });
  };
  out.texts.push({ at: [pos[0], y], text: title ?? t.title, height: 3.2, color: DIM_INK, anchor: 'start' });
  y -= 1.4 * scale;
  rule(y, 0.25);
  row(t.columns.map((c) => c.head), LABEL_INK);
  y -= 1.2 * scale;
  rule(y);
  if (t.rows.length === 0) row([t.empty], DIM_INK);
  for (const r of t.rows) row(r, DIM_INK);
  if (t.total) {
    y -= 1.2 * scale;
    rule(y);
    row(t.total, DIM_INK);
  }
  y -= 1.4 * scale;
  rule(y);
};

/**
 * A schedule drawing on a sheet (v111) as print primitives in paper mm (y-up):
 * its table hung from the top-left of its live frame. Null when the schedule
 * is gone. The SVG and PDF sheet emitters and the screen all draw this set.
 */
export const scheduleDrawingPrintSet = (
  m: SceneModel,
  vp: Viewport,
  issueBySheet?: Readonly<Record<Id, IssueTextContext>>,
  sheet?: Pick<Sheet, 'viewports'>,
  sep = ' · ',
): AnnoPrintSet | null => {
  const s = vp.scheduleId ? m.schedules?.[vp.scheduleId] : undefined;
  if (!s) return null;
  const r = scheduleDrawingRect(m, vp);
  const out: AnnoPrintSet = { lines: [], texts: [], fills: [] };
  // The title's baseline sits one title height below the frame's top. The
  // drawing's own title wins over the schedule's name; a hidden title is left out.
  // On a sheet the drawing number leads the title, as it leads every drawing's title line.
  const name = vp.title?.trim() || s.name;
  const no = sheet ? drawingNumberOf(sheet, vp.id) : '';
  const k = scheduleDrawingSize(vp);
  pushTable(projectScheduleData(m, s, issueBySheet), [r.x, r.y + r.h - 3.2 * k], no ? `${no}${sep}${name}` : name, k, out);
  // The table sets its spacing by the size, its text by the height: a larger table has larger text.
  if (k !== 1) for (const t of out.texts) t.height *= k;
  if (vp.titleHidden) out.texts.shift();
  return out;
};

/** The default title of each schedule table. */
export const scheduleTitle = (table: ScheduleTable): string =>
  table === 'openings'
    ? 'Door + window schedule'
    : table === 'rooms'
      ? 'Room schedule'
      : table === 'wallTypes'
        ? 'Wall type schedule'
        : 'Area schedule';

/** A stored `ScheduleAnno.table` read tolerantly (absent or unknown = 'area'). */
export const scheduleTableOf = (table: unknown): ScheduleTable =>
  table === 'openings' || table === 'rooms' || table === 'wallTypes' ? table : 'area';

/** Push a schedule table (area, openings, rooms or wall types) laid out downward from `pos`. */
const pushSchedule = (
  m: SceneModel,
  pos: Vec2,
  title: string,
  table: ScheduleTable,
  scale: number,
  out: AnnoPrintSet,
): void => {
  const pitch = 4.2 * scale; // row pitch, model mm
  const roomRows = table === 'rooms' ? roomScheduleRows(m) : [];
  const roomCols = roomScheduleColumns(roomRows);
  const width =
    (table === 'openings' ? 52 : table === 'rooms' ? roomScheduleWidth(roomRows) : table === 'wallTypes' ? WALL_TYPE_SCHEDULE_WIDTH : 60) * scale;
  let y = pos[1];
  const rule = (atY: number, w = 0.15): void => {
    out.lines.push({ a: [pos[0], atY], b: [pos[0] + width, atY], color: RULE_INK, weight: w });
  };
  out.texts.push({ at: [pos[0], y], text: title, height: 3.2, color: DIM_INK, anchor: 'start' });
  y -= 1.4 * scale;
  rule(y, 0.25);
  if (table === 'wallTypes') {
    y -= pitch;
    for (const c of WALL_TYPE_SCHEDULE_COLUMNS)
      out.texts.push({ at: [pos[0] + c.at * scale, y], text: c.label, height: 2.6, color: LABEL_INK, anchor: 'start' });
    y -= 1.2 * scale;
    rule(y);
    for (const r of wallTypeScheduleRows(m)) {
      y -= pitch;
      const cells = [r.mark, r.name, `${Math.round(r.thickness * 10) / 10}`, r.skins];
      cells.forEach((text, i) => {
        if (text) out.texts.push({ at: [pos[0] + WALL_TYPE_SCHEDULE_COLUMNS[i].at * scale, y], text, height: 2.6, color: DIM_INK, anchor: 'start' });
      });
    }
    y -= 1.4 * scale;
    rule(y);
    return;
  }
  if (table === 'rooms') {
    y -= pitch;
    for (const c of roomCols)
      out.texts.push({ at: [pos[0] + c.at * scale, y], text: c.label, height: 2.6, color: LABEL_INK, anchor: 'start' });
    y -= 1.2 * scale;
    rule(y);
    for (const r of roomRows) {
      y -= pitch;
      const cells = [r.number, r.name, r.level, r.area, r.floor, r.walls, r.ceiling, r.note];
      cells.forEach((text, i) => {
        if (text) out.texts.push({ at: [pos[0] + roomCols[i].at * scale, y], text, height: 2.6, color: DIM_INK, anchor: 'start' });
      });
    }
    y -= 1.4 * scale;
    rule(y);
    return;
  }
  for (const r of daScheduleRows(m)) {
    y -= pitch;
    out.texts.push({ at: [pos[0], y], text: r.label, height: 2.6, color: LABEL_INK, anchor: 'start' });
    out.texts.push({
      at: [pos[0] + width, y],
      text: r.label.includes('%') ? r.areaM2.toFixed(1) : `${r.areaM2.toFixed(1)} m²`,
      height: 2.6,
      color: DIM_INK,
      anchor: 'end',
    });
  }
  y -= 1.4 * scale;
  rule(y);
};

/** Room tag glyph heights (paper mm): the name line, then the number and area lines. */
export const ROOM_TAG_HEIGHTS = { name: 2.8, other: 2.2 } as const;

/**
 * The room tags of storey `levelId` (v85): name, number and area, stacked and
 * centred on the tag point, the same lines the canvas tag shows. A room the
 * view's renovation filter hides is left out, and an override colour inks the
 * tag, as on the canvas (Rooms2D).
 */
const pushRoomTags = (
  m: SceneModel,
  levelId: Id,
  hidden: Record<Id, boolean>,
  reno: RenoContext | null,
  scale: number,
  out: AnnoPrintSet,
): void => {
  for (const r of roomsOf(m)) {
    if (roomLevelId(r) !== levelId) continue;
    if (r.layerId && hidden[r.layerId]) continue;
    if (isRenoHidden(r, reno)) continue;
    const color = renoStyle(statusOf(r), reno)?.color ?? DIM_INK;
    const at = roomTagPoint(m, r);
    const lines = roomTagLines(m, r);
    const heights = lines.map((_, i) => (i === 0 && r.name.trim() ? ROOM_TAG_HEIGHTS.name : ROOM_TAG_HEIGHTS.other));
    const gap = 1; // paper mm between lines
    const total = heights.reduce((s, h) => s + h, 0) + gap * (lines.length - 1);
    // Baselines top-down, the stack centred on the tag point.
    let top = total / 2;
    lines.forEach((text, i) => {
      top -= heights[i];
      out.texts.push({ at: [at[0], at[1] + top * scale], text, height: heights[i], color, anchor: 'middle' });
      top -= gap;
    });
  }
};

/** Append one print set to another. */
const appendSet = (out: AnnoPrintSet, add: AnnoPrintSet): void => {
  out.lines.push(...add.lines);
  out.texts.push(...add.texts);
  out.fills.push(...add.fills);
};

/** One dimension's print primitives (v106: a draw-order unit prints it on its own). */
export const dimensionPrintSet = (m: SceneModel, dim: DimensionAnno, scale: number): AnnoPrintSet => {
  const out: AnnoPrintSet = { lines: [], texts: [], fills: [] };
  pushDimension(m, dim, scale, out);
  return out;
};

/** One text note's print primitives with its background and leaders (v106: a draw-order unit). */
export const textNotePrintSet = (m: SceneModel, anno: TextAnno, scale: number): AnnoPrintSet => {
  const out: AnnoPrintSet = { lines: [], texts: [], fills: [] };
  pushTextNote(m, anno, scale, out);
  return out;
};

/**
 * A note's laid-out spans as print texts (Dev Note c99c9f83): a note with styled
 * runs, a plain note on more than one line, or a text box (v112, `ring` = its
 * boundary in the note frame, paper mm). Each span prints from the left end of
 * its baseline in its own face, size and colour, the block placed as on screen;
 * an underlined span adds a line under it. The leaders take the laid-out block's
 * box. A box's background is its outline plus a rectangle under any overflow;
 * its frame is the outline's own edges, which print with the plan linework.
 */
const pushLaidOutNote = (anno: TextAnno, layout: NoteLayout, scale: number, color: string, out: AnnoPrintSet, ring?: Vec2[]): void => {
  const rot = anno.rotation ?? 0;
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const place = (x: number, y: number): Vec2 => [anno.position[0] + (x * c - y * s) * scale, anno.position[1] + (x * s + y * c) * scale];
  const half: [number, number] = [layout.half[0] * scale, layout.half[1] * scale];
  if (textHasBackground(anno)) {
    if (ring)
      for (const r of textBoxBackgroundRings(ring, layout, textBackgroundPadding(anno)))
        out.fills.push({ ring: r.map(([x, y]) => place(x, y)), color: TEXT_BG_PAPER, paper: true, id: anno.id });
    else out.fills.push({ ring: textBackgroundRing(anno.position, rot, half, textBackgroundPadding(anno), scale), color: TEXT_BG_PAPER, paper: true, id: anno.id });
  }
  for (const span of layout.spans) {
    // Regular Sans carries no face, as a one-style note in it prints.
    const face = textStyleFace(span.face);
    out.texts.push({
      at: place(span.x, span.y),
      text: span.text,
      height: span.height,
      color: span.color,
      anchor: 'start',
      ...(face ? { face } : {}),
      ...(rot ? { rotation: rot } : {}),
      id: anno.id,
    });
    if (span.underline) {
      const u = underlineOf(span);
      out.lines.push({ a: place(u.a[0], u.a[1]), b: place(u.b[0], u.b[1]), color: span.color, weight: span.height * UNDERLINE_WEIGHT, id: anno.id });
    }
  }
  if (anno.leaders?.length) pushLeaders(anno.leaders, place(layout.centre[0], layout.centre[1]), half, scale, color, out);
};

/** Push a text note and its leaders (v97), the leaders starting at the side of its estimated box. */
const pushTextNote = (m: SceneModel, anno: TextAnno, scale: number, out: AnnoPrintSet): void => {
  const st = resolveTextStyle(m, anno);
  const text = resolveAutotext(m, anno.text);
  // Styled runs, a plain note on several lines and a text box (v112) print span by span.
  if (hasRuns(anno) || text.includes('\n') || hasBox(m, anno)) {
    // Lines start at the block's left edge, as the canvas draws them (troika textAlign left).
    // A box's ring goes in paper mm, the layout's unit; place() scales back to model mm.
    const ring = noteFrameBoundary(m, anno, 1 / scale);
    const layout = layoutNote(m, anno, (h) => textPaperHeight(h, anno.space, scale), undefined, { align: 'left', ...(ring ? { boundary: ring } : {}) });
    pushLaidOutNote(anno, layout, scale, st.color, out, ring);
    return;
  }
  const height = textPaperHeight(st.height, anno.space, scale);
  const face = textStyleFace(st);
  // The background (v106) goes under the note and its leaders.
  if (textHasBackground(anno))
    pushTextBackground(out, anno.id, anno.position, text, height, anno.rotation ?? 0, textBackgroundPadding(anno), scale, face);
  out.texts.push({
    at: anno.position,
    text,
    height,
    color: st.color,
    anchor: 'middle',
    ...(face ? { face } : {}),
    ...(anno.rotation ? { rotation: anno.rotation } : {}),
  });
  if (anno.leaders?.length) {
    // The kit's label box, widened or narrowed by what the face measures over the character estimate.
    const [hw, hh] = textLeaderHalfExtents(text, height, scale);
    const grow = face ? (textHalfExtents(text, height, face)[0] - textHalfExtents(text, height)[0]) * scale : 0;
    pushLeaders(anno.leaders, anno.position, [hw + grow, hh], scale, st.color, out);
  }
};

/**
 * Flatten every printable annotation of a plan view into lines + texts.
 * Level scoping matches the canvas: text notes are storey-scoped
 * (`isTextOnLevel`), dimensions honour their layer + the view's hidden
 * layers, schedules/area labels/tags print on every plan drawing (the
 * viewport crop decides what actually shows, exactly like linework).
 * `issueBySheet` gives the drawing index each sheet's issued revision.
 */
export const annotationPrintSet = (
  m: SceneModel,
  view: View,
  levelId: Id,
  opts: {
    /**
     * Print each marker's sheet reference (G19). The frame fit
     * (`planContentBounds`) leaves them out, so placing a section on a sheet
     * never shifts the plans that show its marker.
     */
    sheetRefs?: boolean;
    /**
     * Print the plain section markers (G19). The frame fit leaves them out
     * too: before G19 they never printed, so counting them would move the
     * placement origin of every saved plan that has a section line.
     */
    sectionMarkers?: boolean;
    /**
     * Count annotations bound to another plan view (A5). The frame fit sets
     * it: they counted before A5, so leaving them out would move drawings
     * already placed on sheets inside their stored frames.
     */
    otherViews?: boolean;
    /** Each issued sheet's current revision, for the drawing index schedule (v103). */
    issueBySheet?: Readonly<Record<Id, IssueTextContext>>;
    /**
     * Keep the text notes and dimensions that print as draw-order units
     * (v106, `annoStackPrint`) when the plan has a display order. The frame
     * fit counts them here, so ordering never moves a placed plan.
     */
    includeStacked?: boolean;
    /** Elevation marker names where they stood before v129 (`labelWas`): a plan placed by its corner then stays where it is. */
    markerNamesWere?: boolean;
  } = {},
): AnnoPrintSet => {
  const out: AnnoPrintSet = { lines: [], texts: [], fills: [] };
  const scale = viewScaleOf(view, m);
  const levelIndex = buildLevelIndex(m);
  const hidden = hiddenLayerMap(resolveViewSettings(view, m));
  const reno = renoContext(m, resolveViewSettings(view, m).renovationFilterId);
  const roofPlan = isRoofPlanView(view);
  const spotPlan: SpotPlan = { levelId, roofPlan, ...(view.cutHeight != null ? { viewCutHeight: view.cutHeight } : {}) };
  const inView = (a: Annotation): boolean => !!opts.otherViews || annoShownInView(a, view.id);
  // With a display order (v106) plan notes and dimensions print as units of the stack instead.
  const skipStacked = !opts.includeStacked && annoStackOn(m);
  for (const anno of Object.values(m.annotations)) {
    if (hostOf(anno)) continue; // printed inside its section or elevation drawing
    if (!inView(anno)) continue; // bound to another plan view
    if (skipStacked && (anno.kind === 'dimension' || anno.kind === 'text')) continue;
    if (anno.kind === 'dimension') {
      if (anno.layerId && hidden[anno.layerId]) continue;
      pushDimension(m, anno, scale, out);
    } else if (anno.kind === 'text') {
      if (!isTextOnLevel(anno, levelId, levelIndex)) continue;
      if (anno.layerId && hidden[anno.layerId]) continue;
      pushTextNote(m, anno, scale, out);
    } else if (isKitAnno(anno)) {
      if (!kitAnnoOnLevel(anno, levelId)) continue;
      if (anno.layerId && hidden[anno.layerId]) continue;
      if (isRenoHidden(anno, reno)) continue;
      appendSet(out, kitAnnoPrintSet(m, anno, scale, renoStyle(statusOf(anno), reno)?.color));
    } else if (anno.kind === 'area') {
      const pos = anno.position ?? extrusionCentroid(m, anno.extrusionId);
      if (!pos) continue;
      const m2 = (extrusionAreaMm2(m, anno.extrusionId) / 1e6).toFixed(1);
      if (anno.name) out.texts.push({ at: [pos[0], pos[1] + 1.6 * scale], text: anno.name, height: 2.4, color: LABEL_INK, anchor: 'middle' });
      out.texts.push({ at: [pos[0], pos[1] - 1.6 * scale], text: `${m2} m²`, height: 2.4, color: LABEL_INK, anchor: 'middle' });
    } else if (anno.kind === 'schedule') {
      if (anno.table === 'roofCatchment' || anno.table === 'cutFill') {
        pushTable(siteScheduleTable(m, anno.table), anno.position, anno.title ?? SITE_TABLE_TITLES[anno.table], scale, out);
        continue;
      }
      if (anno.table === 'keynotes') {
        pushKeynoteLegend(m, anno.position, anno.title, scale, out);
        continue;
      }
      const doc = scheduleAnnoTable(m, anno, opts.issueBySheet);
      if (doc) {
        pushTable(doc, anno.position, anno.title, scale, out);
        continue;
      }
      const table = scheduleTableOf(anno.table);
      pushSchedule(m, anno.position, anno.title ?? scheduleTitle(table), table, scale, out);
    } else if (anno.kind === 'tag') {
      out.texts.push({ at: anno.position, text: tagText(m, anno.extrusionId, anno.field), height: 2.4, color: LABEL_INK, anchor: 'middle' });
    } else if (anno.kind === 'spotLevel') {
      // A spot level prints on its own storey (absent = every storey), as on the canvas.
      if (anno.levelId && anno.levelId !== levelId) continue;
      if (anno.layerId && hidden[anno.layerId]) continue;
      // The view's renovation filter hides or recolours it, as on the canvas (Annotations2D).
      if (isRenoHidden(anno, reno)) continue;
      const override = renoStyle(statusOf(anno), reno)?.color;
      const from = out.lines.length;
      const fromT = out.texts.length;
      const fromF = out.fills.length;
      pushLevelAnnotation(m, anno, scale, out, spotPlan);
      if (override) {
        for (let i = from; i < out.lines.length; i++) out.lines[i].color = override;
        for (let i = fromT; i < out.texts.length; i++) out.texts[i].color = override;
        for (let i = fromF; i < out.fills.length; i++) out.fills[i].color = override;
      }
    }
  }
  pushElevationMarkers(m, view, levelId, scale, hidden, out, opts.sheetRefs ?? true, opts.sectionMarkers ?? true, opts.markerNamesWere);
  // Site content (v104): site marks, site wall labels, and contours and spot
  // levels when the view's switch is on. Hidden layers and the renovation
  // filter apply as on the canvas.
  const siteReno = renoContext(m, resolveViewSettings(view, m).renovationFilterId);
  siteMarksPrint(
    m,
    levelId,
    scale,
    (a) => !(a.layerId && hidden[a.layerId]) && !isRenoHidden(a, siteReno) && inView(a),
    out,
    (a) => renoStyle(statusOf(a), siteReno)?.color,
  );
  if (!isRoofPlanView(view)) {
    const walls = Object.values(m.walls).filter(
      (w) => w.siteKind && (w.levelId ?? LEVEL_0_ID) === levelId && !(w.layerId && hidden[w.layerId]) && !isRenoHidden(w, siteReno),
    );
    siteWallsPrint(m, walls, scale, out, (w) => renoStyle(statusOf(w), siteReno)?.color);
  }
  if (siteLevelsOn(view)) siteLevelsPrint(terrainsOnPlan(m, levelId, hidden), scale, out, datumOffsetOf(m));
  // A roof plan (v87) draws no rooms (Viewport2D's FloorPlanOnly), so it prints no room tags.
  if (!roofPlan) pushRoomTags(m, levelId, hidden, reno, scale, out);
  return out;
};

/**
 * Flatten the annotations hosted on a section or elevation view (v86) into
 * lines + texts in that view's drawing plane (h, v): the emitters place them
 * with the same origin as the section drawing, so they sit inside it and the
 * frame clips them like linework. Hidden layers and the view's renovation
 * filter apply (hide, or the override colour), as on screen.
 */
export const sectionAnnotationPrintSet = (m: SceneModel, view: View): AnnoPrintSet => {
  const out: AnnoPrintSet = { lines: [], texts: [], fills: [] };
  const scale = viewScaleOf(view, m);
  const hidden = hiddenLayerMap(resolveViewSettings(view, m));
  const reno = renoContext(m, resolveViewSettings(view, m).renovationFilterId);
  for (const anno of Object.values(m.annotations)) {
    if (hostOf(anno) !== view.id) continue;
    if (anno.kind !== 'dimension' && anno.kind !== 'text' && !isKitAnno(anno) && !isLevelAnnotation(anno)) continue;
    if (anno.layerId && hidden[anno.layerId]) continue;
    if (isRenoHidden(anno, reno)) continue;
    const override = renoStyle(statusOf(anno), reno)?.color;
    if (isKitAnno(anno)) {
      appendSet(out, kitAnnoPrintSet(m, anno, scale, override));
      continue;
    }
    const from = out.lines.length;
    const fromT = out.texts.length;
    const fromF = out.fills.length;
    if (anno.kind === 'dimension') pushDimension(m, anno, scale, out);
    else if (isLevelAnnotation(anno)) pushLevelAnnotation(m, anno, scale, out);
    else pushTextNote(m, anno, scale, out);
    if (override) {
      for (let i = from; i < out.lines.length; i++) out.lines[i].color = override;
      for (let i = fromT; i < out.texts.length; i++) out.texts[i].color = override;
      for (let i = fromF; i < out.fills.length; i++) out.fills[i].color = override;
    }
  }
  // Grid lines this view crosses (v104), with their bubbles above the top storey.
  sectionGridsPrint(m, view, out);
  return out;
};

/**
 * The grid lines a section or elevation view crosses (v104), as print
 * primitives in its drawing plane. Hidden layers and the view's renovation
 * filter drop a grid line. The section print and the canvas tile both draw
 * through here, so they keep the same lines.
 */
export const sectionGridsPrint = (m: SceneModel, view: View, out: AnnoPrintSet): void => {
  const hidden = hiddenLayerMap(resolveViewSettings(view, m));
  const reno = renoContext(m, resolveViewSettings(view, m).renovationFilterId);
  sectionGridPrint(m, view, viewScaleOf(view, m), out, (a) => !(a.layerId && hidden[a.layerId]) && !isRenoHidden(a, reno));
};

/**
 * A section drawing's bounds grown to hold its hosted annotations (v86).
 * The drawing origin is the bounds' lower-left corner, so a note or a
 * dimension left of the building or below its lowest point would land
 * outside the viewport frame and be clipped. Text counts with its estimated
 * box (width from the character count, as the PDF places it); a rotated text
 * with a circle of that size. Each annotation keeps 1 mm of paper clear of
 * the frame edge. SheetView, the SVG and the PDF all place with the result,
 * so screen and print agree. Returns `content` unchanged when nothing
 * reaches past it.
 */
export const withAnnotationBounds = <C extends { bounds: { hMin: number; hMax: number; vMin: number; vMax: number } }>(
  content: C,
  annos: AnnoPrintSet,
  scale: number,
): C => {
  let { hMin, hMax, vMin, vMax } = content.bounds;
  const margin = scale; // 1 mm of paper, in model mm
  const box = (h0: number, h1: number, v0: number, v1: number): void => {
    hMin = Math.min(hMin, h0 - margin);
    hMax = Math.max(hMax, h1 + margin);
    vMin = Math.min(vMin, v0 - margin);
    vMax = Math.max(vMax, v1 + margin);
  };
  for (const l of annos.lines) {
    box(l.a[0], l.a[0], l.a[1], l.a[1]);
    box(l.b[0], l.b[0], l.b[1], l.b[1]);
  }
  for (const f of annos.fills) for (const p of f.ring) box(p[0], p[0], p[1], p[1]);
  for (const t of annos.texts) {
    const hModel = t.height * scale;
    const w = textLineWidth(t.text, hModel, t.face);
    const [h, v] = t.at;
    if (t.rotation) {
      const r = Math.max(w, hModel);
      box(h - r, h + r, v - r, v + r);
    } else {
      const left = t.anchor === 'middle' ? h - w / 2 : t.anchor === 'end' ? h - w : h;
      box(left, left + w, v - 0.25 * hModel, v + hModel);
    }
  }
  const b = content.bounds;
  if (hMin === b.hMin && hMax === b.hMax && vMin === b.vMin && vMax === b.vMax) return content;
  return { ...content, bounds: { hMin, hMax, vMin, vMax } };
};
