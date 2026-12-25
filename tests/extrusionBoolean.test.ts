/**
 * Applying a 2D region boolean to a solid extrusion: the largest piece reshapes
 * the target in place (id + type-level props preserved), interior subtracts become
 * holes, cut-throughs spawn sibling solids, and links on dropped edges are pruned.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  applyRegionBoolean,
  profileVertices,
  polygonArea,
  type SceneModel,
  type Id,
  type Ring,
} from '@core/index';

type Pt = [number, number];
const rect = (x: number, y: number, w: number, h: number): Pt[] => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];

/** A 100×100 solid at the origin with distinctive type-level props to check preservation. */
const addSolid = (m: SceneModel): Id => {
  const pid = createPolygonProfile(m, rect(0, 0, 100, 100), 'Solid 1');
  const id = 'ex-target';
  m.extrusions[id] = {
    id,
    name: 'Solid 1',
    type: 'extrudeRegion',
    outerProfileId: pid,
    holeProfileIds: [],
    height: 4200,
    levelId: 'level-3',
    materialId: 'mat-brick',
    fillId: 'fill-solid',
  };
  return id;
};

const outerArea = (m: SceneModel, exId: Id): number =>
  polygonArea(profileVertices(m, m.extrusions[exId].outerProfileId));

describe('applyRegionBoolean — subtract', () => {
  it('reshapes the outline in place, preserving id + type-level props', () => {
    const m = emptyModel();
    const id = addSolid(m);
    const pid = m.extrusions[id].outerProfileId;
    const res = applyRegionBoolean(m, { kind: 'extrusion', id },'subtract', rect(80, 80, 40, 40) as Ring);

    expect(res.ok).toBe(true);
    expect(res.createdIds).toHaveLength(0);
    const ex = m.extrusions[id];
    expect(ex).toBeTruthy(); // same id
    expect(ex.outerProfileId).toBe(pid); // profile id reused
    expect(ex.height).toBe(4200);
    expect(ex.levelId).toBe('level-3');
    expect(ex.materialId).toBe('mat-brick');
    expect(ex.fillId).toBe('fill-solid');
    expect(ex.holeProfileIds).toHaveLength(0);
    expect(outerArea(m, id)).toBeCloseTo(10000 - 20 * 20, 6);
  });

  it('an interior subtract adds a hole (supersedes the hole tool)', () => {
    const m = emptyModel();
    const id = addSolid(m);
    const res = applyRegionBoolean(m, { kind: 'extrusion', id },'subtract', rect(40, 40, 20, 20) as Ring);

    expect(res.ok).toBe(true);
    const ex = m.extrusions[id];
    expect(ex.holeProfileIds).toHaveLength(1);
    expect(outerArea(m, id)).toBeCloseTo(10000, 6); // outer unchanged
    expect(polygonArea(profileVertices(m, ex.holeProfileIds[0]))).toBeCloseTo(400, 6);
  });

  it('a cut straight through spawns a sibling solid cloning the props', () => {
    const m = emptyModel();
    const id = addSolid(m);
    const res = applyRegionBoolean(m, { kind: 'extrusion', id },'subtract', rect(40, -10, 20, 120) as Ring);

    expect(res.ok).toBe(true);
    expect(res.createdIds).toHaveLength(1);
    const sib = m.extrusions[res.createdIds[0]];
    expect(sib.height).toBe(4200);
    expect(sib.levelId).toBe('level-3');
    expect(sib.outerProfileId).not.toBe(m.extrusions[id].outerProfileId);
    // Two 40×100 pieces.
    expect(outerArea(m, id)).toBeCloseTo(4000, 6);
    expect(polygonArea(profileVertices(m, sib.outerProfileId))).toBeCloseTo(4000, 6);
  });

  it('prunes a link anchored to a dropped edge', () => {
    const m = emptyModel();
    const id = addSolid(m);
    const oldEdge = m.profiles[m.extrusions[id].outerProfileId].edgeIds[0];
    m.links['l1'] = {
      id: 'l1',
      type: 'parallelOffset',
      referenceEdgeId: oldEdge,
      dependentEdgeId: 'some-other-edge',
      distance: 500,
      side: 'left',
    };
    applyRegionBoolean(m, { kind: 'extrusion', id },'subtract', rect(80, 80, 40, 40) as Ring);
    expect(m.links['l1']).toBeUndefined();
  });

  it('rejects a no-op subtract and leaves the model untouched', () => {
    const m = emptyModel();
    const id = addSolid(m);
    const before = outerArea(m, id);
    const res = applyRegionBoolean(m, { kind: 'extrusion', id },'subtract', rect(200, 200, 10, 10) as Ring);

    expect(res).toMatchObject({ ok: false, reason: 'noop' });
    expect(m.extrusions[id]).toBeTruthy();
    expect(outerArea(m, id)).toBeCloseTo(before, 6);
  });
});

describe('applyRegionBoolean — add', () => {
  it('merges an overlapping area into the outline', () => {
    const m = emptyModel();
    const id = addSolid(m);
    const res = applyRegionBoolean(m, { kind: 'extrusion', id },'add', rect(50, 50, 100, 100) as Ring);

    expect(res.ok).toBe(true);
    expect(res.createdIds).toHaveLength(0);
    expect(outerArea(m, id)).toBeCloseTo(17500, 6);
  });

  it('rejects a detached add (must overlap)', () => {
    const m = emptyModel();
    const id = addSolid(m);
    const res = applyRegionBoolean(m, { kind: 'extrusion', id },'add', rect(300, 300, 10, 10) as Ring);
    expect(res).toMatchObject({ ok: false, reason: 'disjoint' });
  });
});

describe('applyRegionBoolean — tilted extrusion (v59)', () => {
  it('refuses an otherwise-valid add/subtract, leaving the model untouched', () => {
    const m = emptyModel();
    const id = addSolid(m);
    m.extrusions[id].tilt = { pivot: [50, 50], pivotZ: 0, axisDir: [1, 0], angle: 0.3 };
    const before = outerArea(m, id);

    const add = applyRegionBoolean(m, { kind: 'extrusion', id }, 'add', rect(50, 50, 100, 100) as Ring);
    expect(add).toMatchObject({ ok: false, reason: 'tilted' });

    const sub = applyRegionBoolean(m, { kind: 'extrusion', id }, 'subtract', rect(80, 80, 40, 40) as Ring);
    expect(sub).toMatchObject({ ok: false, reason: 'tilted' });

    expect(outerArea(m, id)).toBeCloseTo(before, 6);
    expect(m.extrusions[id].holeProfileIds).toHaveLength(0);
  });
});
