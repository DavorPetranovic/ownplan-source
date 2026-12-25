/**
 * Renovation filtering (Archicad Renovation) — pure helpers over the model.
 *
 * Every placeable element carries an optional `renovation` status (absent =
 * `'existing'`). A {@link RenovationFilter} maps each status to show / hide /
 * override; the overridden look comes from the model-wide
 * `SceneModel.renovationStyles` table. These helpers are the single rule the
 * renderers, the pick/snap paths, and the SVG/PDF emitters all read — the
 * `isShownOnLevel` pattern applied to renovation.
 *
 * The active filter is **transient view state** (like `hiddenLayerIds`): the
 * store holds `activeRenovationFilterId`, a `View.renovationFilterId` restores
 * it on activation, and `renoContext` folds id → context once per pass. A null
 * context means "no filtering" — everything draws as authored.
 */
import {
  isFreeOpening,
  type SceneModel,
  type Id,
  type RenovationAction,
  type RenovationFilter,
  type RenovationStatus,
  type RenovationStyle,
} from './types';
import { type PickCandidate } from './pick';
import { extrusionOwningProfile, filledRegionOwningProfile, terrainRegionOwningProfile, textOwningProfile } from './deps/lookups';

/** Anything that can carry a renovation status (all placeables + annotations). */
export interface RenovationAware {
  renovation?: RenovationStatus;
}

/** The resolved inputs one filtering pass needs: the filter + the style table. */
export interface RenoContext {
  filter: RenovationFilter;
  styles: Record<RenovationStatus, RenovationStyle>;
  /**
   * Elements the Navigator's eye hides (UI-97 / K-30a A): temporary, never
   * stored, by element id. They ride the renovation pass because it is the
   * one element-level display filter every renderer, pick and snap path
   * already reads; see {@link withElementHides}.
   */
  hiddenIds?: ReadonlySet<Id>;
}

/** A filter that shows every status as authored (the carrier for element hides alone). */
const SHOW_ALL: RenovationFilter = {
  id: 'show-all',
  name: 'Show all',
  perStatus: { existing: 'show', demolition: 'show', proposed: 'show' },
};

/**
 * Fold the eye's element hides into a renovation context. No hides returns
 * `ctx` unchanged (null stays null = no filtering); with hides and no active
 * filter, a show-all filter carries them.
 */
export const withElementHides = (
  ctx: RenoContext | null,
  styles: Record<RenovationStatus, RenovationStyle>,
  hidden: Record<Id, true> | null | undefined,
): RenoContext | null => {
  const ids = hidden ? Object.keys(hidden) : [];
  if (!ids.length) return ctx;
  return { filter: ctx?.filter ?? SHOW_ALL, styles: ctx?.styles ?? styles, hiddenIds: new Set(ids) };
};

/** True when the eye hides this element (its id is in the context's hides). */
const isEyeHidden = (el: unknown, ctx: RenoContext | null): boolean => {
  if (!ctx?.hiddenIds || !el || typeof el !== 'object') return false;
  const id = (el as { id?: unknown }).id;
  return typeof id === 'string' && ctx.hiddenIds.has(id);
};

/** An element's effective status — absent field = `'existing'`. */
export const statusOf = (el: RenovationAware | null | undefined): RenovationStatus =>
  el?.renovation ?? 'existing';

/**
 * Fold a filter id into a {@link RenoContext}. Null / dangling ids (e.g. a
 * filter deleted while a view still points at it) yield `null` = no filtering,
 * so a stale reference can never blank the drawing.
 */
export const renoContext = (m: SceneModel, filterId: Id | null | undefined): RenoContext | null => {
  if (!filterId) return null;
  const filter = m.renovationFilters[filterId];
  return filter ? { filter, styles: m.renovationStyles } : null;
};

/** What the active filter does with `status`; no context = draw as authored. */
export const renoAction = (status: RenovationStatus, ctx: RenoContext | null): RenovationAction =>
  ctx?.filter.perStatus[status] ?? 'show';

/** True when the active filter hides elements of `el`'s status, or the eye hides `el` itself. */
export const isRenoHidden = (el: RenovationAware | null | undefined, ctx: RenoContext | null): boolean =>
  renoAction(statusOf(el), ctx) === 'hide' || isEyeHidden(el, ctx);

/**
 * The override look for `status`, or null when the filter shows it as authored
 * (or hides it — a hidden element has no look to override).
 */
export const renoStyle = (status: RenovationStatus, ctx: RenoContext | null): RenovationStyle | null =>
  ctx && ctx.filter.perStatus[status] === 'override' ? ctx.styles[status] ?? null : null;

// Profile owners, through the deps index (incremental scale stage 5): each was
// a scan of its whole table per edge, which made a pass over N edges quadratic.
/** The extrusion owning a profile (outer or hole), or undefined. */
const extrusionForProfile = extrusionOwningProfile;

/** The filled region owning a profile (outer or hole), or undefined. */
const filledRegionForProfile = filledRegionOwningProfile;

/** The terrain + region owning an outline profile, or undefined. */
const terrainRegionForProfile = terrainRegionOwningProfile;

/**
 * An edge's status, resolved through its owner (status lives on placeables, not
 * edges): an `openPath` profile carries its own; a closed profile takes its
 * owning extrusion's, else its owning filled region's or text note's (a text
 * box outline, v112). Loose profile-less
 * edges are `'existing'`.
 */
export const edgeRenoStatus = (m: SceneModel, edgeId: Id): RenovationStatus => {
  const edge = m.edges[edgeId];
  if (!edge?.profileId) return 'existing';
  const profile = m.profiles[edge.profileId];
  if (!profile) return 'existing';
  if (profile.type === 'openPath') return statusOf(profile);
  const ex = extrusionForProfile(m, edge.profileId);
  if (ex) return statusOf(ex);
  const fr = filledRegionForProfile(m, edge.profileId);
  if (fr) return statusOf(fr);
  // A text box's outline (v112) takes its note's status.
  const note = textOwningProfile(m, edge.profileId);
  if (note) return statusOf(note);
  // A terrain region outline edge: the region's own status when explicit,
  // else the owning terrain's (same fallback the renderers use).
  const tr = terrainRegionForProfile(m, edge.profileId);
  if (tr) return statusOf(tr.region.renovation !== undefined ? tr.region : tr.terrain);
  return 'existing';
};

/**
 * The id of the element an edge belongs to (an open path's profile, a solid,
 * a filled region, a terrain), or undefined for a loose edge.
 */
const edgeOwnerId = (m: SceneModel, edgeId: Id): Id | undefined => {
  const edge = m.edges[edgeId];
  if (!edge?.profileId) return undefined;
  const profile = m.profiles[edge.profileId];
  if (!profile) return undefined;
  if (profile.type === 'openPath') return profile.id;
  return (
    extrusionForProfile(m, edge.profileId)?.id ??
    filledRegionForProfile(m, edge.profileId)?.id ??
    textOwningProfile(m, edge.profileId)?.id ??
    terrainRegionForProfile(m, edge.profileId)?.terrain.id
  );
};

/** True when the eye hides the element an edge belongs to. */
export const isEdgeEyeHidden = (m: SceneModel, edgeId: Id, ctx: RenoContext | null): boolean => {
  if (!ctx?.hiddenIds?.size) return false;
  const owner = edgeOwnerId(m, edgeId);
  return !!owner && ctx.hiddenIds.has(owner);
};

/**
 * Every edge of an element the eye hides (solids, filled regions, open paths, text box outlines,
 * a terrain's region outlines), for the batched plan linework. Empty when the
 * eye hides nothing.
 */
export const eyeHiddenEdgeIds = (m: SceneModel, ctx: RenoContext | null): Set<Id> => {
  const out = new Set<Id>();
  const ids = ctx?.hiddenIds;
  if (!ids?.size) return out;
  const addProfile = (pid?: Id) => {
    const p = pid ? m.profiles[pid] : undefined;
    if (p) for (const e of p.edgeIds) out.add(e);
  };
  for (const ex of Object.values(m.extrusions))
    if (ids.has(ex.id)) {
      addProfile(ex.outerProfileId);
      ex.holeProfileIds.forEach(addProfile);
    }
  for (const fr of Object.values(m.filledRegions))
    if (ids.has(fr.id)) {
      addProfile(fr.outerProfileId);
      fr.holeProfileIds.forEach(addProfile);
    }
  for (const p of Object.values(m.profiles)) if (p.type === 'openPath' && ids.has(p.id)) addProfile(p.id);
  for (const a of Object.values(m.annotations)) if (a.kind === 'text' && ids.has(a.id)) addProfile(a.boxProfileId);
  for (const t of Object.values(m.terrains))
    if (ids.has(t.id)) for (const r of Object.values(t.regions ?? {})) addProfile(r.outlineProfileId);
  return out;
};

/**
 * Spread helper for element-creation sites: stamp the working status onto a
 * fresh element literal. `'existing'` spreads nothing, keeping the
 * absent-=-existing normalisation (and old-file-shaped output) intact.
 */
export const withReno = (status: RenovationStatus): { renovation?: RenovationStatus } =>
  status === 'existing' ? {} : { renovation: status };

/**
 * Every profile id whose **owner** the filter hides: an openPath's own id, and
 * the outer + hole profiles of hidden extrusions / filled regions. Lets bulk
 * passes (marquee, snapping, batched renderers) test edges by one Set lookup
 * (`edge.profileId`) instead of an O(owners) scan per edge. Null context →
 * null (nothing hidden).
 */
export const renoHiddenProfileIds = (m: SceneModel, ctx: RenoContext | null): Set<Id> | null => {
  if (!ctx) return null;
  const hidden = new Set<Id>();
  for (const p of Object.values(m.profiles)) {
    if (p.type === 'openPath' && isRenoHidden(p, ctx)) hidden.add(p.id);
  }
  for (const ex of Object.values(m.extrusions)) {
    if (!isRenoHidden(ex, ctx)) continue;
    hidden.add(ex.outerProfileId);
    for (const h of ex.holeProfileIds) hidden.add(h);
  }
  for (const fr of Object.values(m.filledRegions)) {
    if (!isRenoHidden(fr, ctx)) continue;
    hidden.add(fr.outerProfileId);
    for (const h of fr.holeProfileIds) hidden.add(h);
  }
  // A text box's outline (v112) goes with its note.
  for (const a of Object.values(m.annotations)) if (a.kind === 'text' && a.boxProfileId && isRenoHidden(a, ctx)) hidden.add(a.boxProfileId);
  // Terrain region outlines: hidden when the owning terrain is hidden (a region
  // can't float without its parent), else by the region's own explicit status.
  for (const t of Object.values(m.terrains)) {
    const terrainHidden = isRenoHidden(t, ctx);
    for (const r of Object.values(t.regions ?? {})) {
      if (!r.outlineProfileId) continue;
      const statusEl = r.renovation !== undefined ? r : t;
      if (terrainHidden || isRenoHidden(statusEl, ctx)) hidden.add(r.outlineProfileId);
    }
  }
  return hidden;
};

/**
 * True when the active filter hides the element a {@link PickCandidate} refers
 * to — a hidden element is not drawn, so it must not be hoverable, pickable, or
 * marquee-selectable either. Terrain sub-features (boundary, contours, spots,
 * regions) follow their terrain, a hosted door or window its wall. Kinds with no
 * renovation-bearing owner (links, DXF underlays) are never reno-hidden here.
 */
export const renoHiddenCandidate = (
  m: SceneModel,
  ctx: RenoContext | null,
  c: PickCandidate,
): boolean => {
  if (!ctx) return false;
  switch (c.kind) {
    case 'edge':
      return renoAction(edgeRenoStatus(m, c.id), ctx) === 'hide' || isEdgeEyeHidden(m, c.id, ctx);
    case 'openPath':
      return isRenoHidden(m.profiles[c.id], ctx);
    case 'face':
      return isRenoHidden(m.extrusions[c.id], ctx);
    case 'revolve':
      return isRenoHidden(m.revolves[c.id], ctx);
    case 'importedModel':
      return isRenoHidden(m.importedModels[c.id], ctx);
    case 'sweep':
      return isRenoHidden(m.sweeps[c.id], ctx);
    case 'loft':
      return isRenoHidden(m.lofts[c.id], ctx);
    case 'filledRegion':
      return isRenoHidden(m.filledRegions[c.id], ctx);
    case 'wall':
      return isRenoHidden(m.walls[c.id], ctx);
    // A hosted door or window carries no status: it goes with its wall. A free
    // one (v118) has its own status, and the eye hides it by its own id.
    case 'opening': {
      const o = m.openings?.[c.id];
      if (o && isFreeOpening(o)) return isRenoHidden(o, ctx);
      return isRenoHidden(m.walls[o?.wallId ?? ''], ctx);
    }
    case 'stair':
      return isRenoHidden(m.stairs?.[c.id], ctx);
    case 'room':
      return isRenoHidden(m.rooms?.[c.id], ctx);
    case 'structural':
    case 'beamEnd':
      return isRenoHidden(m.structuralMembers?.[c.id], ctx);
    case 'roof':
      return isRenoHidden(m.roofs?.[c.id], ctx);
    case 'railing':
      return isRenoHidden(m.railings?.[c.id], ctx);
    case 'freeform':
    case 'freeformFace':
    case 'freeformEdge':
      return isRenoHidden(m.freeforms?.[c.id], ctx);
    case 'plant':
      return isRenoHidden(m.plants?.[c.id], ctx);
    case 'plantingArea':
      return isRenoHidden(m.plantingAreas?.[c.id], ctx);
    case 'lamp':
      return isRenoHidden(m.lamps?.[c.id], ctx);
    case 'wallSegment':
      return isRenoHidden(m.walls[c.wallId], ctx);
    case 'wallVertex':
      return c.wallIds.every((id) => isRenoHidden(m.walls[id], ctx));
    case 'group':
      return isRenoHidden(m.groups[c.id], ctx);
    case 'terrain':
      return isRenoHidden(m.terrains[c.id], ctx);
    case 'boundaryPoint':
    case 'boundaryEdge':
    case 'contour':
    case 'contourVertex':
    case 'spot':
      return isRenoHidden(m.terrains[c.terrainId], ctx);
    case 'region': {
      // Matches the render gate (fillCollect/Terrain2D): a hidden terrain takes
      // its regions with it; otherwise a region with its own explicit status
      // filters by that instead of the terrain's.
      const t = m.terrains[c.terrainId];
      if (isRenoHidden(t, ctx)) return true;
      const r = t?.regions[c.id];
      return r?.renovation !== undefined ? isRenoHidden(r, ctx) : false;
    }
    case 'dimension':
    case 'siteMark':
    case 'text':
      return isRenoHidden(m.annotations[c.id], ctx);
    // No element with a status behind these. Listed, with no default, so a new
    // candidate kind does not compile until it is placed here or above.
    case 'vertex': // judged by the edges that meet there (the hover filter)
    case 'link':
    case 'planRegion':
    case 'reference':
    case 'elevMember':
    case 'datum':
    case 'drawing':
    case 'drawingEdge':
    case 'drawingVertex':
      return false;
  }
};
