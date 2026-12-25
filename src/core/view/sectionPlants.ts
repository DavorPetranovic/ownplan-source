/**
 * Plants and planting areas in sections and elevations.
 *
 * A plant is drawn as its side view (planting/plantElevation.ts) standing at
 * its place and depth: light lines, no fill. The building, the ground and the
 * crowns in front hide it; it hides other plants only, so the building reads
 * through the trees before it. A plant whose trunk the section line passes
 * through looks the same as one seen beyond.
 *
 * Of a plant that stands before the plane a section shows only what reaches
 * past it: no trunk, and the crown as wide as it is at the plane. Such a crown,
 * and one the plane cuts, stays out of the building: nothing of it is drawn
 * under a roof or floor the plane cuts. A plant that stands indoors itself
 * (plantShelter.ts) is not held back by the roof over it.
 *
 * A planting area shows only where the section line cuts it, as a low line at
 * the height its plants reach, when that is more than {@link AREA_MIN_HEIGHT}.
 * Its trees are left out: single trees are placed as plants.
 *
 * What hides a line is exact (lineCovers.ts): each triangle nearer than the
 * plant covers a run of the line, and the runs nothing covers are drawn. The
 * lines are kept while the plants, what stands before them and the plane stay
 * as they are. Pure: section frame (h, v), no three.js.
 */
import type { Id, Plant, PlantingArea, SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { cropSegment, planeH, planeW, type SectionCrop, type SectionPlane } from '../geometry/meshSection';
import { chainSegments } from '../geometry/chains';
import { paperDashArray } from '../appearance/lineType';
import { blendHexColors } from '../appearance/hatch';
import type { PlanPrintLayer } from '../export/planPrint';
import { isLayerHidden } from '../model';
import { groundReader, plantLevelZ, plantZ } from '../planting/ground';
import { areaRings } from '../planting/areas';
import { plantTrunk } from '../planting/plantBody';
import { crownBase, plantElevation, plantShape, type PlantElevation } from '../planting/plantElevation';
import { speciesOr } from '../planting/species';
import { isRenoHidden, renoStyle, statusOf, type RenoContext } from '../renovation';
import { isSealedTable } from '../deps/depsIndex';
import { freezeShared } from '../derived/cacheCare';
import { shelteredPlants } from './plantShelter';
import { occluderIndex, type OccluderIndex } from './sectionOccluders';
import { boxesMeet, boxInRings, boxOfPoints, pieceOf, ringCover, ringRuns, roofSides, triangleRun, uncovered, underRuns, type CoverBox, type RingCover, type Run } from './lineCovers';
import type { SectionScene } from './sectionScene';

type Seg = [Vec2, Vec2];

/** Ink of a plant in a section or elevation: lighter than the building beyond. */
export const PLANT_LINE = '#8b988a';
/** Its paper weight (mm); a beyond line is 0.18. */
export const PLANT_LINE_WEIGHT = 0.13;
/** Dash (paper mm) of a plant to remove, as in plan. */
export const PLANT_REMOVED_DASH: readonly number[] = [1.5, 1];
/** Planting no higher than this (mm) draws nothing. */
export const AREA_MIN_HEIGHT = 300;

/** The lines of one plant or planting area, in one look. */
export interface SectionPlantLines {
  id: Id;
  color: string;
  /** A renovation override's line type. */
  lineTypeId?: Id;
  /** To be removed, with no line type of its own. */
  dashed?: boolean;
  /** Seen through glass: drawn only by a view that looks through it. */
  behindGlass?: boolean;
  segments: Seg[];
}

/** A body hides a plant only when it is this much nearer (mm). */
const DEPTH_EPS = 1;
/** Segments of an outline that look up together what may hide them: one lobe, about. */
const STRETCH = 8;
/** A crown is left out when the plane meets less than this share of its width. */
const MIN_SLICE = 0.25;

/** What the drawing has in front of one plant: what the plane cuts, the crowns before it (nearest first), and the bodies beyond by depth. */
class Covers {
  private index: OccluderIndex | null = null;
  private seen = new Int32Array(0);
  private serial = 0;
  constructor(private scene: Pick<SectionScene, 'bodies'>) {}

  /** The visible runs of a→b at depth `w`, before every body (`clear`) and through the glass ones (`glass`). */
  visible(a: Vec2, b: Vec2, w: number, before: readonly RingCover[], under: ReturnType<typeof roofSides>): { clear: Run[]; glass: Run[] } {
    const solid: Run[] = [];
    const glass: Run[] = [];
    for (const c of before) if (ringRuns(c, a, b, solid)) return { clear: [], glass: [] };
    if (under.length) underRuns(under, a, b, solid);
    if (w > DEPTH_EPS && this.scene.bodies.length) {
      const X = (this.index ??= occluderIndex(this.scene));
      if (this.seen.length < X.tBody.length) this.seen = new Int32Array(X.tBody.length);
      const s = ++this.serial;
      const cell = (x: number, x0: number, size: number): number => Math.floor((x - x0) / size);
      const [h0, h1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
      const [v0, v1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
      const limit = w - DEPTH_EPS;
      for (let j = Math.max(0, cell(v0, X.v0, X.cv)); j <= Math.min(X.nv - 1, cell(v1, X.v0, X.cv)); j++)
        for (let i = Math.max(0, cell(h0, X.h0, X.ch)); i <= Math.min(X.nh - 1, cell(h1, X.h0, X.ch)); i++) {
          const c = j * X.nh + i;
          for (let n = X.start[c]; n < X.start[c + 1]; n++) {
            const t = X.items[n];
            if (this.seen[t] === s) continue;
            this.seen[t] = s;
            const k = t * 5;
            if (X.tb[k + 4] >= limit || h1 < X.tb[k] || h0 > X.tb[k + 1] || v1 < X.tb[k + 2] || v0 > X.tb[k + 3]) continue;
            const run = triangleRun(X, t, a, b, limit);
            if (!run) continue;
            const clear = this.scene.bodies[X.tBody[t]].clear;
            if (!clear && run[0] <= 0 && run[1] >= 1) return { clear: [], glass: [] };
            (clear ? glass : solid).push(run);
          }
        }
    }
    const open = uncovered(a, b, solid);
    if (glass.length === 0) return { clear: open, glass: [] };
    const clear = uncovered(a, b, [...solid, ...glass]);
    // Behind glass alone: the open runs less the clear ones.
    const behind = uncovered(a, b, [...solid, ...clear]);
    return { clear, glass: behind };
  }
}

/** The side view of a plant standing `before` mm in front of the plane, as far as it reaches past it: the crown alone, smaller all round its middle. */
const reachingPast = (p: Plant, before: number): PlantElevation => {
  const shape = plantShape(p);
  const off = before / (p.spread / 2);
  const across = Math.sqrt(Math.max(0, 1 - off * off));
  if (shape === 'tuft' || across < MIN_SLICE) return [];
  // A cone loses its point first; a crown on the ground stays on it.
  const up = shape === 'conical' ? 1 - off : across;
  const base = crownBase(p);
  const mid = p.form !== 'tree' ? 0 : shape === 'conical' ? base : (base + p.height) / 2;
  return [plantElevation(p)[0].map(([x, y]): Vec2 => [x * across, mid + (y - mid) * up])];
};

/** The height the plants of an area reach (mm), its trees left out: the middle of its blades or of its mix. */
export const plantingAreaHeight = (a: PlantingArea): number => {
  const mid = (r: readonly [number, number]): number => (r[0] + r[1]) / 2;
  if (a.kind !== 'plants') return a.height ? mid(a.height) : 0;
  let sum = 0;
  let total = 0;
  for (const e of a.mix ?? []) {
    const s = speciesOr(e.speciesId, 'plant');
    if (s.form === 'tree') continue;
    sum += e.weight * (e.height ? mid(e.height) : s.height[1]);
    total += e.weight;
  }
  return total > 0 ? sum / total : 0;
};

/** Step of the ground under an area's line (mm), and how far it may leave a straight line before it bends. */
const GROUND_STEP = 500;
const GROUND_TOL = 10;

/** The line of a planting area where the plane cuts it: at its height over the ground, down to the ground at both ends. */
const areaProfile = (a: PlantingArea, plane: SectionPlane, zAt: (p: Vec2) => number): Vec2[][] => {
  const height = plantingAreaHeight(a);
  if (!(height > AREA_MIN_HEIGHT)) return [];
  const at: number[] = [];
  for (const ring of areaRings(a))
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [p, q] = [ring[j], ring[i]];
      const [wp, wq] = [planeW(plane, p[0], p[1]), planeW(plane, q[0], q[1])];
      if (wp > 0 === wq > 0) continue;
      const t = wp / (wp - wq);
      at.push(planeH(plane, p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])));
    }
  at.sort((x, y) => x - y);
  const out: Vec2[][] = [];
  for (let i = 0; i + 1 < at.length; i += 2) {
    const [h0, h1] = [at[i], at[i + 1]];
    if (h1 - h0 < 100) continue;
    const n = Math.max(1, Math.ceil((h1 - h0) / GROUND_STEP));
    const ground = Array.from({ length: n + 1 }, (_, k): Vec2 => {
      const h = h0 + ((h1 - h0) * k) / n;
      return [h, zAt([plane.origin[0] + plane.h[0] * h, plane.origin[1] + plane.h[1] * h])];
    });
    const top = straightened(ground).map(([h, v]): Vec2 => [h, v + height]);
    out.push([ground[0], ...top, ground[n]]);
  }
  return out;
};

/** A profile without the points that lie on the line between the ones kept. */
const straightened = (pts: Vec2[]): Vec2[] => {
  const out = [pts[0]];
  let from = 0;
  for (let i = 2; i < pts.length; i++) {
    const [a, b] = [pts[from], pts[i]];
    const off = pts.slice(from + 1, i).some(([h, v]) => Math.abs(a[1] + ((h - a[0]) / (b[0] - a[0])) * (b[1] - a[1]) - v) > GROUND_TOL);
    if (off) out.push(pts[(from = i - 1)]);
  }
  out.push(pts[pts.length - 1]);
  return out;
};

/** Plant lines worked out and reused (tests, probes). */
export const sectionPlantStats = { runs: 0, reused: 0 };

interface PlantScene {
  bodies: SectionScene['bodies'];
  /** What the plane cuts: the filled regions, then the ground under a cut terrain. */
  cuts: Vec2[][][];
  /** How many of `cuts` are regions. */
  regions: number;
}

interface PlantOpts {
  hidden: Record<Id, boolean>;
  reno: RenoContext | null;
  elevation: boolean;
  crop?: SectionCrop;
  /** Work the lines out anew and keep nothing (the oracle of the cache tests). */
  fresh?: boolean;
  /** An elevation that hides what lies below its ground line: the earth, and how far in that line is read. Plants nearer stand on their own ground. */
  earth?: { rings: Vec2[][]; w: number };
}

interface Kept extends PlantScene {
  key: readonly unknown[];
  lines: SectionPlantLines[];
}

const sameNumbers = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};
const sameRings = (a: readonly Vec2[][], b: readonly Vec2[][]): boolean =>
  a === b || (a.length === b.length && a.every((r, i) => r === b[i] || (r.length === b[i].length && r.every((p, n) => p[0] === b[i][n][0] && p[1] === b[i][n][1]))));
/** The same shapes in front: an edit elsewhere builds many bodies anew that did not change. */
const sameScene = (a: PlantScene, b: PlantScene): boolean =>
  a.regions === b.regions &&
  a.bodies.length === b.bodies.length &&
  a.cuts.length === b.cuts.length &&
  a.bodies.every(({ body, clear }, i) => {
    const o = b.bodies[i];
    return !clear === !o.clear && (body === o.body || (sameNumbers(body.positions, o.body.positions) && sameNumbers(body.indices, o.body.indices)));
  }) &&
  a.cuts.every((r, i) => sameRings(r, b.cuts[i]));

/** The last drawings of a plant or planting area table the store has published (it is never written again): one per open section, about. */
const kept = new WeakMap<object, Kept[]>();
const KEPT = 8;

/**
 * The plants and planting areas a section draws, farthest first, cut to its
 * crop. `bodies` and `cuts` of the scene are what hides them, `jobs` all that
 * is drawn, on both sides of the plane; `ground` the filled rings of a cut terrain. The result is shared and read-only.
 */
export const sectionPlants = (
  model: SceneModel,
  plane: SectionPlane,
  scene: Pick<SectionScene, 'bodies' | 'cuts'> & { jobs: Parameters<typeof shelteredPlants>[4] },
  ground: () => Vec2[][],
  opts: PlantOpts,
): SectionPlantLines[] => {
  const plants = Object.values(model.plants ?? {}).filter((p) => !isLayerHidden(p.layerId, opts.hidden) && !isRenoHidden(p, opts.reno));
  const areas = opts.elevation ? [] : Object.values(model.plantingAreas ?? {}).filter((a) => !isLayerHidden(a.layerId, opts.hidden) && !isRenoHidden(a, opts.reno));
  if (plants.length + areas.length === 0) return [];
  const regions = scene.cuts.flatMap((c) => c.regions.map((r) => [r.outer, ...r.holes]));
  const front: PlantScene = { bodies: scene.bodies, cuts: [...regions, ...ground().map((r) => [r])], regions: regions.length };
  const reader = groundReader(model);
  const { reno } = opts;
  // What stands before the plane is in no body of the scene, so this is worked out each time and is part of the key.
  const indoors = opts.elevation ? new Set<Id>() : shelteredPlants(model, plants, plane, regions.map((r) => ({ box: boxOfPoints(r[0]) })), scene.jobs, reader);
  const key = [
    [...indoors].join('|'),
    model.plants,
    model.plantingAreas,
    model.levels,
    reno?.filter,
    reno?.styles,
    [...(reno?.hiddenIds ?? [])].sort().join('|'),
    JSON.stringify([plane, opts.crop, opts.elevation, Object.keys(opts.hidden).filter((k) => opts.hidden[k]).sort(), opts.earth ?? null]),
    ...reader.parts,
  ];
  const tables = [model.plants, model.plantingAreas].filter((t) => !!t);
  const home = !opts.fresh && tables.every(isSealedTable) && isSealedTable(model.levels) ? tables[0] : undefined;
  const list = home && kept.get(home);
  const hit = list?.find((k) => k.key.length === key.length && k.key.every((x, i) => x === key[i]) && sameScene(k, front));
  if (hit) {
    sectionPlantStats.reused++;
    return hit.lines;
  }
  sectionPlantStats.runs++;
  const lines = plantLines(model, plane, front, plants, areas, reader, indoors, opts);
  if (home) {
    freezeShared(lines);
    kept.set(home, [{ ...front, key, lines }, ...(list ?? [])].slice(0, KEPT));
  }
  return lines;
};

const plantLines = (
  model: SceneModel,
  plane: SectionPlane,
  front: PlantScene,
  plants: Plant[],
  areas: PlantingArea[],
  reader: ReturnType<typeof groundReader>,
  indoors: ReadonlySet<Id>,
  { reno, elevation, crop, earth }: PlantOpts,
): SectionPlantLines[] => {
  const cuts = front.cuts.filter((r) => r[0]?.length).map(ringCover);
  const soil = (earth?.rings ?? []).map((r) => ringCover([r]));
  const sides = roofSides(front.cuts.slice(0, front.regions).map((r) => r[0]));
  const frame: CoverBox = [crop?.h?.[0] ?? -Infinity, crop?.v?.[0] ?? -Infinity, crop?.h?.[1] ?? Infinity, crop?.v?.[1] ?? Infinity];
  const covers = new Covers(front);
  const out: SectionPlantLines[] = [];

  const draw = (el: Parameters<typeof statusOf>[0] & { id: Id }, runs: readonly (readonly Vec2[])[], w: number, box: CoverBox, nearer: readonly RingCover[], under: typeof sides): void => {
    const clear: Seg[] = [];
    const glass: Seg[] = [];
    const before = [...cuts.filter((c) => boxesMeet(c.box, box)), ...nearer, ...(earth && w >= earth.w ? soil.filter((c) => boxesMeet(c.box, box)) : [])];
    const add = (to: Seg[], s: Seg): void => {
      const c = crop ? cropSegment(s[0], s[1], crop) : s;
      if (c) to.push(c);
    };
    for (const run of runs)
      for (let from = 0; from + 1 < run.length; from += STRETCH) {
        const to = Math.min(run.length - 1, from + STRETCH);
        const at = boxOfPoints(run.slice(from, to + 1));
        const over: RingCover[] = [];
        let hidden = false;
        for (let k = 0; k < before.length && !hidden; k++) {
          const lies = boxInRings(before[k], at);
          if (lies === 'met') over.push(before[k]);
          hidden = lies === 'in';
        }
        if (hidden) continue;
        for (let i = from; i < to; i++) {
          const seen = covers.visible(run[i], run[i + 1], w, over, under);
          for (const r of seen.clear) add(clear, pieceOf(run[i], run[i + 1], r));
          for (const r of seen.glass) add(glass, pieceOf(run[i], run[i + 1], r));
        }
      }
    const style = renoStyle(statusOf(el), reno);
    const color = style?.color ?? PLANT_LINE;
    const look = style?.lineTypeId ? { lineTypeId: style.lineTypeId } : statusOf(el) === 'demolition' ? { dashed: true } : {};
    if (glass.length) out.push({ id: el.id, color: blendHexColors('#ffffff', color, 0.6), ...look, behindGlass: true, segments: glass });
    if (clear.length) out.push({ id: el.id, color, ...look, segments: clear });
  };

  // Seen from the other side, a plant shows its other hand.
  const hand = plane.h[0] > 1e-9 || (Math.abs(plane.h[0]) <= 1e-9 && plane.h[1] > 0) ? 1 : -1;
  const shown = plants
    .map((p) => ({ p, w: planeW(plane, p.position[0], p.position[1]) }))
    .filter(({ p, w }) => w > -p.spread / 2 && (plane.depth === undefined || w <= plane.depth))
    .sort((a, b) => b.w - a.w)
    .flatMap(({ p, w }) => {
      const h = planeH(plane, p.position[0], p.position[1]);
      const z = plantZ(model, p, reader);
      // An elevation looks from its plane at the building, with no rooms to keep clear: its trees are whole.
      const core = p.form === 'tree' ? plantTrunk(p) / 2 : p.form === 'grass' ? p.spread * 0.06 : 0;
      const past = elevation || w >= -core;
      const own = past ? plantElevation(p) : reachingPast(p, -w);
      if (own.length === 0) return [];
      // A leaning plant turns about its foot by as much as the lean shows from here.
      const angle = p.lean?.angle ?? 0;
      const dir = p.lean?.direction ?? 0;
      const up: Vec2 = [Math.sin(angle) * (Math.cos(dir) * plane.h[0] + Math.sin(dir) * plane.h[1]), Math.cos(angle)];
      const l = Math.hypot(up[0], up[1]) || 1;
      const across: Vec2 = [(hand * up[1]) / l, (-hand * up[0]) / l];
      const runs = own.map((run) => run.map(([x, y]): Vec2 => [h + x * across[0] + y * up[0], z + x * across[1] + y * up[1]]));
      const box: CoverBox = [Infinity, Infinity, -Infinity, -Infinity];
      for (const run of runs) boxOfPoints(run, box);
      // What the plane cuts over a crown at the plane keeps it out of the rooms, unless the plant itself stands indoors.
      const under = elevation || w > core || indoors.has(p.id) ? [] : sides.filter(([h0, v0, h1, v1]) => h0 < box[2] && h1 > box[0] && Math.max(v0, v1) > box[1]);
      return boxesMeet(box, frame) ? [{ p, w, runs, box, under }] : [];
    });
  // The crown covers the plants behind; a tuft has none, and one to remove or held back by a roof leaves what is behind in view.
  const held = (run: readonly Vec2[], under: typeof sides): boolean => {
    const at: Run[] = [];
    for (let i = 0; i + 1 < run.length && under.length && !at.length; i++) underRuns(under, run[i], run[i + 1], at);
    return at.length > 0;
  };
  const crowns = shown.map(({ p, runs, under }) => (p.form === 'grass' || statusOf(p) === 'demolition' || held(runs[0], under) ? null : ringCover([runs[0]])));
  shown.forEach(({ p, w, runs, box, under }, i) => {
    const nearer: RingCover[] = [];
    for (let k = shown.length - 1; k > i; k--) {
      const c = crowns[k];
      if (c && boxesMeet(c.box, box)) nearer.push(c);
    }
    draw(p, runs, w, box, nearer, under);
  });
  for (const a of areas) {
    const level = plantLevelZ(model, a.levelId);
    const runs = areaProfile(a, plane, (q) => reader(q[0], q[1]) ?? level);
    if (runs.length) draw(a, runs, 0, boxOfPoints(runs.flat()), [], []);
  }
  return out;
};

/** The plants of a section as print strokes, for the SVG, the PDF and the DXF: pieces that meet go out as one line, so a dash runs on along it. */
export const sectionPlantPrint = (m: Pick<SceneModel, 'lineTypes'>, plants: readonly SectionPlantLines[] | undefined, scale: number): PlanPrintLayer => ({
  fills: [],
  strokes: (plants ?? []).map(({ id, color, lineTypeId, dashed, segments }) => {
    const lt = lineTypeId ? m.lineTypes[lineTypeId] : undefined;
    return { id, segments, chains: chainSegments(segments), color, weight: PLANT_LINE_WEIGHT, dash: lt ? paperDashArray(lt, scale) : dashed ? [...PLANT_REMOVED_DASH] : null };
  }),
  texts: [],
});
