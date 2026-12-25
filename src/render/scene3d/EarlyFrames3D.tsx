/** Draws the model in plain daylight (earlyPicture.ts) while the code that draws the realistic picture is on its way. */
import { useEffect, useLayoutEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { setPreparing } from '@state/preparing';
import { useSunLight } from '@state/sunLight';
import { EarlyPicture } from './earlyPicture';
import { programGateOf } from './programGate';

export const EarlyFrames3D = () => {
  const gl = useThree((s) => s.gl);
  const early = useMemo(() => new EarlyPicture(), []);
  useEffect(() => () => early.dispose(), [early]);
  const gate = programGateOf(gl);
  useLayoutEffect(() => {
    setPreparing(gl, true);
    // Unless what it stood in for goes on from here (firstFrames.ts).
    return () => void setTimeout(() => gate?.tells || setPreparing(gl, false));
  }, [gl, gate]);
  useFrame(({ scene, camera }) => {
    scene.updateMatrixWorld();
    if (gate) early.draw(gl, scene, camera, useSunLight.getState());
    else gl.render(scene, camera);
  }, 1);
  return null;
};
