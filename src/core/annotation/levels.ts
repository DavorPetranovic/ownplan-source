/**
 * Levels on drawings (v94, gap G16).
 *
 * - The project datum: every RL the project shows is the model height plus
 *   `DocSettings.datumOffset` (the AHD height of model z = 0), formatted by
 *   {@link formatRL}. Storey datums, level markers, spot levels and level
 *   dimensions all read it, so one value moves every label.
 * - Spot levels read the topmost upward surface under a plan point
 *   ({@link spotLevelHeight}): the terrain TIN, slab tops, stair treads and
 *   landings, any solid the section engine cuts. A floor plan reads under
 *   its cut plane; a roof plan reads the roof.
 * - Level markers and level dimensions on sections follow a storey when they
 *   name one, else hold the height they were placed at.
 * - The angular dimension measures the angle at a vertex between two arms.
 *
 * {@link pushLevelAnnotation} flattens each kind into the neutral print
 * primitives (`AnnoPrintSet`) that the SVG and PDF emitters and the canvas
 * all draw, so screen and both prints agree.
 */
import type {
  AngleDimAnno,
  Annotation,
  Id,
  Level,
  LevelAnnotation,
  LevelDimAnno,
  LevelMarkerAnno,
  SceneModel,
  SpotLevelAnno,
} from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { MeshData } from '../mesh/extrude';
import { gatherSectionJobs } from '../view/sectionScene';
import { sampleTerrainElevation } from '../terrain/triangulate';
import { levelViewRange, planRegionsOf, regionViewRange } from '../view/planCut';
import { pointInPolygon } from '../geometry/pointInPolygon';
import { groupedMm } from '../geometry/polygon';

/** The level annotation kinds. */
export const LEVEL_ANNOTATION_KINDS = ['levelMarker', 'spotLevel', 'angleDim', 'levelDim'] as const;

/** True for a level annotation (v94). */
export const isLevelAnnotation = (a: Annotation | null | undefined): a is LevelAnnotation =>
  !!a && (LEVEL_ANNOTATION_KINDS as readonly string[]).includes(a.kind);

/** The project datum offset (mm): the AHD height of model z = 0. */
export const datumOffsetOf = (m: Partial<Pick<SceneModel, 'docSettings'>>): number => {
  const v = m.docSettings?.datumOffset;
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
};

/** An RL label for model height `z` (mm) under the project datum: "RL 12.345" (metres). */
export const formatRL = (m: Partial<Pick<SceneModel, 'docSettings'>>, z: number): string => rlText(z + datumOffsetOf(m));

/**
 * A storey datum's label in sections and elevations, in the project's datum
 * label format (v110): "FIRST FLOOR RL 13.000" (absent), or "RL 13,000 /
 * FIRST FLOOR" ('rl-name', whole millimetres).
 */
export const datumLabel = (m: Partial<Pick<SceneModel, 'docSettings'>>, name: string, z: number): string =>
  m.docSettings?.datumLabel === 'rl-name' ? `RL ${groupedMm(z + datumOffsetOf(m))} / ${name}` : `${name} ${formatRL(m, z)}`;

/** The storeys a flat elevation draws a datum for, lowest first: all but those hidden in sections (v110). */
export const sectionDatumLevels = (m: Pick<SceneModel, 'levels'>): Level[] =>
  Object.values(m.levels)
    .filter((l) => l.showInSections !== false)
    .sort((a, b) => a.elevation - b.elevation);

/** "RL 12.345" for an RL already in datum terms (mm). */
export const rlText = (rlMm: number): string => {
  const v = rlMm / 1000;
  // Never print "-0.000".
  return `RL ${(Math.abs(v) < 0.0005 ? 0 : v).toFixed(3)}`;
};

// --- load normalization ----------------------------------------------------

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isPt = (x: unknown): x is Vec2 => Array.isArray(x) && x.length >= 2 && isNum(x[0]) && isNum(x[1]);

/**
 * v94 load rules: a level annotation missing what it draws from (a point, a
 * host view id on a hosted kind, two level dimension points) is dropped; a
 * `levelId` naming no storey is removed, so the marker or point holds its
 * stored height. Every other annotation passes through as stored.
 */
export const normalizeLevelAnnotations = (
  annos: SceneModel['annotations'],
  levels: SceneModel['levels'],
): SceneModel['annotations'] => {
  const out: SceneModel['annotations'] = {};
  for (const [id, raw] of Object.entries(annos)) {
    if (!isLevelAnnotation(raw)) {
      out[id] = raw;
      continue;
    }
    const a = { ...raw } as LevelAnnotation;
    if (a.kind !== 'spotLevel' && typeof a.hostViewId !== 'string') continue;
    if (a.kind === 'levelMarker' || a.kind === 'spotLevel') {
      if (!isPt(a.position)) continue;
      if (a.levelId !== undefined && !levels[a.levelId]) delete a.levelId;
    } else if (a.kind === 'angleDim') {
      if (!isPt(a.vertex) || !isPt(a.a) || !isPt(a.b)) continue;
      if (a.radius !== undefined && !(isNum(a.radius) && a.radius > 0)) delete a.radius;
    } else {
      if (!isNum(a.h) || !Array.isArray(a.points)) continue;
      const points = a.points
        .filter((p) => p && isNum(p.v))
        .map((p) => (p.levelId && levels[p.levelId] ? { v: p.v, levelId: p.levelId } : { v: p.v }));
      if (points.length < 2) continue;
      a.points = points;
    }
    out[id] = a;
  }
  return out;
};

// --- spot levels -----------------------------------------------------------

interface SurfaceSet {
  meshes: { mesh: MeshData; min: Vec2; max: Vec2 }[];
}

const surfaceCache = new WeakMap<SceneModel, SurfaceSet>();

/** Every solid the section engine cuts (terrains aside), with plan bounds, cached per model. */
const surfacesOf = (m: SceneModel): SurfaceSet => {
  const hit = surfaceCache.get(m);
  if (hit) return hit;
  const out: SurfaceSet = { meshes: [] };
  for (const job of gatherSectionJobs(m, {}, { terrains: false, openingBodies: false, imported: false, plants: false })) {
    for (const mesh of job.meshes) {
      const p = mesh.positions;
      if (p.length < 9) continue;
      const min: Vec2 = [Infinity, Infinity];
      const max: Vec2 = [-Infinity, -Infinity];
      for (let i = 0; i < p.length; i += 3) {
        if (p[i] < min[0]) min[0] = p[i];
        if (p[i] > max[0]) max[0] = p[i];
        if (p[i + 1] < min[1]) min[1] = p[i + 1];
        if (p[i + 1] > max[1]) max[1] = p[i + 1];
      }
      out.meshes.push({ mesh, min, max });
    }
  }
  surfaceCache.set(m, out);
  return out;
};

/**
 * The heights of the upward-facing triangles of `mesh` above plan point
 * `p` (a vertical ray). A triangle seen edge-on (a wall face) is skipped.
 */
const upwardHits = (mesh: MeshData, p: Vec2, out: number[]): void => {
  const pos = mesh.positions;
  const idx = mesh.indices;
  const [x, y] = p;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const i0 = idx[t] * 3;
    const i1 = idx[t + 1] * 3;
    const i2 = idx[t + 2] * 3;
    const ax = pos[i0], ay = pos[i0 + 1], az = pos[i0 + 2];
    const bx = pos[i1], by = pos[i1 + 1], bz = pos[i1 + 2];
    const cx = pos[i2], cy = pos[i2 + 1], cz = pos[i2 + 2];
    // Plan-projected signed area = the z of the face normal (x2).
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (nz <= 1e-9) continue; // facing down or seen edge-on
    const w0 = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / nz;
    const w1 = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / nz;
    const w2 = 1 - w0 - w1;
    const eps = -1e-9;
    if (w0 < eps || w1 < eps || w2 < eps) continue;
    out.push(w0 * az + w1 * bz + w2 * cz);
  }
};

/** The elevation of the storey above `levelId` (mm), or null for the top storey or no storey. */
export const storeyCeilingOf = (m: Pick<SceneModel, 'levels'>, levelId: Id | undefined): number | null => {
  const lv = levelId ? m.levels[levelId] : undefined;
  if (!lv) return null;
  let next: number | null = null;
  for (const o of Object.values(m.levels)) {
    if (o.id === lv.id || o.elevation <= lv.elevation + 1e-6) continue;
    if (next === null || o.elevation < next) next = o.elevation;
  }
  return next;
};

/** What a spot level reads: the height (model mm) and what carries it. */
export interface SpotHeight {
  z: number;
  source: 'terrain' | 'solid';
}

/** The plan a spot level is read on. */
export interface SpotReadContext {
  /** The plan view's own cut height (mm above the storey), as `View.cutHeight`. */
  viewCutHeight?: number;
  /** A roof plan reads the topmost surface, the roof included. */
  roofPlan?: boolean;
}

/**
 * The height solids must stay under for a spot level at `p` on the floor
 * plan of `levelId`: the plan's cut plane there (a plan region's own cut
 * inside its outline, later regions winning), and never above the storey
 * over it. Null reads every surface: a roof plan, or no known storey.
 */
export const spotSolidCeiling = (m: SceneModel, p: Vec2, levelId: Id | undefined, ctx: SpotReadContext = {}): number | null => {
  if (ctx.roofPlan || !levelId || !m.levels[levelId]) return null;
  const region = [...planRegionsOf(m, levelId)].reverse().find((r) => pointInPolygon(p, r.outline));
  const cutZ = region ? regionViewRange(m, region).cutZ : levelViewRange(m, levelId, ctx.viewCutHeight).cutZ;
  const above = storeyCeilingOf(m, levelId);
  return above === null ? cutZ : Math.min(cutZ, above);
};

/**
 * The height a spot level at plan point `p` reads on the plan of `levelId`.
 * On a floor plan that is the topmost upward solid surface under the plan's
 * cut plane (the floor in a room, never the ceiling or the roof over it);
 * on a roof plan (`ctx.roofPlan`) the topmost surface of all. The terrain
 * is read from its TIN and counts when it lies below the storey above
 * (ground rising past the cut on a sloping site still reads). Solids
 * (slabs, roofs, stairs, walls, any extrusion) are read from their upward
 * faces. Null when nothing lies under the point.
 */
export const spotLevelHeight = (m: SceneModel, p: Vec2, levelId?: Id, ctx: SpotReadContext = {}): SpotHeight | null => {
  const storeyAbove = ctx.roofPlan ? null : storeyCeilingOf(m, levelId);
  const solidCeiling = spotSolidCeiling(m, p, levelId, ctx);
  const under = (ceiling: number | null, z: number): boolean => ceiling === null || z < ceiling - 0.5;
  let best: SpotHeight | null = null;
  for (const t of Object.values(m.terrains)) {
    const z = sampleTerrainElevation(t, [p[0], p[1]]);
    if (z !== null && under(storeyAbove, z) && (!best || z > best.z)) best = { z, source: 'terrain' };
  }
  const hits: number[] = [];
  for (const s of surfacesOf(m).meshes) {
    if (p[0] < s.min[0] || p[0] > s.max[0] || p[1] < s.min[1] || p[1] > s.max[1]) continue;
    upwardHits(s.mesh, p, hits);
  }
  for (const z of hits) if (under(solidCeiling, z) && (!best || z > best.z)) best = { z, source: 'solid' };
  return best;
};

/**
 * The RL label of a spot level on the plan of `planLevelId` (its own storey
 * wins), or "RL ?" when nothing lies under it.
 */
export const spotLevelText = (m: SceneModel, a: SpotLevelAnno, planLevelId?: Id, ctx: SpotReadContext = {}): string => {
  const h = spotLevelHeight(m, a.position, a.levelId ?? planLevelId, ctx);
  return h ? formatRL(m, h.z) : 'RL ?';
};

// --- level markers and level dimensions ------------------------------------

/** The height a level marker reads: its storey's elevation, else its own v. */
export const levelMarkerHeight = (m: Pick<SceneModel, 'levels'>, a: LevelMarkerAnno): number => {
  const lv = a.levelId ? m.levels[a.levelId] : undefined;
  return lv ? lv.elevation : a.position[1];
};

/** A level dimension's heights, each from its storey when it follows one, lowest first. */
export const levelDimHeights = (m: Pick<SceneModel, 'levels'>, a: LevelDimAnno): { v: number; levelId?: Id }[] =>
  a.points
    .map((p) => {
      const lv = p.levelId ? m.levels[p.levelId] : undefined;
      return lv ? { v: lv.elevation, levelId: lv.id } : { v: p.v };
    })
    .sort((x, y) => x.v - y.v);

/**
 * Storey `removedId` is going away (call before it leaves `m.levels`): a spot
 * level on it moves to `fallback` like other placeables; a level marker or a
 * level dimension point that follows it freezes at the storey's current
 * elevation and stops following.
 */
export const retargetLevelAnnotations = (m: SceneModel, removedId: Id, fallback: Id): void => {
  const gone = m.levels[removedId];
  for (const a of Object.values(m.annotations)) {
    if (a.kind === 'spotLevel') {
      if (a.levelId === removedId) a.levelId = fallback;
    } else if (a.kind === 'levelMarker') {
      if (a.levelId !== removedId) continue;
      if (gone) a.position = [a.position[0], gone.elevation];
      delete a.levelId;
    } else if (a.kind === 'levelDim') {
      for (const p of a.points) {
        if (p.levelId !== removedId) continue;
        if (gone) p.v = gone.elevation;
        delete p.levelId;
      }
    }
  }
};

/** The storey whose elevation lies within `tol` mm of `v`, or undefined. */
export const storeyAtHeight = (m: Pick<SceneModel, 'levels'>, v: number, tol = 1): Id | undefined => {
  let best: Id | undefined;
  let bestD = tol;
  for (const lv of Object.values(m.levels)) {
    const d = Math.abs(lv.elevation - v);
    if (d <= bestD) {
      bestD = d;
      best = lv.id;
    }
  }
  return best;
};

/**
 * The points of a new level dimension picked from `v0` to `v1`: both ends,
 * plus every storey strictly between them. An end on a storey follows it.
 */
export const levelDimPointsBetween = (m: Pick<SceneModel, 'levels'>, v0: number, v1: number): { v: number; levelId?: Id }[] => {
  const lo = Math.min(v0, v1);
  const hi = Math.max(v0, v1);
  const end = (v: number): { v: number; levelId?: Id } => {
    const levelId = storeyAtHeight(m, v);
    return levelId ? { v, levelId } : { v };
  };
  const out = [end(lo)];
  for (const lv of Object.values(m.levels).sort((a, b) => a.elevation - b.elevation)) {
    if (lv.elevation > lo + 1 && lv.elevation < hi - 1) out.push({ v: lv.elevation, levelId: lv.id });
  }
  out.push(end(hi));
  return out;
};

// --- angular dimension -----------------------------------------------------

/** The angle at the vertex between the two arms (degrees, 0..180). */
export const angleDimDegrees = (a: Pick<AngleDimAnno, 'vertex' | 'a' | 'b'>): number => {
  const ua: Vec2 = [a.a[0] - a.vertex[0], a.a[1] - a.vertex[1]];
  const ub: Vec2 = [a.b[0] - a.vertex[0], a.b[1] - a.vertex[1]];
  const cross = ua[0] * ub[1] - ua[1] * ub[0];
  const dot = ua[0] * ub[0] + ua[1] * ub[1];
  return (Math.abs(Math.atan2(cross, dot)) * 180) / Math.PI;
};

/** An angle for a label: whole degrees when it is one, else one decimal. */
export const formatAngle = (deg: number): string => {
  const r = Math.round(deg * 10) / 10;
  return `${Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)}°`;
};

/** The arc of an angular dimension: radius, start angle and signed sweep (radians, the smaller turn). */
export const angleDimArc = (a: Pick<AngleDimAnno, 'vertex' | 'a' | 'b' | 'radius'>): { r: number; start: number; sweep: number } => {
  const la = Math.hypot(a.a[0] - a.vertex[0], a.a[1] - a.vertex[1]);
  const lb = Math.hypot(a.b[0] - a.vertex[0], a.b[1] - a.vertex[1]);
  const r = a.radius && a.radius > 0 ? a.radius : 0.6 * Math.max(1, Math.min(la, lb));
  const start = Math.atan2(a.a[1] - a.vertex[1], a.a[0] - a.vertex[0]);
  const end = Math.atan2(a.b[1] - a.vertex[1], a.b[0] - a.vertex[0]);
  let sweep = end - start;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  while (sweep < -Math.PI) sweep += 2 * Math.PI;
  return { r, start, sweep };
};

// --- placement -------------------------------------------------------------

/** What each level tool places. */
export type LevelToolKind = LevelAnnotation['kind'];

/** The clicks each level tool takes. */
export const LEVEL_TOOL_CLICKS: Readonly<Record<LevelToolKind, number>> = {
  levelMarker: 1,
  spotLevel: 1,
  angleDim: 3,
  levelDim: 2,
};

/** True when `kind` is placed in a section or elevation view (the rest on a plan). */
export const isHostedLevelKind = (kind: LevelToolKind): boolean => kind !== 'spotLevel';

/**
 * The annotation a level tool places from its clicks, or null when the
 * clicks cannot make one (a degenerate angle or level range, a hosted kind
 * with no host view).
 *  - Level marker: one click; on a storey datum it follows that storey.
 *  - Spot level: one click on the plan of `levelId`.
 *  - Angular dimension: vertex, then a point on each arm.
 *  - Level dimension: bottom and top (either order) at the first click's h;
 *    the storeys between join the chain.
 */
export const levelAnnotationFromClicks = (
  m: Pick<SceneModel, 'levels'>,
  kind: LevelToolKind,
  id: Id,
  clicks: Vec2[],
  ctx: { hostViewId?: Id; levelId?: Id },
): LevelAnnotation | null => {
  if (clicks.length < LEVEL_TOOL_CLICKS[kind]) return null;
  const host = ctx.hostViewId;
  if (isHostedLevelKind(kind) && !host) return null;
  const [p0, p1, p2] = clicks;
  if (kind === 'spotLevel') return { id, kind, position: [p0[0], p0[1]], ...(ctx.levelId ? { levelId: ctx.levelId } : {}) };
  if (kind === 'levelMarker') {
    const levelId = storeyAtHeight(m, p0[1]);
    const v = levelId ? m.levels[levelId].elevation : p0[1];
    return { id, kind, hostViewId: host!, position: [p0[0], v], ...(levelId ? { levelId } : {}) };
  }
  if (kind === 'angleDim') {
    const arm = (q: Vec2) => Math.hypot(q[0] - p0[0], q[1] - p0[1]);
    if (arm(p1) < 1e-6 || arm(p2) < 1e-6) return null;
    const ang = angleDimDegrees({ vertex: p0, a: p1, b: p2 });
    if (ang < 1e-3 || ang > 180 - 1e-3) return null;
    return { id, kind, hostViewId: host!, vertex: [p0[0], p0[1]], a: [p1[0], p1[1]], b: [p2[0], p2[1]] };
  }
  if (Math.abs(p1[1] - p0[1]) < 1) return null;
  return { id, kind, hostViewId: host!, h: p0[0], points: levelDimPointsBetween(m, p0[1], p1[1]) };
};

// --- print primitives ------------------------------------------------------

/** The flattened drawing of a level annotation, in model (or view-plane) mm; text heights in paper mm. */
export interface LevelPrimitives {
  lines: { a: Vec2; b: Vec2; weight: number }[];
  texts: { at: Vec2; text: string; height: number; anchor: 'start' | 'middle' | 'end'; rotation?: number }[];
  fills: { ring: Vec2[] }[];
}

/** Paper sizes of the level glyphs (mm). */
export const LEVEL_GLYPH_MM = {
  text: 2.5,
  head: 2.2, // marker triangle height
  headHalf: 1.4, // marker triangle half width
  leader: 16, // marker datum line length to the right of the head
  cross: 1.2, // spot level cross half size
  tick: 1.1, // tick half length
  line: 0.18,
  thin: 0.13,
} as const;

/** Where a spot level is drawn: the plan's storey and how that plan reads it. */
export interface SpotPlan extends SpotReadContext {
  levelId?: Id;
}

/**
 * Flatten one level annotation into lines, texts and fills at drawing scale
 * `scale` (1:scale): glyph sizes are paper mm times `scale`. A spot level
 * reads its height on `plan` (default: its storey's floor plan).
 */
export const levelPrimitives = (m: SceneModel, a: LevelAnnotation, scale: number, plan: SpotPlan = {}): LevelPrimitives => {
  const s = Math.max(1, scale);
  const g = LEVEL_GLYPH_MM;
  const out: LevelPrimitives = { lines: [], texts: [], fills: [] };
  if (a.kind === 'levelMarker') {
    const v = levelMarkerHeight(m, a);
    const h = a.position[0];
    out.fills.push({ ring: [[h, v], [h - g.headHalf * s, v + g.head * s], [h + g.headHalf * s, v + g.head * s]] });
    out.lines.push({ a: [h - g.headHalf * s, v], b: [h + g.leader * s, v], weight: g.line });
    out.texts.push({ at: [h + (g.headHalf + 1) * s, v + 0.8 * s], text: formatRL(m, v), height: g.text, anchor: 'start' });
    const lv = a.levelId ? m.levels[a.levelId] : undefined;
    if (lv) out.texts.push({ at: [h + (g.headHalf + 1) * s, v + (1.6 + g.text) * s], text: lv.name, height: g.text, anchor: 'start' });
  } else if (a.kind === 'spotLevel') {
    const [x, y] = a.position;
    const c = g.cross * s;
    out.lines.push({ a: [x - c, y - c], b: [x + c, y + c], weight: g.line }, { a: [x - c, y + c], b: [x + c, y - c], weight: g.line });
    out.texts.push({ at: [x + c + 0.6 * s, y + 0.6 * s], text: spotLevelText(m, a, plan.levelId, plan), height: g.text, anchor: 'start' });
  } else if (a.kind === 'levelDim') {
    const pts = levelDimHeights(m, a);
    if (pts.length < 2) return out;
    const h = a.h;
    out.lines.push({ a: [h, pts[0].v], b: [h, pts[pts.length - 1].v], weight: g.line });
    const t = g.tick * s;
    for (const p of pts) {
      out.lines.push({ a: [h - 2 * t, p.v], b: [h + 2 * t, p.v], weight: g.thin });
      out.lines.push({ a: [h - t, p.v - t], b: [h + t, p.v + t], weight: 0.25 });
      out.texts.push({ at: [h + 2 * t + 0.8 * s, p.v + 0.6 * s], text: formatRL(m, p.v), height: g.text, anchor: 'start' });
    }
  } else if (a.kind === 'angleDim') {
    const { r, start, sweep } = angleDimArc(a);
    const [vx, vy] = a.vertex;
    const at = (ang: number, rad: number): Vec2 => [vx + Math.cos(ang) * rad, vy + Math.sin(ang) * rad];
    const n = Math.max(8, Math.ceil((Math.abs(sweep) * 180) / Math.PI / 5));
    for (let i = 0; i < n; i++)
      out.lines.push({ a: at(start + (sweep * i) / n, r), b: at(start + (sweep * (i + 1)) / n, r), weight: g.line });
    // Witness lines along each arm out past the arc.
    const over = 1 * s;
    out.lines.push({ a: [vx, vy], b: at(start, r + over), weight: g.thin }, { a: [vx, vy], b: at(start + sweep, r + over), weight: g.thin });
    // End ticks: slashes at 45 degrees to the arc.
    const t = g.tick * s;
    for (const ang of [start, start + sweep]) {
      const p = at(ang, r);
      const d = ang + Math.PI / 4;
      out.lines.push({ a: [p[0] - Math.cos(d) * t, p[1] - Math.sin(d) * t], b: [p[0] + Math.cos(d) * t, p[1] + Math.sin(d) * t], weight: 0.25 });
    }
    out.texts.push({ at: at(start + sweep / 2, r + 1.6 * s), text: formatAngle(angleDimDegrees(a)), height: g.text, anchor: 'middle' });
  }
  return out;
};
