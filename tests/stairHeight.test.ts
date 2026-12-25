// @vitest-environment jsdom
/**
 * Stair height relations (v80): the calculation starts from the stair height
 * (base offset over the home storey; top linked to a storey with an offset, or
 * a height of its own) and the going; the riser count follows them until the
 * user picks one.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  basicAutoRisers,
  basicStairEditor,
  DEFAULT_STAIR as BASIC_STAIR_DEFAULTS,
  createStair,
  deserializeModel,
  emptyModel,
  resolveStair,
  serializeModel,
  stairArrivalLevelId,
  stairSite,
  type SceneModel,
} from '@core/index';
import { toolDefaultsFromSaved, toolStairHeightFields } from '@state/slices/toolDefaults';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

/** Ground at 0, Level 1 at 3040, Level 2 at 6000. */
const threeStoreys = (): SceneModel => {
  const m = emptyModel();
  m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_040 };
  m.levels['level-2'] = { id: 'level-2', name: 'Level 2', elevation: 6_000 };
  return m;
};

describe('basicAutoRisers', () => {
  it('counts for two risers plus one going near 600, keeping the riser within 115..190', () => {
    expect(basicAutoRisers(3_040, 250)).toBe(17); // 178.8
    expect(basicAutoRisers(2_700, 250)).toBe(15); // 180
    expect(basicAutoRisers(3_000, 300)).toBe(20); // target 150
    expect(basicAutoRisers(3_800, 200)).toBe(20); // target clamped to 190: exactly 190
    expect(basicAutoRisers(3_801, 200)).toBe(21); // never over 190
    expect(basicAutoRisers(200, 250)).toBe(2); // at least two
  });

  it('has no count without a height or a going', () => {
    expect(basicAutoRisers(null, 250)).toBeNull();
    expect(basicAutoRisers(0, 250)).toBeNull();
    expect(basicAutoRisers(-100, 250)).toBeNull();
    expect(basicAutoRisers(3_000, 0)).toBeNull();
  });
});

describe('stairSite: base offset, top link, height', () => {
  it('absent fields are the v79 stair: foot on the home storey, top at the next storey', () => {
    const m = threeStoreys();
    expect(stairSite(m, {})).toEqual({ baseZ: 0, storeyRise: 3_040 });
    expect(stairSite(m, { levelId: 'level-1' })).toEqual({ baseZ: 3_040, storeyRise: 2_960 });
    expect(stairSite(m, { levelId: 'level-2' })).toEqual({ baseZ: 6_000, storeyRise: null }); // none above
  });

  it('the base offset lifts the foot; the linked top stays, so the height shrinks', () => {
    const m = threeStoreys();
    expect(stairSite(m, { baseOffset: 400 })).toEqual({ baseZ: 400, storeyRise: 2_640 });
    expect(stairSite(m, { baseOffset: -150 })).toEqual({ baseZ: -150, storeyRise: 3_190 });
  });

  it('a top linked to a named storey, with an offset', () => {
    const m = threeStoreys();
    expect(stairSite(m, { topLevelId: 'level-2' })).toEqual({ baseZ: 0, storeyRise: 6_000 });
    expect(stairSite(m, { topLevelId: 'level-2', topOffset: -200, baseOffset: 100 })).toEqual({ baseZ: 100, storeyRise: 5_700 });
    expect(stairArrivalLevelId(m, { topLevelId: 'level-2' })).toBe('level-2');
    // A linked storey that is gone reads as the next storey above.
    expect(stairSite(m, { topLevelId: 'gone' })).toEqual({ baseZ: 0, storeyRise: 3_040 });
  });

  it('an unlinked top takes the stair height, and has no arrival storey', () => {
    const m = threeStoreys();
    expect(stairSite(m, { topLinked: false, height: 1_200, baseOffset: 300 })).toEqual({ baseZ: 300, storeyRise: 1_200 });
    expect(stairSite(m, { topLinked: false })).toEqual({ baseZ: 0, storeyRise: null });
    expect(stairArrivalLevelId(m, { topLinked: false, height: 1_200 })).toBeNull();
    // Linked with no storey to link to: the stored height stands in.
    expect(stairSite(m, { levelId: 'level-2', height: 900 })).toEqual({ baseZ: 6_000, storeyRise: 900 });
  });
});

describe('createStair counts its risers from its height', () => {
  it('a new stair counts; a count given is kept and stops the automatic count', () => {
    const m = threeStoreys();
    const auto = createStair(m, { position: [0, 0], topLevelId: 'level-2' });
    expect(m.stairs![auto].params).toMatchObject({ risersAuto: true, risers: 34 }); // 6000 / 34 = 176.5
    expect(m.stairs![auto].topLevelId).toBe('level-2');
    const picked = createStair(m, { position: [0, 0], risers: 16 });
    expect(m.stairs![picked].params).toMatchObject({ risersAuto: false, risers: 16 });
    const inParams = createStair(m, { position: [0, 0], params: { risers: 15 } });
    expect(m.stairs![inParams].params).toMatchObject({ risersAuto: false, risers: 15 });
  });

  it('a defaulted height field is stored as absent', () => {
    const m = threeStoreys();
    const id = createStair(m, { position: [0, 0], baseOffset: 0, topOffset: 0, topLinked: true, height: 0 });
    expect(Object.keys(m.stairs![id])).toEqual(['id', 'name', 'position', 'rotation', 'builder', 'params']);
  });

  it('the height fields survive a save round-trip', () => {
    const m = threeStoreys();
    const id = createStair(m, { position: [0, 0], baseOffset: 150, topLevelId: 'level-2', topOffset: -50 });
    const un = createStair(m, { position: [0, 0], topLinked: false, height: 1_800 });
    const back = deserializeModel(serializeModel(m));
    expect(back.stairs![id]).toMatchObject({ baseOffset: 150, topLevelId: 'level-2', topOffset: -50 });
    expect(back.stairs![un]).toMatchObject({ topLinked: false, height: 1_800 });
    expect(resolveStair(back, back.stairs![un]).metrics).toMatchObject({ rise: 1_800, risers: 10, riserHeight: 180 });
  });
});

describe('store: the calculation follows the height', () => {
  const placed = (): string => {
    useStore.setState({ model: threeStoreys(), activeLevelId: 'level-0' });
    return s().addStair({ position: [0, 0] });
  };

  it('moving the linked storey recounts the risers in the same step', () => {
    const id = placed();
    expect(s().model.stairs![id].params).toMatchObject({ risersAuto: true, risers: 17 });
    s().setLevelElevation('level-1', 3_600);
    expect(resolveStair(s().model, s().model.stairs![id]).metrics).toMatchObject({ rise: 3_600, risers: 21 });
    s().undo();
    expect(s().model.stairs![id].params).toMatchObject({ risers: 17 });
  });

  it('a new going recounts; a picked count is kept through later height changes', () => {
    const id = placed();
    s().updateStairParams(id, { going: 300 });
    expect(s().model.stairs![id].params).toMatchObject({ going: 300, risers: 20 }); // 3040 / 150
    s().updateStairParams(id, { risers: 18 });
    expect(s().model.stairs![id].params).toMatchObject({ risers: 18, risersAuto: false });
    s().updateStair(id, { baseOffset: 500 });
    expect(s().model.stairs![id].params).toMatchObject({ risers: 18 });
    expect(resolveStair(s().model, s().model.stairs![id]).metrics).toMatchObject({ baseZ: 500, rise: 2_540 });
    s().updateStairParams(id, { risersAuto: true });
    expect(s().model.stairs![id].params).toMatchObject({ risers: 17, risersAuto: true }); // 2540 / 150 = 16.9
  });

  it('unlink, relink to a higher storey, offsets; a default is stored as absent', () => {
    const id = placed();
    s().updateStair(id, { topLinked: false, height: 2_000 });
    expect(s().model.stairs![id]).toMatchObject({ topLinked: false, height: 2_000 });
    expect(s().model.stairs![id].params).toMatchObject({ risers: 11 }); // 2000 / 175 = 11.4
    s().updateStair(id, { topLinked: true, topLevelId: 'level-2', topOffset: 100 });
    const st = s().model.stairs![id];
    expect(st).not.toHaveProperty('topLinked');
    expect(st).toMatchObject({ topLevelId: 'level-2', topOffset: 100 });
    expect(resolveStair(s().model, st).metrics.rise).toBe(6_100);
    s().updateStair(id, { topOffset: 0, topLevelId: undefined, baseOffset: 0 });
    const back = s().model.stairs![id];
    expect(back).not.toHaveProperty('topOffset');
    expect(back).not.toHaveProperty('topLevelId');
    expect(back).not.toHaveProperty('baseOffset');
    // A storey the model does not have, and a height that is no height, change nothing.
    const before = s().model;
    s().updateStair(id, { topLevelId: 'nope', height: -5, baseOffset: Number.NaN });
    expect(s().model.stairs![id]).toEqual(before.stairs![id]);
  });

  it('the Stair tool places its height values on the active storey', () => {
    useStore.setState({ model: threeStoreys(), activeLevelId: 'level-0' });
    s().setToolDefaults('stairHeight', { baseOffset: 200, topLinked: false, height: 1_500 });
    expect(s().toolDefaults.stairHeight).toMatchObject({ baseOffset: 200, topLinked: false, height: 1_500 });
    s().startStairTool();
    s().clickStairTool([0, 0]);
    const id = s().clickStairTool([1_000, 0])!;
    const st = s().model.stairs![id];
    expect(st).toMatchObject({ levelId: 'level-0', baseOffset: 200, topLinked: false, height: 1_500 });
    expect(resolveStair(s().model, st).metrics).toMatchObject({ baseZ: 200, rise: 1_500, risers: 9 });
  });

  it('a tool link to a storey not above the active one reads as the next storey', () => {
    const m = threeStoreys();
    const v = { baseOffset: 0, topLinked: true, topLevelId: 'level-0', topOffset: 0, height: 3_000 };
    expect(toolStairHeightFields(v, 'level-1', m.levels)).not.toHaveProperty('topLevelId');
    expect(toolStairHeightFields({ ...v, topLevelId: 'level-2' }, 'level-0', m.levels)).toMatchObject({ topLevelId: 'level-2' });
  });
});

describe('review findings (v80)', () => {
  it('a tool seed saved before v80 counts its risers when read back', () => {
    const { risersAuto: _drop, ...v79 } = { ...BASIC_STAIR_DEFAULTS };
    void _drop;
    const back = toolDefaultsFromSaved({ stair: { builder: 'basic', params: v79 } }, threeStoreys());
    expect(back.stair.params).toMatchObject({ risersAuto: true });
  });

  it('a linked storey at or below the home storey is ignored, and refused as an edit', () => {
    const m = threeStoreys();
    expect(stairSite(m, { levelId: 'level-1', topLevelId: 'level-0' })).toEqual({ baseZ: 3_040, storeyRise: 2_960 });
    expect(stairArrivalLevelId(m, { levelId: 'level-1', topLevelId: 'level-0' })).toBe('level-2');
    useStore.setState({ model: threeStoreys(), activeLevelId: 'level-1' });
    const id = s().addStair({ position: [0, 0] });
    s().updateStair(id, { topLevelId: 'level-0' });
    expect(s().model.stairs![id]).not.toHaveProperty('topLevelId');
  });

  it('unlinking at the same height keeps the stair arriving at the storey above', () => {
    const m = threeStoreys();
    expect(stairArrivalLevelId(m, { topLinked: false, height: 3_040 })).toBe('level-1');
    expect(stairArrivalLevelId(m, { topLinked: false, height: 6_000 })).toBe('level-2');
    expect(stairArrivalLevelId(m, { topLinked: false, height: 1_200 })).toBeNull();
  });

  it('a height typed in the wrong unit keeps the stored count', () => {
    expect(basicAutoRisers(3e8, 250)).toBeNull();
    useStore.setState({ model: threeStoreys(), activeLevelId: 'level-0' });
    const id = s().addStair({ position: [0, 0] });
    s().updateStair(id, { topLinked: false, height: 3e8 });
    expect(s().model.stairs![id].params).toMatchObject({ risers: 17 });
  });

  it('a run typed or dragged in the editor keeps its length: the count is picked', () => {
    const m = threeStoreys();
    const id = createStair(m, { position: [0, 0] });
    const st = m.stairs![id];
    const site = stairSite(m, st);
    expect(basicStairEditor.typed('run', st.params, site, 4_800)).toMatchObject({ going: 300, risersAuto: false });
    expect(basicStairEditor.drag('run', st.params, site, 160)).toMatchObject({ going: 260, risersAuto: false });
  });

  it('a going dragged in the editor previews the count the release stores', () => {
    useStore.setState({ model: threeStoreys(), activeLevelId: 'level-0' });
    const id = s().addStair({ position: [0, 0] });
    s().setStairDraft(id, { going: 300 });
    expect(s().stairDraft!.params).toMatchObject({ going: 300, risers: 20 });
    s().commitStairDraft();
    expect(s().model.stairs![id].params).toMatchObject({ going: 300, risers: 20 });
  });
});
