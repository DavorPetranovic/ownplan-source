/**
 * Sets a canvas' share of pixels (`renderScale.ts`) while the camera moves, once
 * per frame and before plants and mirrors choose their detail for it. For
 * whoever draws the frame: only one that can draw with fewer pixels may ask.
 */
import { useEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type { Quality3D } from '@state/realLight';
import { useStore } from '@state/store';
import { AdaptiveScale, type PreviewMode } from './adaptiveScale';
import { MotionWatch, MOVING_SCALE, SETTLE_MS, renderScaleOf, setRenderScale } from './renderScale';

export const useMovingScale = (quality: Quality3D, preview: PreviewMode): void => {
  const adaptive = preview === 'adaptive';
  const gl = useThree((s) => s.gl);
  const invalidate = useThree((s) => s.invalidate);
  const motion = useMemo(() => ({
    watch: new MotionWatch(), controller: new AdaptiveScale(quality),
    model: useStore.getState().model, timer: 0, frame: 0,
  }), [gl, quality, preview]);
  useFrame(({ camera }) => {
    const share = MOVING_SCALE[quality];
    if (preview === 'full') {
      setRenderScale(gl, 1);
      return;
    }
    camera.updateMatrixWorld();
    const now = performance.now();
    const model = useStore.getState().model;
    const moving = motion.watch.moving(camera, now, adaptive && model !== motion.model);
    motion.model = model;
    window.clearTimeout(motion.timer);
    if (!moving) {
      motion.controller.rest();
      setRenderScale(gl, 1);
      return;
    }
    setRenderScale(gl, adaptive ? motion.controller.scale : share, adaptive);
    // A demand canvas may go idle after this frame. Sample the next browser
    // tick independently of how soon the next pointer event arrives.
    if (adaptive && !motion.frame) {
      motion.frame = requestAnimationFrame(() => {
        motion.frame = 0;
        if (!document.hidden && renderScaleOf(gl) < 1) motion.controller.sample(performance.now() - now);
      });
    }
    motion.timer = window.setTimeout(invalidate, SETTLE_MS + 10);
  }, -0.5);
  useEffect(
    () => () => {
      window.clearTimeout(motion.timer);
      cancelAnimationFrame(motion.frame);
      setRenderScale(gl, 1);
    },
    [gl, motion],
  );
};
