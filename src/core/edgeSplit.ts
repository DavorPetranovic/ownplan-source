/**
 * Add vertex and Divide on an edge: the pure part. The split command places a
 * vertex at a distance from either end of an edge; Divide cuts an edge into
 * equal parts. Both read lengths along the edge (arcs by arc length) and keep
 * a new vertex clear of the edge's ends.
 */
import type { Edge, Id, SceneModel } from './types';
import type { Vec2 } from './geometry/vec2';
import { arcFromChord, arcPointAt, arcTangentAt, isArc } from './geometry/arc';
import { pointAlongEdge, projectPointToEdge, splitEdgeCascade } from './model';

/** A new vertex keeps this far (mm) from both ends of its edge. */
export const SPLIT_END_GAP = 0.5;

/** The fewest and the most parts Divide makes. */
export const DIVIDE_MIN_PARTS = 2;
export const DIVIDE_MAX_PARTS = 100;

/** Length of an edge along its path (an arc by its arc length). */
export const edgePathLength = (edge: Edge): number => projectPointToEdge(edge, edge.start).length;

/** True when a vertex `d` mm from one end lies inside an edge of `length` mm, clear of both ends. */
export const splitPointInside = (length: number, d: number): boolean =>
  Number.isFinite(d) && Number.isFinite(length) && d > SPLIT_END_GAP && length - d > SPLIT_END_GAP;

/** True for a part count Divide accepts: a whole number from 2 to 100. */
export const divideCountValid = (parts: number): boolean =>
  Number.isInteger(parts) && parts >= DIVIDE_MIN_PARTS && parts <= DIVIDE_MAX_PARTS;

/** True when each of `parts` equal parts of an edge of `length` mm is longer than the end gap Add vertex keeps. */
export const dividePartsFit = (length: number, parts: number): boolean =>
  Number.isFinite(length) && length / parts > SPLIT_END_GAP;

/**
 * The point `fromStart` mm along an edge (clamped) and the unit direction of
 * travel there (start to end). An arc follows its curve.
 */
export const edgePointAt = (edge: Edge, fromStart: number): { point: Vec2; dir: Vec2 } => {
  if (isArc(edge.sweep)) {
    const g = arcFromChord(edge.start, edge.end, edge.sweep);
    if (g) {
      const length = g.radius * Math.abs(g.sweep);
      const t = length > 0 ? Math.max(0, Math.min(1, fromStart / length)) : 0;
      return { point: arcPointAt(g, t), dir: arcTangentAt(g, t) };
    }
  }
  const dx = edge.end[0] - edge.start[0];
  const dy = edge.end[1] - edge.start[1];
  const length = Math.hypot(dx, dy);
  if (length === 0) return { point: [edge.start[0], edge.start[1]], dir: [1, 0] };
  const t = Math.max(0, Math.min(1, fromStart / length));
  return { point: [edge.start[0] + dx * t, edge.start[1] + dy * t], dir: [dx / length, dy / length] };
};

/**
 * An angle (radians) turned so text along it reads left to right: the result
 * lies in (-pi/2, pi/2]. The rule dimension numbers follow.
 */
export const uprightAngle = (angle: number): number => {
  let a = Math.atan2(Math.sin(angle), Math.cos(angle)); // (-pi, pi]
  if (a > Math.PI / 2) a -= Math.PI;
  else if (a <= -Math.PI / 2) a += Math.PI;
  return a;
};

/** The points that cut an edge into `parts` equal lengths, from start to end (parts - 1 points). */
export const edgeDividePoints = (edge: Edge, parts: number): Vec2[] => {
  if (!divideCountValid(parts)) return [];
  const length = edgePathLength(edge);
  const out: Vec2[] = [];
  for (let k = 1; k < parts; k++) out.push(pointAlongEdge(edge, (length * k) / parts, 'start'));
  return out;
};

/**
 * Cut edge `edgeId` into `parts` equal lengths, each cut cascading across the
 * edge's links as a single Add vertex does. The cuts run from the end towards
 * the start, so every cut lands on `edgeId` (a split keeps the original id on
 * its start part) and the profile reads start to end. Mutates `m`; returns
 * the number of cuts made.
 */
export const divideEdgeCascade = (m: SceneModel, edgeId: Id, parts: number): number => {
  const edge = m.edges[edgeId];
  if (!edge) return 0;
  const points = edgeDividePoints(edge, parts);
  let cuts = 0;
  for (let k = points.length - 1; k >= 0; k--) if (splitEdgeCascade(m, edgeId, points[k])) cuts++;
  return cuts;
};
