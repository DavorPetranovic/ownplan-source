/**
 * Apply a 2D region boolean (Add area / Subtract area) to a text box (v112).
 *
 * A text box's outline is a closed {@link Profile} of real edges, as a filled
 * region's is, so the mapper follows the filled region one: the result reshapes
 * the outline profile **in place** (its id, so the note keeps pointing at it)
 * and the links, glues and fillets on the dropped edges are pruned. A note's
 * words wrap inside ONE outline: a result that splits into pieces or opens a
 * hole is refused (`oneRing`) and the model is left untouched.
 */
import { type SceneModel, type Id } from '../types';
import { unionRegion, subtractRegion, type Ring } from '../geometry/regionBoolean';
import { replaceProfileRing, captureHiddenEdges, restoreHiddenEdges, pruneOrphanEdgeOverrides } from '../model';
import { textBoxRing } from '../text/textBox';
import { type RegionBooleanOp, type RegionBooleanOutcome } from './types';

/** Delete every link, glue and fillet that names one of `edgeIds`. */
const pruneEdgeRefs = (m: SceneModel, edgeIds: Set<Id>): void => {
  for (const [lid, link] of Object.entries(m.links))
    if (edgeIds.has(link.referenceEdgeId) || edgeIds.has(link.dependentEdgeId)) delete m.links[lid];
  for (const [gid, g] of Object.entries(m.glues ?? {}))
    if ([g.a, g.b].some((x) => 'edgeId' in x && edgeIds.has(x.edgeId))) delete m.glues[gid];
  for (const [fid, f] of Object.entries(m.filletLinks ?? {}))
    if (edgeIds.has(f.arcEdgeId) || edgeIds.has(f.edge1Id) || edgeIds.has(f.edge2Id)) delete m.filletLinks![fid];
};

export const applyTextBoxBoolean = (m: SceneModel, annoId: Id, op: RegionBooleanOp, cutter: Ring): RegionBooleanOutcome => {
  const a = m.annotations[annoId];
  if (a?.kind !== 'text' || !a.boxProfileId) return { ok: false, reason: 'degenerate', createdIds: [] };
  const outer = textBoxRing(m, a);
  if (!outer) return { ok: false, reason: 'degenerate', createdIds: [] };
  const res = op === 'add' ? unionRegion([{ outer, holes: [] }], cutter) : subtractRegion([{ outer, holes: [] }], cutter);
  if (!res.ok) return { ok: false, reason: res.reason, createdIds: [] };
  if (res.pieces.length !== 1 || res.pieces[0].holes.length > 0) return { ok: false, reason: 'oneRing', createdIds: [] };

  const pid = a.boxProfileId;
  const oldEdgeIds = new Set<Id>(m.profiles[pid]?.edgeIds ?? []);
  // Per-view hidden edges survive by geometry (the rewrite mints fresh edge ids).
  const hiddenSnapshot = captureHiddenEdges(m, oldEdgeIds);
  replaceProfileRing(m, pid, res.pieces[0].outer);
  pruneEdgeRefs(m, oldEdgeIds);
  restoreHiddenEdges(m, hiddenSnapshot, m.profiles[pid]?.edgeIds ?? []);
  pruneOrphanEdgeOverrides(m, oldEdgeIds);
  return { ok: true, createdIds: [] };
};
