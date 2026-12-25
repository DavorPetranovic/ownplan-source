/**
 * Active-split overlay for the 2D plan. While Add vertex runs this renders an
 * invisible full-plane capture surface that projects the cursor onto the
 * target edge (so the new vertex is constrained to the line), previews the
 * vertex position, and commits on click. Two boxes sit on the edge: the
 * distance from the new vertex to the edge's start and to its end; Tab types
 * into them (the app key handler). Divide shows the cut points and one box,
 * the number of parts; a click commits it too.
 */

import { useThree } from '@react-three/fiber';
import type { ThreeEvent } from '@react-three/fiber';
import { divideCountValid, edgeDividePoints, edgePathLength, edgePointAt, pointAlongEdge, type Edge } from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { useStore } from '@state/store';
import { splitBoxValues, splitTargetEdge, type SplitState } from '@state/slices/split';
import { planHudTile } from '@state/slices/tiles';
import { useTileId } from '../tileContext';
import { SplitBoxes, type SplitBoxSpec } from '../SplitBoxes';
import { COLORS } from '../edgeStyle';
import { ActiveContextGroup } from './context';
import { CapturePlane } from './capturePlane';
import { useReferenceSnapCandidates, useSnapVisibility, SnapView } from './planSnap';
import { useOverlayScale } from './useOverlayScale';

const ZP = 1; // in front of edges (camera looks down +Z)
const ZL = 0.3;
const MARK_PX = 8; // half-size of the preview vertex (screen px)

const p3 = (p: Vec2): [number, number, number] => [p[0], p[1], ZL];

/** The boxes on the edge: two distances for Add vertex, the number of parts for Divide. */
export const splitBoxSpecs = (edge: Edge, split: SplitState): SplitBoxSpec[] => {
  const length = edgePathLength(edge);
  if (split.parts !== undefined) {
    const mid = edgePointAt(edge, length / 2);
    return [{ box: 'parts', at: p3(mid.point), dir: [mid.dir[0], mid.dir[1], 0], value: split.parts }];
  }
  const v = splitBoxValues(split, length);
  // A box holding text with no number keeps its boxes at the edge's middle.
  const cut = Number.isFinite(v.start) ? Math.max(0, Math.min(length, v.start)) : length / 2;
  const at = p3(edgePointAt(edge, cut).point);
  const a = edgePointAt(edge, cut / 2);
  const b = edgePointAt(edge, cut + (length - cut) / 2);
  return [
    { box: 'start', at: p3(a.point), dir: [a.dir[0], a.dir[1], 0], value: v.start, part: { near: at, far: p3(edge.start), side: -1 } },
    { box: 'end', at: p3(b.point), dir: [b.dir[0], b.dir[1], 0], value: v.end, part: { near: at, far: p3(edge.end), side: 1 } },
  ];
};

export const SplitOverlay = () => {
  const split = useStore((s) => s.split);
  const model = useStore((s) => s.model);
  const edge = split ? splitTargetEdge(model, split.target) : undefined;
  const snapTolerance = useStore((s) => s.snapTolerance);
  const splitCursor = useStore((s) => s.splitCursor);
  const commitSplit = useStore((s) => s.commitSplit);
  const worldToActive = useStore((s) => s.worldToActive);
  // The boxes take keyboard focus, so only the tile that carries the plan HUDs shows them.
  const tileId = useTileId();
  const hudTile = useStore(planHudTile);
  const zoom = useThree((s) => s.camera.zoom) || 1;
  const { px } = useOverlayScale();
  // Reference candidates (trace + DXF around the cursor) — the same source Move
  // uses, fed into the along-edge snap so the split can align to / cross references.
  const gatherRefs = useReferenceSnapCandidates();
  const snapVisibility = useSnapVisibility();

  if (!split || !edge) return null;

  // px snap radius → world units (ortho: px = world * zoom).
  const snapWorld = snapTolerance / zoom;
  const snap = split.snap;
  // The constrained new-vertex preview dot (where the vertex lands on the edge);
  // the snap glyph + guide (SnapView) carry the "what am I snapping to" feedback.
  const half = px(MARK_PX);
  // The edge (and therefore this preview point) lives in the active context's
  // local frame; it is rendered inside that transform below.
  const divide = split.parts !== undefined;
  const marks: Vec2[] = divide
    ? divideCountValid(split.parts!)
      ? edgeDividePoints(edge, split.parts!)
      : []
    : Number.isFinite(split.distance)
      ? [pointAlongEdge(edge, split.distance, split.fromEnd)]
      : [];
  const showBoxes = tileId === null || tileId === hudTile;

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    commitSplit();
  };

  const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
    if (divide) return; // the cursor drives nothing in Divide
    const world: [number, number] = [e.point.x, e.point.y];
    // Reference candidates around the cursor (trace + DXF) feed the along-edge snap.
    splitCursor(worldToActive(world), snapWorld, gatherRefs(world), snapVisibility());
  };

  return (
    <>
      <CapturePlane z={ZP} onClick={handleClick} onPointerMove={handlePointerMove} />

      {/* The constrained new-vertex preview (a diamond on the edge line, one per
          Divide cut), plus the shared snap glyph (same as measure) when locked
          onto geometry, and the boxes. */}
      <ActiveContextGroup>
        {marks.map((p, i) => (
          <mesh key={i} position={[p[0], p[1], ZL]} rotation={[0, 0, Math.PI / 4]}>
            <planeGeometry args={[half, half]} />
            <meshBasicMaterial color={COLORS.selected} />
          </mesh>
        ))}
        <SnapView snap={snap} zoom={zoom} />
        {showBoxes && <SplitBoxes boxes={splitBoxSpecs(edge, split)} />}
      </ActiveContextGroup>
    </>
  );
};
