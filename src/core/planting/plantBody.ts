/**
 * What a plant looks like without a picture: its simple body, its plan symbol
 * and its bounds, all from height, spread, trunk and lean. Plans, sections,
 * elevations, the IFC file and picking read these; a 3D view may draw a richer
 * picture in place of the body.
 */
import type { Plant, PlanSymbolItem } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { Vec3 } from '../geometry/vec3';
import type { MeshData } from '../mesh/extrude';
import { planSymbolPaths, type SymbolPaths } from '../objectTypes/planSymbol';
import { CROWN_PLAN_FILL, UPPER_TIER, crownTiers, octagon } from './crown';

/** The trunk's diameter (mm); 0 for a plant drawn without one. */
export const plantTrunk = (p: Pick<Plant, 'form' | 'height' | 'trunkDiameter'>): number =>
  p.form === 'tree' ? p.trunkDiameter ?? Math.max(60, Math.round(p.height / 40)) : 0;

/** The frame of a plant: turned by `rotation`, leaned about its ground point, standing at (x, y, z). */
const placer = (p: Plant, z: number): ((x: number, y: number, h: number) => Vec3) => {
  const c = Math.cos(p.rotation ?? 0);
  const s = Math.sin(p.rotation ?? 0);
  const angle = p.lean?.angle ?? 0;
  const ux = Math.cos(p.lean?.direction ?? 0);
  const uy = Math.sin(p.lean?.direction ?? 0);
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  return (x, y, h) => {
    const wx = x * c - y * s;
    const wy = x * s + y * c;
    // Along the lean direction the plan coordinate and the height turn together.
    const d = wx * ux + wy * uy;
    const shift = d * ca + h * sa - d;
    return [p.position[0] + wx + shift * ux, p.position[1] + wy + shift * uy, z + h * ca - d * sa];
  };
};

/** A closed body stacked from rings of equal point count (counter-clockwise, rising), with flat faces. */
const stack = (rings: { ring: Vec2[]; h: number }[], at: (x: number, y: number, h: number) => Vec3): MeshData => {
  const positions: number[] = [];
  const indices: number[] = [];
  const face = (pts: Vec3[]): void => {
    const base = positions.length / 3;
    for (const q of pts) positions.push(q[0], q[1], q[2]);
    for (let i = 1; i + 1 < pts.length; i++) indices.push(base, base + i, base + i + 1);
  };
  const placed = rings.map(({ ring, h }) => ring.map(([x, y]) => at(x, y, h)));
  face([...placed[0]].reverse());
  for (let k = 0; k + 1 < placed.length; k++) {
    const [lo, hi] = [placed[k], placed[k + 1]];
    for (let i = 0; i < lo.length; i++) {
      const j = (i + 1) % lo.length;
      face([lo[i], lo[j], hi[j], hi[i]]);
    }
  }
  face(placed[placed.length - 1]);
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
};

export interface PlantBodyPart {
  part: 'trunk' | 'crown';
  mesh: MeshData;
}

const bodyMemo = new WeakMap<Plant, { z: number; parts: PlantBodyPart[] }>();

/**
 * The body of a plant standing at height `z`, by part: trunk and crown for a
 * tree, the crown alone for the rest. Kept per record object, so an unchanged
 * plant keeps its meshes. Shared and read-only.
 */
export const plantBodyParts = (p: Plant, z: number): PlantBodyPart[] => {
  const hit = bodyMemo.get(p);
  if (hit && hit.z === z) return hit.parts;
  const at = placer(p, z);
  const r = p.spread / 2;
  const parts: PlantBodyPart[] = [];
  if (p.form === 'tree') {
    const { clear, split } = crownTiers(p.height);
    const t = plantTrunk(p) / 2;
    const square: Vec2[] = [[-t, -t], [t, -t], [t, t], [-t, t]];
    parts.push({ part: 'trunk', mesh: stack([{ ring: square, h: 0 }, { ring: square, h: clear }], at) });
    const low = octagon(r);
    const up = octagon(r * UPPER_TIER);
    parts.push({ part: 'crown', mesh: stack([{ ring: low, h: clear }, { ring: low, h: split }, { ring: up, h: split }, { ring: up, h: p.height }], at) });
  } else {
    const ring = octagon(r);
    parts.push({ part: 'crown', mesh: stack([{ ring, h: 0 }, { ring, h: p.height }], at) });
  }
  bodyMemo.set(p, { z, parts });
  return parts;
};

/** The meshes of {@link plantBodyParts}. */
export const plantBody = (p: Plant, z: number): MeshData[] => plantBodyParts(p, z).map((b) => b.mesh);

/** A box round the whole plant: its crown radius, its lean, ground to top. */
export const plantBounds = (p: Plant, z: number): { min: Vec3; max: Vec3 } => {
  const r = p.spread / 2;
  const angle = p.lean?.angle ?? 0;
  const top = Math.abs(p.height * Math.sin(angle));
  const tip: Vec2 = [top * Math.cos(p.lean?.direction ?? 0), top * Math.sin(p.lean?.direction ?? 0)];
  const [x, y] = p.position;
  const dip = p.lean ? r * Math.abs(Math.sin(angle)) : 0;
  return {
    min: [x - r + Math.min(0, tip[0]), y - r + Math.min(0, tip[1]), z - dip],
    max: [x + r + Math.max(0, tip[0]), y + r + Math.max(0, tip[1]), z + p.height + dip],
  };
};

/** What a plant's symbol says: kept, coming down, new, or a low plant. */
export type PlantSymbolState = 'retain' | 'remove' | 'proposed';

export const plantSymbolState = (p: Pick<Plant, 'renovation'>): PlantSymbolState =>
  p.renovation === 'demolition' ? 'remove' : p.renovation === 'proposed' ? 'proposed' : 'retain';

const DEG = 180 / Math.PI;

/** Points along each lobe of a scalloped outline. */
const LOBE_STEPS = 8;

/** A filled outline of `n` lobes reaching radius `r`, the first at `turn` radians; each lobe ends where the next begins. */
const scallops = (r: number, n: number, turn: number, fill: { fill?: string }): PlanSymbolItem => {
  const step = Math.PI / n;
  const rl = r * Math.sin(step) * 1.15;
  const rc = r - rl;
  const half = Math.PI / 2 + step - Math.acos((rc * Math.sin(step)) / rl);
  const points: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const t = 2 * step * i + turn;
    for (let k = 0; k < LOBE_STEPS; k++) {
      const a = t - half + (2 * half * k) / LOBE_STEPS;
      points.push([rc * Math.cos(t) + rl * Math.cos(a), rc * Math.sin(t) + rl * Math.sin(a)]);
    }
  }
  return { kind: 'line', points, closed: true, ...fill };
};

/** Strokes from `a` to `b` (shares of `r`) at `n` even directions. */
const rays = (r: number, n: number, turn: number, a: number, b: number): PlanSymbolItem[] =>
  Array.from({ length: n }, (_, i) => {
    const t = ((360 * i) / n + turn) / DEG;
    return { kind: 'line', points: [[r * a * Math.cos(t), r * a * Math.sin(t)], [r * b * Math.cos(t), r * b * Math.sin(t)]] } as PlanSymbolItem;
  });

const symbolItems = (p: Plant): PlanSymbolItem[] => {
  const fill = p.planFill === 'none' ? {} : { fill: CROWN_PLAN_FILL };
  const r = p.spread / 2;
  const turn = (p.rotation ?? 0) * DEG;
  const state = plantSymbolState(p);
  const tree = p.form === 'tree';
  const trunk = Math.max(plantTrunk(p) / 2, p.spread / 50);
  const O: Vec2 = [0, 0];
  if (state === 'remove') {
    const k = r * Math.SQRT1_2;
    return [
      { kind: 'circle', center: O, radius: r, dashed: true },
      ...(tree ? [{ kind: 'circle', center: O, radius: trunk } as PlanSymbolItem] : []),
      { kind: 'line', points: [[-k, -k], [k, k]] },
      { kind: 'line', points: [[-k, k], [k, -k]] },
    ];
  }
  if (tree && state === 'retain')
    return [
      { kind: 'circle', center: O, radius: r, ...fill },
      { kind: 'circle', center: O, radius: trunk },
      { kind: 'line', points: [[-r * 0.25, 0], [r * 0.25, 0]] },
      { kind: 'line', points: [[0, -r * 0.25], [0, r * 0.25]] },
    ];
  if (p.form === 'grass') return [{ kind: 'circle', center: O, radius: r * 0.45, ...fill }, ...rays(r, 12, turn, 0.2, 1)];
  const lobes = tree ? 10 : p.form === 'shrub' ? 7 : 5;
  return [
    scallops(r, lobes, p.rotation ?? 0, fill),
    ...(tree ? [{ kind: 'circle', center: O, radius: trunk, fill: '#1e293b' } as PlanSymbolItem] : []),
  ];
};

const symbolMemo = new WeakMap<Plant, SymbolPaths>();

/**
 * The plan symbol of a plant in world mm, by status and form: a tree to
 * retain is a filled circle with its trunk and a centre cross, one to remove a
 * dashed circle crossed out, a proposed one scalloped with a solid trunk;
 * shrubs and smaller plants are scalloped, grasses a tuft of strokes. The
 * outline turns with the plant, the crosses stay upright. `planFill: 'none'`
 * leaves the crown unfilled. Kept per record.
 */
export const plantSymbol = (p: Plant): SymbolPaths => {
  const hit = symbolMemo.get(p);
  if (hit) return hit;
  const out = planSymbolPaths({ items: symbolItems(p) }, { position: p.position, rotation: 0 });
  symbolMemo.set(p, out);
  return out;
};
