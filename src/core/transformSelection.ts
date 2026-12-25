/**
 * Rigid transform of a whole **selection** — the engine behind the Move / Rotate
 * selection commands. A selection can mix many kinds at once (loose edges, solids,
 * walls, terrains, groups, text); this applies one rigid op (translation, or
 * rotation about a pivot) to every member so the set moves as a single body.
 *
 * Frame: the op runs in the **active editing context's frame** — top level = world,
 * inside a group = that group's local frame. This is consistent because a selection
 * never mixes top-level units with a group's inner edges (group units are only
 * selectable at top level; inside a group you only ever box-select its own edges).
 *
 * Like the other mutating helpers (model.ts / group.ts), every function mutates and
 * returns the model so it composes inside the store's `commit()` transform (which
 * hands in a deep clone, so in-place reassignment is safe).
 */

import { type SceneModel, type Id, type LevelVisible, LEVEL_0_ID, isFreeOpening } from './types';
import { type Vec2 } from './geometry/vec2';
import { type Transform, applyTransform, invertTransform } from './geometry/transform';
import { type SnapEdge, filledRegionEdgeIds, terrainRegionEdgeIds, revolveEdgeIds, textBoxEdgeIds, buildLevelIndex, edgeIdsOnLevel, hiddenLayerEdgeIds, isLayerHidden, isShownOnLevel, isTextOnLevel } from './model';
import { extrusionEdgeIds, groupEdgeIds, groupEdgeIdsOnLevel, isGroupHidden, translateGroup, rotateGroup, contextEdgeIds } from './group';
import { type RenoContext, type RenovationAware, isRenoHidden, renoHiddenProfileIds } from './renovation';
import { stairStoreyRole } from './stairs/style';
import { roofHomeLevel } from './roofs/resolve';
import { freeformPlanLines } from './mesh/freeform';
import { structuralNeedsProjection } from './view/planProjection';
import { wallOutline } from './wall/outline';
import { doorSwings, openingJambSegments, openingQuad } from './wall/openings';
import { stairSnapSegments } from './stair';
import { structuralMembersOf, structuralOnStorey, structuralSnapSegments } from './structural';
import { railingOnStorey, railingSnapSegments, railingsOf } from './railings';
import { revolveFootprint } from './mesh/revolve';
import { importedFootprint } from './mesh/imported';
import { readSnapshot } from './cloneData';
import { roomsCarriedByWalls } from './rooms';
import { applyRampGeometry } from './parts/ramp';
import { mapAnnoPoints, moveElementTags, isKitAnno, kitAnnoPoints } from './annotation/annoKit';
import { lampEnds } from './lamp/plan';
import { type UnitRefs, noUnitRefs, transformUnits, unitOutlines, unitSegments } from './transformUnits';

const DEG2RAD = Math.PI / 180;

/** A normalised selection: every selectable kind as a flat id list.
 *  `importedModelIds` (v61) is optional so pre-existing literal constructors
 *  stay valid — treat absent as empty. */
export interface SelectionRefs extends UnitRefs {
  edgeIds: Id[];
  extrusionIds: Id[];
  revolveIds: Id[];
  wallIds: Id[];
  terrainIds: Id[];
  groupIds: Id[];
  annotationIds: Id[];
  filledRegionIds: Id[];
  importedModelIds?: Id[];
}

/** An all-empty selection (shared default for "no exclusions"). */
const EMPTY_REFS: SelectionRefs = {
  edgeIds: [],
  extrusionIds: [],
  revolveIds: [],
  wallIds: [],
  terrainIds: [],
  groupIds: [],
  annotationIds: [],
  filledRegionIds: [],
  importedModelIds: [],
};

/**
 * A fresh, all-empty {@link SelectionRefs}. Handy when a caller needs a complete
 * refs object to drop just one element (e.g. `{ ...emptySelectionRefs(), groupIds: [id] }`)
 * without sharing/mutating the internal default.
 */
export const emptySelectionRefs = (): SelectionRefs => ({
  edgeIds: [],
  extrusionIds: [],
  revolveIds: [],
  wallIds: [],
  terrainIds: [],
  groupIds: [],
  annotationIds: [],
  filledRegionIds: [],
  importedModelIds: [],
});

/**
 * A rigid-or-reflective operation: slide by (dx, dy), rotate `deg` (CCW) about
 * `pivot`, or **mirror** across the line through `a`→`b`. Translation and rotation
 * are orientation-preserving (a {@link Transform}); mirror reverses handedness, so
 * it can't be expressed as a `Transform` and is applied via {@link reflectPoint}.
 */
export type TransformOp =
  | { kind: 'translate'; dx: number; dy: number }
  | { kind: 'rotate'; pivot: Vec2; deg: number }
  | { kind: 'mirror'; a: Vec2; b: Vec2 };

/** Scale a translate/rotate op by `frac` about its own reference (mirror is not
 *  arrayable, so it is returned unchanged). Used to build array increments. */
export const scaleTransformOp = (op: TransformOp, frac: number): TransformOp => {
  if (op.kind === 'translate') return { kind: 'translate', dx: op.dx * frac, dy: op.dy * frac };
  if (op.kind === 'rotate') return { kind: 'rotate', pivot: op.pivot, deg: op.deg * frac };
  return op;
};

/**
 * The **additional** copy ops for a SketchUp-style array of `n` total copies, given
 * a single copy already placed at `op`:
 *  - `'*'` (external / linear array): copies spaced by `op` — the placed copy is the
 *    1st, so this adds k·op for k = 2…n.
 *  - `'/'` (internal / divided array): copies subdivide `op` — the placed copy is the
 *    last, so this adds (k/n)·op for k = 1…n−1.
 * Returns n−1 ops (the already-placed copy fills the remaining slot); empty for n<2.
 */
export const arrayAdditionalOps = (op: TransformOp, mode: '*' | '/', n: number): TransformOp[] => {
  const out: TransformOp[] = [];
  if (!Number.isFinite(n) || n < 2) return out;
  if (mode === '*') for (let k = 2; k <= n; k++) out.push(scaleTransformOp(op, k));
  else for (let k = 1; k <= n - 1; k++) out.push(scaleTransformOp(op, k / n));
  return out;
};

/**
 * Reflect `p` across the infinite line through `a` and `b`. Degenerate axis
 * (a ≈ b) returns `p` unchanged. `reflected = 2·foot − p`, where `foot` is the
 * perpendicular projection of `p` onto the line.
 */
export const reflectPoint = (p: Vec2, a: Vec2, b: Vec2): Vec2 => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-9) return [p[0], p[1]];
  const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  const fx = a[0] + t * dx;
  const fy = a[1] + t * dy;
  return [2 * fx - p[0], 2 * fy - p[1]];
};

/** True when a selection holds nothing transformable. */
export const isEmptySelection = (r: SelectionRefs): boolean =>
  r.edgeIds.length === 0 &&
  r.extrusionIds.length === 0 &&
  r.revolveIds.length === 0 &&
  r.wallIds.length === 0 &&
  r.terrainIds.length === 0 &&
  r.groupIds.length === 0 &&
  r.annotationIds.length === 0 &&
  r.filledRegionIds.length === 0 &&
  (r.importedModelIds ?? []).length === 0 &&
  noUnitRefs(r);

/**
 * The single rigid {@link Transform} that maps a point under a translate/rotate
 * `op`. For a rotation about `pivot`, `world = pivot + R(θ)·(p − pivot)`, which
 * expands to a rotation by θ plus the translation below — so `applyTransform`
 * handles both ops uniformly. (Mirror is a reflection, not a rigid transform, so
 * it is excluded here and applied via {@link reflectPoint}.)
 */
const pointTransform = (op: Exclude<TransformOp, { kind: 'mirror' }>): Transform => {
  if (op.kind === 'translate') return { position: [op.dx, op.dy], rotation: 0 };
  const rad = op.deg * DEG2RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const [px, py] = op.pivot;
  return { position: [px - (c * px - s * py), py - (s * px + c * py)], rotation: rad };
};

/** Apply `op` to every member of `refs` (rigid, or a reflection for mirror).
 *  Mutates `m`; returns it. */
export const transformSelection = (m: SceneModel, refs: SelectionRefs, op: TransformOp): SceneModel => {
  // Mirror is a reflection (not a rigid `Transform`), so it uses `reflectPoint`;
  // translate/rotate share the single point `Transform`.
  const move: (p: Vec2) => Vec2 =
    op.kind === 'mirror'
      ? (p) => reflectPoint(p, op.a, op.b)
      : ((t) => (p: Vec2) => applyTransform(t, p))(pointTransform(op));
  // Mirror-line angle (radians): a heading θ reflects to `2φ − θ` (used for text).
  const mirrorPhi = op.kind === 'mirror' ? Math.atan2(op.b[1] - op.a[1], op.b[0] - op.a[0]) : 0;

  // Edges: loose edges + every edge of a selected solid, each moved exactly once
  // (a solid's profile edges are never also "loose", but de-dupe to be safe).
  const edgeIds = new Set<Id>(refs.edgeIds);
  for (const id of refs.extrusionIds) for (const eid of extrusionEdgeIds(m, id)) edgeIds.add(eid);
  for (const id of refs.filledRegionIds) for (const eid of filledRegionEdgeIds(m, id)) edgeIds.add(eid);
  for (const id of refs.revolveIds) for (const eid of revolveEdgeIds(m, id)) edgeIds.add(eid);
  // A text box's outline (v112) travels with its note, as a fill's does.
  for (const id of refs.annotationIds) for (const eid of textBoxEdgeIds(m, id)) edgeIds.add(eid);
  for (const id of edgeIds) {
    const e = m.edges[id];
    if (!e) continue;
    e.start = move(e.start);
    e.end = move(e.end);
    // A reflection turns an arc's direction round: start -> end now runs the other way about the centre.
    if (op.kind === 'mirror' && e.sweep !== undefined && e.sweep !== 0) e.sweep = -e.sweep;
  }

  // Links whose BOTH endpoints just reflected: a reflection flips handedness, so
  // a stored offset `side` (left/right of the reference's direction) now names
  // the geometrically opposite side — without flipping it, the next solve snaps
  // the dependent through its reference (the mirrored solid inverts, dev-note
  // 2026-07-17). A rigid link's stored offset VECTOR reflects the same way.
  // Links with only one endpoint in the set keep their stored relation — the
  // mirror genuinely changed which side the dependent is on.
  if (op.kind === 'mirror') {
    const reflectVec = (v: Vec2): Vec2 => {
      const base = move(op.a);
      const tip = move([op.a[0] + v[0], op.a[1] + v[1]]);
      return [tip[0] - base[0], tip[1] - base[1]];
    };
    for (const link of Object.values(m.links)) {
      if (!edgeIds.has(link.referenceEdgeId) || !edgeIds.has(link.dependentEdgeId)) continue;
      if (link.type === 'rigidOffset') link.offset = reflectVec(link.offset);
      else link.side = link.side === 'left' ? 'right' : 'left';
    }
  }

  // Wall-bound rooms whose every bounding wall moves travel with the walls
  // (found before the walls move; applied below), and so do selected rooms.
  const carriedRooms = new Set([...roomsCarriedByWalls(m, new Set(refs.wallIds)), ...(refs.roomIds ?? [])]);

  // Walls: rigid on the baseline polyline (body re-derives on resolve/render). A
  // mirror also swaps left/right justification so the band stays on the same
  // visual side of the reflected baseline (the left normal flips under reflection).
  // A typed wall (v96) toggles its skin order for the same reason, so the first
  // skin stays on the reflected face.
  for (const id of refs.wallIds) {
    const w = m.walls[id];
    if (!w) continue;
    w.baseline = w.baseline.map(move);
    if (op.kind === 'mirror') {
      if (w.justification === 'left') w.justification = 'right';
      else if (w.justification === 'right') w.justification = 'left';
      if (w.wallTypeId) {
        if (w.typeFlipped) delete w.typeFlipped;
        else w.typeFlipped = true;
      }
    }
  }
  // Carried rooms: seed, kept outline and holes move as points. A mirror
  // reverses each ring so the outline stays CCW and the holes CW.
  for (const id of carriedRooms) {
    const r = m.rooms?.[id];
    if (!r) continue;
    const ring = (pts: Vec2[]): Vec2[] => {
      const next = pts.map(move);
      return op.kind === 'mirror' ? next.reverse() : next;
    };
    if (r.seed) r.seed = move(r.seed);
    r.boundary = ring(r.boundary);
    if (r.holes) r.holes = r.holes.map(ring);
  }
  // Hosted openings ride on segIndex/distance, which a reflection preserves (the
  // vertex order is kept); only the swing side flips with the reflected normal.
  if (op.kind === 'mirror' && refs.wallIds.length > 0) {
    const mirrored = new Set(refs.wallIds);
    for (const o of Object.values(m.openings ?? {})) {
      if (isFreeOpening(o) || !mirrored.has(o.wallId)) continue;
      if (o.flipSwing) delete o.flipSwing;
      else o.flipSwing = true;
    }
  }

  // Terrains: move XY of every authored point, preserving each Z (elevation).
  for (const id of refs.terrainIds) {
    const ter = m.terrains[id];
    if (!ter) continue;
    ter.boundary = ter.boundary.map((p) => { const [x, y] = move([p[0], p[1]]); return [x, y, p[2]]; });
    // Every sub-part travels with the terrain: contours, spot heights, material
    // region outlines, and mesh-hole rims (regions/holes were left behind before
    // - terrain parity audit).
    for (const c of Object.values(ter.contours)) {
      c.points = c.points.map((p) => { const [x, y] = move([p[0], p[1]]); return [x, y, p[2]]; });
    }
    for (const sp of Object.values(ter.points)) {
      const [x, y] = move([sp.position[0], sp.position[1]]);
      sp.position = [x, y, sp.position[2]];
    }
    for (const r of Object.values(ter.regions ?? {})) {
      r.outline = r.outline.map((p) => move([p[0], p[1]]));
      // The outline's real edges travel too — they are the source the post-
      // resolve mirror re-derives the polygon from (and they carry the per-edge
      // pens / per-view hiding that must survive a move).
      for (const eid of terrainRegionEdgeIds(m, r)) {
        const e = m.edges[eid];
        if (!e) continue;
        e.start = move(e.start);
        e.end = move(e.end);
      }
    }
    if (ter.holes) {
      ter.holes = ter.holes.map((h) => h.map((p) => { const [x, y] = move([p[0], p[1]]); return [x, y, p[2]] as typeof p; }));
    }
  }

  // Filled regions move via their profile edges (folded into `edgeIds` above).

  // Revolves: the section profile edges (folded into `edgeIds` above) carry the
  // body geometry; the axis travels with them. Move `axisOrigin` as a point and
  // rotate/reflect `axisDir` as a direction — a translation leaves a direction
  // unchanged, which `move(o+dir) − move(o)` reproduces for every op. Under a
  // mirror the sweep handedness flips, so negate the fixed sweep to keep the body
  // on the same side of the reflected profile.
  //
  // Exact for any translate, and for full-lathe / plan-axis revolves under
  // rotate+mirror. A *partial* upright sweep is anchored to world +X (its mesh
  // measures φ from the world x-axis, not from `axisDir`), so rotating one spins
  // its centre about the pivot but not its opening — a follow-up needs a stored
  // start-phase to make that fully rigid.
  for (const id of refs.revolveIds) {
    const r = m.revolves[id];
    if (!r) continue;
    const o = r.axisOrigin;
    const tip = move([o[0] + r.axisDir[0], o[1] + r.axisDir[1]]);
    const no = move([o[0], o[1]]);
    r.axisOrigin = no;
    r.axisDir = [tip[0] - no[0], tip[1] - no[1]];
    if (op.kind === 'mirror') r.sweepAngle = -r.sweepAngle;
  }

  // Extrusions: profile edges carry the plan geometry (folded into `edgeIds`
  // above); a tilted solid (v59) additionally carries a hinge (`pivot` +
  // `axisDir`), moved/rotated the same way a revolve's axis is — `pivot` as a
  // point, `axisDir` as a direction (`move(o+dir) − move(o)`, which a
  // translation leaves unchanged). A mirror flips handedness, so the lean
  // negates to keep the solid leaning the same physical way relative to its
  // (now-reflected) profile.
  for (const id of refs.extrusionIds) {
    const ex = m.extrusions[id];
    if (!ex?.tilt) continue;
    const o = ex.tilt.pivot;
    const tip = move([o[0] + ex.tilt.axisDir[0], o[1] + ex.tilt.axisDir[1]]);
    const no = move([o[0], o[1]]);
    ex.tilt.pivot = no;
    ex.tilt.axisDir = [tip[0] - no[0], tip[1] - no[1]];
    if (op.kind === 'mirror') ex.tilt.angle = -ex.tilt.angle;
    // A ramp (v99) stores its run direction; map it as a direction and
    // re-derive the tilt from the moved outline so the record and the tilt agree.
    if (ex.part === 'ramp' && ex.ramp) {
      const d = ex.ramp.dir;
      const dTip = move([o[0] + d[0], o[1] + d[1]]);
      ex.ramp = { ...ex.ramp, dir: [dTip[0] - no[0], dTip[1] - no[1]] };
      applyRampGeometry(m, id);
    }
  }

  // Imported 3D models (v61): an O(1) placement edit — the mesh never changes
  // under translate/rotate, so the memoised plan projection and 3D geometry
  // survive. Rotation composes into the plan `rotation`. A mirror reflects the
  // origin, toggles the `mirrored` flag (an X-flip in the local frame, baked by
  // the oriented mesh), and re-aims the heading: reflecting a rotation θ across
  // a line at angle φ gives Refl(φ)·Rot(θ)·FlipX = Rot(2φ − θ + π), because
  // Refl(φ) = Rot(2φ)·FlipY and FlipY·Rot(θ) = Rot(−θ)·FlipY, with the leftover
  // FlipY·FlipX = Rot(π) folded into the heading. (Mirror is the one op that
  // re-keys the projection — the silhouette genuinely changes.)
  for (const id of refs.importedModelIds ?? []) {
    const im = m.importedModels[id];
    if (!im) continue;
    im.position = move(im.position);
    if (op.kind === 'rotate') im.rotation += op.deg * DEG2RAD;
    else if (op.kind === 'mirror') {
      im.rotation = 2 * mirrorPhi - im.rotation + Math.PI;
      if (im.mirrored) delete im.mirrored;
      else im.mirrored = true;
    }
  }

  // Stairs, beams and columns, roofs, railings and free openings (core/transformUnits.ts).
  transformUnits(m, refs, move, op.kind === 'mirror' ? { kind: 'mirror', phi: mirrorPhi } : op.kind === 'rotate' ? { kind: 'rotate', deg: op.deg } : { kind: 'translate' });

  // Groups: an O(1) transform edit (member geometry untouched). Mirror is skipped —
  // a group's `Transform` carries no reflection, so flipping an instance's contents
  // is a later milestone; the instance is left in place under a mirror.
  for (const id of refs.groupIds) {
    if (op.kind === 'translate') translateGroup(m, id, op.dx, op.dy);
    else if (op.kind === 'rotate') rotateGroup(m, id, op.pivot, op.deg);
  }

  // Tags of the moved walls, their openings, the moved rooms (selected or
  // carried), stairs, beams, columns, roofs and free openings go along, once
  // each (a selected tag moves with the selection below).
  const stairs = new Set(refs.stairIds ?? []);
  const structurals = new Set(refs.structuralIds ?? []);
  const roofs = new Set(refs.roofIds ?? []);
  const freeOpenings = new Set((refs.openingIds ?? []).filter((id) => {
    const o = m.openings?.[id];
    return !!o && isFreeOpening(o);
  }));
  if (refs.wallIds.length > 0 || carriedRooms.size > 0 || stairs.size > 0 || structurals.size > 0 || roofs.size > 0 || freeOpenings.size > 0) {
    const walls = new Set(refs.wallIds);
    const snap = readSnapshot(m);
    moveElementTags(
      m,
      (t) =>
        (t.kind === 'wall' && walls.has(t.id)) ||
        (t.kind === 'opening' && (freeOpenings.has(t.id) || walls.has(snap.openings?.[t.id]?.wallId ?? ''))) ||
        (t.kind === 'room' && carriedRooms.has(t.id)) ||
        (t.kind === 'stair' && stairs.has(t.id)) ||
        (t.kind === 'structural' && structurals.has(t.id)) ||
        (t.kind === 'roof' && roofs.has(t.id)),
      move,
      new Set(refs.annotationIds),
    );
  }

  // Text notes: move the anchor; a rotation also tilts the glyphs (rotation field
  // is radians, matching the renderer + group transform convention). A mirror
  // reflects the heading (2φ − θ) so the note re-orients about the mirror line.
  // Kit annotations (v97) and note leaders: every placed point moves; tag and
  // keynote text stays upright.
  for (const id of refs.annotationIds) {
    const a = m.annotations[id];
    if (!a) continue;
    // Site marks (v104): every point moves; a grid line or pipe turns with a rotation.
    if (a.kind === 'siteMark') {
      a.points = a.points.map((p) => move(p));
      continue;
    }
    // A spot level (v94) moves its cross; it re-reads the height where it lands.
    if (a.kind === 'spotLevel') {
      a.position = move(a.position);
      continue;
    }
    mapAnnoPoints(a, move);
    if (a.kind !== 'text') continue;
    a.position = move(a.position);
    if (op.kind === 'rotate') a.rotation = (a.rotation ?? 0) + op.deg * DEG2RAD;
    else if (op.kind === 'mirror') a.rotation = 2 * mirrorPhi - (a.rotation ?? 0);
  }

  return m;
};

/**
 * Every point of a selection in the **active context frame** (group units baked
 * through their own transform). Used for the move/rotate ghost bounding box and to
 * default a rotation pivot to the selection's centre.
 */
export const selectionWorldPoints = (m: SceneModel, refs: SelectionRefs): Vec2[] => {
  const pts: Vec2[] = [];
  const pushEdge = (id: Id) => {
    const e = m.edges[id];
    if (e) pts.push([e.start[0], e.start[1]], [e.end[0], e.end[1]]);
  };
  for (const id of refs.edgeIds) pushEdge(id);
  for (const id of refs.extrusionIds) for (const eid of extrusionEdgeIds(m, id)) pushEdge(eid);
  for (const id of refs.wallIds) {
    const w = m.walls[id];
    if (w) for (const p of w.baseline) pts.push([p[0], p[1]]);
  }
  for (const id of refs.terrainIds) {
    const ter = m.terrains[id];
    if (!ter) continue;
    for (const p of ter.boundary) pts.push([p[0], p[1]]);
    for (const c of Object.values(ter.contours)) for (const p of c.points) pts.push([p[0], p[1]]);
    for (const sp of Object.values(ter.points)) pts.push([sp.position[0], sp.position[1]]);
    for (const r of Object.values(ter.regions ?? {})) for (const p of r.outline) pts.push([p[0], p[1]]);
    for (const h of ter.holes ?? []) for (const p of h) pts.push([p[0], p[1]]);
  }
  for (const id of refs.groupIds) {
    const g = m.groups[id];
    if (!g) continue;
    for (const eid of groupEdgeIds(m, id)) {
      const e = m.edges[eid];
      if (e) pts.push(applyTransform(g.transform, e.start), applyTransform(g.transform, e.end));
    }
  }
  for (const id of refs.annotationIds) {
    const a = m.annotations[id];
    if (a && a.kind === 'text') {
      pts.push([a.position[0], a.position[1]]);
      for (const eid of textBoxEdgeIds(m, id)) pushEdge(eid);
    }
    else if (a && a.kind === 'spotLevel') pts.push([a.position[0], a.position[1]]);
    else if (a && a.kind === 'siteMark') for (const p of a.points) pts.push([p[0], p[1]]);
    else if (isKitAnno(a)) for (const p of kitAnnoPoints(a)) pts.push([p[0], p[1]]);
  }
  for (const id of refs.filledRegionIds) for (const eid of filledRegionEdgeIds(m, id)) pushEdge(eid);
  // Revolves have no plan linework — the ghost uses the derived footprint ring.
  for (const id of refs.revolveIds) {
    const r = m.revolves[id];
    if (r) for (const p of revolveFootprint(m, r)) pts.push([p[0], p[1]]);
  }
  // Imported models likewise ghost by their derived (world-placed) footprint.
  for (const id of refs.importedModelIds ?? []) {
    const im = m.importedModels[id];
    if (im) for (const p of importedFootprint(m, im)) pts.push([p[0], p[1]]);
  }
  for (const o of unitOutlines(m, refs)) for (const p of o.pts) pts.push([p[0], p[1]]);
  return pts;
};

/**
 * Detailed outline segments of a selection in the **active frame** — the real
 * geometry (edges, solid profiles, wall outlines, terrain boundary + contours,
 * group member edges baked through their transform), for a faithful move/rotate
 * ghost rather than a bounding box. Text anchors come from
 * {@link selectionTextAnchors} (drawn as zoom-scaled markers by the overlay).
 */
export const selectionSegments = (m: SceneModel, refs: SelectionRefs): [Vec2, Vec2][] => {
  const segs: [Vec2, Vec2][] = [];
  const edgeIds = new Set<Id>(refs.edgeIds);
  for (const id of refs.extrusionIds) for (const eid of extrusionEdgeIds(m, id)) edgeIds.add(eid);
  for (const id of edgeIds) {
    const e = m.edges[id];
    if (e) segs.push([[e.start[0], e.start[1]], [e.end[0], e.end[1]]]);
  }
  for (const id of refs.wallIds) {
    const w = m.walls[id];
    if (!w) continue;
    const ring = wallOutline(m, w);
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      segs.push([[a[0], a[1]], [b[0], b[1]]]);
    }
  }
  for (const id of refs.terrainIds) {
    const t = m.terrains[id];
    if (!t) continue;
    const bd = t.boundary;
    for (let i = 0; i < bd.length; i++) {
      const a = bd[i];
      const b = bd[(i + 1) % bd.length];
      segs.push([[a[0], a[1]], [b[0], b[1]]]);
    }
    for (const c of Object.values(t.contours)) {
      const pts = c.points;
      const lim = c.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < lim; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        segs.push([[a[0], a[1]], [b[0], b[1]]]);
      }
    }
  }
  for (const id of refs.groupIds) {
    const g = m.groups[id];
    if (!g) continue;
    for (const eid of groupEdgeIds(m, id)) {
      const e = m.edges[eid];
      if (e) segs.push([applyTransform(g.transform, e.start), applyTransform(g.transform, e.end)]);
    }
  }
  for (const id of refs.filledRegionIds) {
    for (const eid of filledRegionEdgeIds(m, id)) {
      const e = m.edges[eid];
      if (e) segs.push([[e.start[0], e.start[1]], [e.end[0], e.end[1]]]);
    }
  }
  for (const id of refs.annotationIds) {
    for (const eid of textBoxEdgeIds(m, id)) {
      const e = m.edges[eid];
      if (e) segs.push([[e.start[0], e.start[1]], [e.end[0], e.end[1]]]);
    }
  }
  // Revolves: outline the derived plan footprint ring as the ghost.
  for (const id of refs.revolveIds) {
    const r = m.revolves[id];
    if (!r) continue;
    const ring = revolveFootprint(m, r);
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      segs.push([[a[0], a[1]], [b[0], b[1]]]);
    }
  }
  // Imported models: outline the derived (world-placed) footprint ring.
  for (const id of refs.importedModelIds ?? []) {
    const im = m.importedModels[id];
    if (!im) continue;
    const ring = importedFootprint(m, im);
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      segs.push([[a[0], a[1]], [b[0], b[1]]]);
    }
  }
  segs.push(...unitSegments(m, refs));
  return segs;
};

/** Anchor points of every text note in a selection (active frame). */
export const selectionTextAnchors = (m: SceneModel, refs: SelectionRefs): Vec2[] => {
  const out: Vec2[] = [];
  for (const id of refs.annotationIds) {
    const a = m.annotations[id];
    if (a && a.kind === 'text') out.push([a.position[0], a.position[1]]);
  }
  return out;
};

/**
 * What the plan draws, for {@link allSnapCandidates}: geometry that is not on
 * screen must never be a snap target. Absent fields filter nothing.
 */
export interface SnapVisibility {
  /** The storey on screen; null = every storey (an open group or terrain, reveal). */
  levelId?: Id | null;
  hiddenLayerIds?: Record<Id, boolean>;
  /** The renovation filter, with the eye's hides folded in. */
  reno?: RenoContext | null;
  /** The parts plan on screen: it draws the storey's ceilings or footings, which a floor plan leaves out. */
  partsPlan?: 'ceiling' | 'footing' | null;
  /** Elements of another storey the plan cut draws here (a tall wall, a void's floor). */
  drawnIds?: ReadonlySet<Id>;
  /** The elements a running command moves: their ghost is on screen whatever their storey or layer. */
  inHand?: ReadonlySet<Id>;
  /** Unframed text box outlines (v112) not in hand: not drawn, so not snapped to. */
  offEdges?: ReadonlySet<Id>;
  /**
   * Stairs, beams, columns, railings and roofs, where their drawing rule differs
   * from the one above: reveal leaves their storey and status filter on, roofs
   * keep the storey and the eye's hides even in an open group, and a roof plan draws its roofs
   * (this storey's and those below) and none of the others.
   */
  placed?: { levelId: Id | null; reno: RenoContext | null; roofLevelId: Id | null; roofReno: RenoContext | null; roofPlan: boolean };
}

/**
 * Snap-target segments for **all** top-level elements (world frame): model edges,
 * group member edges baked to world, every wall baseline + outline, terrain
 * boundary + contours + spot points, text anchors, beams, columns, railings,
 * roofs, free forms, stairs, and the project origin — fed to
 * {@link snapAmong} so a moved/rotated selection can lock onto anything on the plan.
 * Pass `exclude` (a selection) to drop those elements so the geometry never snaps
 * to itself (used by Move; Rotate omits it so a pivot can land on the selection),
 * and `vis` to leave out what the plan does not draw.
 */
type Segs = readonly (readonly [readonly number[], readonly number[]])[];

// The solved outlines, kept per model: Push/pull and Split exclude what they
// carry, so they rebuild the list on every pointer move.
const placedSegsCache = new WeakMap<SceneModel, Map<Id, Segs>>();
const placedSegs = (m: SceneModel, id: Id, solve: () => Segs): Segs => {
  let byId = placedSegsCache.get(m);
  if (!byId) placedSegsCache.set(m, (byId = new Map()));
  let segs = byId.get(id);
  if (!segs) byId.set(id, (segs = solve()));
  return segs;
};

const snapCandidateCache = new WeakMap<SceneModel, { vis: SnapVisibility | undefined; out: SnapEdge[] }>();

export const allSnapCandidates = (m: SceneModel, exclude?: SelectionRefs, vis?: SnapVisibility): SnapEdge[] => {
  // The no-exclusion set is the move/push-pull snapping hot path (rebuilt every
  // pointer move): memoize it per model identity. `commit()` makes a new model
  // object per edit, so the WeakMap key changes and the list rebuilds lazily.
  // One `vis` is kept per model (compared by identity; the store keeps it stable).
  // Callers must treat the result as read-only (snapAmong/activeSnapCandidates do).
  const cacheable = !exclude;
  if (cacheable) {
    const cached = snapCandidateCache.get(m);
    if (cached && cached.vis === vis) return cached.out;
  }
  const levelId = vis?.levelId ?? null;
  const hiddenLayerIds = vis?.hiddenLayerIds ?? {};
  const reno = vis?.reno ?? null;
  const levelIndex = buildLevelIndex(m);
  const inHand = (id: Id): boolean => !!vis?.inHand?.has(id);
  const onLevel = (el: LevelVisible & { id: Id }): boolean =>
    levelId === null || isShownOnLevel(el, levelId, levelIndex) || !!vis?.drawnIds?.has(el.id);
  const shown = (el: LevelVisible & RenovationAware & { id: Id; layerId?: Id }): boolean =>
    inHand(el.id) || (onLevel(el) && !isLayerHidden(el.layerId, hiddenLayerIds) && !isRenoHidden(el, reno));
  // A placed element keeps its own storey rule (a column can pass through several).
  const placed = vis?.placed ?? { levelId, reno, roofLevelId: levelId, roofReno: reno, roofPlan: false };
  const placedShown = (el: RenovationAware & { id: Id; layerId?: Id }, onStorey: (l: Id) => boolean, isRoof = false): boolean => {
    if (inHand(el.id)) return true;
    if (placed.roofPlan && !isRoof) return false;
    const l = isRoof ? placed.roofLevelId : placed.levelId;
    return (l === null || onStorey(l) || !!vis?.drawnIds?.has(el.id)) && !isLayerHidden(el.layerId, hiddenLayerIds) && !isRenoHidden(el, isRoof ? placed.roofReno : placed.reno);
  };
  const pushPlaced = (id: Id, solve: () => Segs): void => {
    for (const [a, b] of placedSegs(m, id, solve)) out.push({ start: [a[0], a[1]], end: [b[0], b[1]] });
  };
  // Edges are drawn with their owner: the same three rules, as edge sets.
  const levelEdges = levelId === null ? null : edgeIdsOnLevel(m, levelId);
  const layerHiddenEdges = hiddenLayerEdgeIds(m, hiddenLayerIds);
  const renoHiddenProfiles = renoHiddenProfileIds(m, reno);
  const drawnEdges = new Set<Id>(); // on screen though off the storey
  const handEdges = new Set<Id>();
  if (vis) {
    for (const ex of Object.values(m.extrusions)) {
      const part = !!vis.partsPlan && ex.part === vis.partsPlan && (ex.levelId ?? LEVEL_0_ID) === levelId;
      if (inHand(ex.id)) for (const eid of extrusionEdgeIds(m, ex.id)) handEdges.add(eid);
      else if (part || vis.drawnIds?.has(ex.id)) for (const eid of extrusionEdgeIds(m, ex.id)) drawnEdges.add(eid);
    }
    for (const fr of Object.values(m.filledRegions))
      if (inHand(fr.id)) for (const eid of filledRegionEdgeIds(m, fr.id)) handEdges.add(eid);
    for (const id of vis.inHand ?? []) for (const eid of textBoxEdgeIds(m, id)) handEdges.add(eid);
  }
  const edgeShown = (id: Id): boolean => {
    if (inHand(id) || handEdges.has(id)) return true;
    if (vis?.offEdges?.has(id)) return false;
    if (levelEdges && !levelEdges.has(id) && !drawnEdges.has(id)) return false;
    const pid = m.edges[id]?.profileId;
    return !layerHiddenEdges.has(id) && !(pid && renoHiddenProfiles?.has(pid));
  };
  const ex = exclude ?? EMPTY_REFS;
  const exEdges = new Set<Id>(ex.edgeIds);
  for (const id of ex.extrusionIds) for (const eid of extrusionEdgeIds(m, id)) exEdges.add(eid);
  // A moving revolve's section profile edges travel with it — drop them so it
  // never snaps to itself (should any surface them as candidates).
  for (const id of ex.revolveIds) for (const eid of revolveEdgeIds(m, id)) exEdges.add(eid);
  // A moving terrain's region outline edges move with it — drop them from the
  // candidates so the terrain never snaps to itself.
  for (const id of ex.terrainIds) {
    const t = m.terrains[id];
    if (t) for (const r of Object.values(t.regions ?? {})) for (const eid of terrainRegionEdgeIds(m, r)) exEdges.add(eid);
  }
  const exWalls = new Set(ex.wallIds);
  const exStairs = new Set(ex.stairIds ?? []);
  const exTerrains = new Set(ex.terrainIds);
  const exGroups = new Set(ex.groupIds);
  const exText = new Set(ex.annotationIds);
  const out: SnapEdge[] = [];

  // Top-level (ungrouped) model edges.
  for (const id of contextEdgeIds(m, null)) {
    if (exEdges.has(id) || !edgeShown(id)) continue;
    const e = m.edges[id];
    if (e) out.push({ start: [e.start[0], e.start[1]], end: [e.end[0], e.end[1]], ...(e.sweep !== undefined ? { sweep: e.sweep } : {}) });
  }
  // Group member edges baked to world (sweep is invariant under rigid transforms).
  for (const g of Object.values(m.groups)) {
    if (exGroups.has(g.id)) continue;
    const held = inHand(g.id);
    if (!held && (isGroupHidden(g, hiddenLayerIds) || isRenoHidden(g, reno))) continue;
    // A closed group draws on its own storeys, and a many-storey member on its own.
    const allMembers = held || levelId === null || !!vis?.drawnIds?.has(g.id);
    for (const eid of allMembers ? groupEdgeIds(m, g.id) : groupEdgeIdsOnLevel(m, g.id, levelId!)) {
      if (!held && layerHiddenEdges.has(eid)) continue;
      const e = m.edges[eid];
      if (e) out.push({ start: applyTransform(g.transform, e.start), end: applyTransform(g.transform, e.end), ...(e.sweep !== undefined ? { sweep: e.sweep } : {}) });
    }
  }
  // Walls: baseline runs (curved where a baselineArc says so) + derived outline.
  for (const w of Object.values(m.walls)) {
    if (exWalls.has(w.id) || !shown(w)) continue;
    for (let i = 0; i + 1 < w.baseline.length; i++) {
      const s = w.baselineArcs?.find((a) => a.segment === i)?.sweep;
      out.push({
        start: [w.baseline[i][0], w.baseline[i][1]],
        end: [w.baseline[i + 1][0], w.baseline[i + 1][1]],
        ...(s !== undefined ? { sweep: s } : {}),
      });
    }
    const ring = wallOutline(m, w);
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      out.push({ start: [a[0], a[1]], end: [b[0], b[1]] });
    }
    // Door / window jambs: the corners of each opening in the band.
    for (const [a, b] of openingJambSegments(m, w.id)) out.push({ start: [a[0], a[1]], end: [b[0], b[1]] });
  }
  // Free doors and windows (v118): the outline of their depth and a door's open leaf.
  const exOpenings = new Set(ex.openingIds ?? []);
  for (const o of Object.values(m.openings ?? {})) {
    if (!isFreeOpening(o) || exOpenings.has(o.id)) continue;
    if (!inHand(o.id) && (!(levelId === null || o.levelId === levelId) || isLayerHidden(o.layerId, hiddenLayerIds) || isRenoHidden(o, reno))) continue;
    const quad = openingQuad(m, o);
    if (!quad) continue;
    const c = quad.corners;
    for (let i = 0; i < 4; i++) out.push({ start: [c[i][0], c[i][1]], end: [c[(i + 1) % 4][0], c[(i + 1) % 4][1]] });
    for (const { leaf } of doorSwings(m, o)) out.push({ start: [leaf[0][0], leaf[0][1]], end: [leaf[1][0], leaf[1][1]] });
  }
  // Terrains: boundary + contours + spot points (zero-length vertices).
  for (const t of Object.values(m.terrains)) {
    if (exTerrains.has(t.id) || !shown(t)) continue;
    const bd = t.boundary;
    for (let i = 0; i < bd.length; i++) {
      const a = bd[i];
      const b = bd[(i + 1) % bd.length];
      out.push({ start: [a[0], a[1]], end: [b[0], b[1]] });
    }
    for (const c of Object.values(t.contours)) {
      const pts = c.points;
      const lim = c.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < lim; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        out.push({ start: [a[0], a[1]], end: [b[0], b[1]] });
      }
    }
    for (const sp of Object.values(t.points)) {
      out.push({ start: [sp.position[0], sp.position[1]], end: [sp.position[0], sp.position[1]] });
    }
  }
  // Text anchors (zero-length vertices).
  for (const a of Object.values(m.annotations)) {
    if (a.kind !== 'text' || a.hostViewId || exText.has(a.id)) continue;
    if (
      !inHand(a.id) &&
      ((levelId !== null && !isTextOnLevel(a, levelId, levelIndex)) || isLayerHidden(a.layerId, hiddenLayerIds) || isRenoHidden(a, reno))
    )
      continue;
    out.push({ start: [a.position[0], a.position[1]], end: [a.position[0], a.position[1]] });
  }
  // Beams and columns (v82): their plan outline and reference line.
  for (const x of structuralMembersOf(m)) {
    if (ex.structuralIds?.includes(x.id)) continue;
    // A roof plan draws a sloped or rolled beam too, as a projection.
    const drawn = placed.roofPlan && structuralNeedsProjection(x) ? shown(x) : placedShown(x, (l) => structuralOnStorey(m, x, l));
    if (!drawn) continue;
    pushPlaced(x.id, () => structuralSnapSegments(m, x));
  }
  // Railings (v95): their path.
  for (const r of railingsOf(m)) {
    if (ex.railingIds?.includes(r.id)) continue;
    if (!placedShown(r, (l) => railingOnStorey(m, r, l))) continue;
    pushPlaced(r.id, () => railingSnapSegments(m, r));
  }
  // Roofs: their outline, on their home storey and on the roof plans at or above it.
  const roofTop = (placed.roofLevelId && m.levels[placed.roofLevelId]?.elevation) || 0;
  for (const r of Object.values(m.roofs ?? {})) {
    if (ex.roofIds?.includes(r.id)) continue;
    const home = roofHomeLevel(m, r);
    if (!placedShown(r, (l) => (placed.roofPlan ? (home?.elevation ?? 0) <= roofTop + 1e-6 : home?.id === l), true)) continue;
    pushPlaced(r.id, () => unitSegments(m, { roofIds: [r.id] }));
  }
  // Free forms: their edges a plan shows, hidden lines left out.
  for (const ff of Object.values(m.freeforms ?? {})) {
    if (ex.freeformIds?.includes(ff.id) || !shown(ff)) continue;
    pushPlaced(ff.id, () => freeformPlanLines(ff));
  }
  // Plants: the trunk centre (a zero-length vertex).
  for (const p of Object.values(m.plants ?? {})) {
    if (ex.plantIds?.includes(p.id) || !shown(p)) continue;
    pushPlaced(p.id, () => [[p.position, p.position]]);
  }
  // Lamps: the light point, or the two ends of a line.
  for (const l of Object.values(m.lamps ?? {})) {
    if (ex.lampIds?.includes(l.id) || !shown(l)) continue;
    pushPlaced(l.id, () => [lampEnds(l)]);
  }
  // Planting areas: their outline.
  for (const a of Object.values(m.plantingAreas ?? {})) {
    if (ex.plantingAreaIds?.includes(a.id) || !shown(a)) continue;
    pushPlaced(a.id, () => unitSegments(m, { plantingAreaIds: [a.id] }));
  }
  // Stairs: the footprint and every tread line.
  for (const st of Object.values(m.stairs ?? {})) {
    if (exStairs.has(st.id)) continue;
    // A stair also draws on the storey it arrives at.
    if (!placedShown(st, (l) => stairStoreyRole(m, st, l) !== null)) continue;
    for (const [a, b] of stairSnapSegments(st)) out.push({ start: [a[0], a[1]], end: [b[0], b[1]] });
  }
  // The project origin.
  out.push({ start: [0, 0], end: [0, 0] });
  if (cacheable) snapCandidateCache.set(m, { vis, out });
  return out;
};

/**
 * {@link allSnapCandidates} re-expressed in the **active editing frame**. At top
 * level (`activeGroupId == null`) it is the world-frame set unchanged; inside a
 * group every world candidate is folded back through that group's inverse
 * transform, so a dragged in-group anchor can lock onto geometry in any other
 * frame — the same cross-frame snapping the draw/measure tools use.
 *
 * This is the one comprehensive candidate set every move/push-pull anchor snaps
 * against: any edge or vertex (model edge, wall, terrain boundary/contour, spot,
 * text anchor, the project origin — grouped or not) becomes a snap target,
 * regardless of geometry type or which frame it lives in. Pass `exclude` to drop
 * a moving selection/group so it never snaps to itself, and `vis` to leave out
 * what the plan does not draw.
 */
export const activeSnapCandidates = (
  m: SceneModel,
  activeGroupId: Id | null,
  exclude?: SelectionRefs,
  vis?: SnapVisibility,
): SnapEdge[] => {
  const world = allSnapCandidates(m, exclude, vis);
  const g = activeGroupId ? m.groups[activeGroupId] : null;
  if (!g) return world;
  const t = g.transform;
  return world.map((e) => ({
    start: invertTransform(t, e.start),
    end: invertTransform(t, e.end),
    ...(e.sweep !== undefined ? { sweep: e.sweep } : {}),
  }));
};

/** Axis-aligned bounding box (active frame) of a selection, or null when empty. */
export const selectionBounds = (
  m: SceneModel,
  refs: SelectionRefs,
): { min: Vec2; max: Vec2 } | null => {
  const pts = selectionWorldPoints(m, refs);
  if (pts.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { min: [minX, minY], max: [maxX, maxY] };
};
