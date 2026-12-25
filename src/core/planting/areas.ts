/**
 * Planting areas (v124): what each kind starts with, and the outline as the
 * pick and the edits read it. An area has one outer ring and its holes; every
 * edit names a ring by its place in {@link areaRings} (0 the outer ring).
 */
import type { PlantingArea, PlantingAreaKind, PlantingMix } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { blendHexColors } from '../appearance/hatch';
import { pointInPolygon } from '../geometry/pointInPolygon';
import { signedPolygonArea } from '../geometry/polygon';
import { plantingAreaM2 } from './scatter';

export const PLANTING_KIND_LABEL: Record<PlantingAreaKind, string> = { lawn: 'Lawn', meadow: 'Meadow', plants: 'Plants' };

/** The fields of an area that say what grows there. */
export type PlantingRecipe = Pick<
  PlantingArea,
  'mix' | 'density' | 'cover' | 'height' | 'flowers' | 'seedHeads' | 'dryness' | 'mow' | 'edgeSoftness' | 'edgeDropoff' | 'barePatches' | 'leafLitter' | 'ground'
>;

/** The recipe a new area of `kind` starts with. */
export const plantingRecipe = (kind: PlantingAreaKind): PlantingRecipe => {
  if (kind === 'lawn') return { cover: 1, height: [30, 50], ground: 'grass' };
  if (kind === 'meadow') return { cover: 0.8, height: [300, 700], flowers: 0.15, seedHeads: 0.3, dryness: 0.15, edgeSoftness: 300, ground: 'grass' };
  return {
    mix: [
      { speciesId: 'generic-plant', weight: 2, clump: 0.5 },
      { speciesId: 'generic-grass', weight: 1, clump: 0.5 },
    ],
    density: 4,
    ground: 'bed',
  };
};

const RECIPE_KEYS: readonly (keyof PlantingRecipe)[] = [
  'mix', 'density', 'cover', 'height', 'flowers', 'seedHeads', 'dryness', 'mow', 'edgeSoftness', 'edgeDropoff', 'barePatches', 'leafLitter', 'ground',
];

/** `area` turned into another kind: that kind's recipe, with the species list kept when there is one. */
export const withPlantingKind = (area: PlantingArea, kind: PlantingAreaKind): PlantingArea => {
  if (area.kind === kind) return area;
  const next = { ...area };
  for (const k of RECIPE_KEYS) delete next[k];
  Object.assign(next, plantingRecipe(kind), { kind });
  if (kind === 'plants' && area.mix?.length) Object.assign(next, { mix: area.mix, density: area.density ?? next.density });
  return next;
};

/** The outer ring, then the holes. */
export const areaRings = (a: Pick<PlantingArea, 'boundary' | 'holes'>): Vec2[][] => [a.boundary, ...(a.holes ?? [])];

const wound = (ring: Vec2[], ccw: boolean): Vec2[] => (signedPolygonArea(ring) > 0 === ccw ? ring : [...ring].reverse());

/** `area` with other rings (0 the outer one), each wound as stored. A new record. */
export const withAreaRings = (area: PlantingArea, rings: readonly Vec2[][]): PlantingArea => {
  const holes = rings.slice(1).filter((r) => r.length >= 3).map((r) => wound(r, false));
  const next = { ...area, boundary: wound(rings[0], true) };
  if (holes.length) next.holes = holes;
  else delete next.holes;
  return next;
};

/** The outline through a plan move; a mirror turns the rings back to their winding and the stripes to the mirrored direction. */
export const movedPlantingArea = (area: PlantingArea, move: (p: Vec2) => Vec2, heading: (theta: number) => number = (t) => t): PlantingArea => ({
  ...withAreaRings(area, areaRings(area).map((r) => r.map(move))),
  ...(area.mow ? { mow: { ...area.mow, angle: heading(area.mow.angle) } } : {}),
});

export const insidePlantingArea = (a: Pick<PlantingArea, 'boundary' | 'holes'>, p: Vec2): boolean =>
  pointInPolygon(p, a.boundary) && !(a.holes ?? []).some((h) => pointInPolygon(p, h));

export interface PlantingAreaHit {
  /** Distance to the outline when it is within the pick radius. */
  line: number | null;
  ring: number;
  edge: number;
  /** A corner under the cursor, with its distance. */
  vertex: number | null;
  vertexDist: number;
  inside: boolean;
}

/** How the cursor meets an area in plan; null clear of it. */
export const plantingAreaHit = (a: PlantingArea, p: Vec2, radius: number): PlantingAreaHit | null => {
  const hit: PlantingAreaHit = { line: null, ring: 0, edge: 0, vertex: null, vertexDist: radius, inside: insidePlantingArea(a, p) };
  areaRings(a).forEach((ring, r) => {
    for (let i = 0; i < ring.length; i++) {
      const [x, y] = ring[i];
      const [x2, y2] = ring[(i + 1) % ring.length];
      const dx = x2 - x;
      const dy = y2 - y;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.min(1, Math.max(0, ((p[0] - x) * dx + (p[1] - y) * dy) / l2)) : 0;
      const d = Math.hypot(p[0] - x - dx * t, p[1] - y - dy * t);
      if (d > radius || (hit.line !== null && d >= hit.line)) continue;
      Object.assign(hit, { line: d, ring: r, edge: i, vertex: null, vertexDist: radius });
      const ends: [number, number][] = [
        [i, Math.hypot(p[0] - x, p[1] - y)],
        [(i + 1) % ring.length, Math.hypot(p[0] - x2, p[1] - y2)],
      ];
      for (const [k, dv] of ends) if (dv <= hit.vertexDist) Object.assign(hit, { vertex: k, vertexDist: dv });
    }
  });
  return hit.line !== null || hit.inside ? hit : null;
};

const SKIN: Record<PlantingAreaKind, string> = { lawn: '#718f47', meadow: '#8a9151', plants: '#6b7a48' };
const BED = '#6d5946';
const DRY = '#b7a569';
const LITTER = '#8a6a45';

/** The colour of the ground skin in a 3D view that draws no single blades. */
export const plantingSkinColor = (a: Pick<PlantingArea, 'kind' | 'ground' | 'dryness' | 'leafLitter'>): string => {
  const base = a.ground === 'bed' ? BED : SKIN[a.kind];
  const dry = a.ground === 'bed' ? base : blendHexColors(base, DRY, (a.dryness ?? 0) * 0.8);
  return blendHexColors(dry, LITTER, (a.leafLitter ?? 0) * 0.5);
};

/** The distance from a point to the nearest of `rings` (mm). */
export const toOutline = (rings: readonly Vec2[][], x: number, y: number): number => {
  let best = Infinity;
  for (const r of rings)
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [ax, ay] = r[j];
      const dx = r[i][0] - ax;
      const dy = r[i][1] - ay;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
    }
  return best;
};

/** About how many points of an area {@link plantedShare} looks at, and the most rows it walks. */
const SHARE_POINTS = 1500;
const SHARE_ROWS = 2000;
const shares = new WeakMap<PlantingArea, number>();

/**
 * The share of its plants an area keeps beside its soft edge (0..1): the scatter
 * keeps a plant at distance d from the outline with the chance d / edgeSoftness.
 * Read on a grid of points inside the outline, and kept until the record changes.
 */
export const plantedShare = (a: PlantingArea): number => {
  const soft = a.edgeSoftness ?? 0;
  if (!(soft > 0)) return 1;
  const hit = shares.get(a);
  if (hit !== undefined) return hit;
  const rings = areaRings(a);
  const ys = a.boundary.map((p) => p[1]);
  const low = ys.reduce((n, y) => Math.min(n, y), Infinity);
  const high = ys.reduce((n, y) => Math.max(n, y), -Infinity);
  const step = Math.max(Math.sqrt((plantingAreaM2(a) * 1e6) / SHARE_POINTS), (high - low) / SHARE_ROWS, 1);
  const rows = Math.max(1, Math.round((high - low) / step));
  let sum = 0;
  let length = 0;
  for (let k = 0; k < rows; k++) {
    const y = low + ((k + 0.5) * (high - low)) / rows;
    const xs: number[] = [];
    for (const r of rings)
      for (let i = 0, j = r.length - 1; i < r.length; j = i++)
        if (r[i][1] > y !== r[j][1] > y) xs.push(r[i][0] + ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]));
    xs.sort((p, q) => p - q);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const wide = xs[i + 1] - xs[i];
      const n = Math.max(1, Math.round(wide / step));
      for (let q = 0; q < n; q++) sum += (Math.min(1, toOutline(rings, xs[i] + ((q + 0.5) * wide) / n, y) / soft) * wide) / n;
      length += wide;
    }
  }
  const out = length > 0 ? sum / length : 1;
  shares.set(a, out);
  return out;
};

/** Estimated number of plants per entry of the mix, from the recipe (area, density, shares, bare patches, soft edge). */
export const plantCounts = (a: PlantingArea): { mix: PlantingMix; count: number }[] => {
  const mix = (a.mix ?? []).filter((e) => e.weight > 0);
  const total = mix.reduce((n, e) => n + e.weight, 0);
  if (!(total > 0)) return [];
  const plants = (a.density ?? 0) * plantingAreaM2(a) * (1 - Math.min(1, a.barePatches ?? 0)) * plantedShare(a);
  return mix.map((e) => ({ mix: e, count: Math.round((plants * e.weight) / total) }));
};
