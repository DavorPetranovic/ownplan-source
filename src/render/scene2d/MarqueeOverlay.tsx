/**
 * Left-drag marquee (box) selection for the 2D plan.
 *
 * Left-click is no longer a camera pan (middle-drag pans now); instead a
 * left-press on empty space starts a selection rectangle. A back-plane behind
 * the geometry catches presses that miss everything — interactive elements
 * (edges, group units, vertices, link markers) claim their own press via
 * `onPointerDown` stopPropagation, so pressing one selects it rather than
 * starting a marquee. The drag itself is tracked with window listeners (so it
 * keeps working as the cursor passes over geometry) and screen→world unprojection.
 *
 * On release: a real drag box-selects every entity in the **active context**
 * (edges, groups, walls, solids, terrains, notes, doors and windows, stairs,
 * railings, beams and columns, rooms, roofs) under the box rule, where the
 * drag direction picks the rule — left→right selects only fully-enclosed objects
 * (window), right→left also grabs anything the box merely crosses (crossing),
 * mirroring AutoCAD. Shift adds to the current selection; a press with no drag is
 * a plain empty click — it steps out of an open group, else clears the selection.
 * Inactive while a move/draw/split/push-pull command owns input.
 */

import { useRef, useState } from 'react';
import { Line } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import type { ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import { entitiesInRect, renoContext, viewOf, workingBlockedLayers, withElementHides, type RectMode } from '@core/index';
import { useStore } from '@state/store';
import { planInputTile, tileViewpoint } from '@state/slices/tiles';
import { hoverBelongsTo } from '@state/slices/hover';
import { textBoxFocusOf } from '@state/textBoxFocus';
import { CapturePlane } from './capturePlane';
import { idleOverlaysStandDown } from './commandActive';
import { useTileId } from '../tileContext';

const ZP = -1; // behind the edges (z=0); only empty-space presses reach it
const ZL = 0.4; // rectangle visual, in front of edges
const DRAG_PX = 4; // screen px of movement before a press counts as a marquee
const WINDOW_COLOR = '#4a90d9'; // left→right: enclose-only (window) box
const CROSSING_COLOR = '#3fb56b'; // right→left: also-touch (crossing) box

type Pt = [number, number];

export const MarqueeOverlay = () => {
  const tileId = useTileId();
  const commandActive = useStore((s) => idleOverlaysStandDown(s, tileId));
  // The box selects plan entities by their plan XY: an object editor
  // elevation tile draws (h, z), so a box there would catch the wrong ones.
  // Clicks (pick the hovered member, clear on empty) still work there.
  const planBox = useStore((s) => planInputTile(s, tileId));
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const worldToActive = useStore((s) => s.worldToActive);
  const selectEntities = useStore((s) => s.selectEntities);
  const openSelectionPalette = useStore((s) => s.openSelectionPalette);
  const clearSelection = useStore((s) => s.clearSelection);
  const commitPick = useStore((s) => s.commitPick);
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);

  const startRef = useRef<Pt | null>(null);
  const draggedRef = useRef(false);
  const [rect, setRect] = useState<{ a: Pt; b: Pt } | null>(null);

  if (commandActive) return null;

  const zoom = (camera as THREE.OrthographicCamera).zoom || 1;
  const dragThreshold = DRAG_PX / zoom;

  // Screen (client px) → world XY on the plan, via NDC unprojection.
  const toWorld = (clientX: number, clientY: number): Pt => {
    const r = gl.domElement.getBoundingClientRect();
    const ndcX = ((clientX - r.left) / r.width) * 2 - 1;
    const ndcY = -((clientY - r.top) / r.height) * 2 + 1;
    const v = new THREE.Vector3(ndcX, ndcY, 0).unproject(camera);
    return [v.x, v.y];
  };

  const onWindowMove = (ev: PointerEvent) => {
    const start = startRef.current;
    if (!start) return;
    const cur = toWorld(ev.clientX, ev.clientY);
    if (!draggedRef.current && Math.hypot(cur[0] - start[0], cur[1] - start[1]) > dragThreshold) {
      draggedRef.current = true;
    }
    if (draggedRef.current && planBox) setRect({ a: start, b: cur });
  };

  const onWindowUp = (ev: PointerEvent) => {
    window.removeEventListener('pointermove', onWindowMove);
    window.removeEventListener('pointerup', onWindowUp);
    const start = startRef.current;
    startRef.current = null;
    if (!start) {
      setRect(null);
      return;
    }
    // A hover from another tile (a Tab-cycled pick there) means nothing here.
    const st0 = useStore.getState();
    if (st0.hover && !hoverBelongsTo(st0.hover, tileId)) st0.clearHover();
    // A free form in edit owns the view: a box takes nothing, as inside a terrain.
    if (draggedRef.current && !activeTerrainId && !st0.freeformEditId && planBox) {
      const endWorld = toWorld(ev.clientX, ev.clientY);
      // Drag direction picks the rule (world X = screen X under the top-down ortho
      // camera): left→right = window (enclosed only), right→left = crossing (touch).
      const mode: RectMode = endWorld[0] >= start[0] ? 'window' : 'crossing';
      // Convert the box into the active context's local frame (edges are local).
      // A terrain context has no marquee-selectable edges, so dragging is a no-op.
      const la = worldToActive(start);
      const lb = worldToActive(endWorld);
      const min: Pt = [Math.min(la[0], lb[0]), Math.min(la[1], lb[1])];
      const max: Pt = [Math.max(la[0], lb[0]), Math.max(la[1], lb[1])];
      // Multi-kind box selection (spatial index narrows the edge scan); scoped to
      // the active storey at top level (P2-T5). Hidden layers are passed so the
      // box skips undrawn groups/terrains, matching hover-pick.
      const st = useStore.getState();
      const { hiddenLayerIds, revealHiddenInView, activeRenovationFilterId, hiddenElementIds, workingLayerPresetId } = st;
      // This tile's storey and view (S6; the press focused it, so they are the shared ones).
      const { levelId: activeLevelId, viewId: activeViewId } = tileViewpoint(st, tileId);
      // Renovation-hidden elements are undrawn too (filter applies at top level only).
      const sel = entitiesInRect(
        model, min, max, mode, activeGroupId, activeLevelId,
        // Locked layers (DM-20) are skipped like hidden ones.
        workingBlockedLayers(model, hiddenLayerIds, workingLayerPresetId),
        withElementHides(renoContext(model, activeRenovationFilterId), model.renovationStyles, hiddenElementIds),
        // An annotation bound to another plan view is undrawn here.
        activeViewId,
        // An unframed text box outline (v112) in hand is drawn, so the box takes it, as the hover pick does.
        textBoxFocusOf(st),
      );
      // Edges hidden in the active view are undrawn: a box can't select them
      // (unless the reveal mode is showing them).
      const byEntity = activeViewId ? viewOf(st, activeViewId)?.overrides?.byEntity : undefined;
      if (byEntity && !revealHiddenInView)
        sel.edgeIds = sel.edgeIds.filter((id) => !byEntity[id]?.hidden);
      selectEntities(sel, ev.shiftKey);
      // Surface the Move / Rotate action palette at the cursor when the box caught
      // something (no-op on an empty box, which deselects).
      openSelectionPalette(ev.clientX, ev.clientY);
    } else if (draggedRef.current) {
      // dragged inside a terrain context or an elevation tile: nothing to box-select.
    } else if (hoverBelongsTo(useStore.getState().hover, tileId)) {
      // A press within snap range of an element (but over empty hit-area) lands
      // here: commit the pre-highlighted candidate so "click anywhere near it
      // selects the highlighted element" works. Only a hover computed in this
      // tile counts; one left over from another tile is dropped below.
      commitPick(ev.shiftKey, ev.clientX, ev.clientY);
    } else if (activeGroupId) {
      // Inside a group, an empty click only clears the selection — leaving is
      // explicit (context bar Close / Escape), mirroring the terrain context
      // (dev-note: "exiting group is too easy").
      clearSelection();
    } else if (activeTerrainId) {
      // Inside a terrain, an empty click only clears the internal selection -
      // leaving is explicit (the context bar's Close / Escape), so a missed
      // click on a contour or vertex can't dump the user out (dev-note bug).
      clearSelection();
    } else {
      clearSelection();
    }
    setRect(null);
    draggedRef.current = false;
  };

  const onPointerDown = (e: ThreeEvent<PointerEvent>) => {
    if (e.button !== 0) return; // left only — middle pans, right is reserved
    e.stopPropagation();
    startRef.current = [e.point.x, e.point.y];
    draggedRef.current = false;
    setRect(null);
    window.addEventListener('pointermove', onWindowMove);
    window.addEventListener('pointerup', onWindowUp);
  };

  const outline: [number, number, number][] | null = rect
    ? [
        [rect.a[0], rect.a[1], ZL],
        [rect.b[0], rect.a[1], ZL],
        [rect.b[0], rect.b[1], ZL],
        [rect.a[0], rect.b[1], ZL],
        [rect.a[0], rect.a[1], ZL],
      ]
    : null;

  // Direction cue (AutoCAD convention): dragging right shows a solid "window"
  // box (encloses only), dragging left a dashed "crossing" box (also touches).
  const windowMode = rect ? rect.b[0] >= rect.a[0] : true;
  const boxColor = windowMode ? WINDOW_COLOR : CROSSING_COLOR;

  return (
    <>
      <CapturePlane
        z={ZP}
        onPointerDown={onPointerDown}
        // Double-click opens the hovered closed group (kind 'group'), replacing
        // the per-edge dblclick handler the batched group linework no longer has.
        // On a stair it opens the stair editor.
        onDoubleClick={() => {
          const s = useStore.getState();
          const c = s.hover && hoverBelongsTo(s.hover, tileId) ? s.hover.candidates[s.hover.index] ?? null : null;
          if (c?.kind === 'group' && !s.activeGroupId && !s.activeTerrainId) s.enterGroup(c.id);
          else if (c?.kind === 'stair') s.openStairEditor(c.id);
        }}
      />

      {rect && outline && (
        <>
          <mesh position={[(rect.a[0] + rect.b[0]) / 2, (rect.a[1] + rect.b[1]) / 2, ZL - 0.05]}>
            <planeGeometry
              args={[Math.abs(rect.b[0] - rect.a[0]) || 0.001, Math.abs(rect.b[1] - rect.a[1]) || 0.001]}
            />
            <meshBasicMaterial color={boxColor} transparent opacity={0.08} depthWrite={false} />
          </mesh>
          <Line
            points={outline}
            color={boxColor}
            lineWidth={1}
            dashed={!windowMode}
            dashSize={120}
            gapSize={80}
          />
        </>
      )}
    </>
  );
};
