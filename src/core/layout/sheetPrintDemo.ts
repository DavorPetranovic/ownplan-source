/**
 * The sheet print demo (dev, `?demo=sheets`; gaps G19, G20, G31): a walled
 * room with a note that uses m² and °, a section S-01 through it and four
 * exterior elevations, true north at 20°, and two sheets. A-101 holds the
 * ground floor plan (its markers print with their references, a scale bar and
 * a north point turned to true north); A-201 holds the section as drawing 2
 * and the north elevation as drawing 3. Mutates the model; returns the plan
 * sheet's id.
 */
import { LEVEL_0_ID, type Id, type SceneModel, type TextAnno } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { createWall, makeId } from '../model';
import { addFourElevations } from '../view/elevations';

export const SHEET_DEMO_PLAN_SHEET = 'sheet-demo-plans';
export const SHEET_DEMO_SECTION_SHEET = 'sheet-demo-sections';

export const insertSheetPrintDemo = (m: SceneModel): Id => {
  const pts: Vec2[] = [
    [0, 0],
    [9000, 0],
    [9000, 6000],
    [0, 6000],
  ];
  pts.forEach((a, i) => {
    const id = createWall(m, [a, pts[(i + 1) % 4]], `Demo wall ${i + 1}`, { levelId: LEVEL_0_ID, thickness: 200 });
    m.walls[id].height = 2700;
  });
  m.annotations['anno-demo-note'] = {
    id: 'anno-demo-note',
    kind: 'text',
    text: 'Living 54 m² ± 0.5, roof 22.5°, Ø90 stormwater',
    position: [4500, 3000],
  } as TextAnno;
  const ids = { makeId };
  const elevations = addFourElevations(m, ids);
  // A cross section through the middle, looking north.
  const secView = makeId('view');
  const secLine = makeId('secline');
  m.views[secView] = { id: secView, name: 'Section S-01', kind: 'section', scale: 50, sectionLineId: secLine };
  m.sectionLines[secLine] = { id: secLine, name: 'S-01', a: [-1500, 3000], b: [10500, 3000], side: 1, viewId: secView };
  const planView = makeId('view');
  m.views[planView] = { id: planView, name: 'Ground floor plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 };
  m.docSettings = { ...m.docSettings, trueNorth: 20 };
  m.sheets[SHEET_DEMO_PLAN_SHEET] = {
    id: SHEET_DEMO_PLAN_SHEET,
    name: 'Plans',
    size: 'A3',
    number: 'A-101',
    viewports: { d1: { id: 'd1', viewId: planView, number: '1', sheetRect: { x: 20, y: 60, w: 300, h: 200 } } },
  };
  const north = elevations[0] ? m.sectionLines[elevations[0]].viewId : null;
  m.sheets[SHEET_DEMO_SECTION_SHEET] = {
    id: SHEET_DEMO_SECTION_SHEET,
    name: 'Sections and elevations',
    size: 'A3',
    number: 'A-201',
    viewports: {
      d2: { id: 'd2', viewId: secView, number: '2', sheetRect: { x: 20, y: 150, w: 300, h: 100 }, scaleBar: true },
      ...(north ? { d3: { id: 'd3', viewId: north, number: '3', sheetRect: { x: 20, y: 60, w: 300, h: 70 } } } : {}),
    },
  };
  m.sheetOrder = [...m.sheetOrder.filter((id) => id !== SHEET_DEMO_PLAN_SHEET && id !== SHEET_DEMO_SECTION_SHEET), SHEET_DEMO_PLAN_SHEET, SHEET_DEMO_SECTION_SHEET];
  return SHEET_DEMO_PLAN_SHEET;
};
