/**
 * 3D solid batching (solidBatch.ts): merged buckets draw the same world-space
 * faces and edges the per-solid path drew. Stage 9: palette buckets by class
 * and cell; colour, hides and ghosts are texel writes, same-size moves are
 * written in place, and an oracle fuzz compares every flush with a merge from
 * scratch.
 */
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  CELL_MM,
  FLAG_GHOST,
  FLAG_HIDDEN,
  FLAG_SHOWN,
  SolidBatcher,
  VERTEX_CAP,
  decodeBucket,
  edgePointCount,
  faceClassKey,
  faceClassOf,
  linearRgb,
  mergeEdges,
  mergeFaces,
  placementMatrix,
  type BatchEntrySpec,
  type BufferRead,
  type EdgeBucketOut,
  type EdgeSource,
  type FaceBucketOut,
  type FaceLook,
} from '../src/render/scene3d/solidBatch';
import { bucketRaycast } from '../src/render/scene3d/bucketPick';

const LOOK: FaceLook = { color: '#94a3b8', metalness: 0.05, roughness: 0.85, polygonOffset: true, castShadow: false, receiveShadow: false };
const EDGE = { color: '#1e293b', width: 1 };

/** One triangle in the XY plane, normal +Z, non-indexed. */
const tri = (): THREE.BufferGeometry => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
  return g;
};

const spec = (over: Partial<BatchEntrySpec> = {}): BatchEntrySpec => ({
  geom: tri(),
  face: LOOK,
  edgePoints: [
    [0, 0, 0],
    [1, 0, 0],
  ],
  edge: EDGE,
  matrix: new THREE.Matrix4(),
  ...over,
});

const freshSpec = spec;
const faces = (b: SolidBatcher) => b.snapshot().filter((x): x is FaceBucketOut => x.kind === 'face');
const edges = (b: SolidBatcher) => b.snapshot().filter((x): x is EdgeBucketOut => x.kind === 'edge');

/** World positions of a mesh drawn the per-solid way (group position+rotation, mesh scale). */
const drawnPositions = (g: THREE.BufferGeometry, position: [number, number, number], rotation: [number, number, number], scale: [number, number, number]) => {
  const group = new THREE.Group();
  group.position.set(...position);
  group.rotation.set(...rotation);
  const mesh = new THREE.Mesh(g);
  mesh.scale.set(...scale);
  group.add(mesh);
  group.updateMatrixWorld(true);
  const pos = g.getAttribute('position');
  const out: number[] = [];
  for (let i = 0; i < pos.count; i++) out.push(...new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).toArray());
  return out;
};

describe('placementMatrix', () => {
  it('matches a group(position, rotation) holding a mesh(scale)', () => {
    const p: [number, number, number] = [100, -50, 3000];
    const r: [number, number, number] = [0, 0, 0.7];
    const s: [number, number, number] = [-1, 1, 1];
    const g = tri();
    const merged = mergeFaces([{ geom: g, matrix: placementMatrix(p, r, s) }]);
    // Mirrored: corners come out 0, 2, 1.
    const want = drawnPositions(g, p, r, s);
    const got = Array.from(merged.getAttribute('position').array as Float32Array);
    const reordered = [...want.slice(0, 3), ...want.slice(6, 9), ...want.slice(3, 6)];
    got.forEach((v, i) => expect(v).toBeCloseTo(reordered[i], 3));
  });
  it('is the identity with no placement', () => {
    expect(placementMatrix().equals(new THREE.Matrix4())).toBe(true);
  });
});

describe('mergeFaces', () => {
  it('keeps the winding facing its normal, also under a mirror', () => {
    for (const s of [
      [1, 1, 1],
      [-1, 1, 1],
    ] as [number, number, number][]) {
      const m = mergeFaces([{ geom: tri(), matrix: placementMatrix(undefined, undefined, s) }]);
      const p = m.getAttribute('position');
      const a = new THREE.Vector3().fromBufferAttribute(p, 0);
      const b = new THREE.Vector3().fromBufferAttribute(p, 1);
      const c = new THREE.Vector3().fromBufferAttribute(p, 2);
      const faceN = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
      const n = new THREE.Vector3().fromBufferAttribute(m.getAttribute('normal') as THREE.BufferAttribute, 0);
      expect(faceN.dot(n)).toBeCloseTo(1, 6);
    }
  });
  it('expands an indexed geometry and rotates its normals', () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
    g.setIndex([0, 1, 2, 1, 3, 2]);
    const m = mergeFaces([{ geom: g, matrix: placementMatrix(undefined, [Math.PI / 2, 0, 0]) }]);
    expect(m.getAttribute('position').count).toBe(6);
    const n = new THREE.Vector3().fromBufferAttribute(m.getAttribute('normal') as THREE.BufferAttribute, 0);
    expect(n.x).toBeCloseTo(0, 6);
    expect(n.y).toBeCloseTo(-1, 6);
    expect(n.z).toBeCloseTo(0, 6);
  });
  it('carries the union of the transformed local boxes, as Box3.setFromObject saw per mesh', () => {
    const a = tri();
    const b = tri();
    const ma = placementMatrix([10, 0, 0], [0, 0, 0.5]);
    const mb = placementMatrix([0, 20, 5], [0, 0, -1.1], [-1, 1, 1]);
    const merged = mergeFaces([
      { geom: a, matrix: ma },
      { geom: b, matrix: mb },
    ]);
    const want = new THREE.Box3();
    for (const [g, m] of [
      [a, ma],
      [b, mb],
    ] as const) {
      const mesh = new THREE.Mesh(g);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(m);
      mesh.updateMatrixWorld(true);
      want.union(new THREE.Box3().setFromObject(mesh));
    }
    const got = new THREE.Box3().setFromObject(new THREE.Mesh(merged));
    expect(got.min.distanceTo(want.min)).toBeLessThan(1e-6);
    expect(got.max.distanceTo(want.max)).toBeLessThan(1e-6);
  });
});

describe('mergeEdges', () => {
  it('places edge points by the same matrix, scale included', () => {
    const pts = mergeEdges([{ edgePoints: [[1, 2, 3]], matrix: placementMatrix([10, 0, 0], undefined, [-1, 1, 2]) }]);
    expect(pts).toEqual([9, 2, 6]);
  });
});


// ------------------------------------------------------------------ stage 9: palette buckets


describe('SolidBatcher (palette buckets)', () => {
  it('one class in one cell is one face and one edge bucket, whatever the colours', () => {
    const b = new SolidBatcher();
    for (let i = 0; i < 10; i++) b.set({}, spec({ face: { ...LOOK, color: i % 2 ? '#ff0000' : '#00ff00' }, matrix: placementMatrix([i, 0, 0]) }));
    expect(b.flush()).toBe(true);
    expect(faces(b)).toHaveLength(1);
    expect(edges(b)).toHaveLength(1);
    expect(faces(b)[0].geometry.drawRange.count).toBe(30);
    expect(edges(b)[0].geometry.instanceCount).toBe(10);
    const slots = decodeBucket(faces(b)[0]);
    expect(new Set(slots.map((s) => s.rgb.map((x) => x.toFixed(4)).join()))).toHaveProperty('size', 2);
  });

  it('splits by class and by 32 m cell; see-through faces get their own buckets', () => {
    const b = new SolidBatcher();
    b.set({}, spec());
    b.set({}, spec({ face: { ...LOOK, roughness: 0.5 } }));
    b.set({}, spec({ matrix: placementMatrix([CELL_MM + 10, 0, 0]) }));
    b.set({}, spec({ face: { ...LOOK, opacity: 0.4, renderOrder: 1 } }));
    b.set({}, spec({ edge: { color: EDGE.color, width: 2 } }));
    b.flush();
    expect(faces(b).filter((f) => !f.glass)).toHaveLength(3);
    expect(faces(b).filter((f) => f.glass)).toHaveLength(1);
    expect(faces(b).find((f) => f.glass)!.look.renderOrder).toBe(1);
    expect(edges(b)).toHaveLength(3);
  });

  it('splits a class over buckets of at most VERTEX_CAP vertices', () => {
    const b = new SolidBatcher();
    const g = tri();
    for (let i = 0; i < VERTEX_CAP / 3 + 1; i++) b.set({}, spec({ geom: g, edgePoints: null, edge: null }));
    b.flush();
    expect(faces(b)).toHaveLength(2);
  });

  it('a colour change and a park are palette writes; a revive with the same body is one too', () => {
    const b = new SolidBatcher();
    const t = {};
    const g = tri();
    const m = placementMatrix([1, 2, 3]);
    b.set(t, spec({ geom: g, matrix: m }));
    b.set({}, spec({ geom: g, matrix: placementMatrix([5, 0, 0]) }));
    b.flush();
    const out = b.snapshot();
    const listener = vi.fn();
    const onPaint = vi.fn();
    b.subscribe(listener);
    b.onPaint = onPaint;
    b.merges = 0;
    b.set(t, spec({ geom: g, matrix: m, face: { ...LOOK, color: '#ff0000' } }));
    expect(b.flush()).toBe(true);
    b.park(t);
    b.flush();
    expect(b.isParked(t)).toBe(true);
    expect(decodeBucket(faces(b)[0]).find((s) => s.flag === FLAG_HIDDEN)).toBeTruthy();
    b.set(t, spec({ geom: g, matrix: m }));
    b.flush();
    expect(b.merges).toBe(0);
    expect(b.snapshot()).toBe(out);
    expect(listener).not.toHaveBeenCalled();
    expect(onPaint).toHaveBeenCalledTimes(3);
    expect(decodeBucket(faces(b)[0]).every((s) => s.flag === FLAG_SHOWN)).toBe(true);
  });

  it('a move with the same vertex count is written in place; a new body of another size re-merges', () => {
    const b = new SolidBatcher();
    const g = tri();
    const t = {};
    b.set(t, spec({ geom: g }));
    b.flush();
    const geom = faces(b)[0].geometry;
    b.merges = 0;
    b.set(t, spec({ geom: g, matrix: placementMatrix([0, 500, 0]) }));
    b.flush();
    expect(b.merges).toBe(0);
    expect(faces(b)[0].geometry).toBe(geom);
    expect(geom.boundingBox!.max.y).toBeCloseTo(501, 6);
    const pos = geom.getAttribute('position') as THREE.BufferAttribute;
    expect(pos.updateRanges.length).toBeGreaterThan(0);
    const quad = new THREE.PlaneGeometry(1, 1);
    b.set(t, spec({ geom: quad, matrix: placementMatrix([0, 500, 0]) }));
    b.flush();
    expect(b.merges).toBeGreaterThan(0);
    expect(faces(b)[0].geometry).not.toBe(geom);
  });

  it('the bounding box covers only shown slots; the ghost geometry only ghosts', () => {
    const b = new SolidBatcher();
    const a = {};
    const c = {};
    b.set(a, spec({ matrix: placementMatrix([0, 0, 0]) }));
    b.set(c, spec({ matrix: placementMatrix([100, 0, 0]) }));
    b.flush();
    expect(faces(b)[0].geometry.boundingBox!.max.x).toBeCloseTo(101, 6);
    b.park(c);
    b.flush();
    expect(faces(b)[0].geometry.boundingBox!.max.x).toBeCloseTo(1, 6);
    b.set(c, spec({ matrix: placementMatrix([100, 0, 0]), ghost: true, edgePoints: null, edge: null }));
    b.flush();
    const f = faces(b)[0];
    expect(f.counts.ghost).toBe(1);
    expect(f.ghostGeometry.boundingBox!.min.x).toBeCloseTo(100, 6);
    expect(f.geometry.boundingBox!.max.x).toBeCloseTo(1, 6);
  });

  it('dead slots go at the next re-merge once they pass a share; parked ones only past the larger share', () => {
    const b = new SolidBatcher();
    b.compactFloor = 0;
    const g = tri();
    const tokens = Array.from({ length: 8 }, () => ({}));
    tokens.forEach((t, i) => b.set(t, spec({ geom: g, edgePoints: null, edge: null, matrix: placementMatrix([i, 0, 0]) })));
    b.flush();
    b.merges = 0;
    b.remove(tokens[0]);
    b.flush();
    expect(b.merges).toBe(0);
    b.remove(tokens[1]);
    b.remove(tokens[2]);
    b.flush();
    expect(b.merges).toBe(1);
    expect(faces(b)[0].geometry.drawRange.count).toBe(15);
    b.merges = 0;
    b.park(tokens[3]);
    b.park(tokens[4]);
    b.flush();
    expect(b.merges).toBe(0);
    b.park(tokens[5]);
    b.flush();
    expect(b.merges).toBe(1);
    expect(faces(b)[0].geometry.drawRange.count).toBe(6);
    // A parked entry whose slot was dropped comes back by appending.
    b.set(tokens[3], spec({ geom: g, edgePoints: null, edge: null, matrix: placementMatrix([3, 0, 0]) }));
    b.flush();
    expect(faces(b)[0].geometry.drawRange.count).toBe(9);
  });

  it('below the compaction floor a small bucket keeps its dead and parked slots (a hide stays a palette write)', () => {
    const b = new SolidBatcher();
    const g = tri();
    const tokens = Array.from({ length: 4 }, () => ({}));
    tokens.forEach((t, i) => b.set(t, spec({ geom: g, edgePoints: null, edge: null, matrix: placementMatrix([i, 0, 0]) })));
    b.flush();
    b.merges = 0;
    b.park(tokens[0]);
    b.park(tokens[1]);
    b.remove(tokens[2]);
    b.flush();
    expect(b.merges).toBe(0);
    expect(faces(b)[0].geometry.drawRange.count).toBe(12);
    expect(faces(b)[0].counts).toMatchObject({ shown: 1, hidden: 2, dead: 1 });
  });

  it('removing the last entry drops the bucket', () => {
    const b = new SolidBatcher();
    const t = {};
    b.set(t, spec());
    b.flush();
    b.remove(t);
    b.flush();
    expect(b.snapshot()).toEqual([]);
    expect(b.size).toBe(0);
  });

  it('calls onDirty once per burst and notifies subscribers on a structural flush', () => {
    const b = new SolidBatcher();
    const onDirty = vi.fn();
    const listener = vi.fn();
    b.onDirty = onDirty;
    b.subscribe(listener);
    b.set({}, spec());
    b.set({}, spec());
    expect(onDirty).toHaveBeenCalledTimes(1);
    b.flush();
    expect(listener).toHaveBeenCalledTimes(1);
    b.set({}, spec());
    expect(onDirty).toHaveBeenCalledTimes(2);
  });

  it('a ghost given an edge keeps its outline slot: white and shown by a texel write, no merge, no rewrite', () => {
    // A free form in edit: the plan hands every other solid a ghost spec with a white edge look.
    const b = new SolidBatcher();
    const a = {};
    // One body for every step, as a layer keeps it across the mode.
    const geom = tri();
    const spec = (over: Partial<BatchEntrySpec> = {}) => freshSpec({ geom, ...over });
    b.set(a, spec());
    b.flush();
    const dark = decodeBucket(edges(b)[0]).filter((s) => s.flag === FLAG_SHOWN);
    expect(dark.map((s) => s.rgb)).toEqual([linearRgb(EDGE.color).map((x) => Math.fround(x))]);
    const merges = b.merges;
    const inPlace = b.inPlace;
    b.set(a, spec({ ghost: true, edge: { color: '#ffffff', width: EDGE.width } }));
    b.flush();
    expect(b.merges).toBe(merges);
    expect(b.inPlace).toBe(inPlace);
    expect(faces(b)[0].counts).toMatchObject({ shown: 0, ghost: 1 });
    expect(edges(b)).toHaveLength(1);
    const white = decodeBucket(edges(b)[0]).filter((s) => s.flag === FLAG_SHOWN);
    expect(white.map((s) => s.rgb)).toEqual([[1, 1, 1]]);
    expect(white[0].data).toEqual(dark[0].data);
    // Member focus: the plan gives a ghost no edge, and its outline slot goes.
    b.set(a, spec({ ghost: true, edgePoints: null, edge: null }));
    b.flush();
    expect(edges(b).flatMap((o) => decodeBucket(o).filter((s) => s.flag === FLAG_SHOWN))).toEqual([]);
    // Back to shown: the dark outline again.
    b.set(a, spec());
    b.flush();
    const back = edges(b).flatMap((o) => decodeBucket(o).filter((s) => s.flag === FLAG_SHOWN));
    expect(back.map((s) => s.rgb)).toEqual(dark.map((s) => s.rgb));
  });

  it('a pass that turns on or off by texel writes alone notifies subscribers (stage 9 review fix)', () => {
    // Member focus: every solid of a bucket turns ghost. Same class and cell, so only texels move.
    const b = new SolidBatcher();
    const a = {};
    const c = {};
    const at = (x: number, ghost = false) => spec({ matrix: placementMatrix([x, 0, 0]), edgePoints: null, edge: null, ghost });
    b.set(a, at(0));
    b.set(c, at(100));
    b.flush();
    const listener = vi.fn();
    b.subscribe(listener);
    const merges = b.merges;
    b.set(a, at(0, true));
    b.set(c, at(100, true));
    b.flush();
    expect(b.merges).toBe(merges);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(faces(b)[0].counts).toMatchObject({ shown: 0, ghost: 2 });
    // Focus off: the main pass comes back, the ghost pass goes.
    b.set(a, at(0));
    b.set(c, at(100));
    b.flush();
    expect(listener).toHaveBeenCalledTimes(2);
    // A palette write that keeps the presence is not structural.
    b.set(a, at(0));
    b.set(c, { ...at(100), face: { ...LOOK, color: '#ff0000' } });
    b.flush();
    expect(listener).toHaveBeenCalledTimes(2);

    // A parked-only bucket, a structural flush elsewhere, then a revive by texel write.
    const b2 = new SolidBatcher();
    const t = {};
    b2.set(t, at(0));
    b2.flush();
    const l2 = vi.fn();
    b2.subscribe(l2);
    b2.park(t);
    b2.flush();
    expect(l2).toHaveBeenCalledTimes(1);
    b2.set({}, at(10 * CELL_MM));
    b2.flush();
    expect(l2).toHaveBeenCalledTimes(2);
    const merges2 = b2.merges;
    b2.set(t, at(0));
    b2.flush();
    expect(b2.merges).toBe(merges2);
    expect(l2).toHaveBeenCalledTimes(3);
  });

  it('a flush retires a replaced geometry and palette; only releaseRetired disposes them', () => {
    const b = new SolidBatcher();
    const t = {};
    b.set(t, spec());
    b.flush();
    const old = faces(b)[0];
    const disposed = vi.fn();
    old.geometry.addEventListener('dispose', disposed);
    old.palette.addEventListener('dispose', disposed);
    b.set(t, spec({ geom: new THREE.PlaneGeometry(1, 1) }));
    b.flush();
    expect(faces(b)[0].geometry).not.toBe(old.geometry);
    expect(disposed).not.toHaveBeenCalled();
    b.releaseRetired();
    expect(disposed).toHaveBeenCalledTimes(2);
    expect(b.retiredCount).toBe(0);
    b.dispose();
    expect(b.snapshot()).toEqual([]);
  });

  it('new edge points with the same values (a wall outline rebuilt per commit) write nothing', () => {
    const b = new SolidBatcher();
    const t = {};
    const pts = (): [number, number, number][] => [
      [0, 0, 0],
      [1, 0, 0],
    ];
    const g = tri();
    b.set(t, spec({ geom: g, edgePoints: pts() }));
    b.flush();
    b.merges = 0;
    const inPlace = b.inPlace;
    b.set(t, spec({ geom: g, edgePoints: pts() }));
    expect(b.flush()).toBe(false);
    expect(b.merges + b.inPlace - inPlace).toBe(0);
    b.set(t, spec({ geom: g, edgePoints: [[0, 0, 0], [2, 0, 0]] }));
    expect(b.flush()).toBe(true);
    expect(decodeBucket(edges(b)[0])[0].data).toEqual([0, 0, 0, 2, 0, 0]);
  });

  it('a budgeted flush defers only buckets never drawn, and finishes them later', () => {
    const b = new SolidBatcher();
    const g = tri();
    for (let i = 0; i < 40; i++) b.set({}, spec({ geom: g, edgePoints: null, edge: null, matrix: placementMatrix([i * CELL_MM, 0, 0]) }));
    b.flush(-1);
    expect(faces(b)).toHaveLength(1);
    expect(b.deferred).toBe(39);
    while (b.deferred > 0) b.flush(-1);
    expect(faces(b)).toHaveLength(40);
  });

  it('a style toggle swaps every on-screen entry into its new buckets in one budgeted flush (review fix)', () => {
    // Stage 9 review: shadows on re-keys every face entry into buckets never
    // drawn; a budgeted flush deferred most of them and the model blinked out
    // for about a dozen frames. Entries already on screen never wait.
    const b = new SolidBatcher();
    const g = tri();
    const ts: object[] = [];
    const at = (i: number, shadow: boolean) =>
      spec({ geom: g, face: { ...LOOK, castShadow: shadow, receiveShadow: shadow }, matrix: placementMatrix([i * CELL_MM, 0, 0]) });
    for (let i = 0; i < 40; i++) {
      ts.push({});
      b.set(ts[i], at(i, false));
    }
    b.flush();
    const shown = () => faces(b).reduce((n, o) => n + o.counts.shown, 0);
    expect(shown()).toBe(40);
    ts.forEach((t, i) => b.set(t, at(i, true)));
    b.flush(-1);
    expect(b.deferred).toBe(0);
    expect(shown()).toBe(40);
    expect(faces(b).every((o) => o.look.castShadow)).toBe(true);
    // Edges toggled on for solids on screen: the new edge buckets merge at once too.
    ts.forEach((t, i) => b.set(t, { ...at(i, true), edgePoints: [[0, 0, 0], [1, 0, 0]], edge: { color: '#1e293b', width: 1 } }));
    b.flush(-1);
    expect(b.deferred).toBe(0);
    expect(edges(b).reduce((n, o) => n + o.counts.shown, 0)).toBe(40);
    // A load of new entries still slices.
    for (let i = 0; i < 40; i++) b.set({}, spec({ geom: g, edgePoints: null, edge: null, matrix: placementMatrix([i * CELL_MM, 5 * CELL_MM, 0]) }));
    b.flush(-1);
    expect(b.deferred).toBeGreaterThan(30);
  });

  it('the raycast skips parked and ghost slots', () => {
    const b = new SolidBatcher();
    const near = {};
    const far = {};
    b.set(near, spec({ matrix: placementMatrix([0, 0, 10]) }));
    b.set(far, spec({ matrix: placementMatrix([0, 0, 0]) }));
    b.flush();
    const out = faces(b)[0];
    const mesh = new THREE.Mesh(out.geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    mesh.raycast = bucketRaycast(out);
    const rc = new THREE.Raycaster(new THREE.Vector3(0.2, 0.2, 100), new THREE.Vector3(0, 0, -1));
    expect(rc.intersectObject(mesh)[0].point.z).toBeCloseTo(10, 6);
    b.park(near);
    b.flush();
    expect(rc.intersectObject(mesh)[0].point.z).toBeCloseTo(0, 6);
    b.set(near, spec({ matrix: placementMatrix([0, 0, 10]), ghost: true, edgePoints: null, edge: null }));
    b.flush();
    expect(rc.intersectObject(mesh)).toHaveLength(1);
  });
});

// ------------------------------------------------------------------ the oracle

type Reg = Map<object, { spec: BatchEntrySpec; parked: boolean }>;

const f32 = (xs: ArrayLike<number>) => Array.from(Float32Array.from(xs as ArrayLike<number>));

/** What the registry must draw, computed from scratch: per entry its faces (world, with normals) and its segments. */
const expected = (reg: Reg) => {
  const out: string[] = [];
  for (const { spec: s, parked } of reg.values()) {
    if (parked) continue;
    if (s.geom && s.face) {
      const g = mergeFaces([{ geom: s.geom, matrix: s.matrix }]);
      const pos = g.getAttribute('position').array as Float32Array;
      const nor = g.getAttribute('normal').array as Float32Array;
      const data: number[] = [];
      for (let v = 0; v < pos.length / 3; v++) data.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2], nor[v * 3], nor[v * 3 + 1], nor[v * 3 + 2]);
      const cls = faceClassKey(faceClassOf(s.face));
      out.push(`f|${cls}|${s.ghost ? FLAG_GHOST : FLAG_SHOWN}|${linearRgb(s.face.color).map((x) => Math.fround(x)).join()}|${f32(data).join()}`);
    }
    // A ghost given an edge look draws its outline as a shown one (free form edit ghosts).
    if (s.edge && s.edgePoints && edgePointCount(s.edgePoints) > 1) {
      const pts = mergeEdges([{ edgePoints: s.edgePoints, matrix: s.matrix }]);
      const n = Math.floor(pts.length / 6) * 6;
      out.push(`e|${s.edge.width}|${FLAG_SHOWN}|${linearRgb(s.edge.color).map((x) => Math.fround(x)).join()}|${f32(pts.slice(0, n)).join()}`);
    }
  }
  return out.sort();
};

/**
 * A model of what the GPU holds: three uploads a buffer whole the first time
 * and whenever its version moves with no update ranges, else only the ranges
 * (then clears them); a texture whole on every version change. Reading the
 * buckets through it catches an in-place write that forgot to flag its upload.
 */
class FakeGpu {
  private copies = new WeakMap<object, { version: number; data: Float32Array }>();
  read: BufferRead = (buf) => {
    const tex = (buf as THREE.DataTexture).isDataTexture;
    const src = (tex ? (buf as THREE.DataTexture).image.data : (buf as THREE.BufferAttribute).array) as Float32Array;
    const c = this.copies.get(buf);
    if (!c) {
      this.copies.set(buf, { version: buf.version, data: src.slice() });
      (buf as THREE.BufferAttribute).clearUpdateRanges?.();
      return this.copies.get(buf)!.data;
    }
    if (c.version !== buf.version) {
      c.version = buf.version;
      const ranges = tex ? [] : (buf as THREE.BufferAttribute).updateRanges;
      if (ranges.length === 0) c.data = src.slice();
      else for (const r of ranges) c.data.set(src.subarray(r.start, r.start + r.count), r.start);
      (buf as THREE.BufferAttribute).clearUpdateRanges?.();
    }
    return c.data;
  };
}

/** What the batcher's buckets draw (shown and ghost slots), decoded from the arrays and palettes (or the GPU model). */
const drawn = (b: SolidBatcher, gpu?: FakeGpu) => {
  const out: string[] = [];
  for (const o of b.snapshot()) {
    for (const s of decodeBucket(o, gpu?.read)) {
      if (s.flag !== FLAG_SHOWN && s.flag !== FLAG_GHOST) continue;
      const head = o.kind === 'edge' ? `e|${o.look.width}` : `f|${faceClassKey(o.look)}`;
      out.push(`${head}|${s.flag}|${s.rgb.join()}|${s.data.join()}`);
    }
  }
  return out.sort();
};

/** Every bucket's box is the union of its shown entries' world boxes. */
const boxesHold = (b: SolidBatcher, reg: Reg): boolean => {
  const want = new Map<string, THREE.Box3>();
  void reg;
  for (const o of b.snapshot()) {
    const box = new THREE.Box3();
    for (const s of decodeBucket(o)) {
      if (s.flag !== FLAG_SHOWN) continue;
      for (let i = 0; i < s.data.length; i += o.kind === 'face' ? 6 : 3) box.expandByPoint(new THREE.Vector3(s.data[i], s.data[i + 1], s.data[i + 2]));
    }
    want.set(o.id, box);
    const got = o.geometry.boundingBox!;
    if (box.isEmpty()) {
      if (!got.isEmpty()) return false;
      continue;
    }
    // Faces carry the transformed local box (it can be larger than the points); edges the tight one.
    // Float32 vertices sit within an ulp (about 0.004 at 40 m) of the float64 box.
    if (!got.clone().expandByScalar(0.01).containsBox(box)) return false;
    if (o.kind === 'edge' && !(got.min.equals(box.min) && got.max.equals(box.max))) return false;
  }
  return true;
};

describe('palette buckets == a from-scratch merge (oracle fuzz)', () => {
  it('600 seeded steps: add, move in place, reshape, recolour, restyle, park, revive, ghost, remove, sliced and full flushes', () => {
    let seed = 20261124;
    const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32);
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
    const shapes = [tri(), new THREE.BoxGeometry(1, 2, 3), new THREE.BoxGeometry(1, 2, 3).toNonIndexed(), new THREE.PlaneGeometry(2, 2)];
    const colours = ['#94a3b8', '#ff0000', '#00aa55', '#ffffff'];
    const looks: FaceLook[] = [LOOK, { ...LOOK, roughness: 0.4 }, { ...LOOK, opacity: 0.35 }, { ...LOOK, opacity: 0.5, renderOrder: 1, castShadow: false }];
    const edgeSets: EdgeSource[] = [
      [
        [0, 0, 0],
        [1, 0, 0],
        [0, 0, 0],
        [0, 1, 0],
      ],
      new Float32Array([0, 0, 0, 0, 0, 2, 1, 1, 1, 2, 2, 2]),
      [
        [0, 0, 0],
        [3, 0, 0],
        [3, 0, 0],
      ],
    ];
    const randSpec = (): BatchEntrySpec => {
      const ghost = rnd() < 0.1;
      const edges = !ghost && rnd() < 0.7;
      return {
        geom: rnd() < 0.9 ? pick(shapes) : null,
        face: { ...pick(looks), color: pick(colours) },
        edgePoints: edges ? pick(edgeSets) : null,
        edge: edges ? { color: pick(['#1e293b', '#ff00ff']), width: pick([1, 2]) } : null,
        matrix: placementMatrix(
          [Math.floor(rnd() * 5) * 20_000 + rnd() * 100, rnd() * 70_000, rnd() * 9_000],
          [0, 0, rnd() * 6],
          rnd() < 0.2 ? [-1, 1, 1] : undefined,
        ),
        ghost,
      };
    };
    const b = new SolidBatcher();
    // Small shapes: lower the floor so compaction runs in the fuzz too.
    b.compactFloor = 0;
    const gpu = new FakeGpu();
    const reg: Reg = new Map();
    const tokens: object[] = [];
    const counts: Record<string, number> = {};
    let compared = 0;
    let slicedChecks = 0;
    // Tokens on screen after the last flush: a sliced flush must still draw
    // each of them, in its current spec (review fix: a re-keyed entry that
    // was on screen never waits for a later slice).
    let onScreen = new Set<object>();
    const isLive = (t: object) => reg.has(t) && !reg.get(t)!.parked;
    // The snapshot consumer (SolidBatchBuckets) re-renders only on a notify and
    // mounts a bucket's main pass, ghost pass and edge line by the counts it
    // reads then. After every flush, what it last read must match the counts
    // (stage 9 review fix: a pass turned on or off by texel writes alone).
    const presence = (o: { counts: { shown: number; ghost: number } }) => `${o.counts.shown > 0}|${o.counts.ghost > 0}`;
    let seen = new Map<string, string>();
    let seenSnapshot = b.snapshot();
    b.subscribe(() => {
      seenSnapshot = b.snapshot();
      seen = new Map(seenSnapshot.map((o) => [o.id, presence(o)]));
    });
    let presenceChecks = 0;
    const consumerAgrees = () => {
      expect(b.snapshot()).toBe(seenSnapshot);
      for (const o of b.snapshot()) expect(seen.get(o.id), `${o.id}: the mounted passes lag the counts`).toBe(presence(o));
      presenceChecks++;
    };
    for (let step = 0; step < 600; step++) {
      const r = rnd();
      const live = tokens.filter((t) => reg.has(t));
      let op: string;
      if (live.length < 20 || r < 0.2) {
        op = 'add';
        const t = {};
        tokens.push(t);
        const s = randSpec();
        b.set(t, s);
        reg.set(t, { spec: s, parked: false });
      } else {
        const t = pick(live);
        const cur = reg.get(t)!;
        const s0 = cur.spec;
        const q = rnd();
        if (q < 0.25) {
          op = 'move';
          const s = { ...s0, matrix: placementMatrix([rnd() * 100_000, rnd() * 70_000, rnd() * 9_000]) };
          b.set(t, s);
          reg.set(t, { spec: s, parked: false });
        } else if (q < 0.35) {
          op = 'nudge'; // same cell, same body: written in place
          const s = { ...s0, matrix: s0.matrix.clone().multiply(placementMatrix([0.5, 0, 0])) };
          b.set(t, s);
          reg.set(t, { spec: s, parked: false });
        } else if (q < 0.45) {
          op = 'reshape';
          const s = { ...s0, geom: pick(shapes), edgePoints: s0.ghost ? null : pick([...edgeSets, null]) };
          b.set(t, s);
          reg.set(t, { spec: s, parked: false });
        } else if (q < 0.55) {
          op = 'recolour';
          const s = { ...s0, face: s0.face ? { ...s0.face, color: pick(colours) } : null };
          b.set(t, s);
          reg.set(t, { spec: s, parked: false });
        } else if (q < 0.62) {
          op = 'restyle';
          const s = { ...s0, face: { ...pick(looks), color: s0.face?.color ?? '#ffffff' } };
          b.set(t, s);
          reg.set(t, { spec: s, parked: false });
        } else if (q < 0.75) {
          op = 'park';
          b.park(t);
          reg.set(t, { spec: s0, parked: true });
        } else if (q < 0.85) {
          op = 'revive';
          b.set(t, s0);
          reg.set(t, { spec: s0, parked: false });
        } else if (q < 0.9) {
          op = 'ghost';
          const s = { ...s0, ghost: !s0.ghost, edgePoints: s0.ghost ? s0.edgePoints : null };
          b.set(t, s);
          reg.set(t, { spec: s, parked: false });
        } else {
          op = 'remove';
          b.remove(t);
          reg.delete(t);
        }
      }
      counts[op] = (counts[op] ?? 0) + 1;
      if (rnd() < 0.3) {
        // A sliced flush may leave never-drawn buckets for later; what is drawn is never stale.
        b.flush(-1);
        consumerAgrees();
        const want = new Set(expected(reg));
        const got = drawn(b, gpu);
        for (const d of got) expect(want.has(d)).toBe(true);
        const required = new Map<object, { spec: BatchEntrySpec; parked: boolean }>();
        for (const t of onScreen) if (isLive(t)) required.set(t, reg.get(t)!);
        const left = new Map<string, number>();
        for (const d of got) left.set(d, (left.get(d) ?? 0) + 1);
        for (const d of expected(required)) {
          const n = left.get(d) ?? 0;
          expect(n, `${op}: an entry on screen before the sliced flush is not drawn after it`).toBeGreaterThan(0);
          left.set(d, n - 1);
        }
        onScreen = new Set([...onScreen].filter(isLive));
        slicedChecks++;
      }
      if (rnd() < 0.5) {
        while (b.deferred > 0) b.flush(-1);
        b.flush();
        consumerAgrees();
        expect(drawn(b, gpu)).toEqual(expected(reg));
        expect(boxesHold(b, reg)).toBe(true);
        onScreen = new Set(tokens.filter(isLive));
        for (const o of b.snapshot()) {
          const n = decodeBucket(o).length;
          expect(o.counts.shown + o.counts.ghost + o.counts.hidden + o.counts.dead).toBeGreaterThanOrEqual(n > 0 ? 1 : 0);
        }
        compared++;
      }
    }
    b.flush();
    expect(drawn(b)).toEqual(expected(reg));
    expect(compared).toBeGreaterThan(200);
    expect(slicedChecks).toBeGreaterThan(100);
    expect(presenceChecks).toBe(compared + slicedChecks);
    // The incremental paths ran: texel writes, in-place writes, and fewer merges than flushes.
    expect(b.paints).toBeGreaterThan(100);
    expect(b.inPlace).toBeGreaterThan(50);
    for (const op of ['add', 'move', 'nudge', 'reshape', 'recolour', 'restyle', 'park', 'revive', 'ghost', 'remove']) expect(counts[op]).toBeGreaterThan(5);
  });
});
