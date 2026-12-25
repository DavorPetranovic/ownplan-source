/**
 * Wall openings — pure model layer (v66, stage 1 of the reproduction loop's
 * top-ranked platform gap). Creation validates anchoring and overlap;
 * queries resolve an opening's world-space span on its wall's baseline.
 * Rendering (plan gap + swing/sill symbology), picking, and the 3D cut are
 * later stages — nothing here touches derived wall bands.
 */
import { makeId } from '../model';
import {
  DOOR_STYLES,
  LEVEL_0_ID,
  isFreeOpening,
  type DoorStyle,
  type FreeOpening,
  type FreePlacement,
  type HostedOpening,
  type Id,
  type OpeningKind,
  type RenovationStatus,
  type SceneModel,
  type WallOpening,
} from '../types';
import { sub, length, normalLeft } from '../geometry/vec2';
import type { Vec2 } from '../geometry/vec2';
import { wallOffsets } from './outline';
import { baseZOfWall, wallHeight, wallThickness } from '../model';
import { typedOpeningPlanSymbol } from '../openingObjects/planSymbol';
import { inPlaceWriter, type Writes } from '../modelWriter';
import { openingsOnWall } from '../deps/lookups';

/** Doors sit on the floor; windows default to a 900 mm sill. */
const DEFAULT_WINDOW_SILL = 900;

/** A prospective door or window cut into a wall run. */
export interface HostedOpeningSpec {
  wallId: Id;
  segIndex: number;
  distance: number;
  width: number;
  kind: OpeningKind;
  sillHeight?: number;
  headHeight?: number;
  free?: undefined;
}

/** A prospective free door or window (v118): its own point, angle, depth and storey. */
export interface FreeOpeningSpec {
  free: FreePlacement;
  levelId: Id;
  layerId?: Id;
  renovation?: RenovationStatus;
  width: number;
  kind: OpeningKind;
  sillHeight?: number;
  headHeight: number;
  wallId?: undefined;
}

/** A prospective opening, hosted or free. */
export type OpeningSpec = HostedOpeningSpec | FreeOpeningSpec;

/** Default nominal depth of a free opening (mm): a typical stud wall. */
export const DEFAULT_FREE_OPENING_THICKNESS = 100;

/** Unit direction of a free opening's width axis. */
export const freeOpeningDir = (f: Pick<FreePlacement, 'angle'>): Vec2 => [Math.cos(f.angle), Math.sin(f.angle)];

/** Why a free placement is refused (non-finite point or angle, depth not above 0), or null. */
export const freePlacementProblem = (f: FreePlacement | undefined): string | null => {
  if (!f || !Array.isArray(f.at) || !Number.isFinite(f.at[0]) || !Number.isFinite(f.at[1])) return 'the position must be numbers';
  if (!Number.isFinite(f.angle)) return 'the angle must be a number';
  if (!Number.isFinite(f.thickness) || !(f.thickness > 0)) return 'the depth must be above 0';
  return null;
};

/** The storey an opening is on: a free opening's own, a hosted one's wall's (default level 0). */
export const openingLevelId = (m: SceneModel, o: WallOpening): Id =>
  isFreeOpening(o) ? o.levelId : (m.walls[o.wallId]?.levelId ?? LEVEL_0_ID);

/** The layer an opening is on: a free opening's own, a hosted one's wall's. */
export const openingLayerId = (m: SceneModel, o: WallOpening): Id | undefined =>
  isFreeOpening(o) ? o.layerId : m.walls[o.wallId]?.layerId;

/** An opening's renovation status: a free opening's own, a hosted one's wall's. */
export const openingRenovation = (m: SceneModel, o: WallOpening): RenovationStatus | undefined =>
  isFreeOpening(o) ? o.renovation : m.walls[o.wallId]?.renovation;

/** The world Z its sill and head are measured from: the storey floor (free) or the wall base (hosted). */
export const openingBaseZ = (m: SceneModel, o: WallOpening): number =>
  isFreeOpening(o) ? (m.levels[o.levelId]?.elevation ?? 0) : baseZOfWall(m, o.wallId);

/** Head height above {@link openingBaseZ} (an absent hosted head = the wall's height), or null without a wall. */
export const openingHeadHeight = (m: SceneModel, o: WallOpening): number | null => {
  if (isFreeOpening(o)) return o.headHeight;
  if (o.headHeight != null) return o.headHeight;
  const w = m.walls[o.wallId];
  return w ? wallHeight(m, w) : null;
};

/** The depth an opening's type is built for: a free opening's own, a hosted one's wall thickness. */
export const openingThickness = (m: SceneModel, o: WallOpening): number | null => {
  if (isFreeOpening(o)) return o.free.thickness;
  const w = m.walls[o.wallId];
  return w ? wallThickness(m, w) : null;
};

/** Length (mm) of a wall's straight baseline segment, or null if invalid/arc. */
export const wallSegmentLength = (m: SceneModel, wallId: Id, segIndex: number): number | null => {
  const w = m.walls[wallId];
  if (!w) return null;
  if (!Number.isInteger(segIndex) || segIndex < 0 || segIndex >= w.baseline.length - 1) return null;
  // Arc segments refuse openings in stage 1 (span math assumes a straight run).
  if (w.baselineArcs?.some((a) => a.segment === segIndex)) return null;
  return length(sub(w.baseline[segIndex + 1], w.baseline[segIndex]));
};

export const openingsOfWall = (m: SceneModel, wallId: Id): HostedOpening[] => openingsOnWall(m, wallId);

export const openingsOnSegment = (m: SceneModel, wallId: Id, segIndex: number): HostedOpening[] =>
  openingsOfWall(m, wallId).filter((o) => o.segIndex === segIndex);

/**
 * True when an opening record's numbers can be drawn: a finite offset, a finite
 * width above 0, and heights that are absent or finite. A record that fails
 * (a hand-edited or older file; loads keep it) is skipped by the wall cut and
 * the plan, so it never takes its wall down.
 */
export const isOpeningDrawable = (o: Pick<WallOpening, 'distance' | 'width' | 'sillHeight' | 'headHeight'>): boolean =>
  Number.isFinite(o.distance) &&
  Number.isFinite(o.width) &&
  o.width > 0 &&
  (o.sillHeight == null || Number.isFinite(o.sillHeight)) &&
  (o.headHeight == null || Number.isFinite(o.headHeight));

/** Why these heights are refused (an absent sill is the floor, an absent head the wall top), or null. */
export const openingHeightsProblem = (o: { sillHeight?: number | null; headHeight?: number | null }): string | null => {
  const sill = o.sillHeight ?? 0;
  if (!Number.isFinite(sill) || (o.headHeight != null && !Number.isFinite(o.headHeight))) return 'the sill and head must be numbers';
  if (sill < 0) return 'the sill must be 0 or more';
  if (o.headHeight != null && o.headHeight <= sill) return 'the head must be above the sill';
  return null;
};

/**
 * Validate a prospective opening. Returns an error string, or null when ok.
 * `ignoreId` skips one existing opening (validating an edit of itself).
 */
export const validateOpening = (m: SceneModel, spec: OpeningSpec, ignoreId?: Id): string | null => {
  if (spec.free) {
    const where = freePlacementProblem(spec.free);
    if (where) return where;
    if (!m.levels[spec.levelId]) return `no storey "${spec.levelId}"`;
    if (!Number.isFinite(spec.width) || !(spec.width > 0)) return 'width must be > 0';
    if (spec.headHeight == null || !Number.isFinite(spec.headHeight)) return 'a free opening needs a head height';
    return openingHeightsProblem(spec);
  }
  if (!m.walls[spec.wallId]) return `no wall "${spec.wallId}"`;
  const segLen = wallSegmentLength(m, spec.wallId, spec.segIndex);
  if (segLen === null) return `wall ${spec.wallId} has no straight segment ${spec.segIndex}`;
  if (!Number.isFinite(spec.distance)) return 'the offset must be a number';
  if (!Number.isFinite(spec.width) || !(spec.width > 0)) return 'width must be > 0';
  const heights = openingHeightsProblem(spec);
  if (heights) return heights;
  if (spec.distance < 0 || spec.distance + spec.width > segLen) {
    return `span [${spec.distance}, ${spec.distance + spec.width}] exceeds the ${Math.round(segLen)} mm segment`;
  }
  for (const other of openingsOnSegment(m, spec.wallId, spec.segIndex)) {
    // A record that is not drawn (and so cannot be clicked) blocks nothing.
    if (other.id === ignoreId || isFreeOpening(other) || !isOpeningDrawable(other)) continue;
    const aStart = spec.distance;
    const aEnd = spec.distance + spec.width;
    const bStart = other.distance;
    const bEnd = other.distance + other.width;
    if (aStart < bEnd && bStart < aEnd) {
      return `overlaps opening ${other.id} [${bStart}, ${bEnd}]`;
    }
  }
  return null;
};

/** Create a validated opening. Returns the new id, or null (invalid spec). */
export const createOpening = (m: SceneModel, spec: OpeningSpec): Id | null => {
  const sillHeight = spec.sillHeight ?? (spec.kind === 'window' ? DEFAULT_WINDOW_SILL : undefined);
  if (validateOpening(m, { ...spec, sillHeight }) !== null) return null;
  const id = makeId('opening');
  if (!m.openings) m.openings = {};
  if (spec.free) {
    m.openings[id] = {
      id,
      free: { at: [spec.free.at[0], spec.free.at[1]], angle: spec.free.angle, thickness: spec.free.thickness },
      levelId: spec.levelId,
      ...(spec.layerId ? { layerId: spec.layerId } : {}),
      ...(spec.renovation ? { renovation: spec.renovation } : {}),
      width: spec.width,
      kind: spec.kind,
      ...(sillHeight !== undefined ? { sillHeight } : {}),
      headHeight: spec.headHeight,
    };
    return id;
  }
  m.openings[id] = {
    id,
    wallId: spec.wallId,
    segIndex: spec.segIndex,
    distance: spec.distance,
    width: spec.width,
    kind: spec.kind,
    ...(sillHeight !== undefined ? { sillHeight } : {}),
    ...(spec.headHeight !== undefined ? { headHeight: spec.headHeight } : {}),
  };
  return id;
};

/** What the door / window tool would place for a cursor position. */
export interface OpeningPlacement {
  spec: HostedOpeningSpec;
  /** The cursor is on the right of the wall band's centre line: a door swings that way. */
  flipSwing: boolean;
  /** Why a click here is refused (overlap, run too short), or null when it would place. */
  reason: string | null;
}

/**
 * The opening the door / window tool would place with the cursor at `point`:
 * on the straight wall run whose band the cursor is over (the nearest to the
 * band's centre line when bands overlap), centred on the cursor along the run
 * and clamped to the run's ends. Null when the cursor is over no wall. An
 * opening lives on a wall, so there is no free placement. `accepts` filters
 * walls (storey, hidden layers); `tolerance` widens the band (mm).
 */
export const openingPlacementAt = (
  m: SceneModel,
  point: Vec2,
  kind: OpeningKind,
  width: number,
  opts: { accepts?: (wallId: Id) => boolean; tolerance?: number; ignoreId?: Id } = {},
): OpeningPlacement | null => {
  const tol = opts.tolerance ?? 0;
  let best: { wallId: Id; segIndex: number; along: number; segLen: number; off: number } | null = null;
  for (const w of Object.values(m.walls)) {
    if (opts.accepts && !opts.accepts(w.id)) continue;
    const t = wallThickness(m, w);
    const { left, right } = wallOffsets(w.justification, t);
    for (let i = 0; i < w.baseline.length - 1; i++) {
      const segLen = wallSegmentLength(m, w.id, i);
      if (segLen === null || segLen === 0) continue; // arcs take no openings
      const a = w.baseline[i];
      const b = w.baseline[i + 1];
      const dir: Vec2 = [(b[0] - a[0]) / segLen, (b[1] - a[1]) / segLen];
      const n = normalLeft(dir);
      const rel = sub(point, a);
      const along = rel[0] * dir[0] + rel[1] * dir[1];
      const across = rel[0] * n[0] + rel[1] * n[1];
      if (along < 0 || along > segLen) continue;
      if (across > left + tol || across < -(right + tol)) continue;
      const off = across - (left - right) / 2; // signed distance from the band's centre line
      if (best === null || Math.abs(off) < Math.abs(best.off)) best = { wallId: w.id, segIndex: i, along, segLen, off };
    }
  }
  if (best === null) return null;
  const maxStart = Math.max(0, best.segLen - width);
  const distance = Math.min(maxStart, Math.max(0, Math.round(best.along - width / 2)));
  const spec: HostedOpeningSpec = { wallId: best.wallId, segIndex: best.segIndex, distance, width, kind };
  // `ignoreId`: the opening being moved does not block its own new place.
  return { spec, flipSwing: best.off < 0, reason: validateOpening(m, spec, opts.ignoreId) };
};

/**
 * How a door placed at `spec` hangs for a cursor at `point` (the tool's second
 * click): it swings to the side of the wall the cursor is on, and hinges on
 * the jamb the cursor is nearer to along the run. Left of the run direction
 * and the start jamb are the unflipped defaults.
 */
export const doorHandingAt = (
  m: SceneModel,
  spec: OpeningSpec,
  point: Vec2,
): { flipSwing: boolean; flipHinge: boolean } => {
  if (spec.free) return freeDoorHandingAt(spec.free, point);
  const w = m.walls[spec.wallId];
  const segLen = wallSegmentLength(m, spec.wallId, spec.segIndex);
  if (!w || !segLen) return { flipSwing: false, flipHinge: false };
  const a = w.baseline[spec.segIndex];
  const b = w.baseline[spec.segIndex + 1];
  const dir: Vec2 = [(b[0] - a[0]) / segLen, (b[1] - a[1]) / segLen];
  const n = normalLeft(dir);
  const rel = sub(point, a);
  const along = rel[0] * dir[0] + rel[1] * dir[1];
  const across = rel[0] * n[0] + rel[1] * n[1];
  const { left, right } = wallOffsets(w.justification, wallThickness(m, w));
  return { flipSwing: across - (left - right) / 2 < 0, flipHinge: along > spec.distance + spec.width / 2 };
};

/**
 * How a free door hangs for a cursor at `point`: it swings to the side of its
 * width axis the cursor is on (left is unflipped) and hinges on the jamb the
 * cursor is nearer to.
 */
export const freeDoorHandingAt = (f: FreePlacement, point: Vec2): { flipSwing: boolean; flipHinge: boolean } => {
  const dir = freeOpeningDir(f);
  const n = normalLeft(dir);
  const rel = sub(point, f.at);
  return {
    flipSwing: rel[0] * n[0] + rel[1] * n[1] < 0,
    flipHinge: rel[0] * dir[0] + rel[1] * dir[1] > 0,
  };
};

/** The two jamb points of a free opening's clear width (start = the unflipped hinge jamb). */
export const freeOpeningSpan = (o: Pick<FreeOpening, 'free' | 'width'>): { start: Vec2; end: Vec2 } => {
  const d = freeOpeningDir(o.free);
  const h = o.width / 2;
  return {
    start: [o.free.at[0] - d[0] * h, o.free.at[1] - d[1] * h],
    end: [o.free.at[0] + d[0] * h, o.free.at[1] + d[1] * h],
  };
};

/** True when a free opening's numbers can be drawn (finite placement, width and heights). */
const isFreeDrawable = (o: FreeOpening): boolean =>
  freePlacementProblem(o.free) === null &&
  Number.isFinite(o.width) &&
  o.width > 0 &&
  Number.isFinite(o.headHeight) &&
  (o.sillHeight == null || Number.isFinite(o.sillHeight));

/**
 * World endpoints of an opening's span, or null: on the wall baseline for a
 * hosted opening, on the width axis through its centre for a free one.
 */
export const openingSpanPoints = (m: SceneModel, o: WallOpening): { start: Vec2; end: Vec2 } | null => {
  if (isFreeOpening(o)) return isFreeDrawable(o) ? freeOpeningSpan(o) : null;
  if (!isOpeningDrawable(o)) return null;
  const w = m.walls[o.wallId];
  const segLen = wallSegmentLength(m, o.wallId, o.segIndex);
  if (!w || segLen === null || segLen === 0) return null;
  const a = w.baseline[o.segIndex];
  const b = w.baseline[o.segIndex + 1];
  const dir: Vec2 = [(b[0] - a[0]) / segLen, (b[1] - a[1]) / segLen];
  return {
    start: [a[0] + dir[0] * o.distance, a[1] + dir[1] * o.distance],
    end: [a[0] + dir[0] * (o.distance + o.width), a[1] + dir[1] * (o.distance + o.width)],
  };
};

/** A door's style for its plan symbol: absent or a value this build does not know reads as hinged. */
export const doorStyleOf = (o: Pick<WallOpening, 'doorStyle'>): DoorStyle =>
  o.doorStyle && DOOR_STYLES.includes(o.doorStyle) ? o.doorStyle : 'hinged';

/** One swinging leaf in plan: the leaf line (hinge to tip, swung 90 degrees) and its quarter arc. */
export interface DoorSwing {
  leaf: [Vec2, Vec2];
  /** From the leaf tip to where the closed leaf ends (13 points). */
  arc: Vec2[];
}

/** The segments of the arc tessellation (every emitter uses the same). */
const SWING_STEPS = 12;

/**
 * The quarter swing of a leaf `radius` long hinged at `hinge`, opened toward
 * `n` and closing onto `far`: the arc sweeps the short way from the tip to
 * `far`.
 */
const swingOf = (hinge: Vec2, far: Vec2, n: Vec2, radius: number): DoorSwing => {
  const tip: Vec2 = [hinge[0] + n[0] * radius, hinge[1] + n[1] * radius];
  const a0 = Math.atan2(tip[1] - hinge[1], tip[0] - hinge[0]);
  const a1 = Math.atan2(far[1] - hinge[1], far[0] - hinge[0]);
  let da = a1 - a0;
  while (da > Math.PI) da -= 2 * Math.PI;
  while (da < -Math.PI) da += 2 * Math.PI;
  const arc: Vec2[] = [];
  for (let i = 0; i <= SWING_STEPS; i++) {
    const ang = a0 + (da * i) / SWING_STEPS;
    arc.push([hinge[0] + Math.cos(ang) * radius, hinge[1] + Math.sin(ang) * radius]);
  }
  return { leaf: [[hinge[0], hinge[1]], tip], arc };
};

/**
 * The swinging leaves of a door in plan: one for 'hinged' (on the near jamb,
 * or the far one with `flipHinge`), two half-width leaves for 'double' (one on
 * each jamb, closing at the centre), none for every other style and for a
 * window. `flipSwing` turns them to the other face of the wall. The plan, the
 * exports, the hover-pick and the snap all read these. A typed opening's
 * leaves come from its type's 3D model instead (openingObjects/planSymbol.ts),
 * whatever its declared operation.
 */
export const doorSwings = (m: SceneModel, o: WallOpening): DoorSwing[] => {
  const typed = typedOpeningPlanSymbol(m, o);
  if (typed) return typed.swings;
  if (o.kind !== 'door') return [];
  const style = doorStyleOf(o);
  if (style !== 'hinged' && style !== 'double') return [];
  const quad = openingQuad(m, o);
  const span = openingSpanPoints(m, o);
  if (!quad || !span || o.width <= 0) return [];
  const sw = o.flipSwing ? -1 : 1;
  const n: Vec2 = [quad.normal[0] * sw, quad.normal[1] * sw];
  if (style === 'hinged') {
    const hinge = o.flipHinge ? span.end : span.start;
    const far = o.flipHinge ? span.start : span.end;
    return [swingOf(hinge, far, n, o.width)];
  }
  const mid: Vec2 = [(span.start[0] + span.end[0]) / 2, (span.start[1] + span.end[1]) / 2];
  return [swingOf(span.start, mid, n, o.width / 2), swingOf(span.end, mid, n, o.width / 2)];
};

/**
 * A hinged door's plan symbol (its one leaf), or null for a window and every
 * other door style. Kept for callers that want the single leaf of a hinged
 * door; {@link doorSwings} covers double doors too.
 */
export const doorSwingSymbol = (m: SceneModel, o: WallOpening): DoorSwing | null =>
  doorStyleOf(o) === 'hinged' ? (doorSwings(m, o)[0] ?? null) : null;

/** An opening's thin plan lines: `solid` and `dashed`, each a polyline of at least two points. */
export interface OpeningPlanSymbol {
  solid: Vec2[][];
  dashed: Vec2[][];
}

/** How far a sliding door's leaf lines sit off the band centre line (mm). */
const SLIDING_OFFSET = 60;

/**
 * An opening's thin plan symbology beyond its two jambs, the single source the
 * screen (Walls2D), SVG and PDF all draw:
 *  - window: the glazing centre line and the two face lines;
 *  - hinged / double door: each leaf solid, each quarter arc dashed;
 *  - sliding door: two overlapping leaf lines offset either side of the centre;
 *  - sectional door: a dashed panel line across the opening;
 *  - none: nothing (jambs only).
 * A typed opening (a door or window object type) draws the symbol derived from
 * its type's own 3D model (openingObjects/planSymbol.ts): its leaves opened at
 * 90 degrees with their arcs, and its body cut in plan. The declared operation
 * no longer decides a typed door's plan.
 * A free opening (v118) has no wall band to stop at: its coded symbol adds the
 * two jambs and both faces of its depth, so it reads as a frame standing alone.
 * Null when the opening does not resolve on its wall.
 */
export const openingPlanSymbol = (m: SceneModel, o: WallOpening): OpeningPlanSymbol | null => {
  const typed = typedOpeningPlanSymbol(m, o);
  if (typed) return { solid: typed.solid, dashed: typed.dashed };
  const quad = openingQuad(m, o);
  const span = openingSpanPoints(m, o);
  if (!quad || !span) return null;
  const mid = (j: [Vec2, Vec2]): Vec2 => [(j[0][0] + j[1][0]) / 2, (j[0][1] + j[1][1]) / 2];
  if (isFreeOpening(o) && o.kind === 'window') {
    const [c0, c1, c2, c3] = quad.corners;
    return { solid: [[c0, c1, c2, c3, c0], [mid(quad.jambs[0]), mid(quad.jambs[1])]], dashed: [] };
  }
  if (o.kind === 'window') {
    return {
      solid: [
        [mid(quad.jambs[0]), mid(quad.jambs[1])],
        [quad.corners[0], quad.corners[1]],
        [quad.corners[3], quad.corners[2]],
      ],
      dashed: [],
    };
  }
  const style = doorStyleOf(o);
  if (style === 'sliding') {
    const at = (t: number, s: number): Vec2 => [
      span.start[0] + (span.end[0] - span.start[0]) * t + quad.normal[0] * s,
      span.start[1] + (span.end[1] - span.start[1]) * t + quad.normal[1] * s,
    ];
    return {
      solid: [
        [at(0, SLIDING_OFFSET), at(0.6, SLIDING_OFFSET)],
        [at(0.4, -SLIDING_OFFSET), at(1, -SLIDING_OFFSET)],
      ],
      dashed: [],
    };
  }
  if (style === 'sectional') return { solid: [], dashed: [[mid(quad.jambs[0]), mid(quad.jambs[1])]] };
  if (style === 'none') return { solid: [], dashed: [] };
  const swings = doorSwings(m, o);
  const frame: Vec2[][] = isFreeOpening(o) ? [quad.jambs[0], quad.jambs[1]] : [];
  return { solid: [...frame, ...swings.map((s) => s.leaf)], dashed: swings.map((s) => s.arc) };
};

/**
 * The opening's rectangle across the wall band (stage 2 plan graphics + the
 * fill hole), plus its two jamb lines. Uses the NOMINAL band cross-section
 * (thickness + justification) — junction miters only reshape segment ends,
 * and validation keeps opening spans inside their segment. `shrink` insets
 * the quad (mm) so it can serve as a strictly-interior earcut hole.
 */
export const openingQuad = (
  m: SceneModel,
  o: WallOpening,
  shrink = 0,
): { corners: [Vec2, Vec2, Vec2, Vec2]; jambs: [[Vec2, Vec2], [Vec2, Vec2]]; dir: Vec2; normal: Vec2 } | null => {
  const span = openingSpanPoints(m, o);
  if (!span) return null;
  let dir: Vec2;
  let t: number;
  let left: number;
  let right: number;
  if (isFreeOpening(o)) {
    // A free opening's depth is centred on its width axis.
    dir = freeOpeningDir(o.free);
    t = o.free.thickness;
    left = right = t / 2;
  } else {
    const w = m.walls[o.wallId];
    if (!w) return null;
    const segLen = wallSegmentLength(m, o.wallId, o.segIndex)!;
    const a = w.baseline[o.segIndex];
    const b = w.baseline[o.segIndex + 1];
    dir = [(b[0] - a[0]) / segLen, (b[1] - a[1]) / segLen];
    t = wallThickness(m, w);
    ({ left, right } = wallOffsets(w.justification, t));
  }
  const n = normalLeft(dir);
  const at = (p: Vec2, along: number, across: number): Vec2 => [
    p[0] + dir[0] * along + n[0] * across,
    p[1] + dir[1] * along + n[1] * across,
  ];
  const s = Math.min(shrink, o.width / 2 - 1, t / 2 - 1);
  const corners: [Vec2, Vec2, Vec2, Vec2] = [
    at(span.start, s, left - s),
    at(span.end, -s, left - s),
    at(span.end, -s, -(right - s)),
    at(span.start, s, -(right - s)),
  ];
  const jambs: [[Vec2, Vec2], [Vec2, Vec2]] = [
    [at(span.start, 0, left), at(span.start, 0, -right)],
    [at(span.end, 0, left), at(span.end, 0, -right)],
  ];
  return { corners, jambs, dir, normal: n };
};

/**
 * The snap geometry of every opening of a wall: its two jamb lines (their ends
 * are the four corners of the opening in the wall band) and, for a hinged
 * door, the open leaf (hinge to tip), so the end of the swing line is a point
 * to land on. The arc is not snap geometry.
 */
export const openingJambSegments = (m: SceneModel, wallId: Id): [Vec2, Vec2][] => {
  const out: [Vec2, Vec2][] = [];
  for (const o of openingsOfWall(m, wallId)) {
    const quad = openingQuad(m, o);
    if (quad) out.push(quad.jambs[0], quad.jambs[1]);
    for (const swing of doorSwings(m, o)) out.push(swing.leaf);
  }
  return out;
};

/**
 * One rectangle per opening of a wall: its {@link openingQuad} pushed a
 * millimetre past both band faces, so a difference against the wall's band
 * polygon leaves the span open (the plan fill stops at the jambs, as the band
 * strokes do in {@link subtractOpeningsFromStrokes}).
 */
export const openingBandCutRings = (m: SceneModel, wallId: Id): Vec2[][] => {
  const out: Vec2[][] = [];
  for (const o of openingsOfWall(m, wallId)) {
    const quad = openingQuad(m, o);
    if (!quad) continue;
    const [c0, c1, c2, c3] = quad.corners; // c0, c1 on the left face; c2, c3 on the right
    const n = quad.normal;
    const across = (p: Vec2, d: number): Vec2 => [p[0] + n[0] * d, p[1] + n[1] * d];
    out.push([across(c3, -1), across(c2, -1), across(c1, 1), across(c0, 1)]);
  }
  return out;
};

/**
 * Subtract every opening's span from a wall's band strokes (the visible
 * linework `resolveWallBands` produced): stroke segments parallel to an
 * opening's wall segment and within its band cross-section lose the covered
 * interval; jamb lines are the renderer's/emitter's job (they come from
 * `openingQuad`). Non-parallel and out-of-band strokes pass through.
 */
export const subtractOpeningsFromStrokes = (
  m: SceneModel,
  wallId: Id,
  strokes: [Vec2, Vec2][],
): [Vec2, Vec2][] => {
  const w = m.walls[wallId];
  const openings = openingsOfWall(m, wallId);
  if (!w || openings.length === 0) return strokes;
  const t = wallThickness(m, w);
  const { left, right } = wallOffsets(w.justification, t);
  const EPS_PERP = 1; // mm tolerance across the band
  const EPS_PAR = 1e-6;

  interface Cut {
    origin: Vec2;
    dir: Vec2;
    s0: number;
    s1: number;
  }
  const cuts: Cut[] = [];
  for (const o of openings) {
    if (isFreeOpening(o)) continue;
    const segLen = wallSegmentLength(m, o.wallId, o.segIndex);
    if (segLen === null || segLen === 0 || !isOpeningDrawable(o)) continue;
    const a = w.baseline[o.segIndex];
    const b = w.baseline[o.segIndex + 1];
    const dir: Vec2 = [(b[0] - a[0]) / segLen, (b[1] - a[1]) / segLen];
    cuts.push({ origin: a, dir, s0: o.distance, s1: o.distance + o.width });
  }

  let out = strokes;
  for (const cut of cuts) {
    const next: [Vec2, Vec2][] = [];
    const n = normalLeft(cut.dir);
    for (const [p, q] of out) {
      const sd: Vec2 = [q[0] - p[0], q[1] - p[1]];
      const sdLen = Math.hypot(sd[0], sd[1]);
      const parallel = sdLen > 0 && Math.abs((sd[0] * cut.dir[1] - sd[1] * cut.dir[0]) / sdLen) < EPS_PAR;
      const perp = (p[0] - cut.origin[0]) * n[0] + (p[1] - cut.origin[1]) * n[1];
      const inBand = perp > -right - EPS_PERP && perp < left + EPS_PERP;
      if (!parallel || !inBand) {
        next.push([p, q]);
        continue;
      }
      const tp = (p[0] - cut.origin[0]) * cut.dir[0] + (p[1] - cut.origin[1]) * cut.dir[1];
      const tq = (q[0] - cut.origin[0]) * cut.dir[0] + (q[1] - cut.origin[1]) * cut.dir[1];
      const lo = Math.min(tp, tq);
      const hi = Math.max(tp, tq);
      if (hi <= cut.s0 || lo >= cut.s1) {
        next.push([p, q]);
        continue;
      }
      // Reconstruct kept sub-intervals along the stroke's own line.
      const pointAt = (tt: number): Vec2 => {
        const f = (tt - tp) / (tq - tp);
        return [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f];
      };
      const keep: [number, number][] = [];
      if (lo < cut.s0) keep.push([lo, cut.s0]);
      if (hi > cut.s1) keep.push([cut.s1, hi]);
      for (const [ka, kb] of keep) {
        if (kb - ka > 0.5) next.push([pointAt(ka), pointAt(kb)]);
      }
    }
    out = next;
  }
  return out;
};

/**
 * Drop openings whose anchor is gone or no longer fits (deleted wall, removed
 * or shortened segment, arc-annotated segment). Baseline edits run through
 * many code paths, so this is the single self-healing invariant — call it
 * after any wall mutation (deleteWall does; renderers may defensively too).
 */
export const pruneOpenings = (m: SceneModel): void => {
  if (!m.openings) return;
  for (const o of Object.values(m.openings)) {
    if (isFreeOpening(o)) continue; // a free opening has no anchor to lose
    const segLen = wallSegmentLength(m, o.wallId, o.segIndex);
    if (segLen === null || o.distance < 0 || o.distance + o.width > segLen) {
      delete m.openings[o.id];
    }
  }
};

/** Tolerance (mm) for "same point / same length / still fits" in re-projection. */
const REPROJECT_EPS = 1e-6;

const sameBaseline = (a: SceneModel['walls'][Id], b: SceneModel['walls'][Id]): boolean =>
  a.baseline.length === b.baseline.length &&
  a.baseline.every((p, i) => p[0] === b.baseline[i][0] && p[1] === b.baseline[i][1]) &&
  JSON.stringify(a.baselineArcs ?? []) === JSON.stringify(b.baselineArcs ?? []);

/** Same vertex count, arcs and segment lengths: a rigid move/rotate/mirror. */
const rigidlyMoved = (a: SceneModel['walls'][Id], b: SceneModel['walls'][Id]): boolean => {
  if (a.baseline.length !== b.baseline.length) return false;
  if (JSON.stringify(a.baselineArcs ?? []) !== JSON.stringify(b.baselineArcs ?? [])) return false;
  for (let i = 0; i + 1 < a.baseline.length; i++) {
    const la = length(sub(a.baseline[i + 1], a.baseline[i]));
    const lb = length(sub(b.baseline[i + 1], b.baseline[i]));
    if (Math.abs(la - lb) > REPROJECT_EPS) return false;
  }
  return true;
};

/** Whether `o` sits inside its (straight) segment and clear of its siblings. */
const openingFits = (m: SceneModel, o: HostedOpening): string | null => {
  const segLen = wallSegmentLength(m, o.wallId, o.segIndex);
  if (segLen === null) return `its wall run ${o.segIndex} is gone or curved`;
  if (o.distance < -REPROJECT_EPS || o.distance + o.width > segLen + REPROJECT_EPS)
    return `it needs ${Math.round(o.width)} mm and the run is ${Math.round(segLen)} mm`;
  for (const other of openingsOnSegment(m, o.wallId, o.segIndex)) {
    if (other.id === o.id || isFreeOpening(other) || !isOpeningDrawable(other)) continue;
    if (o.distance < other.distance + other.width - REPROJECT_EPS && other.distance < o.distance + o.width - REPROJECT_EPS)
      return `it would overlap ${other.kind} ${other.id}`;
  }
  return null;
};

/**
 * Post-commit pass (BIMCraft adoption scan item 1): openings follow their wall
 * through every baseline edit. For each wall whose baseline changed between
 * `before` and `after`, each opening keeps its place in the world:
 * - a rigid move/rotate/mirror (same runs, same lengths) keeps segIndex + distance;
 * - otherwise the opening's old world centre is projected onto the same run
 *   (node move, push-pull). Since v77 a wall is one run, so there is no other
 *   run to re-find; an opening that changes wall (split, merge) is placed by
 *   the verb that moved it.
 * Openings of deleted walls are dropped. Mutates `after.openings`. Returns null,
 * or a refusal message naming the first opening that no longer fits (the caller
 * then discards the edit). An opening that was already invalid before the edit
 * is dropped instead of blocking it (self-healing, like {@link pruneOpenings}).
 */
export const reprojectOpenings = (before: SceneModel, after: SceneModel): string | null =>
  reprojectOpeningsW(before, inPlaceWriter(after));

/** {@link reprojectOpenings} through a writer (the commit's pass, incremental scale stage 4). */
export const reprojectOpeningsW = (before: SceneModel, wr: Writes): string | null => {
  const after = wr.model;
  if (!after.openings) return null;
  const touched = new Set<Id>();
  for (const o of Object.values(after.openings)) {
    // A free opening has no wall to follow, and must not be taken for one whose wall was deleted.
    if (isFreeOpening(o)) continue;
    const w = after.walls[o.wallId];
    if (!w) {
      wr.remove('openings', o.id);
      continue;
    }
    // A record that is not drawn keeps its numbers (a load keeps it to be mended).
    if (!isOpeningDrawable(o)) continue;
    const wOld = before.walls[o.wallId];
    const oOld0 = before.openings?.[o.id];
    // A free opening a verb hosted in this edit is placed by that verb: checked like a wall change.
    const oOld = oOld0 && !isFreeOpening(oOld0) ? oOld0 : undefined;
    const hostedNow = !!oOld0 && isFreeOpening(oOld0);
    // An opening a verb moved to another wall (split, merge) is placed by that
    // verb, but still checked: it must fit where it landed.
    const changedWall = hostedNow || (!!oOld && oOld.wallId !== o.wallId);
    if (!changedWall && (!wOld || sameBaseline(wOld, w))) continue;
    touched.add(o.id);
    if (!oOld || !wOld || changedWall || rigidlyMoved(wOld, w)) continue;
    const a0 = wOld.baseline[oOld.segIndex];
    const b0 = wOld.baseline[oOld.segIndex + 1];
    const len0 = a0 && b0 ? length(sub(b0, a0)) : 0;
    if (!a0 || !b0 || len0 === 0) continue; // stale before the edit; the fit check decides
    const t0 = oOld.distance + oOld.width / 2;
    const centre: Vec2 = [a0[0] + ((b0[0] - a0[0]) * t0) / len0, a0[1] + ((b0[1] - a0[1]) * t0) / len0];

    // Since v77 a wall is one run and no edit changes its vertex count (a new
    // node splits the wall, `splitWallAt`), so the opening stays on its run and
    // its old centre is projected onto the run's new position.
    const i = Math.min(oOld.segIndex, w.baseline.length - 2);
    const a = w.baseline[i];
    const b = w.baseline[i + 1];
    const len = a && b ? length(sub(b, a)) : 0;
    if (len === 0) continue;
    const dir: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const t = (centre[0] - a[0]) * dir[0] + (centre[1] - a[1]) * dir[1];
    // Write only if different (identity spine): an opening that keeps its spot keeps its record.
    const distance = Math.round((t - o.width / 2) * 1e6) / 1e6;
    if (!Object.is(o.segIndex, i)) wr.edit('openings', o.id)!.segIndex = i;
    if (!Object.is(o.distance, distance)) wr.edit('openings', o.id)!.distance = distance;
  }
  for (const id of touched) {
    const o = after.openings![id];
    if (isFreeOpening(o)) continue;
    const why = openingFits(after, o);
    if (!why) continue;
    const old = before.openings?.[id];
    // Hosting a free opening that does not fit refuses the edit (the record was fine before it).
    if (!old || (!isFreeOpening(old) && openingFits(before, old) !== null)) {
      wr.remove('openings', id); // already broken before this edit: heal, don't block
      continue;
    }
    const wallName = after.walls[o.wallId]?.name;
    return `Edit refused: ${o.kind} ${o.id} on wall ${wallName ? `"${wallName}"` : o.wallId} would no longer fit (${why}). Move or delete the ${o.kind} first.`;
  }
  return null;
};
