/**
 * The 3D pointer side of Add vertex and Divide on an edge of the free form in
 * edit (slices/freeformSplit.ts): the shared split command on a `freeformEdge`
 * target, with the plan's boxes over the edge (SplitBoxes).
 *
 * While the split runs a capture surface takes every pointer move and left
 * click in the view, as the edge move's does. A pointer move is read once per
 * frame and handed to the slice as a ray and the snap point near the cursor on
 * screen (a vertex of any drawn solid, or a vertex or edge midpoint of the
 * free form, the split edge's own ends and middle left out, as the plan leaves
 * out the split edge). A left click commits, Divide's too.
 *
 * It draws the new vertex (Divide: every cut) as a dot on the edge, the snap
 * point with a guide to where it lands on the edge, and the boxes: the
 * distance to each end at the middle of its part, or the number of parts at
 * the middle of the edge. Only the live 3D tile shows the boxes, since they
 * take keyboard focus.
 */
import { useEffect, useRef } from 'react';
import type * as THREE from 'three';
import { Line } from '@react-three/drei';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import { freeformSnapPoints, vec3, type FreeformGeometry, type Ray3 } from '@core/freeform';
import type { Vec3 } from '@core/geometry/vec3';
import { canvasOffset } from '../canvasEvents';
import { useStore, type AppState } from '@state/store';
import { primaryTile } from '@state/tileLayout';
import { splitBoxValues, type SplitState } from '@state/slices/split';
import { freeformSplitEnds, freeformSplitOf, freeformSplitPoints, type FreeformSplitInput } from '@state/slices/freeformSplit';
import { COLORS } from '../edgeStyle';
import { useTileId } from '../tileContext';
import { SplitBoxes, type SplitBoxSpec } from '../SplitBoxes';
import { FREEFORM_SNAP_PX, SNAP_COLORS, SnapMarker, captureEveryRay, nearestOnScreen, ray3 } from './FreeformToolOverlay3D';
import { newScenePickCache, probeScene, type ScenePickCache } from './freeformScenePick';

interface View {
  camera: THREE.Camera;
  width: number;
  height: number;
}

type SplitSnap = { point: Vec3; kind: 'vertex' | 'midpoint' };
type P3 = [number, number, number];

const tuple = (p: Vec3): P3 => [p[0], p[1], p[2]];
const near = (p: Vec3, q: Vec3): boolean => vec3.distance(p, q) <= 1e-6;

/**
 * The snap point of a split on the edge `a`-`b` near the cursor: a vertex (the
 * free form's own, or one of the `scene` near the cursor), else an edge
 * midpoint of the free form. The edge's own two ends and its middle are left
 * out: a vertex there would make an edge of no length, and the plan's split
 * leaves its edge out the same way.
 */
export const freeformSplitSnapPoint = (
  ff: FreeformGeometry,
  a: number,
  b: number,
  cursor: [number, number],
  view: View,
  scene: readonly Vec3[] = [],
): SplitSnap | null => {
  const p = ff.vertices[a];
  const q = ff.vertices[b];
  const mid = vec3.lerp(p, q, 0.5);
  const own = (pt: Vec3) => near(pt, p) || near(pt, q) || near(pt, mid);
  const vertices: SplitSnap[] = [];
  const midpoints: SplitSnap[] = [];
  for (const c of freeformSnapPoints(ff)) {
    if (own(c.point)) continue;
    (c.kind === 'vertex' ? vertices : midpoints).push({ point: c.point, kind: c.kind });
  }
  for (const point of scene) if (!own(point)) vertices.push({ point, kind: 'vertex' });
  return nearestOnScreen(vertices, cursor, view, FREEFORM_SNAP_PX) ?? nearestOnScreen(midpoints, cursor, view, FREEFORM_SNAP_PX);
};

/**
 * The boxes of a split on the edge `p`-`q` (start = `p`): the distance to each
 * end at the middle of its part, or Divide's number of parts at the middle of
 * the edge. The same boxes the plan draws (SplitOverlay's `splitBoxSpecs`).
 */
export const freeformSplitBoxSpecs = (p: Vec3, q: Vec3, split: Pick<SplitState, 'distance' | 'fromEnd' | 'parts'>): SplitBoxSpec[] => {
  const length = vec3.distance(p, q);
  const dir = tuple(length > 0 ? vec3.normalize(vec3.sub(q, p)) : [1, 0, 0]);
  const at = (d: number): P3 => tuple(length > 0 ? vec3.lerp(p, q, d / length) : p);
  if (split.parts !== undefined) return [{ box: 'parts', at: at(length / 2), dir, value: split.parts }];
  const v = splitBoxValues(split, length);
  // A box holding text with no number keeps its boxes at the edge's middle.
  const cut = Number.isFinite(v.start) ? Math.max(0, Math.min(length, v.start)) : length / 2;
  const point = at(cut);
  return [
    { box: 'start', at: at(cut / 2), dir, value: v.start, part: { near: point, far: tuple(p), side: -1 } },
    { box: 'end', at: at(cut + (length - cut) / 2), dir, value: v.end, part: { near: point, far: tuple(q), side: 1 } },
  ];
};

/**
 * The new vertices the split shows on the edge: the cursor's point (clamped
 * to the edge, so it shows at an end where the commit would refuse it), or
 * Divide's cuts (none while the number of parts is not valid).
 */
export const freeformSplitMarks = (p: Vec3, q: Vec3, split: SplitState): Vec3[] => {
  if (split.parts !== undefined) {
    const pts = freeformSplitPoints(split, p, q);
    return typeof pts === 'string' ? [] : pts;
  }
  const length = vec3.distance(p, q);
  const start = Math.max(0, Math.min(length, splitBoxValues(split, length).start));
  if (!Number.isFinite(start)) return [];
  return [length > 0 ? vec3.lerp(p, q, start / length) : p];
};

/** What the slice reads of one pointer position of a running split. Null when no free form edge split runs. */
export const freeformSplitInput = (
  ray: Ray3,
  cursor: [number, number],
  view: View,
  s: Pick<AppState, 'model' | 'split'>,
  scene: readonly Vec3[] = [],
): FreeformSplitInput | null => {
  const split = freeformSplitOf(s);
  const ff = split ? s.model.freeforms?.[split.target.id] : undefined;
  if (!split || !ff || !freeformSplitEnds(ff, split.target.a, split.target.b)) return null;
  const snap = freeformSplitSnapPoint(ff, split.target.a, split.target.b, cursor, view, scene);
  return { ray, ...(snap ? { snapPoint: snap } : {}) };
};

export const FreeformSplitOverlay3D = () => {
  const split = useStore(freeformSplitOf);
  const ff = useStore((s) => (split ? s.model.freeforms?.[split.target.id] : undefined));
  const tileId = useTileId();
  const showBoxes = useStore((s) => tileId === null || primaryTile(s.tiles, '3d') === tileId);
  const get = useThree((s) => s.get);
  const cache = useRef<ScenePickCache | null>(null);
  // The latest pointer position, read once per frame.
  const moved = useRef<{ ray: Ray3; cursor: [number, number] } | null>(null);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const ends = split ? freeformSplitEnds(ff, split.target.a, split.target.b) : null;
  if (!split || !ends) return null;

  /** The split's input at a canvas position, with every drawn vertex within the snap reach (hidden ones too). */
  const inputAt = (ray: Ray3, cursor: [number, number]): FreeformSplitInput | null => {
    const { camera, size, scene } = get();
    const view: View = { camera, width: size.width, height: size.height };
    cache.current ??= newScenePickCache();
    const nearby = probeScene(scene, view, cursor, cache.current, FREEFORM_SNAP_PX).vertices;
    return freeformSplitInput(ray, cursor, view, useStore.getState(), nearby);
  };

  const onPointerMove = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    moved.current = { ray: ray3(e.ray), cursor: canvasOffset(e.nativeEvent) };
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const m = moved.current;
      moved.current = null;
      const now = useStore.getState();
      const running = freeformSplitOf(now);
      // A typed box holds the vertex, and Divide's cuts follow no cursor.
      if (!m || !running || running.keyboard || running.parts !== undefined) return;
      const input = inputAt(m.ray, m.cursor);
      if (input) now.splitCursor3d(input);
    });
  };

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    // Right and middle clicks, and the release of an orbit drag, are not clicks of the split.
    if (e.button !== 0 || e.delta > 4) return;
    e.stopPropagation();
    const s = useStore.getState();
    const running = freeformSplitOf(s);
    if (!running) return;
    // The vertex is where the click is, not where the last frame left the cursor.
    if (!running.keyboard && running.parts === undefined) {
      const input = inputAt(ray3(e.ray), canvasOffset(e.nativeEvent));
      if (input) s.splitCursor3d(input);
    }
    useStore.getState().commitSplit();
  };

  const [p, q] = ends;
  const marks = freeformSplitMarks(p, q, split);
  const snap = split.parts === undefined && !split.keyboard ? split.snap3 ?? null : null;
  const guide = snap && !near(snap.point, snap.onEdge) ? [tuple(snap.point), tuple(snap.onEdge)] : null;

  return (
    <>
      {/* Unseen, so the front-face test of a solid click never counts it. */}
      <mesh visible={false} raycast={captureEveryRay} onClick={onClick} onPointerMove={onPointerMove} />
      {marks.map((m, i) => (
        <SnapMarker key={i} point={m} color={COLORS.selected} />
      ))}
      {snap && <SnapMarker point={snap.point} color={SNAP_COLORS[snap.kind]} />}
      {guide && <Line points={guide} color={SNAP_COLORS[snap!.kind]} lineWidth={1} dashed dashSize={60} gapSize={40} depthTest={false} renderOrder={11} />}
      {showBoxes && <SplitBoxes boxes={freeformSplitBoxSpecs(p, q, split)} />}
    </>
  );
};
