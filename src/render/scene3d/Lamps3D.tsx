/**
 * Lamps in 3D (v126) as their small bodies. In a plain view they always stand
 * there, quiet; under realistic light their light shows them (`lampLight.ts`),
 * and the body draws only while the lamp is selected. A click on the place of
 * the body selects the lamp in both.
 */
import { memo, useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import { isLayerHidden, isRenoHidden, lampBody, lampZ, renoStyle, statusOf, type Lamp } from '@core/index';
import { useStore, isMultiSelected } from '@state/store';
import { COLORS } from '../edgeStyle';
import { useHiddenLayerIds3d, useRenoContext3d } from '../usePane3dView';
import { useLight3d } from './Light3D';
import { solidClick3d } from './solidClick3d';
import { useLazyPick3d } from './usePick3d';

/** The lamps this view shows: their layer and the renovation filter let them. */
export const useShownLamps = (): Lamp[] => {
  const lamps = useStore((s) => s.model.lamps);
  const hidden = useHiddenLayerIds3d();
  const reno = useRenoContext3d();
  return useMemo(() => Object.values(lamps ?? {}).filter((l) => !isLayerHidden(l.layerId, hidden) && !isRenoHidden(l, reno)), [lamps, hidden, reno]);
};

/** Neither a part of the model that casts or frames a view, nor one that mirrors show. */
const BODY_DATA = { notModel: true, noExtents: true, mirror: 'skip' };
const ON = '#f3dfae';
const OFF = '#b8bcc4';

const Body = memo(function Body({ lamp, z, quiet, tint }: { lamp: Lamp; z: number; quiet: boolean; tint?: string }) {
  const scene = useThree((s) => s.scene);
  const selected = useStore((s) => (s.selection?.kind === 'lamp' && s.selection.id === lamp.id) || isMultiSelected(s.multiSelection, 'lamp', lamp.id));
  const pick = useLazyPick3d('lamp', lamp.id);
  const geometry = useMemo(() => {
    const body = lampBody(lamp, z);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(body.positions, 3));
    g.setIndex(new THREE.BufferAttribute(body.indices, 1));
    g.computeVertexNormals();
    return g;
  }, [lamp, z]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const onClick = (e: ThreeEvent<MouseEvent>): void => {
    const candidate = pick();
    if (!candidate) return;
    solidClick3d(e, () => scene, (shiftKey, x, y) => useStore.getState().commitPick3d(candidate, shiftKey, x, y));
  };
  return (
    <mesh geometry={geometry} visible={selected || !quiet} onClick={onClick} userData={BODY_DATA}>
      <meshBasicMaterial color={selected ? COLORS.selected : tint ?? (lamp.off ? OFF : ON)} toneMapped={false} fog={false} />
    </mesh>
  );
});

export const Lamps3D = () => {
  const shown = useShownLamps();
  const levels = useStore((s) => s.model.levels);
  const reno = useRenoContext3d();
  const real = useLight3d().on;
  return (
    <>
      {shown.map((l) => (
        <Body key={l.id} lamp={l} z={lampZ({ levels }, l)} quiet={real} tint={renoStyle(statusOf(l), reno)?.materialColor} />
      ))}
    </>
  );
};
