/**
 * Stair section jobs (v79): a section fills each part of a stair from its own
 * cut loops, so `gatherSectionJobs` gives one job per part with ids `id#i`
 * (the revolve material-section precedent). The plan cut projects the flight
 * as one body and asks for one pooled job under the plain id.
 */
import { describe, expect, it } from 'vitest';
import { createStair, emptyModel, resolveStair, type SceneModel, type SectionLine } from '../src/core/index';
import { buildSectionScene, gatherSectionJobs } from '../src/core/view/sectionScene';

const modelWithStair = (params: Record<string, unknown> = {}): { m: SceneModel; id: string } => {
  const m = emptyModel();
  m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_040 };
  const id = createStair(m, { position: [10_000, 5_000], rotation: 0, risers: 17, width: 900, going: 250 })!;
  Object.assign(m.stairs![id].params, params);
  return { m, id };
};

const stairJobs = (m: SceneModel, id: string, opts?: { stairParts?: boolean }) =>
  gatherSectionJobs(m, {}, opts).filter((j) => j.solidId.split('#')[0] === id);

describe('stair section jobs', () => {
  it('one job per part with ids id#i', () => {
    const { m, id } = modelWithStair();
    const parts = resolveStair(m, m.stairs![id]).parts();
    expect(parts.map((p) => p.part)).toEqual(['concrete', 'tread', 'riser']);
    const jobs = stairJobs(m, id);
    expect(jobs.map((j) => j.solidId)).toEqual([`${id}#0`, `${id}#1`, `${id}#2`]);
    jobs.forEach((j, i) => {
      expect(j.meshes).toEqual([parts[i].mesh]);
      expect(j.color).toBeUndefined();
    });
    // Two parts on: the index counts the parts that exist.
    const two = modelWithStair({ riserOn: false });
    expect(stairJobs(two.m, two.id).map((j) => j.solidId)).toEqual([`${two.id}#0`, `${two.id}#1`]);
  });

  it('one job with the plain id when a single part is on', () => {
    const { m, id } = modelWithStair({ treadOn: false, riserOn: false });
    const jobs = stairJobs(m, id);
    expect(jobs.map((j) => j.solidId)).toEqual([id]);
    expect(jobs[0].meshes).toEqual(resolveStair(m, m.stairs![id]).meshes());
  });

  it('pooled when stairParts is false', () => {
    const { m, id } = modelWithStair();
    const jobs = stairJobs(m, id, { stairParts: false });
    expect(jobs.map((j) => j.solidId)).toEqual([id]);
    expect(jobs[0].meshes.length).toBe(3);
    expect(jobs[0].meshes).toEqual(resolveStair(m, m.stairs![id]).meshes());
    expect(jobs[0].color).toBeUndefined();
  });

  it('no job for a degenerate flight', () => {
    const { m, id } = modelWithStair({ risers: 1 });
    expect(stairJobs(m, id)).toEqual([]);
    expect(stairJobs(m, id, { stairParts: false })).toEqual([]);
    // All parts off: the plan symbol only.
    const off = modelWithStair({ treadOn: false, riserOn: false, concreteOn: false });
    expect(stairJobs(off.m, off.id)).toEqual([]);
    expect(stairJobs(off.m, off.id, { stairParts: false })).toEqual([]);
  });

  it('hidden-layer stairs give no job', () => {
    const { m, id } = modelWithStair();
    m.layers['x'] = { id: 'x', name: 'X' };
    m.stairs![id].layerId = 'x';
    expect(gatherSectionJobs(m, { x: true }).some((j) => j.solidId.split('#')[0] === id)).toBe(false);
  });

  it('a section along the flight fills every part: closed regions, no open chain, unique ids', () => {
    const { m, id } = modelWithStair();
    const line: SectionLine = { id: 's1', name: 'S-01', a: [9_000, 5_000], b: [15_000, 5_000], side: 1, viewId: 'v1' };
    const scene = buildSectionScene(m, line);
    const cuts = scene.cuts.filter((c) => c.solidId.split('#')[0] === id);
    expect(cuts.map((c) => c.solidId)).toEqual([`${id}#0`, `${id}#1`, `${id}#2`]);
    // Concrete: one region. Treads and risers: one region per step, no holes.
    expect(cuts.map((c) => c.regions.length)).toEqual([1, 16, 16]);
    for (const c of cuts) {
      expect(c.chains).toEqual([]);
      for (const r of c.regions) expect(r.holes).toEqual([]);
    }
    const bodyIds = scene.bodies.map((b) => b.solidId);
    expect(new Set(bodyIds).size).toBe(bodyIds.length);
  });
});
