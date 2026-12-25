/**
 * Apply a 2D region boolean (Add area / Subtract area) to a {@link FilledRegion}.
 *
 * A filled region's outline is a closed {@link Profile} of real edges (like an
 * extrusion's face), so the mapper mirrors the extrusion one: the largest result
 * piece reshapes the outer profile **in place** (id / fill / pen / level kept) and
 * rebuilds the hole profiles; any extra pieces from a cut-through become **sibling**
 * filled regions cloning its props. Because the edges are first-class, any link
 * anchored to a dropped edge is pruned (the delete-path contract).
 */
import { type SceneModel, type Id, type Link } from '../types';
import { polygonArea } from '../geometry/polygon';
import { unionRegion, subtractRegion, type Ring, type MultiPoly } from '../geometry/regionBoolean';
import { makeId, createPolygonProfile, replaceProfileRing, filledRegionRings, captureHiddenEdges, restoreHiddenEdges, pruneOrphanEdgeOverrides } from '../model';
import { type RegionBooleanOp, type RegionBooleanOutcome } from './types';

/** Delete every link that references one of `edgeIds` (mirrors removeEdgesFromModel). */
const pruneLinksForEdges = (m: SceneModel, edgeIds: Set<Id>): void => {
  for (const [lid, link] of Object.entries(m.links) as [Id, Link][]) {
    if (edgeIds.has(link.referenceEdgeId) || edgeIds.has(link.dependentEdgeId)) delete m.links[lid];
  }
};

export const applyFilledRegionBoolean = (
  m: SceneModel,
  id: Id,
  op: RegionBooleanOp,
  cutter: Ring,
): RegionBooleanOutcome => {
  const fr = m.filledRegions[id];
  if (!fr) return { ok: false, reason: 'degenerate', createdIds: [] };

  const { outer, holes } = filledRegionRings(m, id);
  const res = op === 'add' ? unionRegion([{ outer, holes }], cutter) : subtractRegion([{ outer, holes }], cutter);
  if (!res.ok) return { ok: false, reason: res.reason, createdIds: [] };
  return { ok: true, createdIds: writeFilledRegionPieces(m, id, res.pieces) };
};

/**
 * Write a boolean result onto filled region `id`: the largest piece reshapes
 * it in place (id / fill / pen / level kept), the rest become sibling regions
 * cloning its props. Returns the sibling ids. Shared with the region combine
 * commands (`combineRegions`).
 */
export const writeFilledRegionPieces = (m: SceneModel, id: Id, result: MultiPoly): Id[] => {
  const fr = m.filledRegions[id];
  if (!fr || result.length === 0) return [];
  // Largest piece first — it stays on the existing region; the rest spawn siblings.
  const pieces = [...result].sort((a, b) => polygonArea(b.outer) - polygonArea(a.outer));

  // Gather the region's current edges (outer + holes) so their links can be pruned.
  const oldHoleProfiles = [...fr.holeProfileIds];
  const oldEdgeIds = new Set<Id>();
  for (const pid of [fr.outerProfileId, ...oldHoleProfiles]) {
    const p = m.profiles[pid];
    if (p) for (const eid of p.edgeIds) oldEdgeIds.add(eid);
  }
  // Snapshot per-view hidden edges by geometry (the rewrite mints fresh edge ids),
  // so unchanged outline edges keep their custom visibility after the reshape.
  const hiddenSnapshot = captureHiddenEdges(m, oldEdgeIds);

  // piece[0] → existing region: reshape the outer profile in place, rebuild holes.
  replaceProfileRing(m, fr.outerProfileId, pieces[0].outer);
  for (const pid of oldHoleProfiles) {
    const p = m.profiles[pid];
    if (p) for (const eid of p.edgeIds) delete m.edges[eid];
    delete m.profiles[pid];
  }
  fr.holeProfileIds = pieces[0].holes.map((h, i) => createPolygonProfile(m, h, `${fr.name} hole ${i + 1}`));

  pruneLinksForEdges(m, oldEdgeIds);

  // piece[1..] → sibling regions cloning the props (spread `fr`, override rings).
  const createdIds: Id[] = [];
  for (let i = 1; i < pieces.length; i++) {
    const piece = pieces[i];
    const sibId = makeId('fillregion');
    const label = `${fr.name} (${i + 1})`;
    m.filledRegions[sibId] = {
      ...fr,
      id: sibId,
      name: label,
      outerProfileId: createPolygonProfile(m, piece.outer, `${label} outline`),
      holeProfileIds: piece.holes.map((h, hi) => createPolygonProfile(m, h, `${label} hole ${hi + 1}`)),
    };
    createdIds.push(sibId);
  }

  // Re-hide any unchanged outline edge that was hidden before the reshape — across
  // the reshaped region and every sibling piece it split into.
  const newEdgeIds: Id[] = [];
  for (const rid of [id, ...createdIds]) {
    const r = m.filledRegions[rid];
    if (!r) continue;
    for (const pid of [r.outerProfileId, ...r.holeProfileIds]) {
      const p = m.profiles[pid];
      if (p) newEdgeIds.push(...p.edgeIds);
    }
  }
  restoreHiddenEdges(m, hiddenSnapshot, newEdgeIds);
  pruneOrphanEdgeOverrides(m, oldEdgeIds);

  return createdIds;
};
