/**
 * Active-move overlay for the 2D plan. While a move command is running this
 * renders an invisible full-plane capture surface (in front of the edges) that
 * reads pointer coordinates: the first click sets the base point, pointer motion
 * drives the live X/Y distance, and a second click commits. It also draws a
 * ghost of the moved geometry and the move vector.
 *
 * Coordinates: the capture plane reports world points, which are converted into
 * the **active editing context's** local frame (`worldToActive`) before driving
 * the store — the same frame the edges are stored in. Edge/vertex previews are
 * therefore drawn inside `<ActiveContextGroup>`. A whole-group move is different:
 * it happens at top level and translates the group's transform, so its ghost is
 * drawn in world space from the group's own placement.
 */

import { useState } from 'react';
import { Line } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import type { ThreeEvent } from '@react-three/fiber';
import {
  beamsWithEndMoved,
  coincidentEndpoints,
  snapAmong,
  activeSnapCandidates,
  groupEdgeIds,
  applyTransform,
  sectionNormal,
  selectionSegments,
  structuralSnapSegments,
  selectionTextAnchors,
  wallNodeDragSet,
  openingQuad,
  doorSwings,
  type SceneModel,
  type SelectionRefs,
  type SnapEdge,
} from '@core/index';
import { useStore } from '@state/store';
import { openingMovePlacement } from '@state/slices/openings';
import { plantingAreaRing } from '@state/slices/plantingAreas';
import { referenceMovedRingsWorld } from '@state/slices/underlayEdit';
import { COLORS } from '../edgeStyle';
import { ActiveContextGroup } from './context';
import { CapturePlane } from './capturePlane';
import { useReferenceSnapCandidates, useSnapVisibility, SnapView } from './planSnap';
import { useOverlayScale } from './useOverlayScale';

const ZP = 1; // in front of edges (camera looks down +Z)
const ZL = 0.3;
const SNAP_MARK_PX = 9; // half-size of the snap indicator (screen px)
const AXIS_GUIDE = 1e7; // half-length of the locked-axis guide line (mm; spans any view)

type Seg = [[number, number, number], [number, number, number]];

/**
 * Ghost segments for an edge/vertex move preview (local frame), with (dx, dy)
 * applied via shared-vertex topology — so an edge move shifts both ends and a
 * vertex move reshapes every edge meeting at that corner (far endpoint stays).
 */
const ghostSegments = (
  model: SceneModel,
  move: NonNullable<ReturnType<typeof useStore.getState>['move']>,
): Seg[] => {
  const { target, dx, dy } = move;
  if (target.kind === 'opening') {
    // Where the click would put the door / window: its gap in the wall (a free
    // one's frame moved by the delta), and a door's leaf.
    const st = useStore.getState();
    const o = model.openings?.[target.id];
    const placed = openingMovePlacement({ ...st, model }, target.id, dx, dy);
    if (!o || !placed) return [];
    const ghost = placed.opening;
    const quad = openingQuad(model, ghost);
    if (!quad) return [];
    const c = quad.corners;
    const segs: Seg[] = c.map((p, i) => [
      [p[0], p[1], ZL],
      [c[(i + 1) % 4][0], c[(i + 1) % 4][1], ZL],
    ]);
    for (const { leaf } of doorSwings(model, ghost)) segs.push([[leaf[0][0], leaf[0][1], ZL], [leaf[1][0], leaf[1][1], ZL]]);
    return segs;
  }
  if (target.kind === 'edge') {
    const edge = model.edges[target.edgeId];
    if (!edge) return [];
    return [
      [
        [edge.start[0] + dx, edge.start[1] + dy, ZL],
        [edge.end[0] + dx, edge.end[1] + dy, ZL],
      ],
    ];
  }
  if (target.kind === 'contourVertex') {
    // Contour vertex move: redraw the contour with that one vertex shifted.
    const c = model.terrains[target.terrainId]?.contours[target.contourId];
    if (!c) return [];
    const pts = c.points.map((p, i): [number, number] =>
      i === target.index ? [p[0] + dx, p[1] + dy] : [p[0], p[1]],
    );
    const segs: Seg[] = [];
    const lim = c.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < lim; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      segs.push([
        [a[0], a[1], ZL],
        [b[0], b[1], ZL],
      ]);
    }
    return segs;
  }
  if (target.kind === 'boundaryVertex') {
    // Boundary vertex move: redraw the closed outline with that vertex shifted.
    const b = model.terrains[target.terrainId]?.boundary;
    if (!b || b.length < 2) return [];
    const pts = b.map((p, i): [number, number] =>
      i === target.index ? [p[0] + dx, p[1] + dy] : [p[0], p[1]],
    );
    const segs: Seg[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const q = pts[(i + 1) % pts.length];
      segs.push([
        [a[0], a[1], ZL],
        [q[0], q[1], ZL],
      ]);
    }
    return segs;
  }
  if (target.kind === 'planRegionVertex' || target.kind === 'plantingAreaVertex') {
    // Plan region or planting area corner move: redraw the closed outline with that corner shifted.
    const o = target.kind === 'planRegionVertex' ? model.planRegions?.[target.id]?.outline : plantingAreaRing(model, target.id, target.ring);
    if (!o || o.length < 2) return [];
    const pts = o.map((p, i): [number, number] => (i === target.index ? [p[0] + dx, p[1] + dy] : [p[0], p[1]]));
    return pts.map((a, i): Seg => {
      const q = pts[(i + 1) % pts.length];
      return [
        [a[0], a[1], ZL],
        [q[0], q[1], ZL],
      ];
    });
  }
  if (target.kind === 'referenceVertex' || target.kind === 'referenceEdge') {
    // Underlay boundary corner / edge move: redraw that ring with its moved corners.
    const ring = referenceMovedRingsWorld(model, target, dx, dy)?.[target.ring] ?? [];
    return ring.map((a, i): Seg => {
      const q = ring[(i + 1) % ring.length];
      return [
        [a[0], a[1], ZL],
        [q[0], q[1], ZL],
      ];
    });
  }
  if (target.kind === 'wallVertex') {
    // Wall node move: redraw the baseline of every wall whose end moves with
    // the node (the walls in scope; only this wall's when Alt detaches it).
    const segs: Seg[] = [];
    for (const e of wallNodeDragSet(model, target.wallId, target.index, !!move.detach, target.wallIds)) {
      const w = model.walls[e.wallId];
      if (!w) continue;
      const pts = w.baseline.map((p, i): [number, number] =>
        i === e.index ? [p[0] + dx, p[1] + dy] : [p[0], p[1]],
      );
      for (let i = 0; i + 1 < pts.length; i++) {
        segs.push([
          [pts[i][0], pts[i][1], ZL],
          [pts[i + 1][0], pts[i + 1][1], ZL],
        ]);
      }
    }
    return segs;
  }
  if (target.kind === 'beamEnd') {
    // Beam end move: the outline and reference line of every beam the end carries (Alt: this one only).
    return (beamsWithEndMoved(model, target.id, target.end, dx, dy, !!move.detach) ?? []).flatMap((x) =>
      structuralSnapSegments(model, x).map(([a, b]): Seg => [
        [a[0], a[1], ZL],
        [b[0], b[1], ZL],
      ]),
    );
  }
  if (target.kind === 'sectionLine') {
    // Section marker slide: the whole line (with its viewing flags) shifted.
    const line = model.sectionLines[target.id];
    if (!line) return [];
    const n = sectionNormal(line);
    const a: [number, number] = [line.a[0] + dx, line.a[1] + dy];
    const b: [number, number] = [line.b[0] + dx, line.b[1] + dy];
    const segs: Seg[] = [
      [
        [a[0], a[1], ZL],
        [b[0], b[1], ZL],
      ],
    ];
    if (n) {
      const flag = Math.hypot(b[0] - a[0], b[1] - a[1]) * 0.04;
      segs.push(
        [
          [a[0], a[1], ZL],
          [a[0] + n[0] * flag, a[1] + n[1] * flag, ZL],
        ],
        [
          [b[0], b[1], ZL],
          [b[0] + n[0] * flag, b[1] + n[1] * flag, ZL],
        ],
      );
    }
    return segs;
  }
  if (target.kind === 'vertex') {
    // Vertex move: shift only the endpoints coincident with the picked vertex.
    const moved = new Set(
      coincidentEndpoints(model, target.point).map((r) => `${r.edgeId}.${r.field}`),
    );
    const segs: Seg[] = [];
    for (const e of Object.values(model.edges)) {
      const s = moved.has(`${e.id}.start`) ? [e.start[0] + dx, e.start[1] + dy] : e.start;
      const en = moved.has(`${e.id}.end`) ? [e.end[0] + dx, e.end[1] + dy] : e.end;
      if (s === e.start && en === e.end) continue; // unaffected edge
      segs.push([
        [s[0], s[1], ZL],
        [en[0], en[1], ZL],
      ]);
    }
    return segs;
  }
  return [];
};

/** World-space bounding-box ghost for a whole-group move, shifted by (dx, dy). */
const groupGhostLoop = (
  model: SceneModel,
  groupId: string,
  dx: number,
  dy: number,
): [number, number, number][] | null => {
  const group = model.groups[groupId];
  if (!group) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const id of groupEdgeIds(model, groupId)) {
    const e = model.edges[id];
    if (!e) continue;
    for (const p of [e.start, e.end]) {
      const [wx, wy] = applyTransform(group.transform, p);
      if (wx < minX) minX = wx;
      if (wy < minY) minY = wy;
      if (wx > maxX) maxX = wx;
      if (wy > maxY) maxY = wy;
    }
  }
  if (!Number.isFinite(minX)) return null;
  const a: [number, number] = [minX + dx, minY + dy];
  const b: [number, number] = [maxX + dx, maxY + dy];
  return [
    [a[0], a[1], ZL],
    [b[0], a[1], ZL],
    [b[0], b[1], ZL],
    [a[0], b[1], ZL],
    [a[0], a[1], ZL],
  ];
};

/**
 * Detailed active-frame ghost for a whole-selection move: the selection's real
 * outline (edges, solid profiles, wall outlines, terrain boundary + contours,
 * group members) shifted by (dx, dy). Drawn inside `ActiveContextGroup`.
 */
const selectionGhostSegments = (model: SceneModel, refs: SelectionRefs, dx: number, dy: number): Seg[] =>
  selectionSegments(model, refs).map(([a, b]) => [
    [a[0] + dx, a[1] + dy, ZL],
    [b[0] + dx, b[1] + dy, ZL],
  ]);

/** A small "+" marker (two crossed segments) at a moved text anchor. */
const crossSegments = (p: [number, number], half: number): Seg[] => [
  [
    [p[0] - half, p[1], ZL],
    [p[0] + half, p[1], ZL],
  ],
  [
    [p[0], p[1] - half, ZL],
    [p[0], p[1] + half, ZL],
  ],
];

export const MoveOverlay = () => {
  const move = useStore((s) => s.move);
  const model = useStore((s) => s.model);
  const snapTolerance = useStore((s) => s.snapTolerance);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const setMoveBase = useStore((s) => s.setMoveBase);
  const moveCursor = useStore((s) => s.moveCursor);
  const commitMove = useStore((s) => s.commitMove);
  const worldToActive = useStore((s) => s.worldToActive);
  const zoom = useThree((s) => s.camera.zoom) || 1;
  const { px } = useOverlayScale();
  // Reference snap candidates (trace + DXF, around the cursor) — the move snaps to
  // and aligns with these just like model geometry.
  const gatherRefs = useReferenceSnapCandidates();
  const snapVisibility = useSnapVisibility();

  // Live preview of where the base point will land while it's being picked
  // (snapped onto a hovered vertex/edge).
  const [basePreview, setBasePreview] = useState<[number, number] | null>(null);

  // An edge of a free form moves in the 3D view: the plan takes no click for it.
  if (!move || move.target.kind === 'freeformEdge') return null;

  const isGroup = move.target.kind === 'group';
  const detachable = move.target.kind === 'wallVertex' || move.target.kind === 'beamEnd';

  // Convert the px snap setting + marker size into world units (ortho: px = world * zoom).
  const snapWorld = snapTolerance / zoom;
  const markHalf = px(SNAP_MARK_PX);

  // Snap the picked base (grab point) onto the nearest snap target — any edge or
  // vertex of any element type, plus reference geometry around the cursor, in the
  // active frame (`activeSnapCandidates`, identity at top level). No self-exclusion
  // here: the base is a grab handle, so landing it on the moving object's own corner
  // is exactly what's wanted.
  const snapBase = (p: [number, number], refs: SnapEdge[]): [number, number] => {
    if (snapWorld <= 0) return p;
    const model0 = activeSnapCandidates(model, activeGroupId, undefined, snapVisibility());
    const candidates = refs.length ? [...model0, ...refs] : model0;
    return snapAmong(candidates, p, snapWorld)?.point ?? p;
  };

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (!move.base) {
      const world: [number, number] = [e.point.x, e.point.y];
      setMoveBase(snapBase(worldToActive(world), gatherRefs(world)));
      setBasePreview(null);
    } else commitMove({ detach: detachable && e.nativeEvent.altKey });
  };

  const handlePointerMove = (e: ThreeEvent<PointerEvent>) => {
    const world: [number, number] = [e.point.x, e.point.y];
    const refs = gatherRefs(world);
    const local = worldToActive(world);
    if (!move.base) {
      // Picking the base: preview the snapped start point instead of moving.
      setBasePreview(snapBase(local, refs));
      return;
    }
    moveCursor(local, e.nativeEvent.shiftKey, snapWorld, refs, snapVisibility());
    // A wall node or beam end drag previews whether Alt detaches it from what is joined to it.
    if (detachable && !!move.detach !== e.nativeEvent.altKey) {
      const cur = useStore.getState().move;
      if (cur) useStore.setState({ move: { ...cur, detach: e.nativeEvent.altKey } });
    }
  };

  const { base, dx, dy } = move;
  const axisLock = move.axisLock ?? null;
  const isSelection = move.target.kind === 'selection';
  const segments =
    base && !isGroup && !isSelection
      ? ghostSegments(model, move)
      : base && move.target.kind === 'selection'
        ? [
            ...selectionGhostSegments(model, move.target.refs, dx, dy),
            ...selectionTextAnchors(model, move.target.refs).flatMap((p) =>
              crossSegments([p[0] + dx, p[1] + dy], markHalf),
            ),
          ]
        : [];
  const groupGhost =
    base && move.target.kind === 'group' ? groupGhostLoop(model, move.target.groupId, dx, dy) : null;

  // Active-snap marker: the store computed a plain mouse-proximity lock (nearest
  // vertex/edge within tolerance) and stashed it on `move.snap`. One marker at the
  // lock point, in the active frame — group moves run at top level, where
  // `ActiveContextGroup` is identity, so one set covers every target kind.
  const snap = move.snap ?? null;

  return (
    <>
      <CapturePlane z={ZP} onClick={handleClick} onPointerMove={handlePointerMove} />

      {/* Whole-group ghost is drawn in world space (group move runs at top level). */}
      {groupGhost && <Line points={groupGhost} color={COLORS.selected} lineWidth={2} />}

      {/* Previews live in the active context's frame (identity at top level, so
          this also covers world-frame group/selection moves). */}
      <ActiveContextGroup>
        {/* While picking the base, show where it will snap (vertex/edge). */}
        {!base && basePreview && (
          <mesh position={[basePreview[0], basePreview[1], ZL]} rotation={[0, 0, Math.PI / 4]}>
            <planeGeometry args={[markHalf, markHalf]} />
            <meshBasicMaterial color={COLORS.selected} />
          </mesh>
        )}

        {/* Locked-axis guide: a long line through the base along the constrained
            axis, so the active arrow-key lock is visible on the plan. */}
        {base && axisLock && (
          <Line
            points={
              axisLock === 'x'
                ? [
                    [base[0] - AXIS_GUIDE, base[1], ZL],
                    [base[0] + AXIS_GUIDE, base[1], ZL],
                  ]
                : [
                    [base[0], base[1] - AXIS_GUIDE, ZL],
                    [base[0], base[1] + AXIS_GUIDE, ZL],
                  ]
            }
            color={COLORS.selected}
            lineWidth={1}
            dashed
            dashSize={200}
            gapSize={140}
          />
        )}

        {base && (
          <Line
            points={[
              [base[0], base[1], ZL],
              [base[0] + dx, base[1] + dy, ZL],
            ]}
            color={COLORS.gridMajor}
            lineWidth={1}
            dashed
            dashSize={120}
            gapSize={80}
          />
        )}

        {segments.map((seg, i) => (
          <Line key={i} points={seg} color={COLORS.selected} lineWidth={3} />
        ))}

        {/* Shared snap indicator: the same glyph the measure/draw tools use, plus
            dashed alignment guides to whatever it locked onto off to the side. */}
        <SnapView snap={snap} zoom={zoom} />
      </ActiveContextGroup>
    </>
  );
};
