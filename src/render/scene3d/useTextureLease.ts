/**
 * A 3D layer's lease on the shared texture store (textureStore.ts), for any
 * layer under a tile's Canvas: imported models, and the layers that draw
 * material textures.
 *
 * The lease takes the tile number of the Canvas's renderer, so every layer of
 * a tile reports its users under one tile and an image two layers draw is
 * planned as one GPU copy. The hook reports the camera position (the store
 * re-plans on a move only while over budget, throttled) and bumps `texTick`
 * when the store says a level this tile should draw changed or arrived: put
 * `texTick` in the dependencies of the pass that calls `lease.begin` /
 * `lease.get` / `lease.end`.
 */
import { useEffect, useReducer, useRef, useState } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { sharedTextureStore, type TextureLease } from './textureStore';

/** Least time between two texture re-plans while the camera moves (ms). */
const TEX_THROTTLE_MS = 250;

export const useTextureLease = (): { lease: TextureLease; texTick: number } => {
  const store = sharedTextureStore();
  const gl = useThree((s) => s.gl);
  const [lease] = useState(() => store.lease(gl ? store.tileOf(gl) : undefined));
  const [texTick, bump] = useReducer((x: number) => x + 1, 0);
  const camera = useThree((s) => s.camera);
  const last = useRef({ at: -Infinity, eye: new THREE.Vector3(NaN, NaN, NaN), timer: 0 as ReturnType<typeof setTimeout> | 0 });
  if (camera) {
    camera.updateMatrixWorld();
    const e = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    lease.setEye(e.x, e.y, e.z, false);
  }
  useEffect(() => {
    lease.attach();
    const off = store.subscribe(bump);
    const l = last.current;
    return () => {
      off();
      if (l.timer) clearTimeout(l.timer);
      l.timer = 0;
      lease.dispose();
    };
  }, [lease, store]);
  useFrame(() => {
    if (!camera) return;
    const l = last.current;
    const e = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    if (e.equals(l.eye)) return;
    l.eye.copy(e);
    lease.setEye(e.x, e.y, e.z, false);
    // Distances only change the plan while the budget is under pressure.
    if (!store.pressured) return;
    const wait = l.at + TEX_THROTTLE_MS - performance.now();
    if (wait <= 0) {
      l.at = performance.now();
      store.markDirty();
    } else if (!l.timer)
      l.timer = setTimeout(() => {
        l.timer = 0;
        l.at = performance.now();
        store.markDirty();
      }, wait);
  });
  return { lease, texTick };
};
