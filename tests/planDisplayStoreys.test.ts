// @vitest-environment jsdom
/**
 * Plan display follow-ups (v108, Dev Note 54795db2): new revolves, sweeps,
 * lofts, imported models and placed objects start as 'projection'; a placed
 * object carries the setting for all its members; per-storey rules (one storey
 * or a range, by id) win over the plain value on their storeys, on screen and
 * in every print path (sheet SVG and PDF, DXF).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  cleanPlanDisplayRules,
  createGroup,
  createOpenPathProfile,
  createPolygonProfile,
  createRevolve,
  deserializeModel,
  emptyModel,
  LEVEL_0_ID,
  makeId,
  planCutPrint,
  planDisplayOf,
  planDisplayRulesSummary,
  planDisplaySettable,
  planProjectionJobs,
  planUnderlayPrint,
  projectionJobMeshes,
  serializeModel,
  sheetsToPdf,
  sheetToSvg,
  viewToDxf,
  PLAN_CUT_POCHE,
  PROJECTION_INK,
  SCHEMA_VERSION,
  type Id,
  type PlanDisplayRule,
  type SceneModel,
  type View,
} from '../src/core/index';
import { planCutJobs } from '../src/core/view/planCutJobs';
import { precomputePlanProjectionsForViews } from '../src/render/projection/planExport';
import { planCutDrawnIds } from '@state/snapVisibility';
import { useStore } from '@state/store';
import { toolDefaultsFromSaved } from '@state/slices/toolDefaults';
import '@state/slices/objectCatalog'; // registers the catalog types

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const L0 = LEVEL_0_ID;
const L1 = 'level-1';
const L2 = 'level-2';
const L3 = 'level-3';
const LEVELS = [L0, L1, L2, L3];

/**
 * Four storeys 3 m apart and a 12 m revolve (a tall tree) homed on the ground
 * storey, crossing every cut: the other storeys draw it because their cut
 * reaches it, not because it is shown on them.
 */
const tower = (): { m: SceneModel; tree: Id } => {
  const m = emptyModel();
  m.levels[L1] = { id: L1, name: 'Level 1', elevation: 3000 };
  m.levels[L2] = { id: L2, name: 'Level 2', elevation: 6000 };
  m.levels[L3] = { id: L3, name: 'Level 3', elevation: 9000 };
  const trunk = createPolygonProfile(m, [[0, 0], [150, 0], [150, 12000], [0, 12000]], 'trunk');
  const tree = createRevolve(m, [{ profileId: trunk }], { axisOrigin: [0, 0], axisDir: [0, 1], upright: true });
  // A line on every storey, so each plan has content to place on a sheet.
  const mark = createOpenPathProfile(m, [[-1000, -1000], [1000, 1000]], 'mark');
  (m.profiles[mark] as { allLevels?: boolean }).allLevels = true;
  return { m, tree };
};

const cutOn = (m: SceneModel, levelId: Id): Id[] => planCutJobs(m, {}, levelId).map((j) => j.selectId);
/** The storeys whose plan cut draws `id`. */
const cutStoreys = (m: SceneModel, id: Id): Id[] => LEVELS.filter((l) => cutOn(m, l).includes(id));
/** The storeys whose canvas draws `id` whole beside the cut. */
const beside = (m: SceneModel, id: Id): Id[] =>
  LEVELS.filter((l) =>
    projectionJobMeshes(planProjectionJobs(m, { levelId: l, reno: null, hidden: {}, only: 'projection' })).has(id),
  );

describe('per-storey rules (v108)', () => {
  it('a single-storey rule wins on that storey only', () => {
    const { m, tree } = tower();
    expect(cutStoreys(m, tree)).toEqual(LEVELS);
    m.revolves[tree].planDisplayRules = [{ fromLevelId: L1, display: 'projection' }];
    expect(cutStoreys(m, tree)).toEqual([L0, L2, L3]);
    expect(beside(m, tree)).toEqual([L1]);
    expect(planDisplayOf(m, tree, L1)).toBe('projection');
    expect(planDisplayOf(m, tree, L2)).toBeUndefined();
  });

  it('a range holds every storey between its ends, in either order', () => {
    const { m, tree } = tower();
    m.revolves[tree].planDisplayRules = [{ fromLevelId: L1, toLevelId: L2, display: 'projection' }];
    expect(cutStoreys(m, tree)).toEqual([L0, L3]);
    m.revolves[tree].planDisplayRules = [{ fromLevelId: L2, toLevelId: L1, display: 'projection' }];
    expect(cutStoreys(m, tree)).toEqual([L0, L3]);
    expect(beside(m, tree)).toEqual([L1, L2]);
  });

  it('the first matching rule wins, then the plain value, then the plan', () => {
    const { m, tree } = tower();
    m.revolves[tree].planDisplayRules = [
      { fromLevelId: L1, display: 'cut' },
      { fromLevelId: L0, toLevelId: L3, display: 'projection' },
    ];
    expect(cutStoreys(m, tree)).toEqual([L1]);
    // The plain value covers storeys no rule holds.
    m.revolves[tree].planDisplayRules = [{ fromLevelId: L2, display: 'cut' }];
    m.revolves[tree].planDisplay = 'projection';
    expect(cutStoreys(m, tree)).toEqual([L2]);
    expect(beside(m, tree)).toEqual([L0, L1, L3]);
  });

  it('a rule naming a missing storey holds nothing and is dropped on load', () => {
    const { m, tree } = tower();
    const rules: PlanDisplayRule[] = [
      { fromLevelId: 'gone', display: 'projection' },
      { fromLevelId: L1, toLevelId: 'gone', display: 'projection' },
      { fromLevelId: L2, display: 'projection' },
    ];
    m.revolves[tree].planDisplayRules = rules;
    expect(cutStoreys(m, tree)).toEqual([L0, L1, L3]);
    (m.revolves[tree].planDisplayRules as unknown[]).push({ fromLevelId: L3, display: 'sideways' }, null, 'x');
    const back = deserializeModel(serializeModel(m));
    expect(back.version).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
    expect(back.revolves[tree].planDisplayRules).toEqual([{ fromLevelId: L2, display: 'projection' }]);
    // A range to its own storey is one storey; nothing left drops the field.
    expect(cleanPlanDisplayRules(m, [{ fromLevelId: L1, toLevelId: L1, display: 'cut' }])).toEqual([{ fromLevelId: L1, display: 'cut' }]);
    m.revolves[tree].planDisplayRules = [{ fromLevelId: 'gone', display: 'cut' }];
    expect('planDisplayRules' in deserializeModel(serializeModel(m)).revolves[tree]).toBe(false);
  });

  it('deleting a storey drops the rules that name it, in one undo step', () => {
    const { m, tree } = tower();
    m.revolves[tree].planDisplayRules = [
      { fromLevelId: L1, toLevelId: L3, display: 'projection' },
      { fromLevelId: L0, display: 'cut' },
    ];
    s().loadJson(serializeModel(m));
    s().deleteLevel(L3);
    expect(s().model.revolves[tree].planDisplayRules).toEqual([{ fromLevelId: L0, display: 'cut' }]);
    s().undo();
    expect(s().model.revolves[tree].planDisplayRules).toHaveLength(2);
    s().applyLevels(Object.values(s().model.levels).filter((l) => l.id !== L0));
    expect(s().model.revolves[tree].planDisplayRules).toEqual([{ fromLevelId: L1, toLevelId: L3, display: 'projection' }]);
  });

  it('a projected element shows on every storey the cut would have drawn it, and stays pickable there', () => {
    const { m, tree } = tower();
    expect(beside(m, tree)).toEqual([]);
    m.revolves[tree].planDisplay = 'projection';
    expect(cutStoreys(m, tree)).toEqual([]);
    expect(beside(m, tree)).toEqual(LEVELS);
    for (const l of LEVELS) expect(planCutDrawnIds(m, l, undefined, {}).has(tree), `pick ${l}`).toBe(true);
    // A short element homed on the ground storey stays off the floors its range never reaches.
    const p = createPolygonProfile(m, [[2000, 0], [2100, 0], [2100, 1500], [2000, 1500]], 'bush');
    const bush = createRevolve(m, [{ profileId: p }], { axisOrigin: [2000, 0], axisDir: [0, 1], upright: true });
    m.revolves[bush].planDisplay = 'projection';
    expect(beside(m, bush)).toEqual([L0]);
    expect(LEVELS.filter((l) => planCutDrawnIds(m, l, undefined, {}).has(bush))).toEqual([L0]);
  });

  it('the summary reads as one line', () => {
    const { m } = tower();
    expect(
      planDisplayRulesSummary(m, [
        { fromLevelId: L1, display: 'projection' },
        { fromLevelId: L2, toLevelId: L3, display: 'cut' },
      ]),
    ).toBe('Level 1: Projection; Level 2 to Level 3: Cut');
  });
});

describe('setPlanDisplayRules', () => {
  it('adds, edits, reorders and deletes as single undo steps over an id list', () => {
    const { m, tree } = tower();
    const trunk2 = createPolygonProfile(m, [[500, 0], [650, 0], [650, 2000], [500, 2000]], 't2');
    const tree2 = createRevolve(m, [{ profileId: trunk2 }], { axisOrigin: [500, 0], axisDir: [0, 1], upright: true });
    s().loadJson(serializeModel(m));
    const rulesOf = (id: Id) => s().model.revolves[id].planDisplayRules;
    const a: PlanDisplayRule = { fromLevelId: L1, display: 'projection' };
    const b: PlanDisplayRule = { fromLevelId: L2, display: 'cut' };
    s().setPlanDisplayRules([tree, tree2], [a]); // add
    s().setPlanDisplayRules([tree, tree2], [a, b]); // add
    s().setPlanDisplayRules([tree, tree2], [a, { ...b, toLevelId: L3 }]); // edit
    s().setPlanDisplayRules([tree, tree2], [{ ...b, toLevelId: L3 }, a]); // reorder
    s().setPlanDisplayRules([tree, tree2], [a]); // delete
    expect(rulesOf(tree)).toEqual([a]);
    expect(rulesOf(tree2)).toEqual([a]);
    // The same list again is no step.
    s().setPlanDisplayRules([tree], [a]);
    s().undo();
    expect(rulesOf(tree)).toEqual([{ ...b, toLevelId: L3 }, a]);
    s().undo();
    expect(rulesOf(tree)).toEqual([a, { ...b, toLevelId: L3 }]);
    s().undo();
    expect(rulesOf(tree2)).toEqual([a, b]);
    s().undo();
    expect(rulesOf(tree)).toEqual([a]);
    s().undo();
    expect(rulesOf(tree)).toBeUndefined();
    expect(rulesOf(tree2)).toBeUndefined();
    // Rules naming a missing storey are not written; an empty list clears.
    s().setPlanDisplayRules([tree], [{ fromLevelId: 'gone', display: 'cut' }, a]);
    expect(rulesOf(tree)).toEqual([a]);
    s().setPlanDisplayRules([tree], []);
    expect('planDisplayRules' in s().model.revolves[tree]).toBe(false);
  });
});

/** A sheet per storey, each with that storey's plan. */
const withSheets = (m: SceneModel): Record<Id, { view: View; sheetId: Id }> => {
  const out: Record<Id, { view: View; sheetId: Id }> = {};
  for (const l of LEVELS) {
    const viewId = makeId('view');
    m.views[viewId] = { id: viewId, name: `Plan ${l}`, kind: 'plan', levelId: l, scale: 100 };
    const sheetId = makeId('sheet');
    m.sheets[sheetId] = {
      id: sheetId,
      name: `A-${l}`,
      size: 'A1',
      viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 700, h: 500 } } },
      titleBlock: { project: 'Test', drawingNo: l },
    };
    out[l] = { view: m.views[viewId], sheetId };
  }
  return out;
};

const rgb = (hex: string, op: 'rg' | 'RG'): string => {
  const n = parseInt(hex.slice(1), 16);
  return `${(((n >> 16) & 255) / 255).toFixed(3)} ${(((n >> 8) & 255) / 255).toFixed(3)} ${((n & 255) / 255).toFixed(3)} ${op}`;
};
const dxfCutEntities = (dxf: string): number => (dxf.match(/\n\s*8\r?\nCut\r?\n/g) ?? []).length;

describe('every plan path honours the storey (v108)', () => {
  it('sheet print, SVG, PDF and DXF leave the cut out on the rule storeys only', () => {
    const { m, tree } = tower();
    m.revolves[tree].planDisplayRules = [{ fromLevelId: L1, toLevelId: L2, display: 'projection' }];
    const sheets = withSheets(m);
    for (const l of LEVELS) {
      const cut = l === L0 || l === L3;
      const { view, sheetId } = sheets[l];
      expect(planCutPrint(m, view, l).fills.length > 0, `print ${l}`).toBe(cut);
      expect(planUnderlayPrint(m, view, l, null, 100, { planCut: true }).fills.length > 0, `underlay ${l}`).toBe(cut);
      const svg = sheetToSvg(m, sheetId, undefined, undefined, { planCut: true });
      expect(svg.includes(`fill="${PLAN_CUT_POCHE}"`), `svg ${l}`).toBe(cut);
      const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId], undefined, undefined, { planCut: true }));
      expect(pdf.includes(rgb(PLAN_CUT_POCHE, 'rg')), `pdf ${l}`).toBe(cut);
      expect(dxfCutEntities(viewToDxf(m, view, { planCut: true })) > 0, `dxf ${l}`).toBe(cut);
    }
  });

  it('the rule storeys print the projection instead, from the precomputed segments', () => {
    const { m, tree } = tower();
    m.revolves[tree].planDisplayRules = [{ fromLevelId: L1, toLevelId: L2, display: 'projection' }];
    const sheets = withSheets(m);
    const dxfLines = (dxf: string) => (dxf.match(/\nLWPOLYLINE\r?\n/g) ?? []).length;
    for (const l of LEVELS) {
      // L1 and L2 by the rule. The home storey L0 also prints it: the print
      // lays every home-storey projection under the cut (as before v108). L3
      // draws only the cut.
      const proj = l !== L3;
      const { view, sheetId } = sheets[l];
      const segs = precomputePlanProjectionsForViews(m, [view]);
      const opts = { planCut: true, planProjections: segs };
      const inked = planUnderlayPrint(m, view, l, null, 100, opts).strokes.filter((x) => x.color === PROJECTION_INK);
      expect(inked.length > 0, `underlay ${l}`).toBe(proj);
      const svg = sheetToSvg(m, sheetId, undefined, undefined, opts);
      expect(svg.includes(`stroke="${PROJECTION_INK}"`), `svg ${l}`).toBe(proj);
      const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId], undefined, undefined, opts));
      expect(pdf.includes(rgb(PROJECTION_INK, 'RG')), `pdf ${l}`).toBe(proj);
      expect(dxfLines(viewToDxf(m, view, opts)) > dxfLines(viewToDxf(m, view, { planCut: true })), `dxf ${l}`).toBe(proj);
    }
  });
});

describe('placed objects carry the setting (v108)', () => {
  /** A placed object: a revolve leg and a plain prism top, both crossing the cut. */
  const table = (): { m: SceneModel; gid: Id; leg: Id; top: Id } => {
    const { m } = tower();
    for (const r of Object.keys(m.revolves)) delete m.revolves[r];
    const legP = createPolygonProfile(m, [[0, 0], [60, 0], [60, 1500], [0, 1500]], 'leg');
    const leg = createRevolve(m, [{ profileId: legP }], { axisOrigin: [0, 0], axisDir: [0, 1], upright: true });
    const topP = createPolygonProfile(m, [[-500, -500], [500, -500], [500, 500], [-500, 500]], 'top');
    const top = makeId('extrusion');
    m.extrusions[top] = { id: top, name: 'Top', type: 'extrudeRegion', outerProfileId: topP, holeProfileIds: [], height: 1500 };
    const gid = createGroup(m, [leg, top], 'Table');
    m.groups[gid].source = { spaceId: 'obj-space', rev: 'x' };
    return { m, gid, leg, top };
  };

  it("'projection' keeps the whole object out of the cut and projects every member", () => {
    const { m, gid, leg, top } = table();
    expect(cutOn(m, L0)).toContain(gid);
    m.groups[gid].planDisplay = 'projection';
    expect(planDisplayOf(m, gid)).toBe('projection');
    expect(cutOn(m, L0)).not.toContain(gid);
    const only = planProjectionJobs(m, { levelId: L0, reno: null, hidden: {}, only: 'projection' });
    expect(only.grouped.map((g) => g.groupId)).toEqual([gid]);
    expect(new Set(only.grouped[0].members.map((x) => x.id))).toEqual(new Set([leg, top]));
    // With the plan cut off, the prism keeps its footprint (only the leg projects).
    const off = planProjectionJobs(m, { levelId: L0, reno: null, hidden: {} });
    expect(off.grouped[0].members.map((x) => x.id)).toEqual([leg]);
    // Print with the plan cut on draws the prism's projection from the supplied segments.
    const view: View = { id: 'v', name: 'Plan', kind: 'plan', levelId: L0, scale: 100 } as View;
    const segs = { [top]: new Float32Array([0, 0, 100, 0]), [leg]: new Float32Array([0, 0, 0, 100]) };
    const under = planUnderlayPrint(m, view, L0, null, 100, { planCut: true, planProjections: segs });
    expect(under.strokes.filter((x) => x.color === PROJECTION_INK)).toHaveLength(2);
    expect(planCutPrint(m, view, L0).fills).toHaveLength(0);
  });

  it('the print precompute projects every member of a projected object', () => {
    const { m, gid, leg, top } = table();
    m.groups[gid].planDisplay = 'projection';
    const view = { id: 'v', name: 'Plan', kind: 'plan', levelId: L0, scale: 100 } as View;
    m.views[view.id] = view;
    const segs = precomputePlanProjectionsForViews(m, [view]);
    expect(segs[leg]?.length).toBeGreaterThan(0);
    expect(segs[top]?.length).toBeGreaterThan(0);
    const under = planUnderlayPrint(m, view, L0, null, 100, { planCut: true, planProjections: segs });
    expect(under.strokes.filter((x) => x.color === PROJECTION_INK)).toHaveLength(2);
  });

  it('an arrayed member projects every copy, as the cut drew them', () => {
    const { m, gid, top } = table();
    m.memberArrays = { [top]: { memberId: top, axis: 'x', count: 4, spacing: 1500 } };
    const cutCopies = planCutJobs(m, {}, L0).filter((j) => j.selectId === gid && j.id.startsWith(`${gid}/${top}`));
    expect(cutCopies).toHaveLength(4);
    m.groups[gid].planDisplay = 'projection';
    const jobs = planProjectionJobs(m, { levelId: L0, reno: null, hidden: {}, only: 'projection' });
    const copies = jobs.grouped[0].members.filter((x) => x.id.startsWith(`${gid}/${top}`));
    expect(copies.map((x) => x.id)).toEqual(cutCopies.map((j) => j.id));
    // Each copy sits one spacing further along x.
    const minX = (ms: { positions: Float32Array }[]) => Math.min(...ms.flatMap((mm) => [...mm.positions].filter((_, i) => i % 3 === 0)));
    const xs = copies.map((x) => Math.round(minX(x.meshes)));
    expect(xs.map((x) => x - xs[0])).toEqual([0, 1500, 3000, 4500]);
    const view = { id: 'v', name: 'Plan', kind: 'plan', levelId: L0, scale: 100 } as View;
    m.views[view.id] = view;
    const segs = precomputePlanProjectionsForViews(m, [view]);
    const under = planUnderlayPrint(m, view, L0, null, 100, { planCut: true, planProjections: segs });
    // The leg and four copies of the top.
    expect(under.strokes.filter((x) => x.color === PROJECTION_INK)).toHaveLength(5);
  });

  it('object rules follow the storey; a member never reads its own value', () => {
    const { m, gid, leg } = table();
    m.revolves[leg].planDisplay = 'projection';
    expect(cutOn(m, L0)).toContain(gid);
    m.groups[gid].planDisplayRules = [{ fromLevelId: L0, display: 'projection' }];
    expect(cutOn(m, L0)).not.toContain(gid);
    m.groups[gid].planDisplayRules = [{ fromLevelId: L1, display: 'projection' }];
    expect(cutOn(m, L0)).toContain(gid);
  });

  it('a plain group carries it too; its members do not offer one', () => {
    const { m, gid, leg } = table();
    delete m.groups[gid].source;
    expect(planDisplaySettable(m, gid)).toBe(true);
    expect(planDisplaySettable(m, leg)).toBe(false);
    m.groups[gid].planDisplay = 'projection';
    expect(cutOn(m, L0)).not.toContain(gid);
    expect(planProjectionJobs(m, { levelId: L0, reno: null, hidden: {}, only: 'projection' }).grouped.map((g) => g.groupId)).toEqual([gid]);
  });

  it('setPlanDisplay sets a placed object in one undo step', () => {
    const { m, gid } = table();
    s().loadJson(serializeModel(m));
    s().setPlanDisplay([gid], 'cut');
    expect(s().model.groups[gid].planDisplay).toBe('cut');
    s().undo();
    expect(s().model.groups[gid].planDisplay).toBeUndefined();
  });
});

describe('new elements start as projection', () => {
  const drawRegion = (pts: [number, number][]): Id => {
    const before = new Set(Object.keys(s().model.extrusions));
    s().startDrawRegion('polygon');
    pts.forEach((p) => s().addDrawPoint(p));
    s().closeDraw();
    return Object.keys(s().model.extrusions).filter((id) => !before.has(id))[0];
  };

  it('a revolve, sweep and loft made in a model space', () => {
    const m = emptyModel();
    const p = createPolygonProfile(m, [[0, 0], [100, 0], [100, 100], [0, 100]], 'p');
    const q = createPolygonProfile(m, [[10, 10], [90, 10], [90, 90], [10, 90]], 'q');
    const rail = createOpenPathProfile(m, [[0, 0], [2000, 0]], 'rail');
    s().loadJson(serializeModel(m));
    const r = s().revolveProfile(p, { axisOrigin: [0, 0], axisDir: [0, 1] })!;
    const sw = s().sweepProfile(p, rail)!;
    const lf = s().loftProfiles([p, q])!;
    expect(s().model.revolves[r].planDisplay).toBe('projection');
    expect(s().model.sweeps[sw].planDisplay).toBe('projection');
    expect(s().model.lofts[lf].planDisplay).toBe('projection');
  });

  it('a placed revolve and a placed object; their members inside the editor carry none', () => {
    const targetId = s().activeSpaceId;
    s().addObjectSpace();
    drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().addRevolveSpace();
    drawRegion([[0, 0], [100, 0], [100, 500], [0, 500]]);
    s().placeRevolve(); // into the object editor: a member-to-be
    expect(Object.values(s().model.revolves)[0].planDisplay).toBeUndefined();
    const gid = s().placeObject()!;
    expect(s().activeSpaceId).toBe(targetId);
    expect(s().model.groups[gid].planDisplay).toBe('projection');
  });

  it('a placed revolve in a model space', () => {
    s().addRevolveSpace();
    drawRegion([[0, 0], [100, 0], [100, 500], [0, 500]]);
    const id = s().placeRevolve()!;
    expect(s().model.revolves[id].planDisplay).toBe('projection');
  });

  it('an imported model', async () => {
    const obj = 'v 0 0 0\nv 1000 0 0\nv 0 500 0\nf 1 2 3';
    const id = await s().importModelFromFiles([new File([new TextEncoder().encode(obj) as unknown as BlobPart], 'tri.obj')]);
    expect(id).toBeTruthy();
    expect(s().model.importedModels[id!].planDisplay).toBe('projection');
  });

  it('the Object tool card value decides; Follow plan stores nothing', () => {
    s().setToolDefaults('common', { planDisplay: 'cut' });
    s().addRevolveSpace();
    const editor = s().activeSpaceId;
    drawRegion([[0, 0], [100, 0], [100, 500], [0, 500]]);
    const a = s().placeRevolve()!;
    expect(s().model.revolves[a].planDisplay).toBe('cut');
    s().setToolDefaults('common', { planDisplay: 'follow' });
    const b = s().placeRevolve(editor)!;
    expect('planDisplay' in s().model.revolves[b]).toBe(false);
    // The value travels with the project's tool values; a bad one reads as the default.
    expect(toolDefaultsFromSaved({ common: { planDisplay: 'follow' } }, s().model).common.planDisplay).toBe('follow');
    expect(toolDefaultsFromSaved({ common: { planDisplay: 'sideways' } }, s().model).common.planDisplay).toBe('projection');
  });

  it('an object that draws its own plan symbol takes none, and offers none', () => {
    s().loadJson(JSON.stringify(emptyModel()));
    const gid = s().placeCatalogObject('fixture-basin', [1500, 80])!;
    expect(s().model.groups[gid].planSymbol).toBeTruthy();
    expect('planDisplay' in s().model.groups[gid]).toBe(false);
    expect(planDisplaySettable(s().model, gid)).toBe(false);
  });

  it('existing elements in a save stay as they were', () => {
    const { m, tree } = tower();
    s().loadJson(serializeModel(m));
    expect(s().model.revolves[tree].planDisplay).toBeUndefined();
  });
});
