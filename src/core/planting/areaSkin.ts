/**
 * The ground skin of a planting area in 3D: the slabs or the terrain below it,
 * cut to its outline. Parts with nothing under them lie flat at the storey, and
 * so does the whole of an area that stands on its storey.
 * Derived on read, so an edit of what is below moves the skin with it.
 *
 * The outlines of the area, the slabs and the terrains may cross one another in
 * any way, so the area is first divided into regions that have one thing below
 * them each. The triangles of a surface are then cut to one region at a time,
 * whose own outlines never cross.
 */
import type { PlantingArea, SceneModel, Terrain } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { Vec3 } from '../geometry/vec3';
import type { MultiPoly, PolyWithHoles } from '../geometry/polyTypes';
import type { MeshData } from '../mesh/extrude';
import { polyBool } from '../blocks/polygon-boolean-2d';
import { triangulateFlat } from '../blocks/polygon-triangulation-2d';
import { booleanTargetIds } from '../boolean/display2d';
import { pointInPolygon } from '../geometry/pointInPolygon';
import { polygonArea } from '../geometry/polygon';
import { terrainCutSurfaces } from '../terrain/cutSurfaces';
import { clipTrianglesToRegions, terrainBaseTriangles } from '../terrain/triangulate';
import { boxOf, boxesMeet, type Box } from './floors';
import { COVER, areaGround, groundReader, plantLevelZ, terrainRank, type GroundReader } from './ground';

type Tri = [Vec3, Vec3, Vec3];

/** The skin lies this far over the ground (mm). */
export const SKIN_LIFT = 6;

const planArea2 = ([a, b, c]: Tri): number => (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);

/** The surface triangles of a terrain as drawn: cut by the solids that cut it, the steep faces of the cut left out. */
const surfaceTriangles = (model: SceneModel, t: Terrain, cut: boolean): Tri[] => {
  const surfaces = cut ? terrainCutSurfaces(model, t) : null;
  if (!surfaces) return terrainBaseTriangles(t);
  const out: Tri[] = [];
  for (const s of surfaces) {
    const at = (i: number): Vec3 => [s.positions[i * 3], s.positions[i * 3 + 1], s.positions[i * 3 + 2]];
    for (let i = 0; i + 2 < s.indices.length; i += 3) {
      const tri: Tri = [at(s.indices[i]), at(s.indices[i + 1]), at(s.indices[i + 2])];
      if (planArea2(tri) > 1) out.push(tri); // seen from above
    }
  }
  return out;
};

/** A region at one height as triangles, facing up. */
const flatTriangles = (region: MultiPoly, z: number): Tri[] =>
  region.flatMap(({ outer, holes }) => {
    const points = [outer, ...holes].flat();
    const starts: number[] = [];
    let at = outer.length;
    for (const h of holes) {
      starts.push(at);
      at += h.length;
    }
    const indices = triangulateFlat(points.flat(), starts);
    const corner = (i: number): Vec3 => [points[indices[i]][0], points[indices[i]][1], z];
    return Array.from({ length: indices.length / 3 }, (_, k): Tri => {
      const tri: Tri = [corner(k * 3), corner(k * 3 + 1), corner(k * 3 + 2)];
      return planArea2(tri) < 0 ? [tri[0], tri[2], tri[1]] : tri;
    });
  });

/** Pieces smaller than this are what rounding leaves where outlines run along one another (mm2). */
const SLIVER = 1;
const solid = (region: MultiPoly): MultiPoly => region.filter((p) => polygonArea(p.outer) > SLIVER);

/** `region` divided by another: the part within it, and the rest. */
const divide = (region: MultiPoly, by: MultiPoly): [inside: MultiPoly, outside: MultiPoly] => {
  const inside = polyBool('intersection', region, by);
  const outside = polyBool('difference', region, by);
  return inside.ok && outside.ok ? [solid(inside.value), solid(outside.value)] : [[], region];
};

const isInside = (region: MultiPoly, x: number, y: number): boolean =>
  region.some((p) => pointInPolygon([x, y], p.outer) && !p.holes.some((h) => pointInPolygon([x, y], h)));

/** Triangles cut to a region. */
const cutTo = (region: MultiPoly, tris: readonly Tri[]): Tri[] => {
  const rings = region.flatMap((p) => [p.outer, ...p.holes]);
  const regions = Object.fromEntries(rings.map((outline, i) => [`r${i}`, { id: `r${i}`, outline, materialId: '' }]));
  const { positions: p } = clipTrianglesToRegions(tris, { regions });
  const out: Tri[] = [];
  for (let i = 0; i + 8 < p.length; i += 9) {
    if (!isInside(region, (p[i] + p[i + 3] + p[i + 6]) / 3, (p[i + 1] + p[i + 4] + p[i + 7]) / 3)) continue;
    out.push([[p[i], p[i + 1], p[i + 2]], [p[i + 3], p[i + 4], p[i + 5]], [p[i + 6], p[i + 7], p[i + 8]]]);
  }
  return out;
};

/** A triangle divided at a height: what lies above it, and what does not. */
const divideAt = (tri: Tri, z: number): [above: Tri[], below: Tri[]] => {
  if (tri.every((p) => p[2] > z)) return [[tri], []];
  if (tri.every((p) => p[2] <= z)) return [[], [tri]];
  const above: Vec3[] = [];
  const below: Vec3[] = [];
  tri.forEach((p, i) => {
    const q = tri[(i + 1) % 3];
    (p[2] > z ? above : below).push(p);
    if (p[2] > z === q[2] > z) return;
    const t = (z - p[2]) / (q[2] - p[2]);
    const on: Vec3 = [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]), z];
    above.push(on);
    below.push(on);
  });
  const fan = (ring: Vec3[]): Tri[] => ring.slice(2).map((p, i): Tri => [ring[0], ring[i + 1], p]).filter((t) => Math.abs(planArea2(t)) > 1e-3);
  return [fan(above), fan(below)];
};

interface Surface {
  rank: number;
  region: MultiPoly;
  tris: () => Tri[];
}

/** The terrains that reach into a box. */
const terrainsIn = (model: SceneModel, box: Box): Surface[] => {
  const flat2 = (ring: readonly (readonly number[])[]): Vec2[] => ring.map((p): Vec2 => [p[0], p[1]]);
  const targets = Object.keys(model.solidOps).length > 0 ? booleanTargetIds(model) : new Set<string>();
  return Object.values(model.terrains)
    .filter((t) => t.boundary.length >= 3 && boxesMeet(box, boxOf(flat2(t.boundary))))
    .map((t) => {
      let tris: Tri[] | null = null;
      return {
        rank: terrainRank(t),
        region: [{ outer: flat2(t.boundary), holes: (t.holes ?? []).map(flat2) }],
        tris: () => (tris ??= surfaceTriangles(model, t, targets.has(t.id)).filter((tri) => boxesMeet(box, boxOf(tri as unknown as Vec2[])))),
      };
    });
};

/** The skin of `area` on the ground `reader` reads. Null when it draws none. */
export const plantingSkinMesh = (model: SceneModel, area: PlantingArea, terrain: GroundReader = groundReader(model)): MeshData | null => {
  if (area.ground === 'none' || area.boundary.length < 3) return null;
  const reader = areaGround(area, terrain);
  const box = boxOf(area.boundary);
  const level = plantLevelZ(model, area.levelId);
  const { slabs } = reader;
  const heights = slabs ? slabs.terrain : reader;
  const terrains = heights.parts.length > 0 ? terrainsIn(model, box) : [];

  const out: number[] = [];
  const put = (tris: readonly Tri[], at?: number): void => {
    for (const tri of tris) for (const p of tri) out.push(p[0], p[1], (at ?? p[2]) + SKIN_LIFT);
  };
  /** Lays a region flat at `z`, but on the terrain wherever that lies above `cover`. */
  const lay = (region: MultiPoly, z: number, cover: number): void => {
    let parts: { region: MultiPoly; on: Surface[] }[] = [{ region, on: [] }];
    for (const t of terrains) {
      parts = parts.flatMap((part) => {
        const [inside, outside] = divide(part.region, t.region);
        return [{ region: inside, on: [...part.on, t] }, { region: outside, on: part.on }].filter((p) => p.region.length > 0);
      });
    }
    for (const part of parts) {
      const rank = Math.max(...part.on.map((t) => t.rank));
      const ground = part.on.filter((t) => t.rank === rank && t.tris().length > 0);
      if (!ground.some((t) => t.tris().some((tri) => tri.some((p) => p[2] > cover)))) {
        put(flatTriangles(part.region, z));
        continue;
      }
      for (const { tris } of ground) {
        const split = tris().map((tri) => divideAt(tri, cover));
        // Where terrains of one rank overlap, only the one the plants stand on carries the skin.
        const carried = (list: Tri[]): Tri[] =>
          cutTo(part.region, list).filter(([a, b, c]) => {
            const mid = (a[2] + b[2] + c[2]) / 3;
            return Math.abs((heights((a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3) ?? mid) - mid) < 5;
          });
        put(carried(split.flatMap(([above]) => above)));
        put(carried(split.flatMap(([, below]) => below)), z);
      }
    }
  };

  const whole: PolyWithHoles = { outer: area.boundary, holes: area.holes ?? [] };
  if (!slabs) lay([whole], level, -Infinity);
  else {
    // The highest top takes its part first, the next what that left, and the storey the rest.
    let open: MultiPoly = [whole];
    for (const top of slabs.tops) {
      if (!boxesMeet(box, top.box)) continue;
      const [on, rest] = divide(open, [top]);
      if (on.length > 0) lay(on, top.z, top.z + COVER);
      open = rest;
      if (open.length === 0) break;
    }
    put(flatTriangles(open, level));
  }
  if (out.length === 0) return null;
  return { positions: Float32Array.from(out), indices: Uint32Array.from({ length: out.length / 3 }, (_, i) => i) };
};

const memo = new WeakMap<PlantingArea, { parts: readonly object[]; z: number; mesh: MeshData | null }>();

/** The skin of a committed area, kept until the area or the ground below changes. */
export const plantingSkin = (model: SceneModel, area: PlantingArea, terrain: GroundReader = groundReader(model)): MeshData | null => {
  const reader = areaGround(area, terrain);
  const z = plantLevelZ(model, area.levelId);
  const hit = memo.get(area);
  if (hit && hit.z === z && hit.parts.length === reader.parts.length && hit.parts.every((p, i) => p === reader.parts[i])) return hit.mesh;
  const mesh = plantingSkinMesh(model, area, reader);
  memo.set(area, { parts: reader.parts, z, mesh });
  return mesh;
};
