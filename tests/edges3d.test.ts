/**
 * 3D Styles — crease-edge extraction + creased shading (the headline "sharp
 * edges outlined, smooth surfaces stay smooth" requirement), tested headless on
 * real core mesh data (`buildExtrusionMesh`), no browser/canvas needed.
 */
import { describe, expect, it } from 'vitest';
import { emptyModel, createPolygonProfile, buildExtrusionMesh, type MeshData, type SceneModel } from '../src/core/index';
import { buildEdgePoints, buildSolidGeometry } from '../src/render/scene3d/solidBody';

const extrusionMesh = (m: SceneModel, points: [number, number][], height: number): MeshData => {
  const outer = createPolygonProfile(m, points, 'Region');
  m.extrusions['ex'] = {
    id: 'ex',
    name: 'Solid',
    type: 'extrudeRegion',
    outerProfileId: outer,
    holeProfileIds: [],
    height,
  };
  return buildExtrusionMesh(m, m.extrusions['ex'])!;
};

const box = (): MeshData =>
  extrusionMesh(
    emptyModel(),
    [
      [0, 0],
      [1000, 0],
      [1000, 1000],
      [0, 1000],
    ],
    500,
  );

/** Regular n-gon prism approximating a cylinder (adjacent side dihedral = 360/n °). */
const prism = (n: number): MeshData => {
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push([Math.cos(a) * 500, Math.sin(a) * 500]);
  }
  return extrusionMesh(emptyModel(), pts, 1000);
};

/** Count extracted segments that run vertically (same XY at both ends). */
const verticalSegments = (pts: [number, number, number][]): number => {
  let count = 0;
  for (let i = 0; i < pts.length; i += 2) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    if (Math.abs(ax - bx) < 1e-6 && Math.abs(ay - by) < 1e-6) count++;
  }
  return count;
};

describe('buildEdgePoints (crease-edge extraction)', () => {
  it('outlines exactly the 12 edges of a box at 35°', () => {
    const pts = buildEdgePoints(box(), 35);
    expect(pts.length).toBe(24); // 12 segments × 2 endpoints
  });

  it('draws no vertical seams on a near-cylinder at 35°, all of them at 1°', () => {
    const n = 32; // side dihedral 360/32 = 11.25° — smooth at 35°, sharp at 1°
    const smooth = buildEdgePoints(prism(n), 35);
    expect(verticalSegments(smooth)).toBe(0);
    // Top + bottom rims (2 × n segments) are still sharp against the caps.
    expect(smooth.length).toBe(2 * n * 2);

    const faceted = buildEdgePoints(prism(n), 1);
    expect(verticalSegments(faceted)).toBe(n);
  });
});

describe('buildSolidGeometry (creased shading)', () => {
  it('gives a box hard axis-aligned normals at 35° (no smoothed corners)', () => {
    const geom = buildSolidGeometry(box(), 35);
    const normal = geom.getAttribute('normal');
    expect(normal.count).toBeGreaterThan(0);
    for (let i = 0; i < normal.count; i++) {
      const n = [normal.getX(i), normal.getY(i), normal.getZ(i)];
      // Every normal points straight along one axis — a blended corner normal
      // (the old computeVertexNormals artifact) would have 2-3 nonzero parts.
      const nonZero = n.filter((c) => Math.abs(c) > 1e-4);
      expect(nonZero.length).toBe(1);
      expect(Math.abs(nonZero[0])).toBeCloseTo(1);
    }
  });

  it('keeps a near-cylinder wall smooth at 35° (shared rounded normals)', () => {
    const geom = buildSolidGeometry(prism(32), 35);
    const normal = geom.getAttribute('normal');
    // Smooth side shading = some normals are blends (≥2 nonzero components in
    // XY, since side faces differ only in XY direction).
    let blended = 0;
    for (let i = 0; i < normal.count; i++) {
      const x = Math.abs(normal.getX(i));
      const y = Math.abs(normal.getY(i));
      if (x > 1e-4 && y > 1e-4) blended++;
    }
    expect(blended).toBeGreaterThan(0);
  });
});
