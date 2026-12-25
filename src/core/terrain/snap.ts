/**
 * Snap candidates for a terrain (site mesh). A terrain stores only authoring
 * inputs — a closed boundary, interior contours, spot points and material
 * regions — none of which live in `m.edges`, so the generic `snapPoint` can't
 * see them. This flattens all of them into an explicit `SnapEdge[]` (world XY,
 * where terrains live) so the plan tools' cursor can lock onto a terrain's
 * boundary corner, a contour vertex, a spot height, or a region outline.
 *
 * Terrains on a hidden layer are skipped, so snapping never locks onto geometry
 * the renderer isn't drawing (mirrors `visibleWorldEdges` for groups).
 */

import { type SceneModel, type Id } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { type Vec3 } from '../geometry/vec3';
import { type SnapEdge } from '../model';
import { type RenoContext, isRenoHidden } from '../renovation';

const xy = (p: Vec2 | Vec3): Vec2 => [p[0], p[1]];

/** Push the edges of a polyline ring into `out` (optionally closing it). */
const pushRing = (out: SnapEdge[], ring: (Vec2 | Vec3)[], closed: boolean) => {
  for (let i = 0; i + 1 < ring.length; i++) out.push({ start: xy(ring[i]), end: xy(ring[i + 1]) });
  if (closed && ring.length >= 2) out.push({ start: xy(ring[ring.length - 1]), end: xy(ring[0]) });
};

/**
 * Every terrain's snappable geometry as world-XY {@link SnapEdge}s: boundary +
 * contours + region outlines (as edges) and spot heights (as zero-length vertex
 * candidates). `hiddenLayerIds` drops terrains whose layer is toggled off.
 */
export const terrainSnapCandidates = (
  m: SceneModel,
  hiddenLayerIds: Record<Id, boolean> = {},
  reno: RenoContext | null = null,
): SnapEdge[] => {
  const out: SnapEdge[] = [];
  for (const t of Object.values(m.terrains)) {
    if (t.layerId && hiddenLayerIds[t.layerId]) continue; // hidden → not drawn, not snapped
    if (isRenoHidden(t, reno)) continue; // renovation-hidden → not drawn, not snapped
    pushRing(out, t.boundary, true);
    for (const h of t.holes ?? []) pushRing(out, h, true); // mesh-void rims snap like the boundary
    for (const c of Object.values(t.contours)) pushRing(out, c.points, !!c.closed);
    // Region outlines are real edges since v30 — the generic edge snapping
    // (worldEdges + hidden/reno gates) owns them; pushing the ring here again
    // would double-offer and bypass the per-region renovation gate.
    // Spot heights are lone points → zero-length edges so their vertex snaps.
    for (const p of Object.values(t.points)) out.push({ start: xy(p.position), end: xy(p.position) });
  }
  return out;
};
