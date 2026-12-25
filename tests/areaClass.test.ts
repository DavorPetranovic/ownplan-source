// @vitest-environment jsdom
/**
 * Statutory area classes (v65) — the first platform gap built from a
 * reproduction-loop finding (ledger L1: council GFA excludes garage/porch/
 * outdoor; one DA stated three conflicting GFAs). Covers: the 'living'
 * default (pre-v65 models unchanged), class-aware totalGfaM2/gfaScheduleRows,
 * footprint/coverage still counting every class, the per-class breakdown,
 * and the store setter's delete-when-default idiom (with its commit label
 * reaching the P1 action log).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  areaByClassM2,
  emptyModel,
  extrusionAreaClass,
  footprintM2,
  gfaByBuildingM2,
  gfaScheduleRows,
  totalGfaM2,
  UNASSIGNED_BUILDING,
} from '@core/index';
import {
  _resetActionLogForTests,
  enableActionLog,
  pendingActionEvents,
} from '@state/actionLog';
import { authorRegion, authorSiteTerrain, rect } from '../scripts/repro/kit';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  _resetActionLogForTests();
});

const buildModel = () => {
  const m = emptyModel();
  authorSiteTerrain(m, rect(0, 0, 20_000, 30_000), 'Site');
  const living = authorRegion(m, rect(0, 0, 10_000, 10_000), 'Living'); // 100 m²
  const garage = authorRegion(m, rect(10_000, 0, 6_000, 6_000), 'Garage'); // 36 m²
  m.extrusions[garage].areaClass = 'garage';
  return { m, living, garage };
};

describe('class-aware GFA', () => {
  it('defaults to living (pre-v65 models count exactly as before)', () => {
    const m = emptyModel();
    const id = authorRegion(m, rect(0, 0, 10_000, 10_000), 'Solid');
    expect(extrusionAreaClass(m.extrusions[id])).toBe('living');
    expect(totalGfaM2(m)).toBeCloseTo(100, 6);
  });

  it('excludes garage-classed solids from GFA and the per-level rows', () => {
    const { m } = buildModel();
    expect(totalGfaM2(m)).toBeCloseTo(100, 6);
    const level0 = gfaScheduleRows(m).find((r) => r.label === 'Level 0');
    expect(level0?.areaM2).toBeCloseTo(100, 6);
  });

  it('footprint / site coverage still count every class', () => {
    const { m } = buildModel();
    expect(footprintM2(m)).toBeCloseTo(136, 6); // 100 living + 36 garage
  });

  it('breaks areas down per class', () => {
    const { m } = buildModel();
    const byClass = areaByClassM2(m);
    expect(byClass.living).toBeCloseTo(100, 6);
    expect(byClass.garage).toBeCloseTo(36, 6);
    expect(byClass.porch).toBeUndefined();
  });
});

describe('per-building attribution (v68)', () => {
  it('groups GFA by building label; untagged solids fall to Unassigned; garages stay excluded', () => {
    const m = emptyModel();
    const principal = authorRegion(m, rect(0, 0, 10_000, 10_000), 'P'); // 100 m²
    m.extrusions[principal].building = 'Principal dwelling';
    const secondary = authorRegion(m, rect(15_000, 0, 7_000, 7_000), 'S'); // 49 m²
    m.extrusions[secondary].building = 'Secondary dwelling';
    const garage = authorRegion(m, rect(0, 15_000, 6_000, 6_000), 'G'); // garage-classed
    m.extrusions[garage].building = 'Principal dwelling';
    m.extrusions[garage].areaClass = 'garage';
    authorRegion(m, rect(25_000, 0, 4_000, 4_000), 'Loose'); // 16 m², untagged

    const byBuilding = gfaByBuildingM2(m);
    expect(byBuilding['Principal dwelling']).toBeCloseTo(100, 6); // garage excluded
    expect(byBuilding['Secondary dwelling']).toBeCloseTo(49, 6);
    expect(byBuilding[UNASSIGNED_BUILDING]).toBeCloseTo(16, 6);
  });

  it('setExtrusionBuilding trims, labels the commit, and clears on empty', () => {
    const s = () => useStore.getState();
    const m = emptyModel();
    const id = authorRegion(m, rect(0, 0, 5_000, 5_000), 'Solid');
    useStore.setState({ model: m });
    enableActionLog();

    s().setExtrusionBuilding(id, '  Secondary dwelling  ');
    expect(s().model.extrusions[id].building).toBe('Secondary dwelling');
    s().setExtrusionBuilding(id, '   ');
    expect('building' in s().model.extrusions[id]).toBe(false);
    expect(pendingActionEvents().map((e) => e.label)).toEqual(['solid.building', 'solid.building']);
  });
});

describe('setExtrusionAreaClass', () => {
  it('sets non-default classes, deletes the field for living, and labels the commit', () => {
    const s = () => useStore.getState();
    const m = emptyModel();
    const id = authorRegion(m, rect(0, 0, 5_000, 5_000), 'Solid');
    useStore.setState({ model: m });
    enableActionLog();

    s().setExtrusionAreaClass(id, 'outdoor');
    expect(s().model.extrusions[id].areaClass).toBe('outdoor');

    s().setExtrusionAreaClass(id, 'living');
    expect('areaClass' in s().model.extrusions[id]).toBe(false);

    const labels = pendingActionEvents().map((e) => e.label);
    expect(labels).toEqual(['solid.areaClass', 'solid.areaClass']);
  });
});
