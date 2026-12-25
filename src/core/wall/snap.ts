/**
 * Snap candidates for editing a wall baseline. A wall's baseline lives on the
 * `Wall` record, not in `m.edges`, so the generic `snapPoint` (which scans model
 * edges) can't see other walls. This assembles an explicit `SnapEdge[]` —
 * top-level model edges + every wall's baseline segments + the project origin —
 * to feed `snapAmong`, so a dragged wall node locks onto other walls, model
 * geometry, and (0,0). Top-level only (walls are world-coordinate), matching
 * where walls live; grouped geometry (a different frame) is excluded.
 */

import { isFreeOpening, type SceneModel, type Id } from '../types';
import { type SnapEdge, hiddenLayerEdgeIds, isLayerHidden } from '../model';
import { contextEdgeIds } from '../group';
import { hiddenTextBoxEdgeIds } from '../text/textBox';
import { type RenoContext, isRenoHidden, renoHiddenProfileIds } from '../renovation';
import { wallOutline } from './outline';
import { doorSwings, openingJambSegments, openingQuad } from './openings';
import { stairSnapSegments } from '../stair';
import { structuralMembersOf, structuralSnapSegments } from '../structural';
import { railingsOf, railingSnapSegments } from '../railings';
import { lampEnds } from '../lamp/plan';

export const wallSnapCandidates = (
  m: SceneModel,
  reno: RenoContext | null = null,
  hiddenLayerIds: Record<Id, boolean> = {},
): SnapEdge[] => {
  const out: SnapEdge[] = [];
  // Elements on a hidden layer, or hidden by the active renovation filter, are
  // not drawn, so the cursor must not lock onto them either.
  const layerHiddenEdges = hiddenLayerEdgeIds(m, hiddenLayerIds);
  const renoHiddenProfiles = renoHiddenProfileIds(m, reno);
  const unframed = hiddenTextBoxEdgeIds(m); // an unframed text box outline (v112) is not drawn at rest
  // Top-level model edges (ungrouped) — the frame walls share.
  for (const id of contextEdgeIds(m, null)) {
    const e = m.edges[id];
    if (!e) continue;
    if (layerHiddenEdges.has(id) || unframed.has(id)) continue;
    if (renoHiddenProfiles && e.profileId && renoHiddenProfiles.has(e.profileId)) continue;
    out.push({ start: [e.start[0], e.start[1]], end: [e.end[0], e.end[1]], ...(e.sweep !== undefined ? { sweep: e.sweep } : {}) });
  }
  for (const w of Object.values(m.walls)) {
    if (isRenoHidden(w, reno) || isLayerHidden(w.layerId, hiddenLayerIds)) continue; // hidden → not drawn, not snapped
    // Baseline segments (centreline run, curved where a baselineArc says so): so
    // walls snap end-to-end, including the same wall's other nodes; the caller
    // excludes the moving node from itself.
    for (let i = 0; i + 1 < w.baseline.length; i++) {
      const s = w.baselineArcs?.find((a) => a.segment === i)?.sweep;
      out.push({
        start: [w.baseline[i][0], w.baseline[i][1]],
        end: [w.baseline[i + 1][0], w.baseline[i + 1][1]],
        ...(s !== undefined ? { sweep: s } : {}),
      });
    }
    // Face/outline segments (the derived band): every wall *point* is snappable,
    // not just the baseline — so you can align to a real wall face/corner. Closed
    // loop, so wrap the last vertex back to the first.
    const ring = wallOutline(m, w);
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      out.push({ start: [a[0], a[1]], end: [b[0], b[1]] });
    }
    // Door / window jambs: the corners of each opening in the band.
    for (const [a, b] of openingJambSegments(m, w.id)) out.push({ start: [a[0], a[1]], end: [b[0], b[1]] });
  }
  // Stairs: the footprint and every tread line.
  for (const st of Object.values(m.stairs ?? {})) {
    if (isRenoHidden(st, reno) || isLayerHidden(st.layerId, hiddenLayerIds)) continue;
    for (const [a, b] of stairSnapSegments(st)) out.push({ start: [a[0], a[1]], end: [b[0], b[1]] });
  }
  // Beams and columns (v82): their plan outline edges and reference line.
  for (const x of structuralMembersOf(m)) {
    if (isRenoHidden(x, reno) || isLayerHidden(x.layerId, hiddenLayerIds)) continue;
    for (const [a, b] of structuralSnapSegments(m, x)) out.push({ start: [a[0], a[1]], end: [b[0], b[1]] });
  }
  // Railings (v95): their path segments.
  for (const r of railingsOf(m)) {
    if (isRenoHidden(r, reno) || isLayerHidden(r.layerId, hiddenLayerIds)) continue;
    for (const [a, b] of railingSnapSegments(m, r)) out.push({ start: [a[0], a[1]], end: [b[0], b[1]] });
  }
  // Free doors and windows (v118): the outline of their depth and a door's open leaf.
  for (const o of Object.values(m.openings ?? {})) {
    if (!isFreeOpening(o) || isRenoHidden(o, reno) || isLayerHidden(o.layerId, hiddenLayerIds)) continue;
    const quad = openingQuad(m, o);
    if (!quad) continue;
    const c = quad.corners;
    for (let i = 0; i < 4; i++) out.push({ start: [c[i][0], c[i][1]], end: [c[(i + 1) % 4][0], c[(i + 1) % 4][1]] });
    for (const { leaf } of doorSwings(m, o)) out.push({ start: [leaf[0][0], leaf[0][1]], end: [leaf[1][0], leaf[1][1]] });
  }
  // Plants (v124): the trunk. Planting areas: their outline.
  for (const p of Object.values(m.plants ?? {}))
    if (!isRenoHidden(p, reno) && !isLayerHidden(p.layerId, hiddenLayerIds)) out.push({ start: p.position, end: p.position });
  // Lamps (v126): the light point, or the two ends of a line.
  for (const l of Object.values(m.lamps ?? {})) {
    if (isRenoHidden(l, reno) || isLayerHidden(l.layerId, hiddenLayerIds)) continue;
    const [a, b] = lampEnds(l);
    out.push({ start: a, end: b });
  }
  for (const a of Object.values(m.plantingAreas ?? {})) {
    if (isRenoHidden(a, reno) || isLayerHidden(a.layerId, hiddenLayerIds)) continue;
    for (const r of [a.boundary, ...(a.holes ?? [])]) r.forEach((p, i) => out.push({ start: p, end: r[(i + 1) % r.length] }));
  }
  // The project origin as a (zero-length) vertex candidate.
  out.push({ start: [0, 0], end: [0, 0] });
  return out;
};
