// @vitest-environment jsdom
/**
 * Batch sync (incremental scale stage 7, useBatchSync.ts, solidPlan.ts): a
 * layer's fully batched solids are registered from one layout effect, only a
 * changed item reaches the batcher, and the rest render as SolidMesh with the
 * same plan SolidMesh computes. Stage 1: a change of pick alone is a
 * setPick, checked against a from-scratch plan.
 */
import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FLAG_SHOWN, SolidBatcher, batchEntryAtVertex, decodeBucket, faceClassKey, faceClassOf, linearRgb, type EdgeBucketOut } from '../src/render/scene3d/solidBatch';
import { makeEdgeMaterial } from '../src/render/scene3d/batchMaterials';
import { GhostOthersContext } from '../src/render/scene3d/ghostOthers';
import { COLORS } from '../src/render/edgeStyle';
import { buildStoreBody } from '../src/render/scene3d/bodyStore';
import { solidBatchPlan, solidFlags, type PlanStyle } from '../src/render/scene3d/solidPlan';
import { BatchSync, PARKED_KEEP, sameSyncItem, type SyncItem } from '../src/render/scene3d/useBatchSync';
import { SolidBatchContext } from '../src/render/scene3d/SolidBatchLayer';

vi.mock('@react-three/fiber', () => ({ flushSync: <R,>(fn: () => R): R => fn(), useThree: () => ({}) }));
const { useBatchSync } = await import('../src/render/scene3d/useBatchSync');

afterEach(() => cleanup());

const cube = (dx = 0) => ({
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1].map((v, i) => (i % 3 === 0 ? v + dx : v))),
  indices: new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]),
});
const BODY = buildStoreBody(cube(), 30);
const BODY2 = buildStoreBody(cube(4), 30);
const STYLE: PlanStyle = { faceStyle: 'by-material', edges: true, edgeWidth: 1, shadows: true };
const item = (key: string, patch: Partial<SyncItem> = {}): SyncItem => ({ key, body: BODY, color: '#888888', metalness: 0.05, roughness: 0.85, opacity: 1, ...patch });

describe('solidFlags agree with the full plan', () => {
  it('for every face style, edges on and off, selection, ghost, glass, pick, unbatched faces and batcher presence', () => {
    let n = 0;
    for (const faceStyle of ['by-material', 'white', 'transparent', 'wireframe'] as const)
      for (const edges of [true, false])
        for (const selected of [false, true])
          for (const ghostKind of ['none', 'focus', 'edit'] as const)
            for (const opacity of [1, 0.4])
              for (const pickable of [false, true])
                for (const unbatchedFaces of [false, true])
                for (const hasBatcher of [true, false]) {
                  const ghost = ghostKind !== 'none';
                  const p = item('k', { selected, ghost, ghostEdges: ghostKind === 'edit', opacity, pickable, unbatchedFaces });
                  const s = { ...STYLE, faceStyle, edges };
                  const full = solidBatchPlan(p, s, true, hasBatcher);
                  const f = solidFlags(p, s, true, hasBatcher);
                  expect(f.fullyBatched).toBe(full.fullyBatched);
                  expect(f.batchEdges).toBe(!!full.spec);
                  // Unbatched faces (imported models): never a face in the batch, shown or ghost.
                  if (unbatchedFaces) expect(full.spec?.face ?? null).toBeNull();
                  n++;
                }
    expect(n).toBe(768);
  });
});

describe('BatchSync', () => {
  it('registers fully batched items once; an unchanged list sets nothing; a moved item sets one', () => {
    const b = new SolidBatcher();
    const set = vi.spyOn(b, 'set');
    const sync = new BatchSync(b);
    const items = [item('a'), item('b', { position: [1, 0, 0] }), item('c', { pickable: true })];
    const { batched, own } = sync.split(items, STYLE);
    expect(batched.map((x) => x.key)).toEqual(['a', 'b']);
    expect(own.map((x) => x.key)).toEqual(['c']); // a pickable solid keeps its own faces
    // Stage 9: glass batches (see-through buckets).
    expect(sync.split([item('g', { opacity: 0.5 })], STYLE).batched).toHaveLength(1);
    sync.apply(batched, STYLE);
    expect(set).toHaveBeenCalledTimes(2);
    expect(b.size).toBe(2);
    // New item objects with equal fields: nothing reaches the batcher.
    sync.apply([item('a'), item('b', { position: [1, 0, 0] })], STYLE);
    expect(set).toHaveBeenCalledTimes(2);
    expect(sync.last).toMatchObject({ set: 0, kept: 2, removed: 0 });
    sync.apply([item('a'), item('b', { position: [2, 0, 0] })], STYLE);
    expect(set).toHaveBeenCalledTimes(3);
    sync.apply([item('a', { body: BODY2 }), item('b', { position: [2, 0, 0] })], STYLE);
    expect(set).toHaveBeenCalledTimes(4);
    // A style change re-registers every item.
    sync.apply([item('a', { body: BODY2 }), item('b', { position: [2, 0, 0] })], { ...STYLE, edgeWidth: 2 });
    expect(set).toHaveBeenCalledTimes(6);
    // A dropped key is parked (stage 9): hidden, its slots kept.
    sync.apply([item('a', { body: BODY2 })], STYLE);
    expect(b.size).toBe(2);
    expect(sync.parkedCount).toBe(1);
    expect(sync.last).toMatchObject({ parked: 1, removed: 0 });
    // It comes back under the same token, revived by a palette write.
    b.flush();
    b.merges = 0;
    sync.apply([item('a', { body: BODY2 }), item('b', { position: [2, 0, 0] })], STYLE);
    expect(b.size).toBe(2);
    expect(sync.parkedCount).toBe(0);
    b.flush();
    expect(b.merges).toBe(0);
    sync.dispose();
    expect(b.size).toBe(0);
  });

  it('keeps at most PARKED_KEEP parked keys; the oldest leave the batcher for good', () => {
    const b = new SolidBatcher();
    const sync = new BatchSync(b);
    const many = Array.from({ length: PARKED_KEEP + 88 }, (_, i) => item(`k${i}`, { position: [i, 0, 0] }));
    sync.apply(many, STYLE);
    sync.apply([], STYLE);
    expect(sync.parkedCount).toBe(PARKED_KEEP);
    expect(sync.last).toMatchObject({ parked: PARKED_KEEP + 88, removed: 88 });
    expect(b.size).toBe(PARKED_KEEP);
    // The oldest went; a newer one comes back under its parked token.
    sync.apply([many[PARKED_KEEP + 87]], STYLE);
    expect(b.size).toBe(PARKED_KEEP);
    expect(sync.parkedCount).toBe(PARKED_KEEP - 1);
  });

  it('the spec it registers is the one SolidMesh would register', () => {
    const b = new SolidBatcher();
    const set = vi.spyOn(b, 'set');
    const sync = new BatchSync(b);
    const it = item('a', { position: [3, 4, 5], rotation: [0, 0, 0.5], renoTint: '#ff0000' });
    sync.apply([it], STYLE);
    const spec = set.mock.calls[0][1];
    const ref = solidBatchPlan(it, STYLE, true, true).spec!;
    expect({ ...spec, matrix: Array.from(spec.matrix.elements) }).toEqual({ ...ref, matrix: Array.from(ref.matrix.elements) });
  });

  it('sameSyncItem reads every field the plan reads', () => {
    const base = item('a', { position: [1, 2, 3], rotation: [0, 0, 1], scale: [1, 1, 1] });
    const patches: Partial<SyncItem>[] = [
      { body: BODY2 },
      { color: '#000000' },
      { renoTint: '#ff0000' },
      { metalness: 0.5 },
      { roughness: 0.1 },
      { opacity: 0.9 },
      { selected: true },
      { ghost: true },
      { ghostEdges: true },
      { mapOn: true },
      { alphaBlend: true },
      { pickable: true },
      { position: [1, 2, 4] },
      { rotation: [0, 0, 2] },
      { scale: [-1, 1, 1] },
    ];
    for (const p of patches) expect(sameSyncItem(base, { ...base, ...p }), JSON.stringify(Object.keys(p))).toBe(false);
    expect(sameSyncItem(base, { ...base, position: [1, 2, 3] })).toBe(true);
  });
});

describe('useBatchSync', () => {
  it('registers from one layout effect, returns the own-drawn items, and leaves the batcher on unmount', () => {
    const b = new SolidBatcher();
    const seen: string[][] = [];
    const Layer = ({ items }: { items: SyncItem[] }) => {
      const own = useBatchSync('test', items, STYLE);
      seen.push(own.map((x) => x.key));
      return null;
    };
    const tree = (items: SyncItem[]) => createElement(SolidBatchContext.Provider, { value: b }, createElement(Layer, { items }));
    const r = render(tree([item('a'), item('b', { selected: true })]));
    expect(b.size).toBe(1);
    expect(seen.at(-1)).toEqual(['b']);
    act(() => r.rerender(tree([item('a'), item('b')])));
    expect(b.size).toBe(2);
    expect(seen.at(-1)).toEqual([]);
    r.unmount();
    expect(b.size).toBe(0);
  });

  it('without a batcher every item is returned and nothing registers', () => {
    const seen: string[][] = [];
    const Layer = () => {
      seen.push(useBatchSync('test', [item('a'), item('b')], STYLE).map((x) => x.key));
      return null;
    };
    render(createElement(Layer));
    expect(seen.at(-1)).toEqual(['a', 'b']);
  });
});

describe('ghost outlines: free form edit keeps them white, member focus draws none', () => {
  const WIDE: PlanStyle = { ...STYLE, edgeWidth: 2 };

  it('the plan of a free form edit ghost: ghost faces, an opaque white outline at the edge width', () => {
    const shown = solidBatchPlan(item('k'), WIDE, true, true);
    const plan = solidBatchPlan(item('k', { ghost: true, ghostEdges: true }), WIDE, true, true);
    expect(plan.fullyBatched).toBe(true);
    expect(plan.edgesOn).toBe(true);
    expect(plan.spec!.ghost).toBe(true);
    expect(plan.spec!.edge).toEqual({ color: '#ffffff', width: 2 });
    expect(COLORS.ghostEdge3d).toBe('#ffffff');
    // The outline is the shown one's points, and the faces keep the shown class: entering the mode writes texels only.
    expect(plan.spec!.edgePoints).toBe(shown.spec!.edgePoints);
    expect(faceClassKey(faceClassOf(plan.spec!.face!))).toBe(faceClassKey(faceClassOf(shown.spec!.face!)));
    expect(plan.spec!.pick).toBeUndefined();
  });

  it('the member-focus ghost keeps its look: faces only, no outline, in every style', () => {
    for (const faceStyle of ['by-material', 'white', 'transparent', 'wireframe'] as const)
      for (const edges of [true, false]) {
        const plan = solidBatchPlan(item('k', { ghost: true }), { ...WIDE, faceStyle, edges }, true, true);
        expect(plan.edgesOn).toBe(false);
        expect(plan.spec!.ghost).toBe(true);
        expect(plan.spec!.edge).toBeNull();
        expect(plan.spec!.edgePoints).toBeNull();
        expect(plan.spec!.face).not.toBeNull();
      }
  });

  it('a free form edit ghost follows the style: no outline while edges are off, one in wireframe', () => {
    const g = item('k', { ghost: true, ghostEdges: true });
    expect(solidBatchPlan(g, { ...WIDE, edges: false }, true, true).spec!.edge).toBeNull();
    expect(solidBatchPlan(g, { ...WIDE, edges: false, faceStyle: 'wireframe' }, true, true).spec!.edge).toEqual({ color: '#ffffff', width: 2 });
  });

  it('unbatched faces (imported models): the white outline batches alone, the ghost faces draw on their own', () => {
    const plan = solidBatchPlan(item('k', { ghost: true, ghostEdges: true, unbatchedFaces: true }), WIDE, true, true);
    expect(plan.fullyBatched).toBe(false);
    expect(plan.batchFaces).toBe(false);
    expect(plan.spec!.geom).toBeNull();
    expect(plan.spec!.face).toBeNull();
    expect(plan.spec!.edge).toEqual({ color: '#ffffff', width: 2 });
    // Member focus: nothing of it batches, as before.
    expect(solidBatchPlan(item('k', { ghost: true, unbatchedFaces: true }), WIDE, true, true).spec).toBeNull();
  });

  it('GhostOthersContext turns every item of a layer into a ghost with a white outline by texel writes alone', () => {
    const b = new SolidBatcher();
    const Layer = ({ items }: { items: SyncItem[] }) => {
      useBatchSync('test', items, WIDE);
      return null;
    };
    const items = [item('a'), item('b', { position: [3, 0, 0] })];
    const tree = (ghost: boolean) =>
      createElement(GhostOthersContext.Provider, { value: ghost }, createElement(SolidBatchContext.Provider, { value: b }, createElement(Layer, { items })));
    const outline = () =>
      b
        .snapshot()
        .filter((o) => o.kind === 'edge')
        .flatMap((o) => decodeBucket(o).filter((s) => s.flag === FLAG_SHOWN));
    const faceCounts = () => b.snapshot().filter((o) => o.kind === 'face').map((o) => [o.counts.shown, o.counts.ghost]);
    const r = render(tree(false));
    b.flush();
    const dark = outline();
    expect(dark.map((s) => s.rgb)).toEqual(items.map(() => linearRgb(COLORS.edge3d).map((x) => Math.fround(x))));
    expect(faceCounts()).toEqual([[2, 0]]);
    const merges = b.merges;
    const inPlace = b.inPlace;
    act(() => r.rerender(tree(true)));
    b.flush();
    // No geometry is rebuilt or rewritten; the same segments draw in white, the faces in the ghost pass.
    expect(b.merges).toBe(merges);
    expect(b.inPlace).toBe(inPlace);
    expect(faceCounts()).toEqual([[0, 2]]);
    const white = outline();
    expect(white.map((s) => s.rgb)).toEqual(items.map(() => [1, 1, 1]));
    expect(white.map((s) => s.data)).toEqual(dark.map((s) => s.data));
    // The edge bucket's material is the opaque fat line at the style's width.
    const edgeOut = b.snapshot().find((o) => o.kind === 'edge') as EdgeBucketOut;
    const m = makeEdgeMaterial(edgeOut, 800, 600);
    expect([m.transparent, m.opacity, m.linewidth]).toEqual([false, 1, 2]);
    m.dispose();
    act(() => r.rerender(tree(false)));
    b.flush();
    expect(b.merges).toBe(merges);
    expect(faceCounts()).toEqual([[2, 0]]);
    expect(outline().map((s) => s.rgb)).toEqual(dark.map((s) => s.rgb));
    r.unmount();
  });

  it('a member-focus item of a layer outside the context draws no outline', () => {
    const b = new SolidBatcher();
    const sync = new BatchSync(b);
    const items = [item('a', { ghost: true })];
    sync.apply(sync.split(items, WIDE).batched, WIDE);
    b.flush();
    expect(b.snapshot().filter((o) => o.kind === 'edge')).toEqual([]);
    expect(b.snapshot().filter((o) => o.kind === 'face').map((o) => [o.counts.shown, o.counts.ghost])).toEqual([[0, 1]]);
  });
});

describe('BatchSync picks (stage 1)', () => {
  const cand = (id: string) => ({ kind: 'wall' as const, id });
  /** What each shown face slot of the batcher would select, as `key -> candidate id or null`, read through the buckets. */
  const picksInBuckets = (b: SolidBatcher): string[] => {
    const out: string[] = [];
    for (const o of b.snapshot()) {
      if (o.kind !== 'face') continue;
      const pal = o.palette.image.data as unknown as Float32Array;
      const seen = new Set<number>();
      const slots = o.geometry.getAttribute('batchSlot');
      for (let v = 0; v < o.geometry.drawRange.count; v++) {
        const s = slots.getX(v);
        if (seen.has(s) || pal[s * 4 + 3] !== FLAG_SHOWN) continue;
        seen.add(s);
        const p = batchEntryAtVertex(o, v)?.spec.pick;
        out.push(p === undefined ? 'absent' : p === null ? 'null' : p.candidate && 'id' in p.candidate ? p.candidate.id : 'none');
      }
    }
    return out.sort();
  };
  /** The same, from scratch: the plan of every fully batched item. */
  const picksFromScratch = (items: SyncItem[], style: PlanStyle): string[] =>
    items
      .filter((it) => solidFlags(it, style, true, true).fullyBatched && !it.ghost && style.faceStyle !== 'wireframe')
      .map((it) => {
        const p = solidBatchPlan(it, style, true, true).spec!.pick;
        return p === undefined ? 'absent' : p === null ? 'null' : p.candidate && 'id' in p.candidate ? p.candidate.id : 'none';
      })
      .sort();

  it('a change of pick alone is a setPick, never a set; the buckets agree with a from-scratch plan', () => {
    let seed = 5;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const b = new SolidBatcher();
    const set = vi.spyOn(b, 'set');
    const setPick = vi.spyOn(b, 'setPick');
    const sync = new BatchSync(b);
    const keys = Array.from({ length: 12 }, (_, i) => `k${i}`);
    const pickOf = () => {
      const r = rnd();
      return r < 0.2 ? null : r < 0.3 ? undefined : cand(rnd() < 0.5 ? 'p' : 'q');
    };
    let items = keys.map((k, i) => item(k, { position: [i * 3, 0, 0], pick: pickOf() }));
    sync.apply(sync.split(items, STYLE).batched, STYLE);
    b.flush();
    expect(picksInBuckets(b)).toEqual(picksFromScratch(items, STYLE));
    for (let round = 0; round < 40; round++) {
      const before = set.mock.calls.length;
      const picksBefore = setPick.mock.calls.length;
      // Fresh candidate objects every round (as a render builds them).
      let changed = 0;
      items = items.map((it) => {
        if (rnd() < 0.3) {
          changed++;
          return { ...it, pick: pickOf() };
        }
        return { ...it, pick: it.pick ? cand((it.pick as { id: string }).id) : it.pick };
      });
      sync.apply(sync.split(items, STYLE).batched, STYLE);
      b.flush();
      expect(set.mock.calls.length).toBe(before);
      expect(setPick.mock.calls.length - picksBefore).toBeLessThanOrEqual(changed);
      expect(picksInBuckets(b), `round ${round}`).toEqual(picksFromScratch(items, STYLE));
    }
    expect(setPick).toHaveBeenCalled();
  });
});
