/**
 * Sets a canvas' share of pixels (`renderScale.ts`) while the camera moves, once
 * per frame and before plants and mirrors choose their detail for it. For
 * whoever draws the frame: only one that can draw with fewer pixels may ask.
 */
import { useEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type { Quality3D } from '@state/realLight';
import { MotionWatch, MOVING_SCALE, SETTLE_MS, setRenderScale } from './renderScale';

export const useMovingScale = (quality: Quality3D): void => {
  const gl = useThree((s) => s.gl);
  const invalidate = useThree((s) => s.invalidate);
  const motion = useMemo(() => ({ watch: new MotionWatch(), timer: 0 }), []);
  useFrame(({ camera }) => {
    const share = MOVING_SCALE[quality];
    if (share === 1) {
      setRenderScale(gl, 1);
      return;
    }
    camera.updateMatrixWorld();
    const moving = motion.watch.moving(camera, performance.now());
    setRenderScale(gl, moving ? share : 1);
    window.clearTimeout(motion.timer);
    if (moving) motion.timer = window.setTimeout(invalidate, SETTLE_MS + 10);
  }, -0.5);
  useEffect(
    () => () => {
      window.clearTimeout(motion.timer);
      setRenderScale(gl, 1);
    },
    [gl, motion],
  );
};
