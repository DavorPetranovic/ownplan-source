/**
 * Building parts (v99, gap G11): ceilings, ramps and footings in core, their
 * plan symbology on floor plans, reflected ceiling plans and footing plans,
 * print parity of the two sheet emitters, picking and the save format.
 */
import { describe, expect, it } from 'vitest';
import {
  LEVEL_0_ID,
  SCHEMA_VERSION,
  buildExtrusionMesh,
  createCeiling,
  createCeilingFromRoom,
  createRamp,
  createStructuralMember,
  createWall,
  defaultCeilingHeight,
  deserializeModel,
  docOps,
  edgeIdsOnLevel,
  emptyModel,
  gatherSectionJobs,
  insertPartsDemo,
  insertRoomsDemo,
  partsPlanOf,
  partsPlanPrint,
  partsPlanSymbols,
  patchFooting,
  patchRamp,
  pickCandidatesAt,
  profileRing,
  rampGrade,
  rampGradeOf,
  serializeModel,
  sheetToSvg,
  sheetsToPdf,
  syncFootings,
  ceilingClearance,
  cloneInto,
  collectClipboard,
  transformSelection,
  type SceneModel,
  type SelectionRefs,
  type TransformOp,
  type View,
} from '../src/core/index';

const noRefs = (): SelectionRefs => ({
  edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [],
});

const rect = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

const withFirstFloor = (): SceneModel => {
  const m = emptyModel();
  m.levels['level-1'] = { id: 'level-1', name: 'First floor', elevation: 3000 };
  return m;
};

const planView = (partsPlan?: 'ceiling' | 'footing'): View => ({
  id: 'v',
  name: 'P',
  kind: 'plan',
  levelId: LEVEL_0_ID,
  scale: 100,
  ...(partsPlan ? { partsPlan } : {}),
});

describe('ceilings', () => {
  it('hang under the storey above by the ceiling zone, else at 2400', () => {
    expect(defaultCeilingHeight(withFirstFloor(), LEVEL_0_ID)).toBe(2700);
    expect(defaultCeilingHeight(emptyModel(), LEVEL_0_ID)).toBe(2400);
  });

  it('take a room boundary and stay off the floor plan; the reflected ceiling plan shows them with their height', () => {
    const m = withFirstFloor();
    const { roomIds } = insertRoomsDemo(m);
    const id = createCeilingFromRoom(m, roomIds[0])!;
    const ex = m.extrusions[id];
    expect(ex.part).toBe('ceiling');
    expect(ex.baseOffset).toBe(2700);
    expect(ex.name).toBe('Ceiling Living');
    expect(profileRing(m, ex.outerProfileId).length).toBeGreaterThanOrEqual(4);
    // Off the floor plan: none of its edges are on the storey.
    const onLevel = edgeIdsOnLevel(m, LEVEL_0_ID);
    expect(m.profiles[ex.outerProfileId].edgeIds.some((e) => onLevel.has(e))).toBe(false);
    expect(partsPlanSymbols(m, LEVEL_0_ID, null, 100).outlines).toEqual([]);
    const rcp = partsPlanSymbols(m, LEVEL_0_ID, 'ceiling', 100);
    expect(rcp.outlines.map((o) => o.label)).toEqual(['CH 2700']);
    // Clearance to the first floor: 3000 - 2700 - 13.
    expect(ceilingClearance(m, ex)).toBe(287);
  });

  it('builds in 3D at its height above the storey', () => {
    const m = emptyModel();
    const id = createCeiling(m, { outline: rect(0, 0, 3000, 3000), height: 2550 })!;
    const mesh = buildExtrusionMesh(m, m.extrusions[id])!;
    const zs = Array.from(mesh.positions).filter((_, i) => i % 3 === 2);
    expect(Math.min(...zs)).toBeCloseTo(2550);
    expect(Math.max(...zs)).toBeCloseTo(2563);
  });
});

describe('ramps', () => {
  it('grade against the 1:14 and 1:20 limits', () => {
    expect(rampGrade(6000, 400)).toMatchObject({ status: 'ramp', label: '1:15' });
    expect(rampGrade(6000, 400).warning).toContain('landings and handrails');
    expect(rampGrade(6000, 500)).toMatchObject({ status: 'steep', label: '1:12' });
    expect(rampGrade(6000, 500).warning).toContain('Steeper than 1:14');
    expect(rampGrade(6000, 200)).toMatchObject({ status: 'walkway', label: '1:30', warning: null });
    expect(rampGrade(7000, 500).status).toBe('ramp'); // exactly 1:14
    expect(rampGrade(6000, 0)).toMatchObject({ status: 'level', label: 'Level' });
  });

  it('slope from the start height to the end height along the run', () => {
    const m = emptyModel();
    const id = createRamp(m, { outline: rect(0, 0, 1200, 6000), dir: [0, 1], from: 0, to: 400 })!;
    const ex = m.extrusions[id];
    const mesh = buildExtrusionMesh(m, ex)!;
    const p = mesh.positions;
    let lowTop = -Infinity;
    let highTop = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i + 1] < 100) lowTop = Math.max(lowTop, p[i + 2]);
      if (p[i + 1] > 5800) highTop = Math.max(highTop, p[i + 2]);
    }
    expect(lowTop).toBeCloseTo(0, 3);
    expect(highTop).toBeCloseTo(400, 3);
    const g = rampGradeOf(m, ex)!;
    expect(g.rise).toBe(400);
    expect(g.label).toBe('1:15');
    // Reversed: the high end changes sides.
    patchRamp(m, id, { reverse: true });
    const mesh2 = buildExtrusionMesh(m, m.extrusions[id])!;
    let lowEnd = -Infinity;
    for (let i = 0; i < mesh2.positions.length; i += 3) if (mesh2.positions[i + 1] < 100) lowEnd = Math.max(lowEnd, mesh2.positions[i + 2]);
    expect(lowEnd).toBeCloseTo(400, 3);
  });

  it('draw an arrow up the run with the gradient on the floor plan only', () => {
    const m = emptyModel();
    createRamp(m, { outline: rect(0, 0, 1200, 6000), dir: [0, 1], from: 0, to: 500 });
    const sym = partsPlanSymbols(m, LEVEL_0_ID, null, 100);
    expect(sym.arrows).toHaveLength(1);
    const a = sym.arrows[0];
    expect(a.label).toBe('1:12');
    expect(a.status).toBe('steep');
    expect(a.tip[1]).toBeGreaterThan(a.tail[1]);
    expect(partsPlanSymbols(m, LEVEL_0_ID, 'ceiling', 100).arrows).toEqual([]);
  });

  it('keep their run through Rotate and Mirror, and the save round trip keeps the tilt', () => {
    const ops: TransformOp[] = [
      { kind: 'rotate', pivot: [0, 0], deg: 90 },
      { kind: 'mirror', a: [0, 0], b: [1, 1] },
      { kind: 'mirror', a: [0, 0], b: [0, 1] },
    ];
    for (const op of ops) {
      const m = emptyModel();
      const id = createRamp(m, { outline: rect(0, 0, 1200, 6000), dir: [0, 1], from: 0, to: 400 })!;
      transformSelection(m, { ...noRefs(), extrusionIds: [id] }, op);
      const ex = m.extrusions[id];
      expect(rampGradeOf(m, ex), op.kind).toMatchObject({ label: '1:15', status: 'ramp' });
      const back = deserializeModel(serializeModel(m)).extrusions[id];
      expect(back.ramp).toEqual(ex.ramp);
      expect(back.tilt!.angle).toBeCloseTo(ex.tilt!.angle, 9);
      expect(back.tilt!.axisDir[0]).toBeCloseTo(ex.tilt!.axisDir[0], 9);
      expect(back.tilt!.axisDir[1]).toBeCloseTo(ex.tilt!.axisDir[1], 9);
      // The mesh still runs from the start height to the end height along the long side.
      const p = buildExtrusionMesh(m, ex)!.positions;
      const zs = Array.from(p).filter((_, i) => i % 3 === 2);
      expect(Math.max(...zs)).toBeCloseTo(400, 0);
    }
  });

  it('default to 1:14 along the outline longest edge', () => {
    const m = emptyModel();
    const id = createRamp(m, { outline: rect(0, 0, 7000, 1500) })!;
    // The tilt shortens the plan run, so the rise stays under 1/14 of the sloped length.
    expect(m.extrusions[id].ramp).toEqual({ dir: [1, 0], from: 0, to: 498 });
    expect(rampGradeOf(m, m.extrusions[id])).toMatchObject({ status: 'ramp', label: '1:14' });
  });
});

describe('footings', () => {
  const house = (): { m: SceneModel; walls: string[]; column: string } => {
    const m = emptyModel();
    const walls = [
      createWall(m, [[0, 0], [6000, 0]], 'S', { thickness: 200 }),
      createWall(m, [[6000, 0], [6000, 4000]], 'E', { thickness: 200 }),
    ];
    const column = createStructuralMember(m, { kind: 'column', position: [3000, 2000], name: 'C1' });
    return { m, walls, column };
  };

  it('are generated under walls (strips) and columns (pads) and stay off the floor plan', () => {
    const { m, walls, column } = house();
    const r = syncFootings(m, LEVEL_0_ID);
    expect(r.created).toHaveLength(3);
    const strip = Object.values(m.extrusions).find((ex) => ex.footing?.hostId === walls[0])!;
    expect(strip.part).toBe('footing');
    expect(strip.height).toBe(500);
    expect(strip.baseOffset).toBe(-500);
    // 450 wide, running 225 past each free end: 6450 x 450.
    const ring = profileRing(m, strip.outerProfileId);
    const xs = ring.map((p) => p[0]);
    const ys = ring.map((p) => p[1]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(6450);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(450);
    const pad = Object.values(m.extrusions).find((ex) => ex.footing?.hostId === column)!;
    const pr = profileRing(m, pad.outerProfileId);
    expect(Math.max(...pr.map((p) => p[0])) - Math.min(...pr.map((p) => p[0]))).toBeCloseTo(900);
    const onLevel = edgeIdsOnLevel(m, LEVEL_0_ID);
    expect(m.profiles[strip.outerProfileId].edgeIds.some((e) => onLevel.has(e))).toBe(false);
    // A second run creates nothing new.
    expect(syncFootings(m, LEVEL_0_ID).created).toEqual([]);
  });

  it('follow their host and go with it', () => {
    const { m, walls } = house();
    syncFootings(m, LEVEL_0_ID);
    m.walls[walls[0]].baseline = [
      [0, -1000],
      [6000, -1000],
    ];
    syncFootings(m, LEVEL_0_ID);
    const strip = Object.values(m.extrusions).find((ex) => ex.footing?.hostId === walls[0])!;
    const ys = profileRing(m, strip.outerProfileId).map((p) => p[1]);
    expect(Math.min(...ys)).toBeCloseTo(-1225);
    patchFooting(m, strip.id, { width: 600, depth: 800 });
    expect(m.extrusions[strip.id].baseOffset).toBe(-800);
    delete m.walls[walls[0]];
    const r = syncFootings(m, LEVEL_0_ID);
    expect(r.removed).toEqual([strip.id]);
    expect(m.extrusions[strip.id]).toBeUndefined();
  });

  it('paste as a plain solid, and Generate keeps one footing per host', () => {
    const { m, column } = house();
    syncFootings(m, LEVEL_0_ID);
    const pad = Object.values(m.extrusions).find((ex) => ex.footing?.hostId === column)!;
    const pasted = cloneInto(m, collectClipboard(m, { ...noRefs(), extrusionIds: [pad.id] }, LEVEL_0_ID), LEVEL_0_ID);
    const copy = m.extrusions[pasted.extrusionIds[0]];
    expect(copy.part).toBeUndefined();
    expect(copy.footing).toBeUndefined();
    // A second footing on the same host (an older paste) is removed.
    const dup = cloneInto(m, collectClipboard(m, { ...noRefs(), extrusionIds: [pad.id] }, LEVEL_0_ID), LEVEL_0_ID).extrusionIds[0];
    m.extrusions[dup].part = 'footing';
    m.extrusions[dup].footing = { ...pad.footing! };
    const r = syncFootings(m, LEVEL_0_ID);
    expect(r.removed).toEqual([dup]);
    expect(Object.values(m.extrusions).filter((ex) => ex.footing?.hostId === column)).toHaveLength(1);
  });

  it('draw merged on the footing plan with their sizes', () => {
    const { m } = house();
    syncFootings(m, LEVEL_0_ID);
    const sym = partsPlanSymbols(m, LEVEL_0_ID, 'footing', 100);
    expect(sym.outlines.map((o) => o.label).sort()).toEqual(['PF 900 x 900 x 500', 'SF 450 x 500', 'SF 450 x 500']);
    // The two strips meet at the corner: one merged outline, plus the pad.
    expect(sym.merged).toHaveLength(2);
    expect(partsPlanSymbols(m, LEVEL_0_ID, null, 100).outlines).toEqual([]);
  });
});

describe('sections', () => {
  it('take ceilings, ramps and footings as section jobs', () => {
    const m = emptyModel();
    const { ceilingIds, rampId, footingIds } = insertPartsDemo(m);
    const ids = new Set(gatherSectionJobs(m).map((j) => j.solidId));
    for (const id of [...ceilingIds, rampId, ...footingIds]) expect(ids.has(id), id).toBe(true);
    expect(footingIds.length).toBe(8); // seven walls and the column
  });
});

describe('parts plans', () => {
  it('are a plan type: a reflected ceiling plan or a footing plan, never with a roof plan', () => {
    const m = emptyModel();
    m.views.v = planView();
    expect(docOps.setViewPlanType(m, 'v', 'ceiling')).toBe(true);
    expect(m.views.v.partsPlan).toBe('ceiling');
    expect(docOps.viewPlanTypeOf(m.views.v)).toBe('ceiling');
    expect(docOps.setViewPlanType(m, 'v', 'roof')).toBe(true);
    expect(m.views.v.partsPlan).toBeUndefined();
    expect(m.views.v.roofPlan).toBe(true);
    expect(docOps.setViewPlanType(m, 'v', 'footing')).toBe(true);
    expect(m.views.v.roofPlan).toBeUndefined();
    expect(partsPlanOf(m.views.v)).toBe('footing');
    expect(partsPlanOf({ kind: 'section', partsPlan: 'footing' })).toBeNull();
  });

  it('pick their ceilings or footings, which a floor plan does not', () => {
    const m = emptyModel();
    const id = createCeiling(m, { outline: rect(0, 0, 3000, 3000) })!;
    const at = (partsPlan?: 'ceiling' | 'footing') =>
      pickCandidatesAt(m, [1500, 1500], 50, null, null, LEVEL_0_ID, { partsPlan }).map((c) => c.candidate);
    expect(at()).toEqual([]);
    expect(at('ceiling')).toEqual([{ kind: 'face', id }]);
    expect(at('footing')).toEqual([]);
  });
});

describe('save format (v99)', () => {
  it('keeps the part records and drops what does not read', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
    const m = emptyModel();
    const ramp = createRamp(m, { outline: rect(0, 0, 1200, 6000), dir: [0, 1], from: 0, to: 400 })!;
    const ceiling = createCeiling(m, { outline: rect(0, 0, 3000, 3000), height: 2500 })!;
    m.views.v = planView('ceiling');
    m.views.s = { id: 's', name: 'S', kind: 'section', scale: 50, partsPlan: 'footing' };
    const back = deserializeModel(serializeModel(m));
    expect(back.version).toBe(SCHEMA_VERSION);
    expect(back.extrusions[ramp].ramp).toEqual({ dir: [0, 1], from: 0, to: 400 });
    expect(back.extrusions[ramp].tilt).toEqual(m.extrusions[ramp].tilt);
    expect(back.extrusions[ceiling]).toMatchObject({ part: 'ceiling', baseOffset: 2500 });
    expect(back.views.v.partsPlan).toBe('ceiling');
    expect(back.views.s.partsPlan).toBeUndefined();

    const raw = JSON.parse(serializeModel(m));
    raw.extrusions[ramp].ramp = { dir: [0, 0], from: 0, to: 400 };
    raw.extrusions[ceiling].part = 'chimney';
    const bad = deserializeModel(JSON.stringify(raw));
    expect(bad.extrusions[ramp].part).toBeUndefined();
    expect(bad.extrusions[ramp].ramp).toBeUndefined();
    expect(bad.extrusions[ceiling].part).toBeUndefined();
  });
});

describe('parts print (SVG and PDF from one resolver)', () => {
  const sheet = (m: SceneModel, view: View): string => {
    m.views[view.id] = view;
    m.sheets.sh = {
      id: 'sh',
      name: 'A-101',
      size: 'A1',
      viewports: { vp1: { id: 'vp1', viewId: view.id, sheetRect: { x: 40, y: 60, w: 600, h: 450 } } },
      titleBlock: { project: 'Parts', drawingNo: 'A-101' },
    };
    return 'sh';
  };
  const pdfText = (m: SceneModel, id: string): string => Buffer.from(sheetsToPdf(m, [id])).toString('latin1');

  it('prints ceiling heights, footing sizes and ramp gradients in both emitters', () => {
    for (const [mode, text] of [
      ['ceiling', 'CH 2700'],
      ['footing', 'SF 450 x 500'],
      [undefined, '1:15'],
    ] as const) {
      const m = emptyModel();
      insertPartsDemo(m);
      const id = sheet(m, planView(mode));
      const layer = partsPlanPrint(m, m.views.v, LEVEL_0_ID, 100, null);
      expect(layer.texts.some((t) => t.text === text), `${mode}: ${layer.texts.map((t) => t.text)}`).toBe(true);
      expect(sheetToSvg(m, id)).toContain(`>${text}<`);
      expect(pdfText(m, id)).toContain(`(${text}) Tj`);
    }
  });

  it('prints no ramp arrow on a roof plan', () => {
    const m = emptyModel();
    insertPartsDemo(m);
    const roof: View = { ...planView(), roofPlan: true };
    expect(partsPlanPrint(m, planView(), LEVEL_0_ID, 100, null).texts.some((t) => t.text === '1:15')).toBe(true);
    expect(partsPlanPrint(m, roof, LEVEL_0_ID, 100, null)).toEqual({ fills: [], strokes: [], texts: [] });
    const id = sheet(m, roof);
    expect(sheetToSvg(m, id)).not.toContain('>1:15<');
    expect(pdfText(m, id)).not.toContain('(1:15) Tj');
  });

  it('adds nothing to a floor plan without ramps', () => {
    const m = emptyModel();
    createCeiling(m, { outline: rect(0, 0, 3000, 3000) });
    expect(partsPlanPrint(m, planView(), LEVEL_0_ID, 100, null)).toEqual({ fills: [], strokes: [], texts: [] });
  });
});
