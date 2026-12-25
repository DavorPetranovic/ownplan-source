// @vitest-environment jsdom
/**
 * A stair whose builder this build does not have (a file from a newer build):
 * the record survives load and save verbatim, every key included; it draws as a
 * placeholder that can be picked, renamed, rotated and deleted; and nothing
 * rewrites its seed.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  deserializeModel,
  emptyModel,
  pickCandidatesAt,
  readStairSeed,
  resolveStair,
  serializeModel,
  setStairParams,
  stairPlanBreak,
  buildStairMesh,
  stairPlanGeometry,
  stairRiseMm,
  stairRunLength,
  type SceneModel,
  type Stair,
} from '@core/index';
import { gatherSectionJobs } from '../src/core/view/sectionScene';
import { fullBasic } from './helpers/basicParams';

const ID = 'stair_future_1';

/** What a newer build might have saved: an unknown builder, nested params, a cured blob, keys this build never heard of. */
const futureRecord = (): Record<string, unknown> => ({
  id: ID,
  name: 'Spiral stair',
  position: [5_000, 3_000],
  rotation: 0,
  builder: 'spiral',
  params: { radius: 900, nested: { a: [1] } },
  cured: { format: 9, origin: 'edited', seedRev: 'x', geometry: { k: 1 } },
  parked: { basic: { width: 1 } },
  futureKey: 1,
});

const modelWith = (record: Record<string, unknown>): SceneModel => {
  const m = emptyModel();
  m.stairs = { [ID]: record as unknown as Stair };
  return m;
};

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
});

describe('unknown stair builder: persistence', () => {
  it('load, save, load keeps the record exactly, unknown keys included', () => {
    const raw = JSON.parse(serializeModel(emptyModel())) as Record<string, unknown>;
    raw.stairs = { [ID]: futureRecord() };
    const first = deserializeModel(JSON.stringify(raw));
    expect(first.stairs![ID]).toEqual(futureRecord());
    const second = deserializeModel(serializeModel(first));
    expect(second.stairs![ID]).toEqual(futureRecord());
    expect(second).toEqual(first);
    // Key order is the stored order too (nothing is rebuilt).
    expect(Object.keys(second.stairs![ID])).toEqual(Object.keys(futureRecord()));
  });
});

describe('unknown stair builder: drawing', () => {
  it('resolves to a placeholder without throwing', () => {
    const m = modelWith(futureRecord());
    const stair = m.stairs![ID];
    expect(readStairSeed(stair)).toEqual({ status: 'unknown-builder' });
    const r = resolveStair(m, stair);
    expect(r.source).toBe('placeholder');
    expect(r.builder).toBe('spiral');
    expect(r.plan.footprint).toHaveLength(1);
    expect(r.plan.footprint[0]).toEqual([
      [5_000, 2_500],
      [6_000, 2_500],
      [6_000, 3_500],
      [5_000, 3_500],
    ]);
    expect(r.plan.outlines).toEqual(r.plan.footprint);
    expect(r.plan.treads).toEqual([]);
    expect(r.plan.arrow).toHaveLength(2); // the two diagonals
    expect(r.meshes()).toEqual([]);
    expect(r.planBreak(1_200)).toBeNull();
    expect(r.metrics).toEqual({ risers: 0, rise: 0, riserHeight: 0, runLength: 0, baseZ: 0 });
    expect(r.diagnostics.map((d) => d.rule)).toEqual(['builder.unknown']);
    expect(m.stairs![ID]).toEqual(futureRecord()); // reading never writes
  });

  it('the placeholder follows position, rotation and the home storey', () => {
    const m = modelWith({ ...futureRecord(), rotation: Math.PI / 2, levelId: 'level-1' });
    m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_000 };
    const r = resolveStair(m, m.stairs![ID]);
    const xs = r.plan.footprint[0].map((p) => p[0]);
    const ys = r.plan.footprint[0].map((p) => p[1]);
    expect(Math.min(...xs)).toBeCloseTo(4_500, 6);
    expect(Math.max(...xs)).toBeCloseTo(5_500, 6);
    expect(Math.min(...ys)).toBeCloseTo(3_000, 6);
    expect(Math.max(...ys)).toBeCloseTo(4_000, 6);
    expect(r.metrics.baseZ).toBe(3_000);
  });

  it('the kept wrappers stay total on it', () => {
    const m = modelWith(futureRecord());
    const stair = m.stairs![ID];
    expect(stairPlanGeometry(stair).outline).toHaveLength(4);
    expect(stairRunLength(stair)).toBe(0);
    expect(stairRiseMm(m, stair)).toBe(0);
    expect(buildStairMesh(m, stair)).toBeNull();
    expect(stairPlanBreak(m, stair, 1_200)).toBeNull();
  });

  it('is a hover-pick candidate inside the placeholder', () => {
    const m = modelWith(futureRecord());
    const at = (p: [number, number]) => pickCandidatesAt(m, p, 40, null, null, null).filter((c) => c.candidate.kind === 'stair');
    expect(at([5_500, 3_000]).map((c) => c.candidate)).toEqual([{ kind: 'stair', id: ID }]);
    expect(at([7_000, 3_000])).toHaveLength(0);
  });

  it('has no section body and no plan break', () => {
    const m = modelWith(futureRecord());
    expect(gatherSectionJobs(m).some((j) => j.solidId === ID)).toBe(false);
    expect(stairPlanBreak(m, m.stairs![ID], 1_200)).toBeNull();
  });

  it('a known builder with unreadable params is a placeholder too, and says why', () => {
    const m = modelWith({ ...futureRecord(), builder: 'basic', params: { width: 'wide' } });
    expect(readStairSeed(m.stairs![ID]).status).toBe('unreadable-params');
    const r = resolveStair(m, m.stairs![ID]);
    expect(r.source).toBe('placeholder');
    expect(r.diagnostics.map((d) => d.rule)).toEqual(['params.unreadable']);
    expect(setStairParams(m, ID, { going: 300 })).toBe(false); // still unreadable after the merge: refused
    expect(setStairParams(m, ID, { width: 950 })).toBe(true); // the edit that repairs it is accepted
    expect(m.stairs![ID].params).toEqual(fullBasic({ width: 950 }));
  });

  it('stored params that are no bag at all are kept verbatim: a parameter edit is a no-op', () => {
    for (const bad of ['abc', [1, 2, 3], 7, true]) {
      const record = { ...futureRecord(), builder: 'basic', params: bad };
      const m = modelWith(structuredClone(record));
      expect(readStairSeed(m.stairs![ID]).status).toBe('unreadable-params');
      expect(setStairParams(m, ID, { width: 1_000 })).toBe(false);
      expect(setStairParams(m, ID, { width: 1_000, going: 250, risers: 17 })).toBe(false);
      expect(setStairParams(m, ID, {})).toBe(false);
      expect(m.stairs![ID]).toEqual(record);

      // The same through the store, and it survives a save and load as stored.
      const model = structuredClone(useStore.getState().model);
      model.stairs = { [ID]: structuredClone(record) as unknown as Stair };
      useStore.setState({ model });
      useStore.getState().updateStairParams(ID, { width: 1_000 });
      expect(useStore.getState().model.stairs![ID]).toEqual(record);
      expect(deserializeModel(serializeModel(useStore.getState().model)).stairs![ID]).toEqual(record);
    }
  });

  it('absent or null params hold nothing to lose: an edit writes the full seed', () => {
    for (const none of [undefined, null]) {
      const m = modelWith({ ...futureRecord(), builder: 'basic', params: none });
      expect(setStairParams(m, ID, { risers: 1 })).toBe(false);
      expect(m.stairs![ID].params).toBe(none);
      expect(setStairParams(m, ID, { risers: 12 })).toBe(true);
      expect(m.stairs![ID].params).toEqual(fullBasic({ risers: 12 }));
    }
  });
});

describe('unknown stair builder: edits', () => {
  const s = () => useStore.getState();
  const seedStore = () => {
    const model = structuredClone(s().model);
    model.stairs = { ...(model.stairs ?? {}), [ID]: futureRecord() as unknown as Stair };
    useStore.setState({ model });
  };
  const stored = () => s().model.stairs![ID] as unknown as Record<string, unknown>;

  it('a parameter edit is a no-op: the seed of an unknown builder is never rewritten', () => {
    seedStore();
    s().updateStairParams(ID, { radius: 1_200 });
    s().updateStairParams(ID, { width: 900, going: 250, risers: 17 });
    expect(stored()).toEqual(futureRecord());
    const m = modelWith(futureRecord());
    expect(setStairParams(m, ID, { radius: 1_200 })).toBe(false);
    expect(m.stairs![ID]).toEqual(futureRecord());
  });

  it('rename and rotate through the store leave every other key deep-equal', () => {
    seedStore();
    s().updateStair(ID, { name: 'Tower stair' });
    s().updateStair(ID, { rotation: Math.PI / 2 });
    s().updateStair(ID, { position: [1, 2] });
    const { name, rotation, position, ...rest } = stored();
    expect(name).toBe('Tower stair');
    expect(rotation).toBe(Math.PI / 2);
    expect(position).toEqual([1, 2]);
    const { name: _n, rotation: _r, position: _p, ...want } = futureRecord();
    void _n;
    void _r;
    void _p;
    expect(rest).toEqual(want);
    expect(rest).toMatchObject({
      builder: 'spiral',
      params: { radius: 900, nested: { a: [1] } },
      cured: { format: 9, origin: 'edited', seedRev: 'x', geometry: { k: 1 } },
      parked: { basic: { width: 1 } },
      futureKey: 1,
    });
  });

  it('survives undo / redo and a project save / load, then deletes', () => {
    seedStore();
    s().updateStair(ID, { name: 'Tower stair' });
    s().undo();
    expect(stored()).toEqual(futureRecord());
    s().redo();
    expect(stored()).toEqual({ ...futureRecord(), name: 'Tower stair' });
    s().loadJson(s().exportJson());
    expect(stored()).toEqual({ ...futureRecord(), name: 'Tower stair' });
    s().deleteStair(ID);
    expect(s().model.stairs![ID]).toBeUndefined();
  });
});
