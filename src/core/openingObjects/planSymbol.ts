/**
 * The plan symbol of a typed opening, derived from the type's own 3D model
 * (doors and windows as object types, v81). Pure.
 *
 * The owner's rule: plan and 3D cannot disagree. A typed opening's moving
 * parts come from the motion analysis (motion.ts): the type evaluated closed,
 * at OpenAngle 90 and slid by OpenSlide, each part's rigid motion classified.
 * A door part that turns about a vertical line is a moving leaf part; its
 * pivot is the fixed point of that turn. Parts that share a pivot (within
 * {@link PIVOT_TOL}) form one leaf: a Dutch door's two stacked leaves are one,
 * a French pair is two. Each leaf draws as the union of its parts' own plan
 * footprints (a convex hull per part, never across parts) turned exactly 90
 * degrees about the pivot, solid, plus one dashed quarter arc from the open
 * tip back to the closed tip. So a slab reads as a rectangle and a lever as a
 * small bump, and a Dutch top leaf held open past the bottom one draws where
 * the 3D has it. A door with no part that turns is a false door (or a fixed
 * panel) and draws no swing.
 *
 * The body is every other part of the closed type cut by a horizontal plane
 * (doors at min(1000, Height - 1) above the sill, windows at half the height),
 * as closed loops, so frames, sidelights, mullions, glass and sliding panels
 * on their tracks show in plan where the 3D has them. Each panel that slides
 * along the opening (a patio door, a sliding sash) adds an arrow on its own
 * track pointing the way it opens (solid, an open head of two strokes). A
 * window draws no swing (convention), even when a sash is hinged: its closed
 * sashes are in the body.
 *
 * Everything is derived in the type's local frame (X along the opening from
 * the hinge jamb, Y toward the swing side) and cached; the world symbol is
 * that local symbol mapped through the opening's host frame, so the flips and
 * the wall's justification follow for free.
 */
import type { Id, OpeningKind, OpeningObjectType, Parameter, SceneModel, WallOpening } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { MeshData } from '../mesh/extrude';
import { meshSectionCut } from '../geometry/meshSection';
import { polyBool } from '../blocks/polygon-boolean-2d';
import type { MultiPoly } from '../geometry/polyTypes';
import type { DoorSwing, OpeningPlanSymbol } from '../wall/openings';
import { hostFramePoint, openingHostFrame, type OpeningHostFrame } from './hostFrame';
import type { OpeningHostSize, OpeningPart } from './resolve';
import { clearOpeningMotionCache, openingTypeKey, openingTypeMotion, panelPlanArrow, PIVOT_TOL, type OpeningMotion } from './motion';
import { TracedCache } from './paramReads';

export { PIVOT_TOL } from './motion';
/** The segments of the arc tessellation (the coded symbol uses the same). */
const SWING_STEPS = 12;
/** How high a door is cut in plan (mm above its sill), at most. */
export const DOOR_CUT_HEIGHT = 1000;

/** One leaf in the local frame. */
export interface DerivedLeaf {
  /** The vertical line the leaf turns about (local plan point). */
  pivot: Vec2;
  /** +1 when OpenAngle turns the leaf counter-clockwise in local plan (+X toward +Y), -1 otherwise. */
  sign: 1 | -1;
  /** Where the closed leaf ends: its vertex farthest from the pivot along the opening. */
  closedTip: Vec2;
  /** The closed tip turned 90 degrees about the pivot. */
  openTip: Vec2;
  /** Pivot to tip (mm). */
  radius: number;
  /**
   * Plan outline of the leaf opened at 90 degrees: the outer rings of the
   * union of its parts' own footprints, each turned about the pivot, first
   * point not repeated. A slab reads as a rectangle and a handle as a small
   * bump; two leaves held at different angles on one hinge (a Dutch door with
   * its top open) draw where each one is.
   */
  outlines: Vec2[][];
  /** Quarter arc from the open tip to the closed tip ({@link SWING_STEPS} + 1 points). */
  arc: Vec2[];
  /** The keys of the resolver parts that form the leaf. */
  partKeys: string[];
  /** Closed plan footprint (convex hull) of each leaf part, by key. */
  closedFootprints: Record<string, Vec2[]>;
  /** The same footprints turned 90 degrees about the pivot, by key: what {@link outlines} unites. */
  openFootprints: Record<string, Vec2[]>;
}

/** One body part cut in plan, in the local frame. */
export interface DerivedBodyCut {
  key: string;
  /** Closed loops, first point not repeated. */
  loops: Vec2[][];
}

/** The plan symbol of a type at one size, in the local frame. */
export interface DerivedPlanLocal {
  leaves: DerivedLeaf[];
  body: DerivedBodyCut[];
  /** The sliding arrows: shaft and head polylines of every panel that slides along X. */
  arrows: Vec2[][];
  /** Local Z (above the sill) the body is cut at. */
  cutZ: number;
}

/** Convex hull (Andrew's monotone chain), counter-clockwise, first point not repeated. */
export const convexHull = (points: Vec2[]): Vec2[] => {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Vec2[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-9) lower.pop();
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-9) upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
};

const planPoints = (mesh: MeshData): Vec2[] => {
  const out: Vec2[] = [];
  for (let i = 0; i < mesh.positions.length; i += 3) out.push([mesh.positions[i], mesh.positions[i + 1]]);
  return out;
};

const turn = (p: Vec2, pivot: Vec2, angle: number): Vec2 => {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dx = p[0] - pivot[0];
  const dy = p[1] - pivot[1];
  return [pivot[0] + c * dx - s * dy, pivot[1] + s * dx + c * dy];
};

/**
 * The outer rings of the union of plan footprints (open rings), through the
 * polygon-boolean-2d slot as view/planCut.ts does. Footprints are snapped to
 * a micrometre grid and deduplicated first (identical rings, which stacked
 * rails give, and near-coincident turned edges are what the incumbent library
 * chokes on); degenerate ones (under three points) are left out. When the
 * one-shot union refuses, the rings are united one at a time, and a ring the
 * boolean still refuses is drawn on its own: never a line where no part is.
 */
export const unionOutlines = (rings: Vec2[][]): Vec2[][] => {
  const snap = (v: number) => Math.round(v * 1000) / 1000;
  const seen = new Set<string>();
  const pieces: Vec2[][] = [];
  for (const ring of rings) {
    if (ring.length < 3) continue;
    const s = ring.map((p): Vec2 => [snap(p[0]), snap(p[1])]);
    const key = s.map((p) => `${p[0]},${p[1]}`).join(';');
    if (seen.has(key)) continue;
    seen.add(key);
    pieces.push(s);
  }
  if (pieces.length <= 1) return pieces;
  const all = polyBool(
    'union',
    [{ outer: pieces[0], holes: [] }],
    pieces.slice(1).map((outer) => ({ outer, holes: [] })),
  );
  if (all.ok) return all.value.map((p) => p.outer);
  let acc: MultiPoly = [{ outer: pieces[0], holes: [] }];
  const alone: Vec2[][] = [];
  for (const outer of pieces.slice(1)) {
    const r = polyBool('union', acc, [{ outer, holes: [] }]);
    if (r.ok) acc = r.value;
    else alone.push(outer);
  }
  return [...acc.map((p) => p.outer), ...alone];
};

/** Loops of a mesh cut by the horizontal plane z = cutZ, in plan (x, y). */
export const meshPlanLoops = (mesh: MeshData, cutZ: number): Vec2[][] => {
  const src = mesh.positions;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 2; i < src.length; i += 3) {
    lo = Math.min(lo, src[i]);
    hi = Math.max(hi, src[i]);
  }
  if (!(lo <= cutZ && hi >= cutZ)) return [];
  // Swap Y and Z so the section slicer's vertical plane w = 0 is z = cutZ (as view/planCut.ts does).
  const positions = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    positions[i] = src[i];
    positions[i + 1] = src[i + 2];
    positions[i + 2] = src[i + 1];
  }
  return meshSectionCut({ positions, indices: mesh.indices }, { origin: [0, cutZ], h: [1, 0], n: [0, 1] }).loops;
};

/** The plan cut height of a type (mm above its sill). */
export const openingPlanCutHeight = (kind: OpeningKind, height: number): number =>
  kind === 'window' ? height / 2 : Math.max(0, Math.min(DOOR_CUT_HEIGHT, height - 1));

/** Derive the local plan symbol from a type's motion analysis (uncached). */
export const derivePlanLocal = (motion: OpeningMotion, kind: OpeningKind, height: number): DerivedPlanLocal => {
  type Mover = { part: OpeningPart; pivot: Vec2; angle: number };
  const movers: Mover[] = [];
  const bodyParts: OpeningPart[] = [];
  for (const p of motion.closed) {
    const m = motion.parts.get(p.key);
    if (kind === 'door' && m?.kind === 'turn') movers.push({ part: p, pivot: m.pivot, angle: m.angle });
    else bodyParts.push(p);
  }
  // One leaf per pivot.
  const groups: Mover[][] = [];
  for (const mv of movers) {
    const g = groups.find((gr) => Math.hypot(gr[0].pivot[0] - mv.pivot[0], gr[0].pivot[1] - mv.pivot[1]) <= PIVOT_TOL);
    if (g) g.push(mv);
    else groups.push([mv]);
  }
  const leaves = groups.map((g): DerivedLeaf => {
    const pivot: Vec2 = [g.reduce((s, mv) => s + mv.pivot[0], 0) / g.length, g.reduce((s, mv) => s + mv.pivot[1], 0) / g.length];
    const sign: 1 | -1 = g[0].angle >= 0 ? 1 : -1;
    const quarter = (sign * Math.PI) / 2;
    const closedFootprints: Record<string, Vec2[]> = {};
    const openFootprints: Record<string, Vec2[]> = {};
    const pts: Vec2[] = [];
    for (const mv of g) {
      const pp = planPoints(mv.part.mesh);
      const hull = convexHull(pp);
      closedFootprints[mv.part.key] = hull;
      openFootprints[mv.part.key] = hull.map((p) => turn(p, pivot, quarter));
      pts.push(...pp);
    }
    // The closed leaf runs from the pivot toward +X when OpenAngle turns it
    // counter-clockwise, toward -X otherwise: its tip is the vertex farthest
    // from the pivot that way, the one nearest the pivot's line across the
    // wall when several tie (so a handle standing proud of the face is not
    // it). Measured one way only, so a second leaf on the hinge that is held
    // open past 90 degrees (a Dutch door's top) cannot give the tip.
    let reach = -Infinity;
    for (const p of pts) reach = Math.max(reach, sign * (p[0] - pivot[0]));
    let closedTip: Vec2 = pts[0];
    let across = Infinity;
    for (const p of pts) {
      if (sign * (p[0] - pivot[0]) < reach - 0.5) continue;
      const d = Math.abs(p[1] - pivot[1]);
      if (d < across) {
        across = d;
        closedTip = p;
      }
    }
    closedTip = [closedTip[0], closedTip[1]];
    const radius = Math.hypot(closedTip[0] - pivot[0], closedTip[1] - pivot[1]);
    const openTip = turn(closedTip, pivot, quarter);
    const a0 = Math.atan2(openTip[1] - pivot[1], openTip[0] - pivot[0]);
    const arc: Vec2[] = [];
    for (let i = 0; i <= SWING_STEPS; i++) {
      const ang = a0 - (quarter * i) / SWING_STEPS;
      arc.push([pivot[0] + Math.cos(ang) * radius, pivot[1] + Math.sin(ang) * radius]);
    }
    arc[0] = [openTip[0], openTip[1]];
    arc[SWING_STEPS] = [closedTip[0], closedTip[1]];
    const outlines = unionOutlines(Object.values(openFootprints));
    return { pivot, sign, closedTip, openTip, radius, outlines, arc, partKeys: g.map((mv) => mv.part.key), closedFootprints, openFootprints };
  });
  const cutZ = openingPlanCutHeight(kind, height);
  const body = bodyParts
    .map((p) => ({ key: p.key, loops: meshPlanLoops(p.mesh, cutZ) }))
    .filter((b) => b.loops.length > 0);
  const arrows = motion.panels.flatMap(panelPlanArrow);
  return { leaves, body, arrows, cutZ };
};

// --- Caches (bounded, oldest first) ------------------------------------------------

/**
 * Entries each cache keeps: every opening of a large model, a few sizes each.
 * Both key on the parameters the evaluations under them read (paramReads.ts).
 */
export const PLAN_CACHE_MAX = 4096;
const localCache = new TracedCache<DerivedPlanLocal>(PLAN_CACHE_MAX);
const worldCache = new TracedCache<TypedPlanSymbol>(PLAN_CACHE_MAX);
let derivations = 0;

/** Drop every cached plan symbol and the motion analyses under them (tests). */
export const clearOpeningPlanCache = (): void => {
  localCache.clear();
  worldCache.clear();
  clearOpeningMotionCache();
};

/** How many uncached local derivations have run since load (tests: a warm pass adds none). */
export const openingPlanDerivationCount = (): number => derivations;

const r6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/** The local symbol's key without the parameters. */
const localKey = (
  type: OpeningObjectType,
  host: OpeningHostSize,
  values: Record<Id, number> | undefined,
  kind: OpeningKind,
): string => `${kind}|${openingTypeKey(type, host, values)}`;

/**
 * The local plan symbol of a type at a host size (cached): the motion
 * analysis and its evaluations come from their own caches.
 */
export const openingTypePlanLocal = (
  type: OpeningObjectType,
  host: OpeningHostSize,
  values: Record<Id, number> | undefined,
  parameters: Record<Id, Parameter>,
  kind: OpeningKind,
): DerivedPlanLocal => {
  return localCache.getOrCompute(localKey(type, host, values, kind), parameters, () => {
    derivations++;
    return derivePlanLocal(openingTypeMotion(type, host, values, parameters), kind, host.height);
  });
};

/** A typed opening's derived plan symbol in world coordinates. */
export type TypedPlanSymbol = OpeningPlanSymbol & { swings: DoorSwing[] };

/** Map a local plan point through the host frame. */
const toWorld = (f: OpeningHostFrame, p: Vec2): Vec2 => {
  const w = hostFramePoint(f, p[0], p[1], 0);
  return [w[0], w[1]];
};

/** Map a world plan point back into the host frame's local plan (tests, the flex gate). */
export const hostFrameLocal = (f: OpeningHostFrame, p: Vec2): Vec2 => {
  const dx = p[0] - f.origin[0];
  const dy = p[1] - f.origin[1];
  const c = Math.cos(f.angle);
  const s = Math.sin(f.angle);
  return [(c * dx + s * dy) * f.scale[0], (-s * dx + c * dy) * f.scale[1]];
};

const closeLoop = (loop: Vec2[]): Vec2[] => (loop.length ? [...loop, loop[0]] : loop);

/**
 * The plan symbol of a typed opening derived from its type's 3D model: each
 * leaf opened at 90 degrees (solid outline) with its dashed quarter arc, the
 * body cut solid, each sliding panel's arrow solid, and for a window in a
 * wall the two wall face lines. `swings` gives each leaf as hinge-to-open-tip plus arc for
 * the hover-pick, the snap and the move ghost. Null when the opening is
 * untyped, its type is missing or its wall span is invalid (callers then draw
 * the coded symbol).
 */
export const typedOpeningPlanSymbol = (m: SceneModel, o: WallOpening): TypedPlanSymbol | null => {
  if (!o.typeId) return null;
  const type = m.openingTypes?.[o.typeId];
  if (!type) return null;
  const f = openingHostFrame(m, o);
  if (!f) return null;
  const host = { width: f.width, height: f.height, thickness: f.thickness };
  const lKey = localKey(type, host, o.values, o.kind);
  const wKey = [lKey, r6(f.origin[0]), r6(f.origin[1]), r6(f.angle), f.scale[0], f.scale[1], f.hosted ? 'w' : 'f'].join('|');
  return worldCache.getOrCompute(wKey, m.parameters, () => worldSymbol(f, o.kind, openingTypePlanLocal(type, host, o.values, m.parameters, o.kind)));
};

/** Place a local plan symbol by the host frame. */
const worldSymbol = (f: OpeningHostFrame, kind: OpeningKind, local: DerivedPlanLocal): TypedPlanSymbol => {
  const solid: Vec2[][] = [];
  const dashed: Vec2[][] = [];
  const swings: DoorSwing[] = [];
  if (kind === 'window' && f.hosted) {
    // The wall below the sill seen in plan: its two face lines across the hole.
    // A free window (v118) stands in no wall: its own body draws its outline.
    const t = f.thickness / 2;
    solid.push([toWorld(f, [0, t]), toWorld(f, [f.width, t])], [toWorld(f, [0, -t]), toWorld(f, [f.width, -t])]);
  }
  for (const b of local.body) for (const loop of b.loops) solid.push(closeLoop(loop.map((p) => toWorld(f, p))));
  for (const leaf of local.leaves) {
    for (const ring of leaf.outlines) solid.push(closeLoop(ring.map((p) => toWorld(f, p))));
    const arc = leaf.arc.map((p) => toWorld(f, p));
    dashed.push(arc);
    swings.push({ leaf: [toWorld(f, leaf.pivot), toWorld(f, leaf.openTip)], arc });
  }
  for (const pl of local.arrows) solid.push(pl.map((p) => toWorld(f, p)));
  return { solid, dashed, swings };
};
