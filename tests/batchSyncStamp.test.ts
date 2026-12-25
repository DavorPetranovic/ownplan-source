/**
 * Incremental scale stage 17: `BatchSync.apply` marks the keys it saw with a
 * stamp on the held entry (and takes an item it already holds, same object,
 * as unchanged) where it built a set of seen keys per apply.
 *
 * Oracle: the apply before this change, verbatim below. Both registries are
 * driven through the same seeded sequence of applies (items kept as the same
 * object, rebuilt with equal fields, moved, re-bodied, re-picked, dropped,
 * brought back, listed twice, style changes, more keys than PARKED_KEEP) and
 * must make the same batcher calls, in the same order, with equal specs and
 * the same stats.
 */
import { describe, expect, it } from 'vitest';
import { buildStoreBody } from '../src/render/scene3d/bodyStore';
import { solidBatchPlan, solidFlags, type PlanStyle } from '../src/render/scene3d/solidPlan';
import { batchPickOf, type SolidBatcher } from '../src/render/scene3d/solidBatch';
import { BatchSync, PARKED_KEEP, samePick, sameSyncItemBody, type BatchSyncStats, type SyncItem } from '../src/render/scene3d/useBatchSync';

const cube = (dx = 0) => ({
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1].map((v, i) => (i % 3 === 0 ? v + dx : v))),
  indices: new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]),
});
const BODIES = [buildStoreBody(cube(), 30), buildStoreBody(cube(4), 30), buildStoreBody(cube(9), 30)];
const STYLES: PlanStyle[] = [
  { faceStyle: 'by-material', edges: true, edgeWidth: 1, shadows: true },
  { faceStyle: 'white', edges: false, edgeWidth: 1, shadows: true },
];

const sameStyle = (a: PlanStyle, b: PlanStyle): boolean =>
  a.faceStyle === b.faceStyle && a.edges === b.edges && a.edgeWidth === b.edgeWidth && a.shadows === b.shadows;

/** BatchSync.apply before stage 17's stamp, verbatim but for the class shell. */
class OldBatchSync {
  private held = new Map<string, { token: object; item: SyncItem; style: PlanStyle }>();
  private parked = new Map<string, object>();
  last: BatchSyncStats = { set: 0, removed: 0, kept: 0, ms: 0 };
  constructor(private batcher: SolidBatcher) {}
  apply(batched: readonly SyncItem[], style: PlanStyle): void {
    let set = 0;
    let kept = 0;
    const seen = new Set<string>();
    for (const it of batched) {
      seen.add(it.key);
      const h = this.held.get(it.key);
      if (h && sameStyle(h.style, style) && sameSyncItemBody(h.item, it)) {
        if (!samePick(h.item.pick, it.pick)) {
          const f = solidFlags(it, style, true, true);
          this.batcher.setPick(h.token, f.batchFaces && !it.ghost && it.pick !== undefined ? batchPickOf(it.pick) : undefined);
        }
        h.item = it;
        kept++;
        continue;
      }
      const spec = solidBatchPlan(it, style, true, true).spec!;
      const back = h ? undefined : this.parked.get(it.key);
      if (back) this.parked.delete(it.key);
      const token = h?.token ?? back ?? {};
      this.batcher.set(token, spec);
      this.held.set(it.key, { token, item: it, style });
      set++;
    }
    let parked = 0;
    for (const [key, h] of this.held) {
      if (seen.has(key)) continue;
      this.batcher.park(h.token);
      this.parked.set(key, h.token);
      this.held.delete(key);
      parked++;
    }
    let removed = 0;
    const keep = Math.max(PARKED_KEEP, this.held.size >> 2);
    for (const [key, token] of this.parked) {
      if (this.parked.size <= keep) break;
      this.batcher.remove(token);
      this.parked.delete(key);
      removed++;
    }
    this.last = { set, removed, kept, parked, ms: 0 };
  }
}

/** A batcher stand-in that logs every call, tokens named by first appearance. */
const recorder = () => {
  const names = new Map<object, number>();
  const name = (t: object) => {
    if (!names.has(t)) names.set(t, names.size);
    return names.get(t)!;
  };
  const log: unknown[] = [];
  const b = {
    set: (t: object, spec: unknown) => log.push(['set', name(t), spec]),
    setPick: (t: object, pick: unknown) => log.push(['pick', name(t), pick]),
    park: (t: object) => log.push(['park', name(t)]),
    remove: (t: object) => log.push(['remove', name(t)]),
  };
  return { batcher: b as unknown as SolidBatcher, log };
};

describe('BatchSync stamp: the same batcher calls as the per-apply seen set', () => {
  it('over 160 seeded applies with up to 900 keys', () => {
    let s = 7;
    const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
    const a = recorder();
    const b = recorder();
    const fresh = new BatchSync(a.batcher);
    const old = new OldBatchSync(b.batcher);
    // The layer's current item per key (kept as the same object unless changed).
    const current = new Map<string, SyncItem>();
    const make = (key: string): SyncItem => ({
      key,
      body: BODIES[(rnd() * 3) | 0],
      color: rnd() < 0.5 ? '#888888' : '#aa0000',
      metalness: 0.05,
      roughness: 0.85,
      opacity: rnd() < 0.15 ? 0.4 : 1,
      position: [(rnd() * 4) | 0, 0, 0],
      pick: rnd() < 0.5 ? { kind: 'wall', id: key } as never : undefined,
    });
    let style = STYLES[0];
    for (let step = 0; step < 160; step++) {
      const pool = step < 40 ? 60 : step < 80 ? 900 : 120;
      if (rnd() < 0.05) style = STYLES[(rnd() * 2) | 0];
      const list: SyncItem[] = [];
      for (let k = 0; k < pool; k++) {
        if (rnd() < 0.2) continue; // dropped this time (parked, maybe back later)
        const key = `k${k}`;
        let it = current.get(key);
        const r = rnd();
        if (!it || r < 0.05) it = make(key);
        else if (r < 0.1) it = { ...it }; // equal fields, new object
        else if (r < 0.13) it = { ...it, position: [it.position![0] + 1, 0, 0] };
        else if (r < 0.16) it = { ...it, pick: it.pick ? undefined : ({ kind: 'wall', id: key } as never) };
        current.set(key, it);
        list.push(it);
        if (rnd() < 0.01) list.push(it); // listed twice
      }
      fresh.apply(list, style);
      old.apply(list, style);
      const { ms: _a, ...sa } = fresh.last;
      const { ms: _b, ...sb } = old.last;
      expect(sa).toEqual(sb);
    }
    expect(a.log.length).toBeGreaterThan(1000);
    expect(a.log.some((x) => (x as unknown[])[0] === 'remove')).toBe(true);
    expect(a.log).toEqual(b.log);
  });
});
