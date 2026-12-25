/**
 * P2-T7 — levels / storeys: base-Z extrusion, the assignment-based plan filter,
 * and the v5→v6 migration round-trip.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  makeId,
  buildExtrusionMesh,
  edgeIdsOnLevel,
  deserializeModel,
  serializeModel,
  LEVEL_0_ID,
  type SceneModel,
  type Id,
} from '../src/core/index';

const HEIGHT = 3000; // extrusion height for the test solids

/** Add a square extrusion to `m` on `levelId`, returning its id + edge ids. */
const addSolid = (m: SceneModel, levelId: Id | undefined, ox: number): { exId: Id; edges: Id[] } => {
  const pid = createPolygonProfile(m, [[ox, 0], [ox + 1000, 0], [ox + 1000, 1000], [ox, 1000]], 'P');
  const exId = makeId('extrusion');
  m.extrusions[exId] = {
    id: exId,
    name: 'S',
    type: 'extrudeRegion',
    outerProfileId: pid,
    holeProfileIds: [],
    height: HEIGHT,
    levelId,
  };
  return { exId, edges: m.profiles[pid].edgeIds };
};

const zRange = (positions: Float32Array): [number, number] => {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 2; i < positions.length; i += 3) {
    if (positions[i] < min) min = positions[i];
    if (positions[i] > max) max = positions[i];
  }
  return [min, max];
};

describe('levels (P2)', () => {
  it('base-Z: a solid on a level at 3000 extrudes from z=3000 (P2-T2)', () => {
    const m = emptyModel();
    m.levels['L1'] = { id: 'L1', name: 'Level 1', elevation: 3000 };
    const { exId } = addSolid(m, 'L1', 0);
    const mesh = buildExtrusionMesh(m, m.extrusions[exId])!;
    const [min, max] = zRange(mesh.positions);
    expect(min).toBeCloseTo(3000);
    expect(max).toBeCloseTo(3000 + HEIGHT);
  });

  it('a level-less solid stays at z=0 (pixel-identical to pre-levels)', () => {
    const m = emptyModel();
    const { exId } = addSolid(m, undefined, 0);
    const [min] = zRange(buildExtrusionMesh(m, m.extrusions[exId])!.positions);
    expect(min).toBeCloseTo(0);
  });

  it('assignment filter: edgeIdsOnLevel returns only that storey’s edges (P2-T5)', () => {
    const m = emptyModel();
    m.levels['L1'] = { id: 'L1', name: 'Level 1', elevation: 3000 };
    const ground = addSolid(m, LEVEL_0_ID, 0);
    const upper = addSolid(m, 'L1', 5000);

    const onGround = edgeIdsOnLevel(m, LEVEL_0_ID);
    const onL1 = edgeIdsOnLevel(m, 'L1');
    expect(ground.edges.every((id) => onGround.has(id))).toBe(true);
    expect(ground.edges.some((id) => onL1.has(id))).toBe(false);
    expect(upper.edges.every((id) => onL1.has(id))).toBe(true);
    expect(upper.edges.some((id) => onGround.has(id))).toBe(false);
  });

  it('migration: a v5 file (no levels) loads with a default level-0 and round-trips (P2-T3)', () => {
    // Hand-build a v5-shaped model JSON: every collection except `levels`.
    const v5 = {
      version: 5,
      edges: {},
      profiles: {},
      parameters: {},
      links: {},
      extrusions: {},
      groups: {},
      layers: {},
      references: {},
      terrains: {},
    };
    const loaded = deserializeModel(JSON.stringify(v5));
    expect(loaded.levels[LEVEL_0_ID]).toMatchObject({ name: 'Level 0', elevation: 0 });

    // Round-trip preserves levels.
    const round = deserializeModel(serializeModel(loaded));
    expect(round.levels).toEqual(loaded.levels);
  });
});
