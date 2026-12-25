/**
 * The plan marquee's per-element passes for the kinds that draw as one unit
 * outside the edge / solid / wall / terrain / annotation passes of
 * `entitiesInRect` (core/pick.ts): lathe solids, imported models, fills,
 * doors and windows, stairs, beams and columns, rooms, roofs, railings, free
 * forms, plants, planting areas and lamps.
 *
 * Each kind is tested against the outline its plan renderer draws, under the
 * same box rules as a wall or a solid (window: all of it inside; crossing:
 * any of it touched), and only when it is drawn: on the active storey, not on
 * a hidden or locked layer, not hidden by the renovation filter or the
 * Navigator eye (both ride `reno`, see `withElementHides`). Top level only,
 * like the hover pick of these kinds.
 */
import { isFreeOpening, type SceneModel, type Id, type LevelVisible } from './types';
import { type Vec2 } from './geometry/vec2';
import { type BoxRule, ringInRect, ringsInRect, polylineInRect } from './geometry/boxRule';
import { buildLevelIndex, filledRegionRings, isLayerHidden, isShownOnLevel } from './model';
import { type RenoContext, isRenoHidden } from './renovation';
import { defMemberIds } from './group';
import { revolveFootprint } from './mesh/revolve';
import { importedFootprint } from './mesh/imported';
import { openingQuad } from './wall/openings';
import { resolveStair } from './stairs/resolve';
import { stairStoreyRole } from './stairs/style';
import { structuralMembersOf, structuralOnStorey, structuralPlan } from './structural';
import { resolveRoomBoundary, roomLevelId, roomsOf } from './rooms';
import { resolveRoof } from './roofs/resolve';
import { roofPlanRing, roofsOnLevel } from './roofs/tool';
import { railingOnStorey, railingsOf, resolveRailingPath } from './railings';
import { freeformFootprint } from './mesh/freeform';
import { plantCrownRing } from './planting/plan';
import { lampRing } from './lamp/plan';

/** The unit kinds a marquee picks besides edges, groups, walls, solids, terrains and annotations. */
export interface RectUnits {
  revolveIds?: Id[];
  importedModelIds?: Id[];
  filledRegionIds?: Id[];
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

/** What the box is drawn over: the storey and the display filters. */
export interface RectContext {
  activeLevelId: Id | null;
  hiddenLayerIds: Record<Id, boolean>;
  /** Renovation filter plus the Navigator eye's hides (null = draw everything). */
  reno: RenoContext | null;
}

/** True when the Navigator eye hides this id (an element with no status of its own). */
const eyeHidden = (id: Id, reno: RenoContext | null): boolean => !!reno?.hiddenIds?.has(id);

/** A ring that draws (three or more points) under the box rule. */
const ringInRectDrawn = (ring: Vec2[], min: Vec2, max: Vec2, mode: BoxRule): boolean =>
  ring.length >= 3 && ringInRect(ring, min, max, mode);

/** Every top-level unit of the kinds above that the box catches under `mode`. */
export const unitsInRect = (
  m: SceneModel,
  min: Vec2,
  max: Vec2,
  mode: BoxRule,
  ctx: RectContext,
): Required<RectUnits> => {
  const { activeLevelId: lv, hiddenLayerIds: hidden, reno } = ctx;
  const out: Required<RectUnits> = {
    revolveIds: [],
    importedModelIds: [],
    filledRegionIds: [],
    openingIds: [],
    stairIds: [],
    structuralIds: [],
    roomIds: [],
    roofIds: [],
    railingIds: [],
    freeformIds: [],
    plantIds: [],
    plantingAreaIds: [],
    lampIds: [],
  };
  const levelIndex = buildLevelIndex(m);
  const showsOn = (el: LevelVisible): boolean => lv === null || isShownOnLevel(el, lv, levelIndex);
  /** Drawn: on a shown layer and not hidden by the renovation filter or the eye. */
  const drawn = (el: { layerId?: Id; renovation?: unknown; id: Id }): boolean =>
    !isLayerHidden(el.layerId, hidden) && !isRenoHidden(el as never, reno);
  const grouped = new Set<Id>();
  for (const g of Object.values(m.groups)) for (const id of defMemberIds(m, g)) grouped.add(id);

  for (const r of Object.values(m.revolves)) {
    if (grouped.has(r.id) || !showsOn(r) || !drawn(r)) continue;
    if (ringInRectDrawn(revolveFootprint(m, r), min, max, mode)) out.revolveIds.push(r.id);
  }
  for (const im of Object.values(m.importedModels)) {
    if (!showsOn(im) || !drawn(im)) continue;
    if (ringInRectDrawn(importedFootprint(m, im), min, max, mode)) out.importedModelIds.push(im.id);
  }
  for (const fr of Object.values(m.filledRegions)) {
    if (grouped.has(fr.id) || !showsOn(fr) || !drawn(fr)) continue;
    if (ringInRectDrawn(filledRegionRings(m, fr.id).outer, min, max, mode)) out.filledRegionIds.push(fr.id);
  }
  // A door or window draws in its wall's band: it shows, hides and filters with its wall.
  // A free one (v118) carries its own storey, layer and status.
  for (const o of Object.values(m.openings ?? {})) {
    if (isFreeOpening(o)) {
      if (!showsOn(o) || !drawn(o)) continue;
    } else {
      const w = m.walls[o.wallId];
      if (!w || !showsOn(w) || !drawn(w) || eyeHidden(o.id, reno)) continue;
    }
    const quad = openingQuad(m, o);
    if (quad && ringInRect(quad.corners, min, max, mode)) out.openingIds.push(o.id);
  }
  for (const s of Object.values(m.stairs ?? {})) {
    if (lv !== null && stairStoreyRole(m, s, lv) === null) continue;
    if (!drawn(s)) continue;
    if (ringsInRect(resolveStair(m, s).plan.footprint, min, max, mode)) out.stairIds.push(s.id);
  }
  for (const x of structuralMembersOf(m)) {
    if (lv !== null && !structuralOnStorey(m, x, lv)) continue;
    if (!drawn(x)) continue;
    const plan = structuralPlan(m, x);
    if (plan && ringsInRect(plan.rings, min, max, mode)) out.structuralIds.push(x.id);
  }
  for (const r of roomsOf(m)) {
    if (lv !== null && roomLevelId(r) !== lv) continue;
    if (!drawn(r)) continue;
    if (ringInRectDrawn(resolveRoomBoundary(m, r).outer, min, max, mode)) out.roomIds.push(r.id);
  }
  for (const r of roofsOnLevel(m, lv)) {
    if (!drawn(r)) continue;
    if (ringInRectDrawn(roofPlanRing(resolveRoof(m, r), r), min, max, mode)) out.roofIds.push(r.id);
  }
  for (const r of railingsOf(m)) {
    if (lv !== null && !railingOnStorey(m, r, lv)) continue;
    if (!drawn(r)) continue;
    const path = resolveRailingPath(m, r);
    if (!path) continue;
    const pts = path.closed && path.path.length > 1 ? [...path.path, path.path[0]] : path.path;
    if (polylineInRect(pts, min, max, mode)) out.railingIds.push(r.id);
  }
  // A free form: the plan footprint of its vertices (a single upright face is a line in plan).
  for (const ff of Object.values(m.freeforms ?? {})) {
    if (!showsOn(ff) || !drawn(ff)) continue;
    const ring = freeformFootprint(ff);
    if (ring.length >= 3 ? ringInRect(ring, min, max, mode) : ring.length === 2 && polylineInRect(ring, min, max, mode))
      out.freeformIds.push(ff.id);
  }
  // A plant: its crown in plan.
  for (const p of Object.values(m.plants ?? {})) {
    if (!showsOn(p) || !drawn(p)) continue;
    if (ringInRect(plantCrownRing(p), min, max, mode)) out.plantIds.push(p.id);
  }
  // A planting area: its outline in plan.
  for (const a of Object.values(m.plantingAreas ?? {})) {
    if (!showsOn(a) || !drawn(a)) continue;
    if (ringInRect(a.boundary, min, max, mode)) out.plantingAreaIds.push(a.id);
  }
  // A lamp: its symbol in plan.
  for (const l of Object.values(m.lamps ?? {})) {
    if (!showsOn(l) || !drawn(l)) continue;
    if (ringInRect(lampRing(l), min, max, mode)) out.lampIds.push(l.id);
  }
  return out;
};
