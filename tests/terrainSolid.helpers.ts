/**
 * Shared fixtures for the terrain-as-solid-operand tests (terrainSolid,
 * booleanGeometry, booleanUpDown, terrainSolidCache).
 */
import { createPolygonProfile, type MeshData, type SceneModel, type Terrain, type Id } from '../src/core/index';

type V3 = [number, number, number];
type Pt = [number, number];

/** A terrain record (no model), square boundary `size` mm at elevation z(x, y). */
export const squareTerrain = (
  id: Id,
  size: number,
  z: (x: number, y: number) => number = () => 0,
  extra: Partial<Terrain> = {},
  origin: Pt = [0, 0],
): Terrain => {
  const [ox, oy] = origin;
  const corner = (x: number, y: number): V3 => [ox + x, oy + y, z(ox + x, oy + y)];
  return {
    id,
    name: id,
    boundary: [corner(0, 0), corner(size, 0), corner(size, size), corner(0, size)],
    points: {},
    contours: {},
    regions: {},
    ...extra,
  };
};

/** A hole ring (CCW) at plan rectangle [x0,y0]-[x1,y1], rim Z from z(x, y). */
export const holeRing = (x0: number, y0: number, x1: number, y1: number, z: (x: number, y: number) => number = () => 0): V3[] => [
  [x0, y0, z(x0, y0)],
  [x1, y0, z(x1, y0)],
  [x1, y1, z(x1, y1)],
  [x0, y1, z(x0, y1)],
];

let idn = 0;
/** Add a rectangular block extrusion from `base` to `base + height` and return its id. */
export const addBlock = (m: SceneModel, footprint: Pt[], height: number, base = 0): Id => {
  const pid = createPolygonProfile(m, footprint, `p_${idn}`);
  const id = `blk_${idn++}`;
  m.extrusions[id] = { id, name: id, type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height, ...(base ? { baseOffset: base } : {}) };
  return id;
};

export const rect = (w: number, d: number, x = 0, y = 0): Pt[] => [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];

/** Signed enclosed volume (positive for an outward-oriented closed mesh). */
export const signedVolume = (md: MeshData): number => {
  const p = md.positions;
  const idx = md.indices;
  let v = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    v +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
};

/** The integral of (z - ref) over a surface mesh's plan area (exact for a TIN). */
export const integralAbove = (tin: MeshData, ref: number): number => {
  const p = tin.positions;
  const idx = tin.indices;
  let s = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const area = Math.abs((p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[c] - p[a]) * (p[b + 1] - p[a + 1])) / 2;
    s += area * ((p[a + 2] + p[b + 2] + p[c + 2]) / 3 - ref);
  }
  return s;
};
