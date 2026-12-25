/**
 * Dev-only debug hook for scripted measuring (scripts/stress/measure.ts):
 * `window.__cadd3dDebug` names the most recently mounted 3D canvas's scene and
 * camera, the three module (so page scripts can cast rays without importing
 * it) and the pick-tree counters. The face bucket meshes carry
 * `userData.faceBucket`, so a script can swap their tree raycast for three's
 * linear one and time both in the same session. No-op in production builds.
 */
import { useEffect } from 'react';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import { bucketBvhStats } from './bucketPick';

export const Debug3D = () => {
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const hook = { scene, camera, gl, THREE, bvhStats: bucketBvhStats };
    const w = window as unknown as Record<string, unknown>;
    w.__cadd3dDebug = hook;
    return () => {
      if (w.__cadd3dDebug === hook) delete w.__cadd3dDebug;
    };
  }, [scene, camera, gl]);
  return null;
};
