/**
 * Renders a selectable handle at every distinct vertex (coincident edge
 * endpoints collapsed into one). Clicking a handle opens the contextual palette
 * for that vertex, whose Move action drives all edges meeting there via
 * shared-vertex topology. Shift+click is left to the edges; vertices are a
 * single-target pick.
 *
 * The handle is drawn **only** when the vertex is selected (green) or
 * hover-pre-selected (cyan) — at rest it's a fully transparent (but still
 * clickable) quad, so the plan isn't littered with a blue dot on every corner.
 * Hover is computed by `PickOverlay` independently of these meshes, so pointing
 * at a vertex lights it up and a click still lands on the (always-mounted) mesh.
 */

import { useRef, type ReactElement } from 'react';
import type { ThreeEvent } from '@react-three/fiber';
import { contextEdgeIds, vec2, edgeIdsOnLevel, renoHiddenProfileIds, hiddenLayerEdgeIds, hiddenTextBoxEdgeIds, DistinctPoints } from '@core/index';
import { useStore } from '@state/store';
import { useTileLevelId, useTileView, useTileReveal } from '../tileContext';
import { COLORS } from '../edgeStyle';
import { useRenoContext } from '../useRenoContext';
import { ActiveContextGroup } from './context';
import { usePreselectedVertex } from './usePreselect';
import { useOverlayScale } from './useOverlayScale';
import { useTextBoxFocus } from './useTextBoxFocus';

/**
 * In front of edges (Z=0) so handles are easy to grab, and over a note's opaque
 * background (Annotations2D 0.288) so a text box's corners stay reachable as a
 * fill's do; under the note's glyphs (0.3).
 */
export const VERTEX_HANDLE_Z = 0.295;
export const VERTEX_HANDLE_PX = 11; // handle extent at rest (screen px)
/** A shown handle (selected or pre-selected) is this much larger than at rest. */
export const VERTEX_HANDLE_SHOWN = 1.4;

const VertexHandle = ({ point }: { point: [number, number] }) => {
  const selectedVertex = useStore((s) => s.selectedVertex);
  const commitPick = useStore((s) => s.commitPick);
  const preselected = usePreselectedVertex(point);
  const { px } = useOverlayScale();

  const selected = selectedVertex != null && vec2.equals(selectedVertex, point);
  // Show the handle only when selected (committed) or hover-pre-selected; at rest
  // it's invisible so plan corners aren't peppered with permanent blue dots.
  const shown = selected || preselected;
  const color = selected ? COLORS.selected : COLORS.preselect;
  // Pixel-stable: a constant on-screen size at any zoom (× the user's overlay scale).
  const half = (shown ? VERTEX_HANDLE_SHOWN : 1) * px(VERTEX_HANDLE_PX);

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    commitPick(e.nativeEvent.shiftKey, e.nativeEvent.clientX, e.nativeEvent.clientY);
  };

  return (
    <mesh
      position={[point[0], point[1], VERTEX_HANDLE_Z]}
      // At rest the handle draws nothing; hidden, it still takes the click (three raycasts hidden objects).
      visible={shown}
      onClick={handleClick}
      onPointerDown={(e) => e.stopPropagation()} // claim the press so it isn't a marquee
    >
      <planeGeometry args={[half, half]} />
      {/* Always mounted (so it stays clickable), but transparent until shown. */}
      <meshBasicMaterial color={color} transparent opacity={shown ? 1 : 0} />
    </mesh>
  );
};

export const Vertices2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeView = useTileView();
  const reveal = useTileReveal();
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const activeLevelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  // Renovation filter (top-level context only, D3): no handles on hidden edges.
  const reno = useRenoContext(activeGroupId !== null || activeTerrainId !== null);
  const renoHiddenProfiles = renoHiddenProfileIds(model, reno);
  // No handles on edges whose element sits on a hidden layer.
  const hiddenEdges = hiddenLayerEdgeIds(model, hiddenLayerIds);
  // An unframed text box's corners (v112) take handles only while it is selected.
  const offBoxEdges = hiddenTextBoxEdgeIds(model, useTextBoxFocus());
  // The handle elements of the last render, by key (see below).
  const handles = useRef(new Map<string, ReactElement>());

  // No model vertex handles while a terrain context is open.
  if (activeTerrainId) return null;

  // Only the active editing context exposes vertex handles, in that frame's
  // local coordinates (wrapped in its transform below). Collapse coincident
  // endpoints into one handle. At top level, restrict to the active storey (P2-T5).
  const levelEdges = activeGroupId === null ? edgeIdsOnLevel(model, activeLevelId) : null;
  // Stage 17: a grid of kept points answers "equal to one kept already" (the
  // same vec2.equals test) where a scan of every kept point did (quadratic).
  const distinct = new DistinctPoints();
  for (const id of contextEdgeIds(model, activeGroupId)) {
    if (levelEdges && !levelEdges.has(id)) continue;
    if (hiddenEdges.has(id) || offBoxEdges.has(id)) continue; // element on a hidden layer, or an unframed box
    // No handles on edges hidden in the active view (unless revealing them).
    if (!reveal && activeView?.overrides?.byEntity?.[id]?.hidden) continue;
    const e = model.edges[id];
    if (!e) continue;
    // No handles on edges the renovation filter hides (owner status).
    if (renoHiddenProfiles && e.profileId && renoHiddenProfiles.has(e.profileId)) continue;
    distinct.add(e.start);
    distinct.add(e.end);
  }

  // A handle whose key (point and place) is unchanged keeps its element object,
  // so React skips it: a commit renders only the handles that moved.
  const prev = handles.current;
  const next = new Map<string, ReactElement>();
  const elements = distinct.points.map((p, i) => {
    const key = `${p[0]},${p[1]},${i}`;
    const el = prev.get(key) ?? <VertexHandle key={key} point={[p[0], p[1]]} />;
    next.set(key, el);
    return el;
  });
  handles.current = next;

  return <ActiveContextGroup>{elements}</ActiveContextGroup>;
};
