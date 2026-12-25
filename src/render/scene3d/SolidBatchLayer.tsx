/**
 * React side of the 3D solid batching (`solidBatch.ts`).
 *
 * `SolidBatchProvider` wraps the 3D scene: it owns one {@link SolidBatcher}
 * and draws its palette buckets (stage 9): per face bucket one mesh (and a
 * ghost-pass mesh while it holds ghosts), per edge bucket one fat line. A
 * `SolidMesh` (or an opening's line set) placed at the scene root opts in with
 * `batch`, and then registers its body and placement here instead of drawing
 * its own mesh, material and line.
 *
 * Registration happens in layout effects; the batcher settles the touched
 * buckets once per burst of changes, in a microtask after the commit. The
 * microtask commits new bucket outputs synchronously (`flushSync`), so the swap
 * lands before the next animation frame: without it React would commit the
 * buckets in a later macrotask, and a frame in between would draw the old
 * buckets, or none on a first load. Once the new buckets have committed, the
 * geometries they replaced are disposed and the canvas is asked for a frame.
 * A palette or in-place write changes no React state; the batcher asks for a
 * frame itself. A load merges new buckets in slices of {@link FLUSH_SLICE_MS},
 * one slice per animation frame, so the first frame draws early and the rest
 * appear frame by frame; a bucket already on screen is always settled at once,
 * and a new bucket that a solid already on screen moved into (a style toggle
 * re-keys every solid) is merged at once, so only solids never drawn wait.
 * Outside a provider (any other canvas) nothing batches and every solid draws
 * itself as before.
 *
 * Picking (stage 1 of the incremental-scale design): each face bucket mesh
 * raycasts through its own bounding volume hierarchy (`bucketPick.ts`), so a
 * click, and the front-face check every 3D click runs, no longer scans the
 * bucket's triangles one by one; hits on parked, ghosted and dead slots are
 * skipped. The trees are built in idle slices after the buckets change (and
 * refitted after in-place writes), else on the first ray that reaches them. A
 * left click on a bucket resolves the hit to its solid and commits that
 * solid's pick candidate (decision 6: walls, extrusions and openings select
 * in 3D with the plan's rules).
 */
import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import * as THREE from 'three';
import { LineSegments2 } from 'three-stdlib';
import { flushSync, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import type { PickCandidate } from '@core/index';
import {
  DEFAULT_INSTANCING,
  SolidBatcher,
  batchEntryAtVertex,
  pickNow,
  type BatchEntrySpec,
  type BucketOut,
  type EdgeBucketOut,
  type FaceBucketOut,
  type InstBucketOut,
  type InstancingPolicy,
} from './solidBatch';
import { makeDepthMaterial, makeEdgeMaterial, makeFaceMaterial, makeGhostMaterial, makeTintMaterial, TINT_ORDER } from './batchMaterials';
import { bucketRaycast, instRaycast, prewarmBucketBvhs, type BucketIntersection, type InstIntersection } from './bucketPick';
import { isFrontHit } from './frontFace';
import { useDrawnMapsByKey } from './materialMapsContext';
import { geometryBytes, sharedResidency, type GpuResidency } from './gpuResidency';

export { bucketRaycast } from './bucketPick';

export { batchedFaceMaterialProps } from './batchMaterials';

/** Time budget of one load slice (ms): new buckets merge until it is spent, the rest next frame. */
export const FLUSH_SLICE_MS = 8;

export const SolidBatchContext = createContext<SolidBatcher | null>(null);

/** Commits what a 3D click on a batched solid selects (the store's commitPick3d in the 3D view). */
export type PickCommit = (candidate: PickCandidate, shiftKey: boolean, clientX: number, clientY: number) => void;
/** The provider's commit; this module stays free of the store (tests mount it without one). */
const PickCommitContext = createContext<PickCommit | null>(null);

/** The batcher of the enclosing 3D scene, or null outside one. */
export const useSolidBatcher = (): SolidBatcher | null => useContext(SolidBatchContext);

/** The scene's batcher for the stress driver (DEV: `window.__caddBatcher`). */
const exposeBatcher = (b: SolidBatcher | null) => {
  if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__caddBatcher = b;
};

/**
 * Keeps `spec` registered in `batcher` under a token owned by the calling
 * component (null spec or no batcher: not registered). A null spec parks the
 * entry (hidden, slots kept, so it comes back with a palette write); unmount
 * removes it. Returns whether the caller is batched, in which case it must
 * not draw what the spec covers.
 */
export const useSolidBatchEntry = (batcher: SolidBatcher | null, spec: BatchEntrySpec | null): boolean => {
  const [token] = useState(() => ({}));
  useLayoutEffect(() => {
    if (!batcher) return;
    if (spec) batcher.set(token, spec);
    else batcher.park(token);
  });
  useLayoutEffect(() => () => batcher?.remove(token), [batcher, token]);
  return !!batcher && !!spec;
};

/**
 * Schedules a flush of `batcher` in a microtask, committing the bucket update
 * synchronously through `sync` (R3F's `flushSync` in the scene). While new
 * buckets wait (a sliced load), one more slice runs per animation frame.
 */
export const scheduleBatchFlush =
  (batcher: SolidBatcher, sync: (fn: () => void) => void, budgetMs = Infinity, nextFrame: (fn: () => void) => void = queueMicrotask) =>
  (): void => {
    const run = () => {
      sync(() => void batcher.flush(budgetMs));
      if (batcher.deferred > 0) nextFrame(run);
    };
    queueMicrotask(run);
  };

/**
 * The batcher's current buckets. After each commit that shows new buckets,
 * disposes the geometries they replaced and calls `afterSwap` (ask for a frame).
 */
export const useBatchBuckets = (batcher: SolidBatcher, afterSwap: () => void): readonly BucketOut[] => {
  const buckets = useSyncExternalStore(batcher.subscribe, batcher.snapshot);
  const afterSwapRef = useRef(afterSwap);
  afterSwapRef.current = afterSwap;
  useLayoutEffect(() => {
    batcher.releaseRetired();
    afterSwapRef.current();
  }, [batcher, buckets]);
  return buckets;
};

/**
 * The solid a click event on face bucket `out` hit: the entry the bucket's
 * raycast reported, else the one owning the event's merged triangle.
 */
export const clickedBatchEntry = (out: FaceBucketOut, e: { faceIndex?: number | null }) => {
  const own = (e as Partial<BucketIntersection>).batchEntry;
  if (own) return own;
  return e.faceIndex == null ? undefined : batchEntryAtVertex(out, e.faceIndex * 3);
};

const noRaycast = () => undefined;
/** The reflection effect leaves the tint pass out (the pane itself reflects). */
export const TINT_USER_DATA = { batch: 'tint', ssr: 'skip' };

const FaceBucket = memo(({ out, shown, ghost }: { out: FaceBucketOut; shown: boolean; ghost: boolean }) => {
  // The class's material images (a new level of one is a new texture: a new material).
  const maps = useDrawnMapsByKey(out.look.map);
  const material = useMemo(() => makeFaceMaterial(out, maps), [out, maps]);
  const tint = out.glass ? out.look.surface?.tint : undefined;
  const tintMaterial = useMemo(() => (tint ? makeTintMaterial(out, tint) : null), [out, tint]);
  const depth = useMemo(() => (out.look.castShadow ? makeDepthMaterial(out) : undefined), [out]);
  const ghostMaterial = useMemo(() => (ghost ? makeGhostMaterial(out) : null), [out, ghost]);
  const raycast = useMemo(() => bucketRaycast(out), [out]);
  const scene = useThree((s) => s.scene);
  const commit = useContext(PickCommitContext);
  const userData = useMemo(() => ({ batch: out.glass ? 'glass' : 'face', faceBucket: true, bucketOut: out }), [out]);
  // `bucketOut` lets the Free form plane pick read what this mesh draws (freeformScenePick.ts).
  const ghostData = useMemo(() => ({ batch: 'ghost', bucketOut: out }), [out]);
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (e.button !== 0 || e.delta > 4) return;
    // The nearest drawn solid takes the click, selectable or not.
    e.stopPropagation();
    const candidate = pickNow(clickedBatchEntry(out, e)?.spec.pick);
    if (!candidate || !commit) return;
    // A solid drawn outside the buckets (a roof, a stair, the terrain) in front hides the click.
    if (!isFrontHit(scene, e.ray, e.eventObject, e.distance)) return;
    commit(candidate, e.nativeEvent.shiftKey, e.nativeEvent.clientX, e.nativeEvent.clientY);
  };
  useEffect(() => () => material.dispose(), [material]);
  useEffect(() => () => depth?.dispose(), [depth]);
  useEffect(() => () => tintMaterial?.dispose(), [tintMaterial]);
  useEffect(() => () => ghostMaterial?.dispose(), [ghostMaterial]);
  return (
    <>
      {shown && tintMaterial && (
        <mesh geometry={out.geometry} material={tintMaterial} renderOrder={TINT_ORDER} raycast={noRaycast} userData={TINT_USER_DATA} />
      )}
      {shown && (
        <mesh
          geometry={out.geometry}
          material={material}
          customDepthMaterial={depth}
          castShadow={out.look.castShadow}
          receiveShadow={out.look.receiveShadow}
          renderOrder={out.look.renderOrder}
          raycast={raycast}
          onClick={onClick}
          userData={userData}
        />
      )}
      {ghostMaterial && (
        <mesh geometry={out.ghostGeometry} material={ghostMaterial} raycast={noRaycast} userData={ghostData} />
      )}
    </>
  );
});
FaceBucket.displayName = 'FaceBucket';

/** An InstancedMesh drawing `out`'s instances (count, matrices and bounds read live from the output). */
const instancedMesh = (out: InstBucketOut, material: THREE.Material, ghost: boolean): THREE.InstancedMesh => {
  const m = new THREE.InstancedMesh(out.geometry, material, 0);
  m.instanceMatrix = out.instanceMatrix;
  // The batcher appends in place: the draw count is the output's.
  Object.defineProperty(m, 'count', { get: () => out.count, set: () => undefined, configurable: true });
  m.boundingBox = ghost ? out.ghostBox : out.box;
  m.boundingSphere = out.sphere;
  return m;
};

const InstBucket = memo(({ out, shown, ghost }: { out: InstBucketOut; shown: boolean; ghost: boolean }) => {
  const material = useMemo(() => makeFaceMaterial(out), [out]);
  const depth = useMemo(() => (out.look.castShadow ? makeDepthMaterial(out) : undefined), [out]);
  const ghostMaterial = useMemo(() => (ghost ? makeGhostMaterial(out) : null), [out, ghost]);
  const scene = useThree((s) => s.scene);
  const commit = useContext(PickCommitContext);
  // Both passes share the output's instance matrices, and three frees that
  // buffer when either mesh is disposed, so the two meshes live and die with
  // the output (the ghost one is only mounted while there are ghosts).
  const [mesh, ghostMesh] = useMemo(() => {
    const m = instancedMesh(out, material, false);
    m.customDepthMaterial = depth;
    m.castShadow = out.look.castShadow;
    m.receiveShadow = out.look.receiveShadow;
    m.renderOrder = out.look.renderOrder;
    m.raycast = instRaycast(out);
    m.userData.batch = 'inst';
    m.userData.instBucket = true;
    m.userData.bucketOut = out;
    const g = instancedMesh(out, material, true);
    g.raycast = noRaycast;
    g.userData.batch = 'ghost';
    g.userData.bucketOut = out;
    return [m, g];
  }, [out, material, depth]);
  if (ghostMaterial) ghostMesh.material = ghostMaterial;
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (e.button !== 0 || e.delta > 4) return;
    e.stopPropagation();
    const candidate = pickNow((e as unknown as Partial<InstIntersection>).batchEntry?.spec.pick);
    if (!candidate || !commit) return;
    if (!isFrontHit(scene, e.ray, e.eventObject, e.distance)) return;
    commit(candidate, e.nativeEvent.shiftKey, e.nativeEvent.clientX, e.nativeEvent.clientY);
  };
  useEffect(() => () => material.dispose(), [material]);
  useEffect(() => () => depth?.dispose(), [depth]);
  useEffect(() => () => ghostMaterial?.dispose(), [ghostMaterial]);
  // Disposing a mesh frees the instance matrix buffer (three keeps it per object): both at once.
  useEffect(
    () => () => {
      mesh.dispose();
      ghostMesh.dispose();
    },
    [mesh, ghostMesh],
  );
  return (
    <>
      {shown && <primitive object={mesh} onClick={onClick} />}
      {ghostMaterial && <primitive object={ghostMesh} />}
    </>
  );
});
InstBucket.displayName = 'InstBucket';

const EdgeBucket = memo(({ out }: { out: EdgeBucketOut }) => {
  const size = useThree((s) => s.size);
  const line = useMemo(() => {
    const l = new LineSegments2(out.geometry, makeEdgeMaterial(out, size.width, size.height));
    l.userData.batch = 'edge';
    return l;
    // The resolution follows the size below; a new line only for a new output.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [out]);
  useLayoutEffect(() => {
    (line.material as { resolution: THREE.Vector2 }).resolution.set(size.width, size.height);
  }, [line, size.width, size.height]);
  useEffect(() => () => (line.material as THREE.Material).dispose(), [line]);
  return <primitive object={line} />;
});
EdgeBucket.displayName = 'EdgeBucket';

/** World box of a bucket's drawn vertices, cached per output and revision (residency ranking only). */
const bucketBoxes = new WeakMap<BucketOut, { rev: number; box: THREE.Box3 | null }>();
const bucketBox = (b: BucketOut): THREE.Box3 | null => {
  if (b.kind === 'inst') return b.box;
  const rev = b.kind === 'face' ? b.revision : (b.geometry as unknown as { instanceCount?: number }).instanceCount ?? 0;
  const hit = bucketBoxes.get(b);
  if (hit && hit.rev === rev) return hit.box;
  const box = new THREE.Box3();
  const attrs = b.kind === 'face' ? [b.geometry.getAttribute('position')] : [b.geometry.getAttribute('instanceStart'), b.geometry.getAttribute('instanceEnd')];
  const v = new THREE.Vector3();
  for (const a of attrs) {
    if (!a) continue;
    for (let i = 0; i < a.count; i++) box.expandByPoint(v.fromBufferAttribute(a as THREE.BufferAttribute, i));
  }
  const out = box.isEmpty() ? null : box;
  bucketBoxes.set(b, { rev, box: out });
  return out;
};

/** GPU bytes of a bucket in one context (main and ghost geometries share their buffers). */
const bucketBytes = (b: BucketOut): number => geometryBytes(b.geometry) + (b.kind === 'inst' ? b.instanceMatrix.array.byteLength : 0);

/** Least time between two residency plans while the camera moves (ms). */
export const RESIDENCY_THROTTLE_MS = 200;

/**
 * Stage 17: which of this tile's buckets are resident under the budget all
 * 3D tiles share ({@link sharedResidency}); null until the first plan (all
 * resident). Re-plans when the buckets change and, throttled, when the
 * camera moves; frees the GPU buffers of buckets that stop being resident.
 */
export const useBucketResidency = (buckets: readonly BucketOut[], residency: GpuResidency = sharedResidency): ReadonlySet<string> | null => {
  const [token] = useState(() => ({}));
  const [resident, setResident] = useState<ReadonlySet<string> | null>(null);
  const camera = useThree((s) => s.camera);
  const last = useRef({ at: -Infinity, matrix: new THREE.Matrix4(), timer: 0 as ReturnType<typeof setTimeout> | 0 });
  const bucketsRef = useRef(buckets);
  bucketsRef.current = buckets;
  const submit = useRef(() => undefined as void);
  submit.current = () => {
    const l = last.current;
    if (l.timer) clearTimeout(l.timer);
    l.timer = 0;
    l.at = performance.now();
    // A scene without a camera (a test root) ranks every bucket as in view.
    let frustum: THREE.Frustum | null = null;
    const eye = new THREE.Vector3();
    if (camera) {
      camera.updateMatrixWorld();
      l.matrix.copy(camera.matrixWorld);
      frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      eye.setFromMatrixPosition(camera.matrixWorld);
    }
    residency.set(token, {
      items: bucketsRef.current.map((b) => ({ id: b.id, bytes: bucketBytes(b), box: bucketBox(b), always: b.kind === 'inst' })),
      eye,
      frustum,
      onChange: (s) => setResident(new Set(s)),
    });
  };
  useEffect(() => {
    submit.current();
  }, [buckets, camera]);
  useEffect(
    () => () => {
      if (last.current.timer) clearTimeout(last.current.timer);
      residency.remove(token);
    },
    [residency, token],
  );
  useFrame(() => {
    const l = last.current;
    if (!camera || l.matrix.equals(camera.matrixWorld)) return;
    const wait = l.at + RESIDENCY_THROTTLE_MS - performance.now();
    if (wait <= 0) submit.current();
    else if (!l.timer) l.timer = setTimeout(() => submit.current(), wait);
  });
  // Free what left: the CPU arrays stay, three uploads them again if the bucket returns.
  const prev = useRef<ReadonlySet<string> | null>(null);
  useLayoutEffect(() => {
    if (resident) {
      for (const b of buckets) {
        if (resident.has(b.id) || (prev.current && !prev.current.has(b.id))) continue;
        b.geometry.dispose();
        if (b.kind === 'face') b.ghostGeometry.dispose();
      }
    }
    prev.current = resident;
  }, [resident, buckets]);
  return resident;
};

const SolidBatchBuckets = ({ batcher, residency }: { batcher: SolidBatcher; residency: GpuResidency }) => {
  const invalidate = useThree((s) => s.invalidate);
  const buckets = useBatchBuckets(batcher, invalidate);
  const resident = useBucketResidency(buckets, residency);
  useEffect(() => {
    invalidate();
  }, [resident, invalidate]);
  // Build the pick trees of new buckets in idle time, so a click finds them ready.
  const prewarm = useRef<(() => void) | null>(null);
  useEffect(() => {
    prewarm.current?.();
    prewarm.current = prewarmBucketBvhs(buckets);
    return () => {
      prewarm.current?.();
      prewarm.current = null;
    };
  }, [buckets]);
  useEffect(() => {
    batcher.onPaint = () => {
      invalidate();
      // In-place writes leave some trees stale: refit or rebuild them in idle time too.
      prewarm.current?.();
      prewarm.current = prewarmBucketBvhs(batcher.snapshot());
    };
    return () => {
      batcher.onPaint = null;
    };
  }, [batcher, invalidate]);
  return (
    <>
      {buckets.map((b) =>
        resident && !resident.has(b.id) ? null : b.kind === 'face' ? (
          <FaceBucket key={b.id} out={b} shown={b.counts.shown > 0} ghost={b.counts.ghost > 0} />
        ) : b.kind === 'inst' ? (
          <InstBucket key={b.id} out={b} shown={b.counts.shown > 0} ghost={b.counts.ghost > 0} />
        ) : b.counts.shown > 0 ? (
          <EdgeBucket key={b.id} out={b} />
        ) : null,
      )}
    </>
  );
};

/**
 * Instancing of the scene's batcher (stage 16): on by default with the
 * design's counts; `?instancing=0` in the page URL turns it off (every solid
 * draws through the spatial buckets, as in stage 9).
 */
export const pageInstancing = (): InstancingPolicy | null =>
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('instancing') === '0' ? null : DEFAULT_INSTANCING;

export const SolidBatchProvider = ({
  children,
  commitPick = null,
  instancing = pageInstancing(),
  residency = sharedResidency,
}: {
  children: ReactNode;
  commitPick?: PickCommit | null;
  /** When solids of one shape draw instanced; null: never. */
  instancing?: InstancingPolicy | null;
  /** The GPU budget this tile draws under (stage 17; default: the one all 3D tiles share). */
  residency?: GpuResidency;
}) => {
  const batcher = useMemo(() => {
    const b = new SolidBatcher({ instancing });
    // Set before any child registers (children's layout effects run first).
    b.onDirty = scheduleBatchFlush(b, flushSync, FLUSH_SLICE_MS, (fn) => requestAnimationFrame(fn));
    return b;
    // One batcher per provider: the policy is read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    exposeBatcher(batcher);
    return () => {
      batcher.dispose();
      exposeBatcher(null);
    };
  }, [batcher]);
  return (
    <SolidBatchContext.Provider value={batcher}>
      <PickCommitContext.Provider value={commitPick}>
        {children}
        <SolidBatchBuckets batcher={batcher} residency={residency} />
      </PickCommitContext.Provider>
    </SolidBatchContext.Provider>
  );
};
