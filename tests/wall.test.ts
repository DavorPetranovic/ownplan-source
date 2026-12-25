/**
 * First-class walls: the derived band geometry (offset polyline + outline), the
 * thickness/height resolution (parameter wins), the extruded solid, and schema
 * v18 persistence (older files default `walls: {}`; a wall round-trips).
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createWall,
  createPolygonProfile,
  wallThickness,
  wallHeight,
  baseZOfWall,
  baseZOfExtrusion,
  wallOutline,
  offsetPolyline,
  buildWallMesh,
  wallSnapCandidates,
  snapAmong,
  serializeModel,
  deserializeModel,
  DEFAULT_WALL_THICKNESS,
  LEVEL_0_ID,
} from '../src/core/index';

describe('offsetPolyline', () => {
  it('offsets a single segment perpendicular by the signed distance (left normal)', () => {
    const out = offsetPolyline([[0, 0], [1000, 0]], 100);
    expect(out).toEqual([[0, 100], [1000, 100]]); // left normal of +x is +y
  });

  it('miters an interior corner at the intersection of the offset support lines', () => {
    // An L: right then up. Offset by 100 on the left (inside of the L).
    const out = offsetPolyline([[0, 0], [1000, 0], [1000, 1000]], 100);
    expect(out[0]).toEqual([0, 100]);
    expect(out[1][0]).toBeCloseTo(900); // miter: y=100 line ∩ x=900 line
    expect(out[1][1]).toBeCloseTo(100);
    expect(out[2]).toEqual([900, 1000]); // free end: perpendicular offset only (butt cap)
  });

  it('miters the shared vertex of a closed loop so all corners are sharp (rectangle wall run)', () => {
    // A closed unit square (first === last). Offset inward by 100 on the left.
    const square: [number, number][] = [
      [0, 0],
      [1000, 0],
      [1000, 1000],
      [0, 1000],
      [0, 0],
    ];
    const out = offsetPolyline(square, 100);
    // The seam vertex (index 0 and 4) is mitered to the same inset corner — not
    // two divergent butt-cap points — so the band closes cleanly.
    expect(out[0]).toEqual(out[out.length - 1]);
    expect(out[0][0]).toBeCloseTo(100); // inset corner of the square, not a butt cap
    expect(out[0][1]).toBeCloseTo(100);
  });
});

describe('wallOutline', () => {
  it('a centred straight wall is a rectangle of width = thickness', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [1000, 0]], 'W', { thickness: 200 });
    const ring = wallOutline(m, m.walls[id]);
    expect(ring).toHaveLength(4); // 2 baseline pts → 2 per face
    const ys = ring.map((p) => p[1]);
    expect(Math.min(...ys)).toBeCloseTo(-100); // centred: ±t/2
    expect(Math.max(...ys)).toBeCloseTo(100);
  });

  it('left/right justification puts the body fully on one side of the baseline', () => {
    const m = emptyModel();
    const right = createWall(m, [[0, 0], [1000, 0]], 'R', { thickness: 200, justification: 'right' });
    const ys = wallOutline(m, m.walls[right]).map((p) => p[1]);
    // 'right' grows along the right normal (−y for a +x baseline): baseline is one face.
    expect(Math.max(...ys)).toBeCloseTo(0);
    expect(Math.min(...ys)).toBeCloseTo(-200);
  });
});

describe('wall thickness/height resolution', () => {
  it('a bound parameter overrides the fixed thickness', () => {
    const m = emptyModel();
    m.parameters['p'] = { id: 'p', name: 'Ext Wall', value: 350, unit: 'mm' };
    const id = createWall(m, [[0, 0], [1000, 0]], 'W', { thickness: 200, thicknessParameterId: 'p' });
    expect(wallThickness(m, m.walls[id])).toBe(350);
    m.parameters['p'].value = 110;
    expect(wallThickness(m, m.walls[id])).toBe(110); // edits the type → wall follows
  });

  it('height falls back to the owning level height when unset', () => {
    const m = emptyModel();
    m.levels['L1'] = { id: 'L1', name: 'L1', elevation: 3000 };
    m.levels[LEVEL_0_ID].height = 2700;
    const id = createWall(m, [[0, 0], [1000, 0]], 'W', {});
    expect(wallHeight(m, m.walls[id])).toBe(2700); // inherits level-0's storey height
    m.walls[id].height = 2400;
    expect(wallHeight(m, m.walls[id])).toBe(2400); // explicit wins
  });

  it('createWall defaults to a centred wall at the seeded thickness', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [1000, 0]], 'W');
    expect(m.walls[id].justification).toBe('center');
    expect(wallThickness(m, m.walls[id])).toBe(DEFAULT_WALL_THICKNESS);
  });
});

describe('wall solid', () => {
  it('extrudes a non-empty watertight-ish mesh from the band', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [1000, 0], [1000, 1000]], 'W', { thickness: 200 });
    const mesh = buildWallMesh(m, id);
    expect(mesh).not.toBeNull();
    expect(mesh!.positions.length).toBeGreaterThan(0);
    expect(mesh!.indices.length % 3).toBe(0); // whole triangles
  });

  it('a degenerate (single-point / zero-thickness) wall yields no mesh', () => {
    const m = emptyModel();
    const a = createWall(m, [[0, 0]] as [number, number][], 'A', { thickness: 200 });
    const b = createWall(m, [[0, 0], [1000, 0]], 'B', { thickness: 0 });
    expect(buildWallMesh(m, a)).toBeNull();
    expect(buildWallMesh(m, b)).toBeNull();
  });
});

describe('wall snap candidates', () => {
  it('gathers top-level model edges, wall baselines, face corners, and the origin', () => {
    const m = emptyModel();
    createWall(m, [[0, 0], [1000, 0]], 'A', { thickness: 200 }); // 1 baseline seg + 4 face segs
    createPolygonProfile(m, [[0, 0], [500, 0], [500, 500]], 'P'); // 3 top-level edges
    const cands = wallSnapCandidates(m);
    expect(cands).toHaveLength(3 /*edges*/ + 1 /*baseline*/ + 4 /*face*/ + 1 /*origin*/);
  });

  it('snaps to a wall baseline node', () => {
    const m = emptyModel();
    createWall(m, [[0, 0], [1000, 0]], 'A', { thickness: 200 });
    const snap = snapAmong(wallSnapCandidates(m), [1000, 10], 80);
    expect(snap?.point).toEqual([1000, 0]); // baseline endpoint wins (nearest)
  });

  it('snaps to a wall face/outline corner, not only the baseline', () => {
    const m = emptyModel();
    createWall(m, [[0, 0], [1000, 0]], 'A', { thickness: 200 }); // centred → face at y=±100
    const snap = snapAmong(wallSnapCandidates(m), [10, 95], 50);
    expect(snap?.point).toEqual([0, 100]); // the exterior face corner
  });

  it('includes the project origin as a snap target', () => {
    const m = emptyModel();
    createWall(m, [[2000, 2000], [3000, 2000]], 'A', {});
    const snap = snapAmong(wallSnapCandidates(m), [40, 0], 100);
    expect(snap?.point).toEqual([0, 0]);
  });
});

describe('base offset (bottom relative to the home storey)', () => {
  it('shifts a wall’s base Z by baseOffset, keeping height (extent)', () => {
    const m = emptyModel();
    m.levels['L1'] = { id: 'L1', name: 'L1', elevation: 3000 };
    const id = createWall(m, [[0, 0], [1000, 0]], 'W', { thickness: 200 });
    m.walls[id].levelId = 'L1';
    m.walls[id].height = 2700;
    m.walls[id].baseOffset = 500;
    expect(baseZOfWall(m, id)).toBe(3500); // storey 3000 + offset 500
    expect(wallHeight(m, m.walls[id])).toBe(2700); // extent unchanged → top at 6200
  });

  it('defaults to flush with the storey when absent', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [1000, 0]], 'W', { thickness: 200 });
    expect(baseZOfWall(m, id)).toBe(0);
  });

  it('shifts an extrusion’s base Z by baseOffset (level + offset)', () => {
    const m = emptyModel();
    m.extrusions['ex'] = {
      id: 'ex',
      name: 'S',
      type: 'extrudeRegion',
      outerProfileId: 'p',
      holeProfileIds: [],
      height: 3000,
      baseOffset: 250,
    };
    expect(baseZOfExtrusion(m, 'ex')).toBe(250); // level-0 (0) + 250
    m.levels['L1'] = { id: 'L1', name: 'L1', elevation: 3000 };
    m.extrusions['ex'].levelId = 'L1';
    expect(baseZOfExtrusion(m, 'ex')).toBe(3250);
  });

  it('round-trips a negative offset through serialize', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [1000, 0]], 'W', { thickness: 200 });
    m.walls[id].baseOffset = -300; // a downstand hanging below the storey
    expect(deserializeModel(serializeModel(m)).walls[id].baseOffset).toBe(-300);
  });
});

describe('persistence (v18)', () => {
  it('an older file with no walls collection defaults to empty', () => {
    const m = emptyModel();
    const raw = JSON.parse(serializeModel(m)) as Record<string, unknown>;
    delete raw.walls;
    raw.version = 17;
    const back = deserializeModel(JSON.stringify(raw));
    expect(back.walls).toEqual({});
  });

  it('a wall round-trips through serialize/deserialize', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [1000, 0], [1000, 1000]], 'W', {
      thickness: 250,
      justification: 'left',
    });
    const back = deserializeModel(serializeModel(m));
    // v77: a two-run wall loads as two walls (one per run), same properties.
    const w = back.walls[id];
    expect(w.baseline).toHaveLength(2);
    expect(w.thickness).toBe(250);
    expect(w.justification).toBe('left');
    const w2 = back.walls[`${id}.2`];
    expect(w2.baseline).toEqual([[1000, 0], [1000, 1000]]);
    expect(w2.thickness).toBe(250);
    expect(w2.chainId).toBe(w.chainId);
  });
});
