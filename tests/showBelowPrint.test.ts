/**
 * A plan view's `showBelow` (P7-T1) prints the storey below as a faint
 * underlay in both emitters. The on-screen sheet draws the exporter's chunks,
 * so it shows the same underlay (the sheet tile drew it on its own before P4).
 */
import { describe, expect, it } from 'vitest';
import {
  SHOW_BELOW_INK,
  createPolygonProfile,
  emptyModel,
  levelBelowId,
  makeId,
  sheetToSvg,
  sheetsToPdf,
  showBelowPrint,
  type SceneModel,
} from '../src/core/index';

const twoStoreys = (showBelow: boolean): SceneModel => {
  const m = emptyModel();
  m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3000 };
  // A box on the ground storey and a smaller one upstairs.
  const pid = createPolygonProfile(m, [[0, 0], [4000, 0], [4000, 3000], [0, 3000]], 'Box');
  const ex = makeId('extrusion');
  m.extrusions[ex] = { id: ex, name: 'Box', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 1000 };
  const up = createPolygonProfile(m, [[1000, 1000], [2000, 1000], [2000, 2000], [1000, 2000]], 'Up');
  const ux = makeId('extrusion');
  m.extrusions[ux] = { id: ux, name: 'Up', type: 'extrudeRegion', outerProfileId: up, holeProfileIds: [], height: 1000, levelId: 'level-1' };
  m.views.up = { id: 'up', name: 'Level 1', kind: 'plan', levelId: 'level-1', scale: 100, showBelow };
  m.sheets.s1 = {
    id: 's1',
    name: 'Plans',
    size: 'A3',
    viewports: { d1: { id: 'd1', viewId: 'up', sheetRect: { x: 40, y: 60, w: 200, h: 150 } } },
  };
  m.sheetOrder = ['s1'];
  return m;
};

// SHOW_BELOW_INK #cbd5e1 as PDF RGB.
const PDF_INK = '0.796 0.835 0.882 RG';

describe('show below prints', () => {
  it('finds the storey below by elevation', () => {
    const m = twoStoreys(true);
    expect(levelBelowId(m, 'level-1')).toBe('level-0');
    expect(levelBelowId(m, 'level-0')).toBeNull();
    expect(showBelowPrint(m, 'level-1')?.segments).toHaveLength(4);
  });

  it('draws the storey below in the SVG and the PDF only when the view asks', () => {
    const on = twoStoreys(true);
    const off = twoStoreys(false);
    expect(sheetToSvg(on, 's1')).toContain(`stroke="${SHOW_BELOW_INK}"`);
    expect(sheetToSvg(off, 's1')).not.toContain(`stroke="${SHOW_BELOW_INK}"`);
    const pdf = (m: SceneModel) => new TextDecoder('latin1').decode(sheetsToPdf(m, ['s1']));
    expect(pdf(on)).toContain(PDF_INK);
    expect(pdf(off)).not.toContain(PDF_INK);
  });
});
