/**
 * The frame a newly placed drawing gets: how large it is on paper and which
 * point of the drawing sits at its middle.
 *
 * The frame holds what the view prints at its scale, centred. Where that is
 * larger than the page (a site of a kilometre round a house), it holds what is
 * built, with some of the site around it, and the rest is cut by the frame.
 */
import type { SceneModel, View } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { arcBounds } from '../geometry/arc';
import { hiddenLayerMap, resolveViewSettings, viewScaleOf } from '../doc/viewSettings';
import { renoContext } from '../renovation';
import { datumLabel, sectionDatumLevels } from '../annotation/levels';
import { sectionAnnotationPrintSet } from '../export/annoPrint';
import { textAdvance } from '../text/fonts';
import { buildSectionScene } from '../view/sectionScene';
import { elevationMarkerGlyph, elevationMarkerOnLevel, sectionMarkerGlyph } from '../view/elevations';
import { viewResolveModel } from '../doc/drawingViews';
import { view3dPaperExtent } from '../view/view3dDrawing';
import { viewDrawingPrims } from '../export/dxfPrims';
import { planContentBounds, printedTextCorners } from './contentBounds';
import { cutContentBounds } from './drawingPlacement';
import { PLACE_BOTTOM, PLACE_GAP, itemContentBounds, type ItemDrawingSource, type ItemDrawings } from './drawings';

type Page = { width: number; height: number };
type Box = { min: Vec2; max: Vec2 };

/** Padding (paper-mm) around a drawing's content inside its frame. */
const FRAME_PAD = 4;
/** Padding round what is built when the frame cuts the site around it. */
const SITE_PAD = 15;

export interface DrawingFit {
  /** Frame size, paper mm. */
  size: { w: number; h: number };
  /** The drawing point for the middle of the frame (`Viewport.center`); absent for a 3D view and an empty one. */
  center?: Vec2;
}

/** The widest and tallest a frame is made on a page: clear of its margins and of the title strip band. */
const roomOn = (page: Page): { w: number; h: number } => ({
  w: page.width * 0.9,
  h: Math.min(page.height * 0.9, Math.max(20, page.height - PLACE_GAP - PLACE_BOTTOM)),
});

const clampSize = (w: number, h: number, page: Page): { w: number; h: number } => {
  const room = roomOn(page);
  return { w: Math.min(Math.max(w, 20), room.w), h: Math.min(Math.max(h, 20), room.h) };
};

const defaultSize = (page: Page): { w: number; h: number } => ({ w: page.width * 0.6, h: page.height * 0.6 });

const fitBox = (b: Box, scale: number, page: Page, pad = FRAME_PAD): DrawingFit => ({
  size: clampSize((b.max[0] - b.min[0]) / scale + pad * 2, (b.max[1] - b.min[1]) / scale + pad * 2, page),
  center: [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2],
});

/** The model with nothing but what is built: no ground, no planting. */
const builtOnly = (m: SceneModel): SceneModel => ({ ...m, terrains: {}, plants: {}, plantingAreas: {} });

/** The largest one thing may be, in drawing mm, to count as built: a river or a road longer than the page is site. */
type Limit = [number, number];

/** A growing box that leaves out whatever is larger than `limit` by itself. */
const boxOf = (limit: Limit = [Infinity, Infinity]) => {
  const b: Box = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] };
  return {
    add: (pts: readonly Vec2[]): void => {
      const o: Box = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] };
      for (const p of pts)
        for (const i of [0, 1] as const) {
          o.min[i] = Math.min(o.min[i], p[i]);
          o.max[i] = Math.max(o.max[i], p[i]);
        }
      if (o.max[0] - o.min[0] > limit[0] || o.max[1] - o.min[1] > limit[1]) return;
      for (const i of [0, 1] as const) {
        b.min[i] = Math.min(b.min[i], o.min[i]);
        b.max[i] = Math.max(b.max[i], o.max[i]);
      }
    },
    box: (): Box | null => (Number.isFinite(b.min[0]) ? b : null),
  };
};

/** Bounds of everything a plan prints through its view (its hidden layers stay out), its section and elevation markers aside. */
const planPrintBounds = (m: SceneModel, view: View, limit?: Limit): Box | null => {
  const p = viewDrawingPrims({ ...m, sectionLines: {} }, view, { originOverride: [0, 0] });
  if (!p) return null;
  const b = boxOf(limit);
  for (const s of p.strokes) {
    const pts = [...s.pts];
    s.bulges?.forEach((bulge, i) => {
      const next = s.pts[i + 1] ?? (s.closed ? s.pts[0] : undefined);
      if (!bulge || !next) return;
      const arc = arcBounds(s.pts[i], next, 4 * Math.atan(bulge));
      pts.push(arc.min, arc.max);
    });
    b.add(pts);
  }
  for (const f of p.fills) b.add(f.rings.flat());
  for (const t of p.texts) b.add(printedTextCorners(t, p.scale));
  return b.box();
};

/** {@link cutContentBounds} of what is built: the solids a section or elevation shows, none longer or taller than `limit`. */
const cutBuiltBounds = (m: SceneModel, view: View, limit: Limit): Box | null => {
  const line = view.sectionLineId ? m.sectionLines[view.sectionLineId] : undefined;
  if (!line) return cutContentBounds(builtOnly(m), view);
  const resolved = resolveViewSettings(view, m);
  const scene = buildSectionScene(builtOnly(m), line, hiddenLayerMap(resolved), renoContext(m, resolved.renovationFilterId));
  const solids = new Map<string, Vec2[]>();
  const at = (id: string): Vec2[] => {
    const k = solids.get(id) ?? [];
    solids.set(id, k);
    return k;
  };
  for (const c of scene.cuts) at(c.solidId).push(...c.regions.flatMap((r) => r.outer), ...c.chains.flat());
  for (const { solidId, body } of scene.bodies) {
    const pts = at(solidId);
    for (let i = 0; i < body.positions.length; i += 3) pts.push([body.positions[i], body.positions[i + 1]]);
  }
  const b = boxOf(limit);
  for (const pts of solids.values()) if (pts.length) b.add(pts);
  const notes = sectionAnnotationPrintSet(m, view);
  for (const l of notes.lines) b.add([l.a, l.b]);
  for (const t of notes.texts) b.add(printedTextCorners(t, viewScaleOf(view, m)));
  return b.box();
};

/**
 * The bounds of what is built on a page it does not fill with its site: a
 * thing larger than the page is site, and where the rest is still too large,
 * one larger than half of it, and so on.
 */
const builtBounds = (room: { w: number; h: number }, scale: number, measure: (limit: Limit) => Box | null): Box | null => {
  let first: Box | null = null;
  for (const k of [1, 2, 4]) {
    const b = measure([(room.w * scale) / k, (room.h * scale) / k]);
    if (!b) break;
    if ((b.max[0] - b.min[0]) / scale + SITE_PAD * 2 <= room.w && (b.max[1] - b.min[1]) / scale + SITE_PAD * 2 <= room.h) return b;
    first ??= b;
  }
  return first;
};

/** A section or elevation marker this close to what a plan shows is framed with it, paper mm: the frame never cuts one in half. */
const MARKER_NEAR = 30;
/** And one the frame would touch once it holds the others. */
const MARKER_TOUCHED = 14;

/** `b` with the section and elevation marker heads that stand at it. */
const withMarkers = (m: SceneModel, view: View, b: Box, scale: number): Box => {
  const hidden = hiddenLayerMap(resolveViewSettings(view, m));
  const heads = Object.values(m.sectionLines).flatMap((line) => {
    if ((line.layerId && hidden[line.layerId]) || (line.marker && !elevationMarkerOnLevel(line, view.levelId ?? 'level-0'))) return [];
    const one = elevationMarkerGlyph(line, scale);
    return one ? [one] : (sectionMarkerGlyph(line, scale)?.heads ?? []);
  });
  const grow = (by: Box, near: number): Box => {
    const out = boxOf();
    out.add([by.min, by.max]);
    for (const g of heads) {
      const gap = [0, 1].map((i) => Math.max(0, by.min[i] - g.center[i], g.center[i] - by.max[i]) / scale);
      if (Math.max(...gap) > near) continue;
      const name = textAdvance(g.label.text, {}, g.label.height) * scale;
      out.add([...g.circle, ...g.pointer, g.refAt, [g.label.at[0] - name, g.label.at[1]], [g.label.at[0] + name, g.label.at[1]]]);
    }
    return out.box()!;
  };
  return grow(grow(b, MARKER_NEAR), MARKER_TOUCHED);
};

const fitPlan = (m: SceneModel, view: View, page: Page): DrawingFit | null => {
  const scale = viewScaleOf(view, m);
  // What prints on no layer the view shows still counts where nothing else does.
  const all = planPrintBounds(m, view) ?? planContentBounds(m, view.levelId ?? 'level-0', view);
  if (!all) return null;
  const room = roomOn(page);
  const fits = (all.max[0] - all.min[0]) / scale + FRAME_PAD * 2 <= room.w && (all.max[1] - all.min[1]) / scale + FRAME_PAD * 2 <= room.h;
  const built = fits ? null : builtBounds(room, scale, (limit) => planPrintBounds(builtOnly(m), view, limit));
  const content = built ?? all;
  const marked = withMarkers(m, view, content, scale);
  const pad = (b: Box): DrawingFit => {
    // Beside a marker the plain margin is enough: the site shows on round it.
    const grown = built ? boxOf() : null;
    if (grown) {
      const extra = (SITE_PAD - FRAME_PAD) * scale;
      grown.add([[content.min[0] - extra, content.min[1] - extra], [content.max[0] + extra, content.max[1] + extra], b.min, b.max]);
    }
    return fitBox(grown?.box() ?? b, scale, page);
  };
  const w = (marked.max[0] - marked.min[0]) / scale + FRAME_PAD * 2;
  const h = (marked.max[1] - marked.min[1]) / scale + FRAME_PAD * 2;
  return pad(w <= room.w && h <= room.h ? marked : content);
};

/** Paper mm the storey names take at the left edge of a section's or elevation's frame. */
const storeyNamesWidth = (m: SceneModel, b: Box): number =>
  Math.max(
    0,
    ...sectionDatumLevels(m)
      .filter((l) => l.elevation >= b.min[1] && l.elevation <= b.max[1])
      .map((l) => textAdvance(datumLabel(m, l.name, l.elevation), {}, DATUM_TEXT) + 2),
  );
const DATUM_TEXT = 3.5;
/** Paper mm the scale bar takes above a section or elevation. */
const SCALE_BAR_ROOM = 7;

/** A section or elevation: a long site is cut at the sides and below, and the storey names stand clear of the drawing at its left. */
const fitCut = (m: SceneModel, view: View, page: Page): DrawingFit | null => {
  const scale = viewScaleOf(view, m);
  const all = cutContentBounds(m, view);
  if (!all) return null;
  const room = roomOn(page);
  const over = (all.max[0] - all.min[0]) / scale + FRAME_PAD * 2 > room.w || (all.max[1] - all.min[1]) / scale + FRAME_PAD * 2 > room.h;
  const built = over ? builtBounds(room, scale, (limit) => cutBuiltBounds(m, view, limit)) : null;
  const extra = (SITE_PAD - FRAME_PAD) * scale;
  const b: Box = { min: [...all.min], max: [...all.max] };
  if (built)
    for (const i of [0, 1] as const) {
      b.min[i] = Math.max(all.min[i], built.min[i] - extra);
      b.max[i] = Math.min(all.max[i], built.max[i] + extra);
    }
  const names = storeyNamesWidth(m, b);
  const left = (built?.min[0] ?? all.min[0]) - names * scale;
  if ((b.max[0] - left) / scale + FRAME_PAD * 2 <= room.w) b.min[0] = Math.min(b.min[0], left);
  // The scale bar has the top edge to itself.
  const top = (built?.max[1] ?? all.max[1]) + SCALE_BAR_ROOM * scale;
  if ((top - b.min[1]) / scale + FRAME_PAD * 2 <= room.h) b.max[1] = Math.max(b.max[1], top);
  return fitBox(b, scale, page);
};

/**
 * The frame of a view placed on a page. A view of a 2D drawing is measured
 * from that drawing, read from `items`. A view that shows nothing gets 60% of
 * the page.
 */
export const fitDrawing = (m: SceneModel, view: View, page: Page, items?: ItemDrawings): DrawingFit => {
  if (view.itemId) {
    const src = items?.[view.itemId];
    const model = src && viewResolveModel(src.model, m);
    const scale = model ? viewScaleOf(view, model) : 100;
    const b = src && model ? itemContentBounds(src, scale, { view, model }) : null;
    return b ? fitBox(b, scale, page) : { size: defaultSize(page) };
  }
  if (view.kind === '3d') {
    const e = view3dPaperExtent(m, view);
    return { size: e ? clampSize(e.w + FRAME_PAD * 2, e.h + FRAME_PAD * 2, page) : defaultSize(page) };
  }
  return (view.kind === 'plan' ? fitPlan(m, view, page) : fitCut(m, view, page)) ?? { size: defaultSize(page) };
};

/** The frame of a whole 2D drawing at `scale`. */
export const fitItemDrawing = (src: ItemDrawingSource, scale: number, page: Page): DrawingFit => {
  const b = itemContentBounds(src, scale);
  return b ? fitBox(b, scale, page) : { size: defaultSize(page) };
};

/** The natural frame size of a view ({@link fitDrawing}). */
export const viewNaturalPaperSize = (m: SceneModel, view: View, page: Page, items?: ItemDrawings): { w: number; h: number } =>
  fitDrawing(m, view, page, items).size;

/** The natural frame size of a 2D drawing at `scale`. */
export const itemNaturalPaperSize = (src: ItemDrawingSource, scale: number, page: Page): { w: number; h: number } =>
  fitItemDrawing(src, scale, page).size;
