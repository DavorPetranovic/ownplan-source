/**
 * Revolve-space axis guide: a vertical line at x = 0 drawn in the plan, visible
 * only when the active Space is a revolve editor. Everything drawn to its right
 * (x = radius, y = height) revolves around this line — the guide makes the
 * axis semantics visible while sketching. Sits just above the grid, below
 * geometry, and takes no pointer events (it's not snappable model geometry;
 * the origin/edge snap already covers x = 0 via the project origin).
 */

import { useMemo } from 'react';
import * as THREE from 'three';
import { useStore } from '@state/store';

const EXTENT = 100000; // generous half-length in mm — reads as "infinite" at plan zooms
const AXIS_COLOR = '#ef4444';

export const RevolveAxis2D = () => {
  const isRevolveSpace = useStore((s) => !!s.spaces[s.activeSpaceId]?.revolve);

  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, -EXTENT, 0, 0, EXTENT, 0], 3));
    return g;
  }, []);

  if (!isRevolveSpace) return null;
  return (
    <lineSegments geometry={geometry} position={[0, 0, -0.05]}>
      <lineBasicMaterial color={AXIS_COLOR} transparent opacity={0.55} />
    </lineSegments>
  );
};
