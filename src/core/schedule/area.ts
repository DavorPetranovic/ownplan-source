/**
 * Area / GFA schedule engine (P9-T1). Computes Gross Floor Area (per level +
 * total), site area, site coverage, and landscaped area **live** from the
 * model's faces + levels — so a changed wall updates the totals (the parametric
 * ethos). Pure + unit-tested; the schedule table (P9-T2) renders these rows.
 */
import { type AreaClass, type Extrusion, type SceneModel, type Id } from '../types';
import { extrusionAreaMm2 } from '../annotation/measure';
import { signedPolygonArea } from '../geometry/polygon';
import { buildExtrusionMesh } from '../mesh/extrude';
import { LEVEL_0_ID } from '../types';
import { siteSurfaceAreas, siteTerrain } from './surfaces';
import { extrusionAreaCached } from '../derived/extrusionArea';

const MM2_PER_M2 = 1e6;

export interface ScheduleRow {
  label: string;
  areaM2: number;
}

/** Effective statutory class of a solid (v65; absent = 'living'). */
export const extrusionAreaClass = (ex: Extrusion): AreaClass => ex.areaClass ?? 'living';

/** Classes that count toward GFA/FSR. Garage/porch/outdoor/other are real
 *  built volume but excluded per the usual NSW LEP GFA definition. */
const GFA_CLASSES: ReadonlySet<AreaClass> = new Set<AreaClass>(['living']);

const countsTowardGfa = (ex: Extrusion): boolean => GFA_CLASSES.has(extrusionAreaClass(ex));

/** A solid's net floor area (mm²): `extrusionAreaMm2`, or a table of it computed once. */
type AreaOf = (ex: Extrusion) => number;

const areaOfModel = (m: SceneModel): AreaOf => (ex) => extrusionAreaMm2(m, ex.id);

/**
 * `extrusionAreaMm2` for every GFA-countable solid, computed once. One schedule
 * reads each area twice (its level's row and the total); on a large model each
 * area costs a stairwell test, so the table halves the schedule's time. Built
 * per call and dropped after it, so it never outlives the model it was read from.
 */
const gfaAreaTable = (m: SceneModel): AreaOf => {
  const table = new Map<Id, number>();
  for (const ex of Object.values(m.extrusions)) if (countsTowardGfa(ex)) table.set(ex.id, extrusionAreaCached(m, ex.id));
  return (ex) => table.get(ex.id) ?? extrusionAreaMm2(m, ex.id);
};

/** GFA-countable floor area (m² × 1e6) of every solid assigned to a level. */
const levelAreaMm2 = (m: SceneModel, levelId: Id, areaOf: AreaOf): number => {
  let a = 0;
  for (const ex of Object.values(m.extrusions)) {
    if (!countsTowardGfa(ex)) continue;
    if ((ex.levelId ?? LEVEL_0_ID) === levelId) a += areaOf(ex);
  }
  return a;
};

const gfaRows = (m: SceneModel, areaOf: AreaOf): ScheduleRow[] =>
  Object.values(m.levels)
    .sort((a, b) => a.elevation - b.elevation || a.id.localeCompare(b.id))
    .map((l) => ({ label: l.name, areaM2: levelAreaMm2(m, l.id, areaOf) / MM2_PER_M2 }));

const totalGfa = (m: SceneModel, areaOf: AreaOf): number =>
  Object.values(m.extrusions)
    .filter(countsTowardGfa)
    .reduce((sum, ex) => sum + areaOf(ex), 0) / MM2_PER_M2;

/** GFA per level (m²), ordered ground → up. */
export const gfaScheduleRows = (m: SceneModel): ScheduleRow[] => gfaRows(m, areaOfModel(m));

/** Total Gross Floor Area across all levels (m²) — GFA-countable classes only
 *  (absent `areaClass` = 'living' = counted, so pre-v65 models are unchanged). */
export const totalGfaM2 = (m: SceneModel): number => totalGfa(m, areaOfModel(m));

/** Label solids group under for per-dwelling quantities (v68). */
export const UNASSIGNED_BUILDING = 'Unassigned';

/**
 * GFA (m²) per building label, GFA-countable classes only (v68 — the
 * multi-dwelling quantity SEPP Housing's secondary ≤ 60 m² check reads).
 * Untagged solids group under {@link UNASSIGNED_BUILDING}; a single-dwelling
 * model therefore reports one bucket and nothing changes.
 */
export const gfaByBuildingM2 = (m: SceneModel): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const ex of Object.values(m.extrusions)) {
    if (!countsTowardGfa(ex)) continue;
    const key = ex.building?.trim() || UNASSIGNED_BUILDING;
    out[key] = (out[key] ?? 0) + extrusionAreaMm2(m, ex.id) / MM2_PER_M2;
  }
  return out;
};

/** Footprint area (m²) per statutory class, all levels. Only present classes appear. */
export const areaByClassM2 = (m: SceneModel): Partial<Record<AreaClass, number>> => {
  const out: Partial<Record<AreaClass, number>> = {};
  for (const ex of Object.values(m.extrusions)) {
    const cls = extrusionAreaClass(ex);
    out[cls] = (out[cls] ?? 0) + extrusionAreaMm2(m, ex.id) / MM2_PER_M2;
  }
  return out;
};

/** Site area (m²): the largest live terrain's boundary footprint, else 0 (`siteTerrain`). */
export const siteAreaM2 = (m: SceneModel): number => {
  const t = siteTerrain(m);
  if (!t) return 0;
  return Math.abs(signedPolygonArea(t.boundary.map((p) => [p[0], p[1]] as [number, number]))) / MM2_PER_M2;
};

/** All-classes floor area (m² × 1e6) on a level — coverage counts garages etc.
 *  A solid classed as a site surface other than a building (a driveway slab,
 *  a pool) does not cover the site (v88). */
const levelFootprintMm2 = (m: SceneModel, levelId: Id): number => {
  let a = 0;
  for (const ex of Object.values(m.extrusions)) {
    if (ex.surfaceClass && ex.surfaceClass !== 'building') continue;
    if ((ex.levelId ?? LEVEL_0_ID) === levelId) a += extrusionAreaMm2(m, ex.id);
  }
  return a;
};

/** Ground-floor building footprint (m²): level-0 solids' net area, ALL area
 *  classes — a garage is excluded from GFA but absolutely covers the site. */
export const footprintM2 = (m: SceneModel): number => levelFootprintMm2(m, LEVEL_0_ID) / MM2_PER_M2;

/**
 * Site coverage (%): the building footprint of the site split / site area (0
 * when no site). It reads the same source as the landscaped and impervious rows
 * (`siteSurfaceAreas`): ground-level building solids unioned, roof planes left
 * out, clipped to the site, so coverage, landscaped and the other classes add
 * up to 100 %.
 */
export const siteCoveragePct = (m: SceneModel): number => {
  const s = siteSurfaceAreas(m);
  return s.siteM2 > 0 ? (s.byClassM2.building / s.siteM2) * 100 : 0;
};

/**
 * Landscaped area (m²): landscaped and deep soil surfaces plus the open site,
 * each piece counted once (v88; `core/schedule/surfaces.ts`). Paving,
 * driveways, pools and building footprints are not landscaped.
 */
export const landscapedAreaM2 = (m: SceneModel): number => siteSurfaceAreas(m).landscapedM2;

/**
 * Highest built point (mm RL) across extrusions + walls — the quantity the
 * 9.5 m height-of-buildings check measures against ground level (v67; the
 * reproduction loop's roof finding said "height checks have nothing to
 * measure"). Tilted solids use their true mesh extent (the lean can raise
 * the top); revolves/sweeps/lofts are not yet counted (rarely the ridge).
 */
export const maxBuiltRLMm = (m: SceneModel): number => {
  let top = 0;
  for (const ex of Object.values(m.extrusions)) {
    if (ex.tilt && ex.tilt.angle !== 0) {
      const mesh = buildExtrusionMesh(m, ex);
      if (mesh) {
        for (let i = 2; i < mesh.positions.length; i += 3) top = Math.max(top, mesh.positions[i]);
      }
      continue;
    }
    const level = m.levels[ex.levelId ?? LEVEL_0_ID];
    top = Math.max(top, (level?.elevation ?? 0) + (ex.baseOffset ?? 0) + ex.height);
  }
  for (const w of Object.values(m.walls)) {
    const level = m.levels[w.levelId ?? LEVEL_0_ID];
    top = Math.max(top, (level?.elevation ?? 0) + (w.baseOffset ?? 0) + (w.height ?? 0));
  }
  return top;
};

/** The DA summary schedule: GFA per level + totals + coverage + site surfaces (v88). */
export const daScheduleRows = (m: SceneModel): ScheduleRow[] => {
  // Each solid's area once for both the level rows and the total (same sums, same order).
  const areaOf = gfaAreaTable(m);
  const rows = gfaRows(m, areaOf);
  rows.push({ label: 'Total GFA', areaM2: totalGfa(m, areaOf) });
  const site = siteAreaM2(m);
  if (site > 0) {
    const s = siteSurfaceAreas(m);
    const pct = (a: number): number => (a / site) * 100;
    rows.push({ label: 'Site area', areaM2: site });
    rows.push({ label: 'Site coverage %', areaM2: s.siteM2 > 0 ? (s.byClassM2.building / s.siteM2) * 100 : 0 });
    rows.push({ label: 'Landscaped', areaM2: s.landscapedM2 });
    rows.push({ label: 'Landscaped %', areaM2: pct(s.landscapedM2) });
    rows.push({ label: 'Deep soil', areaM2: s.deepSoilM2 });
    rows.push({ label: 'Deep soil %', areaM2: pct(s.deepSoilM2) });
    rows.push({ label: 'Impervious', areaM2: s.imperviousM2 });
    rows.push({ label: 'Impervious %', areaM2: pct(s.imperviousM2) });
  }
  return rows;
};
