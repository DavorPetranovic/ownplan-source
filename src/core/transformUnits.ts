/**
 * Move, rotate and mirror for the placed elements a selection can hold beside
 * lines, solids, walls, terrains, groups and notes: stairs, beams and columns,
 * roofs, railings, free forms, plants, planting areas and free doors and windows (a hosted door or
 * window rides its wall; selected rooms move with the rooms their walls carry,
 * in `transformSelection`). Called by
 * `transformSelection` (core/transformSelection.ts) with its point map, so all
 * kinds of one selection move as one body.
 *
 * Each record keeps the meaning of its fields under a mirror, so the mirrored
 * element draws as the reflection of the original:
 *  - a stair reflects its position and heading, turns the other way (an L or U
 *    stair's `direction`) and keeps its grip point on the same side;
 *  - a beam swaps its ends (the section frame then reflects exactly, whatever
 *    the profile); a column re-aims its profile, flips it (`mirrored`), swaps
 *    its anchor left for right and turns its roll the other way;
 *  - a railing on a mirrored stair moves to the stair's other side;
 *  - a free door or window (v118) reflects its centre and width axis and swings
 *    to the other side of it (`flipSwing`), as a hosted one on a mirrored wall.
 *  - a free form maps its vertices (heights kept) and, mirrored, reverses the
 *    winding of its faces so they still look outward;
 *  - a plant moves its trunk centre, turns its heading and re-aims its lean;
 *  - a planting area moves its outline and turns its mowing stripes.
 * Mutates `m` (inside the store's `commit`).
 */
import { isFreeOpening, type SceneModel, type Id, type CardinalPoint } from './types';
import { type Vec2 } from './geometry/vec2';
import { resolveStair } from './stairs/resolve';
import { structuralPlan } from './structural';
import { resolveRoof } from './roofs/resolve';
import { roofPlanRing } from './roofs/tool';
import { resolveRailingPath } from './railings';
import { resolveRoomBoundary } from './rooms';
import { openingQuad } from './wall/openings';
import { transformGeometry } from './freeform/ops';
import { freeformFootprint } from './mesh/freeform';
import { plantCrownRing } from './planting/plan';
import { areaRings, movedPlantingArea } from './planting/areas';
import { lampRing } from './lamp/plan';

const DEG2RAD = Math.PI / 180;

/** The placed-element ids of a selection (all optional, like `importedModelIds`). */
export interface UnitRefs {
  /** Doors and windows: a hosted one rides its wall (selected with it, it goes with it); a free one moves itself. */
  openingIds?: Id[];
  stairIds?: Id[];
  structuralIds?: Id[];
  roomIds?: Id[];
  roofIds?: Id[];
  railingIds?: Id[];
  freeformIds?: Id[];
  plantIds?: Id[];
  plantingAreaIds?: Id[];
  lampIds?: Id[];
}

export const UNIT_REF_KEYS = ['openingIds', 'stairIds', 'structuralIds', 'roomIds', 'roofIds', 'railingIds', 'freeformIds', 'plantIds', 'plantingAreaIds', 'lampIds'] as const;

/** True when none of the placed-element lists holds an id. */
export const noUnitRefs = (r: UnitRefs): boolean => UNIT_REF_KEYS.every((k) => (r[k] ?? []).length === 0);

/** The op as the transform sees it: a point map, the turn of a rotate, the mirror line's angle. */
export type UnitOp = { kind: 'translate' } | { kind: 'rotate'; deg: number } | { kind: 'mirror'; phi: number };

/** A cardinal point with left and right swapped (the profile seen in a mirror). */
const MIRROR_ANCHOR: Record<number, CardinalPoint> = { 1: 3, 3: 1, 4: 6, 6: 4, 7: 9, 9: 7 };

/** A map of points as the selection moves; `dir` maps a direction (translation leaves it). */
const directionOf = (move: (p: Vec2) => Vec2) => (d: Vec2): Vec2 => {
  const o = move([0, 0]);
  const t = move(d);
  return [t[0] - o[0], t[1] - o[1]];
};

/** Apply the selection's op to its stairs, beams and columns, roofs, railings, free openings, free forms and plants (rooms: `transformSelection`). */
export const transformUnits = (m: SceneModel, refs: UnitRefs, move: (p: Vec2) => Vec2, op: UnitOp): void => {
  const dir = directionOf(move);
  const turn = op.kind === 'rotate' ? op.deg * DEG2RAD : 0;
  const mirror = op.kind === 'mirror';
  const heading = (theta: number): number => {
    const d = dir([Math.cos(theta), Math.sin(theta)]);
    return Math.atan2(d[1], d[0]);
  };

  const stairs = new Set(refs.stairIds ?? []);
  for (const id of stairs) {
    const s = m.stairs?.[id];
    if (!s) continue;
    s.position = move(s.position);
    s.rotation = heading(s.rotation);
    if (mirror) {
      const p = s.params as Record<string, unknown>;
      if (p.direction === 'left' || p.direction === 'right') s.params = { ...p, direction: p.direction === 'left' ? 'right' : 'left' } as typeof s.params;
      if (s.anchor) s.anchor = [s.anchor[0], -s.anchor[1]];
    }
  }

  for (const id of refs.structuralIds ?? []) {
    const x = m.structuralMembers?.[id];
    if (!x) continue;
    if (x.kind === 'beam') {
      const a = move(x.start);
      const b = move(x.end);
      if (mirror) {
        // Reversed ends: the profile's left (its x) is the reflected left again.
        [x.start, x.end] = [b, a];
        [x.startZ, x.endZ] = [x.endZ, x.startZ];
      } else {
        x.start = a;
        x.end = b;
      }
      continue;
    }
    x.position = move(x.position);
    if (!mirror) {
      x.rotation = (x.rotation ?? 0) + turn;
      continue;
    }
    // Reflected profile frame: x turned half round and negated (`mirrored`), so the
    // anchor's left and right swap and the roll runs the other way.
    x.rotation = heading(x.rotation ?? 0) + Math.PI;
    if (x.mirrored) delete x.mirrored;
    else x.mirrored = true;
    if (x.anchor && MIRROR_ANCHOR[x.anchor]) x.anchor = MIRROR_ANCHOR[x.anchor];
    if (x.roll) x.roll = -x.roll;
  }

  // A roof footprint may wind either way, so a mirror keeps the vertex (and edge) order.
  for (const id of refs.roofIds ?? []) {
    const r = m.roofs?.[id];
    if (!r) continue;
    r.footprint = r.footprint.map(move);
    if (r.downpipes) r.downpipes = r.downpipes.map((d) => ({ ...d, at: move(d.at) }));
    if (r.openings) r.openings = r.openings.map((o) => ({ ...o, at: move(o.at) }));
  }

  // A free door or window (v118): its centre and width axis; a mirror swings it to the other side.
  for (const id of refs.openingIds ?? []) {
    const o = m.openings?.[id];
    if (!o || !isFreeOpening(o)) continue;
    o.free = { ...o.free, at: move(o.free.at), angle: heading(o.free.angle) };
    if (mirror) {
      if (o.flipSwing) delete o.flipSwing;
      else o.flipSwing = true;
    }
  }

  // A hosted railing follows its host; a free one moves its path.
  for (const id of refs.railingIds ?? []) {
    const r = m.railings?.[id];
    if (r && !r.host) r.path = r.path.map(move);
  }
  if (mirror && stairs.size)
    for (const r of Object.values(m.railings ?? {}))
      if (r.host?.kind === 'stair' && stairs.has(r.host.stairId)) r.host = { ...r.host, side: r.host.side === 'left' ? 'right' : 'left' };

  // A free form's vertices are world points: each moves in plan and keeps its height.
  for (const id of refs.freeformIds ?? []) {
    const ff = m.freeforms?.[id];
    if (!ff) continue;
    const next = transformGeometry(
      ff,
      (p) => {
        const q = move([p[0], p[1]]);
        return [q[0], q[1], p[2]];
      },
      mirror,
    );
    ff.vertices = next.vertices;
    if (mirror) ff.faces = next.faces;
  }

  // A plant stands on its trunk centre; its height follows the ground it lands on.
  for (const id of refs.plantIds ?? []) {
    const p = m.plants?.[id];
    if (!p) continue;
    p.position = move(p.position);
    if (op.kind === 'translate') continue;
    p.rotation = heading(p.rotation ?? 0);
    if (p.lean) p.lean = { ...p.lean, direction: heading(p.lean.direction) };
  }
  for (const id of refs.plantingAreaIds ?? []) {
    const a = m.plantingAreas?.[id];
    if (a) m.plantingAreas![id] = movedPlantingArea(a, move, op.kind === 'translate' ? undefined : heading);
  }
  // A lamp keeps its height; a spot's way and a line's run turn with it.
  for (const id of refs.lampIds ?? []) {
    const l = m.lamps?.[id];
    if (!l) continue;
    l.position = move(l.position);
    if (op.kind !== 'translate' && l.kind !== 'point') l.rotation = heading(l.rotation ?? 0);
  }
};

/** The plan outlines of the placed elements (the Move ghost, its box, the default Rotate pivot). */
export const unitOutlines = (m: SceneModel, refs: UnitRefs): { pts: Vec2[]; closed: boolean }[] => {
  const out: { pts: Vec2[]; closed: boolean }[] = [];
  const rings = (rs: Vec2[][]) => rs.forEach((pts) => out.push({ pts, closed: true }));
  for (const id of refs.stairIds ?? []) {
    const s = m.stairs?.[id];
    if (s) rings(resolveStair(m, s).plan.footprint);
  }
  for (const id of refs.structuralIds ?? []) {
    const x = m.structuralMembers?.[id];
    const plan = x ? structuralPlan(m, x) : null;
    if (plan) rings(plan.rings);
  }
  for (const id of refs.roomIds ?? []) {
    const r = m.rooms?.[id];
    if (r) rings([resolveRoomBoundary(m, r).outer]);
  }
  for (const id of refs.roofIds ?? []) {
    const r = m.roofs?.[id];
    if (r) rings([roofPlanRing(resolveRoof(m, r), r)]);
  }
  for (const id of refs.railingIds ?? []) {
    const r = m.railings?.[id];
    const path = r ? resolveRailingPath(m, r) : null;
    if (path) out.push({ pts: path.path, closed: path.closed });
  }
  for (const id of refs.openingIds ?? []) {
    const o = m.openings?.[id];
    const quad = o && isFreeOpening(o) ? openingQuad(m, o) : null;
    if (quad) rings([[...quad.corners]]);
  }
  for (const id of refs.freeformIds ?? []) {
    const ff = m.freeforms?.[id];
    if (ff) out.push({ pts: freeformFootprint(ff), closed: true });
  }
  for (const id of refs.plantIds ?? []) {
    const p = m.plants?.[id];
    if (p) rings([plantCrownRing(p)]);
  }
  for (const id of refs.plantingAreaIds ?? []) {
    const a = m.plantingAreas?.[id];
    if (a) rings(areaRings(a));
  }
  for (const id of refs.lampIds ?? []) {
    const l = m.lamps?.[id];
    if (l) rings([lampRing(l)]);
  }
  return out.filter((o) => o.pts.length > 0);
};

/** The outline segments of the placed elements, for the Move and Rotate ghosts. */
export const unitSegments = (m: SceneModel, refs: UnitRefs): [Vec2, Vec2][] =>
  unitOutlines(m, refs).flatMap(({ pts, closed }) => {
    const n = closed ? pts.length : pts.length - 1;
    const segs: [Vec2, Vec2][] = [];
    for (let i = 0; i < n; i++) segs.push([pts[i], pts[(i + 1) % pts.length]]);
    return segs;
  });
