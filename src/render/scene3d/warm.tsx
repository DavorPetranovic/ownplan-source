/** A hidden 3D canvas that only has its programs compiled (render/WarmView3D.tsx). */
import { createContext, useContext, useEffect, useLayoutEffect, type ReactNode } from 'react';
import { useThree } from '@react-three/fiber';
import type { ViewCamera3D } from '@core/index';
import { lightUnderway } from './lightUnderway';
import { programGateOf } from './programGate';

const Warm = createContext(false);

/** Whether this canvas is the hidden one. */
export const useWarm = (): boolean => useContext(Warm);

export interface WarmCanvas {
  camera: ViewCamera3D;
  /** The picture, with the light of its rooms, is complete and nothing is being compiled any more, or this browser cannot compile aside. */
  onDone: () => void;
}

export const WarmCanvas3D = ({ camera: from, onDone, children }: WarmCanvas & { children: ReactNode }) => {
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera);
  const able = gl.extensions.has('KHR_parallel_shader_compile');
  useLayoutEffect(() => {
    camera.position.set(...from.position);
    camera.lookAt(...from.target);
    camera.updateMatrixWorld();
  }, [camera, from]);
  useEffect(() => {
    if (!able) return onDone();
    const gate = programGateOf(gl);
    gate?.leaveWhenReady();
    return gate?.afterSettled(onDone, () => lightUnderway.size === 0);
    // Once for the canvas.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [able, gl]);
  return able ? <Warm.Provider value>{children}</Warm.Provider> : null;
};
