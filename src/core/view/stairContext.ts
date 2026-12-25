/**
 * Ghost context for the stair editor's section: the model around one stair, cut
 * along the stair's centre line and given in the stair frame (x up the flight
 * from the bottom riser face, z up from the home level). The editor draws it
 * grey behind the stair and snaps the connection handles to it
 * (stairGhostSnap.ts).
 *
 * Editor-only input: the stair builder, `StairSite` and `editor.scene` never
 * see the model. Whole cut outlines are kept (no clipping to the window), so no
 * false edge appears on the window border; the canvas clips when drawing and
 * the snap ignores points outside the window.
 *
 * Contents: extrusions (slabs, beams), walls, revolves, sweeps, lofts, terrain,
 * other stairs, group members and boolean-cut bodies (the stairwell edge).
 * Layer visibility is honoured. Imported models and renovation filtering are
 * not in the gatherer. Centre-line cut only: an edge skew to the flight is
 * given where the centre line meets it.
 *
 * Pure module: no three.js, no React. Cost: one mesh build per visible solid.
 */
import { type Id, type SceneModel } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { type MeshData } from '../mesh/extrude';
import { type SectionPlane, meshSectionCut, planeH, planeW } from '../geometry/meshSection';
import { stairSite } from '../stairs/resolve';
import { gatherSectionJobs } from './sectionScene';

/** A box in the stair's section frame (mm). */
export interface StairGhostBox {
  xMin: number;
  xMax: number;
  zMin: number;
  zMax: number;
}

export interface StairGhost {
  /** One entry per cut solid, stair frame (x, z). Loops closed (first point not repeated), chains open. */
  solids: { id: string; loops: Vec2[][]; chains: Vec2[][] }[];
  window: StairGhostBox;
}

/** `meshSectionCut` moves a vertex this close to the plane onto the viewing side. */
const ON_PLANE = 1e-6;

/** Whether the mesh crosses the plane and its (x, z) box meets the window. */
const mayShow = (mesh: MeshData, plane: SectionPlane, baseZ: number, win: StairGhostBox): boolean => {
  const p = mesh.positions;
  let front = false;
  let behind = false;
  let xMin = Infinity, xMax = -Infinity, zMin = Infinity, zMax = -Infinity;
  for (let i = 0; i + 2 < p.length; i += 3) {
    const w = planeW(plane, p[i], p[i + 1]);
    if (w > -ON_PLANE) front = true;
    else behind = true;
    const x = planeH(plane, p[i], p[i + 1]);
    const z = p[i + 2] - baseZ;
    if (x < xMin) xMin = x;
    if (x > xMax) xMax = x;
    if (z < zMin) zMin = z;
    if (z > zMax) zMax = z;
  }
  if (!front || !behind) return false;
  return xMax >= win.xMin && xMin <= win.xMax && zMax >= win.zMin && zMin <= win.zMax;
};

/** A vertex nearer than this to the line through its two neighbours (mm) is not a corner. Mesh positions are Float32. */
const STRAIGHT = 0.05;

/**
 * A cut outline with only its corners. The cut gives one segment per crossed
 * triangle, so a straight edge of the model arrives with a point wherever a
 * face diagonal crosses the cut; those points are no edge and no corner of the
 * model, and a handle must not snap to them. A vertex is dropped when it lies
 * on the straight line between its neighbours (or on one of them). Open chains
 * keep both ends. Fewer than 3 points left of a loop, or 2 of a chain: null.
 */
export const cutCorners = (pts: Vec2[], closed: boolean): Vec2[] | null => {
  const straight = (a: Vec2, b: Vec2, c: Vec2): boolean => {
    const ux = c[0] - a[0], uz = c[1] - a[1];
    const vx = b[0] - a[0], vz = b[1] - a[1];
    const len = Math.hypot(ux, uz);
    // Neighbours on one point: `b` is a spike back and forth unless it sits there too.
    if (len < STRAIGHT) return Math.hypot(vx, vz) < STRAIGHT;
    if (Math.abs(ux * vz - uz * vx) / len >= STRAIGHT) return false;
    // On the line and between the two (not a turn back past either).
    const t = (vx * ux + vz * uz) / len;
    return t > -STRAIGHT && t < len + STRAIGHT;
  };
  const out: Vec2[] = [];
  // The points dropped between the last two kept ones: a longer straight run is
  // tested with all of them, so a fine curve is never flattened step by step.
  let dropped: Vec2[] = [];
  for (const p of pts) {
    // The same point twice at the start.
    if (out.length === 1 && Math.hypot(p[0] - out[0][0], p[1] - out[0][1]) < STRAIGHT) continue;
    if (out.length >= 2) {
      const a = out[out.length - 2];
      const b = out[out.length - 1];
      if (straight(a, b, p) && dropped.every((q) => straight(a, q, p))) {
        dropped.push(b);
        out[out.length - 1] = p;
        continue;
      }
    }
    out.push(p);
    dropped = [];
  }
  if (closed) {
    // The seam: the first and the last point have each other as neighbours.
    for (let again = true; again && out.length >= 3; ) {
      again = false;
      const n = out.length;
      if (straight(out[n - 2], out[n - 1], out[0])) {
        out.pop();
        again = true;
      } else if (straight(out[n - 1], out[0], out[1])) {
        out.shift();
        again = true;
      }
    }
  }
  return out.length >= (closed ? 3 : 2) ? out : null;
};

/** Whether the bounding box of a polyline meets the window. */
const meets = (pts: Vec2[], win: StairGhostBox): boolean => {
  let xMin = Infinity, xMax = -Infinity, zMin = Infinity, zMax = -Infinity;
  for (const [x, z] of pts) {
    if (x < xMin) xMin = x;
    if (x > xMax) xMax = x;
    if (z < zMin) zMin = z;
    if (z > zMax) zMax = z;
  }
  return xMax >= win.xMin && xMin <= win.xMax && zMax >= win.zMin && zMin <= win.zMax;
};

/**
 * The model around stair `stairId`, cut along its centre line, in the stair's
 * section frame. Null: no such stair, or nothing is cut inside `window`.
 */
export const stairSectionGhost = (
  model: SceneModel,
  stairId: Id,
  hiddenLayerIds: Record<Id, boolean>,
  window: StairGhostBox,
): StairGhost | null => {
  const stair = model.stairs?.[stairId];
  if (!stair) return null;
  const { baseZ } = stairSite(model, stair);
  const cos = Math.cos(stair.rotation), sin = Math.sin(stair.rotation);
  // Drawing axis = stair +x, so h is stair x and v - baseZ is stair z.
  const plane: SectionPlane = { origin: [stair.position[0], stair.position[1]], h: [cos, sin], n: [-sin, cos] };
  const own = `${stairId}#`;
  const lower = (pts: Vec2[]): Vec2[] => pts.map(([x, v]): Vec2 => [x, v - baseZ]);

  const solids: StairGhost['solids'] = [];
  // The model goes in as it is and the edited stair is dropped by id, so the
  // cached boolean cut bodies keep their keys.
  for (const job of gatherSectionJobs(model, hiddenLayerIds, { terrains: true, imported: false, plants: false })) {
    if (job.solidId === stairId || job.solidId.startsWith(own)) continue;
    const loops: Vec2[][] = [];
    const chains: Vec2[][] = [];
    for (const mesh of job.meshes) {
      if (!mayShow(mesh, plane, baseZ, window)) continue;
      const cut = meshSectionCut(mesh, plane);
      // Corners only: the drawn ghost and the snap share one outline.
      for (const l of cut.loops) {
        const q = cutCorners(lower(l), true);
        if (q && meets(q, window)) loops.push(q);
      }
      for (const c of cut.chains) {
        const q = cutCorners(lower(c), false);
        if (q && meets(q, window)) chains.push(q);
      }
    }
    if (loops.length > 0 || chains.length > 0) solids.push({ id: job.solidId, loops, chains });
  }
  return solids.length > 0 ? { solids, window } : null;
};

/**
 * The part of a ghost that shows in `window`, a box inside the ghost's own:
 * the outlines whose box meets it, whole, and the solids that have such. The
 * same as cutting with `window` in the first place, without a second cut.
 * Null: nothing of the ghost is in it.
 */
export const stairGhostWithin = (ghost: StairGhost, window: StairGhostBox): StairGhost | null => {
  const solids: StairGhost['solids'] = [];
  for (const s of ghost.solids) {
    const loops = s.loops.filter((q) => meets(q, window));
    const chains = s.chains.filter((q) => meets(q, window));
    if (loops.length > 0 || chains.length > 0) solids.push({ id: s.id, loops, chains });
  }
  return solids.length > 0 ? { solids, window } : null;
};
