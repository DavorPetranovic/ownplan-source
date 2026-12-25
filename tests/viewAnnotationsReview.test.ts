/**
 * Review fixes for annotations on section and elevation views (v86, PR #71):
 * hosted annotations outside the solids still print inside the frame; an
 * 'existing' renovation override reaches sections; sheet-export HLR follows
 * each view's own filter; a paste into another Space drops hosted notes; the
 * load drops a note hosted on a view with no section line.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  makeId,
  addFourElevations,
  buildSectionScene,
  buildSectionDrawingContent,
  serializeModel,
  deserializeModel,
  sheetToSvg,
  sheetsToPdf,
  renoContext,
  sectionAnnotationPrintSet,
  withAnnotationBounds,
  sectionBeyondHlrMeshes,
  hiddenLayerMap,
  resolveViewSettings,
  collectClipboard,
  cloneInto,
  emptySelectionRefs,
  docOps,
  RENO_FILTER_AFTER_DEMO_ID,
  LEVEL_0_ID,
  type SceneModel,
  type Id,
  type TextAnno,
} from '../src/core/index';
import { precomputeSectionBeyond } from '../src/render/projection/sectionExport';
import { hlrPlanSegments } from '../src/render/projection/hlr';

type Vec2 = [number, number];
let n = 0;
const ids = { makeId: (p: string) => `${p}-${++n}` };

/** A walled 6 x 4 m room from the origin, 200 thick, 2700 high. */
const room = (m: SceneModel): void => {
  const pts: Vec2[] = [
    [0, 0],
    [6000, 0],
    [6000, 4000],
    [0, 4000],
  ];
  pts.forEach((p, i) => {
    m.walls[`wall-${i}`] = { id: `wall-${i}`, name: 'W', baseline: [p, pts[(i + 1) % 4]], justification: 'center', thickness: 200, height: 2700 };
  });
};

const RECT = { x: 20, y: 60, w: 500, h: 350 };

const sheetWith = (m: SceneModel, viewIds: Id[]): Id => {
  const sheetId = makeId('sheet');
  const viewports: Record<Id, { id: Id; viewId: Id; sheetRect: typeof RECT }> = {};
  viewIds.forEach((viewId, i) => {
    viewports[`vp${i}`] = { id: `vp${i}`, viewId, sheetRect: { ...RECT, y: RECT.y + i * 400 } };
  });
  m.sheets[sheetId] = { id: sheetId, name: 'A-301', size: 'A0', viewports };
  return sheetId;
};

describe('hosted annotations outside the solids', () => {
  it('print inside the viewport frame in SVG and PDF', () => {
    const m = emptyModel();
    room(m);
    const [north] = addFourElevations(m, ids);
    const viewId = m.sectionLines[north].viewId;
    const b = buildSectionScene(m, m.sectionLines[north]).bounds!;
    const note: TextAnno = { id: 'note-left', kind: 'text', position: [b.hMin - 1500, 1000], text: 'LEFT NOTE', hostViewId: viewId };
    const below: TextAnno = { id: 'note-low', kind: 'text', position: [(b.hMin + b.hMax) / 2, b.vMin - 1500], text: 'LOW', hostViewId: viewId };
    m.annotations[note.id] = note;
    m.annotations[below.id] = below;
    const sheetId = sheetWith(m, [viewId]);
    const svg = sheetToSvg(m, sheetId, undefined, precomputeSectionBeyond(m, [sheetId]));
    const page = 841; // A0 landscape height (mm)
    for (const text of ['LEFT NOTE', 'LOW']) {
      const hit = new RegExp(`<text x="([\\d.-]+)" y="([\\d.-]+)"[^>]*>${text}</text>`).exec(svg)!;
      expect(hit).not.toBeNull();
      const x = Number(hit[1]);
      const y = page - Number(hit[2]);
      expect(x).toBeGreaterThanOrEqual(RECT.x);
      expect(x).toBeLessThanOrEqual(RECT.x + RECT.w);
      expect(y).toBeGreaterThanOrEqual(RECT.y);
      expect(y).toBeLessThanOrEqual(RECT.y + RECT.h);
    }
    // The PDF places with the same grown origin: the note's text matrix x sits right of the frame's left edge.
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    const tm = /([\d.-]+) ([\d.-]+) Tm\s*\(LEFT NOTE\) Tj/.exec(pdf)!;
    expect(tm).not.toBeNull();
    const MM2PT = 72 / 25.4;
    expect(Number(tm[1])).toBeGreaterThanOrEqual(RECT.x * MM2PT - 1e-6);
  });

  it('grow the drawing bounds only when they reach past the solids', () => {
    const m = emptyModel();
    room(m);
    const [north] = addFourElevations(m, ids);
    const view = m.views[m.sectionLines[north].viewId];
    const content = buildSectionDrawingContent(m, m.sectionLines[north])!;
    expect(withAnnotationBounds(content, sectionAnnotationPrintSet(m, view), 100)).toBe(content);
    m.annotations['n'] = { id: 'n', kind: 'text', position: [content.bounds.hMin - 2000, 500], text: 'X', hostViewId: view.id };
    const grown = withAnnotationBounds(content, sectionAnnotationPrintSet(m, view), 100);
    expect(grown.bounds.hMin).toBeLessThan(content.bounds.hMin - 2000);
    expect(grown.bounds.vMin).toBe(content.bounds.vMin);
  });
});

describe('renovation filter in sections', () => {
  it("applies an 'existing' override to the cut and the beyond lines", () => {
    const m = emptyModel();
    room(m);
    m.walls['wall-0'].renovation = 'demolition';
    const filterId = 'reno-grey-existing';
    m.renovationFilters[filterId] = { id: filterId, name: 'Grey existing', perStatus: { existing: 'override', demolition: 'hide', proposed: 'show' } };
    m.renovationStyles.existing = { color: '#888888', fillColor: '#dddddd' };
    const reno = renoContext(m, filterId);
    // A section across the room, looking north: it cuts the east and west walls.
    const line = { id: 'l-x', name: 'S', a: [-1000, 2000] as Vec2, b: [7000, 2000] as Vec2, side: 1 as const, viewId: 'v-x' };
    const scene = buildSectionScene(m, line, {}, reno);
    const cut = scene.cuts.find((c) => c.solidId === 'wall-3')!;
    expect(cut.ink).toBe('#888888');
    expect(cut.color).toBe('#dddddd');
    expect(scene.bodies.every((b) => b.status === 'existing')).toBe(true);
    expect(scene.bodies.some((b) => b.solidId === 'wall-0')).toBe(false); // demolition hidden
    const beyond = hlrPlanSegments(sectionBeyondHlrMeshes(scene.bodies));
    const content = buildSectionDrawingContent(m, line, {}, beyond, 'off', reno)!;
    const styled = content.beyondStyled.find((g) => g.status === 'existing');
    expect(styled?.color).toBe('#888888');
    expect(styled!.segments.length).toBeGreaterThan(0);
  });

  it('draws existing work as authored when no filter is given', () => {
    const m = emptyModel();
    room(m);
    const line = { id: 'l-x', name: 'S', a: [-1000, 2000] as Vec2, b: [7000, 2000] as Vec2, side: 1 as const, viewId: 'v-x' };
    const scene = buildSectionScene(m, line);
    expect(scene.cuts.find((c) => c.solidId === 'wall-3')!.ink).toBeUndefined();
    expect(scene.bodies.every((b) => b.status === undefined)).toBe(true);
  });
});

describe('sheet-export HLR per view', () => {
  it('builds each view of one section line with its own renovation filter', () => {
    const m = emptyModel();
    room(m);
    m.walls['wall-0'].renovation = 'demolition';
    const [, , south] = addFourElevations(m, ids);
    const line = m.sectionLines[south];
    expect(docOps.duplicateView(m, line.viewId, 'v-dup')).toBe(true);
    m.views['v-dup'].renovationFilterId = RENO_FILTER_AFTER_DEMO_ID;
    const sheetId = sheetWith(m, [line.viewId, 'v-dup']);
    const beyond = precomputeSectionBeyond(m, [sheetId]);
    expect(Object.keys(beyond).sort()).toEqual([line.viewId, 'v-dup'].sort());
    const expected = (viewId: Id): number => {
      const settings = resolveViewSettings(m.views[viewId], m);
      const scene = buildSectionScene(m, line, hiddenLayerMap(settings), renoContext(m, settings.renovationFilterId));
      return hlrPlanSegments(sectionBeyondHlrMeshes(scene.bodies)).length;
    };
    expect(beyond['v-dup'].length).toBe(expected('v-dup'));
    expect(beyond[line.viewId].length).toBe(expected(line.viewId));
    expect(beyond['v-dup'].length).not.toBe(beyond[line.viewId].length);
  });
});

describe('hosted annotations on paste and load', () => {
  it('a paste into a model without the host view leaves the hosted note out', () => {
    const src = emptyModel();
    room(src);
    const [north] = addFourElevations(src, ids);
    const viewId = src.sectionLines[north].viewId;
    src.annotations['hn'] = { id: 'hn', kind: 'text', position: [100, 100], text: 'HOSTED', hostViewId: viewId };
    src.annotations['pn'] = { id: 'pn', kind: 'text', position: [100, 100], text: 'PLAN', levelId: LEVEL_0_ID };
    const data = collectClipboard(src, { ...emptySelectionRefs(), annotationIds: ['hn', 'pn'] }, LEVEL_0_ID);
    const other = emptyModel();
    const pasted = cloneInto(other, data, LEVEL_0_ID);
    const texts = pasted.annotationIds.map((id) => (other.annotations[id] as TextAnno).text);
    expect(texts).toEqual(['PLAN']);
    // In the source model the hosted note pastes with its view.
    const again = cloneInto(src, data, LEVEL_0_ID);
    expect(again.annotationIds.map((id) => (src.annotations[id] as TextAnno).hostViewId).filter(Boolean)).toEqual([viewId]);
  });

  it('the load drops a note hosted on a view with no section line', () => {
    const m = emptyModel();
    room(m);
    const [north] = addFourElevations(m, ids);
    const viewId = m.sectionLines[north].viewId;
    m.views['v-plan'] = { id: 'v-plan', name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 };
    m.annotations['ok'] = { id: 'ok', kind: 'text', position: [0, 0], text: 'OK', hostViewId: viewId };
    m.annotations['on-plan'] = { id: 'on-plan', kind: 'text', position: [0, 0], text: 'P', hostViewId: 'v-plan' };
    const back = deserializeModel(serializeModel(m));
    expect(back.annotations['ok']).toBeDefined();
    expect(back.annotations['on-plan']).toBeUndefined();
  });
});
