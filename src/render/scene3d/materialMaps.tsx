/**
 * The textures of the model's materials, per 3D tile (material textures, v116).
 *
 * One pass per tile leases the image of every material that has a texture
 * from the shared texture store into the tile's {@link MaterialMaps} set
 * (materialMapSet.ts). A solid reads its texture with {@link useDrawnMaps},
 * which re-renders only the solids whose own texture arrived or changed (a
 * level made, a mapping edited). Until an image's first level is made the
 * solid draws its flat colour.
 */
import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { useThree } from '@react-three/fiber';
import { useStore } from '@state/store';
import { MaterialMaps, materialMapSources } from './materialMapSet';
import { MaterialMapsContext } from './materialMapsContext';
import { useTextureLease } from './useTextureLease';

export { useDrawnMaps } from './materialMapsContext';

const MaterialMapsPass = ({ maps }: { maps: MaterialMaps }) => {
  const materials = useStore((s) => s.model.materials);
  const textures = useStore((s) => s.model.textures);
  const { lease, texTick } = useTextureLease();
  const sources = useMemo(
    () => materialMapSources({ materials, textures }, lease),
    // `texTick` re-runs the pass when a level this tile should draw changed or arrived.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [materials, textures, lease, texTick],
  );
  const invalidate = useThree((s) => s.invalidate);
  useLayoutEffect(() => {
    // A mapping edit rewrites a texture's matrix in place: no solid re-renders, so ask for the frame.
    if (maps.commit(sources)) invalidate();
  }, [maps, sources, invalidate]);
  return null;
};

/** Holds the tile's material textures for the solids below it. Mount under the tile's Canvas. */
export const MaterialMapsProvider = ({ children }: { children: ReactNode }) => {
  const [maps] = useState(() => new MaterialMaps());
  useEffect(() => () => maps.dispose(), [maps]);
  return (
    <MaterialMapsContext.Provider value={maps}>
      <MaterialMapsPass maps={maps} />
      {children}
    </MaterialMapsContext.Provider>
  );
};
