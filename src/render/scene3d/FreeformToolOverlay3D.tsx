/**
 * The 3D pointer side of the Free form tool and of a face push/pull (v119).
 *
 * A capture surface takes every pointer move and left click in the view while
 * either runs, also over solids (their own clicks stop at the nearest solid,
 * so the surface answers every ray first). It turns the event into what the
 * slice reads (slices/freeformTool.ts): the ray, at "pick a plane" the planar
 * face of the scene under the cursor, while drawing the snap point near the
 * cursor on screen (a vertex of any drawn solid, also one behind a face, a
 * midpoint of the free form in edit, the polygon's first point), how many mm a
 * few pixels are, and Shift.
 * Everything else (the plane, the points, the locks, the commits) is the
 * slice's. A pointer move is read once per frame; a click is read at once.
 *
 * It draws the face a click would pick (a tint and its outline), the rubber
 * band (placed segments, the live one coloured by the world axis it locked
 * onto: red X, green Y, blue Z), a snap marker, and for a push/pull the result
 * the current distance would give, the reference and the distance box
 * (PushPullBox.tsx). A push/pull click on a snap point sets the reference
 * (push to distance); any other click applies. After a pick it turns the
 * camera square to the plane (freeformPlaneCamera.ts).
 */
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { Line } from '@react-three/drei';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import {
  distanceToPlane,
  facePlane,
  freeformEdges,
  freeformMesh,
  freeformRayHit,
  freeformSnapPoints,
  loopPoints,
  planeFacing,
  projectToPlane,
  pushPullFace,
  vec3,
  FREEFORM_PLANAR_TOLERANCE,
  type FreeformGeometry,
  type FreeformRayHit,
  type Plane3,
  type Ray3,
} from '@core/freeform';
import { freeformRecordMesh, type Freeform, type FreeformMeshData, type Id } from '@core/index';
import type { Vec3 } from '@core/geometry/vec3';
import { useStore } from '@state/store';
import { DOUBLE_CLICK_MS, DOUBLE_CLICK_SLOP_PX } from '@state/doubleClick';
import {
  freeformToolOutline,
  type FreeformPlaneCandidate,
  type FreeformPlaneHit,
  type FreeformToolInput,
  type FreeformToolState,
} from '@state/slices/freeformTool';
import { pushPullAxis, type PushPullState } from '@state/slices/pushpull';
import { primaryTile } from '@state/tileLayout';
import { COLORS } from '../edgeStyle';
import { useTileId } from '../tileContext';
import { PushPullMeasure, pushPullMeasure } from '../PushPullBox';
import { newScenePickCache, probeScene, type ScenePickCache, type SceneProbe } from './freeformScenePick';
import { useFreeformPlaneCamera } from './freeformPlaneCamera';

/** How near (screen px) the cursor must be to a corner, a midpoint or the first point to lock onto it. */
export const FREEFORM_SNAP_PX = 10;
/** How near (screen px) the cursor must pass a world axis through the last point to lock onto it. */
export const FREEFORM_AXIS_PX = 8;

export const AXIS_COLORS = { x: '#ef4444', y: '#16a34a', z: '#3b82f6' } as const;
export const SNAP_COLORS ={ vertex: '#16a34a', midpoint: '#0891b2', close: '#16a34a', axis: '#0f172a' } as const;

const noRaycast = () => null;
/** What the tool draws is no face of the scene: its own plane pick skips it (freeformScenePick.ts). */
export const OVERLAY = { freeformOverlay: true };
/** A face of the free form in edit counts as under the cursor when the scene's nearest face is no more than this (mm) in front of it. */
const HOST_SLACK = 1;

/** Answers every ray first: a hit at the eye. */
export function captureEveryRay(this: THREE.Object3D, raycaster: THREE.Raycaster, hits: THREE.Intersection[]): void {
  hits.push({ distance: 0, point: raycaster.ray.origin.clone(), object: this });
}

export const ray3 = (r: THREE.Ray): Ray3 => ({ origin: [r.origin.x, r.origin.y, r.origin.z], dir: [r.direction.x, r.direction.y, r.direction.z] });

/** What the overlay reads of the canvas at event time. */
interface View {
  camera: THREE.Camera;
  width: number;
  height: number;
}

const scratch = new THREE.Vector3();

/** A world point in canvas pixels, or null when it is behind the eye or outside the depth range. */
export const screenPoint = (p: Vec3, view: View): [number, number] | null => {
  scratch.set(p[0], p[1], p[2]).project(view.camera);
  if (!(scratch.z > -1 && scratch.z < 1)) return null;
  return [((scratch.x + 1) / 2) * view.width, ((1 - scratch.y) / 2) * view.height];
};

/** The world size (mm) of one screen pixel at `at`. */
export const mmPerPixel = (at: Vec3, view: View): number => {
  const cam = view.camera as THREE.PerspectiveCamera & THREE.OrthographicCamera;
  if (cam.isOrthographicCamera) return (cam.top - cam.bottom) / (cam.zoom || 1) / Math.max(1, view.height);
  const dist = scratch.set(at[0], at[1], at[2]).distanceTo(cam.position);
  return (2 * dist * Math.tan(((cam.fov ?? 45) * Math.PI) / 360)) / Math.max(1, view.height);
};

/** Candidates this near (screen px) to the nearest one are as near as it: the one nearest the camera wins. */
export const SNAP_TIE_PX = 0.5;
/** Depths (clip range) this close are one depth. */
const SAME_DEPTH = 1e-9;

/**
 * The candidate nearest the cursor on screen, within `px`. The scene offers
 * every vertex near the cursor, also those behind a face, so several may be
 * about as near: of those within `SNAP_TIE_PX` of the nearest, the one nearest
 * the camera wins, of those at one depth the nearest on screen, and of those
 * at one place the first listed.
 */
export const nearestOnScreen = <T extends { point: Vec3 }>(candidates: readonly T[], cursor: [number, number], view: View, px: number): T | null => {
  const near: { c: T; d: number; depth: number }[] = [];
  let least = Infinity;
  for (const c of candidates) {
    scratch.set(c.point[0], c.point[1], c.point[2]).project(view.camera);
    if (!(scratch.z > -1 && scratch.z < 1)) continue;
    const d = Math.hypot(((scratch.x + 1) / 2) * view.width - cursor[0], ((1 - scratch.y) / 2) * view.height - cursor[1]);
    if (d > px) continue;
    near.push({ c, d, depth: scratch.z });
    if (d < least) least = d;
  }
  let best: (typeof near)[number] | null = null;
  for (const n of near) {
    if (n.d > least + SNAP_TIE_PX) continue;
    if (!best || n.depth < best.depth - SAME_DEPTH || (n.depth <= best.depth + SAME_DEPTH && n.d < best.d)) best = n;
  }
  return best ? best.c : null;
};

/** How many times the eye's distance to its orbit target a point picked on empty floor may be from the eye and still be centred. */
export const FLOOR_PICK_REACH = 4;

/**
 * Where the camera centres after a pick on empty floor at `at`, and how far
 * the eye stays from it: the picked point at the eye's distance to it. A point
 * far past what the view is about (a click just under the horizon meets the
 * floor a long way off) is not centred: the view stays over its orbit target,
 * at the distance it had, so the model is not left behind.
 */
export const floorPickFrame = (plane: Plane3, at: Vec3, eye: Vec3, target: Vec3 | null): { centre: Vec3; distance: number } => {
  const far = vec3.distance(eye, at);
  if (!target) return { centre: at, distance: far };
  const reach = Math.max(vec3.distance(eye, target), 1);
  return far <= reach * FLOOR_PICK_REACH ? { centre: at, distance: far } : { centre: projectToPlane(plane, target), distance: reach };
};

/** The plane hits of the faces of one free form mesh, so a face keeps one outline and one triangle list while hovered. */
const hostHits = new WeakMap<FreeformMeshData, Map<number, Pick<FreeformPlaneHit, 'outline' | 'triangles'>>>();

/** A face of the free form in edit as the plane step reads it: its plane towards the eye, its loops, its triangles. */
const hostPlaneHit = (ff: Freeform, mesh: FreeformMeshData, id: Id, hit: FreeformRayHit, ray: Ray3): FreeformPlaneHit => {
  let faces = hostHits.get(mesh);
  if (!faces) hostHits.set(mesh, (faces = new Map()));
  let shape = faces.get(hit.face);
  if (!shape) {
    const face = ff.faces[hit.face];
    const triangles: number[] = [];
    for (let t = 0; t < mesh.triFace.length; t++) {
      if (mesh.triFace[t] !== hit.face) continue;
      for (let k = 0; k < 3; k++) {
        const v = mesh.indices[t * 3 + k] * 3;
        triangles.push(mesh.positions[v], mesh.positions[v + 1], mesh.positions[v + 2]);
      }
    }
    shape = { outline: [loopPoints(ff, face.loop), ...(face.holes ?? []).map((h) => loopPoints(ff, h))], triangles };
    faces.set(hit.face, shape);
  }
  return { plane: planeFacing(facePlane(ff, hit.face), ray.origin), point: hit.point, ...shape, source: { freeformId: id, face: hit.face } };
};

/**
 * The tool's input for one pointer position. `probe` is what the scene holds
 * at the cursor (freeformScenePick.ts); without it only the free form in edit
 * is read. At "pick a plane" the input names the face under the cursor: a face
 * of the free form in edit when that is what the eye sees there, else the
 * scene's. While drawing it names the snap point: the polygon's first point
 * (it closes), else the nearest vertex (the face's own points, the free form
 * in edit, every vertex the scene draws near the cursor, covered by a face or
 * in the open), else the nearest edge midpoint of the free form in edit.
 */
export const freeformToolInput = (
  ray: Ray3,
  cursor: [number, number],
  view: View,
  s: Pick<ReturnType<typeof useStore.getState>, 'model' | 'freeformEditId' | 'freeformTool' | 'activeLevelId'>,
  probe?: SceneProbe | null,
  shift = false,
): FreeformToolInput => {
  const tool = s.freeformTool;
  const editId = s.freeformEditId;
  const ff = editId ? s.model.freeforms?.[editId] : undefined;
  const mesh = ff ? freeformRecordMesh(ff) : null;
  const own = ff && mesh ? freeformRayHit(mesh, ray) : null;
  const scene = probe?.hit ?? null;
  const drawing = !!tool?.plane;
  const last = tool?.points[tool.points.length - 1];
  const at = (drawing ? tool?.cursor ?? last : null) ?? own?.point ?? scene?.point ?? tool?.cursor ?? null;
  const base: FreeformToolInput = {
    ray,
    ...(at ? { axisTolerance: FREEFORM_AXIS_PX * mmPerPixel(at, view) } : {}),
    ...(shift ? { shift: true } : {}),
  };
  if (!tool || !drawing) {
    const host = ff && mesh && own && editId && (!scene || own.distance <= scene.distance + HOST_SLACK);
    const planeHit: FreeformPlaneHit | undefined = host
      ? hostPlaneHit(ff, mesh, editId, own, ray)
      : scene
        ? { plane: scene.face.plane, point: scene.point, outline: scene.face.outline, triangles: scene.face.positions }
        : undefined;
    return { ...base, ...(planeHit ? { planeHit } : {}) };
  }
  // The polygon's first point closes it; it wins over a corner under it.
  const first = tool.shape === 'polygon' && tool.points.length >= 3 ? tool.points[0] : null;
  let snap: { point: Vec3; kind: 'vertex' | 'midpoint' | 'close' } | null = first
    ? nearestOnScreen([{ point: first, kind: 'close' as const }], cursor, view, FREEFORM_SNAP_PX)
    : null;
  if (!snap) {
    const vertex = (point: Vec3) => ({ point, kind: 'vertex' as const });
    const ownPoints = tool.shape === 'polygon' ? tool.points.slice(0, -1) : [];
    const edit = ff ? freeformSnapPoints(ff) : [];
    // A vertex off the plane counts too: the slice lays it into the plane.
    const vertices = [...ownPoints.map(vertex), ...edit.filter((c) => c.kind === 'vertex'), ...(probe?.vertices ?? []).map(vertex)];
    snap =
      nearestOnScreen(vertices, cursor, view, FREEFORM_SNAP_PX) ??
      nearestOnScreen(edit.filter((c) => c.kind === 'midpoint'), cursor, view, FREEFORM_SNAP_PX);
  }
  return { ...base, ...(snap ? { snapPoint: { point: snap.point, kind: snap.kind } } : {}) };
};

/**
 * The snap point of a face push/pull near the cursor, off the face's own
 * plane: a vertex (the free form's own, or one of the `scene` near the
 * cursor), else a midpoint of the free form.
 */
export const pushPullSnapPoint = (
  ff: FreeformGeometry,
  face: number,
  cursor: [number, number],
  view: View,
  scene: readonly Vec3[] = [],
): Vec3 | undefined => {
  if (!ff.faces[face]) return undefined;
  const plane = facePlane(ff, face);
  const off = (p: Vec3) => Math.abs(distanceToPlane(plane, p)) > FREEFORM_PLANAR_TOLERANCE;
  const own = freeformSnapPoints(ff).filter((c) => off(c.point));
  const vertices = [...own.filter((c) => c.kind === 'vertex'), ...scene.filter(off).map((point) => ({ point }))];
  return (
    nearestOnScreen(vertices, cursor, view, FREEFORM_SNAP_PX) ??
    nearestOnScreen(own.filter((c) => c.kind !== 'vertex'), cursor, view, FREEFORM_SNAP_PX)
  )?.point;
};

const tuple = (p: Vec3): [number, number, number] => [p[0], p[1], p[2]];

/** The band of the face in progress: placed segments dark, the live one in its axis colour, a marker on a snap. */
const RubberBand = ({ tool }: { tool: FreeformToolState }) => {
  const outline = freeformToolOutline(tool);
  const rectangle = tool.shape === 'rectangle';
  const placed = rectangle ? [] : tool.points.map(tuple);
  const live: [number, number, number][] = rectangle
    ? outline.length >= 4
      ? [...outline.map(tuple), tuple(outline[0])]
      : []
    : tool.cursor && tool.points.length > 0
      ? [tuple(tool.points[tool.points.length - 1]), tuple(tool.cursor)]
      : [];
  const liveColor = tool.snap?.kind === 'axis' && tool.snap.axis ? AXIS_COLORS[tool.snap.axis] : COLORS.hovered;
  const marker = tool.cursor && tool.snap && tool.snap.kind !== 'axis' ? tool.cursor : null;
  const markerGeom = useMemo(() => {
    if (!marker) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([marker[0], marker[1], marker[2]], 3));
    return g;
    // The marker moves with the cursor: its coordinates stand for it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marker?.[0], marker?.[1], marker?.[2]]);
  useEffect(() => () => markerGeom?.dispose(), [markerGeom]);
  return (
    <>
      {placed.length >= 2 && <Line points={placed} color={COLORS.edge3d} lineWidth={2} depthTest={false} renderOrder={10} />}
      {live.length >= 2 && <Line points={live} color={liveColor} lineWidth={2} depthTest={false} renderOrder={10} />}
      {markerGeom && tool.snap && (
        <points geometry={markerGeom} raycast={noRaycast} renderOrder={11}>
          <pointsMaterial color={SNAP_COLORS[tool.snap.kind]} size={9} sizeAttenuation={false} depthTest={false} />
        </points>
      )}
    </>
  );
};

/** A square dot on a snapped point, drawn over everything. */
export const SnapMarker = ({ point, color }: { point: Vec3; color: string }) => {
  const geom = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([...point], 3));
    return g;
  }, [point]);
  useEffect(() => () => geom.dispose(), [geom]);
  return (
    <points geometry={geom} raycast={noRaycast} renderOrder={11} userData={OVERLAY}>
      <pointsMaterial color={color} size={9} sizeAttenuation={false} depthTest={false} />
    </points>
  );
};

/** The face a click of the plane step would pick: a tint over it and its outline (a patch of floor over empty space). */
const PlaneHighlight = ({ candidate }: { candidate: FreeformPlaneCandidate }) => {
  const { triangles, outline, onFloor } = candidate;
  const geom = useMemo(() => {
    if (triangles.length < 9) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(triangles, 3));
    return g;
  }, [triangles]);
  useEffect(() => () => geom?.dispose(), [geom]);
  const edges = useMemo(() => {
    const out: [number, number, number][] = [];
    for (const loop of outline) for (let i = 0; i < loop.length; i++) out.push(tuple(loop[i]), tuple(loop[(i + 1) % loop.length]));
    return out;
  }, [outline]);
  return (
    <>
      {geom && (
        <mesh geometry={geom} raycast={noRaycast} renderOrder={9} userData={OVERLAY}>
          <meshBasicMaterial
            color={COLORS.preselect}
            transparent
            opacity={onFloor ? 0.1 : 0.25}
            depthWrite={false}
            side={THREE.DoubleSide}
            polygonOffset
            polygonOffsetFactor={-1}
            polygonOffsetUnits={-1}
          />
        </mesh>
      )}
      {/* Drawn over the solid's own edge lines, so the outline of the face always reads. */}
      {edges.length >= 2 && <Line points={edges} segments color={COLORS.preselect} lineWidth={onFloor ? 1.5 : 3.5} depthTest={false} renderOrder={12} />}
    </>
  );
};

/** The result the running push/pull would give at its distance; nothing when the edit would be refused. */
const PushPullPreview = ({ pushpull }: { pushpull: PushPullState }) => {
  const t = pushpull.target;
  const id = t.kind === 'freeformFace' ? t.id : null;
  const face = t.kind === 'freeformFace' ? t.face : -1;
  const ff = useStore((s) => (id ? s.model.freeforms?.[id] : undefined));
  const distance = pushpull.distance;
  const result = useMemo(() => {
    if (!ff || !Number.isFinite(distance) || Math.abs(distance) <= 1e-6) return null;
    const r = pushPullFace(ff, face, distance);
    return r.ok ? r.geometry : null;
  }, [ff, face, distance]);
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
    for (const [a, b] of freeformEdges(result)) out.push(tuple(result.vertices[a]), tuple(result.vertices[b]));
    return out;
  }, [result]);
  if (!geom) return null;
  return (
    <>
      <mesh geometry={geom} raycast={noRaycast} renderOrder={9} userData={OVERLAY}>
        <meshBasicMaterial color={COLORS.selected} transparent opacity={0.22} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>
      {edges.length >= 2 && <Line points={edges} segments color={COLORS.selected} lineWidth={2} renderOrder={10} />}
    </>
  );
};

/** The last press the tool took, kept between clicks. */
export interface FreeformPressMemory {
  current: { at: number; x: number; y: number } | null;
}

/**
 * Whether this press is the second one of a double-click (within the
 * double-click time and slop of the press before it). The tool drops it,
 * whatever the shape: it would start a stray face on the corner the first
 * press just closed a face on, or add a point on top of the last one. A
 * polygon's double-click still closes it (the native event, onDoubleClick).
 * A dropped press forgets the memory, so a third quick click counts again.
 */
export const secondPressOfDoubleClick = (last: FreeformPressMemory, now: number, x: number, y: number): boolean => {
  const prev = last.current;
  const second = !!prev && now - prev.at <= DOUBLE_CLICK_MS && Math.hypot(x - prev.x, y - prev.y) <= DOUBLE_CLICK_SLOP_PX;
  last.current = second ? null : { at: now, x, y };
  return second;
};

/** A left press of the Free form tool at client (x, y): the click goes to the tool, unless it is the second press of a double-click. */
export const freeformToolPress = (last: FreeformPressMemory, now: number, x: number, y: number, input: () => FreeformToolInput): void => {
  if (!secondPressOfDoubleClick(last, now, x, y)) useStore.getState().freeformToolClick(input());
};

/** The pointer over the 3D view while Push/Pull is armed or running: a face with an arrow off it; the arrow tip is the hot spot. */
export const PUSH_PULL_CURSOR = (() => {
  const shape = "<path d='M3 17l9-4 9 4-9 4z'/><path d='M12 15V3M8 7l4-4 4 4'/>";
  const stroke = (color: string, width: number) =>
    `<g fill='none' stroke='${color}' stroke-width='${width}' stroke-linejoin='round' stroke-linecap='round'>${shape}</g>`;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'>${stroke('white', 4)}${stroke('black', 1.6)}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 12 3, ns-resize`;
})();

export const FreeformToolOverlay3D = () => {
  const tool = useStore((s) => s.freeformTool);
  const pushpull = useStore((s) => (s.pushpull?.target.kind === 'freeformFace' ? s.pushpull : null));
  const get = useThree((s) => s.get);
  // The press a click follows: the second press of a double-click places no point.
  const lastClick = useRef<FreeformPressMemory['current']>(null);
  const cache = useRef<ScenePickCache | null>(null);
  // The latest pointer position of the tool, read once per frame.
  const moved = useRef<{ ray: Ray3; cursor: [number, number]; shift: boolean } | null>(null);
  const frame = useRef(0);
  const planeCamera = useFreeformPlaneCamera();
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  // The distance box takes keyboard focus, so only the live 3D tile shows it.
  const tileId = useTileId();
  const showBox = useStore((s) => tileId === null || primaryTile(s.tiles, '3d') === tileId);
  const pushPullMode = useStore((s) => s.freeformPushPullArmed || s.pushpull?.target.kind === 'freeformFace');
  const canvas = useThree((s) => s.gl.domElement);
  useEffect(() => {
    if (!pushPullMode) return;
    const before = canvas.style.cursor;
    canvas.style.cursor = PUSH_PULL_CURSOR;
    return () => {
      canvas.style.cursor = before;
    };
  }, [pushPullMode, canvas]);
  const model = useStore((s) => s.model);
  if (!tool && !pushpull) return null;
  const axis = pushpull ? pushPullAxis({ pushpull, model }) : null;

  const read = (e: ThreeEvent<MouseEvent | PointerEvent>) => {
    const { camera, size } = get();
    const view: View = { camera, width: size.width, height: size.height };
    const cursor: [number, number] = [e.nativeEvent.offsetX, e.nativeEvent.offsetY];
    return { view, cursor, ray: ray3(e.ray) };
  };

  /** The tool's input at a canvas position, with what the scene holds there (while drawing, every drawn vertex within the snap reach, hidden ones too). */
  const inputAt = (ray: Ray3, cursor: [number, number], shift: boolean): FreeformToolInput => {
    const s = useStore.getState();
    const { camera, size, scene } = get();
    const view: View = { camera, width: size.width, height: size.height };
    cache.current ??= newScenePickCache();
    const probe = probeScene(scene, view, cursor, cache.current, s.freeformTool?.plane ? FREEFORM_SNAP_PX : 0);
    return freeformToolInput(ray, cursor, view, s, probe, shift);
  };

  /** Hands the running face pull the cursor and the snap point near it: a vertex of any solid, also one behind a face. */
  const pullAt = (ray: Ray3, cursor: [number, number]) => {
    const now = useStore.getState();
    const t = now.pushpull?.target;
    if (t?.kind !== 'freeformFace') return;
    const ff = now.model.freeforms?.[t.id];
    const { camera, size, scene } = get();
    const view: View = { camera, width: size.width, height: size.height };
    cache.current ??= newScenePickCache();
    const near = ff ? probeScene(scene, view, cursor, cache.current, FREEFORM_SNAP_PX).vertices : [];
    now.pushPullCursor3d(ray, ff ? pushPullSnapPoint(ff, t.face, cursor, view, near) : undefined);
  };

  const onPointerMove = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    const s = useStore.getState();
    const { cursor, ray } = read(e);
    if (s.pushpull?.target.kind !== 'freeformFace' && !s.freeformTool) return;
    // The scene is read once per frame, at the last position the pointer had.
    moved.current = { ray, cursor, shift: e.nativeEvent.shiftKey };
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const m = moved.current;
      moved.current = null;
      const now = useStore.getState();
      if (!m) return;
      if (now.pushpull?.target.kind === 'freeformFace') {
        pullAt(m.ray, m.cursor);
        return;
      }
      if (!now.freeformTool) return;
      // The tool's own highlight shows the face a click would pick.
      now.setFreeformHoverFace(null);
      now.freeformToolCursor(inputAt(m.ray, m.cursor, m.shift));
    });
  };

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    // Right and middle clicks, and the release of an orbit drag, are not clicks of the tool.
    if (e.button !== 0 || e.delta > 4) return;
    e.stopPropagation();
    const s = useStore.getState();
    if (s.pushpull?.target.kind === 'freeformFace') {
      // The click reads the snap where it is, not where the last frame left the cursor:
      // on a snap it sets the reference, anywhere else it applies.
      const { cursor, ray } = read(e);
      pullAt(ray, cursor);
      useStore.getState().pushPullClick();
      return;
    }
    if (!s.freeformTool) return;
    const picking = !s.freeformTool.plane;
    const taken: { input: FreeformToolInput | null } = { input: null };
    freeformToolPress(lastClick, performance.now(), e.nativeEvent.clientX, e.nativeEvent.clientY, () => {
      const { cursor, ray } = read(e);
      return (taken.input = inputAt(ray, cursor, e.nativeEvent.shiftKey));
    });
    // The click picked a plane: the camera turns square to it, the picked face (or the point on the floor) centred.
    const after = useStore.getState().freeformTool;
    if (!picking || !after?.plane || !taken.input) return;
    const hit = taken.input.planeHit;
    if (hit) {
      planeCamera.squareTo(after.plane, hit.outline.flat());
      return;
    }
    const { camera, controls } = get();
    const eye: Vec3 = [camera.position.x, camera.position.y, camera.position.z];
    const t = (controls as { target?: { x: number; y: number; z: number } } | null)?.target;
    const frame = floorPickFrame(after.plane, after.cursor ?? after.plane.origin, eye, t ? [t.x, t.y, t.z] : null);
    planeCamera.squareTo(after.plane, [frame.centre], frame.distance);
  };

  const onDoubleClick = (e: ThreeEvent<MouseEvent>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    lastClick.current = null;
    useStore.getState().freeformToolFinish();
  };

  return (
    <>
      {/* Unseen, so the front-face test of a solid click never counts it. */}
      <mesh visible={false} raycast={captureEveryRay} onClick={onClick} onDoubleClick={onDoubleClick} onPointerMove={onPointerMove} />
      {tool && !tool.plane && tool.candidate && <PlaneHighlight candidate={tool.candidate} />}
      {tool && <RubberBand tool={tool} />}
      {pushpull && <PushPullPreview pushpull={pushpull} />}
      {pushpull?.snap3 && <SnapMarker point={pushpull.snap3} color={SNAP_COLORS.vertex} />}
      {pushpull?.ref && <SnapMarker point={pushpull.ref.point} color={SNAP_COLORS.vertex} />}
      {pushpull && axis && <PushPullMeasure m={pushPullMeasure(axis, pushpull)} normal={axis.normal} fromRef={!!pushpull.ref} showBox={showBox} />}
    </>
  );
};
