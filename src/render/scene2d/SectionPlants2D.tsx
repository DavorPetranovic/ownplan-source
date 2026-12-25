/**
 * Plants and planting areas on the section canvas: the light outlines of
 * core/view/sectionPlants.ts, whose hidden parts core has already taken out.
 * The sheet and the files print the same lines.
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { Line } from '@react-three/drei';
import { PLANT_REMOVED_DASH, modelDash, type SceneModel, type SectionPlantLines } from '@core/index';

interface Props {
  plants: readonly SectionPlantLines[];
  lineTypes: SceneModel['lineTypes'];
  /** Drawing scale, for the dashes. */
  scale: number;
  z: number;
}

export const SectionPlants2D = ({ plants, lineTypes, scale, z }: Props) => {
  const sets = useMemo(() => {
    const byLook = new Map<string, { color: string; dash: ReturnType<typeof modelDash> | null; points: [number, number, number][] }>();
    for (const { color, lineTypeId, dashed, segments } of plants) {
      const key = `${color}|${lineTypeId ?? (dashed ? '-' : '')}`;
      let set = byLook.get(key);
      if (!set) {
        const lt = lineTypeId ? lineTypes[lineTypeId] : undefined;
        const dash = lt ? modelDash(lt, scale) : dashed ? { dashed: true, dashSize: PLANT_REMOVED_DASH[0] * scale, gapSize: PLANT_REMOVED_DASH[1] * scale } : null;
        byLook.set(key, (set = { color, dash: dash?.dashed ? dash : null, points: [] }));
      }
      for (const [a, b] of segments) set.points.push([a[0], a[1], z], [b[0], b[1], z]);
    }
    return [...byLook].map(([key, set]) => ({
      key,
      ...set,
      geometry: set.dash ? null : new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(set.points.flat()), 3)),
    }));
  }, [plants, lineTypes, scale, z]);
  useEffect(() => () => sets.forEach((s) => s.geometry?.dispose()), [sets]);

  return (
    <>
      {sets.map(({ key, color, dash, points, geometry }) =>
        geometry ? (
          <lineSegments key={key} geometry={geometry} frustumCulled={false}>
            <lineBasicMaterial color={color} />
          </lineSegments>
        ) : (
          <Line key={key} points={points} segments color={color} lineWidth={1} {...dash} />
        ),
      )}
    </>
  );
};
