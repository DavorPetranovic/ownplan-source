// @vitest-environment jsdom
/**
 * Stage 17: sharedDefConflicts keeps instance signatures per sealed group
 * record and parameters table, and its answer per groups and parameters
 * table. Oracle: the uncached computation (sharedDefConflictsFull), along
 * seeded store edits and on hand-made conflicts in frozen models.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { serializeModel, type Group, type SceneModel } from '@core/index';
import { sharedDefConflicts, sharedDefConflictsFull } from '@core/sharedDefs';
import { generateStressProject } from '@state/stress/catalog';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const m = (): SceneModel => s().model;

const deepFreeze = (x: unknown): void => {
  if (!x || typeof x !== 'object' || Object.isFrozen(x)) return;
  Object.freeze(x);
  for (const v of Object.values(x)) deepFreeze(v);
};

describe('shared definition conflicts with caches', () => {
  it('equal the uncached answer along 60 seeded parameter, variable and wall edits', () => {
    s().loadJson(serializeModel(generateStressProject('medium', 1)));
    let seed = 99;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
    for (let i = 0; i < 60; i++) {
      const r = rnd();
      if (r < 0.3) {
        const p = pick(Object.values(m().parameters).filter((x) => !x.expr));
        s().setParameterValue(p.id, p.value + Math.round(rnd() * 40 - 20));
      } else if (r < 0.6) {
        const gs = Object.values(m().groups).filter((g) => g.variables && Object.values(g.variables).some((v) => !v.expr));
        const g = pick(gs);
        const v = pick(Object.values(g.variables!).filter((x) => !x.expr));
        s().setVariableValue({ kind: 'group', id: g.id }, v.id, v.value + Math.round(rnd() * 40 - 20));
      } else if (r < 0.8) s().undo();
      else s().redo();
      expect(sharedDefConflicts(m())).toEqual(sharedDefConflictsFull(m()));
      // Asked twice on the same tables: the kept answer.
      expect(sharedDefConflicts(m())).toEqual(sharedDefConflictsFull(m()));
    }
  });

  it('a conflict made in a frozen model, then a parameter change that resolves it', () => {
    const base = generateStressProject('medium', 1);
    const byDef = new Map<string, Group[]>();
    for (const g of Object.values(base.groups)) byDef.set(g.defId, [...(byDef.get(g.defId) ?? []), g]);
    const bound = (g: Group) => Object.values(g.variables ?? {}).find((v) => v.bindings.length > 0);
    const pair = [...byDef.values()].find((gs) => gs.length >= 2 && gs.every((g) => bound(g)));
    expect(pair).toBeDefined();
    const g0 = pair![0];
    const v0 = bound(g0)!;
    const value = (mm: SceneModel) => mm.groups[g0.id].variables![v0.id];
    const m1 = structuredClone(base);
    delete value(m1).expr;
    value(m1).value += 123;
    deepFreeze(m1);
    expect(sharedDefConflicts(m1)).toEqual(sharedDefConflictsFull(m1));
    expect(sharedDefConflicts(m1).length).toBeGreaterThan(0);
    // The value as a formula of a new parameter: the signature now depends on the parameters table.
    const m2 = structuredClone(base);
    const sib = pair![1];
    const same = (mm: SceneModel, g: Group) => mm.groups[g.id].variables![bound(g)!.id];
    m2.parameters['ptest'] = { id: 'ptest', name: 'PTEST', value: 777 } as never;
    same(m2, g0).expr = '@ptest';
    delete same(m2, sib).expr;
    same(m2, sib).value = 777;
    const m3 = { ...m2, parameters: { ...m2.parameters, ptest: { ...m2.parameters['ptest'], value: 800 } } } as SceneModel;
    deepFreeze(m2);
    deepFreeze(m3);
    expect(sharedDefConflicts(m2)).toEqual(sharedDefConflictsFull(m2));
    expect(sharedDefConflicts(m3)).toEqual(sharedDefConflictsFull(m3));
    expect(sharedDefConflicts(m2)).toEqual(sharedDefConflictsFull(m2));
    // Only the parameters table differs between m2 and m3, and the answers differ.
    expect(m3.groups).toBe(m2.groups);
    expect(JSON.stringify(sharedDefConflictsFull(m2))).not.toBe(JSON.stringify(sharedDefConflictsFull(m3)));
  });
});
