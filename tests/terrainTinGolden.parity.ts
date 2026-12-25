/**
 * Fixtures + a content hash for the buildTerrainTin byte-identity guard
 * (tests/terrainParity.test.ts). The hashes pinned there were captured from the
 * code BEFORE the clip-loop extraction (terrain solid ops, 2026-11-11).
 */
import { terrainMesh, terrainSurfaces, type Terrain } from '../src/core/index';

const fnv = (): { mix: (v: number) => void; out: () => string } => {
  let h = 0x811c9dc5;
  return {
    mix: (v: number) => {
      for (let s = 0; s < 32; s += 8) {
        h ^= (v >>> s) & 0xff;
        h = Math.imul(h, 0x01000193);
      }
    },
    out: () => (h >>> 0).toString(16),
  };
};

/** Hash of terrainMesh + terrainSurfaces for one terrain (positions bit-exact). */
export const tinHash = (t: Terrain): string => {
  const h = fnv();
  const mesh = terrainMesh(t);
  if (!mesh) return 'null';
  const bits = new Uint32Array(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.length);
  for (const b of bits) h.mix(b);
  for (const i of mesh.indices) h.mix(i);
  for (const s of terrainSurfaces(t)) {
    for (const ch of `${s.regionId}|${s.materialId}`) h.mix(ch.charCodeAt(0));
    for (const i of s.indices) h.mix(i);
  }
  return h.out();
};

const base = (): Terrain => {
  return {
    id: 't',
    name: 'Site',
    boundary: [
      [0, 0, 0],
      [20000, 0, 400],
      [21000, 15000, 1200],
      [-1000, 16000, 800],
    ],
    points: {
      p1: { id: 'p1', position: [5000, 5000, 900] },
      p2: { id: 'p2', position: [14000, 9000, 1500] },
      p3: { id: 'p3', position: [9000, 12000, 300] },
    },
    contours: {
      c1: { id: 'c1', points: [[2000, 3000, 500], [10000, 6000, 500], [18000, 4000, 500]] },
      c2: { id: 'c2', points: [[3000, 10000, 1000], [12000, 12500, 1000], [19000, 11000, 1000]] },
    },
    regions: {},
  };
};

/** The guarded fixtures: plain, regions, regions + holes. */
export const parityFixtures = (): Record<string, Terrain> => {
  const plain = base();
  const regions = base();
  regions.materialId = 'mat-base';
  regions.regions = {
    r1: { id: 'r1', materialId: 'grass', outline: [[1000, 1000], [9000, 1500], [8000, 8000], [1500, 7000]] },
    r2: { id: 'r2', materialId: 'paving', outline: [[6000, 4000], [16000, 5000], [15000, 13000], [7000, 12000]] },
  };
  const holes = base();
  holes.regions = {
    r1: { id: 'r1', materialId: 'grass', outline: [[2000, 2000], [12000, 2500], [11000, 9000]] },
  };
  holes.holes = [[[15000, 6000, 700], [18000, 6500, 700], [17000, 9000, 700]]];
  return { plain, regions, holes };
};
