// @vitest-environment jsdom
/**
 * Free doors and windows (v118, Requests cb9573c0) under the selection verbs:
 * Move, Rotate and Mirror move the centre, turn the width axis and swing a
 * mirrored one to the other side, and their tags go along; Copy, Paste and the
 * copy array carry the type and land on the target storey; layer, renovation
 * and storey assignment reach them; deleting a storey moves them to the one
 * below; and the load cleaner drops or mends malformed records.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  cloneAndTransform,
  cloneInto,
  collectClipboard,
  createOpening,
  createWall,
  deserializeModel,
  emptyModel,
  emptySelectionRefs,
  isFreeOpening,
  LEVEL_0_ID,
  serializeModel,
  transformSelection,
  type ElementTagAnno,
  type FreeOpening,
  type Id,
  type OpeningObjectType,
  type SceneModel,
} from '@core/index';
import { cleanOpeningsV118 } from '@core/persistence/serialize';
import { unitOutlines } from '@core/transformUnits';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const LV1 = 'lv1';

/** Level 0, a first floor at 3000, a layer; a free door at (1000, 500) on level 0 with a tag at (1000, 800). */
const fixture = (): { m: SceneModel; id: Id } => {
  const m = emptyModel();
  m.levels[LV1] = { id: LV1, name: 'First', elevation: 3000, height: 2800 };
  m.layers.doors = { id: 'doors', name: 'Doors' };
  const id = createOpening(m, {
    free: { at: [1000, 500], angle: 0, thickness: 100 },
    levelId: LEVEL_0_ID,
    width: 900,
    kind: 'door',
    headHeight: 2100,
  })!;
  m.annotations.tag = { id: 'tag', kind: 'elementTag', target: { kind: 'opening', id }, position: [1000, 800], levelId: LEVEL_0_ID } as ElementTagAnno;
  return { m, id };
};

const free = (m: SceneModel, id: Id): FreeOpening => {
  const o = m.openings![id];
  if (!isFreeOpening(o)) throw new Error('not free');
  return o;
};
const tagAt = (m: SceneModel): number[] => [...((m.annotations.tag as ElementTagAnno).position as number[])];
const refsOf = (id: Id) => ({ ...emptySelectionRefs(), openingIds: [id] });

describe('free openings: Move, Rotate, Mirror', () => {
  it('Move shifts the centre and the tag', () => {
    const { m, id } = fixture();
    transformSelection(m, refsOf(id), { kind: 'translate', dx: 200, dy: -100 });
    expect(free(m, id).free.at).toEqual([1200, 400]);
    expect(free(m, id).free.angle).toBe(0);
    expect(tagAt(m)).toEqual([1200, 700]);
  });

  it('Rotate turns the centre about the pivot and adds the turn to the angle', () => {
    const { m, id } = fixture();
    transformSelection(m, refsOf(id), { kind: 'rotate', pivot: [0, 0], deg: 90 });
    const f = free(m, id).free;
    expect(f.at[0]).toBeCloseTo(-500);
    expect(f.at[1]).toBeCloseTo(1000);
    expect(f.angle).toBeCloseTo(Math.PI / 2);
    expect(tagAt(m)[0]).toBeCloseTo(-800);
  });

  it('Mirror reflects the centre and axis and swings it to the other side (its world swing side is reflected)', () => {
    const { m, id } = fixture();
    transformSelection(m, refsOf(id), { kind: 'mirror', a: [0, 0], b: [1, 0] });
    const o = free(m, id);
    expect(o.free.at[0]).toBeCloseTo(1000);
    expect(o.free.at[1]).toBeCloseTo(-500);
    expect(Math.cos(o.free.angle)).toBeCloseTo(1);
    // Unflipped it swung to +Y (the left of +X); reflected in the X axis it swings to -Y.
    expect(o.flipSwing).toBe(true);
    expect(o.flipHinge).toBeUndefined();
    transformSelection(m, refsOf(id), { kind: 'mirror', a: [0, 0], b: [1, 0] });
    expect(free(m, id).flipSwing).toBeUndefined();
  });

  it('a hosted opening in the same refs is left to its wall', () => {
    const { m } = fixture();
    const wallId = createWall(m, [[0, 0], [5000, 0]], 'W');
    const hosted = createOpening(m, { wallId, segIndex: 0, distance: 500, width: 900, kind: 'door' })!;
    const before = JSON.stringify(m.openings![hosted]);
    transformSelection(m, refsOf(hosted), { kind: 'translate', dx: 200, dy: 0 });
    expect(JSON.stringify(m.openings![hosted])).toBe(before);
  });

  it('its plan quad is a Move ghost outline', () => {
    const { m, id } = fixture();
    expect(unitOutlines(m, { openingIds: [id] })).toHaveLength(1);
  });
});

describe('free openings: Copy, Paste, copy array', () => {
  const typed = (m: SceneModel, id: Id): void => {
    m.openingTypes = { t1: { id: 't1', name: 'Flush door', kind: 'door', rev: 'r', def: emptyModel() } as OpeningObjectType };
    m.openings![id].typeId = 't1';
  };

  it('paste into another model lands on the target storey with its type', () => {
    const { m, id } = fixture();
    typed(m, id);
    const data = collectClipboard(m, refsOf(id), LEVEL_0_ID);
    const target = emptyModel();
    target.levels[LV1] = { id: LV1, name: 'First', elevation: 3000 };
    const pasted = cloneInto(target, data, LV1);
    expect(pasted.openingIds).toHaveLength(1);
    const o = free(target, pasted.openingIds![0]);
    expect(o.id).not.toBe(id);
    expect(o.levelId).toBe(LV1);
    expect(o.free.at).toEqual([1000, 500]);
    expect(target.openingTypes?.t1?.name).toBe('Flush door');
  });

  it('a copy made by a transform moves the copy only', () => {
    const { m, id } = fixture();
    const pasted = cloneAndTransform(m, refsOf(id), { kind: 'translate', dx: 2000, dy: 0 }, LV1);
    const copy = free(m, pasted.openingIds![0]);
    expect(copy.free.at).toEqual([3000, 500]);
    expect(copy.levelId).toBe(LEVEL_0_ID); // an in-place copy keeps its own storey
    expect(free(m, id).free.at).toEqual([1000, 500]);
  });
});

describe('free openings: layer, renovation, storeys', () => {
  const load = (m: SceneModel, id: Id): void =>
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, selectedOpeningId: id, multiSelection: [], history: { past: [], future: [] } });

  it('layer and renovation assignment reach a selected free opening', () => {
    const { m, id } = fixture();
    load(m, id);
    s().assignLayerToSelection('doors');
    expect(free(s().model, id).layerId).toBe('doors');
    s().assignSelectionRenovation('proposed');
    expect(free(s().model, id).renovation).toBe('proposed');
  });

  it('a marquee reaches it too, and a hosted opening is left with its wall', () => {
    const { m, id } = fixture();
    const wallId = createWall(m, [[0, 0], [5000, 0]], 'W');
    const hosted = createOpening(m, { wallId, segIndex: 0, distance: 500, width: 900, kind: 'door' })!;
    load(m, '');
    useStore.setState({ selectedOpeningId: null, multiSelection: [{ kind: 'opening', id }, { kind: 'opening', id: hosted }] });
    s().assignLayerToSelection('doors');
    expect(free(s().model, id).layerId).toBe('doors');
    expect(s().model.openings![hosted].layerId).toBeUndefined();
  });

  it('assignSelectionToLevel moves it, deleteLevel sends it to the storey below', () => {
    const { m, id } = fixture();
    load(m, id);
    s().assignSelectionToLevel(LV1);
    expect(free(s().model, id).levelId).toBe(LV1);
    s().deleteLevel(LV1);
    expect(free(s().model, id).levelId).toBe(LEVEL_0_ID);
  });
});

describe('free openings: the v118 load cleaner', () => {
  const raw = (o: Record<string, unknown>): SceneModel => {
    const m = emptyModel();
    m.layers.doors = { id: 'doors', name: 'Doors' };
    m.levels[LEVEL_0_ID].height = 2700;
    (m.openings as Record<string, unknown>) = { o1: { id: 'o1', width: 900, kind: 'door', levelId: LEVEL_0_ID, headHeight: 2100, free: { at: [0, 0], angle: 0, thickness: 100 }, ...o } };
    return m;
  };

  it('keeps a good record unchanged and round-trips it', () => {
    const m = raw({});
    expect(cleanOpeningsV118(m)).toEqual([]);
    const back = deserializeModel(serializeModel(m));
    expect(back.openings!.o1).toEqual(m.openings!.o1);
  });

  it('drops a record whose placement, width or heights do not read', () => {
    for (const bad of [
      { free: { at: [Number.NaN, 0], angle: 0, thickness: 100 } },
      { free: { at: [0, 0], angle: 'x', thickness: 100 } },
      { free: { at: [0, 0], angle: 0, thickness: 0 } },
      { free: 'here' },
      { width: -1 },
      { sillHeight: 2500 },
    ]) {
      const m = raw(bad);
      const report = cleanOpeningsV118(m);
      expect(m.openings!.o1, JSON.stringify(bad)).toBeUndefined();
      expect(report[0]).toMatch(/o1 dropped/);
    }
  });

  it('mends a lost storey, a lost layer, a missing head and stray wall fields', () => {
    const m = raw({ levelId: 'gone', layerId: 'nope', headHeight: undefined, wallId: 'w', segIndex: 0, distance: 10 });
    const report = cleanOpeningsV118(m);
    const o = m.openings!.o1 as FreeOpening & Record<string, unknown>;
    expect(o.levelId).toBe(LEVEL_0_ID);
    expect(o.layerId).toBeUndefined();
    expect(o.headHeight).toBe(2700);
    expect('wallId' in o || 'segIndex' in o || 'distance' in o).toBe(false);
    expect(isFreeOpening(o)).toBe(true);
    expect(report).toHaveLength(4);
  });

  it('leaves hosted records alone', () => {
    const m = emptyModel();
    const wallId = createWall(m, [[0, 0], [5000, 0]], 'W');
    const hosted = createOpening(m, { wallId, segIndex: 0, distance: 500, width: 900, kind: 'door' })!;
    const before = JSON.stringify(m.openings);
    expect(cleanOpeningsV118(m)).toEqual([]);
    expect(JSON.stringify(m.openings)).toBe(before);
    expect(deserializeModel(serializeModel(m)).openings![hosted]).toEqual(m.openings![hosted]);
  });
});
