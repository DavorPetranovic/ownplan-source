/** The mirrors of one 3D canvas, loaded by GlassMirrors3D once they are switched on. */
import { useEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { MIRROR_QUALITY, MirrorStage } from './mirrorStage';

const GlassMirrorStage3D = ({ quality }: { quality: keyof typeof MIRROR_QUALITY }) => {
  const scene = useThree((s) => s.scene);
  const get = useThree((s) => s.get);
  const invalidate = useThree((s) => s.invalidate);
  const holder = useMemo(() => ({ stage: null as MirrorStage | null }), []);

  useEffect(() => {
    // Asked after this frame: R3F counts a request made while it draws as served.
    const stage = new MirrorStage(scene, () => get().camera, () => queueMicrotask(() => invalidate()), MIRROR_QUALITY.high);
    holder.stage = stage;
    const w = window as unknown as Record<string, unknown>;
    if (import.meta.env.DEV) w.__caddMirrors = stage;
    invalidate();
    return () => {
      holder.stage = null;
      stage.dispose();
      if (w.__caddMirrors === stage) delete w.__caddMirrors;
      invalidate();
    };
  }, [scene, get, invalidate, holder]);

  useEffect(() => {
    if (!holder.stage) return;
    holder.stage.quality = MIRROR_QUALITY[quality];
    invalidate();
  }, [holder, quality, invalidate]);

  useFrame(() => holder.stage?.nextFrame());
  return null;
};

export default GlassMirrorStage3D;
