/**
 * The Offset command's model side (G34): read the path of a polyline, a
 * region outline (a fill or a slab) or a wall baseline, offset it to one side
 * (`offsetPath`, arcs kept), and add the result as a new element of the same
 * kind that copies the source's properties.
 *
 * Side convention: a closed outline offsets outward by default and an open
 * path to its left (in its drawing direction); `flip` takes the other side.
 * The preview and the commit use the same `offsetForTarget`, so what is drawn
 * is what is added.
 */
import { type SceneModel, type Id, type Edge } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { isArc } from '../geometry/arc';
import { offsetPath, pathSignedArea, type PlanPath } from '../geometry/offsetPath';
import { makeId, profileEdges, createPolygonProfile, createOpenPathProfile, sweepsToBaselineArcs } from '../model';

export type OffsetTargetKind = 'openPath' | 'filledRegion' | 'extrusion' | 'wall';
export interface OffsetTarget {
  kind: OffsetTargetKind;
  id: Id;
}

const samePoint = (a: Vec2, b: Vec2): boolean => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;

/** A profile's edges as a path (ordered as stored; closed when it loops). */
const profilePath = (m: SceneModel, profileId: Id, closedHint: boolean): PlanPath | null => {
  const edges: Edge[] = profileEdges(m, profileId);
  if (edges.length === 0) return null;
  const last = edges[edges.length - 1];
  const closed = closedHint || (edges.length >= 2 && samePoint(last.end, edges[0].start));
  const points: Vec2[] = edges.map((e) => [e.start[0], e.start[1]]);
  if (!closed) points.push([last.end[0], last.end[1]]);
  return { points, sweeps: edges.map((e) => (isArc(e.sweep) ? e.sweep : 0)), closed };
};

/** The path the Offset command works on, or null when the target cannot be offset. */
export const offsetTargetPath = (m: SceneModel, t: OffsetTarget): PlanPath | null => {
  switch (t.kind) {
    case 'openPath': {
      const p = m.profiles[t.id];
      return p && p.type === 'openPath' ? profilePath(m, t.id, !!p.closed) : null;
    }
    case 'filledRegion': {
      const fr = m.filledRegions[t.id];
      return fr ? profilePath(m, fr.outerProfileId, true) : null;
    }
    case 'extrusion': {
      const ex = m.extrusions[t.id];
      // A tilted solid's plan outline is no longer its profile (v59).
      return ex && !ex.tilt ? profilePath(m, ex.outerProfileId, true) : null;
    }
    case 'wall': {
      const w = m.walls[t.id];
      if (!w || w.baseline.length < 2) return null;
      const sweeps = w.baseline.slice(0, -1).map((_, i) => w.baselineArcs?.find((a) => a.segment === i)?.sweep ?? 0);
      return { points: w.baseline.map((p) => [p[0], p[1]] as Vec2), sweeps, closed: false };
    }
  }
};

/** The offset path for a typed distance (> 0) on the default side, or the other side when `flip`. */
export const offsetForTarget = (m: SceneModel, t: OffsetTarget, distance: number, flip: boolean): PlanPath | null => {
  const path = offsetTargetPath(m, t);
  if (!path || !(distance > 0)) return null;
  // Closed: outward is the right of travel on a CCW outline, the left on a CW one.
  let sign = path.closed ? (pathSignedArea(path.points, path.sweeps) > 0 ? -1 : 1) : 1;
  if (flip) sign = -sign;
  return offsetPath(path, sign * distance);
};

/** Add `src`'s id to every group definition that holds it (a member's offset stays a member). */
const joinDefs = (m: SceneModel, srcId: Id, newId: Id): void => {
  for (const d of Object.values(m.componentDefs)) if (d.memberIds.includes(srcId)) d.memberIds.push(newId);
};

/**
 * Add the offset copy of `t` to the model. Returns the new element's id (a
 * profile id for a polyline), or null when the offset is degenerate (nothing
 * is changed then).
 */
export const applyOffset = (m: SceneModel, t: OffsetTarget, distance: number, flip: boolean): Id | null => {
  const path = offsetForTarget(m, t, distance, flip);
  if (!path) return null;
  const { points, sweeps } = path;
  switch (t.kind) {
    case 'openPath': {
      const src = m.profiles[t.id];
      const name = `${src.name} offset`;
      const pid = createOpenPathProfile(m, points, name, src.levelId, undefined, path.closed, sweeps);
      const made = m.profiles[pid];
      const { id: _id, name: _name, edgeIds: _edges, ...props } = src;
      m.profiles[pid] = { ...props, id: pid, name, edgeIds: made.edgeIds, type: 'openPath' };
      joinDefs(m, t.id, pid);
      return pid;
    }
    case 'filledRegion': {
      const fr = m.filledRegions[t.id];
      const id = makeId('fillregion');
      const name = `${fr.name} offset`;
      m.filledRegions[id] = {
        ...fr,
        id,
        name,
        outerProfileId: createPolygonProfile(m, points, `${name} outline`, undefined, sweeps),
        holeProfileIds: [],
      };
      joinDefs(m, t.id, id);
      return id;
    }
    case 'extrusion': {
      const ex = m.extrusions[t.id];
      const id = makeId('extrusion');
      const name = `${ex.name} offset`;
      m.extrusions[id] = {
        ...ex,
        id,
        name,
        outerProfileId: createPolygonProfile(m, points, name, undefined, sweeps),
        holeProfileIds: [],
      };
      joinDefs(m, t.id, id);
      return id;
    }
    case 'wall': {
      const w = m.walls[t.id];
      const id = makeId('wall');
      const { chainId: _chain, baselineArcs: _arcs, ...props } = w;
      const arcs = sweepsToBaselineArcs(sweeps);
      m.walls[id] = { ...props, id, name: `${w.name} offset`, baseline: points, ...(arcs ? { baselineArcs: arcs } : {}) };
      joinDefs(m, t.id, id);
      return id;
    }
  }
};
