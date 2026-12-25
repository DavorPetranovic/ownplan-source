/**
 * A lamp without its light: its symbol in plan, its outline and the hit test
 * under the cursor, its small body for 3D and IFC, and its name.
 */
import type { Lamp, LampKind, PlanSymbolItem } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { Vec3 } from '../geometry/vec3';
import type { MeshData } from '../mesh/extrude';
import { planSymbolPaths, type SymbolPaths } from '../objectTypes/planSymbol';
import { lampAim, lampLength } from './light';

export const LAMP_KIND_LABEL: Record<LampKind, string> = { point: 'Point lamp', spot: 'Spot lamp', line: 'Line lamp' };

/** Radius of the symbol of a point or spot lamp (mm). */
export const LAMP_SYMBOL_RADIUS = 125;
/** Width of the symbol of a line lamp (mm). */
export const LAMP_LINE_WIDTH = 60;
const RING_STEPS = 24;

/** What a lamp is called: its own name, else its kind. */
export const lampName = (l: Pick<Lamp, 'name' | 'kind'>): string => l.name?.trim() || LAMP_KIND_LABEL[l.kind];

/** The turn a lamp's symbol takes: a point lamp looks the same every way. */
const turnOf = (l: Lamp): number => (l.kind === 'point' ? 0 : l.rotation ?? 0);

const box = (l: Lamp, half: number): Vec2[] => {
  const h = lampLength(l) / 2;
  const c = Math.cos(turnOf(l));
  const s = Math.sin(turnOf(l));
  return ([[-h, -half], [h, -half], [h, half], [-h, half]] as Vec2[]).map(([x, y]) => [l.position[0] + x * c - y * s, l.position[1] + x * s + y * c]);
};

/** The two ends of a line lamp in plan; the middle twice for the others. */
export const lampEnds = (l: Lamp): [Vec2, Vec2] => {
  if (l.kind !== 'line') return [l.position, l.position];
  const h = lampLength(l) / 2;
  const d: Vec2 = [Math.cos(turnOf(l)) * h, Math.sin(turnOf(l)) * h];
  return [[l.position[0] - d[0], l.position[1] - d[1]], [l.position[0] + d[0], l.position[1] + d[1]]];
};

const rings = new WeakMap<Lamp, Vec2[]>();

/** The outline of a lamp's symbol in plan (world mm). */
export const lampRing = (l: Lamp): Vec2[] => {
  const hit = rings.get(l);
  if (hit) return hit;
  const out =
    l.kind === 'line'
      ? box(l, LAMP_LINE_WIDTH / 2)
      : Array.from({ length: RING_STEPS }, (_, i): Vec2 => {
          const t = (2 * Math.PI * i) / RING_STEPS;
          return [l.position[0] + LAMP_SYMBOL_RADIUS * Math.cos(t), l.position[1] + LAMP_SYMBOL_RADIUS * Math.sin(t)];
        });
  rings.set(l, out);
  return out;
};

/** Distance from `point` to the symbol (0 on it), or null when farther than `radius`. */
export const lampHit = (l: Lamp, point: Vec2, radius: number): number | null => {
  const [a, b] = lampEnds(l);
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.min(1, Math.max(0, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / len2)) : 0;
  const d = Math.max(0, Math.hypot(point[0] - a[0] - t * dx, point[1] - a[1] - t * dy) - (l.kind === 'line' ? LAMP_LINE_WIDTH / 2 : LAMP_SYMBOL_RADIUS));
  return d <= radius ? d : null;
};

const symbolItems = (l: Lamp): PlanSymbolItem[] => {
  const r = LAMP_SYMBOL_RADIUS;
  const k = r * Math.SQRT1_2;
  const ring: PlanSymbolItem = { kind: 'circle', center: [0, 0], radius: r };
  if (l.kind === 'line') {
    const h = lampLength(l) / 2;
    const w = LAMP_LINE_WIDTH / 2;
    return [
      { kind: 'line', points: [[-h, -w], [h, -w], [h, w], [-h, w]], closed: true },
      { kind: 'line', points: [[-h, 0], [h, 0]] },
    ];
  }
  if (l.kind === 'spot') {
    const dot: PlanSymbolItem = { kind: 'circle', center: [0, 0], radius: r * 0.3, fill: '#1f2937' };
    const tilt = Math.abs(Math.sin(l.tilt ?? 0));
    // Pointing straight down or up there is no way to show.
    return tilt < 0.05 ? [ring, dot] : [ring, dot, { kind: 'line', points: [[r, 0], [r * 2.2, 0]] }];
  }
  return [ring, { kind: 'line', points: [[-k, -k], [k, k]] }, { kind: 'line', points: [[-k, k], [k, -k]] }];
};

const symbols = new WeakMap<Lamp, SymbolPaths>();

/**
 * The plan symbol of a lamp in world mm: a crossed circle for a point, a circle
 * with a dot (and a line the way it aims) for a spot, a narrow box with its
 * centre line for a line. Kept per record.
 */
export const lampSymbol = (l: Lamp): SymbolPaths => {
  const hit = symbols.get(l);
  if (hit) return hit;
  const out = planSymbolPaths({ items: symbolItems(l) }, { position: l.position, rotation: turnOf(l) });
  symbols.set(l, out);
  return out;
};

/** A closed body between two rings of equal point count, counter-clockwise about the way from `a` to `b`, flat faces. */
const prism = (a: Vec3[], b: Vec3[]): MeshData => {
  const positions: number[] = [];
  const indices: number[] = [];
  const face = (pts: Vec3[]): void => {
    const base = positions.length / 3;
    for (const q of pts) positions.push(...q);
    for (let i = 1; i + 1 < pts.length; i++) indices.push(base, base + i, base + i + 1);
  };
  face([...a].reverse());
  a.forEach((p, i) => {
    const j = (i + 1) % a.length;
    face([p, a[j], b[j], b[i]]);
  });
  face(b);
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
};

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => {
  const n = Math.hypot(...a) || 1;
  return [a[0] / n, a[1] / n, a[2] / n];
};

const SIDES = 12;
/** Size of the body of a point lamp, and of the housing of a spot (mm). */
export const LAMP_BODY = 110;

/** The body of a lamp at height `z`: a small drum, a can that points its way, a thin bar. */
export const lampBody = (l: Lamp, z: number): MeshData => {
  const [x, y] = l.position;
  if (l.kind === 'line') {
    const [a, b] = lampEnds(l);
    const n: Vec2 = [-Math.sin(turnOf(l)) * 20, Math.cos(turnOf(l)) * 20];
    const end = (p: Vec2): Vec3[] => [[p[0] - n[0], p[1] - n[1], z - 20], [p[0] + n[0], p[1] + n[1], z - 20], [p[0] + n[0], p[1] + n[1], z + 20], [p[0] - n[0], p[1] - n[1], z + 20]];
    return prism(end(a), end(b));
  }
  const axis: Vec3 = l.kind === 'spot' ? lampAim(l) : [0, 0, 1];
  const u = unit(cross(axis, Math.abs(axis[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1]));
  const v = cross(axis, u);
  const ring = (d: number, r: number): Vec3[] =>
    Array.from({ length: SIDES }, (_, i): Vec3 => {
      const t = (2 * Math.PI * i) / SIDES;
      const c = r * Math.cos(t);
      const s = r * Math.sin(t);
      return [x + axis[0] * d + u[0] * c + v[0] * s, y + axis[1] * d + u[1] * c + v[1] * s, z + axis[2] * d + u[2] * c + v[2] * s];
    });
  const h = LAMP_BODY / 2;
  // A spot's light leaves at its mouth: the can stands behind it.
  return l.kind === 'spot' ? prism(ring(-LAMP_BODY, h * 0.6), ring(0, h)) : prism(ring(-h, h), ring(h, h));
};
