/**
 * Annotations on section and elevation views, and the renovation filter in
 * sections (v86, gap G15): hosted dimensions and notes keep their view and
 * (h, v) points through save and load, print inside the view's drawing in
 * SVG and PDF and stay off the plan; the section engine hides or restyles
 * solids by renovation status; the section snap and the dimension direction.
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
  snapSectionPoint,
  sectionDimDirection,
  splitBeyondByStatus,
  hostedAnnotations,
  annotationPrintSet,
  sectionAnnotationPrintSet,
  withAnnotationBounds,
  removeViews,
  placeModelPointOnPaper,
  SCHEMA_VERSION,
  RENO_FILTER_DEMOLITION_ID,
  RENO_FILTER_AFTER_DEMO_ID,
  LEVEL_0_ID,
  type SceneModel,
  type Id,
  type DimensionAnno,
  type TextAnno,
} from '../src/core/index';
import { precomputeSectionBeyond } from '../src/render/projection/sectionExport';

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

const sheetWith = (m: SceneModel, viewId: Id): Id => {
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = { id: sheetId, name: 'A-301', size: 'A1', viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 500, h: 350 } } } };
  return sheetId;
};

/** A room, its four elevations, a 2700 high dimension and a note hosted on the north one. */
const hostedSetup = () => {
  const m = emptyModel();
  room(m);
  const [north] = addFourElevations(m, ids);
  const viewId = m.sectionLines[north].viewId;
  const dim: DimensionAnno = {
    id: 'dim-h',
    kind: 'dimension',
    dimType: 'aligned',
    a: { point: [500, 0] },
    b: { point: [500, 2700] },
    direction: Math.PI / 2,
    hostViewId: viewId,
  };
  const note: TextAnno = { id: 'note-n', kind: 'text', position: [3000, 3200], text: 'BRICK FACE', hostViewId: viewId };
  m.annotations[dim.id] = dim;
  m.annotations[note.id] = note;
  return { m, north, viewId };
};

describe('annotations hosted on an elevation view', () => {
  it('store their view and (h, v) points, and survive save and load', () => {
    const { m, viewId } = hostedSetup();
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
    const back = deserializeModel(serializeModel(m));
    const dim = back.annotations['dim-h'] as DimensionAnno;
    expect(dim.hostViewId).toBe(viewId);
    expect(dim.a.point).toEqual([500, 0]);
    expect(dim.b.point).toEqual([500, 2700]);
    expect((back.annotations['note-n'] as TextAnno).hostViewId).toBe(viewId);
    expect(hostedAnnotations(back, viewId).map((a) => a.id).sort()).toEqual(['dim-h', 'note-n']);
  });

  it('are dropped on load when their view is gone, and deleted with their view', () => {
    const { m, viewId } = hostedSetup();
    const orphan = structuredClone(m);
    delete orphan.views[viewId];
    const back = deserializeModel(serializeModel(orphan));
    expect(back.annotations['dim-h']).toBeUndefined();
    expect(back.annotations['note-n']).toBeUndefined();
    removeViews(m, [viewId]);
    expect(hostedAnnotations(m, viewId)).toEqual([]);
  });

  it('print inside the elevation drawing in SVG and PDF, and never on a plan', () => {
    const { m, viewId } = hostedSetup();
    const sheetId = sheetWith(m, viewId);
    const beyond = precomputeSectionBeyond(m, [sheetId]);
    const set = sectionAnnotationPrintSet(m, m.views[viewId]);
    expect(set.texts.map((t) => t.text)).toEqual(['2.70 m', 'BRICK FACE']);
    // The dimension is plumb: its line runs at h = 500 + offset, from v 0 to 2700.
    const main = set.lines.find((l) => Math.abs(l.a[1] - 0) < 1e-6 && Math.abs(l.b[1] - 2700) < 1e-6 && Math.abs(l.a[0] - l.b[0]) < 1e-6 && Math.abs(l.a[0] - 500) > 1);
    expect(main).toBeDefined();
    const svg = sheetToSvg(m, sheetId, undefined, beyond);
    expect(svg).toContain('>2.70 m</text>');
    expect(svg).toContain('>BRICK FACE</text>');
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId], undefined, beyond));
    expect(pdf).toContain('(2.70 m) Tj');
    expect(pdf).toContain('(BRICK FACE) Tj');
    // A plan view of the ground floor prints neither.
    const planId = Object.values(m.views).find((v) => v.kind === 'plan')?.id;
    const plan = planId ? m.views[planId] : { id: 'p', name: 'P', kind: 'plan' as const, levelId: LEVEL_0_ID, scale: 100 };
    const planSet = annotationPrintSet(m, plan, LEVEL_0_ID);
    expect(planSet.texts.map((t) => t.text)).not.toContain('BRICK FACE');
    expect(planSet.texts.map((t) => t.text)).not.toContain('2.70 m');
  });

  it('print in the hosted drawing at the same place the drawing puts that (h, v) point', () => {
    const { m, viewId } = hostedSetup();
    const sheetId = sheetWith(m, viewId);
    const svg = sheetToSvg(m, sheetId, undefined, precomputeSectionBeyond(m, [sheetId]));
    // The note's (h, v) lands where the drawing puts that point: origin at the drawing's lower left.
    // Bounds grown by the hosted annotations (v86 review): a dimension tick reaches below the ground.
    const content = buildSectionDrawingContent(m, m.sectionLines[m.views[viewId].sectionLineId!])!;
    const b = withAnnotationBounds(content, sectionAnnotationPrintSet(m, m.views[viewId]), 100).bounds;
    const [px, py] = placeModelPointOnPaper([3000, 3200], [b.hMin, b.vMin], 100, { x: 20, y: 60, w: 500, h: 350 });
    const page = 594; // A1 landscape height (mm)
    const hit = /<text x="([\d.]+)" y="([\d.]+)" text-anchor="middle" font-size="[\d.]+" fill="[^"]+">BRICK FACE/.exec(svg)!;
    expect(Number(hit[1])).toBeCloseTo(px, 2);
    expect(Number(hit[2])).toBeCloseTo(page - py, 2);
  });
});

describe('renovation filter in sections and elevations', () => {
  const demoSetup = () => {
    const m = emptyModel();
    room(m);
    m.walls['wall-1'].renovation = 'demolition'; // the east wall
    // A section across the room, looking north: it cuts the east and west walls.
    const line = { id: 'sl', name: 'S-01', a: [-1000, 2000] as Vec2, b: [7000, 2000] as Vec2, side: 1 as const, viewId: 'v-s' };
    m.sectionLines.sl = line;
    m.views['v-s'] = { id: 'v-s', name: 'S-01', kind: 'section', scale: 100, sectionLineId: 'sl' };
    return { m, line };
  };

  it('hides a demolished wall from the cut and the beyond bodies under a filter that hides demolition', () => {
    const { m, line } = demoSetup();
    const all = buildSectionScene(m, line);
    expect(all.cuts.some((c) => c.solidId === 'wall-1')).toBe(true);
    const after = buildSectionScene(m, line, {}, renoContext(m, RENO_FILTER_AFTER_DEMO_ID));
    expect(after.cuts.some((c) => c.solidId === 'wall-1')).toBe(false);
    expect(after.bodies.some((b) => b.solidId === 'wall-1')).toBe(false);
    expect(after.cuts.some((c) => c.solidId === 'wall-3')).toBe(true);
  });

  it('draws a demolished wall in the override look: fill and ink on the cut, colour on its beyond lines', () => {
    const { m, line } = demoSetup();
    const reno = renoContext(m, RENO_FILTER_DEMOLITION_ID);
    const scene = buildSectionScene(m, line, {}, reno);
    const demo = scene.cuts.find((c) => c.solidId === 'wall-1')!;
    expect(demo.color).toBe(m.renovationStyles.demolition.fillColor);
    expect(demo.ink).toBe(m.renovationStyles.demolition.color);
    const kept = scene.cuts.find((c) => c.solidId === 'wall-3')!;
    expect(kept.ink).toBeUndefined();
    expect(scene.bodies.find((b) => b.solidId === 'wall-1')?.status).toBe('demolition');
    // Prints with the view's filter: the demolished cut strokes in its ink.
    m.views['v-s'].renovationFilterId = RENO_FILTER_DEMOLITION_ID;
    const sheetId = sheetWith(m, 'v-s');
    const svg = sheetToSvg(m, sheetId, undefined, precomputeSectionBeyond(m, [sheetId]));
    expect(svg).toContain(`stroke="${m.renovationStyles.demolition.color}"`);
    expect(svg).toContain(`fill="${m.renovationStyles.demolition.fillColor}"`);
  });

  it('gives an elevation the override colour on the demolished wall lines only', () => {
    const m = emptyModel();
    room(m);
    m.walls['wall-0'].renovation = 'demolition'; // the south wall
    const [, , south] = addFourElevations(m, ids);
    const viewId = m.sectionLines[south].viewId;
    m.views[viewId].renovationFilterId = RENO_FILTER_DEMOLITION_ID;
    const sheetId = sheetWith(m, viewId);
    const beyond = precomputeSectionBeyond(m, [sheetId]);
    const content = buildSectionDrawingContent(m, m.sectionLines[south], {}, beyond[viewId], 'off', renoContext(m, RENO_FILTER_DEMOLITION_ID))!;
    const styled = content.beyondStyled.find((g) => g.status === 'demolition');
    expect(styled?.color).toBe(m.renovationStyles.demolition.color);
    expect(styled!.segments.length).toBeGreaterThan(0);
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId], undefined, beyond));
    expect(pdf).toContain('0.863 0.149 0.149 RG'); // #dc2626
  });

  it('splits nothing when no override is in force', () => {
    const segs: [Vec2, Vec2][] = [[[0, 0], [10, 0]]];
    expect(splitBeyondByStatus({ bodies: [], renoStyles: undefined }, segs)).toEqual({ plain: segs, styled: [] });
  });
});

describe('section snapping and dimension direction', () => {
  const geo = { segments: [[[0, 0], [1000, 0]], [[1000, 0], [1000, 2700]]] as [Vec2, Vec2][], datums: [0, 3000] };

  it('prefers a corner, then a midpoint, then a line, then a storey datum', () => {
    expect(snapSectionPoint([995, 8], geo, 20)).toEqual({ point: [1000, 0], kind: 'end' });
    expect(snapSectionPoint([505, 6], geo, 20)).toEqual({ point: [500, 0], kind: 'mid' });
    expect(snapSectionPoint([300, 6], geo, 20)).toEqual({ point: [300, 0], kind: 'line' });
    expect(snapSectionPoint([2000, 2990], geo, 20)).toEqual({ point: [2000, 3000], kind: 'datum' });
    expect(snapSectionPoint([2000, 1500], geo, 20)).toEqual({ point: [2000, 1500], kind: null });
  });

  it('runs a dimension level when wider than tall, plumb otherwise', () => {
    expect(sectionDimDirection([0, 0], [1000, 200])).toBe(0);
    expect(sectionDimDirection([0, 0], [200, 1000])).toBe(Math.PI / 2);
  });
});
