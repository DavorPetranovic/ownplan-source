/**
 * Roof plan symbology (stage 4, gap G02). Pure core: which roofs a plan draws and how.
 *
 * - **Floor plan:** each roof on its home storey shows its eave outline dashed,
 *   as overhead (`roofOverheadOutlines`). A roof the solver refuses shows its
 *   plate line, so it can still be found on screen.
 * - **Roof plan** (`View.roofPlan`, v87): every roof standing on the view's
 *   storey or below draws its eaves and verges solid, its ridges, hips and
 *   valleys as thin lines, and one fall arrow per face pointing downslope with
 *   the pitch in degrees. The storey's walls draw dashed underneath. With
 *   `View.roofPlanRl` the ridge and eave RLs print beside the ridge.
 * - **Roof parts** (v101): a roof plan also draws the fascia's and gutter's
 *   outer edges, each downpipe as a circle and each skylight as its hole with
 *   two diagonals. A floor plan draws the downpipes of every roof that stands
 *   on its storey or above, since they run down to the ground.
 *
 * `roofPlanPrint` flattens all of it into the neutral plan print primitives
 * (planPrint.ts) that BOTH sheet emitters draw, the stair-symbol pattern: one
 * resolver, two emitters, no disagreement. The screen (Roofs2D.tsx) draws the
 * same geometry from `roofPlanSymbols`.
 */
import type { Id, Roof, SceneModel, View } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { isLayerHidden } from '../model';
import { isRenoHidden, statusOf, type RenoContext } from '../renovation';
import { resolveStairStroke } from '../appearance/resolve';
import { hiddenLayerMap, resolveViewSettings } from '../doc/viewSettings';
import { pointInPolygon } from '../geometry/pointInPolygon';
import { resolveWallBands } from '../wall/junctions';
import { resolveRoof, roofHomeLevel, roofPitch } from './resolve';
import { circleRing, placeDownpipes, roofEaveRuns, roofPartsPlan, type RoofPartsPlan } from './parts';
import { formatRL } from '../annotation/levels';
import type { RoofFace, RoofLineKind } from './solve';
import type { PlanPrintLayer, PrintStroke } from '../export/planPrint';

// ---------------------------------------------------------------------------
// Floor plan: the overhead outline.

export interface RoofPlanOutline {
  roofId: Id;
  ring: Vec2[];
  solved: boolean;
}

export interface RoofPlanFilter {
  hiddenLayerIds?: Record<Id, boolean>;
  hiddenElementIds?: Record<Id, boolean>;
  reno?: RenoContext | null;
}

const roofHidden = (r: Roof, opts: RoofPlanFilter): boolean =>
  isLayerHidden(r.layerId, opts.hiddenLayerIds ?? {}) || !!opts.hiddenElementIds?.[r.id] || isRenoHidden(r, opts.reno ?? null);

/** The eave outline of each roof on its home storey (the overhead dashed outline of a floor plan). */
export const roofOverheadOutlines = (
  model: Pick<SceneModel, 'roofs' | 'levels' | 'parameters'>,
  levelId: Id,
  opts: RoofPlanFilter = {},
): RoofPlanOutline[] => {
  const out: RoofPlanOutline[] = [];
  for (const r of Object.values(model.roofs ?? {})) {
    // The same home rule as resolveRoof: a storey id that no longer exists falls back to the ground level.
    if (roofHomeLevel(model, r)?.id !== levelId) continue;
    if (roofHidden(r, opts)) continue;
    const res = resolveRoof(model, r);
    if (res.status === 'solved') out.push({ roofId: r.id, ring: res.eaveOutline, solved: true });
    else if (Array.isArray(r.footprint) && r.footprint.length >= 3) out.push({ roofId: r.id, ring: r.footprint, solved: false });
  }
  return out;
};

/** A downpipe in plan: the roof it belongs to, its centre and diameter. */
export interface RoofPlanDownpipe {
  roofId: Id;
  id: Id;
  centre: Vec2;
  diameter: number;
}

/**
 * The downpipes a floor plan on `levelId` shows: those of every solved roof
 * whose home storey is this one or higher (a downpipe runs to the ground).
 */
export const roofDownpipesOnPlan = (
  model: Pick<SceneModel, 'roofs' | 'levels' | 'parameters'>,
  levelId: Id,
  opts: RoofPlanFilter = {},
): RoofPlanDownpipe[] => {
  const here = model.levels[levelId]?.elevation ?? 0;
  const out: RoofPlanDownpipe[] = [];
  for (const r of Object.values(model.roofs ?? {})) {
    if (!r.downpipes?.length || roofHidden(r, opts)) continue;
    if ((roofHomeLevel(model, r)?.elevation ?? 0) < here - 1e-6) continue;
    const res = resolveRoof(model, r);
    if (res.status !== 'solved') continue;
    for (const p of placeDownpipes(r, roofEaveRuns(res).runs)) out.push({ roofId: r.id, id: p.id, centre: p.centre, diameter: p.diameter });
  }
  return out;
};

// ---------------------------------------------------------------------------
// Roof plan: lines, fall arrows, RL labels.

/** Arrow length on paper (mm); the arrow shrinks to fit a small face. */
export const FALL_ARROW_PAPER = 8;
/** Arrow head length and half width on paper (mm). */
export const FALL_HEAD_PAPER = 1.6;
export const FALL_HEAD_HALF_PAPER = 0.6;
/** Pitch label and RL label heights on paper (mm). */
export const ROOF_PITCH_TEXT_PAPER = 2.5;
export const ROOF_RL_TEXT_PAPER = 2.2;

/** One roof line in plan (model mm). */
export interface RoofPlanLine {
  kind: RoofLineKind;
  a: Vec2;
  b: Vec2;
}

/** One fall arrow: shaft tail to tip (the tip is the downslope end), head triangle, pitch label. */
export interface RoofFallArrow {
  /** Footprint edge whose plane the face is. */
  edge: number;
  tail: Vec2;
  tip: Vec2;
  /** Filled head: tip, then the two barbs. */
  head: [Vec2, Vec2, Vec2];
  /** Pitch in whole degrees, as printed ("25°"). */
  label: string;
  /** Anchor of the pitch label (model mm), beside the shaft's middle. */
  labelAt: Vec2;
}

/** A text the roof plan prints (model-mm anchor, CCW rotation in radians, upright reading). */
export interface RoofPlanText {
  at: Vec2;
  text: string;
  rotation: number;
}

/** One roof as a roof plan draws it. */
export interface RoofPlanSymbol {
  roofId: Id;
  solved: boolean;
  /** The solver's lines; empty when unsolved. */
  lines: RoofPlanLine[];
  arrows: RoofFallArrow[];
  /** Ridge and eave RLs (only with `rl`). */
  rlTexts: RoofPlanText[];
  /** The plate line of an unsolved roof (drawn so it can be found); null when solved. */
  plate: Vec2[] | null;
  /** Fascia and gutter edges, downpipes and skylight holes (v101); null when unsolved. */
  parts: RoofPartsPlan | null;
}

export const pitchLabel = (pitch: number): string => `${Math.round((pitch * 180) / Math.PI)}°`;

/** Distance from q to the ring's boundary (mm). */
const boundaryDistance = (q: Vec2, ring: Vec2[]): number => {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const s = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(a[0] + s * dx - q[0], a[1] + s * dy - q[1]));
  }
  return best;
};

const insideFace = (q: Vec2, f: RoofFace): boolean => pointInPolygon(q, f.outer) && !f.holes.some((h) => pointInPolygon(q, h));
const faceDistance = (q: Vec2, f: RoofFace): number =>
  Math.min(boundaryDistance(q, f.outer), ...f.holes.map((h) => boundaryDistance(q, h)));

/**
 * A point well inside a face: the best of a coarse grid by distance to the
 * boundary (a concave face's centroid can fall outside it). Deterministic.
 */
export const faceAnchor = (f: RoofFace): Vec2 | null => {
  const xs = f.outer.map((p) => p[0]);
  const ys = f.outer.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const n = f.outer.length;
  const c: Vec2 = [xs.reduce((s, v) => s + v, 0) / n, ys.reduce((s, v) => s + v, 0) / n];
  let best: Vec2 | null = insideFace(c, f) ? c : null;
  let bestD = best ? faceDistance(best, f) : -1;
  const N = 16;
  for (let i = 1; i < N; i++)
    for (let j = 1; j < N; j++) {
      const q: Vec2 = [x0 + ((x1 - x0) * i) / N, y0 + ((y1 - y0) * j) / N];
      if (!insideFace(q, f)) continue;
      const d = faceDistance(q, f);
      if (d > bestD * 1.25) {
        best = q;
        bestD = d;
      }
    }
  return best;
};

/** How far a ray from q along dir stays inside the face (mm), capped at `cap`. */
const runInside = (q: Vec2, dir: Vec2, f: RoofFace, cap: number): number => {
  const steps = 32;
  let last = 0;
  for (let k = 1; k <= steps; k++) {
    const s = (cap * k) / steps;
    if (!insideFace([q[0] + dir[0] * s, q[1] + dir[1] * s], f)) break;
    last = s;
  }
  return last;
};

/** The fall arrow of one face at plan scale `scale` (1:scale). */
export const fallArrow = (f: RoofFace, pitch: number, scale: number): RoofFallArrow | null => {
  const at = faceAnchor(f);
  const len0 = Math.hypot(f.fall[0], f.fall[1]);
  if (!at || !(len0 > 0)) return null;
  const d: Vec2 = [f.fall[0] / len0, f.fall[1] / len0];
  const want = (FALL_ARROW_PAPER * scale) / 2;
  // Fit inside the face: as far as the face runs both ways from the anchor, less a margin.
  const fwd = runInside(at, d, f, want);
  const back = runInside(at, [-d[0], -d[1]], f, want);
  const half = Math.min(fwd, back) * 0.9;
  if (!(half > 0)) return null;
  const tail: Vec2 = [at[0] - d[0] * half, at[1] - d[1] * half];
  const tip: Vec2 = [at[0] + d[0] * half, at[1] + d[1] * half];
  const hl = Math.min(FALL_HEAD_PAPER * scale, half);
  const hw = (FALL_HEAD_HALF_PAPER * scale * hl) / (FALL_HEAD_PAPER * scale);
  const base: Vec2 = [tip[0] - d[0] * hl, tip[1] - d[1] * hl];
  const nrm: Vec2 = [-d[1], d[0]];
  const head: [Vec2, Vec2, Vec2] = [
    tip,
    [base[0] + nrm[0] * hw, base[1] + nrm[1] * hw],
    [base[0] - nrm[0] * hw, base[1] - nrm[1] * hw],
  ];
  // Label beside the shaft on its upper side: the text's baseline centre, clear
  // of the shaft by a 1 mm gap plus half the text's width where the shaft runs
  // up the sheet (the emitters centre the text on this point).
  const label = pitchLabel(pitch);
  const up: Vec2 = nrm[1] > 1e-9 || (Math.abs(nrm[1]) <= 1e-9 && nrm[0] > 0) ? nrm : [-nrm[0], -nrm[1]];
  const width = label.length * ROOF_PITCH_TEXT_PAPER * 0.55;
  const off = (1 + (Math.abs(up[0]) * width) / 2) * scale;
  const labelAt: Vec2 = [at[0] + up[0] * off, at[1] + up[1] * off];
  return { edge: f.edge, tail, tip, head, label, labelAt };
};

/** An angle turned to read left to right (in (-90, 90] degrees). */
const upright = (a: number): number => {
  let r = Math.atan2(Math.sin(a), Math.cos(a));
  if (r > Math.PI / 2 + 1e-9) r -= Math.PI;
  else if (r <= -Math.PI / 2 + 1e-9) r += Math.PI;
  return r;
};

/** The roofs a roof plan on `levelId` draws: those standing on that storey or below. */
export const roofsForRoofPlan = (
  model: Pick<SceneModel, 'roofs' | 'levels'>,
  levelId: Id,
  opts: RoofPlanFilter = {},
): Roof[] => {
  const top = model.levels[levelId]?.elevation ?? 0;
  return Object.values(model.roofs ?? {}).filter(
    (r) => (roofHomeLevel(model, r)?.elevation ?? 0) <= top + 1e-6 && !roofHidden(r, opts),
  );
};

/** One roof's roof-plan symbol at plan scale `scale`. */
export const roofPlanSymbol = (
  model: Pick<SceneModel, 'levels' | 'parameters'> & Partial<Pick<SceneModel, 'docSettings'>>,
  r: Roof,
  scale: number,
  opts: { rl?: boolean } = {},
): RoofPlanSymbol => {
  const res = resolveRoof(model, r);
  if (res.status !== 'solved')
    return {
      roofId: r.id,
      solved: false,
      lines: [],
      arrows: [],
      rlTexts: [],
      plate: Array.isArray(r.footprint) && r.footprint.length >= 3 ? r.footprint.map((p) => [p[0], p[1]] as Vec2) : null,
      parts: null,
    };
  const lines: RoofPlanLine[] = res.lines.map((l) => ({ kind: l.kind, a: [l.a[0], l.a[1]], b: [l.b[0], l.b[1]] }));
  const pitch = roofPitch(model, r);
  const arrows: RoofFallArrow[] = [];
  for (const f of res.faces) {
    const a = fallArrow(f, f.pitch ?? pitch, scale);
    if (a) arrows.push(a);
  }
  const rlTexts: RoofPlanText[] = [];
  if (opts.rl) {
    // Beside the longest ridge; a roof with no ridge (a pyramid) labels its apex.
    const ridges = res.lines.filter((l) => l.kind === 'ridge');
    let at: Vec2;
    let rotation = 0;
    if (ridges.length) {
      const longest = ridges.reduce((m, l) =>
        Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]) > Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1]) ? l : m,
      );
      at = [(longest.a[0] + longest.b[0]) / 2, (longest.a[1] + longest.b[1]) / 2];
      rotation = upright(Math.atan2(longest.b[1] - longest.a[1], longest.b[0] - longest.a[0]));
    } else {
      let top = res.lines[0]?.a ?? [res.eaveOutline[0][0], res.eaveOutline[0][1], res.eaveZ];
      for (const l of res.lines) for (const p of [l.a, l.b]) if (p[2] > top[2]) top = p;
      at = [top[0], top[1]];
    }
    // Two lines above the ridge, stacked along its normal (left of the reading direction).
    const nrm: Vec2 = [-Math.sin(rotation), Math.cos(rotation)];
    const gap = 1.0 * scale;
    const step = (ROOF_RL_TEXT_PAPER + 0.8) * scale;
    rlTexts.push({ at: [at[0] + nrm[0] * (gap + step), at[1] + nrm[1] * (gap + step)], text: `RIDGE ${formatRL(model, res.ridgeZ)}`, rotation });
    rlTexts.push({ at: [at[0] + nrm[0] * gap, at[1] + nrm[1] * gap], text: `EAVE ${formatRL(model, res.eaveZ)}`, rotation });
  }
  return { roofId: r.id, solved: true, lines, arrows, rlTexts, plate: null, parts: roofPartsPlan(r, res) };
};

/** Every roof symbol a roof plan on `levelId` draws. */
export const roofPlanSymbols = (
  model: Pick<SceneModel, 'roofs' | 'levels' | 'parameters'> & Partial<Pick<SceneModel, 'docSettings'>>,
  levelId: Id,
  scale: number,
  opts: RoofPlanFilter & { rl?: boolean } = {},
): RoofPlanSymbol[] => roofsForRoofPlan(model, levelId, opts).map((r) => roofPlanSymbol(model, r, scale, { rl: opts.rl }));

/** Band strokes of the storey's walls (model mm), drawn dashed under a roof plan. */
export const roofPlanWallStrokes = (
  m: SceneModel,
  levelId: Id,
  opts: { hiddenLayerIds?: Record<Id, boolean>; reno?: RenoContext | null } = {},
): [Vec2, Vec2][] => {
  const bands = resolveWallBands(m);
  const out: [Vec2, Vec2][] = [];
  for (const w of Object.values(m.walls)) {
    if ((w.levelId ?? 'level-0') !== levelId) continue;
    if (isLayerHidden(w.layerId, opts.hiddenLayerIds ?? {}) || isRenoHidden(w, opts.reno ?? null)) continue;
    const band = bands.get(w.id);
    if (band) for (const s of band.strokes) out.push([s[0], s[1]] as [Vec2, Vec2]);
  }
  return out;
};

// ---------------------------------------------------------------------------
// Print: one resolver for both emitters.

/** Paper-mm weights of the roof plan pens. */
export const ROOF_PRINT_WEIGHTS: Record<RoofLineKind | 'overhead' | 'wall' | 'arrow' | 'trim' | 'downpipe' | 'opening', number> = {
  eave: 0.35,
  verge: 0.35,
  ridge: 0.25,
  hip: 0.18,
  valley: 0.18,
  overhead: 0.18,
  wall: 0.18,
  arrow: 0.13,
  trim: 0.18,
  downpipe: 0.3,
  opening: 0.18,
};

/** Segments of a roof's parts in plan: trims, downpipe circles, skylight holes and their diagonals. */
export const roofPartsSegments = (parts: RoofPartsPlan): { trim: [Vec2, Vec2][]; downpipe: [Vec2, Vec2][]; opening: [Vec2, Vec2][] } => {
  const ring = (r: Vec2[]): [Vec2, Vec2][] => r.map((p, i) => [p, r[(i + 1) % r.length]] as [Vec2, Vec2]);
  return {
    trim: parts.trims.map(([a, b]) => [a, b] as [Vec2, Vec2]),
    downpipe: parts.downpipes.flatMap((d) => ring(circleRing(d.centre, d.diameter))),
    opening: parts.openings.flatMap((o) => [...ring(o.ring), [o.ring[0], o.ring[2]] as [Vec2, Vec2], [o.ring[1], o.ring[3]] as [Vec2, Vec2]]),
  };
};
/** Paper-mm dash of the dashed roof plan strokes (the overhead line and walls underneath). */
export const ROOF_PRINT_DASH = [2.2, 1.4];

/** Whether a view is a roof plan (v87). */
export const isRoofPlanView = (view: Pick<View, 'kind' | 'roofPlan'> | null | undefined): boolean =>
  !!view && view.kind === 'plan' && view.roofPlan === true;

/**
 * What a plan view prints for roofs, as neutral print primitives: on a floor
 * plan the dashed eave outline of each solved roof on the storey; on a roof
 * plan the full symbology, the storey's walls dashed, fall arrows with their
 * pitch, and (with `roofPlanRl`) the ridge and eave RLs. Roofs carry no pen of
 * their own: they print at the pen-table default with the renovation look,
 * like stairs and beams.
 */
export const roofPlanPrint = (
  m: SceneModel,
  view: View,
  levelId: Id,
  scale: number,
  reno: RenoContext | null,
): PlanPrintLayer => {
  const out: PlanPrintLayer = { fills: [], strokes: [], texts: [] };
  const roofPlan = isRoofPlanView(view);
  // A floor plan with no roofs prints exactly as before roofs existed.
  if (!roofPlan && (!m.roofs || Object.keys(m.roofs).length === 0)) return out;
  const hiddenLayerIds = hiddenLayerMap(resolveViewSettings(view, m));
  const pen = (r: Roof) => resolveStairStroke(m, {}, statusOf(r), reno);
  const stroke = (color: string, weight: number, dash: number[] | null, segments: [Vec2, Vec2][], id?: Id): void => {
    if (segments.length) out.strokes.push({ color, weight, dash, segments, ...(id ? { id } : {}) } satisfies PrintStroke);
  };
  const ringSegs = (ring: Vec2[]): [Vec2, Vec2][] => ring.map((p, i) => [p, ring[(i + 1) % ring.length]] as [Vec2, Vec2]);

  if (!roofPlan) {
    for (const o of roofOverheadOutlines(m, levelId, { hiddenLayerIds, reno })) {
      if (!o.solved) continue;
      const a = pen(m.roofs![o.roofId]);
      if (a.hidden) continue;
      stroke(a.color, ROOF_PRINT_WEIGHTS.overhead, ROOF_PRINT_DASH, ringSegs(o.ring), o.roofId);
    }
    const pipes = roofDownpipesOnPlan(m, levelId, { hiddenLayerIds, reno });
    for (const roofId of new Set(pipes.map((d) => d.roofId))) {
      const a = pen(m.roofs![roofId]);
      if (a.hidden) continue;
      const own = pipes.filter((d) => d.roofId === roofId);
      stroke(a.color, ROOF_PRINT_WEIGHTS.downpipe, null, own.flatMap((d) => ringSegs(circleRing(d.centre, d.diameter))));
    }
    return out;
  }

  // Walls of the storey, dashed underneath.
  const walls = roofPlanWallStrokes(m, levelId, { hiddenLayerIds, reno });
  if (walls.length) {
    const a = resolveStairStroke(m, {}, 'existing', null);
    stroke(a.color, ROOF_PRINT_WEIGHTS.wall, ROOF_PRINT_DASH, walls);
  }
  for (const r of roofsForRoofPlan(m, levelId, { hiddenLayerIds, reno })) {
    const a = pen(r);
    if (a.hidden) continue;
    const sym = roofPlanSymbol(m, r, scale, { rl: view.roofPlanRl === true });
    if (!sym.solved) continue;
    for (const kind of ['eave', 'verge', 'ridge', 'hip', 'valley'] as const)
      stroke(a.color, ROOF_PRINT_WEIGHTS[kind], null, sym.lines.filter((l) => l.kind === kind).map((l) => [l.a, l.b]), r.id);
    stroke(a.color, ROOF_PRINT_WEIGHTS.arrow, null, sym.arrows.map((ar) => [ar.tail, ar.tip]), r.id);
    if (sym.parts) {
      const segs = roofPartsSegments(sym.parts);
      stroke(a.color, ROOF_PRINT_WEIGHTS.trim, null, segs.trim, r.id);
      stroke(a.color, ROOF_PRINT_WEIGHTS.downpipe, null, segs.downpipe, r.id);
      stroke(a.color, ROOF_PRINT_WEIGHTS.opening, null, segs.opening, r.id);
    }
    for (const ar of sym.arrows) {
      out.fills.push({ rings: [ar.head], color: a.color, id: r.id });
      out.texts.push({ at: ar.labelAt, text: ar.label, height: ROOF_PITCH_TEXT_PAPER, color: a.color, anchor: 'middle', id: r.id });
    }
    for (const t of sym.rlTexts)
      out.texts.push({ at: t.at, text: t.text, height: ROOF_RL_TEXT_PAPER, color: a.color, anchor: 'middle', id: r.id, ...(t.rotation ? { rotation: t.rotation } : {}) });
  }
  return out;
};
