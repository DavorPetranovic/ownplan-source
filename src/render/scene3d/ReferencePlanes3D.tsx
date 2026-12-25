/**
 * Reference planes in 3D (v57, stage 3). In an object editor, each datum
 * ({@link ReferencePlane}) is shown as a translucent pink quad in the 3D preview,
 * so the cross-view nature of a datum is visible: a Z-normal datum is a horizontal
 * slab at its height, an X/Y-normal datum a vertical slab at its face position.
 * The quad is sized to the object's plan + height extent (with padding) and takes
 * no pointer events (it never blocks selecting the solids behind it). Read-only —
 * datums are authored from the panel / the elevation.
 */
import { useMemo } from 'react';
import * as THREE from 'three';
import { datumExtents, resolvedPlaneOffset } from '@core/index';
import { useStore } from '@state/store';

const DATUM_COLOR = '#ff3ea5';
/** A datum quad is a helper, no face of the model: the Free form plane pick skips it. */
const HELPER = { freeformOverlay: true };

export const ReferencePlanes3D = () => {
  const model = useStore((s) => s.model);
  const isObjectSpace = useStore((s) => !!s.spaces[s.activeSpaceId]?.object);
  const selectedPlaneId = useStore((s) => s.selectedPlaneId);

  const planes = useMemo(() => {
    if (!isObjectSpace) return [];
    const list = Object.values(model.referencePlanes ?? {});
    if (list.length === 0) return [];

    // The shared datum box (core `datumExtents`): the 2D views draw the same quads.
    const ext = datumExtents(model);
    const cx = (ext.x[0] + ext.x[1]) / 2;
    const cy = (ext.y[0] + ext.y[1]) / 2;
    const cz = (ext.z[0] + ext.z[1]) / 2;
    const w = ext.x[1] - ext.x[0];
    const d = ext.y[1] - ext.y[0];
    const h = ext.z[1] - ext.z[0];

    type Quad = {
      id: string;
      position: [number, number, number];
      rotation: [number, number, number];
      size: [number, number];
    };
    return list.map((p): Quad => {
      const at = resolvedPlaneOffset(model, p);
      // planeGeometry's default normal is +Z; rotate to face +X / +Y as needed.
      if (p.normal === 'z') {
        return { id: p.id, position: [cx, cy, at], rotation: [0, 0, 0], size: [w, d] };
      }
      if (p.normal === 'x') {
        return { id: p.id, position: [at, cy, cz], rotation: [0, Math.PI / 2, 0], size: [h, d] };
      }
      return { id: p.id, position: [cx, at, cz], rotation: [Math.PI / 2, 0, 0], size: [w, h] };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, isObjectSpace]);

  if (planes.length === 0) return null;
  return (
    <>
      {planes.map((p) => (
        <mesh key={p.id} position={p.position} rotation={p.rotation} raycast={() => null} userData={HELPER}>
          <planeGeometry args={p.size} />
          <meshBasicMaterial
            color={DATUM_COLOR}
            transparent
            opacity={p.id === selectedPlaneId ? 0.26 : 0.1}
            side={THREE.DoubleSide}
            depthWrite={false}
          />
        </mesh>
      ))}
    </>
  );
};
