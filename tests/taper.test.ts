import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  buildExtrusionMesh,
  extrudeOutline,
  extrudeTaperedOutline,
} from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';

const SQUARE: Vec2[] = [
  [0, 0],
  [1000, 0],
  [1000, 1000],
  [0, 1000],
];

/** XY points of every mesh vertex sitting at the given z. */
const ringAtZ = (positions: Float32Array, z: number): [number, number][] => {
  const out: [number, number][] = [];
  for (let i = 0; i < positions.length; i += 3) {
    if (Math.abs(positions[i + 2] - z) < 1e-6) out.push([positions[i], positions[i + 1]]);
  }
  return out;
};

describe('tapered extrusion (draft angle)', () => {
  it('reproduces the straight prism exactly when taperAngle is absent or 0', () => {
    const m = emptyModel();
    const outer = createPolygonProfile(m, SQUARE, 'Region');
    m.extrusions['ex'] = {
      id: 'ex',
      name: 'Solid',
      type: 'extrudeRegion',
      outerProfileId: outer,
      holeProfileIds: [],
      height: 500,
    };

    const prism = extrudeOutline(SQUARE, [], 0, 500)!;
    const absent = buildExtrusionMesh(m, m.extrusions['ex'])!;
    const zero = buildExtrusionMesh(m, { ...m.extrusions['ex'], taperAngle: 0 })!;

    expect([...absent.positions]).toEqual([...prism.positions]);
    expect([...absent.indices]).toEqual([...prism.indices]);
    expect([...zero.positions]).toEqual([...prism.positions]);
    expect([...zero.indices]).toEqual([...prism.indices]);
  });

  it('insets the top ring by height·tan(taper) on the outer profile', () => {
    // d = 500 · tan(atan(0.4)) = 200 → top square is [200,200]..[800,800].
    const mesh = extrudeTaperedOutline(SQUARE, [], 0, 500, Math.atan(0.4))!;
    expect(mesh).not.toBeNull();

    const top = ringAtZ(mesh.positions, 500);
    expect(top.length).toBeGreaterThan(0);
    for (const [x, y] of top) {
      expect(x).toBeGreaterThanOrEqual(200 - 1e-6);
      expect(x).toBeLessThanOrEqual(800 + 1e-6);
      expect(y).toBeGreaterThanOrEqual(200 - 1e-6);
      expect(y).toBeLessThanOrEqual(800 + 1e-6);
    }
    // Corners actually reach the inset bounds (miter of a square corner).
    expect(top.some(([x, y]) => Math.abs(x - 200) < 1e-6 && Math.abs(y - 200) < 1e-6)).toBe(true);
    expect(top.some(([x, y]) => Math.abs(x - 800) < 1e-6 && Math.abs(y - 800) < 1e-6)).toBe(true);
    // Bottom ring is untouched.
    const bottom = ringAtZ(mesh.positions, 0);
    expect(bottom.some(([x, y]) => x === 0 && y === 0)).toBe(true);
  });

  it('grows holes at the top (material erodes on both sides)', () => {
    const hole: Vec2[] = [
      [400, 400],
      [600, 400],
      [600, 600],
      [400, 600],
    ];
    // d = 500 · 0.1 = 50 → top hole [350,350]..[650,650].
    const mesh = extrudeTaperedOutline(SQUARE, [hole], 0, 500, Math.atan(0.1))!;
    expect(mesh).not.toBeNull();

    const top = ringAtZ(mesh.positions, 500);
    expect(top.some(([x, y]) => Math.abs(x - 350) < 1e-6 && Math.abs(y - 350) < 1e-6)).toBe(true);
    expect(top.some(([x, y]) => Math.abs(x - 650) < 1e-6 && Math.abs(y - 650) < 1e-6)).toBe(true);
  });

  it('flares outward for a negative taper', () => {
    // d = -200 → top square [-200,-200]..[1200,1200].
    const mesh = extrudeTaperedOutline(SQUARE, [], 0, 500, -Math.atan(0.4))!;
    const top = ringAtZ(mesh.positions, 500);
    expect(top.some(([x, y]) => Math.abs(x + 200) < 1e-6 && Math.abs(y + 200) < 1e-6)).toBe(true);
  });

  it('rejects an over-taper that collapses or flips the top ring', () => {
    // d = 500 ≥ half-width → the 1000-square's top ring degenerates.
    expect(extrudeTaperedOutline(SQUARE, [], 0, 500, Math.PI / 4)).toBeNull();
    // Negative taper shrinking a hole past its half-width flips the hole ring.
    const hole: Vec2[] = [
      [450, 450],
      [550, 450],
      [550, 550],
      [450, 550],
    ];
    expect(extrudeTaperedOutline(SQUARE, [hole], 0, 500, -Math.atan(0.3))).toBeNull();
  });

  it('feeds the taper through buildExtrusionMesh via Extrusion.taperAngle', () => {
    const m = emptyModel();
    const outer = createPolygonProfile(m, SQUARE, 'Region');
    m.extrusions['ex'] = {
      id: 'ex',
      name: 'Solid',
      type: 'extrudeRegion',
      outerProfileId: outer,
      holeProfileIds: [],
      height: 500,
      taperAngle: Math.atan(0.4),
    };
    const mesh = buildExtrusionMesh(m, m.extrusions['ex'])!;
    expect(mesh).not.toBeNull();
    const top = ringAtZ(mesh.positions, 500);
    expect(top.some(([x, y]) => Math.abs(x - 200) < 1e-6 && Math.abs(y - 200) < 1e-6)).toBe(true);
  });
});
