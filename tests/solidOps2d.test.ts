/**
 * Solid Element Operations in the 2D outputs (Dev Notes fb1a70e4): the plan
 * cut, sections, elevations and sheet SVG draw a boolean target from the same
 * cached cut body the 3D view draws, and its plain body while the CSG engine
 * is pending. Real manifold-3d CSG (Node loads its WASM from disk).
 *
 * The first describe runs before the engine is installed (the 'pending'
 * fallback); the second installs it.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import Module from 'manifold-3d';
import {
  emptyModel,
  makeId,
  createWall,
  createSolidOp,
  createStructuralMember,
  setBooleanEngine,
  booleanCombineCount,
  gatherSectionJobs,
  planCutMesh,
  buildSectionScene,
  projectModelElevation,
  sheetToSvg,
  type SceneModel,
  type SectionLine,
  type Id,
} from '../src/core/index';
import { type Vec2 } from '../src/core/geometry/vec2';
import { squareTerrain, addBlock, rect } from './terrainSolid.helpers';

/** Signed area of a ring (shoelace). */
const ringArea = (r: Vec2[]): number => {
  let s = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return Math.abs(s) / 2;
};

/** A 4 x 2 x 3 m block with a 1 x 1 m column subtracted right through it. */
const blockWithHole = (): { m: SceneModel; target: Id; cutter: Id } => {
  const m = emptyModel();
  m.materials['mat-red'] = { id: 'mat-red', name: 'Red', color: '#ff0000', roughness: 1, metalness: 0 };
  const target = addBlock(m, rect(4000, 2000), 3000);
  m.extrusions[target].materialId = 'mat-red';
  const cutter = addBlock(m, rect(1000, 1000, 1500, 500), 5000, -1000);
  createSolidOp(m, 'subtract', target, [cutter]);
  return { m, target, cutter };
};

/** Plan-cut poché area of one solid at height z (outer minus holes). */
const planCutArea = (m: SceneModel, id: Id, z: number): number => {
  const job = gatherSectionJobs(m).find((j) => j.solidId === id)!;
  let a = 0;
  for (const mesh of job.meshes)
    for (const r of planCutMesh(mesh, z).regions) a += ringArea(r.outer) - r.holes.reduce((s, h) => s + ringArea(h), 0);
  return a;
};

/** A section line across the block's middle (y = 1000), seen from the south. */
const addLine = (m: SceneModel, y: number, x0 = -1000, x1 = 5000): SectionLine => {
  const viewId = makeId('view');
  const lineId = makeId('secline');
  const line: SectionLine = { id: lineId, name: 'S-01', a: [x0, y], b: [x1, y], side: 1, viewId };
  m.sectionLines[lineId] = line;
  m.views[viewId] = { id: viewId, name: 'S-01', kind: 'section', scale: 100, sectionLineId: lineId };
  return line;
};

/** Elevation 'x': a block 4 m wide, 3 m high, with its upper-right corner (x > 2 m, z > 2 m) subtracted. */
const steppedBlock = (): { m: SceneModel; target: Id } => {
  const m = emptyModel();
  const target = addBlock(m, rect(4000, 2000), 3000);
  const cutter = addBlock(m, rect(3000, 3000, 2000, -500), 2000, 2000);
  createSolidOp(m, 'subtract', target, [cutter]);
  return { m, target };
};

/** Whether any horizontal segment at height v covers h. */
const horizontalAt = (segs: [Vec2, Vec2][], v: number, h: number): boolean =>
  segs.some(
    ([a, b]) => Math.abs(a[1] - v) < 1 && Math.abs(b[1] - v) < 1 && Math.min(a[0], b[0]) < h && Math.max(a[0], b[0]) > h,
  );

const redFills = (svg: string): number => (svg.match(/fill="#ff0000"/g) ?? []).length;

const sectionSheet = (m: SceneModel, line: SectionLine): Id => {
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = {
    id: sheetId,
    name: 'A-201',
    size: 'A1',
    viewports: { vp1: { id: 'vp1', viewId: line.viewId, sheetRect: { x: 20, y: 60, w: 500, h: 350 } } },
  };
  return sheetId;
};

/** A 300 x 300 column, 3 m high, centred at (2000, 1000). */
const withColumn = (): { m: SceneModel; column: Id } => {
  const m = emptyModel();
  m.sectionProfiles['sp-col'] = { id: 'sp-col', name: 'Col', shape: 'rectangle', dims: { b: 300, d: 300 } };
  const column = createStructuralMember(m, { kind: 'column', position: [2000, 1000], sectionProfileId: 'sp-col' });
  return { m, column };
};

/** Section cut area of one solid (outer minus holes). */
const sectionArea = (m: SceneModel, line: SectionLine, id: Id): number =>
  buildSectionScene(m, line)
    .cuts.filter((c) => c.solidId === id)
    .reduce((s, c) => s + c.regions.reduce((a, r) => a + ringArea(r.outer) - r.holes.reduce((h, x) => h + ringArea(x), 0), 0), 0);

describe('solid ops in 2D while the CSG engine is pending', () => {
  it('plan cut, section and elevation draw the plain (uncut) bodies', () => {
    const { m, target } = blockWithHole();
    expect(planCutArea(m, target, 1500)).toBeCloseTo(4000 * 2000, -2);
    const line = addLine(m, 1000);
    const cut = buildSectionScene(m, line).cuts.find((c) => c.solidId === target)!;
    expect(cut.regions).toHaveLength(1);
    const s = steppedBlock();
    expect(horizontalAt(projectModelElevation(s.m, 'x'), 3000, 3000)).toBe(true);
  });
  it('a beam or column target draws its plain body under its plain id', () => {
    const { m, column } = withColumn();
    const block = addBlock(m, rect(1000, 1000, 1500, 500), 1000, 1000);
    createSolidOp(m, 'subtract', column, [block]);
    const jobs = gatherSectionJobs(m).filter((j) => j.solidId === column);
    expect(jobs).toHaveLength(1);
    expect(planCutArea(m, column, 1500)).toBeCloseTo(300 * 300, -1);
  });
});

describe('solid ops in 2D with the CSG engine', () => {
  beforeAll(async () => {
    const wasm = await Module();
    wasm.setup();
    setBooleanEngine(wasm);
  });

  it('plan cut: the subtracted column is a hole in the poché, and a redraw reuses the cached cut', () => {
    const { m, target } = blockWithHole();
    expect(planCutArea(m, target, 1500)).toBeCloseTo(4000 * 2000 - 1000 * 1000, -2);
    const job = gatherSectionJobs(m).find((j) => j.solidId === target)!;
    const regions = planCutMesh(job.meshes[0], 1500).regions;
    expect(regions).toHaveLength(1);
    expect(regions[0].holes).toHaveLength(1);
    // The 3D cache serves the 2D paths: gathering again runs no new CSG.
    const calls = booleanCombineCount();
    gatherSectionJobs(m);
    planCutArea(m, target, 500);
    expect(booleanCombineCount()).toBe(calls);
  });

  it('plan cut: a wall subtracted by a block shows the gap', () => {
    const m = emptyModel();
    const wall = createWall(m, [[0, 0], [4000, 0]], 'W', { thickness: 200 });
    const plain = planCutArea(m, wall, 1000);
    expect(plain).toBeGreaterThan(0);
    const cutter = addBlock(m, rect(1000, 1000, 1500, -500), 5000, -1000);
    createSolidOp(m, 'subtract', wall, [cutter]);
    const job = gatherSectionJobs(m).find((j) => j.solidId === wall)!;
    expect(planCutMesh(job.meshes[0], 1000).regions).toHaveLength(2);
    expect(planCutArea(m, wall, 1000)).toBeCloseTo(plain - 1000 * 200, -2);
  });

  it('section: the column splits the target cut in two', () => {
    const { m, target } = blockWithHole();
    const line = addLine(m, 1000);
    const cut = buildSectionScene(m, line).cuts.find((c) => c.solidId === target)!;
    expect(cut.regions).toHaveLength(2);
    const area = cut.regions.reduce((s, r) => s + ringArea(r.outer), 0);
    expect(area).toBeCloseTo((4000 - 1000) * 3000, -2);
  });

  it('section: a terrain with a pit cutter dips into the pit', () => {
    const m = emptyModel();
    m.terrains['t'] = squareTerrain('t', 20000, () => 0);
    const pit = addBlock(m, rect(4000, 4000, 8000, 8000), 3000, -2000);
    const line = addLine(m, 10000, -1000, 21000);
    const lowest = (): number => {
      const cut = buildSectionScene(m, line).cuts.find((c) => c.solidId === 't')!;
      return Math.min(...cut.chains.flat().map((p) => p[1]));
    };
    expect(lowest()).toBeCloseTo(0, 0);
    createSolidOp(m, 'subtract', 't', [pit]);
    expect(lowest()).toBeCloseTo(-2000, 0);
  });

  it('plan cut gather (terrains: false) leaves a cut terrain alone: no job, no CSG', () => {
    const m = emptyModel();
    m.terrains['t2'] = squareTerrain('t2', 20000, () => 0);
    const pit = addBlock(m, rect(4000, 4000, 8000, 8000), 3000, -2000);
    createSolidOp(m, 'subtract', 't2', [pit]);
    const calls = booleanCombineCount();
    const jobs = gatherSectionJobs(m, {}, { terrains: false });
    expect(jobs.some((j) => j.solidId === 't2')).toBe(false);
    expect(booleanCombineCount()).toBe(calls);
    expect(gatherSectionJobs(m).some((j) => j.solidId === 't2')).toBe(true);
  });

  it('elevation: the subtracted corner is gone from the projected linework', () => {
    const { m } = steppedBlock();
    const segs = projectModelElevation(m, 'x');
    expect(horizontalAt(segs, 3000, 3000)).toBe(false); // the removed top-right
    expect(horizontalAt(segs, 3000, 1000)).toBe(true); // the kept top-left
    expect(horizontalAt(segs, 2000, 3000)).toBe(true); // the new step
  });

  it('sheet SVG: the section viewport prints the target as two poché pieces', () => {
    const { m } = blockWithHole();
    const line = addLine(m, 1000);
    const sheetId = sectionSheet(m, line);
    expect(redFills(sheetToSvg(m, sheetId))).toBe(2);
    // Without the op the same sheet prints one piece.
    const plain = blockWithHole().m;
    plain.solidOps = {};
    const line2 = addLine(plain, 1000);
    expect(redFills(sheetToSvg(plain, sectionSheet(plain, line2)))).toBe(1);
  });
});

describe('beams and columns as solid-op operands in 2D (CSG engine)', () => {
  beforeAll(async () => {
    const wasm = await Module();
    wasm.setup();
    setBooleanEngine(wasm);
  });

  it('a column operator punches the slab poche, has no job of its own, and a redraw runs no new CSG', () => {
    const { m, column } = withColumn();
    // A 4 x 2 m slab, 200 thick at z 1000..1200, that the column runs through.
    const slab = addBlock(m, rect(4000, 2000), 200, 1000);
    expect(planCutArea(m, slab, 1100)).toBeCloseTo(4000 * 2000, -2);
    createSolidOp(m, 'subtract', slab, [column]);
    expect(planCutArea(m, slab, 1100)).toBeCloseTo(4000 * 2000 - 300 * 300, -2);
    expect(gatherSectionJobs(m).some((j) => j.solidId === column)).toBe(false);
    const calls = booleanCombineCount();
    gatherSectionJobs(m);
    planCutArea(m, slab, 1100);
    expect(booleanCombineCount()).toBe(calls);
  });

  it('a column target cut by a block: the section shows less of it, under the plain column id', () => {
    const { m, column } = withColumn();
    const line = addLine(m, 1000);
    const plain = sectionArea(m, line, column);
    expect(plain).toBeCloseTo(300 * 3000, -2);
    // The block takes the column's middle third (z 1000..2000).
    const block = addBlock(m, rect(1000, 1000, 1500, 500), 1000, 1000);
    createSolidOp(m, 'subtract', column, [block]);
    expect(gatherSectionJobs(m).filter((j) => j.solidId === column)).toHaveLength(1);
    expect(sectionArea(m, line, column)).toBeCloseTo(300 * 2000, -2);
    expect(buildSectionScene(m, line).cuts.filter((c) => c.solidId === column).flatMap((c) => c.regions)).toHaveLength(2);
  });

  it('a notched beam target projects its cut body in elevation', () => {
    const m = emptyModel();
    const beam = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [4000, 0] });
    const only = (id: Id): boolean => id === beam;
    const plain = projectModelElevation(m, 'x', only);
    expect(plain.length).toBeGreaterThan(0);
    // A notch out of the beam's middle, through its full depth.
    const block = addBlock(m, rect(1000, 2000, 1500, -1000), 5000, -1000);
    createSolidOp(m, 'subtract', beam, [block]);
    const cut = projectModelElevation(m, 'x', only);
    expect(JSON.stringify(cut)).not.toBe(JSON.stringify(plain));
    // The notch: no line runs across x = 2000 any more.
    expect(cut.some(([a, b]) => Math.min(a[0], b[0]) < 1900 && Math.max(a[0], b[0]) > 2100)).toBe(false);
    expect(plain.some(([a, b]) => Math.min(a[0], b[0]) < 1900 && Math.max(a[0], b[0]) > 2100)).toBe(true);
  });
});
