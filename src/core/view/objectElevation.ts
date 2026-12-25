/**
 * Object-editor elevation scene (v57, 3D stage 2) — the pure assembly behind the
 * Object Editor's Front/Side sketch-plane view. Given the model + active plane it
 * returns member linework projected into that elevation plus the reference-plane
 * DATUM lines, all in elevation screen coordinates (`[inPlaneHorizontal, worldZ]`).
 * The r3f overlay (`ObjectElevation2D`) just draws what this returns, so the
 * geometry logic stays testable without a canvas.
 *
 * Plane → in-plane horizontal axis: Front = world X (the XZ plane), Side (Right) =
 * world Y and Left = world -Y (the YZ plane seen from +X / -X, see `elevationFrame`);
 * the vertical is always world Z. A datum plane reads as a LINE
 * only in the views perpendicular to its normal: a Z-normal datum is a horizontal
 * line in both elevations; an X-normal datum is a vertical line in Front (not
 * Side); a Y-normal datum a vertical line in Side (not Front); a datum parallel to
 * the view plane is omitted.
 */
import { type SceneModel, type Id } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { profileRing } from '../model';
import { resolvedPlaneOffset, ringMaxRadius } from '../variables';
import { projectExtrusionElevation, type ProjectedSegment } from './project';
import { type RankedCandidate } from '../pick';
import { modelPlanBounds } from './extents';

export type SketchPlane = 'top' | 'front' | 'side' | 'left';
/** The sketch planes that are elevations (every plane but Top). */
export type ElevationPlane = Exclude<SketchPlane, 'top'>;

/**
 * How an elevation maps the world onto its screen horizontal: `h = sign * world[axis]`.
 * Front looks from -Y (world X to the right); Side is the Right view, seen from +X
 * (world +Y to the right); Left is seen from -X, so world +Y runs to the LEFT
 * (`sign = -1`). Every place that turns an elevation `h` back into a world
 * coordinate goes through `elevationWorldH`, so the mirror lives in one spot.
 */
export const elevationFrame = (plane: ElevationPlane): { axis: 'x' | 'y'; sign: 1 | -1 } =>
  plane === 'front' ? { axis: 'x', sign: 1 } : plane === 'side' ? { axis: 'y', sign: 1 } : { axis: 'y', sign: -1 };

/** The world coordinate (along the plane's in-plane axis) behind an elevation `h`. */
export const elevationWorldH = (plane: ElevationPlane, h: number): number => elevationFrame(plane).sign * h;

const mirrorSegs = (segs: ProjectedSegment[], sign: 1 | -1): ProjectedSegment[] =>
  sign === 1 ? segs : segs.map(([a, b]) => [[-a[0], a[1]], [-b[0], b[1]]] as ProjectedSegment);

/** One extrusion's wireframe in an elevation's screen coordinates (mirrored for Left). */
export const projectMemberElevation = (m: SceneModel, exId: Id, plane: ElevationPlane): ProjectedSegment[] => {
  const { axis, sign } = elevationFrame(plane);
  return mirrorSegs(projectExtrusionElevation(m, exId, axis), sign);
};

/** A reference-plane datum as it appears in the active elevation. */
export interface DatumLine {
  id: Id;
  name: string;
  /** 'h' = a horizontal line (a Z datum); 'v' = a vertical line (a face datum). */
  orient: 'h' | 'v';
  /** Screen coordinate of the line: its Y for 'h', its X for 'v'. */
  at: number;
}

/** A member's projected bounding box in the elevation — the pick target for
 *  selecting it / pinning it to a datum on the canvas. */
export interface MemberElevationBox {
  id: Id;
  kind: 'extrusion' | 'revolve';
  hMin: number;
  hMax: number;
  zMin: number;
  zMax: number;
}

export interface ElevationScene {
  /** Member linework; each segment's points are `[inPlaneHorizontal, worldZ]`. */
  segments: ProjectedSegment[];
  /** Per-member projected boxes (pick targets), in draw order. */
  members: MemberElevationBox[];
  datums: DatumLine[];
  /** Content extent (members + datums) for sizing datum lines; null when empty. */
  bounds: { hMin: number; hMax: number; zMin: number; zMax: number } | null;
}

/** Bounding box of a set of projected segments, or null when empty. */
const bboxOf = (segs: ProjectedSegment[]): Omit<MemberElevationBox, 'id' | 'kind'> | null => {
  let hMin = Infinity;
  let hMax = -Infinity;
  let zMin = Infinity;
  let zMax = -Infinity;
  for (const [a, b] of segs) {
    for (const p of [a, b]) {
      hMin = Math.min(hMin, p[0]);
      hMax = Math.max(hMax, p[0]);
      zMin = Math.min(zMin, p[1]);
      zMax = Math.max(zMax, p[1]);
    }
  }
  return Number.isFinite(hMin) ? { hMin, hMax, zMin, zMax } : null;
};

/**
 * A revolve's elevation bounding rectangle (best-effort; the doc's open question
 * on silhouette rules): horizontal extent = the axis plan position ± the widest
 * profile radius; vertical extent = the profile's height span above the member's
 * Z base. Upright legs read exactly; a plan-axis lathe is approximated by its
 * profile-Y span. Returns [] for a degenerate revolve.
 */
const revolveRect = (m: SceneModel, id: Id, plane: ElevationPlane): ProjectedSegment[] => {
  const { axis, sign } = elevationFrame(plane);
  const rev = m.revolves[id];
  if (!rev || rev.sections.length === 0) return [];
  const levelBase = (rev.levelId ? m.levels[rev.levelId]?.elevation : 0) ?? 0;
  const base = levelBase + (rev.baseOffset ?? 0);
  let minY = Infinity;
  let maxY = -Infinity;
  let maxR = 0;
  const hCenter = sign * (axis === 'x' ? rev.axisOrigin[0] : rev.axisOrigin[1]);
  for (const s of rev.sections) {
    const ring = profileRing(m, s.profileId);
    for (const p of ring) {
      minY = Math.min(minY, p[1]);
      maxY = Math.max(maxY, p[1]);
    }
    maxR = Math.max(maxR, ringMaxRadius(ring, rev.axisOrigin, rev.axisDir));
  }
  if (!Number.isFinite(minY)) return [];
  const zB = base + minY;
  const zT = base + maxY;
  const hL = hCenter - maxR;
  const hR = hCenter + maxR;
  return [
    [[hL, zB], [hR, zB]],
    [[hL, zT], [hR, zT]],
    [[hL, zB], [hL, zT]],
    [[hR, zB], [hR, zT]],
  ];
};

/**
 * The datum a line drawn in a sketch-plane view stands for. Datums are
 * axis-aligned planes, so the line reads as horizontal or vertical (whichever
 * it is nearer to) and the plane is the one seen edge-on along it, through the
 * line's FIRST point `a`; `b` only gives the direction. Coordinates are the
 * view's own: Top `[x, y]`, an elevation `[inPlaneHorizontal, worldZ]`.
 *   Top:        along X -> a Y datum at a.y;   along Y -> an X datum at a.x
 *   elevation:  level   -> a Z datum at a.z;   plumb   -> a datum on the view's
 *               horizontal axis (X in Front, Y in Side / Left) at world h
 * Offsets are rounded to the millimetre.
 */
export const datumFromLine = (
  plane: SketchPlane,
  a: Vec2,
  b: Vec2,
): { normal: 'x' | 'y' | 'z'; offset: number } => {
  const horizontal = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]);
  const mm = (v: number) => Math.round(v) + 0; // + 0: no negative zero
  if (plane === 'top') return horizontal ? { normal: 'y', offset: mm(a[1]) } : { normal: 'x', offset: mm(a[0]) };
  if (horizontal) return { normal: 'z', offset: mm(a[1]) };
  return { normal: elevationFrame(plane).axis, offset: mm(elevationWorldH(plane, a[0])) };
};

/** Build the elevation scene for the active sketch plane (empty for 'top'). */
export const buildElevationScene = (m: SceneModel, plane: SketchPlane): ElevationScene => {
  if (plane === 'top') return { segments: [], members: [], datums: [], bounds: null };
  const { axis, sign } = elevationFrame(plane);

  const segments: ProjectedSegment[] = [];
  const members: MemberElevationBox[] = [];
  const addMember = (id: Id, kind: 'extrusion' | 'revolve', segs: ProjectedSegment[]): void => {
    if (segs.length === 0) return;
    for (const seg of segs) segments.push(seg);
    const box = bboxOf(segs);
    if (box) members.push({ id, kind, ...box });
  };
  for (const ex of Object.values(m.extrusions)) addMember(ex.id, 'extrusion', projectMemberElevation(m, ex.id, plane));
  for (const r of Object.values(m.revolves)) addMember(r.id, 'revolve', revolveRect(m, r.id, plane));

  const datums: DatumLine[] = [];
  for (const p of Object.values(m.referencePlanes ?? {})) {
    const at = resolvedPlaneOffset(m, p);
    if (p.normal === 'z') datums.push({ id: p.id, name: p.name, orient: 'h', at });
    else if (p.normal === axis) datums.push({ id: p.id, name: p.name, orient: 'v', at: sign * at });
    // else: the plane is parallel to the view plane — it isn't a line here.
  }

  let hMin = Infinity;
  let hMax = -Infinity;
  let zMin = Infinity;
  let zMax = -Infinity;
  for (const [a, b] of segments) {
    for (const p of [a, b]) {
      hMin = Math.min(hMin, p[0]);
      hMax = Math.max(hMax, p[0]);
      zMin = Math.min(zMin, p[1]);
      zMax = Math.max(zMax, p[1]);
    }
  }
  // Fold datum positions into the bounds so a datum is visible even with no members.
  for (const d of datums) {
    if (d.orient === 'h') {
      zMin = Math.min(zMin, d.at);
      zMax = Math.max(zMax, d.at);
    } else {
      hMin = Math.min(hMin, d.at);
      hMax = Math.max(hMax, d.at);
    }
  }
  const bounds = Number.isFinite(hMin) ? { hMin, hMax, zMin, zMax } : null;
  return { segments, members, datums, bounds };
};

/**
 * Ranked pick candidates in an elevation, under `point` ([inPlaneH, worldZ], the
 * cursor already mapped to elevation coords) within `radius`. Feeds the shared
 * hover machine so Tab / hover-highlight / commit-pick work in the elevation just
 * like the plan. Datum lines (line-like) out-rank members (area-like); a member's
 * `face` tracks whether the cursor is over its top or bottom half (for face links).
 */
export const elevationPickCandidates = (
  m: SceneModel,
  plane: SketchPlane,
  point: Vec2,
  radius: number,
): RankedCandidate[] => {
  const scene = buildElevationScene(m, plane);
  const out: RankedCandidate[] = [];
  const [px, pz] = point;

  for (const d of scene.datums) {
    const dist = d.orient === 'h' ? Math.abs(pz - d.at) : Math.abs(px - d.at);
    if (dist <= radius) out.push({ candidate: { kind: 'datum', id: d.id }, rank: 2, dist });
  }
  // A datum parallel to this view is picked by the outline of its quad.
  const view = datumViewOf(m, plane);
  for (const id of view.faces) {
    const dist = distToRect(point, view.rect);
    if (dist <= radius) out.push({ candidate: { kind: 'datum', id }, rank: 2, dist });
  }
  for (const mb of scene.members) {
    const inside = px >= mb.hMin - radius && px <= mb.hMax + radius && pz >= mb.zMin - radius && pz <= mb.zMax + radius;
    if (!inside) continue;
    const face = pz >= (mb.zMin + mb.zMax) / 2 ? 'top' : 'bottom';
    // Distance 0 when truly inside; else the small overshoot, so a datum on the
    // rim still wins the tie by rank.
    const dx = Math.max(0, mb.hMin - px, px - mb.hMax);
    const dz = Math.max(0, mb.zMin - pz, pz - mb.zMax);
    out.push({ candidate: { kind: 'elevMember', id: mb.id, memberKind: mb.kind, face }, rank: 4, dist: Math.hypot(dx, dz) });
  }
  out.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.dist - b.dist));
  return out;
};

/**
 * Snap `point` (elevation `[h, z]`) onto the nearest of: `target`'s own box
 * corners, or any datum line — within `tolerance` (elevation/world units).
 * Falls back to `point` unchanged when nothing is close enough. Used by the
 * Object Editor's tilt gesture (v59) to place the hinge pivot precisely —
 * see the design doc's §9 ("Snap to member corners, datum lines, and level
 * lines"). Corners out-rank datum lines on a tie (a corner is a more precise
 * target than an infinite line through the same point).
 */
export const snapElevationPoint = (
  scene: ElevationScene,
  targetId: Id,
  point: Vec2,
  tolerance: number,
): Vec2 => {
  const [h, z] = point;
  let best: Vec2 = point;
  let bestDist = tolerance;
  let bestRank = 2; // datum rank; a corner (rank 1) wins a tie at equal distance

  const consider = (candidate: Vec2, rank: number): void => {
    const dist = Math.hypot(candidate[0] - h, candidate[1] - z);
    if (dist < bestDist || (dist === bestDist && rank < bestRank)) {
      best = candidate;
      bestDist = dist;
      bestRank = rank;
    }
  };

  const target = scene.members.find((mb) => mb.id === targetId);
  if (target) {
    consider([target.hMin, target.zMin], 1);
    consider([target.hMax, target.zMin], 1);
    consider([target.hMin, target.zMax], 1);
    consider([target.hMax, target.zMax], 1);
  }
  for (const d of scene.datums) {
    if (d.orient === 'h') consider([h, d.at], 2);
    else consider([d.at, z], 2);
  }
  return best;
};

/**
 * The box every datum quad is cut from: the object's plan and height extent,
 * padded (at least 500 mm a side before padding, so a datum in an empty editor
 * is still a visible plane). One source for the 3D quads and their projections.
 */
export interface DatumExtents {
  x: [number, number];
  y: [number, number];
  z: [number, number];
}

export const datumExtents = (m: SceneModel): DatumExtents => {
  const xy = modelPlanBounds(m);
  const zr = buildElevationScene(m, 'front').bounds;
  const span = (min: number, max: number): [number, number] => {
    const c = (min + max) / 2;
    const half = (Math.max(max - min, 500) * 1.2) / 2;
    return [c - half, c + half];
  };
  return {
    // An empty editor: around the object's origin, where its views open.
    x: xy ? span(xy.minX, xy.maxX) : span(-1000, 1000),
    y: xy ? span(xy.minY, xy.maxY) : span(-1000, 1000),
    z: zr ? span(zr.zMin, zr.zMax) : span(0, 2000),
  };
};

export interface DatumRect {
  hMin: number;
  hMax: number;
  vMin: number;
  vMax: number;
}

/**
 * Every datum as its quad projects into a view (Top included): edge-on it is a
 * LINE across the quad's extent, face-on it is the quad's OUTLINE (`faces`, all
 * sharing `rect`, the view's whole datum box). View coordinates: Top `[x, y]`,
 * an elevation `[inPlaneHorizontal, worldZ]`.
 */
export interface DatumView {
  rect: DatumRect;
  lines: DatumLine[];
  faces: Id[];
}

export const datumViewOf = (m: SceneModel, plane: SketchPlane): DatumView => {
  const ext = datumExtents(m);
  const lines: DatumLine[] = [];
  const faces: Id[] = [];
  const planes = Object.values(m.referencePlanes ?? {});
  if (plane === 'top') {
    for (const p of planes) {
      const at = resolvedPlaneOffset(m, p);
      if (p.normal === 'z') faces.push(p.id);
      else lines.push({ id: p.id, name: p.name, orient: p.normal === 'x' ? 'v' : 'h', at });
    }
    return { rect: { hMin: ext.x[0], hMax: ext.x[1], vMin: ext.y[0], vMax: ext.y[1] }, lines, faces };
  }
  const { axis, sign } = elevationFrame(plane);
  const hr = axis === 'x' ? ext.x : ext.y;
  for (const p of planes) {
    const at = resolvedPlaneOffset(m, p);
    if (p.normal === 'z') lines.push({ id: p.id, name: p.name, orient: 'h', at });
    else if (p.normal === axis) lines.push({ id: p.id, name: p.name, orient: 'v', at: sign * at });
    else faces.push(p.id);
  }
  return {
    rect: { hMin: Math.min(sign * hr[0], sign * hr[1]), hMax: Math.max(sign * hr[0], sign * hr[1]), vMin: ext.z[0], vMax: ext.z[1] },
    lines,
    faces,
  };
};

/** Distance from `p` to the outline of `r` (0 on the outline, inside or outside). */
const distToRect = (p: Vec2, r: DatumRect): number => {
  const dx = Math.max(r.hMin - p[0], 0, p[0] - r.hMax);
  const dy = Math.max(r.vMin - p[1], 0, p[1] - r.vMax);
  if (dx > 0 || dy > 0) return Math.hypot(dx, dy);
  return Math.min(p[0] - r.hMin, r.hMax - p[0], p[1] - r.vMin, r.vMax - p[1]);
};

/**
 * Datum pick candidates in the object editor's Top view: X / Y datums by their
 * line, Z datums by the outline of their quad. Merged into the plan's hover
 * list so a datum pre-highlights, joins the Tab list and selects on a click.
 */
export const topDatumPickCandidates = (m: SceneModel, point: Vec2, radius: number): RankedCandidate[] => {
  const view = datumViewOf(m, 'top');
  const out: RankedCandidate[] = [];
  for (const d of view.lines) {
    const dist = d.orient === 'h' ? Math.abs(point[1] - d.at) : Math.abs(point[0] - d.at);
    if (dist <= radius) out.push({ candidate: { kind: 'datum', id: d.id }, rank: 2, dist });
  }
  for (const id of view.faces) {
    const dist = distToRect(point, view.rect);
    if (dist <= radius) out.push({ candidate: { kind: 'datum', id }, rank: 2, dist });
  }
  return out;
};

/**
 * Snap for the Datum tool in an elevation (`[h, z]`): the origin, member
 * corners, existing datum lines, then the axes through the origin; the nearest
 * within `tolerance` wins, the more exact target on a tie.
 */
export const snapDatumPoint = (scene: ElevationScene, point: Vec2, tolerance: number): Vec2 => {
  const [h, z] = point;
  let best: Vec2 = point;
  let bestDist = tolerance;
  let bestRank = Infinity;
  const consider = (c: Vec2, rank: number): void => {
    const dist = Math.hypot(c[0] - h, c[1] - z);
    if (dist > tolerance) return;
    // The more exact kind of target wins whenever it is within reach.
    if (rank < bestRank || (rank === bestRank && dist < bestDist)) {
      best = c;
      bestDist = dist;
      bestRank = rank;
    }
  };
  consider([0, 0], 0);
  for (const mb of scene.members) {
    for (const c of [[mb.hMin, mb.zMin], [mb.hMax, mb.zMin], [mb.hMin, mb.zMax], [mb.hMax, mb.zMax]] as Vec2[]) consider(c, 1);
  }
  for (const d of scene.datums) consider(d.orient === 'h' ? [h, d.at] : [d.at, z], 2);
  consider([h, 0], 3);
  consider([0, z], 3);
  return best;
};
