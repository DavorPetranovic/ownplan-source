/**
 * Drawings on sheets: which content each one draws and where its frame, title
 * and crop land on the paper, for every renderer. Where the content sits in
 * the frame is drawingPlacement.ts; the frame a new drawing gets is
 * drawingFit.ts.
 */
import type { EmbeddedImage, Id, PaperSize, ReferenceClip, ReferencePlacement, SceneModel, Sheet, View, Viewport } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { placeModelPointOnPaper, paperMmToModelMm, scaleLabel, type PaperRect } from '../paper/scale';
import { signedPolygonArea } from '../geometry/polygon';
import { pointInPolygon } from '../geometry/pointInPolygon';
import type { RankedCandidate } from '../pick';
import { drawingNumberOf, sheetNumberOf } from '../doc/numbering';
import type { IssueTextContext } from './sheetText';
import { viewScaleOf } from '../doc/viewSettings';
import { viewResolveModel } from '../doc/drawingViews';
import { shadowGroundNote } from '../export/shadowPrint';
import { imageVisibleRings } from '../export/imagePrint';
import { scheduleDrawingRect } from '../schedule/project';
import { pictureViewOf } from '../doc/pictures';
import { planContentBounds } from './contentBounds';
import { centerOfOrigin, drawingOrigin, drawingTakesCrop, emittedFrame, originOfCenter, storedOrigin } from './drawingPlacement';
import { DEFAULT_MASTER_MARGIN } from './masterMargins';

const LEVEL_0 = 'level-0';

// --- The plain title strip and drawing title lines (paper-mm) -----------------
// One set of numbers for the screen (SheetView), the SVG and the PDF exporter
// and the placement rule below, so a drawing never lands on the strip.

/** Width of the plain title strip at the bottom-right of a sheet without a template. */
export const TITLE_STRIP_W = 180;
/** Height of the plain title strip. */
export const TITLE_STRIP_H = 30;
/** Its height on a sheet made before the strip moved inside the margin: there it stands in the corner of the paper. */
export const CORNER_STRIP_H = 36;
/** The upper edge of the higher of the two strips over the paper edge (y-up). Placement keeps frames above it. */
export const TITLE_STRIP_TOP = DEFAULT_MASTER_MARGIN + TITLE_STRIP_H;
/** Where the strip of a sheet stands on its page (paper-mm, y-up): inside the margin a printer keeps free, or in the corner (`Sheet.titleStrip`). */
export const titleStripRect = (page: { width: number }, sheet: Pick<Sheet, 'titleStrip'>): PaperRect =>
  sheet.titleStrip === 'margin'
    ? { x: page.width - DEFAULT_MASTER_MARGIN - TITLE_STRIP_W, y: DEFAULT_MASTER_MARGIN, w: TITLE_STRIP_W, h: TITLE_STRIP_H }
    : { x: page.width - TITLE_STRIP_W, y: 0, w: TITLE_STRIP_W, h: CORNER_STRIP_H };
/** Font size (paper-mm, the em) of a drawing's title line. */
export const DRAWING_TITLE_SIZE = 5;
/** Cap height (paper-mm) of a drawing title line: Helvetica caps are 0.718 em. */
export const DRAWING_TITLE_CAP = DRAWING_TITLE_SIZE * 0.718;
/** Clear gap (paper-mm) between the frame bottom and the top of the title's capitals. */
export const DRAWING_TITLE_GAP = 2.9;
/**
 * Baseline of a drawing's first title line below its frame bottom: the cap
 * height plus the clear gap (6.5 mm for a 5 mm title), so the capitals never
 * touch linework clipped at the frame edge.
 */
export const TITLE_LINE_OFFSET = Math.round((DRAWING_TITLE_CAP + DRAWING_TITLE_GAP) * 10) / 10;
/** Paper-mm between stacked title lines (a plan and the 2D drawings lined up with it). */
export const TITLE_LINE_STEP = 6;
/** Margin (paper-mm) kept between a drawing and the paper edge or another drawing. */
export const PLACE_GAP = 10;

/** One line of the plain title strip: baseline below the strip top, font size, both paper-mm. */
export interface TitleStripLine {
  text: string;
  y: number;
  size: number;
  /** The heading line (sheet number and name) prints dark, the rest muted. */
  heading: boolean;
}

/** The project name the plain strip prints: the sheet's own field, else Project Information. */
const projectNameOf = (m: SceneModel, sheet: Sheet): string => {
  const own = sheet.titleBlock?.project?.trim();
  if (own) return own;
  const entry = Object.values(m.projectInfo ?? {}).find((e) => e.name.trim().toLowerCase() === 'project name');
  return entry?.value?.trim() ?? '';
};

/**
 * The text of the plain title strip, shared by the screen, SVG and PDF: sheet
 * number and name, project name, address, then revision and date on one line,
 * and under it who drew the sheet and from what, where the title block says so.
 * `issue` is the issue being published (or the sheet's current revision on
 * screen and in a draft export); a sheet in no issue prints the revision and
 * date written in its own title block, as the drawing list does. The strip in
 * the corner of an older sheet (`Sheet.titleStrip`) stays as it was issued: a
 * line each, and a revision only from an issue.
 */
export const plainTitleStripLines = (m: SceneModel, sheet: Sheet, issue?: { revision?: string; revisionDate?: string } | null): TitleStripLine[] => {
  const tb = sheet.titleBlock ?? {};
  const revision = issue?.revision?.trim() || tb.revision?.trim();
  const date = (issue?.revision?.trim() && issue.revisionDate?.trim()) || tb.date?.trim();
  const lines: TitleStripLine[] = [];
  const heading = [sheetNumberOf(m, sheet), sheet.name].map((s) => s?.trim()).filter(Boolean).join('  ');
  const [by, source] = [tb.drawnBy?.trim(), tb.source?.trim()];
  const origin = [by ? `Drawn by ${by}` : '', source ? `Source: ${source}` : ''].filter(Boolean).join('   ');
  if (sheet.titleStrip !== 'margin') {
    const issued = issue?.revision?.trim();
    const own = [projectNameOf(m, sheet), tb.address?.trim(), issued ? `Rev ${issued}` : '', tb.date?.trim(), origin].filter((t): t is string => !!t);
    // Five lines, with who drew it and from what, stand closer: the strip keeps its height.
    const [from, by1, size] = own.length > 4 ? [14, 4.9, 4] : [15, 6, 4.5];
    return [{ text: heading, y: 8, size: 6, heading: true }, ...own.map((text, i) => ({ text, y: from + i * by1, size, heading: false }))];
  }
  const rest = [
    projectNameOf(m, sheet),
    tb.address?.trim(),
    [revision ? `Rev ${revision}` : '', date].filter(Boolean).join('   '),
    origin,
  ].filter((t): t is string => !!t);
  // Four lines under the heading stand closer, so that the strip keeps its height and no placed drawing moves.
  const [first, next, step, size] = rest.length > 3 ? [7, 12.6, 5, 4] : [8, 15, 6, 4.5];
  lines.push({ text: heading, y: first, size: 6, heading: true });
  rest.forEach((text, i) => lines.push({ text, y: next + i * step, size, heading: false }));
  return lines;
};

/**
 * Room (paper-mm) kept under a frame for its title line and one lined-up
 * drawing's title line below it, so neither reaches the strip or the paper edge.
 */
export const DRAWING_TITLE_ROOM = TITLE_LINE_OFFSET + TITLE_LINE_STEP + 2;

/**
 * The lowest a placed frame's bottom edge may sit (page paper-mm, y-up): above
 * the title strip band, with room for the title lines under the frame.
 */
export const PLACE_BOTTOM = TITLE_STRIP_TOP + DRAWING_TITLE_ROOM;

/** The tallest frame placement makes on a page: paper minus top margin and the bottom band. */
const placeableHeight = (page: { height: number }): number => Math.max(20, page.height - PLACE_GAP - PLACE_BOTTOM);

/**
 * A drawing frame centred on a drop point (page paper-mm, y-up), clamped so the
 * frame stays on the page even for edge drops. Across, the clamp keeps
 * PLACE_GAP to the paper edge when the frame fits inside the margins, and
 * falls back to the bare edge when it does not. Up and down, the frame stays
 * PLACE_GAP under the top edge and its bottom at or above PLACE_BOTTOM (clear
 * of the title strip and with room for its title lines); a frame too tall for
 * that keeps the bottom band and gives up the top margin, then the band.
 */
export const dropRectAt = (
  center: Vec2,
  size: { w: number; h: number },
  page: { width: number; height: number },
): { x: number; y: number; w: number; h: number } => {
  const w = Math.min(size.w, page.width);
  const h = Math.min(size.h, page.height);
  const clamp = (c: number, len: number, lo: number, hi: number) => Math.min(Math.max(c - len / 2, lo), hi - len);
  const xLo = w <= page.width - PLACE_GAP * 2 ? PLACE_GAP : 0;
  const x = clamp(center[0], w, xLo, page.width - xLo);
  const y =
    h <= page.height - PLACE_GAP - PLACE_BOTTOM
      ? clamp(center[1], h, PLACE_BOTTOM, page.height - PLACE_GAP)
      : h <= page.height - PLACE_BOTTOM
        ? PLACE_BOTTOM
        : clamp(center[1], h, 0, page.height);
  return { x, y, w, h };
};

/**
 * A drawing's number, shown in every renderer's drawing label as
 * `N · name · scale`. Stored on the drawing since v71 (R-06), so deleting one
 * never renumbers the rest; a drawing without one (pre-v71 data that skipped
 * the migration) falls back to its 1-based insertion position, which is what
 * the migration writes in.
 */
export const drawingNumber = (sheetViewports: Record<string, Viewport>, viewportId: string): string =>
  drawingNumberOf({ viewports: sheetViewports }, viewportId);

// --- 2D drawings on sheets (K-07, follow-up 1 B, A4) --------------------------

/**
 * A DXF underlay of a 2D drawing, flattened for paper: polylines and labels
 * already in **model** coordinates (the reference's placement and crop
 * applied, hidden DXF layers dropped), each with its print colour. Built by
 * the store from the parsed-DXF cache (`itemsForRender`), so core stays free
 * of the parser and of IndexedDB.
 */
export interface UnderlayPrint {
  /**
   * Filled areas (a vector PDF's fills), in paint order, printed under the
   * lines. Each fill's rings are model points, outers and holes together under
   * the even-odd rule; a ring closes on itself (its first point is not
   * repeated). The colour prints as it is: a white mask prints white.
   */
  fills?: { rings: Vec2[][]; color: string; opacity?: number }[];
  /** `weight`: the pen in model mm (a PDF line's width times the placement scale); absent = the underlay pen. */
  lines: { color: string; points: Vec2[]; weight?: number }[];
  texts: {
    text: string;
    at: Vec2;
    /** Cap height in model mm. */
    height: number;
    /** Radians, CCW. */
    rotation: number;
    color: string;
    anchorX: 'left' | 'center' | 'right';
    anchorY: 'top' | 'middle' | 'bottom';
  }[];
}

/**
 * Everything a whole 2D drawing prints: its own model (linework, walls,
 * terrains, annotations, drawn through the plan pass) and its DXF underlays.
 * Keyed by item id in an {@link ItemDrawings} map, the sibling of the
 * `masters` map the sheet renderers already take.
 */
export interface ItemDrawingSource {
  name: string;
  model: SceneModel;
  underlays: UnderlayPrint[];
  /** Image references of the drawing (G30), printed under its linework; absent = none. */
  images?: ImageUnderlayPrint[];
}

/**
 * An image reference of a 2D drawing, ready for paper: its embedded pixels,
 * its placement (local pixel units, bottom-left at local 0,0, y up), its crop
 * in local units and its opacity. `pdf` is filled by an export that prepared
 * the pixels for a PDF image XObject (export/imagePrint.ts); the SVG and the
 * screen draw the embedded file as it is.
 */
export interface ImageUnderlayPrint {
  id: Id;
  image: EmbeddedImage;
  placement: ReferencePlacement;
  clip?: ReferenceClip;
  opacity: number;
  pdf?: PdfImageData;
}

/** Image pixels as PDF streams (binary strings, one char per byte): colour and an optional soft mask. */
export interface PdfImageData {
  width: number;
  height: number;
  colorSpace: 'DeviceRGB' | 'DeviceGray' | 'DeviceCMYK';
  /** Stream dictionary entries after /Width .. /BitsPerComponent: the filter and its parameters. */
  filter: string;
  data: string;
  /** Alpha as an 8-bit gray Flate stream. */
  alpha?: string;
}

export type ItemDrawings = Record<string, ItemDrawingSource>;

/**
 * What the sheet renderers take besides the model and the masters: the 2D
 * drawings placed on sheets (A4) and, while publishing, the issue context
 * that fills the issue tokens (S9; absent = they print blank).
 */
export interface SheetRenderOptions {
  items?: ItemDrawings;
  issue?: IssueTextContext;
  /**
   * Per-sheet issue context, winning over `issue`: each sheet's own revision
   * while publishing, and on a draft each issued sheet's current revision
   * (so `{{Revision}}` prints the revision it last went out at).
   */
  issueBySheet?: Record<Id, IssueTextContext>;
  /** Print plans as the plan cut draws them: cut poché under a heavy outline (export/planPrint.ts). */
  planCut?: boolean;
  /**
   * Hidden-line plan projections by job id (`projectionJobMeshes`), each in its
   * job's own frame. The render layer computes them (it owns the HLR engine);
   * absent = revolves, sweeps, lofts, tilted extrusions and imported models print no projection.
   */
  planProjections?: Record<Id, Float32Array>;
  /**
   * The 3D views' visible edges by view id (`view3dHlrMeshes` through the
   * hidden-line block), computed by the render layer like `planProjections`.
   */
  view3d?: Record<Id, Float32Array>;
}

/** Whether a drawing prints a whole 2D drawing (rather than a view). */
export const isItemDrawing = (vp: Viewport): boolean => !!vp.itemId;

/** The level a 2D drawing's own content sits on (its first, normally level-0). */
export const itemLevelId = (m: SceneModel): string =>
  m.levels[LEVEL_0] ? LEVEL_0 : (Object.keys(m.levels)[0] ?? LEVEL_0);

/**
 * The plan-like view a 2D drawing's own content is drawn through: no hidden
 * layers, no overrides, the drawing's scale. Never stored; it lets the plan
 * pass of every renderer draw a 2D drawing unchanged.
 */
export const itemPrintView = (src: ItemDrawingSource, scale: number): View => ({
  id: '',
  name: src.name,
  kind: 'plan',
  levelId: itemLevelId(src.model),
  scale,
});

/**
 * Model bounds of a 2D drawing's printable content (its plan content plus
 * underlays), or null when empty. `scale` is the drawing's print scale, which
 * sizes its printed text.
 */
export const itemContentBounds = (
  src: ItemDrawingSource,
  scale = 100,
  /** A view of the drawing (v115) and the model it resolves against: its storey, hidden layers and scale. */
  through?: { view: View; model: SceneModel },
): { min: Vec2; max: Vec2 } | null => {
  const b = through
    ? planContentBounds(through.model, through.view.levelId ?? itemLevelId(src.model), through.view)
    : planContentBounds(src.model, itemLevelId(src.model), itemPrintView(src, scale));
  let minX = b ? b.min[0] : Infinity;
  let minY = b ? b.min[1] : Infinity;
  let maxX = b ? b.max[0] : -Infinity;
  let maxY = b ? b.max[1] : -Infinity;
  const fold = (p: Vec2) => {
    minX = Math.min(minX, p[0]);
    minY = Math.min(minY, p[1]);
    maxX = Math.max(maxX, p[0]);
    maxY = Math.max(maxY, p[1]);
  };
  for (const u of src.underlays) {
    for (const fl of u.fills ?? []) for (const r of fl.rings) r.forEach(fold);
    for (const l of u.lines) l.points.forEach(fold);
    for (const t of u.texts) fold(t.at);
  }
  for (const img of src.images ?? []) imageVisibleRings(img)[0]?.forEach(fold);
  return Number.isFinite(minX) ? { min: [minX, minY], max: [maxX, maxY] } : null;
};

/** Where a drawing's content lands: the model point at its frame corner, and its scale. */
export interface DrawingPlacement {
  origin: Vec2;
  scale: number;
}

/**
 * The plan drawing a 2D drawing is lined up with, when that link still holds:
 * a view drawing on the same sheet whose view is a plan with content.
 */
export const alignHostOf = (m: SceneModel, sheet: Pick<Sheet, 'viewports'>, vp: Viewport): Viewport | null => {
  const host = vp.alignWith ? sheet.viewports[vp.alignWith] : undefined;
  if (!host || host.itemId) return null;
  const view = m.views[host.viewId];
  // A view of a 2D drawing (v115) is no host: its content is the drawing's, not the model's.
  return view && view.kind === 'plan' && !view.itemId && storedOrigin(m, view, host) ? host : null;
};

/** Where a lined-up 2D drawing's content lands: on its plan drawing's. Null when nothing holds it. */
const alignedPlacement = (m: SceneModel, sheet: Pick<Sheet, 'viewports'>, vp: Viewport): DrawingPlacement | null => {
  const host = alignHostOf(m, sheet, vp);
  if (!host) return null;
  const view = m.views[host.viewId];
  const o = storedOrigin(m, view, host)!;
  const s = viewScaleOf(view, m);
  return {
    origin: [o[0] + (vp.sheetRect.x - host.sheetRect.x) * s, o[1] + (vp.sheetRect.y - host.sheetRect.y) * s],
    scale: s,
  };
};

/**
 * Let a lined-up 2D drawing stand alone where it is: it keeps the scale and
 * the place it printed at. Mutates `vp`; false when it was not lined up.
 */
export const releaseAligned = (m: SceneModel, sheet: Pick<Sheet, 'viewports'>, vp: Viewport): boolean => {
  if (!vp.alignWith) return false;
  const at = alignedPlacement(m, sheet, vp);
  if (at) vp.center = centerOfOrigin(at.origin, at.scale, vp.sheetRect);
  vp.scale = at?.scale ?? vp.scale ?? 100;
  delete vp.alignWith;
  return true;
};

/**
 * A 2D drawing's placement (A4). Lined up with a plan drawing, it takes that
 * drawing's scale and puts every model point exactly where the plan drawing
 * puts it (shared project coordinates, follow-up 1 B), whatever its own
 * frame; on its own, its centre point sits at the middle of its frame, at its
 * own scale (without one, its content's bottom-left corner at the frame
 * corner). Null when the item is gone or has nothing to draw.
 */
export const itemDrawingPlacement = (
  m: SceneModel,
  sheet: Pick<Sheet, 'viewports'>,
  vp: Viewport,
  items?: ItemDrawings,
): DrawingPlacement | null => {
  const src = vp.itemId ? items?.[vp.itemId] : undefined;
  if (!src) return null;
  const aligned = alignedPlacement(m, sheet, vp);
  if (aligned) return aligned;
  const scale = vp.scale ?? 100;
  if (vp.center) return { origin: originOfCenter(vp.center, scale, vp.sheetRect), scale };
  const b = itemContentBounds(src, scale);
  return b ? { origin: b.min, scale } : null;
};

/**
 * What a drawing draws, for every renderer: the model and the (real or
 * print-only) view its content comes from, and the model point at its frame
 * corner (drawingPlacement.ts; null when nothing stores it, and the emitter
 * places the content by its own corner). A 2D drawing uses
 * {@link itemDrawingPlacement}. Null when the view or the item is gone.
 */
export interface ResolvedDrawing {
  model: SceneModel;
  view: View;
  origin: Vec2 | null;
  /** The frame the content is emitted into and the point at its corner ({@link emittedFrame}). */
  into: { rect: PaperRect; origin: Vec2 | null };
  /** Set for a 2D drawing: its source (underlays included). */
  item?: ItemDrawingSource;
}

export const resolveDrawing = (
  m: SceneModel,
  sheet: Pick<Sheet, 'viewports'>,
  vp: Viewport,
  items?: ItemDrawings,
): ResolvedDrawing | null => {
  if (!vp.itemId) {
    const view = m.views[vp.viewId];
    if (!view) return null;
    if (view.itemId) return resolveDrawingView(m, view, vp, items);
    const origin = storedOrigin(m, view, vp);
    return { model: m, view, origin, into: emittedFrame(m, view, vp, origin) };
  }
  const src = items?.[vp.itemId];
  const at = itemDrawingPlacement(m, sheet, vp, items);
  if (!src || !at) return null;
  return { model: src.model, view: itemPrintView(src, at.scale), origin: at.origin, into: { rect: vp.sheetRect, origin: at.origin }, item: src };
};

/**
 * The 2D drawing a drawing's content comes from: a placed 2D drawing's own,
 * or the drawing a placed view looks at (v115: a drawing's views sit in the
 * model's view list with `itemId`). Undefined for a model drawing.
 */
export const drawingItemIdOf = (m: SceneModel, vp: Viewport): Id | undefined =>
  vp.itemId ?? (vp.viewId ? m.views[vp.viewId]?.itemId : undefined);

/**
 * The view of the model a drawing shows, or undefined when its content is not
 * the model's (a 2D drawing, a view of one, a schedule): the HLR projections
 * and section beyond lines are computed from the model for this view only.
 */
export const modelViewOf = (m: SceneModel, vp: Viewport): View | undefined => {
  const view = vp.itemId ? undefined : m.views[vp.viewId];
  return view && !view.itemId ? view : undefined;
};

/**
 * A view of a 2D drawing (v115) resolved for paper: the drawing's content and
 * underlays seen through the view (its storey, hidden layers, filters and
 * scale, resolved against the drawing's layers), placed by its centre point,
 * else by the corner of that content. Null when the drawing is gone.
 */
export const resolveDrawingView = (host: SceneModel, view: View, vp: Viewport, items?: ItemDrawings): ResolvedDrawing | null => {
  const src = view.itemId ? items?.[view.itemId] : undefined;
  if (!src) return null;
  const model = viewResolveModel(src.model, host);
  const scale = viewScaleOf(view, model);
  const origin = vp.center ? originOfCenter(vp.center, scale, vp.sheetRect) : (itemContentBounds(src, scale, { view, model })?.min ?? null);
  return { model, view, origin, into: { rect: vp.sheetRect, origin }, item: src };
};

/** The scale a drawing prints at: its view's, or a 2D drawing's own (its plan drawing's while lined up). */
export const drawingScaleOf = (
  m: SceneModel,
  sheet: Pick<Sheet, 'viewports'>,
  vp: Viewport,
): number | null => {
  if (!vp.itemId) {
    const view = m.views[vp.viewId];
    return view ? viewScaleOf(view, m) : null;
  }
  const host = alignHostOf(m, sheet, vp);
  return host ? viewScaleOf(m.views[host.viewId], m) : (vp.scale ?? 100);
};

/**
 * A drawing's title (D6 A, UI-69): its custom title, else its view's name
 * (a 2D drawing: the item's name). `itemNames` maps item ids to anything with
 * a name (the store's Spaces, or an {@link ItemDrawings} map).
 */
export const drawingTitle = (
  m: SceneModel,
  vp: Viewport,
  itemNames?: Record<string, { name: string } | undefined>,
): string => {
  const own = vp.title?.trim();
  if (own) return own;
  if (vp.itemId) return itemNames?.[vp.itemId]?.name ?? '2D drawing';
  if (vp.scheduleId) return m.schedules?.[vp.scheduleId]?.name ?? 'Missing schedule';
  return m.views[vp.viewId]?.name ?? 'Missing view';
};

/**
 * Whether a 2D drawing is a page of writing and no drawing to scale: one that stands alone at 1:1 and holds nothing
 * but text, tables and the boxes they are set in. Any line or fill of its own makes it a drawing: a detail in full size
 * says 1:1, with dimensions or without.
 */
const laidOutOnPaper = (vp: Viewport, items?: ItemDrawings): boolean => {
  const src = vp.itemId && !vp.alignWith && vp.scale === 1 ? items?.[vp.itemId] : undefined;
  if (!src || src.underlays.length) return false;
  const { annotations, profiles, edges, filledRegions } = src.model;
  const notes = Object.values(annotations);
  if (!notes.length || notes.some((a) => a.kind !== 'text' && a.kind !== 'schedule') || Object.keys(filledRegions ?? {}).length) return false;
  const boxes = new Set(notes.flatMap((a) => (a.kind === 'text' && a.boxProfileId ? [a.boxProfileId] : [])));
  const framed = new Set(Object.values(profiles).flatMap((p) => (boxes.has(p.id) ? p.edgeIds : [])));
  return Object.keys(edges).every((id) => framed.has(id));
};

/**
 * The one title line every renderer prints below a drawing (UI-69 / UI-70):
 * number, title and scale at the paper size ('1:100 @ A1'), joined by `sep`
 * (' · ' on screen and in SVG, ' - ' in PDF). A shadow diagram also states
 * the flat ground its shadows fall on; a 3D view printed as a picture and a
 * page of notes ({@link laidOutOnPaper}) have no scale to state. `paper` is the
 * sheet's effective size (its template's); absent, the scale stands alone.
 * Null when the drawing hides its title.
 */
export const drawingTitleLine = (
  m: SceneModel,
  sheet: Pick<Sheet, 'viewports'>,
  vp: Viewport,
  items?: ItemDrawings,
  sep = ' · ',
  paper?: PaperSize,
): string | null => {
  if (vp.titleHidden) return null;
  // A schedule prints its own title over the table (v111): no second line below.
  if (vp.scheduleId) return null;
  const scale = pictureViewOf(m, vp) || laidOutOnPaper(vp, items) ? null : drawingScaleOf(m, sheet, vp);
  const parts = [drawingNumberOf(sheet, vp.id), drawingTitle(m, vp, items)];
  const ground = vp.itemId ? null : shadowGroundNote(m, m.views[vp.viewId]);
  if (ground) parts.push(ground);
  if (scale) parts.push(paper ? `${scaleLabel(scale)} @ ${paper}` : scaleLabel(scale));
  return parts.join(sep);
};

/**
 * Which title line a drawing takes under its frame: 0 for an ordinary
 * drawing, 1, 2, ... for the 2D drawings lined up with a plan drawing (in
 * placement order), so stacked drawings' titles never print on top of each other.
 */
export const titleLineIndex = (m: SceneModel, sheet: Pick<Sheet, 'viewports'>, vp: Viewport): number => {
  const host = alignHostOf(m, sheet, vp);
  if (!host) return 0;
  const stack = Object.values(sheet.viewports).filter((o) => o.alignWith === host.id && alignHostOf(m, sheet, o));
  return stack.findIndex((o) => o.id === vp.id) + 1;
};

/** The drawings that move with `vp`: itself, its plan drawing and every 2D drawing lined up with either. */
export const drawingStack = (m: SceneModel, sheet: Pick<Sheet, 'viewports'>, vp: Viewport): string[] => {
  const host = alignHostOf(m, sheet, vp) ?? vp;
  const out = [host.id];
  for (const o of Object.values(sheet.viewports))
    if (o.id !== host.id && o.alignWith === host.id && alignHostOf(m, sheet, o)) out.push(o.id);
  if (!out.includes(vp.id)) out.push(vp.id);
  return out;
};

const rectsOverlap = (a: PaperRect, b: PaperRect, gap: number): boolean =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/** The notice when a page has no free spot and a new drawing lands beside it. */
export const NO_FREE_SPOT_NOTICE = 'No free space on this sheet: the drawing was placed beside it';

/** True when `r` runs past any edge of the paper (a full page placed it beside the sheet). */
export const rectOffPaper = (r: PaperRect, page: { width: number; height: number }): boolean =>
  r.x < -1e-6 || r.y < -1e-6 || r.x + r.w > page.width + 1e-6 || r.y + r.h > page.height + 1e-6;

/**
 * A free frame for a drawing placed without a drop point (UI-61: "Add" never
 * stacks drawings on one rectangle). Fills the page in rows from the top-left
 * (the default placement rule: rows, 10 mm gap, top-left, above the title
 * strip band), keeping a gap to
 * every frame already there; a full page puts it beside the rightmost frame
 * ({@link rectOffPaper} tells the caller, which notifies the user).
 */
export const freeDrawingRect = (
  taken: PaperRect[],
  size: { w: number; h: number },
  page: { width: number; height: number },
): PaperRect => {
  const w = Math.min(size.w, page.width - PLACE_GAP * 2);
  const h = Math.min(size.h, placeableHeight(page));
  const step = 5;
  // Frames stay above the title strip band (PLACE_BOTTOM), as on a drop.
  for (let y = page.height - PLACE_GAP - h; y >= PLACE_BOTTOM - 1e-6; y -= step) {
    for (let x = PLACE_GAP; x + w <= page.width - PLACE_GAP + 1e-6; x += step) {
      const r = { x, y, w, h };
      if (!taken.some((t) => rectsOverlap(t, r, PLACE_GAP / 2))) return r;
    }
  }
  // No free spot: place it beside the rightmost drawing, top-aligned in the
  // margin. It may lie past the paper's right edge (the user moves it), but
  // it never lands on top of another drawing.
  const right = taken.reduce((r, t) => Math.max(r, t.x + t.w), 0);
  return { x: taken.length ? right + PLACE_GAP : PLACE_GAP, y: page.height - PLACE_GAP - h, w, h };
};

/**
 * A drawing's boundary in **model** coordinates: its crop outer ring when set,
 * else the frame rectangle mapped through the placement (so a never-cropped
 * drawing can still be pushed/pulled/boolean-edited: the edit materializes
 * the rect as a crop polygon). On a section or elevation the ring is in its
 * `(h, v)`, on a 3D view in its image at the target. Null for a 2D drawing's
 * view, a picture and an empty level. `m` is a settled model.
 */
export const viewportBoundaryModelRing = (m: SceneModel, view: View, vp: Viewport): Vec2[] | null => {
  if (!drawingTakesCrop(m, vp)) return null;
  if (vp.clip && vp.clip.outer.length >= 3) return vp.clip.outer;
  const origin = drawingOrigin(m, view, vp);
  if (!origin) return null;
  const r = vp.sheetRect;
  const scale = viewScaleOf(view, m);
  const toModel = (px: number, py: number): Vec2 => [
    origin[0] + paperMmToModelMm(px - r.x, scale),
    origin[1] + paperMmToModelMm(py - r.y, scale),
  ];
  return [toModel(r.x, r.y), toModel(r.x + r.w, r.y), toModel(r.x + r.w, r.y + r.h), toModel(r.x, r.y + r.h)];
};

/**
 * A paper point (paper-mm, y-up) → the point of the drawing under it, through
 * its placement (the point at the frame's lower-left corner and the view's
 * scale). Any paper point maps, inside the frame or not. Null for a drawing
 * that takes no crop or an empty one. `m` is a settled model.
 */
export const drawingPaperToModel = (m: SceneModel, view: View, vp: Viewport, p: Vec2): Vec2 | null => {
  const origin = drawingTakesCrop(m, vp) ? drawingOrigin(m, view, vp) : null;
  if (!origin) return null;
  const scale = viewScaleOf(view, m);
  return [origin[0] + paperMmToModelMm(p[0] - vp.sheetRect.x, scale), origin[1] + paperMmToModelMm(p[1] - vp.sheetRect.y, scale)];
};

/** A point of the drawing → paper (paper-mm, y-up): the inverse of {@link drawingPaperToModel}. */
export const drawingModelToPaper = (m: SceneModel, view: View, vp: Viewport, p: Vec2): Vec2 | null => {
  const origin = drawingTakesCrop(m, vp) ? drawingOrigin(m, view, vp) : null;
  return origin ? placeModelPointOnPaper(p, origin, viewScaleOf(view, m), vp.sheetRect as PaperRect) : null;
};

/** A drawing's boundary rings (outer + holes) placed on paper (paper-mm, y-up). */
export const viewportBoundaryPaperRings = (
  m: SceneModel,
  view: View,
  vp: Viewport,
  origin: Vec2,
): Vec2[][] | null => {
  if (!vp.clip || vp.clip.outer.length < 3 || (view.kind === '3d' && vp.picture)) return null;
  const scale = viewScaleOf(view, m);
  return [vp.clip.outer, ...vp.clip.holes].map((ring) =>
    ring.map((p) => placeModelPointOnPaper(p, origin, scale, vp.sheetRect as PaperRect)),
  );
};

/** A drawing's boundary OUTER ring on paper: crop outer when set, else the frame rect. */
const boundaryOuterPaper = (m: SceneModel, view: View, vp: Viewport): Vec2[] | null => {
  const r = vp.sheetRect;
  if (vp.clip && vp.clip.outer.length >= 3 && drawingTakesCrop(m, vp)) {
    const origin = storedOrigin(m, view, vp);
    if (origin) {
      const scale = viewScaleOf(view, m);
      return vp.clip.outer.map((p) => placeModelPointOnPaper(p, origin, scale, r as PaperRect));
    }
  }
  return rectRing(r);
};

/** A frame rectangle as a paper ring (paper-mm, y-up). */
const rectRing = (r: PaperRect): Vec2[] => [
  [r.x, r.y],
  [r.x + r.w, r.y],
  [r.x + r.w, r.y + r.h],
  [r.x, r.y + r.h],
];

const segDist = (p: Vec2, a: Vec2, b: Vec2): number => {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const denom = abx * abx + aby * aby;
  if (denom === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / denom));
  return Math.hypot(p[0] - (a[0] + abx * t), p[1] - (a[1] + aby * t));
};

/**
 * Hover-pick candidates on an open layout at `pagePt` (paper-mm, y-up): for
 * every drawing, its boundary corners (rank 0, vertex-like), boundary segments
 * (rank 2, edge-like) and the drawing itself by interior containment (rank 4,
 * area-like) — the fill-region grammar on paper. Same ranked shape as
 * `pickCandidatesAt`, so the shared hover machine (Tab list, commitPick)
 * consumes it unchanged. Boundary corner/segment picks exist for the model's
 * own views (a crop, or a picture's frame); 2D drawings and schedules pick whole.
 */
export const sheetPickCandidatesAt = (
  m: SceneModel,
  sheet: Sheet,
  pagePt: Vec2,
  tol: number,
): RankedCandidate[] => {
  const out: RankedCandidate[] = [];
  for (const vp of Object.values(sheet.viewports)) {
    const view = m.views[vp.viewId];
    // A 2D drawing picks whole, by its frame (its boundary is not editable).
    if (!view && !vp.itemId && !vp.scheduleId) continue;
    // A schedule picks whole by its live frame (v111), as a 2D drawing does.
    const ring = view ? boundaryOuterPaper(m, view, vp) : rectRing(vp.scheduleId ? scheduleDrawingRect(m, vp) : vp.sheetRect);
    if (!ring) continue;
    // A view of a 2D drawing (v115) picks whole too, as the drawing itself does.
    const editable = !!view && !view.itemId;
    let nearestEdge = Infinity;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      if (editable) {
        const dv = Math.hypot(pagePt[0] - a[0], pagePt[1] - a[1]);
        if (dv <= tol)
          out.push({ candidate: { kind: 'drawingVertex', sheetId: sheet.id, id: vp.id, index: i }, rank: 0, dist: dv });
        const de = segDist(pagePt, a, b);
        if (de <= tol)
          out.push({ candidate: { kind: 'drawingEdge', sheetId: sheet.id, id: vp.id, index: i }, rank: 2, dist: de });
        nearestEdge = Math.min(nearestEdge, de);
      } else {
        nearestEdge = Math.min(nearestEdge, segDist(pagePt, a, b));
      }
    }
    // The drawing itself: interior containment (dist 0), or the outline within
    // tolerance for kinds without boundary editing.
    if (pointInPolygon(pagePt, ring))
      out.push({ candidate: { kind: 'drawing', sheetId: sheet.id, id: vp.id }, rank: 4, dist: 0 });
    else if (nearestEdge <= tol)
      out.push({ candidate: { kind: 'drawing', sheetId: sheet.id, id: vp.id }, rank: 4, dist: nearestEdge });
  }
  out.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.dist - b.dist));
  return out;
};

// --- boundary ring editing (the polyline verbs, shared by drag + palette) ---

const ringEdgeNormal = (ring: Vec2[], index: number): Vec2 | null => {
  const a = ring[index];
  const b = ring[(index + 1) % ring.length];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 1e-9) return null;
  return [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
};

/**
 * Offset one edge of a ring along its normal by the projection of `delta`
 * (same units as the ring) — the push/pull drag primitive.
 */
export const offsetBoundaryEdge = (ring: Vec2[], index: number, delta: Vec2): Vec2[] => {
  const n = ringEdgeNormal(ring, index);
  if (!n) return ring;
  const s = delta[0] * n[0] + delta[1] * n[1];
  return ring.map((p, i) =>
    i === index || i === (index + 1) % ring.length ? [p[0] + n[0] * s, p[1] + n[1] * s] : [p[0], p[1]],
  );
};

/**
 * Offset one edge by a signed distance where **positive = outward** (grows the
 * boundary) regardless of the ring's winding — the numeric push/pull.
 */
export const offsetBoundaryEdgeOutward = (ring: Vec2[], index: number, distance: number): Vec2[] => {
  const n = ringEdgeNormal(ring, index);
  if (!n) return ring;
  // For a CCW ring (positive signed area) the left normal [-dy,dx] points
  // INWARD, so outward flips it; a CW ring is the mirror.
  const ccw = signedPolygonArea(ring) > 0;
  const s = ccw ? -distance : distance;
  return ring.map((p, i) =>
    i === index || i === (index + 1) % ring.length ? [p[0] + n[0] * s, p[1] + n[1] * s] : [p[0], p[1]],
  );
};

/**
 * Unit outward normal of edge `index` (winding-agnostic): the direction a
 * positive push/pull grows the boundary. Null on a degenerate edge.
 */
export const boundaryEdgeOutwardNormal = (ring: Vec2[], index: number): Vec2 | null => {
  const n = ringEdgeNormal(ring, index);
  if (!n) return null;
  const ccw = signedPolygonArea(ring) > 0;
  return ccw ? [-n[0], -n[1]] : n;
};

/** Move one vertex of a ring by `delta` (the corner-drag primitive). */
export const offsetBoundaryVertex = (ring: Vec2[], index: number, delta: Vec2): Vec2[] =>
  ring.map((p, i) => (i === index ? [p[0] + delta[0], p[1] + delta[1]] : [p[0], p[1]]));

/** Insert a vertex at the midpoint of edge `index` (polyline "Add vertex"). */
export const insertBoundaryVertex = (ring: Vec2[], index: number): Vec2[] => {
  const a = ring[index];
  const b = ring[(index + 1) % ring.length];
  const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  return [...ring.slice(0, index + 1), mid, ...ring.slice(index + 1)];
};

/** Remove vertex `index` (merging its edges), or null when < 3 would remain. */
export const removeBoundaryVertex = (ring: Vec2[], index: number): Vec2[] | null =>
  ring.length <= 3 ? null : ring.filter((_, i) => i !== index);

/** Axis-aligned bounds of a set of paper rings (label anchoring). */
export const ringsPaperBounds = (rings: Vec2[][]): { min: Vec2; max: Vec2 } => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of rings)
    for (const p of ring) {
      minX = Math.min(minX, p[0]);
      minY = Math.min(minY, p[1]);
      maxX = Math.max(maxX, p[0]);
      maxY = Math.max(maxY, p[1]);
    }
  return { min: [minX, minY], max: [maxX, maxY] };
};
