/**
 * Hover pre-selection ("hover-pick") driver for the 2D plan.
 *
 * A single front-most, fully transparent plane with **only** an `onPointerMove`
 * handler. Each move recomputes the ranked pick candidates under the cursor
 * (`updateHoverAt`) so the renderers can pre-highlight the best guess; pressing
 * **Tab** cycles through overlapping candidates (the Tab key itself is handled by
 * the focus-follows-mouse handler in `App.tsx`). Because the plane handles only
 * `pointermove`, it does **not** swallow clicks — r3f only blocks an event type
 * when a handler for *that* type calls `stopPropagation`, so `onClick` /
 * `onPointerDown` still reach the elements behind it (and the marquee back-plane).
 *
 * The candidate list / pre-highlight readout is a plain DOM overlay
 * (`ui/HoverPickList.tsx`) so it is never clipped by the 3D projection near the
 * viewport edges — this overlay only computes the hover state.
 *
 * Idle only: while any command (isCommandActive2d: move, draw, section line...) owns input
 * the overlay unmounts and the hover is cleared, so nothing pre-highlights
 * mid-command.
 */

import { useEffect } from 'react';
import { useThree } from '@react-three/fiber';
import type { ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import { useStore } from '@state/store';
import { tileSketchPlane, tileViewpoint } from '@state/slices/tiles';
import { markHoverTile } from '@state/slices/hover';
import { CapturePlane } from './capturePlane';
import { idleOverlaysStandDown } from './commandActive';
import { useTileId } from '../tileContext';
import { escapeClosesPickList } from './pickListKeys';

const Z = 0.9; // in front of every interactive element (vertices z=0.25), below commands

export const PickOverlay = () => {
  const tileId = useTileId();
  const commandActive = useStore((s) => idleOverlaysStandDown(s, tileId));
  const updateHoverAt = useStore((s) => s.updateHoverAt);
  const clearHover = useStore((s) => s.clearHover);
  const worldToActive = useStore((s) => s.worldToActive);
  const snapTolerance = useStore((s) => s.snapTolerance);
  const camera = useThree((s) => s.camera);

  // Tab (cycle overlapping candidates) is handled by the always-mounted
  // focus-follows-mouse handler in App.tsx so it works in every layout — this
  // overlay only computes the hover state the candidate cycling steps through.

  // Drop any stale pre-selection when a command takes over (or on unmount).
  useEffect(() => {
    if (commandActive) clearHover();
    return () => clearHover();
  }, [commandActive, clearHover]);

  // Escape closes the Tab candidate list first, and only that (see pickListKeys).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const next = escapeClosesPickList(useStore.getState().hover, e.key);
      if (!next) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      useStore.setState({ hover: next });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  if (commandActive) return null;

  const zoom = (camera as THREE.OrthographicCamera).zoom || 1;
  const radius = snapTolerance / zoom;

  const onPointerMove = (e: ThreeEvent<PointerEvent>) => {
    // Hover picks on the storey and view of the tile under the cursor (S6),
    // which need not be the focused one.
    // In an object editor, the tile's own sketch plane too (Top, Front, Left, Right).
    const st = useStore.getState();
    const { levelId, viewId } = tileViewpoint(st, tileId);
    updateHoverAt(worldToActive([e.point.x, e.point.y]), radius, [e.nativeEvent.clientX, e.nativeEvent.clientY], {
      levelId,
      viewId,
      plane: tileSketchPlane(st, tileId),
    });
    // The hover belongs to this tile: only a click here may commit it.
    markHoverTile(useStore.getState().hover, tileId);
  };

  // No `onPointerLeave={clearHover}`: moving onto the DOM candidate list (which
  // overlays the canvas) would otherwise fire it and dismiss the list before a
  // row could be clicked. Hover clears when the cursor moves over empty canvas
  // (`updateHoverAt` → no candidates), after a pick is committed, or when the
  // pointer leaves the tile for anything but that list (ViewTiles,
  // `hoverEndsOnTileLeave`).
  return (
    <CapturePlane z={Z} onPointerMove={onPointerMove} />
  );
};
