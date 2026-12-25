/**
 * Structural members (v82) in the derived views: one section job per visible
 * beam or column (feeds sections, sheet sections and the plan cut), the plan
 * cut's storey scope, cut poché through a column, overhead for a beam above the
 * cut, the HLR live ids, and which beams get an HLR plan line.
 */
import { describe, expect, it } from 'vitest';
import {
  createSolidOp,
  createStructuralMember,
  cutAndBelowMeshes,
  emptyModel,
  isElementOnStorey,
  overheadMeshes,
  planCutMesh,
  type PlanViewRange,
  type SceneModel,
} from '../src/core/index';
import { gatherSectionJobs } from '../src/core/view/sectionScene';
import { hlrLiveIds } from '../src/render/projection/hlrCache';
import { structuralNeedsProjection } from '../src/render/scene2d/structuralProjection';
import { addBlock, rect } from './terrainSolid.helpers';

const twoStoreys = (): SceneModel => {
  const m = emptyModel();
  m.levels['l1'] = { id: 'l1', name: 'Level 1', elevation: 3000 };
  return m;
};

const range: PlanViewRange = { cutZ: 1200, bottomZ: 0, topZ: 3000 };

describe('gatherSectionJobs with structural members', () => {
  it('gives one job per beam and column under its plain id, and skips a hidden layer', () => {
    const m = twoStoreys();
    const beam = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [4000, 0] });
    const col = createStructuralMember(m, { kind: 'column', position: [0, 0] });
    const hiddenCol = createStructuralMember(m, { kind: 'column', position: [2000, 0], layerId: 'lay' });
    const jobs = gatherSectionJobs(m, { lay: true });
    const ids = jobs.map((j) => j.solidId);
    expect(ids).toContain(beam);
    expect(ids).toContain(col);
    expect(ids).not.toContain(hiddenCol);
    // The same filter holds for the plan cut's call.
    expect(gatherSectionJobs(m, { lay: true }, { terrains: false, stairParts: false }).map((j) => j.solidId)).not.toContain(hiddenCol);
    const colJob = jobs.find((j) => j.solidId === col)!;
    expect(colJob.meshes).toHaveLength(1);
    expect(colJob.meshes[0].positions.length).toBeGreaterThan(0);
  });

  it('keeps a target member under its plain id and leaves an operator member out', () => {
    const m = twoStoreys();
    const target = createStructuralMember(m, { kind: 'column', position: [0, 0] });
    const operator = createStructuralMember(m, { kind: 'beam', start: [-1000, 0], end: [3000, 0] });
    const slab = addBlock(m, rect(4000, 2000, -1000, -1000), 200, 2400);
    createSolidOp(m, 'subtract', target, [operator]);
    createSolidOp(m, 'subtract', slab, [operator]);
    const ids = gatherSectionJobs(m).map((j) => j.solidId);
    expect(ids.filter((id) => id === target)).toHaveLength(1);
    expect(ids).not.toContain(operator);
    // The plan cut's call drops it too.
    expect(gatherSectionJobs(m, {}, { terrains: false, stairParts: false }).map((j) => j.solidId)).not.toContain(operator);
    // The HLR cache keeps both ids live (it keys on the plain member id).
    expect(hlrLiveIds(m).has(target)).toBe(true);
  });

  it('leaves out an operator member on a hidden layer', () => {
    const m = twoStoreys();
    const slab = addBlock(m, rect(4000, 2000), 200, 1000);
    const col = createStructuralMember(m, { kind: 'column', position: [1000, 1000], layerId: 'lay' });
    createSolidOp(m, 'subtract', slab, [col]);
    const ids = gatherSectionJobs(m, { lay: true }).map((j) => j.solidId);
    expect(ids).not.toContain(col);
    expect(ids).toContain(slab);
  });

  it('takes the member material colour', () => {
    const m = twoStoreys();
    m.materials['steel'] = { ...Object.values(m.materials)[0], id: 'steel', color: '#334455' };
    const col = createStructuralMember(m, { kind: 'column', position: [0, 0], materialId: 'steel' });
    expect(gatherSectionJobs(m).find((j) => j.solidId === col)?.color).toBe('#334455');
  });
});

describe('isElementOnStorey with structural members', () => {
  it('answers by the home storey', () => {
    const m = twoStoreys();
    const ground = createStructuralMember(m, { kind: 'column', position: [0, 0] });
    const upper = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [3000, 0], levelId: 'l1' });
    const groundId = Object.values(m.levels).find((l) => l.id !== 'l1')!.id;
    expect(isElementOnStorey(m, ground, groundId)).toBe(true);
    expect(isElementOnStorey(m, ground, 'l1')).toBe(false);
    expect(isElementOnStorey(m, upper, 'l1')).toBe(true);
    expect(isElementOnStorey(m, upper, groundId)).toBe(false);
  });
});

describe('plan cut through structural members', () => {
  it('cuts a column into poché', () => {
    const m = twoStoreys();
    const col = createStructuralMember(m, { kind: 'column', position: [1000, 1000] });
    const job = gatherSectionJobs(m).find((j) => j.solidId === col)!;
    const lower = cutAndBelowMeshes(job.meshes, range);
    expect(lower).toHaveLength(1);
    const cut = planCutMesh(lower[0], range.cutZ);
    expect(cut.regions.length).toBeGreaterThan(0);
  });

  it('cuts a target column into poche (its plain body while the engine is pending)', () => {
    const m = twoStoreys();
    const col = createStructuralMember(m, { kind: 'column', position: [1000, 1000] });
    const block = addBlock(m, rect(1000, 1000, 500, 500), 500, 2000);
    createSolidOp(m, 'subtract', col, [block]);
    const job = gatherSectionJobs(m).find((j) => j.solidId === col)!;
    const lower = cutAndBelowMeshes(job.meshes, range);
    expect(planCutMesh(lower[0], range.cutZ).regions.length).toBeGreaterThan(0);
  });

  it('draws no poche for an operator column', () => {
    const m = twoStoreys();
    const col = createStructuralMember(m, { kind: 'column', position: [1000, 1000] });
    const slab = addBlock(m, rect(4000, 2000), 200, 1000);
    createSolidOp(m, 'subtract', slab, [col]);
    expect(gatherSectionJobs(m, {}, { terrains: false, stairParts: false }).find((j) => j.solidId === col)).toBeUndefined();
  });

  it('leaves a beam above the cut to the overhead pass', () => {
    const m = twoStoreys();
    const beam = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [4000, 0] });
    const job = gatherSectionJobs(m).find((j) => j.solidId === beam)!;
    for (const mesh of cutAndBelowMeshes(job.meshes, range)) expect(planCutMesh(mesh, range.cutZ).regions).toHaveLength(0);
    expect(overheadMeshes(job.meshes, range).length).toBeGreaterThan(0);
  });
});

describe('HLR and projections', () => {
  it('keeps structural ids live in the HLR cache', () => {
    const m = twoStoreys();
    const beam = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [4000, 0] });
    expect(hlrLiveIds(m).has(beam)).toBe(true);
  });

  it('projects only beams the plan symbol cannot draw exactly', () => {
    const m = twoStoreys();
    const level = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [4000, 0] });
    const sloped = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [4000, 0], startZ: 2400, endZ: 2900 });
    const rolled = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [4000, 0], roll: Math.PI / 2 });
    const col = createStructuralMember(m, { kind: 'column', position: [0, 0] });
    const x = m.structuralMembers!;
    expect(structuralNeedsProjection(x[level])).toBe(false);
    expect(structuralNeedsProjection(x[sloped])).toBe(true);
    expect(structuralNeedsProjection(x[rolled])).toBe(true);
    expect(structuralNeedsProjection(x[col])).toBe(false);
  });
});
