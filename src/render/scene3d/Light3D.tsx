/**
 * The light of one 3D canvas. A style without realistic light gets the plain
 * rig (hemisphere, key sun, back fill, ground grid); one with it loads
 * `RealLight3D` on demand, with the plain rig standing in until it is there.
 */
import { Suspense, lazy, useEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type * as THREE from 'three';
import { MIRROR_SKIP } from './mirrorHooks';
import { lightAtQuality, useLight3dPrefs, useQuality3d } from '@state/realLight';
import { PLAIN_SUN, setSunLight } from '@state/sunLight';
import { COLORS } from '../edgeStyle';
import { useStyle3d } from '../useStyle3d';
import type { PanControls } from '../cameraBridge';
import { ChunkBoundary } from './ChunkBoundary';
import { ShadowSun } from './ShadowSun';
import { farEyeNear, isFarEye } from './farEye';

const RealLight3D = lazy(() => import('./RealLight3D'));

/** The shown style's light as this machine draws it. */
export const useLight3d = () => {
  const { light } = useStyle3d();
  const quality = useQuality3d();
  return useMemo(() => lightAtQuality(light, quality), [light, quality]);
};

/** The graphics card as the browser names it ('' when it hides it). */
const gpuName = (gl: THREE.WebGLRenderer): string => {
  try {
    const ctx = gl.getContext();
    const info = ctx.getExtension('WEBGL_debug_renderer_info');
    return String(ctx.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : ctx.RENDERER) ?? '');
  } catch {
    return '';
  }
};

/**
 * The near plane for an eye this far from its orbit target, mm. The depth
 * buffer's precision goes with it, so it moves out with the view: 10 mm up
 * close, 200 mm from 20 m.
 */
export const nearPlaneFor = (distance: number): number => Math.min(200, Math.max(10, distance / 100));

const setNear = (camera: THREE.Camera, near: number): void => {
  const c = camera as THREE.PerspectiveCamera;
  if (!c.isPerspectiveCamera || Math.abs(c.near - near) <= c.near * 0.1) return;
  c.near = near;
  c.updateProjectionMatrix();
};

const PlainLight = ({ shadows, grid }: { shadows: boolean; grid: boolean }) => {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    setSunLight(PLAIN_SUN);
    invalidate();
  }, [invalidate]);
  useFrame(({ camera, controls }) => {
    const target = (controls as PanControls | null)?.target as THREE.Vector3 | undefined;
    if (target) setNear(camera, (isFarEye(camera) ? farEyeNear : nearPlaneFor)(camera.position.distanceTo(target)));
  });
  return (
    <>
      {/* Sky/ground hemisphere fill (axis along +Z, the model's up) + a scene-
          following key sun and a static back fill: less flat than a bare
          ambient, and the sun's shadow frustum always brackets the model. */}
      <hemisphereLight args={[0xffffff, 0xb0b6c0, 0.55]} position={[0, 0, 1]} />
      <ShadowSun castShadow={shadows} />
      <directionalLight position={[-8000, 6000, 8000]} intensity={0.4} />
      {grid && <gridHelper args={[40000, 40, COLORS.gridMajor, COLORS.grid]} rotation={[Math.PI / 2, 0, 0]} userData={MIRROR_SKIP} />}
    </>
  );
};

/** The plain rig stands in for good: the light is as complete as it gets (EffectsComposer3D.tsx). */
const Stays = () => {
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    scene.userData.lit = true;
    return () => void delete scene.userData.lit;
  }, [scene]);
  return null;
};

export const Light3D = ({ grid = true }: { grid?: boolean } = {}) => {
  const gl = useThree((s) => s.gl);
  const setGpu = useLight3dPrefs((s) => s.setGpu);
  useEffect(() => setGpu(gpuName(gl)), [gl, setGpu]);
  const { shadows } = useStyle3d();
  const light = useLight3d();
  const plain = <PlainLight shadows={shadows} grid={grid} />;
  if (!light.on) return plain;
  return (
    <ChunkBoundary what="Realistic light" fallback={<><Stays />{plain}</>}>
      <Suspense fallback={plain}>
        <RealLight3D light={light} shadows={shadows} />
      </Suspense>
    </ChunkBoundary>
  );
};
