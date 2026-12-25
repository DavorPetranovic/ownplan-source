/**
 * Roof stage 4 review fixes (v87): a roof plan picks and prints what it draws.
 *  - picking skips rooms, stairs, members and openings, and reaches the roofs
 *    of lower storeys (roofsForRoofPlan);
 *  - wall fills (poché) stand down on a roof plan, on screen and in print
 *    (planFillKept), and material hatches follow one rule (planHatchesShown);
 *  - room tags do not print on a roof plan (the canvas hides Rooms2D there).
 */
import { describe, expect, it } from 'vitest';
import {
  createRoom,
  createStructuralMember,
  emptyModel,
  insertRoofDemo,
  pickCandidatesAt,
  planFillKept,
  planHatchesShown,
  planUnderlayPrint,
  sheetToSvg,
  sheetsToPdf,
  type SceneModel,
  type View,
} from '../src/core/index';
import { annotationPrintSet } from '../src/core/export/annoPrint';

const INSIDE: [number, number] = [1500, 1500];

const house = (): { m: SceneModel; roofId: string } => {
  const m = emptyModel();
  const { roofId } = insertRoofDemo(m);
  return { m, roofId };
};

const kinds = (m: SceneModel, levelId: string, roofPlan: boolean): string[] =>
  pickCandidatesAt(m, INSIDE, 50, null, null, levelId, { roofPlan }).map((c) => c.candidate.kind);

const planView = (roofPlan: boolean): View => ({
  id: 'view-rp',
  name: 'Plan',
  kind: 'plan',
  levelId: 'level-0',
  scale: 100,
  ...(roofPlan ? { roofPlan: true } : {}),
});

/** The house on an A1 sheet with one plan viewport. */
const onSheet = (m: SceneModel, view: View): string => {
  m.views[view.id] = view;
  m.sheets['sheet-rp'] = {
    id: 'sheet-rp',
    name: 'A-201',
    size: 'A1',
    viewports: { vp1: { id: 'vp1', viewId: view.id, sheetRect: { x: 40, y: 60, w: 600, h: 450 } } },
    titleBlock: { project: 'Roofs', drawingNo: 'A-201' },
  };
  return 'sheet-rp';
};

const pdfText = (m: SceneModel, sheetId: string): string => Buffer.from(sheetsToPdf(m, [sheetId])).toString('latin1');

describe('roof plan picking', () => {
  it('skips the rooms and members a roof plan hides, so a click inside the house takes the roof', () => {
    const { m } = house();
    createRoom(m, { boundary: [[500, 500], [2500, 500], [2500, 2500], [500, 2500]], name: 'KITCHEN' });
    createStructuralMember(m, { kind: 'beam', start: [500, 1500], end: [2500, 1500] });
    const floor = kinds(m, 'level-0', false);
    expect(floor).toContain('room');
    expect(floor).toContain('structural');
    expect(kinds(m, 'level-0', true)).toEqual(['roof']);
  });

  it('picks the roofs of lower storeys on the roof plan of an upper storey', () => {
    const { m } = house();
    m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3000 };
    expect(kinds(m, 'level-1', false)).not.toContain('roof');
    expect(kinds(m, 'level-1', true)).toContain('roof');
  });
});

describe('roof plan fills and hatches', () => {
  it('drops wall fills on a roof plan and keeps every other fill', () => {
    const m = { walls: { w: {} }, extrusions: { x: {} } } as unknown as SceneModel;
    expect(planFillKept(m, 'w', { roofPlan: true })).toBe(false);
    expect(planFillKept(m, 'x', { roofPlan: true })).toBe(true);
    expect(planFillKept(m, 'p', { roofPlan: true })).toBe(true);
    // A roof plan has no cut: the plan cut pref does not reach it.
    expect(planFillKept(m, 'x', { roofPlan: true, planCut: true })).toBe(true);
    expect(planFillKept(m, 'w', {})).toBe(true);
    expect(planFillKept(m, 'w', { planCut: true })).toBe(false);
    expect(planFillKept(m, 'x', { planCut: true })).toBe(false);
    expect(planHatchesShown({ roofPlan: true, planCut: true })).toBe(true);
    expect(planHatchesShown({ planCut: true })).toBe(false);
    expect(planHatchesShown({})).toBe(true);
  });

  it('prints no wall poché under a roof plan in SVG and PDF', () => {
    const fillWalls = (m: SceneModel) => {
      for (const w of Object.values(m.walls)) (w as { fillId?: string }).fillId = 'fill-solid';
    };
    const floor = house().m;
    fillWalls(floor);
    expect(planUnderlayPrint(floor, planView(false), 'level-0', null, 100, {}).fills.length).toBeGreaterThan(0);
    const roof = house().m;
    fillWalls(roof);
    expect(planUnderlayPrint(roof, planView(true), 'level-0', null, 100, { roofPlan: true }).fills).toEqual([]);

    // Through both emitters: the filled walls add nothing to a roof plan sheet.
    const bare = house().m;
    const bareSheet = onSheet(bare, planView(true));
    const filled = house().m;
    fillWalls(filled);
    const filledSheet = onSheet(filled, planView(true));
    expect(sheetToSvg(filled, filledSheet)).toBe(sheetToSvg(bare, bareSheet));
    const strip = (s: string) => s.replace(/\/CreationDate \([^)]*\)/g, '');
    expect(strip(pdfText(filled, filledSheet))).toBe(strip(pdfText(bare, bareSheet)));
    // On a floor plan the same walls do print their poché.
    const floorBare = house().m;
    const floorFilled = house().m;
    fillWalls(floorFilled);
    expect(sheetToSvg(floorFilled, onSheet(floorFilled, planView(false)))).not.toBe(
      sheetToSvg(floorBare, onSheet(floorBare, planView(false))),
    );
  });
});

describe('roof plan room tags', () => {
  it('prints room tags on a floor plan and none on a roof plan, in SVG and PDF', () => {
    const withRoom = (roofPlan: boolean) => {
      const { m } = house();
      createRoom(m, { boundary: [[500, 500], [2500, 500], [2500, 2500], [500, 2500]], name: 'KITCHEN' });
      return { m, sheetId: onSheet(m, planView(roofPlan)) };
    };
    const floor = withRoom(false);
    expect(annotationPrintSet(floor.m, floor.m.views['view-rp'], 'level-0').texts.some((t) => t.text === 'KITCHEN')).toBe(true);
    expect(sheetToSvg(floor.m, floor.sheetId)).toContain('KITCHEN');
    expect(pdfText(floor.m, floor.sheetId)).toContain('KITCHEN');
    const roof = withRoom(true);
    expect(annotationPrintSet(roof.m, roof.m.views['view-rp'], 'level-0').texts.some((t) => t.text === 'KITCHEN')).toBe(false);
    expect(sheetToSvg(roof.m, roof.sheetId)).not.toContain('KITCHEN');
    expect(pdfText(roof.m, roof.sheetId)).not.toContain('KITCHEN');
  });
});
