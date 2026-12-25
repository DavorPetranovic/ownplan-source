/**
 * Drawing primitives for the DXF writer (G28). A view's printable content,
 * gathered from the same core helpers the SVG and PDF emitters draw from
 * (planPrint.ts, annoPrint.ts, the wall, stair, structural, roof and terrain
 * resolvers, the section drawing content), flattened into layered polylines,
 * filled areas and texts.
 *
 * Geometry is in the drawing's own frame: model mm for a plan, (h, v) mm for
 * a section or elevation. Pen weights, dash lengths and text heights are paper
 * mm, as in the print primitives; the writer scales them for model space.
 * Every primitive carries a layer name: the model layer of the element it
 * belongs to when known, else a fallback per element kind
 * ({@link DXF_FALLBACK_LAYERS}).
 */
import type { SceneModel, Id, View, Wall } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { TextFace } from '../text/fonts';
import { isArc } from '../geometry/arc';
import { buildLevelIndex, isLayerHidden, isShownOnLevel } from '../model';
import { groupEdgeIds } from '../group';
import { resolveWallAppearance, resolveTerrainAppearance, type ResolvedAppearance } from '../appearance/resolve';
import { renoContext } from '../renovation';
import { railingsOf } from '../railings';
import { isRoofPlanView, roofPlanPrint } from '../roofs/roofPlan2d';
import { partsPlanOf, partsPlanPrint } from '../parts/plan2d';
import { wallOutline } from '../wall/outline';
import { resolveWallBands } from '../wall/junctions';
import { openingsOfWall, openingQuad, openingPlanSymbol, subtractOpeningsFromStrokes } from '../wall/openings';
import { showsWallSkins } from '../wall/wallTypes';
import { wallSkinPlanLines, SKIN_LINE_WEIGHT, SKIN_CORE_LINE_WEIGHT } from '../wall/skins';
import { paperDashArray } from '../appearance/lineType';
import {
  projectModelElevation,
  elevationSegmentsExtent,
  elevationGroundLine,
  projectOpeningLinesElevation,
  ELEVATION_OPENING_DASH,
  ELEVATION_OPENING_WEIGHT,
} from '../view/project';
import { annotationPrintSet, sectionAnnotationPrintSet, withAnnotationBounds, type AnnoPrintSet, type AnnoPrintText } from './annoPrint';
import { datumLabel, sectionDatumLevels } from '../annotation/levels';
import {
  annoStackPrint,
  planPrintEdges,
  planUnderlayPrint,
  railingsPrint,
  siteSetbackPrint,
  sectionEnvelopePrint,
  textBoxFramePrint,
  HATCH_PRINT_WEIGHT,
  PLAN_CUT_LINE,
  cutLineWeight,
  CUT_JOINT_WEIGHT,
  SYMBOL_INK,
  SYMBOL_PRINT_WEIGHT,
  type PlanPrintLayer,
  type PlanPrintOptions,
  type PrintStroke,
  type PrintUnit,
  printStairCovers,
} from './planPrint';
import {
  buildSectionDrawingContent,
  sectionCutPaint,
  sectionCutPens,
  ELEVATION_GROUND_INK,
  ELEVATION_GROUND_WEIGHT,
  NATURAL_GROUND_LABEL,
  groundPocheRings,
} from '../view/sectionScene';
import { glassPrint, seeThroughInput } from '../view/glassPrint';
import { GROUND_CAPTION_TEXT, groundCaptionAt } from '../view/groundCaption';
import { chainSegments, near } from '../geometry/chains';
import { sectionPlantPrint } from '../view/sectionPlants';
import { plantingRecords } from '../planting/plan';
import { sectionCutHatches, SECTION_HATCH_WEIGHT } from '../view/sectionHatch';
import type { UnderlayPrint } from '../layout/drawings';
import { planPlacementOrigin } from '../layout/contentBounds';
import { hiddenLayerMap, resolveViewSettings, viewScaleOf } from '../doc/viewSettings';
import {
  freeOpeningAppearance,
  freeOpeningsOnPlan,
  stairsOnPlan,
  stairPrint,
  structuralOnPlan,
  structuralPrint,
  DEFAULT_POCHE,
  GROUND_POCHE,
  CUT_LINE,
  BEYOND_LINE,
  DXF_CAP_RATIO,
  paperInk,
  underlayPaperPen,
} from './svg';

const LEVEL_0 = 'level-0';

/** Layer names for content whose element has no model layer, per element kind. */
export const DXF_FALLBACK_LAYERS = {
  lines: 'Lines',
  walls: 'Walls',
  openings: 'Openings',
  stairs: 'Stairs',
  railings: 'Railings',
  structure: 'Structure',
  objects: 'Objects',
  roofs: 'Roofs',
  ramps: 'Ramps',
  ceilings: 'Ceilings',
  footings: 'Footings',
  terrain: 'Terrain',
  setbacks: 'Setbacks',
  envelope: 'Envelope',
  fills: 'Fills',
  hatch: 'Hatch',
  projection: 'Projection',
  cut: 'Cut',
  beyond: 'Beyond',
  annotation: 'Annotation',
  datums: 'Datums',
  ground: 'Ground',
  underlay: 'Underlay',
  frame: 'Frame',
  marks: 'Marks',
  title: 'Title',
} as const;

/** A polyline at one pen. `bulges[i]` bends the span from `pts[i]` to `pts[i + 1]` (DXF bulge, tan of a quarter of the CCW sweep). */
export interface DxfStroke {
  layer: string;
  color: string;
  /** Paper mm. */
  weight: number;
  /** Paper-mm dash pattern (dash, gap, ...), null = continuous. */
  dash: number[] | null;
  /** The model line type's name, used to name the DXF linetype. */
  lineTypeName?: string;
  pts: Vec2[];
  bulges?: number[];
  closed?: boolean;
  /** Draw sequence (v106, see writeDxf): absent = the plain group. */
  seq?: number;
}

/** A filled area: outer ring then holes (even-odd), one colour. */
export interface DxfFill {
  layer: string;
  color: string;
  rings: Vec2[][];
  /** An AutoCAD Color Index that overrides `color` (a text background is 255: colour 7 would plot black). */
  aci?: number;
  /** Draw sequence (v106, see writeDxf): absent = the plain group. */
  seq?: number;
}

/** A single-line text. */
export interface DxfLabel {
  layer: string;
  color: string;
  at: Vec2;
  text: string;
  /** Font size (em) in paper mm, as the SVG and PDF print it. */
  height: number;
  anchor: 'start' | 'middle' | 'end';
  /** Vertical anchor at `at`; absent = the baseline. */
  valign?: 'bottom' | 'middle' | 'top';
  /** Font, weight and slant (a text style's): the writer gives it a STYLE; absent = Standard. */
  face?: TextFace;
  /** CCW radians. */
  rotation?: number;
  /** Draw sequence (v106, see writeDxf): absent = the plain group. */
  seq?: number;
}

export interface DrawingPrims {
  strokes: DxfStroke[];
  fills: DxfFill[];
  texts: DxfLabel[];
  /** The drawing's scale denominator. */
  scale: number;
  /** The drawing-frame point a sheet places at its frame's lower-left corner. */
  origin: Vec2;
}

/** What a view's primitives need beyond the model (the caller owns the HLR engine). */
export interface DrawingPrimsOptions {
  /** Precomputed section beyond lines by view id (`precomputeSectionBeyond`). */
  sectionBeyond?: Record<Id, Float32Array>;
  plan?: PlanPrintOptions;
  /** A 2D drawing lined up with a plan drawing passes its own origin. */
  originOverride?: Vec2;
  /** The size of the frame the drawing is written into (paper mm): what is written at its edge stays inside. */
  frame?: { w: number; h: number };
}

/** Element id -> model layer name, for every element kind a print primitive can name. */
const elementLayers = (m: SceneModel): { byElement: Map<Id, string>; byEdge: Map<Id, string> } => {
  const name = (layerId: Id | undefined): string | undefined => (layerId ? m.layers[layerId]?.name?.trim() || undefined : undefined);
  const byElement = new Map<Id, string>();
  const byProfile = new Map<Id, string>();
  const put = (id: Id, layerId: Id | undefined) => {
    const n = name(layerId);
    if (n) byElement.set(id, n);
    return n;
  };
  for (const ex of Object.values(m.extrusions)) {
    const n = put(ex.id, ex.layerId);
    if (n) for (const pid of [ex.outerProfileId, ...(ex.holeProfileIds ?? [])]) byProfile.set(pid, n);
  }
  for (const fr of Object.values(m.filledRegions)) {
    const n = put(fr.id, fr.layerId);
    if (n) for (const pid of [fr.outerProfileId, ...(fr.holeProfileIds ?? [])]) byProfile.set(pid, n);
  }
  for (const p of Object.values(m.profiles)) if (p.type === 'openPath') {
    const n = put(p.id, p.layerId);
    if (n) byProfile.set(p.id, n);
  }
  for (const t of Object.values(m.terrains)) {
    const n = put(t.id, t.layerId);
    if (n)
      for (const r of Object.values(t.regions ?? {})) {
        byElement.set(r.id, n); // a material region's fill carries the region id
        if (r.outlineProfileId) byProfile.set(r.outlineProfileId, n);
      }
  }
  // A text box's outline (v112) goes on its note's layer: its edges, and its
  // print strokes, which carry the outline's profile id (planPrint textBoxFramePrint).
  for (const a of Object.values(m.annotations)) {
    if (a.kind !== 'text' || !a.boxProfileId) continue;
    const n = name(a.layerId);
    if (n) {
      byProfile.set(a.boxProfileId, n);
      byElement.set(a.boxProfileId, n);
    }
  }
  for (const w of Object.values(m.walls)) put(w.id, w.layerId);
  for (const r of Object.values(m.roofs ?? {})) put(r.id, r.layerId);
  for (const r of railingsOf(m)) put(r.id, r.layerId);
  for (const p of plantingRecords(m)) put(p.id, p.layerId);
  const groupOfEdge = new Map<Id, string>();
  for (const g of Object.values(m.groups)) {
    const n = put(g.id, g.layerId);
    if (!n) continue;
    for (const eid of groupEdgeIds(m, g.id)) groupOfEdge.set(eid, n);
  }
  const byEdge = new Map<Id, string>();
  for (const e of Object.values(m.edges)) {
    const n = (e.profileId && byProfile.get(e.profileId)) || groupOfEdge.get(e.id);
    if (n) byEdge.set(e.id, n);
  }
  return { byElement, byEdge };
};

const strokeOf = (
  layer: string,
  a: Pick<ResolvedAppearance, 'color' | 'weight'>,
  dash: number[] | null,
  pts: Vec2[],
  extra: Partial<DxfStroke> = {},
): DxfStroke => ({ layer, color: a.color, weight: a.weight, dash, pts, ...extra });

const pushSegments = (
  out: DxfStroke[],
  segs: readonly (readonly [Vec2, Vec2])[],
  layer: string,
  pen: { color: string; weight: number },
  dash: number[] | null,
  lineTypeName?: string,
): void => {
  for (const c of chainSegments(segs))
    out.push({ layer, color: pen.color, weight: pen.weight, dash, pts: c.pts, closed: c.closed, ...(lineTypeName ? { lineTypeName } : {}) });
};

/** Texts one entity per line: a multi-line note steps down its own vertical axis (1.4 x the height). */
const pushAnnoTexts = (out: DxfLabel[], texts: AnnoPrintText[], layer: string, scale: number): void => {
  for (const t of texts) {
    const r = t.rotation ?? 0;
    t.text.split(/\r?\n/).forEach((text, i) => {
      if (!text.trim()) return;
      const d = i * t.height * 1.4 * scale;
      const at: Vec2 = [t.at[0] + Math.sin(r) * d, t.at[1] - Math.cos(r) * d];
      out.push({ layer, color: t.color, at, text, height: t.height, anchor: t.anchor, ...(t.face ? { face: t.face } : {}), ...(r ? { rotation: r } : {}) });
    });
  }
};

/** ACI 255: near-white that plots white. Colour 7 (white ink) follows the background and plots black. */
export const DXF_PAPER_ACI = 255;

/** Give every entity pushed since `from` the draw sequence `seq`. */
const stampSeq = (out: DrawingPrims, from: { fills: number; strokes: number; texts: number }, seq: number): void => {
  for (let i = from.fills; i < out.fills.length; i++) out.fills[i].seq = seq;
  for (let i = from.strokes; i < out.strokes.length; i++) out.strokes[i].seq = seq;
  for (let i = from.texts; i < out.texts.length; i++) out.texts[i].seq = seq;
};
const marks = (out: DrawingPrims) => ({ fills: out.fills.length, strokes: out.strokes.length, texts: out.texts.length });

const pushAnnoSet = (out: DrawingPrims, annos: AnnoPrintSet, layer: string): void => {
  const from = marks(out);
  for (const f of annos.fills)
    if (f.ring.length >= 3) out.fills.push({ layer, color: f.color, rings: [f.ring], ...(f.paper ? { aci: DXF_PAPER_ACI } : {}) });
  // Lines one entity each, chained where they meet (a schedule rule, a dimension's witness pair).
  const byPen = new Map<string, { color: string; weight: number; segs: [Vec2, Vec2][] }>();
  for (const l of annos.lines) {
    const key = `${l.color}|${l.weight}`;
    const b = byPen.get(key) ?? { color: l.color, weight: l.weight, segs: [] };
    b.segs.push([l.a, l.b]);
    byPen.set(key, b);
  }
  for (const b of byPen.values()) pushSegments(out.strokes, b.segs, layer, b, null);
  pushAnnoTexts(out.texts, annos.texts, layer, out.scale);
  // A text background (v106) must hide the plan's linework, which the writer
  // puts after every fill: the backgrounds go after it, then the annotation
  // lines, then the texts. A set without one keeps the plain order.
  if (annos.fills.some((f) => f.paper)) {
    for (let i = from.fills; i < out.fills.length; i++) if (out.fills[i].aci === DXF_PAPER_ACI) out.fills[i].seq = 1;
    for (let i = from.strokes; i < out.strokes.length; i++) out.strokes[i].seq = 2;
    for (let i = from.texts; i < out.texts.length; i++) out.texts[i].seq = 3;
  }
};

/** A plan print layer (fills, strokes, texts) under `fallback`, naming element layers from ids. */
const pushPrintLayer = (
  out: DrawingPrims,
  layer: PlanPrintLayer,
  layerOf: (id: Id | undefined) => string | undefined,
  fallback: { fill: (f: PlanPrintLayer['fills'][number]) => string; stroke: (s: PlanPrintLayer['strokes'][number]) => string; text: string },
): void => {
  for (const f of layer.fills) {
    const rings = f.rings.filter((r) => r.length >= 3);
    if (rings.length) out.fills.push({ layer: layerOf(f.id) ?? fallback.fill(f), color: f.color, rings, ...(f.paper ? { aci: DXF_PAPER_ACI } : {}) });
  }
  for (const s of layer.strokes)
    if (s.segments.length) pushSegments(out.strokes, s.segments, layerOf(s.id) ?? fallback.stroke(s), s, s.dash);
  for (const t of layer.texts) pushAnnoTexts(out.texts, [t], layerOf(t.id) ?? fallback.text, out.scale);
};

/** {@link pushPrintLayer} with everything on one layer. */
const pushLayerOn = (out: DrawingPrims, print: PlanPrintLayer, layer: string): void =>
  pushPrintLayer(out, print, () => undefined, { fill: () => layer, stroke: () => layer, text: layer });

/** One wall's plan linework, as the SVG draws it (band strokes minus openings, jambs, skins, opening symbols). */
const pushWall = (
  out: DrawingPrims,
  m: SceneModel,
  w: Wall,
  a: ResolvedAppearance,
  band: { strokes: unknown } | undefined,
  scale: number,
  layer: string,
  openingsLayer: string,
  planCut: boolean,
): void => {
  if (a.hidden) return;
  const raw: [Vec2, Vec2][] = band
    ? (band.strokes as [Vec2, Vec2][])
    : (() => {
        const ring = wallOutline(m, w);
        return ring.map((p, i) => [p, ring[(i + 1) % ring.length]] as [Vec2, Vec2]);
      })();
  const segs: [Vec2, Vec2][] = [...subtractOpeningsFromStrokes(m, w.id, raw)];
  const openings = openingsOfWall(m, w.id);
  for (const o of openings) {
    const quad = openingQuad(m, o);
    if (!quad) continue;
    segs.push([quad.jambs[0][0], quad.jambs[0][1]], [quad.jambs[1][0], quad.jambs[1][1]]);
  }
  const ltName = m.lineTypes[a.lineType.id]?.name;
  pushSegments(out.strokes, segs, layer, a, paperDashArray(a.lineType, scale), ltName);
  // Skin lines of a typed wall (v96), at 1:100 and larger; under the plan cut the cut print draws them.
  if (!planCut && showsWallSkins(scale)) {
    const sk = wallSkinPlanLines(m, w.id);
    pushSegments(out.strokes, sk.lines, layer, { color: a.color, weight: SKIN_LINE_WEIGHT }, null);
    pushSegments(out.strokes, sk.coreLines, layer, { color: a.color, weight: SKIN_CORE_LINE_WEIGHT }, null);
  }
  for (const o of openings) {
    const sym = openingPlanSymbol(m, o);
    if (!sym) continue;
    for (const pl of sym.solid) if (pl.length >= 2) out.strokes.push(strokeOf(openingsLayer, { color: a.color, weight: SYMBOL_WEIGHT }, null, pl));
    for (const pl of sym.dashed) if (pl.length >= 2) out.strokes.push(strokeOf(openingsLayer, { color: a.color, weight: SYMBOL_WEIGHT }, SWING_DASH, pl));
  }
};

const SYMBOL_WEIGHT = 0.18;
const SWING_DASH = [2.2, 1.4];
const DATUM_INK = '#94a3b8';
const DATUM_LABEL_INK = '#64748b';
const DATUM_DASH = [2.2, 1.4];

/** A plan view's primitives (svg.ts emitViewport's plan branch). */
const planPrims = (m: SceneModel, view: View, plan: PlanPrintOptions, originOverride?: Vec2): DrawingPrims | null => {
  const levelId = view.levelId ?? LEVEL_0;
  const origin = originOverride ?? planPlacementOrigin(m, view);
  if (!origin) return null;
  const scale = viewScaleOf(view, m);
  const out: DrawingPrims = { strokes: [], fills: [], texts: [], scale, origin };
  const reno = renoContext(m, resolveViewSettings(view, m).renovationFilterId);
  const roofPlan = isRoofPlanView(view);
  // Walls and terrain outlines on the view's hidden layers stay out, as in the SVG and PDF plan print.
  const hiddenLayers = hiddenLayerMap(resolveViewSettings(view, m));
  if (roofPlan) plan = { ...plan, planCut: false, roofPlan: true };
  const { byElement, byEdge } = elementLayers(m);
  const L = DXF_FALLBACK_LAYERS;
  const layerOf = (id: Id | undefined) => (id ? byElement.get(id) : undefined);

  const isObject = (id: Id | undefined): boolean => !!id && !!(m.groups[id] || m.plants?.[id] || m.plantingAreas?.[id]);

  pushPrintLayer(out, planUnderlayPrint(m, view, levelId, reno, scale, plan), layerOf, {
    // Fill regions and object symbols carry their element id; the plan cut poché has none.
    fill: (f) => (isObject(f.id) ? L.objects : f.id ? L.fills : L.cut),
    stroke: (s) =>
      isObject(s.id)
        ? L.objects
        : (s.weight === cutLineWeight(scale) || s.weight === CUT_JOINT_WEIGHT) && s.color === PLAN_CUT_LINE
        ? L.cut
        : s.weight === HATCH_PRINT_WEIGHT
          ? L.hatch
          : s.weight === SYMBOL_PRINT_WEIGHT && s.color === SYMBOL_INK
            ? L.objects
            : L.projection,
    text: L.annotation,
  });

  // Edges, chained per pen where one ends at the next one's start (arcs keep their bulge).
  let last: DxfStroke | null = null;
  let lastKey = '';
  for (const { edge: e, a } of planPrintEdges(m, view, levelId, reno, { planCut: plan.planCut })) {
    const layer = byEdge.get(e.id) ?? L.lines;
    const key = `${layer}|${a.color}|${a.weight}|${a.lineType.id}`;
    const bulge = isArc(e.sweep) ? Math.tan(e.sweep! / 4) : 0;
    if (last && key === lastKey && near(last.pts[last.pts.length - 1], e.start)) {
      last.pts.push(e.end);
      last.bulges!.push(bulge);
      continue;
    }
    last = strokeOf(layer, a, paperDashArray(a.lineType, scale), [e.start, e.end], {
      bulges: [bulge],
      ...(m.lineTypes[a.lineType.id] ? { lineTypeName: m.lineTypes[a.lineType.id].name } : {}),
    });
    lastKey = key;
    out.strokes.push(last);
  }
  for (const s of out.strokes) {
    if (!s.bulges) continue;
    if (s.pts.length > 3 && near(s.pts[0], s.pts[s.pts.length - 1])) {
      s.pts.pop();
      s.closed = true;
    }
    if (s.bulges.every((b) => b === 0)) delete s.bulges;
  }

  if (!roofPlan) {
    const bands = resolveWallBands(m);
    for (const w of Object.values(m.walls)) {
      if ((w.levelId ?? LEVEL_0) !== levelId || isLayerHidden(w.layerId, hiddenLayers)) continue;
      // Openings take their wall's model layer, else their own fallback.
      const own = (w.layerId && m.layers[w.layerId]?.name.trim()) || '';
      pushWall(out, m, w, resolveWallAppearance(m, w, reno), bands.get(w.id), scale, own || L.walls, own || L.openings, !!plan.planCut);
    }
    // Free doors and windows (v118): their own storey, model layer (else the openings layer) and status.
    for (const o of freeOpeningsOnPlan(m, view, levelId, reno)) {
      const a = freeOpeningAppearance(m, o, reno);
      if (a.hidden) continue;
      const layer = (o.layerId && m.layers[o.layerId]?.name.trim()) || L.openings;
      const quad = openingQuad(m, o);
      const sym = openingPlanSymbol(m, o);
      if (!quad || !sym) continue;
      pushSegments(out.strokes, [quad.jambs[0], quad.jambs[1]], layer, a, null);
      for (const pl of sym.solid) if (pl.length >= 2) out.strokes.push(strokeOf(layer, { color: a.color, weight: SYMBOL_WEIGHT }, null, pl));
      for (const pl of sym.dashed) if (pl.length >= 2) out.strokes.push(strokeOf(layer, { color: a.color, weight: SYMBOL_WEIGHT }, SWING_DASH, pl));
    }
    for (const { stair, role } of stairsOnPlan(m, view, levelId, reno)) {
      const layer = (stair.layerId && m.layers[stair.layerId]?.name.trim()) || L.stairs;
      const p = stairPrint(m, stair, role, view, levelId, scale, reno);
      for (const s of p.strokes)
        pushSegments(out.strokes, s.segments, layer, s.a, s.dashed ? paperDashArray(s.a.lineType, scale) : null, s.dashed ? m.lineTypes[s.a.lineType.id]?.name : undefined);
      for (const f of p.fills) out.fills.push({ layer, color: f.color, rings: [f.ring] });
    }
    const covers = printStairCovers(m, view, levelId, reno);
    for (const x of structuralOnPlan(m, view, levelId, reno, !!plan.planCut)) {
      const p = structuralPrint(m, x, reno, covers, scale);
      if (!p) continue;
      const layer = (x.layerId && m.layers[x.layerId]?.name.trim()) || L.structure;
      if (p.fill) out.fills.push({ layer, color: p.fill, rings: p.rings });
      const dash = paperDashArray(p.outline.lineType, scale);
      if (p.cut) pushSegments(out.strokes, p.cut.outline, layer, p.outline, dash);
      else for (const ring of p.rings) out.strokes.push(strokeOf(layer, p.outline, dash, ring, { closed: true }));
      for (const s of p.axis ? (p.cut?.axis ?? [p.axis.segment]) : [])
        out.strokes.push(strokeOf(layer, p.axis!.a, paperDashArray(p.axis!.a.lineType, scale), [...s], { lineTypeName: m.lineTypes[p.axis!.a.lineType.id]?.name }));
    }
  }
  pushPrintLayer(out, roofPlanPrint(m, view, levelId, scale, reno), layerOf, { fill: () => L.roofs, stroke: () => L.roofs, text: L.roofs });
  // Building parts (v99): ramp arrows, or a reflected ceiling plan's ceilings, one
  // element at a time for its layer. A footing plan's outline is merged across footings:
  // it goes on their layer when they share one, and each footing's label on its own.
  const partsMode = partsPlanOf(view);
  if (partsMode === 'footing') {
    const footings = Object.values(m.extrusions).filter((ex) => ex.part === 'footing');
    const layers = new Set(footings.map((ex) => layerOf(ex.id) ?? L.footings));
    const merged = partsPlanPrint(m, view, levelId, scale, reno);
    pushLayerOn(out, { ...merged, texts: [] }, layers.size === 1 ? [...layers][0] : L.footings);
    for (const ex of footings) {
      const one = partsPlanPrint({ ...m, extrusions: { [ex.id]: ex } }, view, levelId, scale, reno);
      pushLayerOn(out, { fills: [], strokes: [], texts: one.texts }, layerOf(ex.id) ?? L.footings);
    }
  } else
    for (const ex of Object.values(m.extrusions))
      if (ex.part)
        pushLayerOn(
          out,
          partsPlanPrint({ ...m, extrusions: { [ex.id]: ex } }, view, levelId, scale, reno),
          layerOf(ex.id) ?? (partsMode === 'ceiling' ? L.ceilings : L.ramps),
        );
  // Railings (v95).
  for (const r of railingsOf(m))
    pushLayerOn(out, railingsPrint({ ...m, railings: { [r.id]: r } }, view, levelId, reno), layerOf(r.id) ?? L.railings);

  const levelIndex = buildLevelIndex(m);
  for (const t of Object.values(m.terrains)) {
    if (!isShownOnLevel(t, levelId, levelIndex) || isLayerHidden(t.layerId, hiddenLayers)) continue;
    const a = resolveTerrainAppearance(m, t, reno);
    if (a.hidden) continue;
    const layer = layerOf(t.id) ?? L.terrain;
    const dash = paperDashArray(a.lineType, scale);
    for (const ring of [t.boundary, ...(t.holes ?? [])]) {
      if (ring.length < 3) continue;
      out.strokes.push(strokeOf(layer, a, dash, ring.map((p) => [p[0], p[1]] as Vec2), { closed: true }));
    }
  }

  // Site setback lines (v93), dashed and captioned.
  for (const t of Object.values(m.terrains))
    if (t.envelope)
      pushLayerOn(out, siteSetbackPrint({ ...m, terrains: { [t.id]: t } }, view, levelId, reno), layerOf(t.id) ?? L.setbacks);

  const annos = annotationPrintSet(m, view, levelId, { issueBySheet: plan.issueBySheet });
  pushAnnoSet(out, annos, L.annotation);
  // Framed text box outlines (v112) print with their notes, on the note's layer
  // (else the plan lines' layer, as an edge prints): over the text backgrounds
  // (seq 1), in the annotation lines' sequence.
  const frames = marks(out);
  pushPrintLayer(out, textBoxFramePrint(m, view, levelId, reno, scale), layerOf, { fill: () => L.fills, stroke: () => L.lines, text: L.annotation });
  if (annos.fills.some((f) => f.paper)) stampSeq(out, frames, 2);
  // A display order (v106): each stacked element as one unit in its own draw
  // sequence, those behind the model before everything (seq < 0), those in
  // front after everything (seq > 3, past the text backgrounds above).
  const stack = annoStackPrint(m, view, levelId, reno, scale);
  // A note's unit: a box outline's strokes (they carry its profile id) go where the
  // unstacked outline goes, the note's layer else the lines layer; the rest on the annotation layer.
  const unitLayer = (u: PrintUnit) =>
    u.ref.kind === 'polyline' || u.ref.kind === 'region'
      ? { fill: () => L.fills, stroke: () => L.lines, text: L.annotation }
      : { fill: () => L.annotation, stroke: (s: PrintStroke) => (s.id && s.id !== u.ref.id ? L.lines : L.annotation), text: L.annotation };
  stack.below.forEach((u, i) => {
    const from = marks(out);
    pushPrintLayer(out, u, layerOf, unitLayer(u));
    stampSeq(out, from, i - stack.below.length);
  });
  stack.above.forEach((u, i) => {
    const from = marks(out);
    pushPrintLayer(out, u, layerOf, unitLayer(u));
    stampSeq(out, from, 10 + i);
  });
  return out;
};

/** A section view's primitives (svg.ts emitSectionDrawing), in (h, v) mm. */
const sectionPrims = (m: SceneModel, view: View, { sectionBeyond, originOverride, frame }: DrawingPrimsOptions): DrawingPrims | null => {
  const line = view.sectionLineId ? m.sectionLines[view.sectionLineId] : undefined;
  if (!line) return null;
  const scale = viewScaleOf(view, m);
  const settings = resolveViewSettings(view, m);
  const reno = renoContext(m, resolveViewSettings(view, m).renovationFilterId);
  const raw = buildSectionDrawingContent(m, line, hiddenLayerMap(settings), sectionBeyond?.[view.id], settings.openingLines, reno, seeThroughInput(view.id, settings, sectionBeyond));
  if (!raw) return null;
  const annos = sectionAnnotationPrintSet(m, view);
  const content = withAnnotationBounds(raw, annos, scale);
  const origin: Vec2 = originOverride ?? [content.bounds.hMin, content.bounds.vMin];
  const out: DrawingPrims = { strokes: [], fills: [], texts: [], scale, origin };
  const { byElement } = elementLayers(m);
  const L = DXF_FALLBACK_LAYERS;
  const lt = (id?: Id) => (id ? m.lineTypes[id] : undefined);

  // The planning envelope (v93): breach tint first, under everything drawn.
  const envelope = content.envelope ? sectionEnvelopePrint(content.envelope, scale) : null;
  // See-through glass (v128, svg.ts parity).
  const glass = content.glass ? glassPrint(m, content.glass, scale) : null;
  if (glass) pushLayerOn(out, { ...glass, strokes: [] }, L.beyond);
  if (envelope) pushLayerOn(out, { ...envelope, strokes: [], texts: [] }, L.envelope);
  for (const cut of content.cuts) {
    if (cut.open) continue; // an imported mesh's open edges: outline only
    const layer = byElement.get(cut.solidId) ?? L.cut;
    for (const ring of groundPocheRings(cut, content.groundBaseline)) out.fills.push({ layer, color: cut.color ?? GROUND_POCHE, rings: [ring] });
  }
  for (const cut of content.cuts) {
    const layer = byElement.get(cut.solidId) ?? L.cut;
    // A typed wall fills skin by skin (v96).
    const paint = sectionCutPaint(cut, scale);
    for (const { region, color } of paint.fills) out.fills.push({ layer, color: color ?? DEFAULT_POCHE, rings: [region.outer, ...region.holes] });
    for (const h of paint.hatch) pushSegments(out.strokes, h.segments, L.hatch, { color: h.color, weight: HATCH_PRINT_WEIGHT }, null);
    pushSegments(out.strokes, paint.lines, layer, { color: CUT_LINE, weight: SKIN_LINE_WEIGHT }, null);
    pushSegments(out.strokes, paint.coreLines, layer, { color: CUT_LINE, weight: SKIN_CORE_LINE_WEIGHT }, null);
  }
  // Material hatches over the poché (G23), at the drawing scale.
  for (const h of sectionCutHatches(m, content.cuts, scale, content.groundBaseline))
    pushSegments(out.strokes, h.segments, L.hatch, { color: h.color, weight: SECTION_HATCH_WEIGHT }, null);
  if (glass) pushLayerOn(out, { ...glass, fills: [] }, L.beyond);
  pushPrintLayer(out, sectionPlantPrint(m, content.plants, scale), (id) => byElement.get(id ?? ''), { fill: () => L.objects, stroke: () => L.objects, text: L.objects });
  pushSegments(out.strokes, content.beyond, L.beyond, { color: BEYOND_LINE, weight: 0.18 }, null);
  for (const g of content.beyondStyled) {
    const t = lt(g.lineTypeId);
    pushSegments(out.strokes, g.segments, L.beyond, { color: g.color ?? BEYOND_LINE, weight: 0.18 }, t ? paperDashArray(t, scale) : null, t?.name);
  }
  pushSegments(out.strokes, content.openingLines.solid, L.openings, { color: BEYOND_LINE, weight: ELEVATION_OPENING_WEIGHT }, null);
  pushSegments(out.strokes, content.openingLines.dashed, L.openings, { color: BEYOND_LINE, weight: ELEVATION_OPENING_WEIGHT }, [...ELEVATION_OPENING_DASH]);
  const pens = sectionCutPens(content.cuts, scale);
  for (const [at, cut] of content.cuts.entries()) {
    const layer = byElement.get(cut.solidId) ?? L.cut;
    const t = lt(cut.lineTypeId);
    const pen = { color: cut.ink ?? CUT_LINE, weight: cutLineWeight(scale) };
    const dash = t ? paperDashArray(t, scale) : null;
    for (const { points, closed } of pens[at].outer)
      if (points.length >= (closed ? 3 : 2)) out.strokes.push(strokeOf(layer, pen, dash, points, { ...(closed ? { closed } : {}), ...(t ? { lineTypeName: t.name } : {}) }));
    pushSegments(out.strokes, pens[at].joints, layer, { ...pen, weight: CUT_JOINT_WEIGHT }, dash, t?.name);
    for (const chain of cut.chains) if (chain.length >= 2) out.strokes.push(strokeOf(layer, pen, dash, chain, t ? { lineTypeName: t.name } : {}));
  }
  if (content.ground) {
    pushSegments(out.strokes, content.ground.segments, L.ground, { color: ELEVATION_GROUND_INK, weight: ELEVATION_GROUND_WEIGHT }, null);
    const at = content.ground.natural ? groundCaptionAt(content.ground.segments, scale, origin, frame, content.ground.keepClear) : null;
    if (at) out.texts.push({ layer: L.ground, color: ELEVATION_GROUND_INK, at, text: NATURAL_GROUND_LABEL, height: GROUND_CAPTION_TEXT, anchor: 'end' });
  }
  // The envelope's lines (height plane, breach outline, finished ground) and captions.
  if (envelope) pushLayerOn(out, { ...envelope, fills: [] }, L.envelope);
  const { hMin, hMax } = content.bounds;
  const pad = Math.max(500, (hMax - hMin) * 0.08);
  for (const lv of content.levels) {
    out.strokes.push(strokeOf(L.datums, { color: DATUM_INK, weight: 0.15 }, DATUM_DASH, [[hMin - pad, lv.at], [hMax + pad, lv.at]]));
    out.texts.push({ layer: L.datums, color: DATUM_LABEL_INK, at: [origin[0] + scale, lv.at + 0.8 * scale], text: datumLabel(m, lv.name, lv.at), height: 3.5, anchor: 'start' });
  }
  pushAnnoSet(out, annos, L.annotation);
  return out;
};

/** A legacy (marker-less) elevation's primitives (svg.ts emitViewport's flat projector branch). */
const elevationPrims = (m: SceneModel, view: View, { originOverride, frame }: DrawingPrimsOptions): DrawingPrims | null => {
  const axis = view.elevationAxis ?? 'x';
  const scale = viewScaleOf(view, m);
  const segs = projectModelElevation(m, axis);
  const ground = elevationGroundLine(m, axis, view.groundAt);
  const ext = elevationSegmentsExtent([...segs, ...ground]);
  if (!ext) return null;
  const { minH, maxH, minV } = ext;
  const origin: Vec2 = originOverride ?? [minH, minV];
  const out: DrawingPrims = { strokes: [], fills: [], texts: [], scale, origin };
  const L = DXF_FALLBACK_LAYERS;
  const levels = sectionDatumLevels(m);
  if (levels.length > 0 && maxH > minH) {
    const pad = Math.max(500, (maxH - minH) * 0.05);
    for (const lv of levels) {
      out.strokes.push(strokeOf(L.datums, { color: DATUM_INK, weight: 0.15 }, DATUM_DASH, [[minH - pad, lv.elevation], [maxH + pad, lv.elevation]]));
      out.texts.push({ layer: L.datums, color: DATUM_LABEL_INK, at: [origin[0] + scale, lv.elevation + 0.8 * scale], text: datumLabel(m, lv.name, lv.elevation), height: 3.5, anchor: 'start' });
    }
  }
  pushSegments(out.strokes, segs, L.lines, { color: '#1e293b', weight: 0.25 }, null);
  const ol = projectOpeningLinesElevation(m, axis, resolveViewSettings(view, m).openingLines);
  pushSegments(out.strokes, ol.solid, L.openings, { color: '#1e293b', weight: ELEVATION_OPENING_WEIGHT }, null);
  pushSegments(out.strokes, ol.dashed, L.openings, { color: '#1e293b', weight: ELEVATION_OPENING_WEIGHT }, [...ELEVATION_OPENING_DASH]);
  if (ground.length > 0) {
    pushSegments(out.strokes, ground, L.ground, { color: '#7c5c2e', weight: 0.5 }, null);
    const at = groundCaptionAt(ground, scale, origin, frame);
    if (at) out.texts.push({ layer: L.ground, color: '#7c5c2e', at, text: NATURAL_GROUND_LABEL, height: GROUND_CAPTION_TEXT, anchor: 'end' });
  }
  return out;
};

/**
 * Everything view `view` prints, as layered primitives in its drawing frame.
 * Null for a 3D view (no print output yet) and for an empty drawing.
 */
export const viewDrawingPrims = (m: SceneModel, view: View, opts: DrawingPrimsOptions = {}): DrawingPrims | null => {
  if (view.kind === '3d') return null;
  if (view.sectionLineId) return sectionPrims(m, view, opts);
  if (view.kind === 'elevation' || view.kind === 'section') return elevationPrims(m, view, opts);
  return planPrims(m, view, opts.plan ?? {}, opts.originOverride);
};

/** A fill colour that is white on paper: `#rrggbb` with every channel at 0xF0 or above. */
export const nearWhiteFill = (hex: string): boolean => {
  const h = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return false;
  const n = parseInt(h, 16);
  return ((n >> 16) & 255) >= 0xf0 && ((n >> 8) & 255) >= 0xf0 && (n & 255) >= 0xf0;
};

/**
 * A 2D drawing's vector underlays as primitives (model mm), on the Underlay
 * layer: fills in paint order (SOLID hatches; a near-white fill, every channel
 * at 0xF0 or above, is ACI 255 so a white mask plots white, while yellow or a
 * light grey keeps its true colour; opacity is not written), lines at their
 * paper pen (`scale` is the drawing's scale denominator), then labels.
 */
export const underlayPrims = (u: UnderlayPrint, scale: number): Pick<DrawingPrims, 'strokes' | 'texts' | 'fills'> => {
  const L = DXF_FALLBACK_LAYERS;
  const strokes: DxfStroke[] = [];
  const texts: DxfLabel[] = [];
  const fills: DxfFill[] = [];
  for (const fl of u.fills ?? []) {
    const rings = fl.rings.filter((r) => r.length >= 3);
    if (!rings.length) continue;
    const white = nearWhiteFill(fl.color);
    fills.push({ layer: L.underlay, color: fl.color, rings, ...(white ? { aci: DXF_PAPER_ACI } : {}) });
  }
  // Near-white survey ink (DXF colour 7) prints dark, as in the SVG and PDF.
  for (const l of u.lines)
    if (l.points.length >= 2)
      strokes.push({ layer: L.underlay, color: paperInk(l.color), weight: underlayPaperPen(l.weight, scale), dash: null, pts: l.points });
  for (const t of u.texts) {
    const height = t.height / scale / DXF_CAP_RATIO;
    if (!(height > 0)) continue;
    texts.push({
      layer: L.underlay,
      color: paperInk(t.color),
      at: t.at,
      text: t.text,
      height,
      anchor: t.anchorX === 'center' ? 'middle' : t.anchorX === 'right' ? 'end' : 'start',
      // A 'bottom' underlay text sits on its baseline (the DXF default), as the SVG draws it.
      ...(t.anchorY !== 'bottom' ? { valign: t.anchorY } : {}),
      ...(t.rotation ? { rotation: t.rotation } : {}),
    });
  }
  return { strokes, texts, fills };
};
