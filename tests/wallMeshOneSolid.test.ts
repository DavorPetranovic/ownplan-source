/**
 * A wall with openings is one closed solid (Dev Note a50dc1c7, 2026-11-16:
 * "Wall boxes should not be a permanent solution"). Until then it was a set of
 * prisms that touched on the jamb planes. Checked here on the mesh itself:
 * every edge is shared by exactly two triangles (closed, no face inside the
 * wall, no T-junction), and the volume is the wall's minus the openings'.
 */
import { describe, it, expect } from 'vitest';
import { emptyModel, createWall, createOpening, buildWallMesh, type MeshData } from '../src/core/index';
import type { HostedOpeningSpec } from '../src/core/wall/openings';

type Model = ReturnType<typeof emptyModel>;
type Hole = Omit<HostedOpeningSpec, 'wallId' | 'segIndex'>;

/** A straight wall along +X: 6000 long, 200 thick, 2700 high. */
const wallWith = (holes: Hole[]): { m: Model; mesh: MeshData } => {
  const m = emptyModel();
  const wallId = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
  m.walls[wallId].height = 2700;
  for (const h of holes) expect(createOpening(m, { wallId, segIndex: 0, ...h })).not.toBeNull();
  return { m, mesh: buildWallMesh(m, wallId)! };
};

const key = (mesh: MeshData, i: number): string =>
  `${Math.round(mesh.positions[i * 3] * 100)},${Math.round(mesh.positions[i * 3 + 1] * 100)},${Math.round(mesh.positions[i * 3 + 2] * 100)}`;

/** How many undirected edges are NOT shared by exactly two triangles, with opposite directions (welded by position). */
const openEdges = (mesh: MeshData): number => {
  const count = new Map<string, number>();
  for (let t = 0; t < mesh.indices.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = key(mesh, mesh.indices[t + e]);
      const b = key(mesh, mesh.indices[t + ((e + 1) % 3)]);
      if (a === b) continue;
      // +1 one way, -1 the other: a closed, consistently wound surface sums to 0 with two uses.
      const [k, sign] = a < b ? [`${a}|${b}`, 1] : [`${b}|${a}`, -1];
      count.set(k, (count.get(k) ?? 0) + sign + 1000);
    }
  }
  let bad = 0;
  for (const v of count.values()) if (v !== 2000) bad++;
  return bad;
};

/** Signed volume (mm3) by the divergence theorem; positive for outward-facing triangles. */
const volume = (mesh: MeshData): number => {
  const p = mesh.positions;
  let v = 0;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [mesh.indices[t] * 3, mesh.indices[t + 1] * 3, mesh.indices[t + 2] * 3];
    v +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
};

const BOX = 6000 * 200 * 2700;

describe('a wall with openings is one closed solid', () => {
  const cases: { name: string; holes: Hole[]; removed: number }[] = [
    {
      name: 'a window',
      holes: [{ distance: 2000, width: 1000, kind: 'window', sillHeight: 900, headHeight: 2100 }],
      removed: 1000 * 200 * 1200,
    },
    { name: 'a full-height door', holes: [{ distance: 2000, width: 900, kind: 'door' }], removed: 900 * 200 * 2700 },
    {
      name: 'a door with a head',
      holes: [{ distance: 2000, width: 900, kind: 'door', headHeight: 2100 }],
      removed: 900 * 200 * 2100,
    },
    {
      name: 'a window with no head (open to the top)',
      holes: [{ distance: 2000, width: 1000, kind: 'window', sillHeight: 900 }],
      removed: 1000 * 200 * 1800,
    },
    {
      name: 'a door and two windows at different heights',
      holes: [
        { distance: 500, width: 900, kind: 'door', headHeight: 2040 },
        { distance: 2000, width: 1200, kind: 'window', sillHeight: 900, headHeight: 2100 },
        { distance: 4000, width: 600, kind: 'window', sillHeight: 1500, headHeight: 2400 },
      ],
      removed: 900 * 200 * 2040 + 1200 * 200 * 1200 + 600 * 200 * 900,
    },
    {
      name: 'two windows that share a jamb',
      holes: [
        { distance: 2000, width: 1000, kind: 'window', sillHeight: 900, headHeight: 2100 },
        { distance: 3000, width: 800, kind: 'window', sillHeight: 600, headHeight: 2100 },
      ],
      removed: 1000 * 200 * 1200 + 800 * 200 * 1500,
    },
    {
      name: 'an opening at the very start of the run',
      holes: [{ distance: 0, width: 900, kind: 'door', headHeight: 2100 }],
      removed: 900 * 200 * 2100,
    },
  ];

  for (const c of cases) {
    it(`${c.name}: closed, and the volume is the wall less the opening`, () => {
      const { mesh } = wallWith(c.holes);
      expect(openEdges(mesh)).toBe(0);
      expect(volume(mesh)).toBeCloseTo(BOX - c.removed, -3);
    });
  }

  it('a plain wall is unchanged: the same closed box', () => {
    const { mesh } = wallWith([]);
    expect(openEdges(mesh)).toBe(0);
    expect(volume(mesh)).toBeCloseTo(BOX, -3);
  });

  it('a mitred corner wall with a window stays closed', () => {
    const m = emptyModel();
    const a = createWall(m, [[0, 0], [5000, 0]], 'A', { thickness: 200 });
    const b = createWall(m, [[5000, 0], [5000, 4000]], 'B', { thickness: 200 });
    m.walls[a].chainId = a;
    m.walls[b].chainId = a;
    createOpening(m, { wallId: a, segIndex: 0, distance: 3600, width: 1200, kind: 'window', sillHeight: 900, headHeight: 2100 });
    createOpening(m, { wallId: b, segIndex: 0, distance: 300, width: 900, kind: 'door', headHeight: 2100 });
    for (const id of [a, b]) {
      const mesh = buildWallMesh(m, id)!;
      expect(openEdges(mesh)).toBe(0);
      expect(volume(mesh)).toBeGreaterThan(0);
    }
  });
});
