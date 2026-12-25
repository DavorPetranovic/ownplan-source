/**
 * Incremental scale stage 17, the load's link settle at 10x (resolveModel on
 * load, then the idle verify's scoped and full runs):
 * - `variableFor` answers a sealed table from an index built once per table;
 *   oracle: `variableForScan`, the scan it replaced, for every target and key
 *   a random table names (and keys it does not), NaN and undefined keys,
 *   duplicate bindings across variables (the first in table order wins).
 * - `partitionFor` shares one partition per sealed edges, profiles, links and
 *   fillet tables and arc key set; oracle: `buildPartition`, deep-equal, after
 *   every step of 60 seeded edits; and a load plus idle verify of the large
 *   stress model gives no diffs, and its resolve equals a resolve on unsealed
 *   copies of the tables (buildPartition, no cache).
 * - Review fixes: the cache holds the latest tables only (a slot per edges
 *   table kept a partition alive for every model undo history holds), and
 *   `contextEdgeIds` on unsealed edges builds the grouped set once.
 */
import './ui/indexedDBStub';
import { describe, expect, it } from 'vitest';
import { serializeModel, type Variable, type VariableTarget } from '@core/index';
import { variableFor, variableForScan } from '@core/variables';
import { buildPartition, partitionFor } from '@core/solver/partition';
import { verifyPassesOn } from '@core/linkVerify';
import { resolveModel } from '@core/solver/resolve';
import { sameModelData } from '@core/changeSet';
import { contextEdgeIds, contextEdgeIdsFull } from '@core/group';
import type { SceneModel } from '@core/types';
import { sealModel } from '@core/deps/depsIndex';
import { generateStressProject } from '@state/stress/catalog';
import { useStore } from '@state/store';

const TARGETS: VariableTarget['target'][] = [
  'sectionRadius', 'regionRadius', 'sweepAngle', 'height', 'tiltAngle', 'linkDistance', 'arcRadius', 'arcSweep', 'filletRadius',
  'memberOffsetX', 'memberOffsetY', 'memberOffsetZ', 'memberRotation', 'memberHeight', 'memberVariable', 'memberArrayCount',
  'memberArraySpacing', 'memberVertex', 'memberTilt', 'planeOffset',
];

/**
 * Lets the test worker hear its runner between long steps: a silence of 60 s fails the run on a busy machine.
 * Not 0 ms: a timer that is due goes on before the runner's answer is read, and the steps count as one silence.
 */
const breathe = (): Promise<void> => new Promise((done) => setTimeout(done, 50));

describe('variableFor through a per-table index (stage 17)', () => {
  it('answers as the scan on 40 random tables, every target, named and unnamed keys', () => {
    let s = 3;
    const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
    const pick = <T,>(xs: readonly T[]): T => xs[(rnd() * xs.length) | 0];
    const ids = ['a', 'b', 'c', 'd'];
    const binding = (): VariableTarget => {
      const target = pick(TARGETS);
      const id = pick(ids);
      const extra: Record<string, unknown> = {
        sectionIndex: pick([0, 1, 2, NaN]),
        regionId: id, linkId: id, edgeId: id, filletId: id, memberId: id, varId: pick(ids), planeId: id,
        index: pick([0, 1]), coord: pick([0, 1]), field: pick(['angle', 'pivotX']),
      };
      return { target, ...extra } as unknown as VariableTarget;
    };
    let checked = 0;
    for (let t = 0; t < 40; t++) {
      const table: Record<string, Variable> = {};
      const n = 1 + ((rnd() * 25) | 0);
      for (let i = 0; i < n; i++) {
        const id = `v${t}_${i}`;
        table[id] = { id, name: id, value: i, unit: 'mm', bindings: Array.from({ length: (rnd() * 4) | 0 }, binding) } as Variable;
      }
      Object.freeze(table); // a sealed table (frozen, as in dev builds and tests)
      const keys: (string | number | undefined)[] = [...ids, 'zz', 0, 1, 2, 7, NaN, undefined, 'a:0:1', 'b:1:0', 'c:angle', 'd:pivotX'];
      for (const target of TARGETS)
        for (const key of keys) {
          expect(variableFor(table, target, key)).toBe(variableForScan(table, target, key));
          checked++;
        }
    }
    expect(checked).toBe(40 * TARGETS.length * 15);
  });
});

describe('one partition per sealed tables (stage 17)', () => {
  it('equals a fresh build along 60 seeded edits and is shared', async () => {
    const { fuzzEdits, model2d } = await import('./helpers/fuzz2d');
    const { arcIndexOf } = await import('@core/solver/cellSweep');
    const st = useStore.getState;
    st().loadJson(serializeModel(model2d()));
    let seed = 53;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const edits = fuzzEdits(rnd);
    let steps = 0;
    let shared = 0;
    for (let i = 0; i < 60; i++) {
      const [, run] = edits[Math.floor(rnd() * edits.length)];
      if (!run()) continue;
      steps++;
      const m = st().model;
      const { keys } = arcIndexOf(m);
      const p = partitionFor(m, keys);
      expect(p).toEqual(buildPartition(m, keys));
      if (partitionFor(m, new Set(keys)) === p) shared++;
    }
    expect(steps).toBeGreaterThan(30);
    expect(shared).toBe(steps);
  });

  it('large: the idle verify after a load gives no diffs, and the cached resolve equals an uncached one', async () => {
    const src = generateStressProject('large', 1);
    await breathe();
    useStore.getState().loadSaveObject(src);
    await breathe();
    const m = useStore.getState().model;
    sealModel(m);
    const r = verifyPassesOn(m);
    expect(r.diffs).toEqual([]);
    await breathe();
    // Independent of partitionFor: unsealed copies of the tables it keys on
    // take buildPartition directly.
    const cached = resolveModel(m);
    await breathe();
    const raw: SceneModel = {
      ...m,
      edges: { ...m.edges },
      profiles: { ...m.profiles },
      links: { ...m.links },
      ...(m.filletLinks ? { filletLinks: { ...m.filletLinks } } : {}),
    };
    const fresh = resolveModel(raw);
    await breathe();
    expect(sameModelData(cached, fresh)).toBe(true);
  }, 120_000);

  it('keeps a partition for the latest tables only (undo history holds no partitions)', async () => {
    const { fuzzEdits, model2d } = await import('./helpers/fuzz2d');
    const { arcIndexOf } = await import('@core/solver/cellSweep');
    const st = useStore.getState;
    st().loadJson(serializeModel(model2d()));
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const edits = fuzzEdits(rnd);
    const seen: { m: SceneModel; p: unknown }[] = [];
    for (let i = 0; i < 40 && seen.length < 6; i++) {
      const before = st().model.edges;
      const [, run] = edits[Math.floor(rnd() * edits.length)];
      if (!run() || st().model.edges === before) continue;
      st().settleLinks();
      const m = st().model;
      seen.push({ m, p: partitionFor(m, arcIndexOf(m).keys) });
    }
    expect(seen.length).toBeGreaterThanOrEqual(3);
    // An earlier model still alive (history holds it) gets a fresh build: no
    // entry was kept for its edges table.
    const first = seen[0];
    expect(partitionFor(first.m, arcIndexOf(first.m).keys)).not.toBe(first.p);
    const last = seen[seen.length - 1];
    const p = partitionFor(last.m, arcIndexOf(last.m).keys);
    expect(partitionFor(last.m, arcIndexOf(last.m).keys)).toBe(p);
  });
});

describe('contextEdgeIds on unsealed edges (stage 17 review fix)', () => {
  it('builds the grouped set once and answers as the oracle', async () => {
    const { model2d } = await import('./helpers/fuzz2d');
    const base = model2d();
    let reads = 0;
    const groups = new Proxy({ ...base.groups }, {
      ownKeys(t) {
        reads++;
        return Reflect.ownKeys(t);
      },
    });
    const m: SceneModel = { ...base, edges: { ...base.edges }, groups };
    const ids = contextEdgeIds(m, null);
    expect(reads).toBe(1);
    expect(ids).toEqual(contextEdgeIdsFull({ ...m, groups: { ...base.groups } }));
  });
});

describe('contextEdgeIds top-level cache is frozen when shared (stage 17 review fix)', () => {
  it('throws on an in-place write under derivedConfig.freeze and keeps answering as the oracle', async () => {
    const { model2d } = await import('./helpers/fuzz2d');
    const { derivedConfig } = await import('@core/derived/cacheCare');
    const was = derivedConfig.freeze;
    derivedConfig.freeze = true;
    try {
      const m = model2d();
      sealModel(m);
      const ids = contextEdgeIds(m, null);
      expect(ids.length).toBeGreaterThan(0);
      expect(contextEdgeIds(m, null)).toBe(ids);
      expect(Object.isFrozen(ids)).toBe(true);
      expect(() => (ids as string[]).push('intruder')).toThrow();
      expect(() => (ids as string[]).sort()).toThrow();
      expect(contextEdgeIds(m, null)).toEqual(contextEdgeIdsFull(m));
    } finally {
      derivedConfig.freeze = was;
    }
  });
});
