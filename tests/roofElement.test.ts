/**
 * Roof element, stage 2 (v83): the record, its save format and the load of a
 * v81 file, `resolveRoof` placing the plate at storey elevation + base offset,
 * the section jobs (one per plane piece), the plan cut's storey scope, the HLR
 * live ids, the building height, the floor-plan overhead outline and the 3D
 * parts.
 */
import { describe, expect, it } from 'vitest';
import {
  createRoof,
  deserializeModel,
  emptyModel,
  insertRoofDemo,
  isElementOnStorey,
  maxHeightAboveGroundMm,
  patchRoof,
  projectModelElevation,
  resolveRoof,
  roofPartMeshes,
  serializeModel,
  layeredElements,
  SCHEMA_VERSION,
  ROOF_DEMO_GABLE_EDGE,
  ROOF_DEMO_WALL_HEIGHT,
  type SceneModel,
} from '../src/core/index';
import type { Vec2 } from '../src/core/geometry/vec2';
import { gatherSectionJobs } from '../src/core/view/sectionScene';
import { hlrLiveIds } from '../src/render/projection/hlrCache';
import { roofOverheadOutlines } from '../src/core/roofs/roofPlan2d';
import { roofBodyKey, roofColor3d, roofParts3d, visibleRoofs3d } from '../src/render/scene3d/roofParts3d';

const DEG = Math.PI / 180;
const RECT: Vec2[] = [
  [0, 0],
  [10_000, 0],
  [10_000, 6_000],
  [0, 6_000],
];

/** A model with an upper storey at 3 000 and a 10 x 6 m hip roof on it, plate 2 700 above. */
const withRoof = (over: Partial<Parameters<typeof createRoof>[1]> = {}): { m: SceneModel; id: string } => {
  const m = emptyModel();
  m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_000 };
  const id = createRoof(m, { footprint: RECT, levelId: 'level-1', baseOffset: 2_700, pitch: 30 * DEG, overhang: 0, thickness: 200, ...over });
  return { m, id };
};

describe('roof record and save format (v83)', () => {
  it('bumped the schema to 83 (now 110: print settings)', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
  });

  it('empty models seed an empty roof table and roofs count as layered elements', () => {
    expect(emptyModel().roofs).toEqual({});
    const { m, id } = withRoof({ layerId: 'layer-x' });
    expect(layeredElements(m)).toContain(m.roofs![id]);
  });

  it('createRoof stores defaults and only gable flags that are set', () => {
    const m = emptyModel();
    const id = createRoof(m, { footprint: RECT, edges: [{}, { gable: true }, {}, {}] });
    const r = m.roofs![id];
    expect(r).toMatchObject({ name: 'Roof 1', baseOffset: 0, overhang: 450, thickness: 250 });
    expect(r.pitch).toBeCloseTo(22.5 * DEG, 12);
    expect(r.edges).toEqual([{}, { gable: true }]);
    expect(r.levelId).toBeUndefined();
    expect(r.solver).toBeUndefined();
    // The record owns its ring.
    expect(r.footprint).not.toBe(RECT);
  });

  it('round-trips through save and load, unknown keys included', () => {
    const { m, id } = withRoof({ edges: [{ gable: true }], vergeOverhang: 300, materialId: 'mat-default' });
    (m.roofs![id] as unknown as Record<string, unknown>).future = { keep: 1 };
    const back = deserializeModel(serializeModel(m));
    expect(back.roofs).toEqual(m.roofs);
    expect((back.roofs![id] as unknown as Record<string, unknown>).future).toEqual({ keep: 1 });
  });

  it('loads a v81 file (no roofs key) as an empty roof table at the current version', () => {
    const raw = JSON.parse(serializeModel(emptyModel())) as Record<string, unknown>;
    raw.version = 81;
    delete raw.roofs;
    const back = deserializeModel(JSON.stringify(raw));
    expect(back.roofs).toEqual({});
    expect(back.version).toBe(SCHEMA_VERSION);
  });

  it('patchRoof keeps a field on a bad value and removes cleared optional fields', () => {
    const { m, id } = withRoof({ materialId: 'mat-default', vergeOverhang: 200 });
    patchRoof(m, id, { pitch: Number.NaN, overhang: 300, materialId: undefined, vergeOverhang: 0, renovation: 'proposed' });
    const r = m.roofs![id];
    expect(r.pitch).toBeCloseTo(30 * DEG, 12);
    expect(r.overhang).toBe(300);
    expect(r.materialId).toBeUndefined();
    expect(r.vergeOverhang).toBeUndefined();
    expect(r.renovation).toBe('proposed');
  });
});

describe('resolveRoof', () => {
  it('places the plate at storey elevation + base offset', () => {
    const { m, id } = withRoof();
    const r = resolveRoof(m, m.roofs![id]);
    if (r.status !== 'solved') throw new Error(r.detail);
    const plate = 3_000 + 2_700;
    expect(r.eaveZ).toBeCloseTo(plate, 6);
    expect(r.ridgeZ).toBeCloseTo(plate + 3_000 * Math.tan(30 * DEG), 6);
    expect(r.heightAt([5_000, 3_000])).toBeCloseTo(r.ridgeZ, 6);
    // Four planes: a hip.
    expect(r.faces).toHaveLength(4);
  });

  it('follows the storey when its elevation changes (no cache across calls)', () => {
    const { m, id } = withRoof();
    const before = resolveRoof(m, m.roofs![id]);
    m.levels['level-1'].elevation = 3_500;
    const after = resolveRoof(m, m.roofs![id]);
    if (before.status !== 'solved' || after.status !== 'solved') throw new Error('unsolved');
    expect(after.ridgeZ - before.ridgeZ).toBeCloseTo(500, 6);
  });

  it('reads the pitch from a linked parameter in degrees', () => {
    const { m, id } = withRoof();
    m.parameters['p-pitch'] = { id: 'p-pitch', name: 'Pitch', value: 45 } as SceneModel['parameters'][string];
    m.roofs![id].pitchParameterId = 'p-pitch';
    const r = resolveRoof(m, m.roofs![id]);
    if (r.status !== 'solved') throw new Error(r.detail);
    expect(r.ridgeZ - r.eaveZ).toBeCloseTo(3_000, 6);
  });

  it('a roof on a missing storey stands on the ground level', () => {
    const { m, id } = withRoof();
    delete m.levels['level-1'];
    const r = resolveRoof(m, m.roofs![id]);
    if (r.status !== 'solved') throw new Error(r.detail);
    expect(r.eaveZ).toBeCloseTo(2_700, 6);
  });

  it('refuses with a reason, never throws', () => {
    const { m, id } = withRoof();
    m.roofs![id].footprint = [[0, 0], [5_000, 0], [6_000, 4_000], [0, 4_000]];
    // v92: no solver = rect-envelope, falling back to the skeleton for a splayed edge.
    expect(resolveRoof(m, m.roofs![id])).toMatchObject({ status: 'solved', solver: 'roof-skeleton-2d@1' });
    m.roofs![id].solver = 'rect-envelope@1';
    expect(resolveRoof(m, m.roofs![id])).toMatchObject({ status: 'unsolved', reason: 'not-orthogonal' });
    m.roofs![id].footprint = [[0, 0], [6_000, 0], [6_000, 4_000], [2_000, 4_000], [2_000, -2_000], [0, -2_000]];
    delete m.roofs![id].solver;
    expect(resolveRoof(m, m.roofs![id])).toMatchObject({ status: 'unsolved', reason: 'invalid-input' });
    m.roofs![id].footprint = RECT;
    m.roofs![id].solver = 'roof-skeleton-3d@1';
    expect(resolveRoof(m, m.roofs![id])).toMatchObject({ status: 'unsolved', reason: 'unknown-solver' });
    expect(roofPartMeshes(resolveRoof(m, m.roofs![id]))).toEqual([]);
  });
});

describe('roofs in sections, plan cut and HLR', () => {
  it('one section job per plane piece, id#i, in the material colour', () => {
    const { m, id } = withRoof({ materialId: 'mat-default' });
    const r = resolveRoof(m, m.roofs![id]);
    if (r.status !== 'solved') throw new Error(r.detail);
    const jobs = gatherSectionJobs(m).filter((j) => j.solidId.split('#')[0] === id);
    expect(jobs.map((j) => j.solidId)).toEqual(r.parts.map((_, i) => `${id}#${i}`));
    for (const j of jobs) {
      expect(j.meshes).toHaveLength(1);
      expect(j.color).toBe(m.materials['mat-default'].color);
    }
    // The top of the jobs reaches the ridge.
    let top = -Infinity;
    for (const j of jobs) for (let i = 2; i < j.meshes[0].positions.length; i += 3) top = Math.max(top, j.meshes[0].positions[i]);
    expect(top).toBeCloseTo(r.ridgeZ, 2);
  });

  it('a hidden layer and an unsolved roof give no jobs', () => {
    const { m, id } = withRoof({ layerId: 'layer-r' });
    expect(gatherSectionJobs(m, { 'layer-r': true }).some((j) => j.solidId.startsWith(id))).toBe(false);
    m.roofs![id].solver = 'nope';
    expect(gatherSectionJobs(m).some((j) => j.solidId.startsWith(id))).toBe(false);
  });

  it('is on its own storey for the plan cut, and its ids stay live in the HLR cache', () => {
    const { m, id } = withRoof();
    expect(isElementOnStorey(m, id, 'level-1')).toBe(true);
    expect(isElementOnStorey(m, id, 'level-0')).toBe(false);
    expect(hlrLiveIds(m).has(id)).toBe(true);
  });
});

describe('building height', () => {
  it('maxHeightAboveGroundMm reaches the ridge', () => {
    const { m, id } = withRoof();
    const r = resolveRoof(m, m.roofs![id]);
    if (r.status !== 'solved') throw new Error(r.detail);
    expect(maxHeightAboveGroundMm(m)).toBeCloseTo(r.ridgeZ, 3);
  });
});

describe('floor plan and 3D', () => {
  it('the eave outline shows dashed on the home storey only', () => {
    const { m, id } = withRoof({ overhang: 500 });
    const out = roofOverheadOutlines(m, 'level-1');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ roofId: id, solved: true });
    const xs = out[0].ring.map((p) => p[0]);
    expect(Math.min(...xs)).toBeCloseTo(-500, 6);
    expect(Math.max(...xs)).toBeCloseTo(10_500, 6);
    expect(roofOverheadOutlines(m, 'level-0')).toEqual([]);
    expect(roofOverheadOutlines(m, 'level-1', { hiddenElementIds: { [id]: true } })).toEqual([]);
    // Unsolved: the plate line instead.
    m.roofs![id].solver = 'nope';
    expect(roofOverheadOutlines(m, 'level-1')[0]).toMatchObject({ solved: false, ring: RECT });
  });

  it('3D draws one part per plane piece in the material colour, keyed on what the body depends on', () => {
    const { m, id } = withRoof({ materialId: 'mat-default' });
    const roof = m.roofs![id];
    expect(visibleRoofs3d(m, null, {})).toEqual([roof]);
    expect(visibleRoofs3d(m, null, {}).length).toBe(1);
    expect(roofParts3d(m, roof)).toHaveLength(4);
    expect(roofColor3d(m, roof)).toBe(m.materials['mat-default'].color);
    const k1 = roofBodyKey(m, roof);
    m.levels['level-1'].elevation = 3_100;
    expect(roofBodyKey(m, roof)).not.toBe(k1);
  });
});

describe('the roof demo', () => {
  it('an L-shaped house of six walls under a hip roof with one gable end', () => {
    const m = emptyModel();
    const { wallIds, roofId } = insertRoofDemo(m);
    expect(wallIds).toHaveLength(6);
    const roof = m.roofs![roofId];
    expect(roof.edges?.[ROOF_DEMO_GABLE_EDGE]?.gable).toBe(true);
    const r = resolveRoof(m, roof);
    if (r.status !== 'solved') throw new Error(`${r.reason}: ${r.detail}`);
    const kinds = new Set(r.lines.map((l) => l.kind));
    expect(kinds).toEqual(new Set(['eave', 'verge', 'ridge', 'hip', 'valley']));
    expect(r.eaveZ).toBeLessThan(ROOF_DEMO_WALL_HEIGHT);
    // Both wings are 6 m deep: the ridge stands half of that times tan(pitch) over the plate.
    expect(r.ridgeZ).toBeCloseTo(ROOF_DEMO_WALL_HEIGHT + 3_000 * Math.tan(roof.pitch), 6);
  });
});

describe('review fixes (PR #63)', () => {
  it('lineless elevations draw the roof: the demo reaches the ridge on both axes', () => {
    const m = emptyModel();
    const { roofId } = insertRoofDemo(m);
    const r = resolveRoof(m, m.roofs![roofId]);
    if (r.status !== 'solved') throw new Error(r.detail);
    for (const axis of ['x', 'y'] as const) {
      const segs = projectModelElevation(m, axis);
      const vs = segs.flatMap(([a, b]) => [a[1], b[1]]);
      expect(Math.max(...vs)).toBeCloseTo(r.ridgeZ, 2);
      expect(Math.min(...vs.filter((v) => v > 0))).toBeLessThan(ROOF_DEMO_WALL_HEIGHT); // the eave hangs below the wall top
    }
    // The filter applies to roofs as to every other element.
    const without = projectModelElevation(m, 'x', (id) => id !== roofId);
    expect(Math.max(...without.flatMap(([a, b]) => [a[1], b[1]]))).toBeCloseTo(ROOF_DEMO_WALL_HEIGHT, 6);
  });

  it('a roof whose storey is missing stands on the ground level everywhere: 3D, plan outline and plan cut', () => {
    const m = emptyModel();
    const { roofId } = insertRoofDemo(m);
    m.roofs![roofId].levelId = 'gone';
    expect(resolveRoof(m, m.roofs![roofId]).status).toBe('solved');
    expect(roofOverheadOutlines(m, 'level-0')).toHaveLength(1);
    expect(isElementOnStorey(m, roofId, 'level-0')).toBe(true);
  });

  it('createRoof and patchRoof refuse a storey id that does not exist', () => {
    const { m, id } = withRoof();
    expect(patchRoof(m, id, { levelId: 'gone' })).toBe(true);
    expect(m.roofs![id].levelId).toBe('level-1');
    patchRoof(m, id, { levelId: 'level-0' });
    expect(m.roofs![id].levelId).toBe('level-0');
    const other = createRoof(m, { footprint: RECT, levelId: 'gone' });
    expect(m.roofs![other].levelId).toBeUndefined();
  });

  it('loading drops a roof levelId that names no storey', () => {
    const { m, id } = withRoof();
    const raw = JSON.parse(serializeModel(m)) as { roofs: Record<string, { levelId?: string }> };
    raw.roofs[id].levelId = 'gone';
    const back = deserializeModel(JSON.stringify(raw));
    expect(back.roofs![id].levelId).toBeUndefined();
    expect(back.roofs![id].footprint).toEqual(RECT);
    // A valid storey id survives the load.
    expect(deserializeModel(serializeModel(m)).roofs![id].levelId).toBe('level-1');
  });
});
