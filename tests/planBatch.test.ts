/**
 * Plan 2D chunks (incremental scale stage 15, src/render/scene2d/planBatch.ts):
 *
 * - a batched line hands the GPU the same segment pairs and dash distances as
 *   the drei `<Line>` it replaces (three-stdlib's LineGeometry /
 *   LineSegmentsGeometry and LineSegments2.computeLineDistances);
 * - after any sequence of member adds, edits, look changes and removals, each
 *   chunk's geometry is exactly its members' data (scoped == full), a flush
 *   rebuilds only the chunks a change touched, and an unchanged member
 *   rebuilds nothing;
 * - fills merge with their index offsets, so every member's triangles survive;
 * - a look's material carries the drei `<Line>` material values, and a
 *   width under a widthKey updates the material in place.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { LineGeometry, LineMaterial, LineSegments2, LineSegmentsGeometry } from 'three-stdlib';
import { WebGLRenderList } from 'three/src/renderers/webgl/WebGLRenderLists.js';
import {
  CHUNK_MEMBERS,
  DRAW_RANK_STEP,
  lookDrawRank,
  FillBatch,
  LineBatch,
  lineDistanceArray,
  lineSegmentArray,
  newFillMember,
  newLineMember,
  planBatchStats,
  type FillLook,
  type FillMember,
  type LineLook,
  type LineMember,
  type P3,
} from '../src/render/scene2d/planBatch';

/** Seeded PRNG (mulberry32). */
const rng = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const pts = (r: () => number, n: number): P3[] => Array.from({ length: n }, () => [r() * 20000 - 10000, r() * 20000 - 10000, Math.round(r() * 3) * 0.05] as P3);

/** What drei `<Line>` builds for these points: its geometry's instance array and, after computeLineDistances, its distances. */
const dreiLine = (points: P3[], segments: boolean) => {
  const geom = segments ? new LineSegmentsGeometry() : new LineGeometry();
  geom.setPositions(points.map((p) => [p[0], p[1], p[2]]).flat());
  const line = new LineSegments2(geom as LineSegmentsGeometry, new LineMaterial());
  line.computeLineDistances();
  const start = geom.getAttribute('instanceStart') as THREE.InterleavedBufferAttribute;
  const dist = geom.getAttribute('instanceDistanceStart') as THREE.InterleavedBufferAttribute;
  return { seg: Array.from(start.data.array as Float32Array), dist: Array.from(dist.data.array as Float32Array) };
};

describe('batched lines match drei <Line>', () => {
  it('segment pairs and dash distances, polylines and segment lists, 400 random lines', () => {
    const r = rng(7);
    for (let i = 0; i < 400; i++) {
      const segments = i % 2 === 0;
      const n = 2 + Math.floor(r() * 12) * (segments ? 2 : 1);
      const p = pts(r, n);
      const want = dreiLine(p, segments);
      const seg = lineSegmentArray(p, segments);
      expect(Array.from(seg)).toEqual(want.seg);
      expect(Array.from(lineDistanceArray(seg))).toEqual(want.dist);
    }
  });

  it('a one-point polyline draws nothing', () => {
    expect(lineSegmentArray([[0, 0, 0]], false).length).toBe(0);
  });
});

const LOOKS: LineLook[] = [
  { color: '#111111', lineWidth: 1, dashed: false, dashSize: 1, gapSize: 1, transparent: false, opacity: 1, renderOrder: 0 },
  { color: '#22aa22', lineWidth: 2.5, dashed: false, dashSize: 1, gapSize: 1, transparent: false, opacity: 1, renderOrder: 0 },
  { color: '#111111', lineWidth: 1, dashed: true, dashSize: 80, gapSize: 60, transparent: false, opacity: 1, renderOrder: 0 },
  { color: '#3366ff', lineWidth: 1, dashed: false, dashSize: 1, gapSize: 1, transparent: true, opacity: 0.55, renderOrder: 0 },
];

/** Every chunk object's geometry equals its members' data concatenated in member order. */
const checkLineChunks = (b: LineBatch, members: Map<LineMember, { look: LineLook }>) => {
  let objects = 0;
  const seen = new Set<LineMember>();
  for (const c of b.chunksOf()) {
    expect(c.members.length).toBeLessThanOrEqual(CHUNK_MEMBERS);
    const seg: number[] = [];
    const dist: number[] = [];
    for (const m of c.members) {
      seen.add(m);
      if (!m.seg) continue;
      seg.push(...m.seg);
      if (m.dist) dist.push(...m.dist);
    }
    if (seg.length === 0) {
      expect(c.obj).toBeNull();
      continue;
    }
    objects++;
    const obj = c.obj as LineSegments2;
    expect(b.root.children).toContain(obj);
    const start = obj.geometry.getAttribute('instanceStart') as THREE.InterleavedBufferAttribute;
    expect(Array.from(start.data.array as Float32Array)).toEqual(seg);
    const look = members.get(c.members[0])!.look;
    if (look.dashed) {
      const d = obj.geometry.getAttribute('instanceDistanceStart') as THREE.InterleavedBufferAttribute;
      expect(Array.from(d.data.array as Float32Array)).toEqual(dist);
    }
    const mat = obj.material as LineMaterial;
    expect(mat.linewidth).toBe(look.lineWidth);
    expect(mat.opacity).toBe(look.opacity);
    expect(mat.transparent).toBe(look.transparent);
    expect('USE_DASH' in mat.defines).toBe(look.dashed);
    expect(obj.renderOrder).toBe(lookDrawRank(look.renderOrder, look.tier ?? 0, 1, c.key));
    // Every member of a chunk has the chunk's look.
    for (const m of c.members) expect(members.get(m)!.look).toEqual(look);
  }
  expect(b.root.children.length).toBe(objects);
  expect(seen.size).toBe(members.size);
  for (const m of members.keys()) expect(seen.has(m)).toBe(true);
};

describe('LineBatch chunks', () => {
  it('scoped flushes equal a full rebuild after 600 random member changes; only touched chunks rebuild', () => {
    const r = rng(42);
    const b = new LineBatch();
    const live = new Map<LineMember, { look: LineLook; points: P3[]; segments: boolean }>();
    let rebuiltTotal = 0;
    let skipped = 0;
    for (let step = 0; step < 600; step++) {
      const ops = 1 + Math.floor(r() * 6);
      const touched = new Set<LineMember>();
      const before = new Map(b.chunksOf().flatMap((c) => c.members.map((m) => [m, c.obj] as const)));
      for (let k = 0; k < ops; k++) {
        const x = r();
        const all = [...live.keys()];
        if (x < 0.35 || all.length < 5) {
          const m = newLineMember();
          const segments = r() < 0.5;
          const p = pts(r, segments ? 2 * (1 + Math.floor(r() * 4)) : 2 + Math.floor(r() * 5));
          const look = LOOKS[Math.floor(r() * LOOKS.length)];
          b.setLine(m, p, segments, look);
          live.set(m, { look, points: p, segments });
          touched.add(m);
        } else if (x < 0.6) {
          const m = all[Math.floor(r() * all.length)];
          const e = live.get(m)!;
          const p = pts(r, e.points.length);
          b.setLine(m, p, e.segments, e.look);
          live.set(m, { ...e, points: p });
          touched.add(m);
        } else if (x < 0.75) {
          const m = all[Math.floor(r() * all.length)];
          const e = live.get(m)!;
          const look = LOOKS[Math.floor(r() * LOOKS.length)];
          b.setLine(m, e.points, e.segments, look);
          live.set(m, { ...e, look });
          touched.add(m);
        } else if (x < 0.85) {
          // An unchanged member (fresh arrays, equal values) marks nothing.
          const m = all[Math.floor(r() * all.length)];
          const e = live.get(m)!;
          const s0 = planBatchStats.memberSkips;
          b.setLine(m, e.points.map((q) => [...q] as P3), e.segments, { ...e.look });
          if (planBatchStats.memberSkips === s0 + 1) skipped++;
        } else {
          const m = all[Math.floor(r() * all.length)];
          b.remove(m);
          live.delete(m);
          touched.add(m);
        }
      }
      // The chunks to rebuild: those now holding a touched member, and those a touched member left.
      const dirtyOwners = new Set<THREE.Object3D | null>();
      for (const m of touched) if (before.has(m)) dirtyOwners.add(before.get(m)!);
      const rebuilt = b.flush();
      rebuiltTotal += rebuilt;
      const chunksNow = b.chunksOf();
      const withTouched = chunksNow.filter((c) => c.members.some((m) => touched.has(m))).length;
      // A member added and removed within one step can leave the chunk it briefly joined dirty.
      const transient = [...touched].filter((m) => !before.has(m) && !live.has(m)).length;
      expect(rebuilt).toBeLessThanOrEqual(withTouched + dirtyOwners.size + transient);
      checkLineChunks(b, live);
    }
    expect(skipped).toBeGreaterThan(50);
    // A flush with nothing changed rebuilds nothing.
    expect(b.flush()).toBe(0);
    // Far fewer chunk builds than member changes would cost one object each.
    expect(rebuiltTotal).toBeLessThan(600 * 6);
    b.dispose();
    expect(b.root.children.length).toBe(0);
  });

  it('a widthKey look changes its material width in place, without a rebuild', () => {
    const b = new LineBatch();
    const ms = Array.from({ length: 300 }, () => newLineMember());
    const look = (w: number): LineLook => ({ ...LOOKS[0], lineWidth: w, widthKey: '0.35@100' });
    ms.forEach((m, i) => b.setLine(m, [[i, 0, 0], [i, 10, 0]], true, look(3.5)));
    expect(b.flush()).toBe(Math.ceil(300 / CHUNK_MEMBERS));
    const objs = b.chunksOf().map((c) => c.obj);
    ms.forEach((m, i) => b.setLine(m, [[i, 0, 0], [i, 10, 0]], true, look(7)));
    expect(b.flush()).toBe(0);
    expect(b.chunksOf().map((c) => c.obj)).toEqual(objs);
    for (const o of objs) expect(((o as LineSegments2).material as LineMaterial).linewidth).toBe(7);
    // Without a key, a width change moves members to a new look.
    const plain = newLineMember();
    b.setLine(plain, [[0, 0, 0], [1, 1, 0]], false, { ...LOOKS[0], lineWidth: 3 });
    b.flush();
    b.setLine(plain, [[0, 0, 0], [1, 1, 0]], false, { ...LOOKS[0], lineWidth: 4 });
    expect(b.flush()).toBe(1);
    expect(b.census().looks).toBe(2);
  });

  it('the material carries the drei <Line> values', () => {
    const b = new LineBatch();
    const m = newLineMember();
    b.setLine(m, [[0, 0, 0], [100, 0, 0], [100, 100, 0]], false, { color: '#ff3ea5', lineWidth: 1.5, dashed: true, dashSize: 150, gapSize: 100, transparent: true, opacity: 0.35, renderOrder: 2 });
    b.flush();
    const obj = b.chunksOf()[0].obj as LineSegments2;
    const mat = obj.material as LineMaterial;
    expect(mat.color.getHexString()).toBe(new THREE.Color('#ff3ea5').getHexString());
    expect(mat.linewidth).toBe(1.5);
    expect(mat.dashSize).toBe(150);
    expect(mat.gapSize).toBe(100);
    expect(mat.dashScale).toBe(1);
    expect(mat.opacity).toBe(0.35);
    expect(mat.transparent).toBe(true);
    expect(obj.renderOrder).toBeGreaterThanOrEqual(2);
    expect(obj.renderOrder).toBeLessThan(2 + 6 * DRAW_RANK_STEP);
    // Display only: the batch never answers a raycast.
    const hits: THREE.Intersection[] = [];
    obj.raycast(new THREE.Raycaster(), hits);
    expect(hits).toEqual([]);
  });
});

const FILL_LOOKS: FillLook[] = [
  { color: '#ffd400', opacity: 1, transparent: true, depthWrite: false, renderOrder: -1.5, z: -0.55 },
  { color: '#88ccff', opacity: 0.35, transparent: true, depthWrite: false, renderOrder: -1.5, z: -0.55 },
];

const quad = (r: () => number) => {
  const x = r() * 1000;
  const y = r() * 1000;
  return { pos: new Float32Array([x, y, 0, x + 10, y, 0, x + 10, y + 10, 0, x, y + 10, 0]), index: new Uint32Array([0, 1, 2, 0, 2, 3]) };
};

describe('FillBatch chunks', () => {
  it('merged chunks keep every member triangle after 300 random changes', () => {
    const r = rng(9);
    const b = new FillBatch();
    const live = new Map<FillMember, { look: FillLook; pos: Float32Array; index: Uint32Array }>();
    for (let step = 0; step < 300; step++) {
      const x = r();
      const all = [...live.keys()];
      if (x < 0.5 || all.length < 3) {
        const m = newFillMember();
        const q = quad(r);
        const look = FILL_LOOKS[Math.floor(r() * 2)];
        b.setFill(m, q.pos, q.index, look);
        live.set(m, { look, ...q });
      } else if (x < 0.75) {
        const m = all[Math.floor(r() * all.length)];
        const q = quad(r);
        const look = FILL_LOOKS[Math.floor(r() * 2)];
        b.setFill(m, q.pos, q.index, look);
        live.set(m, { look, ...q });
      } else {
        const m = all[Math.floor(r() * all.length)];
        b.remove(m);
        live.delete(m);
      }
      b.flush();
      // Every chunk's triangles, as coordinate triples, are its members' triangles in order.
      let n = 0;
      for (const c of b.chunksOf()) {
        const mesh = c.obj as THREE.Mesh;
        const pos = mesh.geometry.getAttribute('position').array as Float32Array;
        const idx = mesh.geometry.getIndex()!.array as Uint32Array;
        const got: number[] = [];
        for (const i of idx) got.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
        const want: number[] = [];
        for (const m of c.members) {
          const e = live.get(m)!;
          for (const i of e.index) want.push(e.pos[i * 3], e.pos[i * 3 + 1], e.pos[i * 3 + 2]);
          expect(e.look).toEqual(live.get(c.members[0])!.look);
        }
        expect(got).toEqual(want);
        const look = live.get(c.members[0])!.look;
        expect(mesh.position.z).toBe(look.z);
        expect(mesh.renderOrder).toBe(lookDrawRank(look.renderOrder, look.tier ?? 0, 0, c.key));
        const mat = mesh.material as THREE.MeshBasicMaterial;
        expect(mat.opacity).toBe(look.opacity);
        expect(mat.depthWrite).toBe(look.depthWrite);
        n += c.members.length;
      }
      expect(n).toBe(live.size);
    }
  });
});

describe('plan symbols flattened once per def content', () => {
  it('placed paths equal flattening each item in place; the local paths are shared per symbol object', async () => {
    const { planSymbolPaths, localPlanSymbolPaths } = await import('../src/core/objectTypes/planSymbol');
    const { applyTransform } = await import('../src/core/geometry/transform');
    const sym = {
      items: [
        { kind: 'line' as const, points: [[0, 0], [400, 0], [400, 300], [0, 300]] as [number, number][], closed: true, fill: '#eeeeee' },
        { kind: 'circle' as const, center: [200, 150] as [number, number], radius: 90, fill: '#334455' },
        { kind: 'arc' as const, center: [0, 0] as [number, number], radius: 300, start: 0, end: 90, dashed: true },
        { kind: 'ellipse' as const, center: [-50, 20] as [number, number], rx: 40, ry: 25 },
      ],
    };
    const r = rng(3);
    for (let i = 0; i < 50; i++) {
      const t = { position: [r() * 1e5 - 5e4, r() * 1e5 - 5e4] as [number, number], rotation: r() * 6.4 - 3.2 };
      const placed = planSymbolPaths(sym, t);
      const local = localPlanSymbolPaths(sym);
      expect(placed.strokes.length).toBe(local.strokes.length);
      placed.strokes.forEach((s, k) => {
        expect(s.dashed).toBe(local.strokes[k].dashed);
        expect(s.points).toEqual(local.strokes[k].points.map((p) => applyTransform(t, p)));
      });
      placed.fills.forEach((f, k) => {
        expect(f.color).toBe(local.fills[k].color);
        expect(f.ring).toEqual(local.fills[k].ring.map((p) => applyTransform(t, p)));
      });
      // A closed outline repeats its first point, placed with the rest.
      expect(placed.strokes[0].points[4]).toEqual(placed.strokes[0].points[0]);
    }
    expect(localPlanSymbolPaths(sym)).toBe(localPlanSymbolPaths(sym));
    expect(localPlanSymbolPaths({ ...sym })).not.toBe(localPlanSymbolPaths(sym));
    expect(localPlanSymbolPaths({ ...sym })).toEqual(localPlanSymbolPaths(sym));
  });
});

/**
 * Draw order (review fix, stage 15): three sorts the plan's chunk objects with
 * its own render list (WebGLRenderLists painterSortStable for opaque,
 * reversePainterSortStable for transparent). Which look draws on top where two
 * looks overlap must follow from the state alone: after any edit history it
 * equals the order a fresh mount of the same pieces gives.
 */
describe('draw order of looks is a function of state', () => {
  type Batches = { lines: LineBatch; fills: FillBatch };
  /** The looks in the order three draws them (consecutive chunks of one look merged). */
  const drawOrder = (b: Batches): string => {
    const list = new WebGLRenderList(undefined as never);
    list.init();
    const keyOf = new Map<THREE.Object3D, string>();
    for (const c of b.fills.chunksOf()) if (c.obj) keyOf.set(c.obj, 'fill ' + c.key);
    for (const c of b.lines.chunksOf()) if (c.obj) keyOf.set(c.obj, 'line ' + c.key);
    // Push in scene order (fills root, then lines root), with the depth a top-down camera gives.
    for (const root of [b.fills.root, b.lines.root])
      for (const o of root.children) {
        const mesh = o as THREE.Mesh;
        list.push(mesh, mesh.geometry, mesh.material as THREE.Material, 0, -mesh.position.z, null);
      }
    list.sort(undefined as never, undefined as never);
    const names = (items: { object: THREE.Object3D }[]) =>
      items.map((i) => keyOf.get(i.object)!).filter((k, i, a) => i === 0 || a[i - 1] !== k);
    return `opaque: ${names(list.opaque).join(' > ')} || transparent: ${names(list.transparent).join(' > ')}`;
  };

  const SEL = '#16a34a';
  const ORDER_LINE_LOOKS: LineLook[] = [
    { color: '#222222', lineWidth: 1.5, dashed: false, dashSize: 1, gapSize: 1, transparent: false, opacity: 1, renderOrder: 0 },
    { color: SEL, lineWidth: 1.75, dashed: false, dashSize: 1, gapSize: 1, transparent: false, opacity: 1, renderOrder: 0, tier: 2 },
    { color: '#06b6d4', lineWidth: 1.5, dashed: false, dashSize: 1, gapSize: 1, transparent: false, opacity: 1, renderOrder: 0, tier: 1 },
    { color: '#0284c7', lineWidth: 1, dashed: true, dashSize: 80, gapSize: 60, transparent: false, opacity: 1, renderOrder: 0 },
    { color: '#d97706', lineWidth: 1, dashed: false, dashSize: 1, gapSize: 1, transparent: true, opacity: 0.55, renderOrder: 0 },
    { color: '#333333', lineWidth: 1, dashed: false, dashSize: 1, gapSize: 1, transparent: true, opacity: 1, renderOrder: 0 },
    { color: '#ef4444', lineWidth: 1, dashed: false, dashSize: 1, gapSize: 1, transparent: false, opacity: 1, renderOrder: 2 },
  ];
  const ORDER_FILL_LOOKS: FillLook[] = [
    { color: '#3a7d44', opacity: 1, transparent: true, depthWrite: false, renderOrder: -1.5, z: -0.55 },
    { color: '#888888', opacity: 1, transparent: true, depthWrite: false, renderOrder: -1.5, z: -0.55 },
    { color: '#e4efd8', opacity: 1, transparent: true, depthWrite: false, renderOrder: -1.5, z: -0.55 },
    { color: '#334455', opacity: 0.35, transparent: true, depthWrite: false, renderOrder: -1.5, z: -0.55 },
  ];

  it('the two review probes: a moved symbol fill and a selected wall draw as after a fresh mount', () => {
    // Fills: green and grey overlap; moving green rebuilds its chunk.
    const sq = (x: number) => ({ pos: new Float32Array([x, 0, 0, x + 1000, 0, 0, x + 1000, 1000, 0, x, 1000, 0]), index: new Uint32Array([0, 1, 2, 0, 2, 3]) });
    const inc: Batches = { lines: new LineBatch(), fills: new FillBatch() };
    const a = newFillMember();
    const b = newFillMember();
    inc.fills.setFill(a, sq(0).pos, sq(0).index, ORDER_FILL_LOOKS[0]);
    inc.fills.setFill(b, sq(500).pos, sq(500).index, ORDER_FILL_LOOKS[1]);
    inc.fills.flush();
    const idsBefore = inc.fills.chunksOf().map((c) => c.obj!.id);
    inc.fills.setFill(a, sq(10).pos, sq(10).index, ORDER_FILL_LOOKS[0]);
    expect(inc.fills.flush()).toBe(1);
    // A rebuild swaps the chunk's geometry and keeps its object.
    expect(inc.fills.chunksOf().map((c) => c.obj!.id)).toEqual(idsBefore);
    const fresh: Batches = { lines: new LineBatch(), fills: new FillBatch() };
    fresh.fills.setFill(newFillMember(), sq(10).pos, sq(10).index, ORDER_FILL_LOOKS[0]);
    fresh.fills.setFill(newFillMember(), sq(500).pos, sq(500).index, ORDER_FILL_LOOKS[1]);
    fresh.fills.flush();
    expect(drawOrder(inc)).toBe(drawOrder(fresh));

    // Lines: select wall A after mount, against a fresh mount with A selected and mounted first.
    const wallA: P3[] = [[0, 0, 0.02], [5000, 0, 0.02]];
    const wallB: P3[] = [[5000, 0, 0.02], [5000, 4000, 0.02]];
    const li: Batches = { lines: new LineBatch(), fills: new FillBatch() };
    const la = newLineMember();
    li.lines.setLine(la, wallA, true, ORDER_LINE_LOOKS[0]);
    li.lines.setLine(newLineMember(), wallB, true, ORDER_LINE_LOOKS[0]);
    li.lines.flush();
    li.lines.setLine(la, wallA, true, ORDER_LINE_LOOKS[1]);
    li.lines.flush();
    const lf: Batches = { lines: new LineBatch(), fills: new FillBatch() };
    lf.lines.setLine(newLineMember(), wallA, true, ORDER_LINE_LOOKS[1]);
    lf.lines.setLine(newLineMember(), wallB, true, ORDER_LINE_LOOKS[0]);
    lf.lines.flush();
    expect(drawOrder(li)).toBe(drawOrder(lf));
    // The selected look draws last (over its neighbour) both ways.
    expect(drawOrder(lf).split(' || ')[0].endsWith(`line ${SEL}|1.75||1|0|2`)).toBe(true);
  });

  it('after 400 random edits the order equals a fresh mount in shuffled order', () => {
    const r = rng(1234);
    const inc: Batches = { lines: new LineBatch(), fills: new FillBatch() };
    const lines = new Map<LineMember, { look: LineLook; points: P3[] }>();
    const fills = new Map<FillMember, { look: FillLook; pos: Float32Array; index: Uint32Array }>();
    let compared = 0;
    for (let step = 0; step < 400; step++) {
      for (let k = 0, n = 1 + Math.floor(r() * 4); k < n; k++) {
        const x = r();
        const ls = [...lines.keys()];
        const fs = [...fills.keys()];
        if (x < 0.25 || ls.length < 4) {
          const m = newLineMember();
          const e = { look: ORDER_LINE_LOOKS[Math.floor(r() * ORDER_LINE_LOOKS.length)], points: pts(r, 2) };
          inc.lines.setLine(m, e.points, true, e.look);
          lines.set(m, e);
        } else if (x < 0.4 || fs.length < 4) {
          const m = newFillMember();
          const q = quad(r);
          const e = { look: ORDER_FILL_LOOKS[Math.floor(r() * ORDER_FILL_LOOKS.length)], ...q };
          inc.fills.setFill(m, e.pos, e.index, e.look);
          fills.set(m, e);
        } else if (x < 0.6) {
          // A select, hover or move: a look change or new points.
          const m = ls[Math.floor(r() * ls.length)];
          const e = { ...lines.get(m)! };
          if (r() < 0.5) e.look = ORDER_LINE_LOOKS[Math.floor(r() * ORDER_LINE_LOOKS.length)];
          else e.points = pts(r, 2);
          inc.lines.setLine(m, e.points, true, e.look);
          lines.set(m, e);
        } else if (x < 0.8) {
          const m = fs[Math.floor(r() * fs.length)];
          const q = quad(r);
          const e = { ...fills.get(m)!, ...q };
          if (r() < 0.3) e.look = ORDER_FILL_LOOKS[Math.floor(r() * ORDER_FILL_LOOKS.length)];
          inc.fills.setFill(m, e.pos, e.index, e.look);
          fills.set(m, e);
        } else if (x < 0.9) {
          const m = ls[Math.floor(r() * ls.length)];
          inc.lines.remove(m);
          lines.delete(m);
        } else {
          const m = fs[Math.floor(r() * fs.length)];
          inc.fills.remove(m);
          fills.delete(m);
        }
      }
      inc.lines.flush();
      inc.fills.flush();
      if (step % 4 !== 3) continue;
      // A fresh mount of the same pieces, in a shuffled mount order.
      const fresh: Batches = { lines: new LineBatch(), fills: new FillBatch() };
      const le = [...lines.values()].sort(() => r() - 0.5);
      const fe = [...fills.values()].sort(() => r() - 0.5);
      for (const e of le) fresh.lines.setLine(newLineMember(), e.points, true, e.look);
      for (const e of fe) fresh.fills.setFill(newFillMember(), e.pos, e.index, e.look);
      fresh.lines.flush();
      fresh.fills.flush();
      expect(drawOrder(inc)).toBe(drawOrder(fresh));
      compared++;
      fresh.lines.dispose();
      fresh.fills.dispose();
    }
    expect(compared).toBe(100);
  });

  it('fills of one symbol draw in item order whatever their colours hash to (tree trunk dot over canopy)', () => {
    const tri = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const idx = new Uint32Array([0, 1, 2]);
    const pairs: [string, string][] = [
      ['#e4efd8', '#1e293b'],
      ['#1e293b', '#e4efd8'],
      ['#3a7d44', '#888888'],
      ['#888888', '#3a7d44'],
    ];
    for (const [first, second] of pairs)
      for (const opacity of [1, 0.35])
        for (const tier of [0, 2]) {
          const b = new FillBatch();
          const a = newFillMember();
          const c = newFillMember();
          const look = { opacity, transparent: true, depthWrite: false, renderOrder: -1.5, z: -0.55, tier };
          b.setFill(a, tri, idx, { ...look, color: first, layer: 0 });
          b.setFill(c, tri, idx, { ...look, color: second, layer: 1 });
          b.flush();
          const ro = (color: string) => b.chunksOf().find((ch) => ch.key.startsWith(`${color}|`))!.obj!.renderOrder;
          expect(ro(second), `${first} then ${second} at ${opacity}, tier ${tier}`).toBeGreaterThan(ro(first));
          expect(ro(second)).toBeLessThan(-1.5 + 0.01);
          b.dispose();
        }
  });

  it('a fill layer outranks the colour hash and stays inside its kind slot', () => {
    for (const key of ['a', 'b', 'c', 'zzz', '#e4efd8|1|t|-1.5|-0.55|0|0'])
      for (let layer = 0; layer < 20; layer++) {
        const v = lookDrawRank(0, 0, 0, key, layer);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThan(DRAW_RANK_STEP);
        if (layer > 0 && layer < 16) for (const other of ['a', 'b', 'c', 'zzz']) expect(v).toBeGreaterThan(lookDrawRank(0, 0, 0, other, layer - 1));
      }
  });

  it('a look rank stays inside its caller renderOrder band and orders tiers', () => {
    for (const ro of [-4, -1.9, -1.6, 0, 2])
      for (const t of [0, 1, 2])
        for (const kind of [0, 1] as const) {
          const v = lookDrawRank(ro, t, kind, `k${ro}${t}${kind}`);
          expect(v).toBeGreaterThanOrEqual(ro);
          expect(v).toBeLessThan(ro + 0.01);
          if (t > 0) expect(v).toBeGreaterThan(lookDrawRank(ro, t - 1, 1, 'any other look'));
        }
  });
});
