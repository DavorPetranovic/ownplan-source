/**
 * Shadow study review fixes (PR #96): a basement never becomes the ground the
 * shadows fall on, "Make 21 June diagrams" is one undo step, and the shadow
 * cache recomputes after a core setter changes the same model object.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  emptyModel,
  createPolygonProfile,
  makeId,
  shadowsAt,
  shadowGroundLevel,
  shadowGroundZ,
  setSiteTrueNorth,
  setSiteLocation,
  clearShadowCache,
  LEVEL_0_ID,
  type SceneModel,
  type ShadowStudyTime,
} from '../src/core/index';

const NOON_21_JUNE: ShadowStudyTime = { date: { year: 2026, month: 6, day: 21 }, hour: 12 };

const addBox = (m: SceneModel): void => {
  const pid = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'P');
  const id = makeId('extrusion');
  m.extrusions[id] = { id, name: 'Box', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000 };
};

const minY = (m: SceneModel): number => Math.min(...shadowsAt(m, NOON_21_JUNE).base.flatMap((r) => r.outer.map((p) => p[1])));

const addBasement = (m: SceneModel): void => {
  m.levels.bsmt = { id: 'bsmt', name: 'Basement', elevation: -3000 };
};

describe('ground storey (review finding 1)', () => {
  it('a basement leaves the shadow of a 3 m box unchanged', () => {
    const plain = emptyModel();
    addBox(plain);
    const withBasement = structuredClone(plain);
    addBasement(withBasement);
    expect(shadowGroundLevel(withBasement)?.id).toBe(LEVEL_0_ID);
    expect(shadowGroundZ(withBasement)).toBe(0);
    expect(minY(withBasement)).toBeCloseTo(minY(plain), 3);
  });

  it('with no storey at 0 the one nearest to it is the ground, the higher on a tie', () => {
    const m = emptyModel();
    m.levels = {
      a: { id: 'a', name: 'A', elevation: -3000 },
      b: { id: 'b', name: 'B', elevation: 3000 },
      c: { id: 'c', name: 'C', elevation: 6000 },
    };
    expect(shadowGroundLevel(m)?.id).toBe('b');
    m.levels.d = { id: 'd', name: 'D', elevation: 1200 };
    expect(shadowGroundZ(m)).toBe(1200);
    expect(shadowGroundLevel({ levels: {} })).toBeNull();
    expect(shadowGroundZ({ levels: {} })).toBe(0);
  });
});

describe('Make 21 June diagrams (review findings 1 and 2)', () => {
  const INITIAL_STATE = useStore.getState();
  beforeEach(() => {
    const m = emptyModel();
    addBasement(m);
    useStore.setState({ model: m, history: { past: [], future: [] }, activeLevelId: LEVEL_0_ID });
  });
  afterEach(() => {
    useStore.setState(INITIAL_STATE, true);
  });

  it('is one undo step, and one undo restores the model', () => {
    const before = useStore.getState().model;
    const sheetId = useStore.getState().makeShadowDiagrams(2026);
    expect(sheetId).toBeTruthy();
    const s = useStore.getState();
    expect(s.history.past).toHaveLength(1);
    expect(s.history.past[0]).toBe(before);
    expect(Object.keys(s.model.sheets[sheetId!].viewports)).toHaveLength(3);
    const shadowViews = Object.values(s.model.views).filter((v) => v.shadowStudy);
    expect(shadowViews).toHaveLength(3);
    // The diagrams are plans of the ground storey, never the basement.
    for (const v of shadowViews) expect(v.kind === 'plan' && v.levelId).toBe(LEVEL_0_ID);
    s.undo();
    const after = useStore.getState().model;
    expect(after.sheets[sheetId!]).toBeUndefined();
    expect(Object.values(after.views).filter((v) => v.shadowStudy)).toHaveLength(0);
    expect(useStore.getState().history.past).toHaveLength(0);
  });
});

describe('shadow cache (review finding 3)', () => {
  it('turns the shadow after setSiteTrueNorth on the same model object', () => {
    const m = emptyModel();
    addBox(m);
    const s1 = shadowsAt(m, NOON_21_JUNE);
    expect(setSiteTrueNorth(m, 90)).toBe(true);
    const s2 = shadowsAt(m, NOON_21_JUNE);
    expect(s2).not.toBe(s1);
    expect(s2.base).not.toEqual(s1.base);
  });

  it('recomputes after setSiteLocation on the same model object', () => {
    const m = emptyModel();
    addBox(m);
    const s1 = shadowsAt(m, NOON_21_JUNE);
    expect(setSiteLocation(m, { lat: -12.46, lon: 130.84, tzOffset: 9.5 })).toBe(true);
    const s2 = shadowsAt(m, NOON_21_JUNE);
    expect(s2.sun.altitude).not.toBeCloseTo(s1.sun.altitude, 1);
  });

  it('still answers repeat calls from the cache, and clearShadowCache forgets an in-place nested edit', () => {
    const m = emptyModel();
    addBox(m);
    const s1 = shadowsAt(m, NOON_21_JUNE);
    expect(shadowsAt(m, NOON_21_JUNE)).toBe(s1);
    const ex = Object.values(m.extrusions)[0];
    ex.height = 6000;
    clearShadowCache(m);
    const s2 = shadowsAt(m, NOON_21_JUNE);
    expect(s2).not.toBe(s1);
    expect(minY({ ...m } as SceneModel)).toBeLessThan(Math.min(...s1.base.flatMap((r) => r.outer.map((p) => p[1]))));
  });
});
