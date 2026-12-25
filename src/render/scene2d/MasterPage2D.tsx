/**
 * Master-layout page guide: the paper page outline and the template's
 * printable-margin guide (`SpaceMaster.margins`, 10 mm a side when unset)
 * drawn in the plan, visible only when the active Space is a master layout.
 * The master's canvas IS the page at 1:1: model-mm equals paper-mm, with the
 * page's bottom-left at the world origin, so the outline shows exactly what
 * the layouts using this master will print. Sits just above the grid, below
 * geometry, and takes no pointer events (the `RevolveAxis2D` pattern). Both
 * rectangles are snap sources too (`masterPageSnapEdges`, planSnap.tsx).
 */

import { useMemo } from 'react';
import * as THREE from 'three';
import { useStore } from '@state/store';
import { masterPageRects, type PageRect } from '@core/index';

const PAGE_COLOR = '#0284c7';
const MARGIN_COLOR = '#94a3b8';

/** Closed-rectangle line-segment positions at z=0. */
export const rectSegments = (r: PageRect): number[] => [
  r.x0, r.y0, 0, r.x1, r.y0, 0,
  r.x1, r.y0, 0, r.x1, r.y1, 0,
  r.x1, r.y1, 0, r.x0, r.y1, 0,
  r.x0, r.y1, 0, r.x0, r.y0, 0,
];

const rectGeometry = (r: PageRect): THREE.BufferGeometry => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(rectSegments(r), 3));
  return g;
};

export const MasterPage2D = () => {
  const master = useStore((s) => s.spaces[s.activeSpaceId]?.master ?? null);

  const geoms = useMemo(() => {
    const rects = masterPageRects(master);
    if (!rects) return null;
    return { page: rectGeometry(rects.page), margin: rectGeometry(rects.margin) };
  }, [master]);

  if (!geoms) return null;
  return (
    <group position={[0, 0, -0.05]}>
      <lineSegments geometry={geoms.page}>
        <lineBasicMaterial color={PAGE_COLOR} transparent opacity={0.8} />
      </lineSegments>
      <lineSegments geometry={geoms.margin}>
        <lineBasicMaterial color={MARGIN_COLOR} transparent opacity={0.4} />
      </lineSegments>
    </group>
  );
};
