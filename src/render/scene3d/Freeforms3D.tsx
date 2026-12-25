/**
 * 3D free forms (v119). Each one draws its polygon mesh through the shared
 * `SolidMesh` (3D view style, renovation tint, selection highlight), on the
 * tile's layer and renovation filters.
 *
 * Outside edit mode a free form is one batched solid that picks as a unit by
 * the plan's rules (`useLazyPick3d`); a second click on it opens its edit mode
 * (the store counts the double-click, `freeformDoubleClick3d`).
 *
 * The free form in edit draws on its own (`FreeformEdit3D`): its faces pick
 * one by one, the hovered and the selected face are tinted, and every polygon
 * edge shows. An edge within a few pixels of the cursor hovers and picks
 * before the face under it and before anything drawn behind it, through an
 * unseen pick surface of its own (freeformEdgePick.ts); the hovered and the selected
 * edge draw as a thick line over the model. The rest of the canvas ghosts
 * around it (ghostOthers.ts).
 */
import { memo, useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { Line } from '@react-three/drei';
import { useStore as useR3fStore, type ThreeEvent } from '@react-three/fiber';
import {
  freeformEdges,
  freeformRecordMesh,
  isLayerHidden,
  isRenoHidden,
  renoStyle,
  resolveLook,
  statusOf,
  type Freeform,
  type FreeformMeshData,
  type Id,
  type Ray3,
  type ResolvedTexture,
  type SurfaceExtras,
} from '@core/index';
import { useStore, isMultiSelected } from '@state/store';
import { freeformSelectedFace } from '@state/slices/freeformTool';
import { freeformSelectedEdge } from '@state/slices/freeformEdge';
import { useStyle3d } from '../useStyle3d';
import { useHiddenLayerIds3d, useRenoContext3d } from '../usePane3dView';
import { COLORS } from '../edgeStyle';
import { SolidMesh, type SolidBody } from './SolidMesh';
import { useBodyLease, useReleaseRetired } from './useBodyLease';
import { lazyPick3d, useLazyPick3d } from './usePick3d';
import { solidClick3d } from './solidClick3d';
import { NoGhost } from './ghostOthers';
import { freeformEdgeCapture, freeformEdgeHoverAt, freeformEditTarget, rayCursor } from './freeformEdgePick';
import { freeformEdgeClickBase } from './FreeformEdgeMoveOverlay3D';
import { FREEFORM_SNAP_PX } from './FreeformToolOverlay3D';
import { newScenePickCache, probeScene, type ScenePickCache } from './freeformScenePick';

interface Item {
  id: Id;
  ff: Freeform;
  mesh: FreeformMeshData;
  body: SolidBody;
  color: string;
  renoTint?: string;
  metalness: number;
  roughness: number;
  opacity: number;
  texture: ResolvedTexture | null;
  surface?: SurfaceExtras;
}

const noRaycast = () => null;

/** A free form outside edit mode: one batched solid, picked as a unit. */
const FreeformSolid = memo(({ item }: { item: Item }) => {
  const { id } = item;
  const selected = useStore((s) => (s.selection?.kind === 'freeform' && s.selection.id === id) || isMultiSelected(s.multiSelection, 'freeform', id));
  const pick = useLazyPick3d('freeform', id);
  return (
    <SolidMesh
      body={item.body}
      color={item.color}
      renoTint={item.renoTint}
      metalness={item.metalness}
      roughness={item.roughness}
      opacity={item.opacity}
      texture={item.texture}
      surface={item.surface}
      selected={selected}
      pick={pick}
      batch
    />
  );
});
FreeformSolid.displayName = 'FreeformSolid';

/** The mesh as a plain indexed geometry: triangle t of a raycast hit is triangle t of `mesh.triFace`. */
const pickGeometry = (mesh: FreeformMeshData): THREE.BufferGeometry => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  return g;
};

/** The triangles of one face, for its tint. */
const faceGeometry = (mesh: FreeformMeshData, face: number): THREE.BufferGeometry | null => {
  const idx: number[] = [];
  for (let t = 0; t < mesh.triFace.length; t++) if (mesh.triFace[t] === face) idx.push(mesh.indices[t * 3], mesh.indices[t * 3 + 1], mesh.indices[t * 3 + 2]);
  if (idx.length === 0) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  g.setIndex(idx);
  return g;
};

/** A tint is no face of the scene: the Free form plane pick skips it (freeformScenePick.ts). */
const OVERLAY = { freeformOverlay: true };

const useDisposed = (geom: THREE.BufferGeometry | null): void => {
  useEffect(() => () => geom?.dispose(), [geom]);
};

/** A translucent tint over one face (never picked; drawn just in front of the face). */
const FaceTint = ({ mesh, face, color, opacity }: { mesh: FreeformMeshData; face: number; color: string; opacity: number }) => {
  const geom = useMemo(() => faceGeometry(mesh, face), [mesh, face]);
  useDisposed(geom);
  if (!geom) return null;
  return (
    <mesh geometry={geom} raycast={noRaycast} renderOrder={2} userData={OVERLAY}>
      <meshBasicMaterial
        color={color}
        transparent
        opacity={opacity}
        depthWrite={false}
        side={THREE.DoubleSide}
        polygonOffset
        polygonOffsetFactor={-1}
        polygonOffsetUnits={-1}
      />
    </mesh>
  );
};

/** One edge of the free form in edit, drawn thick over the model (the hovered or the selected edge). */
const EdgeHighlight = ({ ff, a, b, color, order }: { ff: Freeform; a: number; b: number; color: string; order: number }) => {
  const p = ff.vertices[a];
  const q = ff.vertices[b];
  const points = useMemo<[number, number, number][]>(() => (p && q ? [[p[0], p[1], p[2]], [q[0], q[1], q[2]]] : []), [p, q]);
  if (points.length < 2) return null;
  return <Line points={points} color={color} lineWidth={3.5} depthTest={false} renderOrder={order} />;
};

const rayOf = (r: THREE.Ray): Ray3 => ({ origin: [r.origin.x, r.origin.y, r.origin.z], dir: [r.direction.x, r.direction.y, r.direction.z] });

/** The free form in edit: its faces and edges pick one by one, the hovered and selected face are tinted, the hovered and selected edge thick, and every edge is drawn. */
const FreeformEdit3D = ({ item }: { item: Item }) => {
  const { id, ff, mesh } = item;
  const hoverFace = useStore((s) => s.freeformHoverFace);
  const selectedFace = useStore(freeformSelectedFace);
  // Vertex indices, -1 for none: the point on the hovered edge moves every frame and is not read here.
  const hoverA = useStore((s) => s.freeformHoverEdge?.a ?? -1);
  const hoverB = useStore((s) => s.freeformHoverEdge?.b ?? -1);
  const selectedA = useStore((s) => freeformSelectedEdge(s)?.a ?? -1);
  const selectedB = useStore((s) => freeformSelectedEdge(s)?.b ?? -1);
  const { edgeWidth } = useStyle3d();
  // The canvas store, no subscription: the scene is read at click time.
  const r3f = useR3fStore();
  const geom = useMemo(() => pickGeometry(mesh), [mesh]);
  useDisposed(geom);
  const edgePoints = useMemo(() => {
    const out: [number, number, number][] = [];
    for (const [a, b] of freeformEdges(ff)) {
      const p = ff.vertices[a];
      const q = ff.vertices[b];
      if (p && q) out.push([p[0], p[1], p[2]], [q[0], q[1], q[2]]);
    }
    return out;
  }, [ff]);

  const faceOf = (e: { faceIndex?: number | null }): number | undefined => (e.faceIndex == null ? undefined : mesh.triFace[e.faceIndex]);
  /** The edge at a canvas pixel, written to the store as the hovered edge. */
  const readEdge = (ray: Ray3, cursor: [number, number]) => {
    const { camera, size } = r3f.getState();
    const s = useStore.getState();
    const edge = s.freeformEditId === id ? freeformEdgeHoverAt(s, ray, cursor, { camera, width: size.width, height: size.height }) : null;
    s.setFreeformHoverEdge(edge);
    return edge;
  };
  // The click on a face. One on an edge never arrives here: the edge pick surface takes it first.
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    const face = faceOf(e);
    solidClick3d(e, () => r3f.getState().scene, (shiftKey, clientX, clientY) => {
      const target = freeformEditTarget(id, face, null, useStore.getState().freeformEdgeMoveArmed);
      const c = target ? lazyPick3d(target)() : null;
      if (c) useStore.getState().commitPick3d(c, shiftKey, clientX, clientY);
    });
  };
  // The edge pick surface answers the canvas raycast only where an edge is at the cursor, and
  // then first: on the body, beside its silhouette, and over a terrain or another solid behind it.
  const edgeCapture = useMemo(
    () =>
      freeformEdgeCapture(useStore.getState, () => {
        const { camera, size } = r3f.getState();
        return { camera, width: size.width, height: size.height };
      }),
    [r3f],
  );
  const sceneCache = useRef<ScenePickCache | null>(null);
  const onEdgeClick = (e: ThreeEvent<MouseEvent>) => {
    // Right and middle clicks, and the release of an orbit drag, are not picks.
    if (e.button !== 0 || e.delta > 4) return;
    const { camera, size, scene } = r3f.getState();
    const view = { camera, width: size.width, height: size.height };
    // The edge is read at the click itself, at the pixel the raycast read it at.
    const cursor = rayCursor(e.ray, view);
    const edge = readEdge(rayOf(e.ray), cursor);
    if (!edge) return;
    e.stopPropagation();
    const s = useStore.getState();
    if (s.freeformEdgeMoveArmed) {
      // The click is the move's base point too: the snap point at the cursor, as a base point click takes it.
      sceneCache.current ??= newScenePickCache();
      const near = probeScene(scene, view, cursor, sceneCache.current, FREEFORM_SNAP_PX).vertices;
      s.setFreeformHoverEdge({ ...edge, at: freeformEdgeClickBase(ff, edge, cursor, view, near) });
    }
    const c = lazyPick3d(freeformEditTarget(id, undefined, edge)!)();
    if (c) s.commitPick3d(c, e.nativeEvent.shiftKey, e.nativeEvent.clientX, e.nativeEvent.clientY);
  };
  const onPointerMove = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    // While the Move Edge tool is armed only edges hover.
    const s = useStore.getState();
    s.setFreeformHoverFace(s.freeformEdgeMoveArmed ? null : faceOf(e) ?? null);
  };
  const onPointerOut = () => useStore.getState().setFreeformHoverFace(null);
  useEffect(() => () => useStore.getState().setFreeformHoverFace(null), []);

  // The hovered edge is read from the canvas itself, once per frame: the pick surface gets no
  // pointer move a few pixels outside the silhouette. A drag (orbit, pan) leaves it alone, and
  // a wheel zoom clears it: the edge is no longer under the resting cursor.
  useEffect(() => {
    const dom = r3f.getState().gl.domElement;
    let frame = 0;
    let last: [number, number] | null = null;
    const raycaster = new THREE.Raycaster();
    const onMove = (e: PointerEvent) => {
      if (e.buttons !== 0) return;
      last = [e.offsetX, e.offsetY];
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const at = last;
        last = null;
        if (!at) return;
        const { camera, size } = r3f.getState();
        raycaster.setFromCamera(new THREE.Vector2((at[0] / Math.max(1, size.width)) * 2 - 1, 1 - (at[1] / Math.max(1, size.height)) * 2), camera);
        readEdge(rayOf(raycaster.ray), at);
      });
    };
    const onLeave = () => {
      last = null;
      useStore.getState().setFreeformHoverEdge(null);
    };
    dom.addEventListener('pointermove', onMove);
    dom.addEventListener('pointerleave', onLeave);
    dom.addEventListener('wheel', onLeave, { passive: true });
    return () => {
      dom.removeEventListener('wheel', onLeave);
      dom.removeEventListener('pointermove', onMove);
      dom.removeEventListener('pointerleave', onLeave);
      cancelAnimationFrame(frame);
      useStore.getState().setFreeformHoverEdge(null);
    };
    // readEdge reads the store and the canvas at call time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, r3f]);

  const hasHoverEdge = hoverA >= 0 && hoverB >= 0;
  const hasSelectedEdge = selectedA >= 0 && selectedB >= 0;
  const hoverIsSelected = hasHoverEdge && hoverA === selectedA && hoverB === selectedB;

  return (
    <NoGhost>
      <SolidMesh body={item.body} color={item.color} renoTint={item.renoTint} metalness={item.metalness} roughness={item.roughness} opacity={item.opacity} texture={item.texture} surface={item.surface} inert />
      {/* The pick surface: the same triangles in face order, unseen. */}
      <mesh geometry={geom} onClick={onClick} onPointerMove={onPointerMove} onPointerOut={onPointerOut}>
        <meshBasicMaterial transparent opacity={0} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>
      {/* The edge pick surface. Unseen, so the front-face test of a solid click never counts it. */}
      <mesh visible={false} raycast={edgeCapture} onClick={onEdgeClick} />
      {/* An edge at the cursor wins over the face under it: the face shows no hover then. */}
      {hoverFace !== null && hoverFace !== selectedFace && !hasHoverEdge && <FaceTint mesh={mesh} face={hoverFace} color={COLORS.preselect} opacity={0.25} />}
      {selectedFace !== null && <FaceTint mesh={mesh} face={selectedFace} color={COLORS.selected} opacity={0.4} />}
      {edgePoints.length > 0 && <Line points={edgePoints} segments color={COLORS.edge3d} lineWidth={Math.max(edgeWidth, 1.5)} />}
      {hasHoverEdge && !hoverIsSelected && <EdgeHighlight ff={ff} a={hoverA} b={hoverB} color={COLORS.preselect} order={12} />}
      {hasSelectedEdge && <EdgeHighlight ff={ff} a={selectedA} b={selectedB} color={COLORS.selected} order={13} />}
    </NoGhost>
  );
};

export const Freeforms3D = () => {
  const freeforms = useStore((s) => s.model.freeforms);
  const materials = useStore((s) => s.model.materials);
  const textures = useStore((s) => s.model.textures);
  const editId = useStore((s) => s.freeformEditId);
  const hiddenLayerIds = useHiddenLayerIds3d();
  // The renovation filter (and the Navigator eye) applies to the whole-model 3D view.
  const reno = useRenoContext3d();
  const { smoothAngle } = useStyle3d();
  const lease = useBodyLease();

  const items = useMemo(() => {
    const out: Item[] = [];
    lease.begin();
    for (const ff of Object.values(freeforms ?? {})) {
      if (isRenoHidden(ff, reno) || isLayerHidden(ff.layerId, hiddenLayerIds)) continue;
      const mesh = freeformRecordMesh(ff);
      if (!mesh) continue;
      const look = resolveLook({ materials, textures }, ff.materialId);
      out.push({
        id: ff.id,
        ff,
        mesh,
        body: lease.get(mesh, smoothAngle),
        color: look.color,
        renoTint: renoStyle(statusOf(ff), reno)?.materialColor,
        metalness: look.metalness,
        roughness: look.roughness,
        opacity: look.opacity,
        texture: look.texture,
        surface: look.surface,
      });
    }
    lease.end();
    return out;
  }, [freeforms, materials, textures, reno, hiddenLayerIds, smoothAngle, lease]);
  useReleaseRetired(lease, items);

  return <>{items.map((item) => (item.id === editId ? <FreeformEdit3D key={item.id} item={item} /> : <FreeformSolid key={item.id} item={item} />))}</>;
};
