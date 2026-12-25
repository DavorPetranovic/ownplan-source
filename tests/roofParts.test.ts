/**
 * Roof parts (v90, gap G04): fascia, gutter, eave lining, downpipes and
 * roof-hosted openings, derived from the Roof element (core/roofs/parts.ts,
 * core/roofs/openings.ts).
 *  - the gutter runs the pitched eaves only, its length equal to theirs;
 *  - the gutter falls toward the downpipes;
 *  - the downpipes split the roof's plan area by the eave stretch each drains;
 *  - an opening cuts a hole of its size in the face part;
 *  - the load cleans malformed parts.
 */
import { describe, expect, it } from 'vitest';
import {
  createRoof,
  deserializeModel,
  emptyModel,
  gatherSectionJobs,
  gutterTopAt,
  insertRoofDemo,
  patchRoof,
  placeDownpipes,
  planCutJobs,
  roofDownpipesOnPlan,
  LEVEL_0_ID,
  resolveRoof,
  roofAccessoryParts,
  roofDownpipeCatchment,
  roofEaveRuns,
  roofElementMeshes,
  roofGutterLength,
  roofMovedBy,
  roofPartsPlan,
  serializeModel,
  GUTTER_DROP,
  type MeshData,
  type SceneModel,
  type SolvedRoofElement,
} from '../src/core/index';

const PITCH = (25 * Math.PI) / 180;

/** A 10 x 6 m hip roof with a 450 overhang, plate at 2700. */
const hipRoof = (): { m: SceneModel; id: string } => {
  const m = emptyModel();
  const id = createRoof(m, {
    footprint: [
      [0, 0],
      [10000, 0],
      [10000, 6000],
      [0, 6000],
    ],
    baseOffset: 2700,
    pitch: PITCH,
    overhang: 450,
    thickness: 250,
  });
  return { m, id };
};

const solved = (m: SceneModel, id: string): SolvedRoofElement => {
  const res = resolveRoof(m, m.roofs![id]);
  if (res.status !== 'solved') throw new Error(`unsolved: ${res.detail}`);
  return res;
};

const bounds = (mesh: MeshData) => {
  const b = { x: [Infinity, -Infinity], y: [Infinity, -Infinity], z: [Infinity, -Infinity] };
  for (let i = 0; i < mesh.positions.length; i += 3)
    (['x', 'y', 'z'] as const).forEach((k, j) => {
      b[k][0] = Math.min(b[k][0], mesh.positions[i + j]);
      b[k][1] = Math.max(b[k][1], mesh.positions[i + j]);
    });
  return b;
};

/** Signed volume of a closed mesh (positive when its faces point out). */
const volume = (mesh: MeshData): number => {
  const p = mesh.positions;
  let v = 0;
  for (let k = 0; k < mesh.indices.length; k += 3) {
    const [a, b, c] = [mesh.indices[k] * 3, mesh.indices[k + 1] * 3, mesh.indices[k + 2] * 3];
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
};

/** Area of the triangles facing up (normal z above 0.5): the top of a roof part, on the slope. */
const topArea = (positions: ArrayLike<number>, indices: ArrayLike<number>): number => {
  let s = 0;
  for (let k = 0; k < indices.length; k += 3) {
    const [a, b, c] = [indices[k] * 3, indices[k + 1] * 3, indices[k + 2] * 3];
    const u = [positions[b] - positions[a], positions[b + 1] - positions[a + 1], positions[b + 2] - positions[a + 2]];
    const w = [positions[c] - positions[a], positions[c + 1] - positions[a + 1], positions[c + 2] - positions[a + 2]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const l = Math.hypot(n[0], n[1], n[2]);
    if (l > 0 && n[2] / l > 0.5) s += l / 2;
  }
  return s;
};

describe('eave runs and the gutter length', () => {
  it('runs the hip roof eaves as one closed chain, outside corners at every end', () => {
    const { m, id } = hipRoof();
    const { runs, chains } = roofEaveRuns(solved(m, id));
    expect(runs).toHaveLength(4);
    expect(chains).toHaveLength(1);
    expect(chains[0].closed).toBe(true);
    expect(chains[0].length).toBeCloseTo(2 * (10900 + 6900), 6);
    for (const r of runs) {
      expect(r.startTurn).toBe(1);
      expect(r.endTurn).toBe(1);
      expect(r.face).toBeGreaterThanOrEqual(0);
    }
  });

  it('gutter length equals the pitched eave length (verges left out) on the demo house', () => {
    const m = emptyModel();
    const { roofId } = insertRoofDemo(m);
    const res = solved(m, roofId);
    const eaves = res.lines.filter((l) => l.kind === 'eave').reduce((s, l) => s + Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]), 0);
    expect(roofGutterLength(res)).toBeCloseTo(eaves, 6);
    // The gable end breaks the chain: one open chain, an inside corner at the valley.
    const { runs, chains } = roofEaveRuns(res);
    expect(chains).toHaveLength(1);
    expect(chains[0].closed).toBe(false);
    expect(runs.filter((r) => r.endTurn === -1)).toHaveLength(1);
    // The swept gutter spans each run (back line on the eave, mitred out at outside corners).
    patchRoof(m, roofId, { gutter: { profile: 'quad', size: 125 } });
    const gutters = roofAccessoryParts(m, m.roofs![roofId]).filter((p) => p.kind === 'gutter');
    expect(gutters).toHaveLength(runs.length);
    for (const g of gutters) expect(volume(g.mesh)).toBeGreaterThan(0);
  });
});

describe('fascia, gutter, lining and downpipes', () => {
  it('builds closed outward-facing parts under the eave', () => {
    const { m, id } = hipRoof();
    patchRoof(m, id, {
      fascia: { depth: 200, thickness: 25 },
      gutter: { profile: 'half-round', size: 150 },
      soffit: { thickness: 9 },
      downpipes: [{ id: 'dp1', at: [-500, -500] }],
    });
    const res = solved(m, id);
    const parts = roofAccessoryParts(m, m.roofs![id], res);
    const kinds = parts.map((p) => p.kind);
    expect(kinds.filter((k) => k === 'fascia')).toHaveLength(4);
    expect(kinds.filter((k) => k === 'gutter')).toHaveLength(4);
    expect(kinds.filter((k) => k === 'soffit')).toHaveLength(1);
    expect(kinds.filter((k) => k === 'downpipe')).toHaveLength(1);
    for (const p of parts) expect(volume(p.mesh), p.key).toBeGreaterThan(0);
    // The fascia's south board: from the eave line out by its thickness, mitred to the outside corners.
    const south = parts.filter((p) => p.kind === 'fascia').find((p) => bounds(p.mesh).y[1] < 0)!;
    const b = bounds(south.mesh);
    expect(b.y[0]).toBeCloseTo(-450 - 25, 3);
    expect(b.z[1]).toBeCloseTo(res.eaveZ, 3);
    expect(b.z[0]).toBeCloseTo(res.eaveZ - 200, 3);
    expect(b.x[1] - b.x[0]).toBeCloseTo(10900 + 2 * 25, 2);
    // The lining fills the overhang ring: eave outline less the plate line, 9 thick.
    const soffit = parts.find((p) => p.kind === 'soffit')!;
    expect(volume(soffit.mesh)).toBeCloseTo((10900 * 6900 - 10000 * 6000) * 9, -3);
    // The downpipe runs from the gutter's bottom to the ground.
    const pipe = bounds(parts.find((p) => p.kind === 'downpipe')!.mesh);
    expect(pipe.z[0]).toBeCloseTo(0, 3);
    expect(pipe.z[1]).toBeLessThan(res.eaveZ - GUTTER_DROP - 75 + 2);
    // Sections and elevations read the pieces and the parts together.
    expect(roofElementMeshes(m, m.roofs![id])).toHaveLength(res.parts.length + parts.length);
    const jobs = gatherSectionJobs(m).filter((j) => j.solidId.startsWith(`${id}#`));
    expect(jobs).toHaveLength(res.parts.length + parts.length);
    expect(jobs.filter((j) => j.solidId.startsWith(`${id}#gutter:`))).toHaveLength(4);
    expect(jobs.find((j) => j.solidId === `${id}#0`)).toBeTruthy();
  });

  it('falls the gutter 1 in fall toward the downpipe, highest midway round the chain', () => {
    const { m, id } = hipRoof();
    patchRoof(m, id, { gutter: { profile: 'quad', size: 125, fall: 500 }, downpipes: [{ id: 'dp1', at: [0, -450] }] });
    const r = m.roofs![id];
    const res = solved(m, id);
    const { runs } = roofEaveRuns(res);
    const [dp] = placeDownpipes(r, runs);
    const L = 2 * (10900 + 6900);
    const atPipe = gutterTopAt(r, res, dp.s, dp.chain)!;
    const opposite = gutterTopAt(r, res, (dp.s + L / 2) % L, dp.chain)!;
    expect(opposite).toBeCloseTo(res.eaveZ - GUTTER_DROP, 6);
    expect(opposite - atPipe).toBeCloseTo(L / 2 / 500, 6);
  });

  it('splits the catchment between downpipes by the eave stretch each drains', () => {
    const { m, id } = hipRoof();
    // Two downpipes at opposite corners: by symmetry each drains half the roof.
    patchRoof(m, id, {
      gutter: { profile: 'quad', size: 125 },
      downpipes: [
        { id: 'a', at: [-450, -450] },
        { id: 'b', at: [10450, 6450] },
      ],
    });
    const res = solved(m, id);
    const c = roofDownpipeCatchment(m.roofs![id], res);
    const total = 10900 * 6900;
    expect(c.total).toBeCloseTo(total, 0);
    expect(c.undrained).toBeCloseTo(0, 3);
    expect(c.downpipes.map((d) => d.id)).toEqual(['a', 'b']);
    expect(c.downpipes[0].area).toBeCloseTo(total / 2, 0);
    expect(c.downpipes[1].area).toBeCloseTo(total / 2, 0);

    // One downpipe mid-way along the south eave takes everything.
    patchRoof(m, id, { downpipes: [{ id: 'only', at: [5000, -400] }] });
    const one = roofDownpipeCatchment(m.roofs![id], solved(m, id));
    expect(one.downpipes[0].area).toBeCloseTo(total, 0);

    // Three on the open chain of the demo house: the areas add up to the roof.
    const demo = emptyModel();
    const { roofId } = insertRoofDemo(demo);
    patchRoof(demo, roofId, {
      downpipes: [
        { id: 'p', at: [0, 0] },
        { id: 'q', at: [12000, 6000] },
        { id: 'r', at: [6000, 10000] },
      ],
    });
    const dres = solved(demo, roofId);
    const split = roofDownpipeCatchment(demo.roofs![roofId], dres);
    const sum = split.downpipes.reduce((s, d) => s + d.area, 0);
    expect(sum + split.undrained).toBeCloseTo(split.total, 0);
    expect(split.undrained).toBeCloseTo(0, 3);
    for (const d of split.downpipes) expect(d.area).toBeGreaterThan(0);
  });

  it('draws the trims, downpipes and openings in plan', () => {
    const { m, id } = hipRoof();
    patchRoof(m, id, {
      fascia: { depth: 200, thickness: 25 },
      gutter: { profile: 'quad', size: 125 },
      downpipes: [{ id: 'dp1', at: [0, -450] }],
      openings: [{ id: 'sk', at: [5000, 1200], width: 780, length: 980 }],
    });
    const plan = roofPartsPlan(m.roofs![id], solved(m, id));
    // A fascia line and a gutter line on each of four eaves.
    expect(plan.trims).toHaveLength(8);
    expect(plan.downpipes).toEqual([{ id: 'dp1', centre: [0, -450 - 25 - 62.5], diameter: 90 }]);
    expect(plan.openings).toHaveLength(1);
  });

  it('a floor plan draws a downpipe once: by its symbol, never as a cut (R6 review)', () => {
    const { m, id } = hipRoof();
    patchRoof(m, id, { gutter: { profile: 'quad', size: 125 }, downpipes: [{ id: 'a', at: [0, 0] }] });
    // The pipe crosses the ground floor's cut plane ...
    expect(gatherSectionJobs(m).some((j) => j.solidId === `${id}#downpipe:a`)).toBe(true);
    // ... but the plan cut leaves it to the plan symbol.
    const jobs = planCutJobs(m, {}, LEVEL_0_ID);
    expect(jobs.some((j) => j.id.includes('#downpipe:'))).toBe(false);
    expect(jobs.some((j) => j.selectId === id)).toBe(true);
    expect(roofDownpipesOnPlan(m, LEVEL_0_ID)).toHaveLength(1);
  });
});

describe('roof-hosted openings', () => {
  it('cuts a hole of its size in the face part', () => {
    const { m, id } = hipRoof();
    const before = solved(m, id);
    const fi = before.faces.findIndex((f) => f.fall[1] < -0.5); // the south face
    const plan0 = before.faces[fi].area;
    const top0 = topArea(before.parts[fi].positions, before.parts[fi].indices);
    patchRoof(m, id, { openings: [{ id: 'sk', at: [5000, 1200], width: 780, length: 980 }] });
    const after = solved(m, id);
    expect(after.openings.map((o) => o.id)).toEqual(['sk']);
    expect(after.misfitOpenings).toEqual([]);
    expect(after.openings[0].face).toBe(fi);
    expect(after.faces[fi].holes).toHaveLength(1);
    expect(plan0 - after.faces[fi].area).toBeCloseTo(780 * 980 * Math.cos(PITCH), 0);
    const top1 = topArea(after.parts[fi].positions, after.parts[fi].indices);
    expect(top0 - top1).toBeCloseTo(780 * 980, -1);
    // The other faces are untouched.
    after.parts.forEach((p, i) => {
      if (i !== fi) expect(p.positions).toEqual(before.parts[i].positions);
    });
  });

  it('leaves out an opening across a hip or outside the roof', () => {
    const { m, id } = hipRoof();
    patchRoof(m, id, {
      openings: [
        { id: 'hip', at: [200, 200], width: 1200, length: 1200 },
        { id: 'out', at: [-3000, -3000], width: 600, length: 600 },
      ],
    });
    const res = solved(m, id);
    expect(res.openings).toEqual([]);
    expect(res.misfitOpenings).toEqual(['hip', 'out']);
  });

  it('moves the downpipes and skylights with the roof', () => {
    const { m, id } = hipRoof();
    patchRoof(m, id, {
      downpipes: [{ id: 'dp', at: [0, -450] }],
      openings: [{ id: 'sk', at: [5000, 1200], width: 780, length: 980 }],
    });
    const moved = roofMovedBy(m.roofs![id], [1000, 2000]);
    expect(moved.downpipes![0].at).toEqual([1000, 1550]);
    expect(moved.openings![0].at).toEqual([6000, 3200]);
    m.roofs![id] = moved;
    expect(solved(m, id).openings).toHaveLength(1);
  });
});

describe('save format (v90)', () => {
  it('round-trips the parts and drops malformed ones on load', () => {
    const { m, id } = hipRoof();
    patchRoof(m, id, {
      fascia: { depth: 200, thickness: 25 },
      gutter: { profile: 'half-round', size: 150, fall: 300 },
      soffit: { thickness: 9 },
      downpipes: [{ id: 'dp1', at: [0, -450], diameter: 100 }],
      openings: [{ id: 'sk', at: [5000, 1200], width: 780, length: 980, typeId: 'sp-1', values: { v: 3 } }],
    });
    const back = deserializeModel(serializeModel(m));
    expect(back.roofs![id]).toEqual(m.roofs![id]);
    const raw = JSON.parse(serializeModel(m));
    raw.roofs[id].gutter = { profile: 'ogee', size: 100 };
    raw.roofs[id].fascia = { depth: -1, thickness: 20 };
    raw.roofs[id].downpipes = [{ id: 'x', at: [0, 'a'] }, { id: 'y', at: [1, 2] }];
    raw.roofs[id].openings = [{ id: 'o', at: [1, 1], width: 0, length: 5 }];
    const cleaned = deserializeModel(JSON.stringify(raw)).roofs![id];
    expect(cleaned.gutter).toBeUndefined();
    expect(cleaned.fascia).toBeUndefined();
    expect(cleaned.downpipes).toEqual([{ id: 'y', at: [1, 2] }]);
    expect(cleaned.openings).toBeUndefined();
    expect(cleaned.soffit).toEqual({ thickness: 9 });
  });
});
