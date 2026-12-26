/**
 * Which faces of a see-through mesh are single sheets of glass, without a back
 * face of their own. No React, no renderer.
 *
 * A closed pane draws two faces, each one surface of the glass; a sheet (many
 * imported files) draws one, which stands for both (`glassOptics.ts`). One mesh
 * can hold both kinds, and a batch holds panes of many elements, so every body
 * in it is judged on its own: the answer lies on its vertices.
 *
 * A body is what hangs together by its corners. Half of the glass on each face
 * is right only where the far face is seen behind the near one, so a body is a
 * pane when most of it has a face looking the other way within MAX_THICKNESS:
 * the water of a deep pool shows its top alone and keeps all of it there. Of a
 * body with an end (an edge with a face on one side only) the far side must lie
 * close beside how far the glass reaches, too, or a tube would be a pane.
 *
 * The time grows with the number of faces, not with its square, and an element
 * that was judged before is known by its faces: an edit costs what it changed.
 */
import * as THREE from 'three';
import { MAX_THICKNESS, PLANE_COS, PLANE_TOL } from './mirrorPlanes';

/** Per vertex: 1 on a single sheet, 0 on a closed pane. */
export const SHEET_ATTRIBUTE = 'mirrorSheet';
/** Corners nearer than this are one (mm): a round body rarely ends on the very number it began with. */
const WELD = 1 / 64;
/** Loose corners this near are one, and an edge whose other side is cut in pieces lies this near to them (mm). */
const ON_EDGE = 0.5;
/** With more loose edges than this they are not compared with each other: the body is open. */
const MANY_EDGES = 4000;
/** Two faces nearer than this are one drawn twice (mm). */
const MIN_THICKNESS = 0.5;
/** The far side of an open body is its back when the gap is at most this share of how far the glass reaches across: that of a tube is not. */
const THIN = 0.5;
/** Corners of a body looked at for how far it reaches. */
const REACH_POINTS = 240;
/** Triangles looked at round a face for how far it reaches there. */
const NEAR_TRIANGLES = 400;
/** Faces that turn away more than this (cosine) are no longer the same side of the glass. */
const SAME_SIDE = Math.SQRT1_2;
/** Size of the cells normals are sorted in. */
const CELL = 0.02;
/** How far two normals of one direction can be apart in one number. */
const ANGLE = Math.sqrt(2 - 2 * PLANE_COS);
/** Answers kept, counted in triangles. */
const KEPT = 2_000_000;

const SEED_A = 0x9e3779b9;
const SEED_B = 0x85ebca6b;
const stirA = (a: number, w: number): number => {
  a = Math.imul(a ^ w, 0x01000193);
  return a ^ (a >>> 15);
};
const stirB = (b: number, w: number): number => {
  b = Math.imul(b ^ (w + 0x7f4a7c15), 0xc2b2ae35);
  return b ^ (b >>> 13);
};

/** One number for three whole ones: equal for equal ones, and for others practically never. */
const keyOf = (x: number, y: number, z: number): number => {
  const a = stirA(stirA(stirA(SEED_A, x), y), z);
  const b = stirB(stirB(stirB(SEED_B, x), y), z);
  return (a >>> 0) * 0x200000 + ((b >>> 0) & 0x1fffff);
};

/** An edge with a face on one side only. */
type Edge = [from: number, to: number];

interface Body {
  triangles: number[];
  edges: Edge[];
  open: boolean;
}

/** Least and most along two axes. */
type Span = [u0: number, u1: number, v0: number, v1: number];
const noSpan = (): Span => [Infinity, -Infinity, Infinity, -Infinity];
const widen = (s: Span, u: number, v: number): void => {
  if (u < s[0]) s[0] = u;
  if (u > s[1]) s[1] = u;
  if (v < s[2]) s[2] = v;
  if (v > s[3]) s[3] = v;
};

/** Flat faces of a body in one plane. */
interface Face {
  body: Body;
  /** The whole body from corner to corner of its box: it reaches no further than this. */
  size: { most: number };
  n: THREE.Vector3;
  d: number;
  area: number;
  u: THREE.Vector3;
  v: THREE.Vector3;
  span: Span;
  /** Middle of the span, and half of it from corner to corner. */
  mid: THREE.Vector3;
  half: number;
  /** One of its triangles. */
  some: number;
  /** How far the whole body reaches across in this plane, once it was asked. */
  across?: number;
}

/** The corners of a list of triangles, nine numbers each, in mm. */
type Corners = Float64Array;

interface Solid {
  p: Corners;
  /** For every corner the first one at its place. */
  at: Int32Array;
  bodies: Body[];
}

/** A triangle drawn as a line closes nothing and opens nothing. */
const isLine = (at: Int32Array, c: number): boolean => at[c] === at[c + 1] || at[c + 1] === at[c + 2] || at[c + 2] === at[c];

/**
 * The edges with an odd number of faces. Which way round a face is drawn does
 * not matter: imported files have some the wrong way.
 */
const looseEdges = (at: Int32Array): Edge[] => {
  const corners = at.length;
  const odd = new Set<number>();
  for (let c = 0; c < corners; c += 3) {
    if (isLine(at, c)) continue;
    for (let k = 0; k < 3; k++) {
      const a = at[c + k];
      const b = at[c + ((k + 1) % 3)];
      const key = a < b ? a * corners + b : b * corners + a;
      if (!odd.delete(key)) odd.add(key);
    }
  }
  return Array.from(odd, (key) => {
    const a = Math.floor(key / corners);
    return [a, key - a * corners];
  });
};

const rootOf = (parent: Int32Array, i: number): number => {
  while (parent[i] !== i) i = parent[i] = parent[parent[i]];
  return i;
};

/** Makes one of loose corners that do not quite meet. False when there are none. */
const joinLoose = (p: Corners, at: Int32Array, edges: readonly Edge[]): boolean => {
  const apart = (a: number, b: number): number => Math.hypot(p[3 * a] - p[3 * b], p[3 * a + 1] - p[3 * b + 1], p[3 * a + 2] - p[3 * b + 2]);
  // Never two ends of one edge, nor two that meet a third between them: the rim of a fine tube stays open.
  const room = new Map<number, number>();
  for (const [a, b] of edges) {
    const half = Math.min(ON_EDGE, apart(a, b) / 2);
    for (const i of [a, b]) room.set(i, Math.min(half, room.get(i) ?? half));
  }
  const size = 4 * ON_EDGE;
  const cells = new Map<number, number[]>();
  const to = Int32Array.from(at, (_, i) => i);
  let joined = false;
  for (const [i, r] of room) {
    const [x, y, z] = [p[3 * i], p[3 * i + 1], p[3 * i + 2]];
    for (let cx = Math.floor((x - r) / size); cx <= Math.floor((x + r) / size); cx++)
      for (let cy = Math.floor((y - r) / size); cy <= Math.floor((y + r) / size); cy++)
        for (let cz = Math.floor((z - r) / size); cz <= Math.floor((z + r) / size); cz++)
          for (const j of cells.get(keyOf(cx, cy, cz)) ?? []) {
            if (apart(i, j) >= Math.min(r, room.get(j)!)) continue;
            to[rootOf(to, i)] = rootOf(to, j);
            joined = true;
          }
    const own = keyOf(Math.floor(x / size), Math.floor(y / size), Math.floor(z / size));
    const cell = cells.get(own);
    if (cell) cell.push(i);
    else cells.set(own, [i]);
  }
  if (joined) for (let i = 0; i < at.length; i++) at[i] = rootOf(to, at[i]);
  return joined;
};

/** What hangs together, with its edges that lack a face on the other side. */
const solidOf = (p: Corners): Solid => {
  const corners = p.length / 3;
  const at = new Int32Array(corners);
  const first = new Map<number, number>();
  for (let i = 0; i < corners; i++) {
    const key = keyOf(Math.round(p[3 * i] / WELD), Math.round(p[3 * i + 1] / WELD), Math.round(p[3 * i + 2] / WELD));
    const same = first.get(key);
    if (same === undefined) first.set(key, i);
    at[i] = same ?? i;
  }
  let edges = looseEdges(at);
  if (edges.length && joinLoose(p, at, edges)) edges = looseEdges(at);
  const parent = Int32Array.from(at, (_, i) => i);
  for (let c = 0; c < corners; c += 3) {
    if (isLine(at, c)) continue;
    for (let k = 1; k < 3; k++) parent[rootOf(parent, at[c + k])] = rootOf(parent, at[c]);
  }
  const bodies = new Map<number, Body>();
  for (let c = 0; c < corners; c += 3) {
    if (isLine(at, c)) continue;
    const r = rootOf(parent, at[c]);
    const body = bodies.get(r);
    if (body) body.triangles.push(c / 3);
    else bodies.set(r, { triangles: [c / 3], edges: [], open: false });
  }
  for (const e of edges) bodies.get(rootOf(parent, e[0]))!.edges.push(e);
  for (const b of bodies.values()) b.open = isOpen(p, b);
  return { p, at, bodies: [...bodies.values()] };
};

/** Whether a body has an end. Where a long edge meets the same line in pieces on its other side, there is none. */
const isOpen = (p: Corners, { edges }: Body): boolean => {
  if (edges.length > MANY_EDGES) return true;
  const a = new THREE.Vector3();
  const way = new THREE.Vector3();
  const off = new THREE.Vector3();
  /** Where a corner lies along the line from `a`, or null when beside it. */
  const on = (i: number): number | null => {
    const s = off.fromArray(p, 3 * i).sub(a).dot(way);
    return off.addScaledVector(way, -s).lengthSq() < ON_EDGE * ON_EDGE ? s : null;
  };
  return edges.some((e) => {
    a.fromArray(p, 3 * e[0]);
    const length = way.fromArray(p, 3 * e[1]).sub(a).length();
    way.divideScalar(length);
    let bare = length;
    for (const g of edges) {
      const from = g === e ? null : on(g[0]);
      const to = from === null ? null : on(g[1]);
      if (from === null || to === null) continue;
      bare -= Math.max(0, Math.min(length, Math.max(from, to)) - Math.max(0, Math.min(from, to)));
    }
    return Math.abs(bare) > Math.max(Math.min(2 * ON_EDGE, length / 2), 1e-3 * length);
  });
};

/** The flat faces of a body. */
const facesOf = (p: Corners, body: Body): Face[] => {
  const out = new Map<number, Face>();
  const c = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const n = new THREE.Vector3();
  const box = new THREE.Box3();
  const size = { most: 0 };
  for (const t of body.triangles) {
    for (let k = 0; k < 3; k++) box.expandByPoint(c[k].fromArray(p, 9 * t + 3 * k));
    n.crossVectors(e1.subVectors(c[1], c[0]), e2.subVectors(c[2], c[0]));
    const twice = n.length();
    if (!(twice > 1e-6)) continue;
    n.divideScalar(twice);
    const d = n.dot(c[0]);
    // The odd shift keeps whole and half millimetres off the line between two cells.
    const key = keyOf(Math.round(n.x / ANGLE), Math.round(n.y / ANGLE), Math.round(n.z / ANGLE) * 0x400000 + Math.round((d + 1.234) / PLANE_TOL));
    let f = out.get(key);
    if (!f) {
      const u = Math.abs(n.z) > 0.999 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(-n.y, n.x, 0).normalize();
      f = { body, size, n: n.clone(), d, area: 0, u, v: new THREE.Vector3().crossVectors(n, u).normalize(), span: noSpan(), mid: new THREE.Vector3(), half: 0, some: t };
      out.set(key, f);
    }
    f.area += twice / 2;
    for (const x of c) widen(f.span, x.dot(f.u), x.dot(f.v));
  }
  size.most = box.getSize(n).length();
  for (const f of out.values()) {
    const [u0, u1, v0, v1] = f.span;
    f.mid.copy(f.n).multiplyScalar(f.d).addScaledVector(f.u, (u0 + u1) / 2).addScaledVector(f.v, (v0 + v1) / 2);
    f.half = Math.hypot(u1 - u0, v1 - v0) / 2;
  }
  return [...out.values()];
};

const corner = new THREE.Vector3();

/** Whether two spans share at least half of the shorter one. */
const meet = (a0: number, a1: number, b0: number, b1: number): boolean => Math.min(a1, b1) - Math.max(a0, b0) >= Math.min(a1 - a0, b1 - b0) / 2;

/** Whether `g` lies before or behind `f`, not beside it. */
const inLine = (f: Face, g: Face): boolean => {
  const s = noSpan();
  for (let k = 0; k < 4; k++) {
    corner.copy(g.n).multiplyScalar(g.d).addScaledVector(g.u, g.span[k & 1]).addScaledVector(g.v, g.span[2 + (k >> 1)]);
    widen(s, corner.dot(f.u), corner.dot(f.v));
  }
  return meet(f.span[0], f.span[1], s[0], s[1]) && meet(f.span[2], f.span[3], s[2], s[3]);
};

const points = new Float64Array(6 * Math.max(REACH_POINTS, NEAR_TRIANGLES));

/** How far the first `count` of `points` reach across: of a leaning strip its width, too. */
const narrowest = (count: number): number => {
  // Measured from one of them, or a place far from the origin costs the digits that count.
  const [u0, v0] = [points[0], points[1]];
  let [mu, mv, uu, vv, uv] = [0, 0, 0, 0, 0];
  for (let i = 0; i < 2 * count; i += 2) {
    const u = (points[i] -= u0);
    const v = (points[i + 1] -= v0);
    mu += u;
    mv += v;
    uu += u * u;
    vv += v * v;
    uv += u * v;
  }
  // The direction the points spread in most, and the one across it.
  const turn = Math.atan2(2 * (uv - (mu * mv) / count), uu - vv - (mu * mu - mv * mv) / count) / 2;
  const [c, d] = [Math.cos(turn), Math.sin(turn)];
  const s = noSpan();
  for (let i = 0; i < 2 * count; i += 2) widen(s, points[i] * c + points[i + 1] * d, points[i + 1] * c - points[i] * d);
  return Math.min(s[1] - s[0], s[3] - s[2]);
};

const putPoint = (p: Corners, i: number, f: Face, count: number): void => {
  corner.fromArray(p, 3 * i);
  points[2 * count] = corner.dot(f.u);
  points[2 * count + 1] = corner.dot(f.v);
};

/** How far the body of `f` reaches across itself in the plane of `f`. */
const reach = (p: Corners, f: Face): number => {
  const { triangles } = f.body;
  const corners = 3 * triangles.length;
  const step = Math.max(1, corners / REACH_POINTS);
  let count = 0;
  for (let i = 0; i < corners && count < REACH_POINTS; i += step, count++) {
    const c = Math.floor(i);
    putPoint(p, 3 * triangles[Math.floor(c / 3)] + (c % 3), f, count);
  }
  return narrowest(count);
};

/** Per corner the triangles it belongs to. */
const trianglesByCorner = ({ at }: Solid): ((corner: number) => Int32Array) => {
  const from = new Int32Array(at.length + 1);
  for (const i of at) from[i + 1]++;
  for (let i = 0; i < at.length; i++) from[i + 1] += from[i];
  const next = from.slice();
  const list = new Int32Array(at.length);
  for (let c = 0; c < at.length; c++) list[next[at[c]]++] = Math.floor(c / 3);
  return (i) => list.subarray(from[i], from[i + 1]);
};

/**
 * Tells how far the glass reaches across round a face, without turning away: in
 * a bent tube the whole body reaches far, but its side only as far as the tube
 * is wide. Looks no further than `far` beside the face.
 */
const reachNear = (solid: Solid): ((f: Face, far: number) => number) => {
  const { p, at } = solid;
  let around: ReturnType<typeof trianglesByCorner> | undefined;
  const seed = new THREE.Triangle();
  const t = new THREE.Triangle();
  const n = new THREE.Vector3();
  const c = new THREE.Vector3();
  const on = new THREE.Vector3();
  return (f, far) => {
    around ??= trianglesByCorner(solid);
    const read = (tri: THREE.Triangle, k: number): THREE.Triangle => {
      tri.a.fromArray(p, 9 * k);
      tri.b.fromArray(p, 9 * k + 3);
      tri.c.fromArray(p, 9 * k + 6);
      return tri;
    };
    read(seed, f.some);
    const known = new Set([f.some]);
    const asked = new Set<number>();
    // A set walks on over what is added to it.
    for (const k of known) {
      for (let i = 3 * k; i < 3 * k + 3; i++) {
        if (asked.has(at[i])) continue;
        asked.add(at[i]);
        c.fromArray(p, 3 * i);
        if (seed.closestPointToPoint(c, on).distanceToSquared(c) > far * far) continue;
        for (const other of around(at[i])) if (!known.has(other) && read(t, other).getNormal(n).dot(f.n) > SAME_SIDE) known.add(other);
        if (known.size > NEAR_TRIANGLES) return Infinity;
      }
    }
    let count = 0;
    for (const k of known) for (let i = 3 * k; i < 3 * k + 3; i++) putPoint(p, i, f, count++);
    return narrowest(count);
  };
};

/** Faces of about one size, sorted by place. */
interface Level {
  size: number;
  all: Face[];
  cells: Map<number, Face[]>;
}

/** Tells whether another face of `all` looks the other way close behind one of them. */
const backOf = (solid: Solid, all: readonly Face[]): ((f: Face) => boolean) => {
  // Sorted by direction, size and place, a face meets only those near it, however many lie in one plane.
  const directions = new Map<number, Map<number, Level>>();
  for (const f of all) {
    const way = keyOf(Math.round(f.n.x / CELL), Math.round(f.n.y / CELL), Math.round(f.n.z / CELL));
    let levels = directions.get(way);
    if (!levels) directions.set(way, (levels = new Map()));
    const size = 2 ** Math.ceil(Math.log2(Math.max(1, 2 * f.half)));
    let level = levels.get(size);
    if (!level) levels.set(size, (level = { size, all: [], cells: new Map() }));
    level.all.push(f);
    const key = keyOf(Math.floor(f.mid.x / size), Math.floor(f.mid.y / size), Math.floor(f.mid.z / size));
    const cell = level.cells.get(key);
    if (cell) cell.push(f);
    else level.cells.set(key, [f]);
  }
  /** The cells a number can lie in, give or take what two normals of one direction differ by. */
  const near = (x: number): number[] => {
    const a = Math.round((x - ANGLE) / CELL);
    const b = Math.round((x + ANGLE) / CELL);
    return a === b ? [a] : [a, b];
  };
  const nearby = reachNear(solid);
  /** Whether the glass round an open face reaches far enough across for a gap of `thick`. */
  const reaches = (f: Face, thick: number): boolean => thick < THIN * (f.across ??= reach(solid.p, f)) && thick < THIN * nearby(f, 2 * thick);

  return (f) => {
    const { open } = f.body;
    let most = open ? Math.min(MAX_THICKNESS, THIN * f.size.most) : MAX_THICKNESS;
    const isBack = (g: Face): boolean => {
      // The back of a closed body is its own.
      if (!open && g.body !== f.body) return false;
      const thick = f.d - f.n.dot(g.mid);
      if (!(thick > MIN_THICKNESS && thick < most) || g.n.dot(f.n) > -PLANE_COS || !inLine(f, g)) return false;
      if (!open) return true;
      if (thick >= THIN * g.size.most) return false;
      if (!reaches(f, thick)) {
        most = thick;
        return false;
      }
      return reaches(g, thick);
    };
    const inLevel = ({ size, all: some, cells }: Level): boolean => {
      // Two faces that share half of the shorter one have their middles no further apart than this.
      const wide = Math.hypot(f.half, size / 2) + 1;
      const from = [0, 0, 0];
      const to = [0, 0, 0];
      let count = 1;
      for (let k = 0; k < 3; k++) {
        const a = f.mid.getComponent(k);
        const b = a - most * f.n.getComponent(k);
        from[k] = Math.floor((Math.min(a, b) - wide) / size);
        to[k] = Math.floor((Math.max(a, b) + wide) / size);
        count *= to[k] - from[k] + 1;
      }
      if (count >= some.length) return some.some(isBack);
      for (let x = from[0]; x <= to[0]; x++)
        for (let y = from[1]; y <= to[1]; y++) for (let z = from[2]; z <= to[2]; z++) if (cells.get(keyOf(x, y, z))?.some(isBack)) return true;
      return false;
    };
    return near(-f.n.x).some((x) =>
      near(-f.n.y).some((y) =>
        near(-f.n.z).some((z) => {
          const levels = directions.get(keyOf(x, y, z));
          return levels !== undefined && [...levels.values()].some(inLevel);
        }),
      ),
    );
  };
};

/** Per triangle of one element: 1 on a single sheet. One number when it is the same for all. */
type Answer = Uint8Array | 0 | 1;

const judge = (p: Corners): Answer => {
  const solid = solidOf(p);
  const out = new Uint8Array(p.length / 9);
  for (const open of [false, true]) {
    const bodies = solid.bodies.filter((b) => b.open === open);
    const faces = bodies.map((b) => facesOf(p, b));
    const backed = backOf(solid, faces.flat());
    bodies.forEach((body, k) => {
      // A sheet when most of it has nothing behind it.
      let left = faces[k].reduce((sum, f) => sum + f.area, 0) / 2;
      for (const f of faces[k]) if (left >= 0 && !backed(f)) left -= f.area;
      if (left < 0) for (const t of body.triangles) out[t] = 1;
    });
  }
  return out.every((v) => v === out[0]) ? (out[0] as 0 | 1) : out;
};

const answers = new Map<string, Answer>();
let kept = 0;
const sizeOf = (a: Answer): number => (typeof a === 'number' ? 1 : a.length);

/** The answer for an element with these faces, whatever mesh it was in before; those asked for last are kept longest. */
const answerFor = (key: string, make: () => Answer): Answer => {
  let a = answers.get(key);
  if (a === undefined) {
    a = make();
    kept += sizeOf(a);
  } else answers.delete(key);
  answers.set(key, a);
  for (const [old, was] of answers) {
    if (kept <= KEPT || old === key) break;
    answers.delete(old);
    kept -= sizeOf(was);
  }
  return a;
};

/** Elements with more triangles than this are known again when they only moved... */
const LARGE = 500;
/** ...of as many triangles in all as this. */
const LARGE_KEPT = 300_000;
/** A corner that went as far as the others, give or take this (mm), went with them. */
const SAME_WAY = 0.1;
/** Large elements judged last, the latest at the end. */
const large: { p: Float32Array; answer: Answer }[] = [];

/** Optional diagnostic counts for a batch edit. */
export interface SheetWork {
  elements: number;
  cacheMisses: number;
  translations: number;
}

/** `judge`, but for a large element that went somewhere else as it was the answer of before: a drag asks at every step. */
const judgeMoved = (p: Corners, work?: SheetWork): Answer => {
  if (p.length < 9 * LARGE) return judge(p);
  const old = large.findIndex((l) => {
    if (l.p.length !== p.length) return false;
    for (let i = 3; i < p.length; i++) if (Math.abs(p[i] - l.p[i] - (p[i % 3] - l.p[i % 3])) > SAME_WAY) return false;
    return true;
  });
  if (work && old >= 0) work.translations++;
  // The corners first seen stay: from step to step small errors would add up.
  const entry = old < 0 ? { p: new Float32Array(p), answer: judge(p) } : large.splice(old, 1)[0];
  large.push(entry);
  for (let sum = large.reduce((n, l) => n + l.p.length / 9, 0); sum > LARGE_KEPT && large.length > 1; ) sum -= large.shift()!.p.length / 9;
  return entry.answer;
};

const bits = new Float32Array(3);
const words = new Int32Array(bits.buffer);

/**
 * 1 for every vertex of a single sheet. `index`: three vertices per triangle;
 * `elementOf`: the element a vertex belongs to, where a mesh holds several;
 * `world`: to millimetres; `range`: the corners that are drawn, of all there
 * is room for.
 */
export const sheetVertices = (
  position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  index: THREE.BufferAttribute | null,
  elementOf: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null = null,
  world?: THREE.Matrix4,
  range: { start: number; count: number } = { start: 0, count: Infinity },
  work?: SheetWork,
): Float32Array => {
  const out = new Float32Array(position.count);
  const triangles = Math.floor(Math.min((index ? index.count : position.count) - range.start, range.count) / 3);
  if (triangles <= 0) return out;
  const vertex = (i: number): number => (index ? index.getX(range.start + i) : range.start + i);
  // Moved, glass stays what it is.
  const form = world ? Array.from(world.elements.slice(0, 11), (v) => v.toPrecision(6)).join() : '';

  // Non-indexed batches usually store one element's triangles together.
  // Their Float32 position words can be read directly in drawing order.
  const array = position.array;
  const packed = !index && position.itemSize === 3 && !position.normalized &&
    array instanceof Float32Array && position.getX === THREE.BufferAttribute.prototype.getX &&
    position.getY === THREE.BufferAttribute.prototype.getY && position.getZ === THREE.BufferAttribute.prototype.getZ
    ? new Int32Array(array.buffer, array.byteOffset, array.length) : null;
  const judged = (count: number, triangle: (i: number) => number): void => {
    let a = SEED_A;
    let b = SEED_B;
    // Both callers supply increasing triangle indices, so the ends identify an uninterrupted run.
    if (work) work.elements++;
    const first = triangle(0);
    const contiguous = triangle(count - 1) === first + count - 1;
    const begin = range.start + 3 * first;
    if (packed && contiguous) {
      const end = 3 * begin + 9 * count;
      for (let i = 3 * begin; i < end; i++) {
        a = stirA(a, packed[i]);
        b = stirB(b, packed[i]);
      }
    } else {
      for (let t = 0; t < count; t++) {
        for (let k = 0; k < 3; k++) {
          const v = vertex(3 * triangle(t) + k);
          bits[0] = position.getX(v);
          bits[1] = position.getY(v);
          bits[2] = position.getZ(v);
          a = stirA(stirA(stirA(a, words[0]), words[1]), words[2]);
          b = stirB(stirB(stirB(b, words[0]), words[1]), words[2]);
        }
      }
    }
    const answer = answerFor(`${count}|${a}|${b}|${form}`, () => {
      if (work) work.cacheMisses++;
      const p = new Float64Array(9 * count);
      for (let i = 0; i < 3 * count; i++) {
        corner.fromBufferAttribute(position, vertex(3 * triangle(Math.floor(i / 3)) + (i % 3)));
        if (world) corner.applyMatrix4(world);
        corner.toArray(p, 3 * i);
      }
      return judgeMoved(p, work);
    });
    if (answer === 0) return;
    if (answer === 1 && !index && contiguous) {
      out.fill(1, begin, begin + 3 * count);
      return;
    }
    for (let t = 0; t < count; t++) if (answer === 1 || answer[t]) for (let k = 0; k < 3; k++) out[vertex(3 * triangle(t) + k)] = 1;
  };

  if (!elementOf) {
    judged(triangles, (t) => t);
    return out;
  }
  const own = new Map<number, number[]>();
  for (let t = 0; t < triangles; t++) {
    const e = elementOf.getX(vertex(3 * t));
    const list = own.get(e);
    if (list) list.push(t);
    else own.set(e, [t]);
  }
  for (const list of own.values()) judged(list.length, (t) => list[t]);
  return out;
};

type Attribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
const revision = (a?: Attribute): number => !a ? -1 : 'data' in a ? a.data.version : a.version;
const marked = new WeakMap<THREE.BufferGeometry, {
  key: string;
  position: Attribute;
  index: THREE.BufferAttribute | null;
  slots?: Attribute;
}>();

/** Writes the answer on the geometry of `mesh`, anew only when its faces have changed. */
export const markSheets = (mesh: THREE.Mesh): void => {
  const g = mesh.geometry;
  const position = g.getAttribute('position');
  if (!position) return;
  const slots = g.getAttribute('batchSlot');
  const key = `${position.count}|${revision(position)}|${g.index?.version ?? ''}|${revision(slots)}|${g.drawRange.start}|${g.drawRange.count}`;
  const last = marked.get(g);
  if (last?.key === key && last.position === position && last.index === g.index && last.slots === slots && g.hasAttribute(SHEET_ATTRIBUTE)) return;
  marked.set(g, { key, position, index: g.index, slots });
  const sheets = sheetVertices(position, g.index, slots ?? null, mesh.matrixWorld, g.drawRange);
  const was = g.getAttribute(SHEET_ATTRIBUTE) as THREE.BufferAttribute | undefined;
  if (was?.count !== sheets.length) {
    g.setAttribute(SHEET_ATTRIBUTE, new THREE.BufferAttribute(sheets, 1));
    return;
  }
  if (sheets.every((v, i) => v === was.getX(i))) return;
  (was.array as Float32Array).set(sheets);
  was.needsUpdate = true;
};
