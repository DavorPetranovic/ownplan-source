/**
 * Fewer pixels during interaction in views without screen effects. At rest the canvas is drawn as it always is.
 *
 * Takes over the frame at useFrame priority 1, so the gizmo's Hud has to draw
 * at 2 while this is mounted.
 */
import { useEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type { Quality3D } from '@state/realLight';
import type { PreviewMode } from './adaptiveScale';
import { createMovingPicture } from './movingPicture';
import { renderScaleOf } from './renderScale';
import { useMovingScale } from './useMovingScale';

export const MovingPicture3D = ({ quality, preview }: { quality: Quality3D; preview: PreviewMode }) => {
  const gl = useThree((s) => s.gl);
  const picture = useMemo(() => createMovingPicture(gl), [gl]);
  useEffect(() => () => picture.dispose(), [picture]);
  useMovingScale(quality, preview);
  useFrame(({ scene, camera }) => {
    gl.autoClear = true;
    if (renderScaleOf(gl) < 1) picture.render(scene, camera);
    else gl.render(scene, camera);
  }, 1);
  return null;
};
