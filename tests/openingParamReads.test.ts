// @vitest-environment jsdom
/**
 * Incremental scale, stage 6: opening-type parameter keys by recorded reads
 * (src/core/openingObjects/paramReads.ts; design section 6).
 *
 * - The recorder: reads by id are recorded (a miss too), listing or writing the
 *   table reads it all, nested scopes pass their reads up, a cache hit replays
 *   its reads.
 * - TracedCache oracle: a computation whose read set depends on the values is
 *   cached and compared with a direct run over 400 seeded parameter tables.
 * - Openings oracle: two door types, one whose Leaf Inset is calculated from a
 *   project parameter. Along 80 seeded edits of that parameter and of one no type
 *   reads, every cached result (3D parts, body key, lines, motion panels, plan
 *   symbol, closed parts) equals a cold evaluation, an edit of the unread
 *   parameter re-evaluates nothing and keeps every parts array and body key,
 *   and an edit of the read one re-evaluates only the type that reads it.
 * - Stress medium through the store: every parameter edit re-evaluates 0
 *   openings and 0 plan symbols, keeps every parts array, body key and plan
 *   symbol, and the cached results equal a cold evaluation.
 */
import './ui/indexedDBStub';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  clearOpeningPlanCache,
  clearOpeningTypeCache,
  createOpening,
  createWall,
  emptyModel,
  evaluateOpeningType,
  evaluateOpeningTypeTraced,
  openingHostFrame,
  openingPlanDerivationCount,
  openingTypeEvaluationCount,
  openingTypeMotion,
  recordingParameters,
  serializeModel,
  traceParameterReads,
  TracedCache,
  typedOpeningPlanSymbol,
  type Id,
  type OpeningObjectType,
  type OpeningPart,
  type Parameter,
  type SceneModel,
} from '@core/index';
import { generateStressProject } from '@state/stress/catalog';
import { openingItem3d, openingItems3d } from '../src/render/scene3d/openingParts3d';
import { buildOpeningTypeFixture, type OpeningTypeFixture } from './helpers/openingTypeFixture';

const INITIAL_STATE = useStore.getState();
let fx: OpeningTypeFixture;
beforeAll(() => {
  fx = buildOpeningTypeFixture();
  useStore.setState(INITIAL_STATE, true);
});
const clearAll = () => {
  clearOpeningTypeCache();
  clearOpeningPlanCache();
};
afterEach(clearAll);

/** A seeded generator (mulberry32). */
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const param = (id: Id, value: number): Parameter => ({ id, name: id, value, unit: 'mm' });

describe('recorded parameter reads', () => {
  it('records reads by id, a miss included, and nothing outside a scope', () => {
    const t = recordingParameters({ a: param('a', 1), b: param('b', 2) });
    void t.a; // outside any scope: nothing to record into
    const { result, reads } = traceParameterReads(() => (t.b?.value ?? 0) + (t.zz?.value ?? 0) + ('a' in t ? 1 : 0));
    expect(result).toBe(3);
    expect(reads).toEqual(['a', 'b', 'zz']);
  });

  it('listing or writing the table reads every parameter', () => {
    const t = recordingParameters({ a: param('a', 1), b: param('b', 2) });
    expect(traceParameterReads(() => Object.values(t).length).reads).toBe('all');
    expect(traceParameterReads(() => ({ ...t })).reads).toBe('all');
    expect(traceParameterReads(() => JSON.stringify(t)).reads).toBe('all');
    expect(
      traceParameterReads(() => {
        t.c = param('c', 3);
      }).reads,
    ).toBe('all');
  });

  it('passes nested reads up, also from a throw, and replays a cache hit', () => {
    const t = recordingParameters({ a: param('a', 1), b: param('b', 2), c: param('c', 3) });
    const outer = traceParameterReads(() => {
      void t.a;
      const inner = traceParameterReads(() => t.b);
      expect(inner.reads).toEqual(['b']);
      try {
        traceParameterReads(() => {
          void t.c;
          throw new Error('x');
        });
      } catch {
        /* reads still count */
      }
    });
    expect(outer.reads).toEqual(['a', 'b', 'c']);

    const cache = new TracedCache<number>(8);
    const tables = { a: param('a', 1) };
    const compute = () => recordingParameters({ ...tables }).a.value * 10;
    expect(cache.getOrCompute('k', tables, compute)).toBe(10);
    // A hit inside a scope reports the entry's reads.
    const replay = traceParameterReads(() => cache.getOrCompute('k', tables, () => -1));
    expect(replay.result).toBe(10);
    expect(replay.reads).toEqual(['a']);
  });

  it('a cache over a value-dependent read set equals a direct run (400 seeded tables)', () => {
    // `sel` picks which of a or b is read; c is read only when the picked one is odd; d is never read.
    const direct = (p: Record<Id, Parameter>): number => {
      const t = recordingParameters(structuredClone(p));
      const picked = (t.sel?.value ?? 0) > 0 ? t.a.value : t.b.value;
      return picked % 2 ? picked * 100 + t.c.value : picked;
    };
    const cache = new TracedCache<{ v: number }>(64);
    const next = rng(6);
    const pick = (xs: number[]) => xs[Math.floor(next() * xs.length)];
    let runs = 0;
    let hits = 0;
    for (let i = 0; i < 400; i++) {
      const p = {
        sel: param('sel', pick([-1, 1])),
        a: param('a', pick([1, 2, 3])),
        b: param('b', pick([4, 5])),
        c: param('c', pick([7, 8])),
        d: param('d', i), // a new value every time: never part of a key
      };
      let ran = false;
      const got = cache.getOrCompute('base', p, () => ((ran = true), runs++, { v: direct(p) }));
      if (!ran) hits++;
      expect(got.v).toBe(direct(p));
    }
    expect(hits).toBeGreaterThan(300);
    expect(runs).toBeLessThanOrEqual(2 * 3 * 2 + 2 * 2 * 2);
  });
});

// --- Openings -----------------------------------------------------------------------

const P_READ = 'p_inset';
const P_UNREAD = 'p_unread';

/** The fixture type with its Leaf Inset calculated from project parameter P_READ. */
const readingType = (): OpeningObjectType => {
  const t = structuredClone(fx.type);
  t.id = `${fx.type.id}-reads`;
  t.rev = `${fx.type.rev}-reads`;
  const g = Object.values(t.def.groups)[0];
  const v = g.variables![fx.vars.leafInset];
  v.expr = `@${P_READ}`;
  return t;
};

/** One wall with a door of each type at two widths: the plain fixture and the parameter-reading one. */
const hostModel = (): SceneModel => {
  const m = emptyModel();
  const wallId = createWall(m, [[0, 0], [12000, 0]], 'W', { thickness: 110 });
  m.walls[wallId].height = 3000;
  const t2 = readingType();
  m.openingTypes = { [fx.type.id]: fx.type, [t2.id]: t2 };
  m.parameters[P_READ] = param(P_READ, 50);
  m.parameters[P_UNREAD] = param(P_UNREAD, 1000);
  const add = (distance: number, width: number, typeId: Id) => {
    const id = createOpening(m, { wallId, segIndex: 0, distance, width, kind: 'door', headHeight: 2040 })!;
    m.openings![id].typeId = typeId;
  };
  add(500, 820, fx.type.id);
  add(2000, 920, fx.type.id);
  add(4000, 820, t2.id);
  add(6000, 920, t2.id);
  add(8000, 920, t2.id);
  return m;
};

const meshJson = (parts: OpeningPart[]) =>
  JSON.stringify(parts.map((p) => [p.key, p.color, p.opacity, p.materialId ?? null, Array.from(p.mesh.positions), Array.from(p.mesh.indices)]));

/** Everything the caches hand out for one opening, as comparable data. */
const snapshotOf = (m: SceneModel, id: Id) => {
  const o = m.openings![id];
  const item = openingItem3d(m, o, 'converge')!;
  const f = openingHostFrame(m, o)!;
  const host = { width: f.width, height: f.height, thickness: f.thickness };
  const type = m.openingTypes![o.typeId!];
  return {
    parts: meshJson(item.parts),
    bodyKey: item.bodyKey,
    lines: Array.from(item.lines),
    panels: JSON.stringify(openingTypeMotion(type, host, o.values, m.parameters).panels),
    closed: meshJson(evaluateOpeningType(type, host, o.values, m.parameters, { closed: true })),
    plan: JSON.stringify(typedOpeningPlanSymbol(m, o)),
  };
};

describe('opening caches key on the parameters a type reads', () => {
  it('records which parameters each type reads', () => {
    const m = hostModel();
    for (const o of Object.values(m.openings!)) {
      const f = openingHostFrame(m, o)!;
      const { reads } = evaluateOpeningTypeTraced(m.openingTypes![o.typeId!], { width: f.width, height: f.height, thickness: f.thickness }, o.values, m.parameters);
      expect(reads).toEqual(o.typeId === fx.type.id ? [] : [P_READ]);
    }
  });

  it('an unread parameter edit re-evaluates nothing; a read one only the type that reads it', () => {
    let m = hostModel();
    const ids = Object.keys(m.openings!);
    const readers = ids.filter((id) => m.openings![id].typeId !== fx.type.id);
    const items = (x: SceneModel) => new Map(openingItems3d(x, null, {}, 'converge').map((it) => [it.id, it]));
    const plans = (x: SceneModel) => new Map(ids.map((id) => [id, typedOpeningPlanSymbol(x, x.openings![id])]));
    let before = items(m);
    let beforePlans = plans(m);

    m = structuredClone(m);
    m.parameters[P_UNREAD].value += 250;
    let e0 = openingTypeEvaluationCount();
    let d0 = openingPlanDerivationCount();
    let after = items(m);
    let afterPlans = plans(m);
    expect(openingTypeEvaluationCount() - e0).toBe(0);
    expect(openingPlanDerivationCount() - d0).toBe(0);
    for (const id of ids) {
      expect(after.get(id)!.parts).toBe(before.get(id)!.parts);
      expect(after.get(id)!.bodyKey).toBe(before.get(id)!.bodyKey);
      expect(after.get(id)!.lines).toBe(before.get(id)!.lines);
      expect(afterPlans.get(id)).toBe(beforePlans.get(id));
    }

    before = after;
    beforePlans = afterPlans;
    m = structuredClone(m);
    m.parameters[P_READ].value = 80;
    e0 = openingTypeEvaluationCount();
    d0 = openingPlanDerivationCount();
    after = items(m);
    afterPlans = plans(m);
    // Two sizes of the reading type: one open evaluation each (3D); the plan adds closed and turned ones.
    const evals3d = openingTypeEvaluationCount() - e0;
    expect(evals3d).toBeGreaterThanOrEqual(2);
    expect(openingPlanDerivationCount() - d0).toBe(2);
    for (const id of ids) {
      const reads = readers.includes(id);
      expect(after.get(id)!.parts === before.get(id)!.parts).toBe(!reads);
      expect(after.get(id)!.bodyKey === before.get(id)!.bodyKey).toBe(!reads);
      expect(afterPlans.get(id) === beforePlans.get(id)).toBe(!reads);
      if (reads) expect(meshJson(after.get(id)!.parts)).not.toBe(meshJson(before.get(id)!.parts));
    }
    // The fresh evaluations are the same for every reading opening of one size.
    expect(evals3d).toBeLessThanOrEqual(2 * 3);
  });

  it('every cached result equals a cold evaluation along 80 seeded edits (oracle)', () => {
    const base = hostModel();
    const ids = Object.keys(base.openings!);
    const READ = [40, 50, 60];
    const UNREAD = [0, 1000, 2500, 4000];
    const withValues = (read: number, unread: number): SceneModel => {
      const x = structuredClone(base);
      x.parameters[P_READ].value = read;
      x.parameters[P_UNREAD].value = unread;
      return x;
    };
    // The cold answer of every combination, each from empty caches.
    const cold = new Map<string, ReturnType<typeof snapshotOf>[]>();
    for (const r of READ)
      for (const u of UNREAD) {
        clearAll();
        const x = withValues(r, u);
        cold.set(`${r}|${u}`, ids.map((id) => snapshotOf(x, id)));
      }
    expect(cold.get('40|0')![2].lines.length).toBeGreaterThan(0); // the lines are part of what is compared
    expect(cold.get('40|0')![2].parts).not.toBe(cold.get('60|0')![2].parts); // the read parameter changes the reading type
    expect(cold.get('40|0')![0].parts).toBe(cold.get('60|0')![0].parts); // and not the plain one

    // One run with the caches never cleared: entries of earlier values stay, and are found again on a revisit.
    clearAll();
    const next = rng(80);
    let read = 50;
    let unread = 1000;
    let stepsWithoutEvaluation = 0;
    for (let step = 0; step < 80; step++) {
      const r = next();
      if (r < 0.4) read = READ[Math.floor(next() * READ.length)];
      else if (r < 0.8) unread = UNREAD[Math.floor(next() * UNREAD.length)];
      else {
        read = READ[Math.floor(next() * READ.length)];
        unread = UNREAD[Math.floor(next() * UNREAD.length)];
      }
      const x = withValues(read, unread);
      const e0 = openingTypeEvaluationCount();
      const got = ids.map((id) => snapshotOf(x, id));
      if (openingTypeEvaluationCount() === e0) stepsWithoutEvaluation++;
      expect(got).toEqual(cold.get(`${read}|${unread}`));
    }
    // Once each read value was seen, edits evaluate nothing.
    expect(stepsWithoutEvaluation).toBeGreaterThan(70);
  });
});

describe('the 3D opening lines key on the motion as well as the parts (stage 6 review)', () => {
  it('a parameter only the motion reads keeps the parts and changes the lines, equal to cold', () => {
    const P_KICK = 'p_kick';
    const AT = 30; // the opening's own OpenAngle: the kicker collapses there
    const kfx = buildOpeningTypeFixture('Door - Kicker', { heightParameterId: P_KICK, hiddenAt: AT });
    useStore.setState(INITIAL_STATE, true);
    const withHeight = (h: number): SceneModel => {
      const m = emptyModel();
      const wallId = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 110 });
      m.walls[wallId].height = 3000;
      m.openingTypes = { [kfx.type.id]: kfx.type };
      m.parameters[P_KICK] = param(P_KICK, h);
      const id = createOpening(m, { wallId, segIndex: 0, distance: 1000, width: 920, kind: 'door', headHeight: 2040 })!;
      m.openings![id].typeId = kfx.type.id;
      m.openings![id].values = { [kfx.vars.openAngle]: AT };
      return m;
    };
    const only = (m: SceneModel) => Object.values(m.openings!)[0];
    const hostOf = (m: SceneModel) => {
      const f = openingHostFrame(m, only(m))!;
      return { width: f.width, height: f.height, thickness: f.thickness };
    };

    // The premise: the open evaluation does not read the parameter, the motion does.
    const a = withHeight(2100);
    clearAll();
    const open = evaluateOpeningTypeTraced(kfx.type, hostOf(a), only(a).values, a.parameters);
    expect(open.reads).not.toContain(P_KICK);
    clearAll();
    const motionReads = traceParameterReads(() => openingTypeMotion(kfx.type, hostOf(a), only(a).values, a.parameters)).reads;
    expect(motionReads).toContain(P_KICK);

    clearAll();
    const itemA = openingItem3d(a, only(a), 'converge')!;
    expect(itemA.lines.length).toBeGreaterThan(0);
    const b = withHeight(2200);
    const itemB = openingItem3d(b, only(b), 'converge')!;
    // Same parts array (the open evaluation is a cache hit), new motion, so new lines.
    expect(itemB.parts).toBe(itemA.parts);
    expect(Array.from(itemB.lines)).not.toEqual(Array.from(itemA.lines));
    // Back to the first value: the first lines again.
    const a2 = withHeight(2100);
    expect(Array.from(openingItem3d(a2, only(a2), 'converge')!.lines)).toEqual(Array.from(itemA.lines));

    // Oracle: each equals a cold evaluation.
    const cachedB = Array.from(itemB.lines);
    clearAll();
    expect(Array.from(openingItem3d(b, only(b), 'converge')!.lines)).toEqual(cachedB);
    clearAll();
    expect(snapshotOf(b, only(b).id).lines).toEqual(cachedB);
  });
});

describe('stress medium: a parameter edit re-evaluates no opening', () => {
  it('through the store, each parameter: 0 evaluations, every parts array, body key and plan symbol kept, equal to cold', () => {
    const s = () => useStore.getState();
    s().loadJson(serializeModel(generateStressProject('medium', 1)));
    const m0 = s().model;
    const typed = Object.values(m0.openings ?? {}).filter((o) => o.typeId && m0.openingTypes?.[o.typeId]);
    expect(typed.length).toBeGreaterThan(10);
    const pids = Object.keys(m0.parameters).filter((id) => !m0.parameters[id].expr);
    expect(pids.length).toBeGreaterThan(0);
    clearAll();
    const derive = () => {
      const m = s().model;
      return {
        items: new Map(openingItems3d(m, null, {}).map((it) => [it.id, it])),
        plans: new Map(typed.map((o) => [o.id, typedOpeningPlanSymbol(m, m.openings![o.id])])),
      };
    };
    let prev = derive();
    for (const pid of pids) {
      s().setParameterValue(pid, s().model.parameters[pid].value + 10);
      expect(s().model.parameters[pid].value).toBe(m0.parameters[pid].value + 10);
      const e0 = openingTypeEvaluationCount();
      const d0 = openingPlanDerivationCount();
      const now = derive();
      expect(openingTypeEvaluationCount() - e0).toBe(0);
      expect(openingPlanDerivationCount() - d0).toBe(0);
      expect(now.items.size).toBe(prev.items.size);
      for (const [id, it] of now.items) {
        expect(it.parts).toBe(prev.items.get(id)!.parts);
        expect(it.bodyKey).toBe(prev.items.get(id)!.bodyKey);
        expect(it.lines).toBe(prev.items.get(id)!.lines);
      }
      for (const [id, p] of now.plans) expect(p).toBe(prev.plans.get(id));
      prev = now;
    }
    // Oracle: the kept results equal a cold evaluation of the edited model.
    const cachedParts = [...prev.items.values()].map((it) => [it.id, it.bodyKey, meshJson(it.parts), Array.from(it.lines)]);
    const cachedPlans = JSON.stringify([...prev.plans.entries()]);
    clearAll();
    const cold = derive();
    expect([...cold.items.values()].map((it) => [it.id, it.bodyKey, meshJson(it.parts), Array.from(it.lines)])).toEqual(cachedParts);
    expect(JSON.stringify([...cold.plans.entries()])).toBe(cachedPlans);
    useStore.setState(INITIAL_STATE, true);
  });
});
