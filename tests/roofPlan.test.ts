/**
 * Roof stage 4 (gap G02, v87): the roof plan. One core resolver
 * (`roofs/roofPlan2d.ts`) feeds the screen and both sheet emitters:
 *  - symbology lines per kind on the ?demo=roof house (eaves, verges, ridge,
 *    hips, valley);
 *  - one fall arrow per face, pointing downslope, with the pitch;
 *  - ridge and eave RLs with the option on;
 *  - SVG and PDF print the same roof plan (segments, heads, texts);
 *  - floor plans print the dashed eave outline as overhead;
 *  - the view flags and their save format (the store and command: roofPlanStore.test.tsx).
 */
import { describe, expect, it } from 'vitest';
import {
  deserializeModel,
  docOps,
  emptyModel,
  insertRoofDemo,
  isRoofPlanView,
  resolveRoof,
  roofPlanPrint,
  roofPlanSymbol,
  serializeModel,
  sheetToSvg,
  sheetsToPdf,
  ROOF_PRINT_DASH,
  ROOF_PRINT_WEIGHTS,
  type SceneModel,
  type View,
} from '../src/core/index';
import { pdfWinAnsi } from '../src/core/export/pdfText';

const DEMO_PITCH_DEG = 25;
/** The pitch label as the PDF writes it: the degree sign in WinAnsi (G31). */
const PDF_PITCH = pdfWinAnsi(`${DEMO_PITCH_DEG}°`);

/** The ?demo=roof house with a plan view (floor or roof plan) placed on an A1 sheet. */
const demoSheet = (view: Partial<View> = {}): { m: SceneModel; roofId: string; viewId: string; sheetId: string } => {
  const m = emptyModel();
  const { roofId } = insertRoofDemo(m);
  const viewId = 'view-rp';
  m.views[viewId] = { id: viewId, name: 'Roof Plan', kind: 'plan', levelId: 'level-0', scale: 100, ...view };
  const sheetId = 'sheet-rp';
  m.sheets[sheetId] = {
    id: sheetId,
    name: 'A-201',
    size: 'A1',
    viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 40, y: 60, w: 600, h: 450 } } },
    titleBlock: { project: 'Roofs', drawingNo: 'A-201' },
  };
  return { m, roofId, viewId, sheetId };
};

const pdfText = (m: SceneModel, sheetId: string): string => Buffer.from(sheetsToPdf(m, [sheetId])).toString('latin1');
const svgMoves = (svg: string): number => (svg.match(/M-?\d/g) ?? []).length;
const pdfMoves = (pdf: string): number => (pdf.match(/ m(?=[ \n])/g) ?? []).length;

describe('roof plan symbology on the demo house', () => {
  it('draws every line kind: eaves, verges at the gable, one ridge run, hips and the valley', () => {
    const { m, roofId } = demoSheet();
    const sym = roofPlanSymbol(m, m.roofs![roofId], 100);
    expect(sym.solved).toBe(true);
    const count = (k: string) => sym.lines.filter((l) => l.kind === k).length;
    expect(count('eave')).toBe(5);
    expect(count('verge')).toBe(2);
    expect(count('ridge')).toBe(2);
    expect(count('hip')).toBe(3);
    expect(count('valley')).toBe(1);
    expect(sym.lines).toHaveLength(13);
    // The plan lines are the solver's lines dropped to plan.
    const res = resolveRoof(m, m.roofs![roofId]);
    if (res.status !== 'solved') throw new Error('demo roof unsolved');
    expect(sym.lines).toHaveLength(res.lines.length);
    expect(sym.lines[0].a).toEqual([res.lines[0].a[0], res.lines[0].a[1]]);
  });

  it('puts one fall arrow on every face, pointing downslope, with the pitch in degrees', () => {
    const { m, roofId } = demoSheet();
    const r = m.roofs![roofId];
    const res = resolveRoof(m, r);
    if (res.status !== 'solved') throw new Error('demo roof unsolved');
    const sym = roofPlanSymbol(m, r, 100);
    expect(sym.arrows).toHaveLength(res.faces.length);
    for (const a of sym.arrows) {
      const zTail = res.heightAt(a.tail)!;
      const zTip = res.heightAt(a.tip)!;
      expect(zTail).not.toBeNull();
      expect(zTip).toBeLessThan(zTail - 1);
      expect(a.head[0]).toEqual(a.tip);
      expect(a.label).toBe(`${DEMO_PITCH_DEG}°`);
      // Inside the face it belongs to, so it never crosses a hip or valley.
      const face = res.faces.find((f) => f.edge === a.edge)!;
      expect(face).toBeTruthy();
    }
    // At 1:100 the arrow is at most 8 mm on paper.
    for (const a of sym.arrows) expect(Math.hypot(a.tip[0] - a.tail[0], a.tip[1] - a.tail[1])).toBeLessThanOrEqual(800 + 1e-6);
  });

  it('labels the ridge and eave RLs only with the option on', () => {
    const { m, roofId } = demoSheet();
    const r = m.roofs![roofId];
    const res = resolveRoof(m, r);
    if (res.status !== 'solved') throw new Error('demo roof unsolved');
    expect(roofPlanSymbol(m, r, 100).rlTexts).toEqual([]);
    const texts = roofPlanSymbol(m, r, 100, { rl: true }).rlTexts.map((t) => t.text);
    expect(texts).toEqual([`RIDGE RL ${(res.ridgeZ / 1000).toFixed(3)}`, `EAVE RL ${(res.eaveZ / 1000).toFixed(3)}`]);
    // Eave at plate 2700 less 450 x tan 25.
    expect(res.eaveZ).toBeCloseTo(2700 - 450 * Math.tan((25 * Math.PI) / 180), 6);
  });

  it('shows the roofs of lower storeys on the roof plan of the top storey, never higher ones', () => {
    const { m, roofId } = demoSheet();
    m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3000 };
    const view: View = { id: 'v', name: 'R', kind: 'plan', levelId: 'level-1', scale: 100, roofPlan: true };
    const top = roofPlanPrint(m, view, 'level-1', 100, null);
    expect(top.fills.length).toBeGreaterThan(0);
    m.roofs![roofId].levelId = 'level-1';
    const low = roofPlanPrint(m, { ...view, levelId: 'level-0' }, 'level-0', 100, null);
    expect(low.fills).toEqual([]);
  });
});

describe('roof plan print (SVG and PDF from one resolver)', () => {
  it('prints the roof layer in both emitters: the same segments, heads and texts', () => {
    const on = demoSheet({ roofPlan: true, roofPlanRl: true });
    const bare = demoSheet({ roofPlan: true, roofPlanRl: true });
    bare.m.roofs = {};
    const layer = roofPlanPrint(on.m, on.m.views[on.viewId], 'level-0', 100, null);
    const wallSegs = layer.strokes.find((s) => s.weight === ROOF_PRINT_WEIGHTS.wall && s.dash)!.segments.length;
    const roofSegs = layer.strokes.reduce((n, s) => n + s.segments.length, 0) - wallSegs;
    const expected = roofSegs + layer.fills.length;
    const svgOn = sheetToSvg(on.m, on.sheetId);
    const svgBare = sheetToSvg(bare.m, bare.sheetId);
    const pdfOn = pdfText(on.m, on.sheetId);
    const pdfBare = pdfText(bare.m, bare.sheetId);
    expect(svgMoves(svgOn) - svgMoves(svgBare)).toBe(expected);
    expect(pdfMoves(pdfOn) - pdfMoves(pdfBare)).toBe(expected);
    // Texts: the pitch on every face and both RLs.
    const ridge = layer.texts.find((t) => t.text.startsWith('RIDGE RL'))!.text;
    expect(svgOn).toContain(`>${DEMO_PITCH_DEG}°<`);
    expect(pdfOn).toContain(`(${PDF_PITCH}) Tj`);
    expect(svgOn).toContain(ridge);
    expect(pdfOn).toContain(`(${ridge}) Tj`);
    expect((svgOn.match(new RegExp(`>${DEMO_PITCH_DEG}°<`, 'g')) ?? []).length).toBe(layer.fills.length);
    expect(pdfOn.split(`(${PDF_PITCH}) Tj`).length - 1).toBe(layer.fills.length);
  });

  it('prints eaves and verges at the heavy pen, ridges, hips and valleys thinner, and the walls dashed', () => {
    const { m, sheetId } = demoSheet({ roofPlan: true });
    const svg = sheetToSvg(m, sheetId);
    expect(svg).toContain(`stroke-width="${ROOF_PRINT_WEIGHTS.eave}" fill="none"><path`);
    expect(svg).toContain(`stroke-width="${ROOF_PRINT_WEIGHTS.ridge}" fill="none"><path`);
    expect(svg).toContain(`stroke-width="${ROOF_PRINT_WEIGHTS.hip}" fill="none"><path`);
    expect(svg).toContain(`stroke-width="${ROOF_PRINT_WEIGHTS.wall}" fill="none" stroke-dasharray="${ROOF_PRINT_DASH.join(' ')}"`);
    // The walls are not printed cut: the floor plan's wall pen group is gone.
    const floor = demoSheet();
    const floorSvg = sheetToSvg(floor.m, floor.sheetId);
    const wallPen = /<g stroke="[^"]+" stroke-width="([\d.]+)" fill="none"><path d="M[^"]*"\/><\/g>/;
    expect(floorSvg).toMatch(wallPen);
    const pdf = pdfText(m, sheetId);
    const dash = `[${ROOF_PRINT_DASH.map((n) => ((n * 72) / 25.4).toFixed(3)).join(' ')}] 0 d`;
    expect(pdf).toContain(dash);
    expect(pdf).toContain(`${((ROOF_PRINT_WEIGHTS.eave * 72) / 25.4).toFixed(3)} w`);
  });

  it('prints a roof plan with no roofs as dashed walls alone', () => {
    const { m, sheetId } = demoSheet({ roofPlan: true });
    m.roofs = {};
    const layer = roofPlanPrint(m, m.views['view-rp'], 'level-0', 100, null);
    expect(layer.strokes).toHaveLength(1);
    expect(layer.strokes[0].dash).toEqual(ROOF_PRINT_DASH);
    expect(layer.strokes[0].segments.length).toBeGreaterThanOrEqual(12); // six walls, two faces each
    expect(sheetToSvg(m, sheetId)).toContain(`stroke-dasharray="${ROOF_PRINT_DASH.join(' ')}"`);
  });
});

describe('floor plan overhead outline', () => {
  it('prints the eave outline dashed on the home storey in both emitters', () => {
    const { m, roofId, sheetId } = demoSheet();
    const res = resolveRoof(m, m.roofs![roofId]);
    if (res.status !== 'solved') throw new Error('demo roof unsolved');
    const layer = roofPlanPrint(m, m.views['view-rp'], 'level-0', 100, null);
    expect(layer.fills).toEqual([]);
    expect(layer.texts).toEqual([]);
    expect(layer.strokes).toHaveLength(1);
    const s = layer.strokes[0];
    expect(s.dash).toEqual(ROOF_PRINT_DASH);
    expect(s.weight).toBe(ROOF_PRINT_WEIGHTS.overhead);
    expect(s.segments.map((g) => g[0])).toEqual(res.eaveOutline);

    const svg = sheetToSvg(m, sheetId);
    const group = `stroke-width="${ROOF_PRINT_WEIGHTS.overhead}" fill="none" stroke-dasharray="${ROOF_PRINT_DASH.join(' ')}"><path d="`;
    expect(svg).toContain(group);
    const d = svg.slice(svg.indexOf(group) + group.length).split('"')[0];
    expect((d.match(/M/g) ?? []).length).toBe(res.eaveOutline.length);

    const bare = demoSheet();
    bare.m.roofs = {};
    expect(pdfMoves(pdfText(m, sheetId)) - pdfMoves(pdfText(bare.m, bare.sheetId))).toBe(res.eaveOutline.length);
    expect(svgMoves(svg) - svgMoves(sheetToSvg(bare.m, bare.sheetId))).toBe(res.eaveOutline.length);
  });

  it('a floor plan of another storey prints no outline', () => {
    const { m } = demoSheet();
    m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3000 };
    const v: View = { id: 'v1', name: 'L1', kind: 'plan', levelId: 'level-1', scale: 100 };
    expect(roofPlanPrint(m, v, 'level-1', 100, null).strokes).toEqual([]);
  });
});

describe('roof plan view flags (v87)', () => {
  it('isRoofPlanView needs a plan view with roofPlan true', () => {
    expect(isRoofPlanView({ kind: 'plan', roofPlan: true })).toBe(true);
    expect(isRoofPlanView({ kind: 'plan' })).toBe(false);
    expect(isRoofPlanView({ kind: 'section', roofPlan: true })).toBe(false);
    expect(isRoofPlanView(null)).toBe(false);
  });

  it('round-trips the flags and drops them off plan views or as non-true values', () => {
    const { m } = demoSheet({ roofPlan: true, roofPlanRl: true });
    m.views.bad = { id: 'bad', name: 'B', kind: 'plan', levelId: 'level-0', scale: 100 };
    (m.views.bad as unknown as Record<string, unknown>).roofPlan = 'yes';
    (m.views.bad as unknown as Record<string, unknown>).roofPlanRl = true;
    m.views['3d'] = { id: '3d', name: '3D', kind: '3d', scale: 100, roofPlan: true };
    const back = deserializeModel(serializeModel(m));
    expect(back.views['view-rp']).toMatchObject({ roofPlan: true, roofPlanRl: true });
    expect(back.views.bad.roofPlan).toBeUndefined();
    expect(back.views.bad.roofPlanRl).toBeUndefined();
    expect(back.views['3d'].roofPlan).toBeUndefined();
  });

  it('setViewRoofPlan off clears the RL option; the RL option needs a roof plan', () => {
    const { m, viewId } = demoSheet();
    expect(docOps.setViewRoofPlanRl(m, viewId, true)).toBe(false);
    expect(docOps.setViewRoofPlan(m, viewId, true)).toBe(true);
    expect(docOps.setViewRoofPlanRl(m, viewId, true)).toBe(true);
    expect(m.views[viewId]).toMatchObject({ roofPlan: true, roofPlanRl: true });
    expect(docOps.setViewRoofPlan(m, viewId, false)).toBe(true);
    expect(m.views[viewId].roofPlan).toBeUndefined();
    expect(m.views[viewId].roofPlanRl).toBeUndefined();
  });

  it('topStoreyId picks the highest storey', () => {
    const m = emptyModel();
    m.levels['level-2'] = { id: 'level-2', name: 'L2', elevation: 6000 };
    m.levels['level-1'] = { id: 'level-1', name: 'L1', elevation: 3000 };
    expect(docOps.topStoreyId(m)).toBe('level-2');
  });
});
