/**
 * Site surfaces, roof catchment and earthworks (v88, gap G26). Pure, headless
 * and live: every number is computed from the model on read.
 *
 * - {@link siteSurfaceAreas}: the site split into surface classes. Overlaps are
 *   resolved with the polygon-boolean-2d slot, so an area is counted once.
 *   Painting order, top first: slabs (by class precedence, building first),
 *   then terrain regions (a later region paints over an earlier one, as on the
 *   surface), then the open site, which counts as landscaped.
 * - {@link roofCatchmentRows}: plan area of each roof (the eave outline of a
 *   Roof element, the footprint of a roof-plan solid), for stormwater.
 * - {@link cutFillRows}: cut, fill and net volume between the existing terrain
 *   and each pad (a classed slab at its base level, or a terrain region with a
 *   finished level).
 */
import {
  LEVEL_0_ID,
  SURFACE_CLASSES,
  type Extrusion,
  type Id,
  type SceneModel,
  type SurfaceClass,
  type Terrain,
  type TerrainRegion,
} from '../types';
import type { Vec3 } from '../geometry/vec3';
import type { Vec2 } from '../geometry/vec2';
import type { MultiPoly, Ring } from '../geometry/polyTypes';
import { signedPolygonArea } from '../geometry/polygon';
import { regionArea } from '../geometry/regionBoolean';
import { polyBool } from '../blocks/polygon-boolean-2d';
import { profileRing } from '../model';
import { statusOf } from '../renovation';
import { resolveRoof } from '../roofs/resolve';
import { roofDownpipeCatchment } from '../roofs/parts';
import { terrainBaseTriangles } from '../terrain/triangulate';
import { sameValue } from '../sameValue';
import { freezeShared } from '../derived/cacheCare';
import { isSealedTable } from '../deps/depsIndex';

const MM2_PER_M2 = 1e6;
const MM3_PER_M3 = 1e9;

/** Display names of the surface classes (pickers, schedules). */
export const SURFACE_CLASS_LABELS: Record<SurfaceClass, string> = {
  deepSoil: 'Deep soil',
  landscaped: 'Landscaped',
  permeable: 'Permeable paving',
  impervious: 'Impervious paving',
  driveway: 'Driveway',
  pool: 'Pool',
  building: 'Building footprint',
};

/** Classes that count as landscaped area (deep soil is landscaped too). */
export const LANDSCAPED_CLASSES: ReadonlySet<SurfaceClass> = new Set<SurfaceClass>(['landscaped', 'deepSoil']);

/** Classes that count as impervious area. Pools and permeable paving do not. */
export const IMPERVIOUS_CLASSES: ReadonlySet<SurfaceClass> = new Set<SurfaceClass>(['impervious', 'driveway', 'building']);

/** Slab precedence where two classed slabs overlap: the earlier class wins. */
const SLAB_PRECEDENCE: readonly SurfaceClass[] = ['building', 'pool', 'driveway', 'impervious', 'permeable', 'deepSoil', 'landscaped'];

const ringArea = (r: Ring): number => Math.abs(signedPolygonArea(r));

/** Terrains that stand on the site: every terrain that is not demolished. */
export const liveTerrains = (m: SceneModel): Terrain[] => Object.values(m.terrains).filter((t) => statusOf(t) !== 'demolition');

/** The terrain the site area is read from: the one with the largest boundary (demolished terrains are left out). */
export const siteTerrain = (m: SceneModel): Terrain | null => {
  let best: Terrain | null = null;
  let bestA = 0;
  for (const t of liveTerrains(m)) {
    if (t.boundary.length < 3) continue;
    const a = ringArea(t.boundary.map((p) => [p[0], p[1]] as Vec2));
    if (a > bestA) {
      bestA = a;
      best = t;
    }
  }
  return best;
};

/** A solid's plan footprint as a region (outer minus holes); [] when it has none. */
export const extrusionFootprint = (m: SceneModel, ex: Extrusion): MultiPoly => {
  const outer = profileRing(m, ex.outerProfileId);
  if (outer.length < 3) return [];
  const holes = ex.holeProfileIds.map((h) => profileRing(m, h)).filter((r) => r.length >= 3);
  return [{ outer, holes }];
};

/**
 * The surface class a solid paints on the site: its own class, else a building
 * footprint when it is not a roof. Only solids on the ground level paint the
 * site. Null = the solid is not a site surface (an upper floor or a balcony
 * there, a roof plane, demolished).
 */
export const extrusionSiteClass = (ex: Extrusion): SurfaceClass | null => {
  if (statusOf(ex) === 'demolition') return null;
  if ((ex.levelId ?? LEVEL_0_ID) !== LEVEL_0_ID) return null;
  if (ex.surfaceClass) return ex.surfaceClass;
  if (ex.roofPlan) return null;
  return 'building';
};

/** The regions of a terrain that paint the site, in list order (demolished ones left out). */
export const liveRegions = (t: Terrain): TerrainRegion[] =>
  Object.values(t.regions ?? {}).filter((r) => r.outline.length >= 3 && statusOf(r) !== 'demolition');

/** The class a terrain region paints (absent = landscaped). */
export const regionSiteClass = (r: TerrainRegion): SurfaceClass => r.surfaceClass ?? 'landscaped';

export interface SiteSurfaceAreas {
  /** Site area (m²): the largest terrain's boundary. */
  siteM2: number;
  /** Area per class inside the site (m²), each piece counted once. Every class is present. */
  byClassM2: Record<SurfaceClass, number>;
  /** Part of `byClassM2.landscaped` that no region or slab classifies (the open site). */
  openM2: number;
  /** Landscaped total (landscaped + deep soil), m². */
  landscapedM2: number;
  /** Deep soil, m². */
  deepSoilM2: number;
  /** Impervious total (impervious paving + driveway + building footprint), m². */
  imperviousM2: number;
}

const zeroClasses = (): Record<SurfaceClass, number> =>
  Object.fromEntries(SURFACE_CLASSES.map((c) => [c, 0])) as Record<SurfaceClass, number>;

/** Boolean through the slot; a failed call yields `fallback` (fail-soft, the schedule keeps rendering). */
const bool = (op: 'union' | 'intersection' | 'difference', a: MultiPoly, b: MultiPoly, fallback: MultiPoly): MultiPoly => {
  if (a.length === 0) return op === 'union' ? b : [];
  if (b.length === 0) return op === 'intersection' ? [] : a;
  const r = polyBool(op, a, b);
  return r.ok ? r.value : fallback;
};

/** A surface piece to paint, top first. */
interface SurfaceItem {
  cls: SurfaceClass;
  region: MultiPoly;
}

/** What {@link siteSurfaceAreas} computes from: the site outline and the pieces in painting order. */
const surfaceInputs = (m: SceneModel): { site: MultiPoly; items: SurfaceItem[] } | null => {
  const site = siteTerrain(m);
  if (!site) return null;
  const siteRegion: MultiPoly = [{ outer: site.boundary.map((p) => [p[0], p[1]] as Vec2), holes: [] }];
  // Painting order, top first.
  const items: SurfaceItem[] = [];
  const slabs = Object.values(m.extrusions)
    .map((ex) => ({ ex, cls: extrusionSiteClass(ex) }))
    .filter((s): s is { ex: Extrusion; cls: SurfaceClass } => s.cls !== null)
    .sort((a, b) => SLAB_PRECEDENCE.indexOf(a.cls) - SLAB_PRECEDENCE.indexOf(b.cls));
  for (const s of slabs) items.push({ cls: s.cls, region: extrusionFootprint(m, s.ex) });
  for (const t of liveTerrains(m)) {
    const regions = liveRegions(t);
    for (let i = regions.length - 1; i >= 0; i--) {
      items.push({ cls: regionSiteClass(regions[i]), region: [{ outer: regions[i].outline, holes: [] }] });
    }
  }
  return { site: siteRegion, items };
};

const emptySurfaces = (): SiteSurfaceAreas => ({ siteM2: 0, byClassM2: zeroClasses(), openM2: 0, landscapedM2: 0, deepSoilM2: 0, imperviousM2: 0 });

/** The full computation, no memo (the memo's oracle). */
export const siteSurfaceAreasFull = (m: SceneModel): SiteSurfaceAreas => {
  const inp = surfaceInputs(m);
  return inp ? surfacesFrom(inp.site, inp.items) : emptySurfaces();
};

/** The full computation with the per-piece painting loop of before stage 17 (the run painting's oracle). */
export const siteSurfaceAreasSequential = (m: SceneModel): SiteSurfaceAreas => {
  const inp = surfaceInputs(m);
  return inp ? surfacesFrom(inp.site, inp.items, false) : emptySurfaces();
};

/**
 * Recent results by input value (incremental scale stage 15, design section
 * 6 "Schedules by delta"): the booleans run only when the site outline or a
 * piece (class and ring, in painting order) changed. The result is a pure
 * function of those inputs, compared by value, so undo, redo and a revisit
 * find the right entry. Four entries cover an edit and its undo.
 */
const surfaceMemo: { site: MultiPoly; items: SurfaceItem[]; result: SiteSurfaceAreas }[] = [];
const SURFACE_MEMO = 4;
/** Hits and computes of the memo (tests, probes). */
export const surfaceMemoStats = { hits: 0, computes: 0 };
const perModel = new WeakMap<SceneModel, SiteSurfaceAreas>();

/** Forget the memo (tests). */
export const clearSurfaceMemo = (): void => {
  surfaceMemo.length = 0;
};

/** The site split into surface classes, with overlaps counted once. The result is shared: never write into it. */
export const siteSurfaceAreas = (m: SceneModel): SiteSurfaceAreas => {
  // Per model only for a published model (its tables sealed): a model edited in place must recompute.
  const sealed = isSealedTable(m.extrusions) && isSealedTable(m.terrains);
  const known = sealed ? perModel.get(m) : undefined;
  if (known) return known;
  const inp = surfaceInputs(m);
  let result: SiteSurfaceAreas;
  if (!inp) result = emptySurfaces();
  else {
    const hit = surfaceMemo.find((e) => sameValue(e.site, inp.site) && sameValue(e.items, inp.items));
    if (hit) {
      surfaceMemoStats.hits++;
      result = hit.result;
      surfaceMemo.splice(surfaceMemo.indexOf(hit), 1);
      surfaceMemo.unshift(hit);
    } else {
      surfaceMemoStats.computes++;
      result = freezeShared(surfacesFrom(inp.site, inp.items));
      surfaceMemo.unshift({ site: inp.site, items: inp.items, result });
      if (surfaceMemo.length > SURFACE_MEMO) surfaceMemo.pop();
    }
  }
  if (sealed) perModel.set(m, result);
  return result;
};

/**
 * The painting loop as first written: the covered area is one region, and
 * each piece is differenced from and unioned into all of it. Quadratic in the
 * pieces; kept as the oracle (`siteSurfaceAreasSequential`).
 */
const paintFull = (siteRegion: MultiPoly, items: SurfaceItem[], byClass: Record<SurfaceClass, number>): number => {
  let covered: MultiPoly = [];
  let coveredMm2 = 0;
  for (const it of items) {
    if (it.region.length === 0) continue;
    const inSite = bool('intersection', it.region, siteRegion, []);
    if (inSite.length === 0) continue;
    const fresh = bool('difference', inSite, covered, []);
    byClass[it.cls] += regionArea(fresh) / MM2_PER_M2;
    covered = bool('union', covered, inSite, covered);
    coveredMm2 = regionArea(covered);
  }
  return coveredMm2;
};

type Box = [number, number, number, number];
const boxOf = (r: MultiPoly): Box => {
  const b: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of r)
    for (const [x, y] of p.outer) {
      if (x < b[0]) b[0] = x;
      if (y < b[1]) b[1] = y;
      if (x > b[2]) b[2] = x;
      if (y > b[3]) b[3] = y;
    }
  return b;
};
/** Closed boxes overlap (touching counts). */
const boxesMeet = (a: Box, b: Box): boolean => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

/** The union of `regions`, pairwise in a balanced tree (n log n where a fold is quadratic). A failed union keeps its left side, as the fold's fallback does. */
const unionAll = (regions: MultiPoly[]): MultiPoly => {
  if (regions.length === 0) return [];
  let level = regions;
  while (level.length > 1) {
    const next: MultiPoly[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? bool('union', level[i], level[i + 1], level[i]) : level[i]);
    level = next;
  }
  return level[0];
};

/**
 * Stage 17: the same painting by runs. The area a piece adds to its class is
 * what it covers inside the site that the pieces before it did not; summed
 * over a run of consecutive pieces of one class, that is the union of the
 * run's pieces inside the site minus the covered area before the run. So each
 * run's pieces are clipped to the site, unioned among themselves (pairwise in
 * a balanced tree; a piece equal to one already in the run adds nothing and
 * is skipped), differenced from the covered area once and unioned into it
 * once. The full loop does that per piece against an ever larger covered
 * region (quadratic: 1.6 s on a 10x campus in node). A piece whose box misses
 * the site's box lies outside it. The class totals equal the full loop's up
 * to floating-point rounding (the oracle tests compare them). One sweep over
 * a whole run as one operand was tried and is ten times slower (11 s).
 */
const paintRuns = (siteRegion: MultiPoly, items: SurfaceItem[], byClass: Record<SurfaceClass, number>): number => {
  const siteBox = boxOf(siteRegion);
  let covered: MultiPoly = [];
  let coveredMm2 = 0;
  let run: MultiPoly[] = [];
  let seen = new Set<string>();
  let runCls: SurfaceClass | null = null;
  const flush = (): void => {
    if (runCls === null || run.length === 0) return;
    const u = unionAll(run);
    run = [];
    seen = new Set();
    const fresh = bool('difference', u, covered, []);
    byClass[runCls] += regionArea(fresh) / MM2_PER_M2;
    covered = bool('union', covered, u, covered);
    coveredMm2 = regionArea(covered);
  };
  for (const it of items) {
    if (it.region.length === 0) continue;
    if (!boxesMeet(boxOf(it.region), siteBox)) continue;
    if (it.cls !== runCls) {
      flush();
      runCls = it.cls;
    }
    const key = JSON.stringify(it.region);
    if (seen.has(key)) continue;
    seen.add(key);
    const inSite = bool('intersection', it.region, siteRegion, []);
    if (inSite.length > 0) run.push(inSite);
  }
  flush();
  return coveredMm2;
};

/** The site split from its inputs (the booleans: the expensive part). */
const surfacesFrom = (siteRegion: MultiPoly, items: SurfaceItem[], byRuns = true): SiteSurfaceAreas => {
  const byClass = zeroClasses();
  const siteMm2 = regionArea(siteRegion);
  const coveredMm2 = (byRuns ? paintRuns : paintFull)(siteRegion, items, byClass);
  const openM2 = Math.max(0, (siteMm2 - coveredMm2) / MM2_PER_M2);
  byClass.landscaped += openM2;

  const sum = (set: ReadonlySet<SurfaceClass>): number => SURFACE_CLASSES.filter((c) => set.has(c)).reduce((a, c) => a + byClass[c], 0);
  return {
    siteM2: siteMm2 / MM2_PER_M2,
    byClassM2: byClass,
    openM2,
    landscapedM2: sum(LANDSCAPED_CLASSES),
    deepSoilM2: byClass.deepSoil,
    imperviousM2: sum(IMPERVIOUS_CLASSES),
  };
};

// ── Roof catchment ──────────────────────────────────────────────────────────

export interface RoofCatchmentRow {
  id: Id;
  name: string;
  /** Plan area draining to the roof's gutters (m²). */
  areaM2: number;
  /**
   * v101: the plan area each downpipe drains (m²), labelled DP1, DP2, ... in
   * the record's order, then the area of eaves with no downpipe ('No
   * downpipe') when there is any. Absent = a roof without downpipes.
   */
  downpipes?: { label: string; areaM2: number }[];
}

export interface RoofCatchment {
  rows: RoofCatchmentRow[];
  /** Plan area of all roofs together (m²), overlaps counted once. */
  totalM2: number;
}

/**
 * Plan area of every roof: each solved Roof element's eave outline, and each
 * roof-plan solid's footprint (a tilted one projected by the cosine of its
 * lean). Demolished roofs are left out.
 */
export const roofCatchment = (m: SceneModel): RoofCatchment => {
  const rows: RoofCatchmentRow[] = [];
  const regions: MultiPoly[] = [];
  let tiltedM2 = 0; // tilted planes add their projected area; they stay out of the union
  for (const r of Object.values(m.roofs ?? {})) {
    if (statusOf(r) === 'demolition') continue;
    const res = resolveRoof(m, r);
    if (res.status !== 'solved' || res.eaveOutline.length < 3) continue;
    const row: RoofCatchmentRow = { id: r.id, name: r.name, areaM2: ringArea(res.eaveOutline) / MM2_PER_M2 };
    if (r.downpipes?.length) {
      const c = roofDownpipeCatchment(r, res);
      row.downpipes = c.downpipes.map((d, i) => ({ label: `DP${i + 1}`, areaM2: d.area / MM2_PER_M2 }));
      if (c.undrained > 1) row.downpipes.push({ label: 'No downpipe', areaM2: c.undrained / MM2_PER_M2 });
    }
    rows.push(row);
    regions.push([{ outer: res.eaveOutline, holes: [] }]);
  }
  for (const ex of Object.values(m.extrusions)) {
    if (!ex.roofPlan || statusOf(ex) === 'demolition') continue;
    const fp = extrusionFootprint(m, ex);
    if (fp.length === 0) continue;
    const lean = ex.tilt && ex.tilt.angle ? Math.abs(Math.cos(ex.tilt.angle)) : 1;
    const areaM2 = (regionArea(fp) * lean) / MM2_PER_M2;
    rows.push({ id: ex.id, name: ex.name, areaM2 });
    if (lean === 1) regions.push(fp);
    else tiltedM2 += areaM2;
  }
  let union: MultiPoly = [];
  for (const r of regions) union = bool('union', union, r, [...union, ...r]);
  return { rows, totalM2: regionArea(union) / MM2_PER_M2 + tiltedM2 };
};

// ── Cut and fill ────────────────────────────────────────────────────────────

export interface CutFillRow {
  id: Id;
  name: string;
  /** Design (formation) level of the pad, mm. */
  levelMm: number;
  /** Plan area of the pad over existing ground (m²). */
  areaM2: number;
  cutM3: number;
  fillM3: number;
  /** Cut minus fill (m³): positive = surplus to remove from site. */
  netM3: number;
}

/** A linear function of plan position, f(p) = a x + b y + c. */
interface Lin {
  a: number;
  b: number;
  c: number;
}
const evalLin = (f: Lin, p: Vec2): number => f.a * p[0] + f.b * p[1] + f.c;

/** Sutherland-Hodgman clip of a ring to the half-plane f >= 0 (exact for area integrals). */
const clipHalf = (ring: Ring, f: Lin): Ring => {
  const out: Ring = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % n];
    const fp = evalLin(f, p);
    const fq = evalLin(f, q);
    if (fp >= 0) out.push(p);
    if ((fp >= 0) !== (fq >= 0)) {
      const t = fp / (fp - fq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
};

/** Signed integral of f over a ring (sign follows the ring's orientation). */
const integrate = (ring: Ring, f: Lin): number => {
  let A = 0;
  let Mx = 0;
  let My = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[(i + 1) % n];
    const cr = x0 * y1 - x1 * y0;
    A += cr;
    Mx += (x0 + x1) * cr;
    My += (y0 + y1) * cr;
  }
  return f.a * (Mx / 6) + f.b * (My / 6) + f.c * (A / 2);
};

/** The plane through a triangle as a function of plan position; null when degenerate. */
const planeOf = (t: readonly [Vec3, Vec3, Vec3]): Lin | null => {
  const [p, q, r] = t;
  const ux = q[0] - p[0];
  const uy = q[1] - p[1];
  const uz = q[2] - p[2];
  const vx = r[0] - p[0];
  const vy = r[1] - p[1];
  const vz = r[2] - p[2];
  const nz = ux * vy - uy * vx;
  if (Math.abs(nz) < 1e-12) return null;
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const a = -nx / nz;
  const b = -ny / nz;
  return { a, b, c: p[2] - a * p[0] - b * p[1] };
};

/**
 * Cut and fill (mm³) between triangles of an existing surface and a flat design
 * level `z0` over `pad`. Exact for a piecewise-planar surface: the pad is clipped
 * to each triangle, then split where the triangle's plane crosses `z0`, and the
 * height difference (linear on each piece) is integrated in closed form.
 */
export const cutFillMm3 = (
  tris: readonly (readonly [Vec3, Vec3, Vec3])[],
  pad: MultiPoly,
  z0: number,
): { cut: number; fill: number; area: number } => {
  let cut = 0;
  let fill = 0;
  let area = 0;
  // Work about a local origin: survey coordinates are large.
  let ox = Infinity;
  let oy = Infinity;
  let mx = -Infinity;
  let my = -Infinity;
  for (const piece of pad)
    for (const p of piece.outer) {
      ox = Math.min(ox, p[0]);
      oy = Math.min(oy, p[1]);
      mx = Math.max(mx, p[0]);
      my = Math.max(my, p[1]);
    }
  if (!Number.isFinite(ox)) return { cut: 0, fill: 0, area: 0 };
  const rings: { ring: Ring; sign: number }[] = [];
  for (const piece of pad) {
    const local = (r: Ring): Ring => r.map((p) => [p[0] - ox, p[1] - oy] as Vec2);
    const o = local(piece.outer);
    rings.push({ ring: o, sign: Math.sign(signedPolygonArea(o)) });
    for (const h of piece.holes) {
      const lh = local(h);
      rings.push({ ring: lh, sign: -Math.sign(signedPolygonArea(lh)) });
    }
  }
  const one: Lin = { a: 0, b: 0, c: 1 };
  for (const t of tris) {
    const minX = Math.min(t[0][0], t[1][0], t[2][0]);
    const maxX = Math.max(t[0][0], t[1][0], t[2][0]);
    const minY = Math.min(t[0][1], t[1][1], t[2][1]);
    const maxY = Math.max(t[0][1], t[1][1], t[2][1]);
    if (maxX < ox || minX > mx || maxY < oy || minY > my) continue;
    const lt = t.map((v) => [v[0] - ox, v[1] - oy, v[2]] as Vec3) as [Vec3, Vec3, Vec3];
    const plane = planeOf(lt);
    if (!plane) continue;
    // Edge half-planes, oriented so the triangle's inside is positive.
    const ccw = (lt[1][0] - lt[0][0]) * (lt[2][1] - lt[0][1]) - (lt[2][0] - lt[0][0]) * (lt[1][1] - lt[0][1]) > 0 ? 1 : -1;
    const edges: Lin[] = [0, 1, 2].map((i) => {
      const u = lt[i];
      const v = lt[(i + 1) % 3];
      const dx = (v[0] - u[0]) * ccw;
      const dy = (v[1] - u[1]) * ccw;
      return { a: -dy, b: dx, c: dy * u[0] - dx * u[1] };
    });
    const diff: Lin = { a: plane.a, b: plane.b, c: plane.c - z0 };
    const neg: Lin = { a: -diff.a, b: -diff.b, c: -diff.c };
    for (const { ring, sign } of rings) {
      let r = ring;
      for (const e of edges) {
        r = clipHalf(r, e);
        if (r.length < 3) break;
      }
      if (r.length < 3) continue;
      area += sign * integrate(r, one);
      const above = clipHalf(r, diff);
      if (above.length >= 3) cut += sign * integrate(above, diff);
      const below = clipHalf(r, neg);
      if (below.length >= 3) fill += sign * integrate(below, neg);
    }
  }
  return { cut: Math.max(0, cut), fill: Math.max(0, fill), area: Math.max(0, area) };
};

/** Base Z of a solid (its formation level as a pad), mm. */
const extrusionBaseZ = (m: SceneModel, ex: Extrusion): number =>
  (m.levels[ex.levelId ?? LEVEL_0_ID]?.elevation ?? 0) + (ex.baseOffset ?? 0);

/**
 * Cut and fill per pad against the existing terrain (every terrain whose
 * renovation status is existing). Pads: each ground-level solid with an explicit
 * surface class, at its base level, and each terrain region with a finished
 * level (demolished pads and regions of a demolished terrain are left out).
 * Overlapping pads resolve in the site painting order (slabs over regions, a
 * later region over an earlier one): each pad counts only the part no pad above
 * it covers, so the earth under an overlap is counted once and the column sums
 * are the site totals. Pads outside every existing terrain are left out.
 */
export const cutFillRows = (m: SceneModel): CutFillRow[] => {
  const tris = Object.values(m.terrains)
    .filter((t) => statusOf(t) === 'existing')
    .flatMap((t) => terrainBaseTriangles(t));
  if (tris.length === 0) return [];
  const rows: CutFillRow[] = [];
  const push = (id: Id, name: string, pad: MultiPoly, z0: number) => {
    const v = cutFillMm3(tris, pad, z0);
    if (v.area <= 0) return;
    const cutM3 = v.cut / MM3_PER_M3;
    const fillM3 = v.fill / MM3_PER_M3;
    rows.push({ id, name, levelMm: z0, areaM2: v.area / MM2_PER_M2, cutM3, fillM3, netM3: cutM3 - fillM3 });
  };
  // Pads in painting order, top first; rows keep the listing order (slabs, then regions).
  const pads: { id: Id; name: string; region: MultiPoly; z0: number }[] = [];
  const slabs = Object.values(m.extrusions)
    .filter((ex) => ex.surfaceClass && extrusionSiteClass(ex) !== null)
    .sort((a, b) => SLAB_PRECEDENCE.indexOf(a.surfaceClass!) - SLAB_PRECEDENCE.indexOf(b.surfaceClass!));
  for (const ex of slabs) pads.push({ id: ex.id, name: ex.name, region: extrusionFootprint(m, ex), z0: extrusionBaseZ(m, ex) });
  const regionPads: typeof pads = [];
  for (const t of liveTerrains(m)) {
    const regions = liveRegions(t).filter((r) => r.finishedLevel !== undefined && Number.isFinite(r.finishedLevel));
    for (let i = regions.length - 1; i >= 0; i--) {
      const r = regions[i];
      regionPads.push({ id: r.id, name: r.name ?? 'Region', region: [{ outer: r.outline, holes: [] }], z0: r.finishedLevel! });
    }
  }
  pads.push(...regionPads);
  const visible = new Map<Id, (typeof pads)[number]>();
  let covered: MultiPoly = [];
  for (const p of pads) {
    if (p.region.length === 0) continue;
    visible.set(p.id, { ...p, region: bool('difference', p.region, covered, []) });
    covered = bool('union', covered, p.region, covered);
  }
  const listed = [...slabs.map((ex) => ex.id), ...regionPads.map((p) => p.id).reverse()];
  for (const id of listed) {
    const p = visible.get(id);
    if (p && p.region.length > 0) push(p.id, p.name, p.region, p.z0);
  }
  return rows;
};
