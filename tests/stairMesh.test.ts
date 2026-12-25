/**
 * Stair body mesh (v67 section-representation stage, priorities item 13):
 * rise derived from the storey above, world placement honours
 * position/rotation/home elevation, and the section pipeline picks the body
 * up like any solid. `buildStairMesh` is the body's parts merged into one mesh
 * (the parts themselves: tests/stairBasicParts.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { buildStairMesh, createStair, emptyModel, resolveStair, stairRiseMm } from '../src/core/index';
import { gatherSectionJobs } from '../src/core/view/sectionScene';

const modelWithStair = (withUpperLevel = true) => {
  const m = emptyModel();
  if (withUpperLevel) m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_040 };
  const id = createStair(m, { position: [10_000, 5_000], rotation: 0, risers: 17, width: 900, going: 250 });
  return { m, id: id! };
};

describe('stairRiseMm', () => {
  it('climbs to the next storey above the home level', () => {
    const { m, id } = modelWithStair(true);
    expect(stairRiseMm(m, m.stairs![id])).toBe(3_040);
  });

  it('falls back to 175 mm per riser with no storey above', () => {
    const { m, id } = modelWithStair(false);
    expect(stairRiseMm(m, m.stairs![id])).toBe(17 * 175);
  });
});

describe('buildStairMesh', () => {
  it('merges the parts into one mesh; treads and risers are one box per step (8 verts / 12 tris each)', () => {
    const { m, id } = modelWithStair();
    const mesh = buildStairMesh(m, m.stairs![id])!;
    const parts = resolveStair(m, m.stairs![id]).parts();
    expect(parts.map((p) => p.part)).toEqual(['concrete', 'tread', 'riser']);
    // 17 risers = 16 steps: the last riser meets the upper floor.
    for (const p of parts.slice(1)) {
      expect(p.mesh.positions.length).toBe(16 * 8 * 3);
      expect(p.mesh.indices.length).toBe(16 * 12 * 3);
    }
    expect(mesh.positions.length).toBe(parts.reduce((n, p) => n + p.mesh.positions.length, 0));
    expect(mesh.indices.length).toBe(parts.reduce((n, p) => n + p.mesh.indices.length, 0));
    // Each part's indices are shifted onto its own block of the merged positions.
    let base = 0;
    let at = 0;
    for (const p of parts) {
      for (let i = 0; i < p.mesh.indices.length; i++) expect(mesh.indices[at + i]).toBe(base + p.mesh.indices[i]);
      expect(Array.from(mesh.positions.subarray(base * 3, base * 3 + p.mesh.positions.length))).toEqual(Array.from(p.mesh.positions));
      base += p.mesh.positions.length / 3;
      at += p.mesh.indices.length;
    }
  });

  it('places the flight in world on the plan symbol: centred, (risers - 1) goings long', () => {
    const { m, id } = modelWithStair();
    const mesh = buildStairMesh(m, m.stairs![id])!;
    let maxZ = -Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      maxX = Math.max(maxX, mesh.positions[i]);
      minY = Math.min(minY, mesh.positions[i + 1]);
      maxY = Math.max(maxY, mesh.positions[i + 1]);
      maxZ = Math.max(maxZ, mesh.positions[i + 2]);
    }
    expect(maxZ).toBeCloseTo((3_040 * 16) / 17, 2); // top tread, one riser under the upper storey
    expect(maxX).toBeCloseTo(10_000 + 16 * 250, 6); // stairRunLength along +X
    expect(minY).toBeCloseTo(5_000 - 450, 6);
    expect(maxY).toBeCloseTo(5_000 + 450, 6);
  });

  it('honours rotation (π/2 swings the flight into +Y)', () => {
    const { m, id } = modelWithStair();
    m.stairs![id].rotation = Math.PI / 2;
    const mesh = buildStairMesh(m, m.stairs![id])!;
    let maxY = -Infinity;
    for (let i = 0; i < mesh.positions.length; i += 3) maxY = Math.max(maxY, mesh.positions[i + 1]);
    expect(maxY).toBeCloseTo(5_000 + 16 * 250, 6);
  });

  it('returns null on degenerate inputs', () => {
    const { m, id } = modelWithStair();
    m.stairs![id].params.risers = 1;
    expect(buildStairMesh(m, m.stairs![id])).toBeNull();
  });
});

describe('sections cut stairs', () => {
  it('gatherSectionJobs includes the stair body', () => {
    const { m, id } = modelWithStair();
    const jobs = gatherSectionJobs(m);
    // One job per part, `id#i` (tests/stairSectionJobs.test.ts): match by base id.
    expect(jobs.some((j) => j.solidId.split('#')[0] === id)).toBe(true);
  });

  it('hidden-layer stairs stay out of the cut', () => {
    const { m, id } = modelWithStair();
    m.layers['x'] = { id: 'x', name: 'X' };
    m.stairs![id].layerId = 'x';
    expect(gatherSectionJobs(m, { x: true }).some((j) => j.solidId.split('#')[0] === id)).toBe(false);
  });
});
