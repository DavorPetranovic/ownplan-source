/**
 * Apply a 2D region boolean (Add area / Subtract area) to a solid extrusion.
 *
 * A solid already models a polygon-with-holes (`outerProfileId` + `holeProfileIds`),
 * so a boolean result maps straight onto it: the **largest** result piece reshapes
 * the existing solid in place (its id / height / level / material / fill / pens are
 * kept — the profile id is reused), and any extra pieces from a cut-through become
 * **sibling** solids cloning those same type-level props. An interior subtract that
 * leaves the outline untouched simply produces one extra hole — the old hole tool's
 * behaviour, for free.
 *
 * This is a **baked/destructive** edit: it rewrites the rings in one step (the
 * caller wraps it in a single `commit`). Like the existing delete path
 * (`removeExtrusionFromModel`), it prunes any {@link Link} anchored to a dropped
 * edge; glues / dimensions follow the same (un)handled contract as a solid delete.
 */

import { type SceneModel, type Id, type Link } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { polygonArea } from '../geometry/polygon';
import {
  unionRegion,
  subtractRegion,
  type MultiPoly,
  type Ring,
} from '../geometry/regionBoolean';
import {
  makeId,
  profileRing,
  createPolygonProfile,
  replaceProfileRing,
  captureHiddenEdges,
  restoreHiddenEdges,
  pruneOrphanEdgeOverrides,
} from '../model';
import { type RegionBooleanOp, type RegionBooleanOutcome } from './types';

/** The target solid's current outline as a single-piece region (outer + holes).
 *  Arc edges are tessellated through the clipper: the boolean result is a
 *  polygon outline (arc-preserving 2D booleans are a later phase). */
const regionOfExtrusion = (m: SceneModel, exId: Id): MultiPoly => {
  const ex = m.extrusions[exId];
  const outer = profileRing(m, ex.outerProfileId).map((p) => [p[0], p[1]] as Vec2);
  const holes = ex.holeProfileIds
    .map((pid) => profileRing(m, pid).map((p) => [p[0], p[1]] as Vec2))
    .filter((h) => h.length >= 3);
  return [{ outer, holes }];
};

/** Delete every link that references one of `edgeIds` (mirrors removeEdgesFromModel). */
const pruneLinksForEdges = (m: SceneModel, edgeIds: Set<Id>): void => {
  for (const [lid, link] of Object.entries(m.links) as [Id, Link][]) {
    if (edgeIds.has(link.referenceEdgeId) || edgeIds.has(link.dependentEdgeId)) delete m.links[lid];
  }
};

/**
 * Union (`add`) or difference (`subtract`) the drawn `cutter` ring against the
 * target solid, rewriting its outline in place. On a rejected gesture (no overlap /
 * total cut / degenerate) the model is left untouched and `ok` is false.
 */
export const applyExtrusionBoolean = (
  m: SceneModel,
  exId: Id,
  op: RegionBooleanOp,
  cutter: Ring,
): RegionBooleanOutcome => {
  const ex = m.extrusions[exId];
  if (!ex) return { ok: false, reason: 'degenerate', createdIds: [] };
  // A tilted solid's plan outline isn't its profile (v59) — reshaping the
  // profile wouldn't reshape what's on screen. Ineligible as a boolean target
  // until plan-space edits are re-derived through the tilt (see the design
  // doc's §8 gating table); refuse before any geometry runs.
  if (ex.tilt) return { ok: false, reason: 'tilted', createdIds: [] };

  const base = regionOfExtrusion(m, exId);
  const res = op === 'add' ? unionRegion(base, cutter) : subtractRegion(base, cutter);
  if (!res.ok) return { ok: false, reason: res.reason, createdIds: [] };
  return { ok: true, createdIds: writeExtrusionPieces(m, exId, res.pieces) };
};

/**
 * Write a boolean result onto solid `exId`: the largest piece reshapes it in
 * place (id / height / level / material kept), the rest become sibling solids
 * cloning its props and group membership. Returns the sibling ids. Shared with
 * the region combine commands (`combineRegions`).
 */
export const writeExtrusionPieces = (m: SceneModel, exId: Id, result: MultiPoly): Id[] => {
  const ex = m.extrusions[exId];
  if (!ex || result.length === 0) return [];
  // Largest piece first — it stays on the existing solid; the rest spawn siblings.
  const pieces = [...result].sort((a, b) => polygonArea(b.outer) - polygonArea(a.outer));

  // Gather the target's current edges (outer + holes) so their links can be pruned.
  const oldHoleProfiles = [...ex.holeProfileIds];
  const oldEdgeIds = new Set<Id>();
  for (const pid of [ex.outerProfileId, ...oldHoleProfiles]) {
    const p = m.profiles[pid];
    if (p) for (const eid of p.edgeIds) oldEdgeIds.add(eid);
  }
  // Snapshot per-view hidden edges by geometry (the rewrite mints fresh edge ids),
  // so unchanged outline edges keep their custom visibility after the reshape.
  const hiddenSnapshot = captureHiddenEdges(m, oldEdgeIds);

  // piece[0] → existing solid: reshape the outer ring in place, rebuild holes.
  replaceProfileRing(m, ex.outerProfileId, pieces[0].outer);
  for (const pid of oldHoleProfiles) {
    const p = m.profiles[pid];
    if (p) for (const eid of p.edgeIds) delete m.edges[eid];
    delete m.profiles[pid];
  }
  ex.holeProfileIds = pieces[0].holes.map((h, i) => createPolygonProfile(m, h, `${ex.name} hole ${i + 1}`));

  pruneLinksForEdges(m, oldEdgeIds);

  // piece[1..] → sibling solids cloning the target's type-level props (spread `ex`,
  // override id / name / rings). Keep group membership: any def holding the target
  // also holds the siblings.
  const createdIds: Id[] = [];
  const defsWithTarget = Object.values(m.componentDefs).filter((d) => d.memberIds.includes(exId));
  for (let i = 1; i < pieces.length; i++) {
    const piece = pieces[i];
    const sibId = makeId('extrusion');
    const label = `${ex.name} (${i + 1})`;
    m.extrusions[sibId] = {
      ...ex,
      id: sibId,
      name: label,
      outerProfileId: createPolygonProfile(m, piece.outer, label),
      holeProfileIds: piece.holes.map((h, hi) => createPolygonProfile(m, h, `${label} hole ${hi + 1}`)),
    };
    for (const d of defsWithTarget) d.memberIds.push(sibId);
    createdIds.push(sibId);
  }

  // Re-hide any unchanged outline edge that was hidden before the reshape — across
  // the reshaped solid and every sibling piece it split into.
  const newEdgeIds: Id[] = [];
  for (const eid of [exId, ...createdIds]) {
    const e = m.extrusions[eid];
    if (!e) continue;
    for (const pid of [e.outerProfileId, ...e.holeProfileIds]) {
      const p = m.profiles[pid];
      if (p) newEdgeIds.push(...p.edgeIds);
    }
  }
  restoreHiddenEdges(m, hiddenSnapshot, newEdgeIds);
  pruneOrphanEdgeOverrides(m, oldEdgeIds);

  return createdIds;
};
