/**
 * The section gather is shared per published model whatever the renovation
 * context's object identity: a context folded afresh for the same filter
 * (renoContext returns a new object per call, as the grid-crossing crop and
 * every print path do) reuses it rather than re-gathering the whole model.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  addFourElevations,
  renoContext,
  withElementHides,
  DEFAULT_RENO_FILTER_ID,
  type SceneModel,
  type Wall,
} from '../src/core/index';
import { sealModel } from '../src/core/deps/depsIndex';
import { sectionGridCrossings } from '../src/core/site/siteMarks';
import { buildSectionScene, sectionGatherStats } from '../src/core/view/sectionScene';

type Vec2 = [number, number];
let n = 0;
const ids = { makeId: (p: string) => `${p}-${++n}` };
const wall = (m: SceneModel, id: string, a: Vec2, b: Vec2): void => {
  m.walls = { ...m.walls, [id]: { id, name: 'W', baseline: [a, b], justification: 'center', thickness: 200, height: 2700 } as Wall };
};

const published = () => {
  const m = emptyModel();
  wall(m, 'wall-0', [0, 0], [6000, 0]);
  wall(m, 'wall-1', [6000, 0], [6000, 4000]);
  wall(m, 'wall-2', [6000, 4000], [0, 4000]);
  wall(m, 'wall-3', [0, 4000], [0, 0]);
  const elevations = addFourElevations(m, ids);
  m.annotations = { ...m.annotations, g: { id: 'g', kind: 'siteMark', mark: 'grid', points: [[3000, -1000], [3000, 5000]], label: 'A' } as never };
  m.views = { ...m.views };
  for (const id of elevations) {
    const vid = m.sectionLines[id].viewId;
    m.views[vid] = { ...m.views[vid], renovationFilterId: DEFAULT_RENO_FILTER_ID };
  }
  expect(m.renovationFilters[DEFAULT_RENO_FILTER_ID]).toBeTruthy();
  sealModel(m);
  return { m, elevations };
};

describe('section gather cache key', () => {
  it('reuses the gather for a filtered view across fresh renovation contexts', () => {
    const { m, elevations } = published();
    const view = m.views[m.sectionLines[elevations[2]].viewId];
    sectionGridCrossings(m, view);
    const g0 = { ...sectionGatherStats };
    for (let i = 0; i < 3; i++) expect(sectionGridCrossings(m, view).map((c) => c.label)).toEqual(['A']);
    expect(sectionGatherStats.runs - g0.runs).toBe(0);
    expect(sectionGatherStats.reused - g0.reused).toBe(3);
    // The scene built with yet another fresh context shares it too.
    buildSectionScene(m, m.sectionLines[elevations[2]], {}, renoContext(m, DEFAULT_RENO_FILTER_ID));
    expect(sectionGatherStats.runs - g0.runs).toBe(0);
  });

  it('keeps contexts that draw differently apart', () => {
    const { m, elevations } = published();
    const line = m.sectionLines[elevations[2]];
    const g0 = { ...sectionGatherStats };
    buildSectionScene(m, line, {}, null);
    buildSectionScene(m, line, {}, renoContext(m, DEFAULT_RENO_FILTER_ID));
    const hidden = withElementHides(renoContext(m, DEFAULT_RENO_FILTER_ID), m.renovationStyles, { 'wall-0': true });
    expect(buildSectionScene(m, line, {}, hidden).bodies.some((b) => b.solidId === 'wall-0')).toBe(false);
    expect(sectionGatherStats.runs - g0.runs).toBe(3);
    // The same hides folded afresh are the same gather.
    buildSectionScene(m, line, {}, withElementHides(renoContext(m, DEFAULT_RENO_FILTER_ID), m.renovationStyles, { 'wall-0': true }));
    expect(sectionGatherStats.runs - g0.runs).toBe(3);
  });
});
