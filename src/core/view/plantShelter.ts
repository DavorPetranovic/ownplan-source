/**
 * Which plants near a section plane stand indoors (or under an eave): what is
 * built lies over the plant's own foot, and nothing built stands between the
 * plant and the plane (an imported model is furniture as often as a building,
 * so it does not count there). A tree outside the front wall has that wall between.
 * Pure: plan mm, no three.js.
 */
import type { Id, Plant, SceneModel } from '../types';
import type { MeshData } from '../mesh/extrude';
import { planeH, planeW, type SectionPlane } from '../geometry/meshSection';
import { plantZ, type groundReader } from '../planting/ground';
import { meshBox, type MeshBox } from './siteJobs';

type Vec3 = [number, number, number];

/** What stands between is looked for half way up the plant, and no higher than this (mm). */
const LOOK_HEIGHT = 1000;
/** Far over any building (mm): where the look upwards ends. */
const SKY = 1e7;

/** Whether the segment a→b goes through a triangle of the mesh. */
const meets = ({ positions: p, indices: ix }: MeshData, a: Vec3, b: Vec3): boolean => {
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const cross = (u: Vec3, v: Vec3): Vec3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const dot = (u: Vec3, v: Vec3): number => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  for (let t = 0; t < ix.length; t += 3) {
    const [i, j, k] = [ix[t] * 3, ix[t + 1] * 3, ix[t + 2] * 3];
    const e1: Vec3 = [p[j] - p[i], p[j + 1] - p[i + 1], p[j + 2] - p[i + 2]];
    const e2: Vec3 = [p[k] - p[i], p[k + 1] - p[i + 1], p[k + 2] - p[i + 2]];
    const q = cross(d, e2);
    const det = dot(e1, q);
    if (Math.abs(det) < 1e-9) continue;
    const s: Vec3 = [a[0] - p[i], a[1] - p[i + 1], a[2] - p[i + 2]];
    const u = dot(s, q) / det;
    if (u < 0 || u > 1) continue;
    const r = cross(s, e1);
    const v = dot(d, r) / det;
    if (v < 0 || u + v > 1) continue;
    const at = dot(e2, r) / det;
    if (at >= 0 && at <= 1) return true;
  }
  return false;
};

/** The box of a mesh and the segment a→b share a point. */
const near = (box: MeshBox, a: Vec3, b: Vec3): boolean =>
  Math.min(a[0], b[0]) <= box[2] && Math.max(a[0], b[0]) >= box[0] && Math.min(a[1], b[1]) <= box[3] && Math.max(a[1], b[1]) >= box[1] && Math.min(a[2], b[2]) <= box[4] && Math.max(a[2], b[2]) >= box[5];

/**
 * The ids of the plants whose crown reaches the plane and that stand indoors.
 * `cuts` are the filled regions the plane cuts: a roof or floor counts only
 * where the plane cuts one over the plant. `jobs` is all that is drawn.
 */
export const shelteredPlants = (
  m: SceneModel,
  plants: readonly Plant[],
  plane: SectionPlane,
  cuts: readonly { box: readonly number[] }[],
  jobs: readonly { solidId: string; meshes: readonly MeshData[] }[],
  reader: ReturnType<typeof groundReader>,
): Set<Id> => {
  const out = new Set<Id>();
  let over: MeshData[] | null = null;
  let between: MeshData[] = [];
  for (const p of plants) {
    const [x, y] = p.position;
    const w = planeW(plane, x, y);
    if (Math.abs(w) >= p.spread / 2) continue;
    const h = planeH(plane, x, y);
    const z = plantZ(m, p, reader);
    if (!cuts.some(({ box }) => box[0] <= h && box[2] >= h && box[3] > z + 1)) continue;
    if (!over) {
      const built = jobs.filter((j) => !m.terrains[j.solidId]);
      over = built.flatMap((j) => j.meshes);
      between = built.filter((j) => !m.importedModels?.[j.solidId]).flatMap((j) => j.meshes);
    }
    const hit = (list: readonly MeshData[], a: Vec3, b: Vec3): boolean => list.some((mesh) => near(meshBox(mesh), a, b) && meets(mesh, a, b));
    if (!hit(over, [x, y, z + 1], [x, y, z + SKY])) continue;
    const look = z + Math.min(LOOK_HEIGHT, p.height / 2);
    if (!hit(between, [x, y, look], [x - w * plane.n[0], y - w * plane.n[1], look])) out.add(p.id);
  }
  return out;
};
