/**
 * The 3D pointer side of moving an edge of the free form in edit
 * (slices/freeformEdge.ts): the shared Move command on a `freeformEdge` target.
 *
 * While the move runs a capture surface takes every pointer move and left
 * click in the view, as the Free form tool's does. The first click is the
 * base point (already given when the Move Edge tool started the move on the
 * clicked edge), the next one the destination; the second click of a
 * double-click is none. A pointer move is read once per
 * frame and handed to the slice as a ray, the direction the camera looks
 * along, the snap point near the cursor on screen (a vertex of any drawn
 * solid, also one behind a face, or a vertex or edge midpoint of the free
 * form as it stood before the move), how many mm a few pixels are, and Shift.
 * Which directions the edge may take is the slice's and the core's.
 *
 * It draws the result the current vector would give (nothing when the core
 * refuses it), the vector from the base point (in the colour of the world
 * axis it runs along: red X, green Y, blue Z), and a marker on a snap point.
 * While the tool is armed or the move runs the pointer is a move glyph.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Line } from '@react-three/drei';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import { freeformEdges, freeformMesh, freeformSnapPoints, moveEdge, vec3, type FreeformGeometry, type Ray3 } from '@core/freeform';
import type { Vec3 } from '@core/geometry/vec3';
import { canvasOffset } from '../canvasEvents';
import { useStore, type AppState } from '@state/store';
import { freeformEdgeMoveDelta, freeformEdgeMoveOf, type FreeformEdgeMoveInput } from '@state/slices/freeformEdge';
import { COLORS } from '../edgeStyle';
import {
  AXIS_COLORS,
  FREEFORM_AXIS_PX,
  FREEFORM_SNAP_PX,
  OVERLAY,
  SNAP_COLORS,
  SnapMarker,
  captureEveryRay,
  mmPerPixel,
  nearestOnScreen,
  ray3,
} from './FreeformToolOverlay3D';
import { newScenePickCache, probeScene, type ScenePickCache } from './freeformScenePick';

interface View {
  camera: THREE.Camera;
  width: number;
  height: number;
}

type EdgeSnap = { point: Vec3; kind: 'vertex' | 'midpoint' };

const noRaycast = () => null;
const tuple = (p: Vec3): [number, number, number] => [p[0], p[1], p[2]];

/** The vertices and edge midpoints of a geometry, listed once while it is the same object (a move reads them on every frame). */
const snapLists = new WeakMap<FreeformGeometry, { vertices: EdgeSnap[]; midpoints: EdgeSnap[] }>();
const ownSnapPoints = (ff: FreeformGeometry): { vertices: EdgeSnap[]; midpoints: EdgeSnap[] } => {
  let lists = snapLists.get(ff);
  if (!lists) {
    lists = { vertices: [], midpoints: [] };
    for (const c of freeformSnapPoints(ff)) (c.kind === 'vertex' ? lists.vertices : lists.midpoints).push({ point: c.point, kind: c.kind });
    snapLists.set(ff, lists);
  }
  return lists;
};

/**
 * The snap point of an edge move near the cursor: a vertex (the free form's
 * own, the moved edge's two ends where they stand included, or one of the
 * `scene` near the cursor), else an edge midpoint of the free form.
 */
export const freeformEdgeMoveSnapPoint = (ff: FreeformGeometry, cursor: [number, number], view: View, scene: readonly Vec3[] = []): EdgeSnap | null => {
  const own = ownSnapPoints(ff);
  const vertices: EdgeSnap[] = scene.length > 0 ? [...own.vertices, ...scene.map((point) => ({ point, kind: 'vertex' as const }))] : own.vertices;
  return nearestOnScreen(vertices, cursor, view, FREEFORM_SNAP_PX) ?? nearestOnScreen(own.midpoints, cursor, view, FREEFORM_SNAP_PX);
};

/**
 * The base point the Move Edge tool takes from a click on `edge`: the snap
 * point at the cursor (what a base point click of the palette's Move takes),
 * else the point of the edge at the cursor. The move's first pointer frame
 * reads the same snap point, so a click near an end of the edge starts at no distance.
 */
export const freeformEdgeClickBase = (ff: FreeformGeometry, edge: { at: Vec3 }, cursor: [number, number], view: View, scene: readonly Vec3[] = []): Vec3 =>
  freeformEdgeMoveSnapPoint(ff, cursor, view, scene)?.point ?? edge.at;

/**
 * What a left click on the capture surface of a running edge move is: its
 * base point, its destination, or nothing. `clicks` is the browser's count of
 * clicks in a row on one spot: the second click of a double-click on the edge
 * the Move Edge tool just picked is no destination.
 */
export const edgeMoveClick = (hasBase: boolean, clicks: number): 'base' | 'destination' | 'ignore' =>
  !hasBase ? 'base' : clicks >= 2 ? 'ignore' : 'destination';

const lookDir = new THREE.Vector3();

/**
 * What the slice reads of one pointer position of a running edge move
 * (`moveCursor3d`, and the snap point of `setMoveBase3d`). `scene` is the
 * vertices the scene draws near the cursor. Null when no edge move runs.
 */
export const freeformEdgeMoveInput = (
  ray: Ray3,
  cursor: [number, number],
  view: View,
  s: Pick<AppState, 'model' | 'move'>,
  scene: readonly Vec3[] = [],
  shift = false,
): FreeformEdgeMoveInput | null => {
  const move = freeformEdgeMoveOf(s);
  const ff = move ? s.model.freeforms?.[move.target.id] : undefined;
  if (!move || !ff) return null;
  const snap = freeformEdgeMoveSnapPoint(ff, cursor, view, scene);
  view.camera.getWorldDirection(lookDir);
  // The axis reach is measured where the edge's base point is now.
  const at = move.base3 ? vec3.add(move.base3, freeformEdgeMoveDelta(move)) : null;
  return {
    ray,
    viewDir: [lookDir.x, lookDir.y, lookDir.z],
    ...(snap ? { snapPoint: snap } : {}),
    ...(at ? { axisTolerance: FREEFORM_AXIS_PX * mmPerPixel(at, view) } : {}),
    ...(shift ? { shift: true } : {}),
  };
};

/** A check of one move that takes longer than this (ms) is too slow to run on every frame. */
export const EDGE_PREVIEW_BUDGET_MS = 6;
/** How long (ms) the pointer rests before a free form that is slow to check shows the result. */
export const EDGE_PREVIEW_REST_MS = 120;

/** The geometries whose move check went over the budget: their preview waits for the pointer to rest. */
const slowToCheck = new WeakSet<FreeformGeometry>();
export const edgePreviewWaits = (ff: FreeformGeometry | undefined): boolean => !!ff && slowToCheck.has(ff);

/**
 * The geometry an edge move by `d` gives, or null when the core refuses it
 * (or the move is no distance). The check is timed (`clock`, ms): a geometry
 * it takes longer than the budget on is remembered as slow to check.
 */
export const edgeMovePreview = (ff: FreeformGeometry | undefined, a: number, b: number, d: Vec3, clock: () => number = () => performance.now()): FreeformGeometry | null => {
  if (!ff || vec3.length(d) <= 1e-6) return null;
  const t0 = clock();
  const r = moveEdge(ff, a, b, d);
  if (clock() - t0 > EDGE_PREVIEW_BUDGET_MS) slowToCheck.add(ff);
  return r.ok ? r.geometry : null;
};

/**
 * The result of the running move. The core checks the moved faces against
 * every face of the free form (measured in tests/freeformEdgePick.test.ts: a
 * flat sheet of 100 faces takes about 8 ms, 400 about 18 ms, 2500 about 110 ms), so
 * the check runs on each frame only while it fits the budget. A free form it
 * went over the budget on is checked once the pointer rests: until then
 * `pending` is true and only the moved edge is drawn.
 */
const useEdgeMovePreview = (ff: FreeformGeometry | undefined, a: number, b: number, dx: number, dy: number, dz: number): { result: FreeformGeometry | null; pending: boolean } => {
  const large = edgePreviewWaits(ff);
  const live = useMemo(() => (large ? null : edgeMovePreview(ff, a, b, [dx, dy, dz])), [large, ff, a, b, dx, dy, dz]);
  const key = useMemo(() => ({}), [ff, a, b, dx, dy, dz]);
  const [rested, setRested] = useState<{ key: object; result: FreeformGeometry | null } | null>(null);
  useEffect(() => {
    if (!large) return;
    const timer = setTimeout(() => setRested({ key, result: edgeMovePreview(ff, a, b, [dx, dy, dz]) }), EDGE_PREVIEW_REST_MS);
    return () => clearTimeout(timer);
    // `key` stands for the geometry, the edge and the vector.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [large, key]);
  if (!large) return { result: live, pending: false };
  return rested?.key === key ? { result: rested.result, pending: false } : { result: null, pending: true };
};

/** The free form as the running move would leave it: a tint and its edges. While a large one waits for its check, the moved edge alone. */
const EdgeMovePreview = ({ id, a, b, d }: { id: string; a: number; b: number; d: Vec3 }) => {
  const ff = useStore((s) => s.model.freeforms?.[id]);
  const { result, pending } = useEdgeMovePreview(ff, a, b, d[0], d[1], d[2]);
  const geom = useMemo(() => {
    if (!result) return null;
    const mesh = freeformMesh(result);
    if (mesh.indices.length < 3) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
    g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
    return g;
  }, [result]);
  useEffect(() => () => geom?.dispose(), [geom]);
  const edges = useMemo(() => {
    const out: [number, number, number][] = [];
    if (!result) return out;
    for (const [p, q] of freeformEdges(result)) out.push(tuple(result.vertices[p]), tuple(result.vertices[q]));
    return out;
  }, [result]);
  const p = ff?.vertices[a];
  const q = ff?.vertices[b];
  const movedEdge = pending && p && q && vec3.length(d) > 1e-6 ? [tuple(vec3.add(p, d)), tuple(vec3.add(q, d))] : null;
  return (
    <>
      {geom && (
        <mesh geometry={geom} raycast={noRaycast} renderOrder={9} userData={OVERLAY}>
          <meshBasicMaterial color={COLORS.selected} transparent opacity={0.22} depthWrite={false} side={THREE.DoubleSide} />
        </mesh>
      )}
      {edges.length >= 2 && <Line points={edges} segments color={COLORS.selected} lineWidth={2} renderOrder={10} />}
      {movedEdge && <Line points={movedEdge} color={COLORS.selected} lineWidth={2} depthTest={false} renderOrder={10} />}
    </>
  );
};

/** The pointer over the 3D view while Move Edge is armed or running: four arrows; their crossing is the hot spot. */
export const MOVE_EDGE_CURSOR = (() => {
  const shape = "<path d='M12 3v18M3 12h18'/><path d='M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3'/>";
  const stroke = (color: string, width: number) =>
    `<g fill='none' stroke='${color}' stroke-width='${width}' stroke-linejoin='round' stroke-linecap='round'>${shape}</g>`;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'>${stroke('white', 4)}${stroke('black', 1.6)}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 12 12, move`;
})();

const sameSnap = (p: EdgeSnap | null, q: EdgeSnap | null): boolean =>
  p === q || (!!p && !!q && p.kind === q.kind && p.point[0] === q.point[0] && p.point[1] === q.point[1] && p.point[2] === q.point[2]);

export const FreeformEdgeMoveOverlay3D = () => {
  const move = useStore(freeformEdgeMoveOf);
  const mode = useStore((s) => s.freeformEdgeMoveArmed || s.move?.target.kind === 'freeformEdge');
  const get = useThree((s) => s.get);
  const canvas = useThree((s) => s.gl.domElement);
  const cache = useRef<ScenePickCache | null>(null);
  // The latest pointer position, read once per frame.
  const moved = useRef<{ ray: Ray3; cursor: [number, number]; shift: boolean } | null>(null);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  // The snap point a base point click would take, for its marker.
  const [baseSnap, setBaseSnap] = useState<EdgeSnap | null>(null);
  const picking = !!move && !move.base3;
  useEffect(() => {
    if (!picking) setBaseSnap(null);
  }, [picking]);
  useEffect(() => {
    if (!mode) return;
    const before = canvas.style.cursor;
    canvas.style.cursor = MOVE_EDGE_CURSOR;
    return () => {
      canvas.style.cursor = before;
    };
  }, [mode, canvas]);
  if (!move) return null;

  /** The move's input at a canvas position, with every drawn vertex within the snap reach (hidden ones too). */
  const inputAt = (ray: Ray3, cursor: [number, number], shift: boolean): FreeformEdgeMoveInput | null => {
    const { camera, size, scene } = get();
    const view: View = { camera, width: size.width, height: size.height };
    cache.current ??= newScenePickCache();
    const near = probeScene(scene, view, cursor, cache.current, FREEFORM_SNAP_PX).vertices;
    return freeformEdgeMoveInput(ray, cursor, view, useStore.getState(), near, shift);
  };

  const onPointerMove = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    moved.current = { ray: ray3(e.ray), cursor: canvasOffset(e.nativeEvent), shift: e.nativeEvent.shiftKey };
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const m = moved.current;
      moved.current = null;
      const now = useStore.getState();
      const running = freeformEdgeMoveOf(now);
      // A typed distance holds the move: the pointer reads nothing until it is committed.
      if (!m || !running || running.keyboard) return;
      const input = inputAt(m.ray, m.cursor, m.shift);
      if (!input) return;
      if (!running.base3) {
        const snap = input.snapPoint ?? null;
        setBaseSnap((was) => (sameSnap(was, snap) ? was : snap));
        return;
      }
      now.moveCursor3d(input);
    });
  };

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    // Right and middle clicks, and the release of an orbit drag, are not clicks of the move.
    if (e.button !== 0 || e.delta > 4) return;
    e.stopPropagation();
    const s = useStore.getState();
    const running = freeformEdgeMoveOf(s);
    if (!running) return;
    const what = edgeMoveClick(!!running.base3, e.nativeEvent.detail);
    if (what === 'ignore') return;
    const ray = ray3(e.ray);
    const input = inputAt(ray, canvasOffset(e.nativeEvent), e.nativeEvent.shiftKey);
    if (what === 'base') {
      s.setMoveBase3d({ ray, ...(input?.snapPoint ? { snapPoint: input.snapPoint } : {}) });
      return;
    }
    // The destination is where the click is, not where the last frame left the cursor.
    if (input) s.moveCursor3d(input);
    useStore.getState().commitMove();
  };

  const { id, a, b } = move.target;
  const base = move.base3 ?? null;
  const d = freeformEdgeMoveDelta(move);
  const snap = move.snap3 ?? null;
  const vector = base && vec3.length(d) > 1e-6 ? [tuple(base), tuple(vec3.add(base, d))] : null;
  const vectorColor = snap?.kind === 'axis' && snap.axis ? AXIS_COLORS[snap.axis] : COLORS.hovered;
  const marker: EdgeSnap | null = !base ? baseSnap : snap?.point && snap.kind !== 'axis' ? { point: snap.point, kind: snap.kind } : null;

  return (
    <>
      {/* Unseen, so the front-face test of a solid click never counts it. */}
      <mesh visible={false} raycast={captureEveryRay} onClick={onClick} onPointerMove={onPointerMove} />
      {base && <EdgeMovePreview id={id} a={a} b={b} d={d} />}
      {vector && <Line points={vector} color={vectorColor} lineWidth={2} depthTest={false} renderOrder={11} />}
      {marker && <SnapMarker point={marker.point} color={SNAP_COLORS[marker.kind]} />}
    </>
  );
};
