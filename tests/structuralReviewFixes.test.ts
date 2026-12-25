import './ui/indexedDBStub'; // must load before @state/store
/**
 * Regression tests for the review findings on Profiles and beams/columns
 * (2026-11-21): hollow-section corners, a column top at or below its foot,
 * columns on the storeys they pass through, catalogue keys on edited sizes,
 * and the tool values' reference point.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  LEVEL_0_ID,
  columnZRange,
  createStructuralMember,
  emptyModel,
  parametricRings,
  patchedSectionProfile,
  patchedStructural,
  sectionProfileFromCatalogue,
  structuralOnStorey,
  type Column,
  type SceneModel,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const segsCross = (a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean => {
  const o = (p: Vec2, q: Vec2, r: Vec2): number => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
};
const ringsCross = (r1: Vec2[], r2: Vec2[]): boolean => {
  for (let i = 0; i < r1.length; i++)
    for (let j = 0; j < r2.length; j++)
      if (segsCross(r1[i], r1[(i + 1) % r1.length], r2[j], r2[(j + 1) % r2.length])) return true;
  return false;
};

const storeys = (): SceneModel => {
  const m = emptyModel();
  m.levels['l1'] = { id: 'l1', name: 'L1', elevation: 3000 };
  m.levels['l2'] = { id: 'l2', name: 'L2', elevation: 6000 };
  return m;
};

describe('hollow sections', () => {
  it('a large outer radius with a small inner one keeps the hole inside the outline', () => {
    for (const dims of [
      { d: 100, b: 100, t: 3, ro: 20, ri: 3 },
      { d: 100, b: 100, t: 3, ro: 20, ri: 0 },
      { d: 100, b: 50, t: 4, ro: 30, ri: 6 },
    ]) {
      const r = parametricRings('rhs', dims)!;
      expect(ringsCross(r.outer, r.holes[0])).toBe(false);
    }
  });
});

describe('column heights', () => {
  it('a top at or below the foot is refused, never turned into a 3000 mm column', () => {
    const m = storeys();
    const id = createStructuralMember(m, { kind: 'column', position: [0, 0] });
    const c = m.structuralMembers![id] as Column;
    expect(columnZRange(m, c)).toEqual({ baseZ: 0, topZ: 3000 });
    expect(patchedStructural(m, c, { baseOffset: 3000 })).toBeNull();
    expect(patchedStructural(m, c, { baseOffset: 3500 })).toBeNull();
    expect(patchedStructural(m, c, { topOffset: -3000 })).toBeNull();
    expect(patchedStructural(m, c, { baseOffset: 500 })).not.toBeNull();
    expect(() => createStructuralMember(m, { kind: 'column', position: [0, 0], baseOffset: 3000 })).toThrow();
  });

  it('a column is on every storey whose floor its height passes; a beam only on its own', () => {
    const m = storeys();
    const tall = createStructuralMember(m, { kind: 'column', position: [0, 0], topLevelId: 'l2', levelId: LEVEL_0_ID });
    const short = createStructuralMember(m, { kind: 'column', position: [0, 0], levelId: LEVEL_0_ID });
    const beam = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [1000, 0], startZ: 2900, levelId: LEVEL_0_ID });
    const on = (id: string, l: string): boolean => structuralOnStorey(m, m.structuralMembers![id], l);
    expect([on(tall, LEVEL_0_ID), on(tall, 'l1'), on(tall, 'l2')]).toEqual([true, true, false]);
    expect([on(short, LEVEL_0_ID), on(short, 'l1')]).toEqual([true, false]);
    expect([on(beam, LEVEL_0_ID), on(beam, 'l1')]).toEqual([true, false]);
  });
});

describe('catalogue sizes', () => {
  it('adding an optional radius makes it another section: the key goes and the name says so', () => {
    const p = sectionProfileFromCatalogue('au:240x45 MGP10', 'p')!;
    const edited = patchedSectionProfile(p, { dims: { r: 20 } })!;
    expect(edited.catalogueKey).toBeUndefined();
    expect(edited.name).toBe('240x45 MGP10 (modified)');
    // A name given in the same edit is kept.
    expect(patchedSectionProfile(p, { dims: { r: 20 }, name: 'Rounded' })!.name).toBe('Rounded');
    useStore.setState({ model: emptyModel() });
    const s = useStore.getState();
    const id = s.importCatalogueProfile('au:240x45 MGP10');
    s.updateSectionProfile(id, { dims: { r: 20 } });
    const again = useStore.getState().importCatalogueProfile('au:240x45 MGP10');
    expect(again).not.toBe(id);
    expect(useStore.getState().model.sectionProfiles[again].dims).toEqual({ d: 240, b: 45 });
  });
});

describe('tool values', () => {
  it('the reference point must be a cardinal point', () => {
    const s = useStore.getState();
    s.setToolDefaults('beam', { anchor: 42 } as never);
    expect(useStore.getState().toolDefaults.beam.anchor).toBe(8);
    s.setToolDefaults('beam', { anchor: 2 } as never);
    expect(useStore.getState().toolDefaults.beam.anchor).toBe(2);
  });
});
