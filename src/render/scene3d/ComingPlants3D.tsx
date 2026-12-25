/**
 * Plants whose pictures are still loading: one pale shape for all of them, with
 * no shade and no shadow, that comes up slowly. Plants that are there in a
 * moment never show it.
 */
import { useEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { mergeBodies, plantPieces } from '../vegetation/bodies';
import { scatterBodies, scatterOf, type ShownPlanting } from '../vegetation/usePlanting';

/** Nothing shows before this, ms, and all of it after `RISE_MS` more. */
const WAIT_MS = 350;
const RISE_MS = 900;
const OPACITY = 0.3;
const COLOR = '#a9b5a2';

/** Share of the full strength `ms` after the wait began. */
export const comingStrength = (ms: number): number => {
  const t = Math.min(1, Math.max(0, (ms - WAIT_MS) / RISE_MS));
  return t * t * (3 - 2 * t);
};

const DATA = { ssr: 'skip', noExtents: true, shadowLoose: true };
const noRaycast = (): void => {};

/** `only`: the species still on their way; null = all of them. */
export const ComingPlants3D = ({ shown, only }: { shown: ShownPlanting; only: ReadonlySet<string> | null }) => {
  const invalidate = useThree((s) => s.invalidate);
  const geometry = useMemo(() => {
    const plain = [...shown.plants.filter((p) => p.tint === undefined), ...scatterBodies(scatterOf(shown))];
    const g = mergeBodies(plantPieces(plain.filter(({ plant }) => !only || only.has(plant.speciesId)))).geometry;
    g.deleteAttribute('color');
    g.deleteAttribute('normal');
    return g;
  }, [shown, only]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  // The nearest faces alone: shapes one behind the other would add up to a solid.
  const [nearest, pale] = useMemo(
    () => [
      Object.assign(new THREE.MeshBasicMaterial({ colorWrite: false, transparent: true, side: THREE.DoubleSide }), { userData: { before: true } }),
      new THREE.MeshBasicMaterial({ color: COLOR, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }),
    ],
    [],
  );
  useEffect(
    () => () => {
      nearest.dispose();
      pale.dispose();
    },
    [nearest, pale],
  );
  const since = useMemo(() => performance.now(), []);
  useFrame(() => {
    const strength = comingStrength(performance.now() - since);
    pale.opacity = OPACITY * strength;
    if (strength < 1) invalidate();
  });
  if (!geometry.getAttribute('position').count) return null;
  return (
    <>
      <mesh geometry={geometry} material={nearest} raycast={noRaycast} userData={DATA} renderOrder={1001} />
      <mesh geometry={geometry} material={pale} raycast={noRaycast} userData={DATA} renderOrder={1002} />
    </>
  );
};
