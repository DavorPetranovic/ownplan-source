/**
 * Stair resolution (v78): seed in, drawn geometry out. `resolveStair` is the one
 * read path for plan symbology, picking, the plan cut, the section body and the
 * 3D parts. It derives everything from the record's SEED (`builder` + `params`)
 * on every call and stores nothing back, so a stair stays editable from its seed.
 *
 * The builder works in the stair frame; placement into world happens here, in
 * ONE expression. Keep its form: the plan symbology, metrics and plan break of
 * 'basic' are bit-identical to v77 only while this arithmetic stays exactly as
 * written (no matrix, no reordering). The body is one mesh per part since v79.
 *
 * No cache across calls: the store clones the model on every commit and tests
 * mutate records in place.
 */
import { LEVEL_0_ID, type Id, type Level, type SceneModel, type Stair, type StairParams } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { MeshData } from '../mesh/extrude';
import { stairBuilder } from './registry';
import type {
  ResolvedStair,
  StairDiagnostic,
  StairLocal,
  StairLocalMesh,
  StairMetrics,
  StairPartMesh,
  StairPlanBreak,
  StairSeedRead,
  StairSite,
} from './types';

/** The seed of a record as this build understands it. Never throws. */
export const readStairSeed = (s: Pick<Stair, 'builder' | 'params'>): StairSeedRead => {
  const builder = typeof s.builder === 'string' ? stairBuilder(s.builder) : undefined;
  if (!builder) return { status: 'unknown-builder' };
  let params: StairParams | null;
  try {
    params = builder.parse(s.params);
  } catch {
    params = null;
  }
  return params ? { status: 'ok', builder, params } : { status: 'unreadable-params', builder };
};

/**
 * The level a stair stands on: its own, else the ground level (a stair with no
 * storey, and one whose storey is gone). Null = neither exists. Every reader of
 * a stair's storey (site, arrival storey, plan role, break height) asks here,
 * so they cannot disagree about a stair whose stored level id dangles.
 */
export const stairHomeLevel = (m: Pick<SceneModel, 'levels'>, s: Pick<Stair, 'levelId'>): Level | null =>
  m.levels[s.levelId ?? LEVEL_0_ID] ?? m.levels[LEVEL_0_ID] ?? null;

/** The record fields that place a stair between its storeys (v80). */
export type StairHeightFields = Pick<Stair, 'levelId' | 'baseOffset' | 'topLinked' | 'topLevelId' | 'topOffset' | 'height'>;

const finiteOr = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** The lowest storey above `home` by elevation; null = none. */
const storeyAbove = (m: Pick<SceneModel, 'levels'>, home: Level): Level | null =>
  Object.values(m.levels)
    .filter((l) => l.elevation > home.elevation)
    .sort((a, b) => a.elevation - b.elevation)[0] ?? null;

/**
 * The storey a stair's top is linked to: `topLevelId` while that storey exists
 * and lies above the home storey (a storey moved below it since is ignored),
 * else the next storey above the home storey. Null = the top is not linked
 * (`topLinked: false`), or there is no such storey.
 */
export const stairTopLevel = (m: Pick<SceneModel, 'levels'>, s: StairHeightFields): Level | null => {
  if (s.topLinked === false) return null;
  const home = stairHomeLevel(m, s);
  const linked = s.topLevelId ? m.levels[s.topLevelId] : undefined;
  if (linked && (!home || linked.elevation > home.elevation)) return linked;
  return home ? storeyAbove(m, home) : null;
};

/**
 * What a builder may know about the storeys: the Z of the stair's foot (home
 * storey + base offset) and the stair height from there to its top (the linked
 * storey + top offset, else the stored `height`). `storeyRise` null = no height
 * known (unlinked with no `height`, or linked with no storey to link to and no
 * `height`): the builder uses its own default.
 */
export const stairSite = (m: Pick<SceneModel, 'levels'>, s: StairHeightFields): StairSite => {
  const home = stairHomeLevel(m, s);
  const baseZ = (home?.elevation ?? 0) + finiteOr(s.baseOffset, 0);
  const top = home ? stairTopLevel(m, s) : null;
  if (top) return { baseZ, storeyRise: top.elevation + finiteOr(s.topOffset, 0) - baseZ };
  const h = s.height;
  return { baseZ, storeyRise: typeof h === 'number' && Number.isFinite(h) && h > 0 ? h : null };
};

/**
 * The storey a stair arrives at: the storey its top is linked to (the level
 * `stairSite` measures the height to). An unlinked top arrives at the highest
 * storey above home that its top reaches (within 1 mm), so unlinking at the
 * same height keeps the stair on the plan above. Null = no home level, or no
 * storey reached.
 */
export const stairArrivalLevelId = (m: Pick<SceneModel, 'levels'>, s: StairHeightFields): Id | null => {
  const home = stairHomeLevel(m, s);
  if (!home) return null;
  if (s.topLinked !== false) return stairTopLevel(m, s)?.id ?? null;
  const { baseZ, storeyRise } = stairSite(m, s);
  if (storeyRise === null) return null;
  const topZ = baseZ + storeyRise;
  const reached = Object.values(m.levels)
    .filter((l) => l.elevation > home.elevation && l.elevation <= topZ + 1)
    .sort((a, b) => b.elevation - a.elevation)[0];
  return reached?.id ?? null;
};

/**
 * The riser heights of a stair as text, to `digits` decimals at most: the one
 * they all share, or the first and that of the others when the first differs.
 */
export const stairRiserHeights = (m: StairMetrics, digits: number): string[] => {
  const k = 10 ** digits;
  const heights = [m.pitch?.nosings[0][1] ?? m.riserHeight, m.riserHeight].map((v) => `${Math.round(v * k) / k}`);
  return [...new Set(heights)];
};

const PLACEHOLDER_MESSAGES: Record<string, string> = {
  'builder.unknown': 'This version does not have the stair builder this stair was made with.',
  'params.unreadable': "This version cannot read this stair's settings.",
  'builder.failed': 'The stair builder failed on these settings.',
};

/** Stair-frame stand-in for a seed this build cannot draw: a 1000 x 1000 box with its diagonals. */
const PLACEHOLDER_RING: Vec2[] = [[0, -500], [1000, -500], [1000, 500], [0, 500]];

/** Resolve a stair against a known site. Never throws; a seed it cannot draw gives a placeholder. */
export const resolveStairIn = (site: StairSite, s: Stair): ResolvedStair => {
  const cos = Math.cos(s.rotation), sin = Math.sin(s.rotation);
  const [px, py] = Array.isArray(s.position) ? s.position : [0, 0];
  const place = (q: Vec2): Vec2 => [px + q[0] * cos - q[1] * sin, py + q[0] * sin + q[1] * cos];
  const placeSegs = (segs: [Vec2, Vec2][]): [Vec2, Vec2][] => segs.map(([a, b]) => [place(a), place(b)]);
  const builderId = typeof s.builder === 'string' ? s.builder : '';

  const placeholder = (rule: string): ResolvedStair => {
    const ring = PLACEHOLDER_RING.map(place);
    return {
      source: 'placeholder',
      builder: builderId,
      plan: {
        outlines: [ring],
        treads: [],
        arrow: [
          [ring[0], ring[2]],
          [ring[1], ring[3]],
        ],
        footprint: [ring],
      },
      parts: () => [],
      meshes: () => [],
      planMeshes: () => [],
      planBreak: () => null,
      metrics: { risers: 0, rise: 0, riserHeight: 0, runLength: 0, baseZ: site.baseZ },
      diagnostics: [{ rule, message: PLACEHOLDER_MESSAGES[rule] ?? rule }],
    };
  };

  // BRANCH POINT for a later stage: a `cured` payload this build understands is
  // read HERE, before the seed. v78 ignores `s.cured` and always draws from the seed.
  const seed = readStairSeed(s);
  if (seed.status === 'unknown-builder') return placeholder('builder.unknown');
  if (seed.status === 'unreadable-params') return placeholder('params.unreadable');
  let local: StairLocal;
  try {
    local = seed.builder.resolve(seed.params, site);
  } catch {
    return placeholder('builder.failed');
  }

  const diagnostics: StairDiagnostic[] = [...(local.diagnostics ?? [])];
  let built: StairPartMesh[] | null = null;
  let builtMeshes: MeshData[] | null = null;
  let builtPlan: MeshData[] | null = null;
  /** A stair-frame mesh placed into world: the one expression the file header names. */
  const placeMesh = (lm: StairLocalMesh): MeshData => {
    const positions = new Float32Array(lm.positions.length);
    for (let i = 0; i + 2 < lm.positions.length; i += 3) {
      const lx = lm.positions[i];
      const ly = lm.positions[i + 1];
      const lz = lm.positions[i + 2];
      positions[i] = px + lx * cos - ly * sin;
      positions[i + 1] = py + lx * sin + ly * cos;
      positions[i + 2] = site.baseZ + lz;
    }
    return { positions, indices: new Uint32Array(lm.indices) };
  };
  const parts = (): StairPartMesh[] => {
    if (built) return built;
    try {
      built = local.body().map((lm) => {
        const mesh = placeMesh(lm);
        return lm.part ? { part: lm.part, mesh } : { mesh };
      });
    } catch {
      built = [];
      diagnostics.push({ rule: 'builder.failed', message: PLACEHOLDER_MESSAGES['builder.failed'] });
    }
    return built;
  };
  const meshes = (): MeshData[] => {
    if (!builtMeshes) builtMeshes = parts().map((p) => p.mesh);
    return builtMeshes;
  };
  return {
    source: 'seed',
    builder: builderId,
    plan: {
      outlines: local.plan.outlines.map((ring) => ring.map(place)),
      treads: placeSegs(local.plan.treads),
      arrow: placeSegs(local.plan.arrow),
      footprint: local.plan.footprint.map((ring) => ring.map(place)),
      ...(local.plan.walk ? { walk: local.plan.walk.map(place) } : {}),
      ...(local.plan.flightWidth !== undefined ? { flightWidth: local.plan.flightWidth } : {}),
    },
    parts,
    meshes,
    planMeshes() {
      if (builtPlan) return builtPlan;
      if (!local.planBody) return (builtPlan = meshes());
      try {
        builtPlan = local.planBody().map(placeMesh);
      } catch {
        builtPlan = meshes();
      }
      return builtPlan;
    },
    planBreak(cutZ: number): StairPlanBreak | null {
      let brk: StairPlanBreak | null;
      try {
        brk = local.breakAt(cutZ - site.baseZ);
      } catch {
        return null;
      }
      if (!brk) return null;
      return { line: [place(brk.line[0]), place(brk.line[1])], lower: brk.lower.map(place) };
    },
    metrics: { ...local.metrics, baseZ: site.baseZ },
    diagnostics,
  };
};

/** Resolve a stair in its model: `resolveStairIn(stairSite(m, s), s)`. Never throws. */
export const resolveStair = (m: Pick<SceneModel, 'levels'>, s: Stair): ResolvedStair => resolveStairIn(stairSite(m, s), s);
