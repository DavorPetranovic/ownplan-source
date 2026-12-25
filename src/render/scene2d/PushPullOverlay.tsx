/**
 * Active push-pull overlay for the 2D plan. While a push-pull command runs this
 * renders an invisible full-plane capture surface that projects the cursor's
 * offset onto the edge normal (so motion is constrained perpendicular to the
 * edge), previews the offset edge plus the connector jogs that will bridge it
 * back to its in-line neighbours, and takes the clicks: a click on a snapped
 * point sets the reference (push to distance), any other click applies. The
 * distance sits in a box on the canvas (PushPullBox.tsx); with a reference a
 * dimension line runs from the reference to the pushed edge.
 */

import { Line } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import type { ThreeEvent } from '@react-three/fiber';
import { useStore } from '@state/store';
import { pushPullAxis } from '@state/slices/pushpull';
import { plantingAreaRing } from '@state/slices/plantingAreas';
import { planHudTile } from '@state/slices/tiles';
import { referenceEdgeWorld } from '@state/slices/underlayEdit';
import { COLORS } from '../edgeStyle';
import { useTileId } from '../tileContext';
import { PushPullMeasure, pushPullMeasure } from '../PushPullBox';
import { ActiveContextGroup } from './context';
import { CapturePlane } from './capturePlane';
import { SnapView, useReferenceSnapCandidates, useSnapVisibility } from './planSnap';

const ZP = 1; // in front of edges (camera looks down +Z)
const ZL = 0.3;

export const PushPullOverlay = () => {
  const pushpull = useStore((s) => s.pushpull);
  // Select stable refs (model + target) and derive the segment in the body — a
  // selector that returned a fresh `{start,end}` object each call would loop
  // `useSyncExternalStore` ("getSnapshot should be cached").
  const model = useStore((s) => s.model);
  const snapTolerance = useStore((s) => s.snapTolerance);
  const pushPullCursor = useStore((s) => s.pushPullCursor);
  const pushPullClick = useStore((s) => s.pushPullClick);
  const worldToActive = useStore((s) => s.worldToActive);
  // The box takes keyboard focus, so only the tile that carries the plan HUDs shows it.
  const tileId = useTileId();
  const hudTile = useStore(planHudTile);
  const zoom = useThree((s) => s.camera.zoom) || 1;
  // Reference candidates (trace + DXF around the cursor) — so push-pull snaps to
  // references just like the other tools, not only model geometry.
  const gatherRefs = useReferenceSnapCandidates();
  const snapVisibility = useSnapVisibility();

  // The target's two endpoints in the active frame: an edge's ends, or a wall
  // baseline run (`baseline[segIndex]→[segIndex+1]`).
  const t = pushpull?.target;
  let seg: { start: [number, number]; end: [number, number] } | null = null;
  if (t?.kind === 'edge') {
    const e = model.edges[t.edgeId];
    if (e) seg = { start: [e.start[0], e.start[1]], end: [e.end[0], e.end[1]] };
  } else if (t?.kind === 'terrainBoundary') {
    const terr = model.terrains[t.terrainId];
    const ring = t.hole !== undefined ? terr?.holes?.[t.hole] : terr?.boundary;
    if (ring && ring.length >= 3) {
      const a = ring[t.segIndex % ring.length];
      const b = ring[(t.segIndex + 1) % ring.length];
      seg = { start: [a[0], a[1]], end: [b[0], b[1]] };
    }
  } else if (t?.kind === 'planRegion' || t?.kind === 'plantingArea') {
    const ring = t.kind === 'planRegion' ? model.planRegions?.[t.id]?.outline : plantingAreaRing(model, t.id, t.ring);
    if (ring && ring.length >= 3) {
      const a = ring[t.segIndex % ring.length];
      const b = ring[(t.segIndex + 1) % ring.length];
      seg = { start: [a[0], a[1]], end: [b[0], b[1]] };
    }
  } else if (t?.kind === 'referenceEdge') {
    const e = referenceEdgeWorld(model, t.id, t.ring, t.edge);
    if (e) seg = { start: [e.a[0], e.a[1]], end: [e.b[0], e.b[1]] };
  } else if (t?.kind === 'wallSegment') {
    const w = model.walls[t.wallId];
    const a = w?.baseline[t.segIndex];
    const b = w?.baseline[t.segIndex + 1];
    if (a && b) seg = { start: [a[0], a[1]], end: [b[0], b[1]] };
  }

  const axis = pushpull ? pushPullAxis({ pushpull, model }) : null;
  if (!pushpull || !seg || !axis) return null;

  // A box holding text with no number leaves the edge where it was.
  const distance = Number.isFinite(pushpull.distance) ? pushpull.distance : 0;
  const dx = seg.end[0] - seg.start[0];
  const dy = seg.end[1] - seg.start[1];
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * distance;
  const ny = (dx / len) * distance;

  const s0: [number, number] = [seg.start[0], seg.start[1]];
  const e0: [number, number] = [seg.end[0], seg.end[1]];
  const s1: [number, number] = [seg.start[0] + nx, seg.start[1] + ny];
  const e1: [number, number] = [seg.end[0] + nx, seg.end[1] + ny];

  // px snap radius → world units (ortho: px = world * zoom).
  const snapWorld = snapTolerance / zoom;

  // The slice records what the offset locked onto (geometry around the cursor).
  const snap = pushpull.snap;
  const ghostColor = snap ? COLORS.hovered : COLORS.selected;
  const ref = pushpull.ref;
  const showBox = tileId === null || tileId === hudTile;

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    pushPullClick();
  };

  const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
    const world: [number, number] = [e.point.x, e.point.y];
    pushPullCursor(worldToActive(world), snapWorld, gatherRefs(world), snapVisibility());
  };

  return (
    <>
      <CapturePlane z={ZP} onClick={handleClick} onPointerMove={handlePointerMove} />

      {/* Previews are in the active context's local frame (edge coords). */}
      <ActiveContextGroup>
        {/* Ghost of the pushed edge at its new offset position (brightened when
            the offset is locked flush with a nearby vertex/edge). */}
        <Line
          points={[
            [s1[0], s1[1], ZL],
            [e1[0], e1[1], ZL],
          ]}
          color={ghostColor}
          lineWidth={3}
        />

        {/* Shared snap indicator (same glyph as measure) at the geometry the offset
            locked onto around the cursor — no projecting search line. */}
        <SnapView snap={snap} zoom={zoom} />
        {/* The reference keeps its glyph while it is set. */}
        {ref && <SnapView snap={{ point: [ref.point[0], ref.point[1]], kind: 'vertex', guides: [] }} zoom={zoom} />}

        {/* Connector jogs back to the original in-line neighbours. */}
        <Line
          points={[
            [s0[0], s0[1], ZL],
            [s1[0], s1[1], ZL],
          ]}
          color={COLORS.dependent}
          lineWidth={1.5}
          dashed
          dashSize={120}
          gapSize={80}
        />
        <Line
          points={[
            [e1[0], e1[1], ZL],
            [e0[0], e0[1], ZL],
          ]}
          color={COLORS.dependent}
          lineWidth={1.5}
          dashed
          dashSize={120}
          gapSize={80}
        />

        {/* The distance box, on the dimension from the reference when one is set. */}
        <PushPullMeasure m={pushPullMeasure(axis, pushpull, ZL)} normal={axis.normal} fromRef={!!ref} showBox={showBox} />
      </ActiveContextGroup>
    </>
  );
};
