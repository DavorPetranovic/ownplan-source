/**
 * Hooks for reading the current "hover-pick" pre-selection in the renderers.
 *
 * `updateHoverAt` (driven by PickOverlay) rebuilds a ranked candidate list on
 * **every** pointer move; the one at `hover.index` is what a click commits and
 * Tab cycles. To keep that cheap as element counts grow, each hook below selects
 * a **primitive** (boolean / index) straight from the store, so a component
 * re-renders only when *its own* highlight flips — not on every move just because
 * the `hover` object identity changed.
 */

import { useStore } from '@state/store';
import { type PickCandidate, vec2 } from '@core/index';

/** The active candidate at the moment of selection (internal helper). */
const active = (s: { hover: { candidates: PickCandidate[]; index: number } | null }): PickCandidate | null =>
  s.hover ? s.hover.candidates[s.hover.index] ?? null : null;

/** Number of overlapping candidates under the cursor (for the Tab "i/n" badge). */
export const useHoverCount = (): number => useStore((s) => s.hover?.candidates.length ?? 0);

// An edge pre-highlights when it is the hovered candidate, or when the hovered
// candidate is the whole `openPath` that owns it (so the connected polyline
// lights up as one unit). `profileId` is the edge's owning profile (if any).
export const usePreselectedEdge = (id: string, profileId?: string): boolean =>
  useStore((s) => {
    const c = active(s);
    if (!c) return false;
    if (c.kind === 'edge') return c.id === id;
    if (c.kind === 'openPath') return profileId != null && c.id === profileId;
    return false;
  });

export const usePreselectedFace = (extrusionId: string): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'face' && c.id === extrusionId;
  });

export const usePreselectedRevolve = (revolveId: string): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'revolve' && c.id === revolveId;
  });

export const usePreselectedImportedModel = (id: string): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'importedModel' && c.id === id;
  });

/** A sweep, loft or free form pre-highlights when its plan area candidate is the hovered one. */
export const usePreselectedSolidKind = (kind: 'sweep' | 'loft' | 'freeform' | 'plant' | 'lamp', id: string): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === kind && c.id === id;
  });

export const usePreselectedFilledRegion = (id: string): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'filledRegion' && c.id === id;
  });

export const usePreselectedDimension = (id: string): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'dimension' && c.id === id;
  });

export const usePreselectedText = (id: string): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'text' && c.id === id;
  });

/** True while this text note is anywhere in the hover candidate list (Tab may have moved past it). */
export const useTextInHover = (id: string): boolean =>
  useStore((s) => !!s.hover?.candidates.some((c) => c.kind === 'text' && c.id === id));

export const usePreselectedGroup = (groupId: string): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'group' && c.id === groupId;
  });

export const usePreselectedLink = (linkId: string): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'link' && c.id === linkId;
  });

export const usePreselectedVertex = (point: [number, number]): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'vertex' && vec2.equals(c.point, point);
  });

export const usePreselectedTerrain = (id: string): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'terrain' && c.id === id;
  });

export const usePreselectedWall = (id: string): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'wall' && c.id === id;
  });

export const usePreselectedWallSegment = (wallId: string, segIndex: number): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'wallSegment' && c.wallId === wallId && c.segIndex === segIndex;
  });

/** The hovered wall node's point, as "x,y" (a primitive, so only a change re-renders), or null. */
export const usePreselectedWallNode = (): string | null =>
  useStore((s) => {
    const c = active(s);
    if (c?.kind !== 'wallVertex') return null;
    const p = s.model.walls[c.wallId]?.baseline[c.index];
    return p ? `${p[0]},${p[1]}` : null;
  });

/** The hovered beam end's point, as "x,y", or null. */
export const usePreselectedBeamEnd = (): string | null =>
  useStore((s) => {
    const c = active(s);
    if (c?.kind !== 'beamEnd') return null;
    const x = s.model.structuralMembers?.[c.id];
    return x?.kind === 'beam' ? `${x[c.end][0]},${x[c.end][1]}` : null;
  });

export const usePreselectedBoundaryPoint = (terrainId: string, index: number): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'boundaryPoint' && c.terrainId === terrainId && c.index === index;
  });

/** True when any boundary-outline segment of this terrain is the active candidate
 *  (the outline styles as one loop, so hover highlights the whole boundary). */
export const usePreselectedBoundaryEdge = (terrainId: string): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'boundaryEdge' && c.terrainId === terrainId;
  });

export const usePreselectedContour = (terrainId: string, id: string): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'contour' && c.terrainId === terrainId && c.id === id;
  });

export const usePreselectedContourVertex = (terrainId: string, contourId: string, index: number): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'contourVertex' && c.terrainId === terrainId && c.contourId === contourId && c.index === index;
  });

export const usePreselectedSpot = (terrainId: string, id: string): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'spot' && c.terrainId === terrainId && c.id === id;
  });

export const usePreselectedRegion = (terrainId: string, id: string): boolean =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'region' && c.terrainId === terrainId && c.id === id;
  });

/** Index of this reference's hovered DXF polyline, or null (primitive → stable). */
export const usePreselectedReferenceLine = (refId: string): number | null =>
  useStore((s) => {
    const c = active(s);
    return c?.kind === 'reference' && c.refId === refId && c.index >= 0 ? c.index : null;
  });

/**
 * What of this underlay the hover is on, as a primitive: 'body' (the underlay
 * itself), `e<ring>:<edge>` / `v<ring>:<vertex>` (a boundary part), or null
 * (elsewhere, or one of its DXF lines).
 */
export const usePreselectedUnderlayPart = (refId: string): string | null =>
  useStore((s) => {
    const c = active(s);
    if (c?.kind !== 'reference' || c.refId !== refId || c.index >= 0) return null;
    if (c.ring !== undefined && c.vertex !== undefined) return `v${c.ring}:${c.vertex}`;
    if (c.ring !== undefined && c.edge !== undefined) return `e${c.ring}:${c.edge}`;
    return 'body';
  });
