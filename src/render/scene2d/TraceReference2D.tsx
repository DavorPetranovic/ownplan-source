/**
 * Draws another Space as a single-colour underlay beneath the active Space, so it
 * can be traced / coordinated against (e.g. a survey shown under the working
 * model). The referenced Space is overlaid at a shared origin (1:1) so coordinates
 * and snapping line up directly.
 *
 * Three layers are drawn:
 *  - the referenced model's edges, merged into one BufferGeometry (single draw
 *    call), forced to the trace colour;
 *  - the referenced Space's own DXF underlays, via the shared {@link DxfUnderlay}
 *    in inert/colour-override mode — so their placement, rotation, scale, crop,
 *    and hidden DXF layers reproduce exactly as in the host Space;
 *  - the referenced Space's image underlays ({@link ImageUnderlay}), as the
 *    actual raster — pixels can't be tinted into wireframe linework, so the
 *    trace colour doesn't apply; they sit BEHIND the trace line work so traced
 *    edges stay readable over a photo.
 *
 * The referenced Space's layer visibility carries through via `visibleWorldEdges`
 * (hidden layers stay hidden). The underlay never claims pointer events.
 */

import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { type SceneModel, drawsAsVector, visibleWorldEdges } from '@core/index';
import { useStore } from '@state/store';
import { DxfUnderlay } from './References2D';
import { ImageUnderlay } from './Images2D';
import { activeTraceModelOf, activeTraceOf } from '@state/workingCopy';

const Z = -0.85; // behind DXF underlays (z=-0.8), above the marquee back-plane (z=-1)
const Z_IMAGE = -0.88; // traced images: behind the trace line work above

/** Merge every visible edge of `model` (world coords) into one line-segment geometry. */
const buildWireframe = (
  model: SceneModel,
  hiddenLayerIds: Record<string, boolean>,
): THREE.BufferGeometry | null => {
  const edges = visibleWorldEdges(model, hiddenLayerIds);
  if (edges.length === 0) return null;
  const positions = new Float32Array(edges.length * 6);
  let i = 0;
  for (const e of edges) {
    positions[i++] = e.start[0];
    positions[i++] = e.start[1];
    positions[i++] = 0;
    positions[i++] = e.end[0];
    positions[i++] = e.end[1];
    positions[i++] = 0;
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return geom;
};

export const TraceReference2D = () => {
  // The canvas's trace (a view setting since v72): drawing, colour, on/off.
  const traceRef = useStore(activeTraceOf);
  // The traced drawing's parked model (null when none / missing / off).
  const refModel = useStore(activeTraceModelOf);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);

  const geom = useMemo(
    () => (refModel ? buildWireframe(refModel, hiddenLayerIds) : null),
    [refModel, hiddenLayerIds],
  );
  useEffect(() => () => geom?.dispose(), [geom]);

  if (!traceRef?.enabled || !refModel) return null;

  const dxfRefs = Object.values(refModel.references).filter(drawsAsVector);
  const imageRefs = Object.values(refModel.references).filter((r) => r.kind === 'image' && r.image);

  return (
    <>
      {geom && (
        <lineSegments geometry={geom} position={[0, 0, Z]} renderOrder={-3} frustumCulled={false}>
          <lineBasicMaterial color={traceRef.color} transparent opacity={0.9} depthTest={false} depthWrite={false} />
        </lineSegments>
      )}
      {dxfRefs.map((r) => (
        <DxfUnderlay key={r.id} reference={r} colorOverride={traceRef.color} z={Z} interactive={false} />
      ))}
      {imageRefs.map((r) => (
        <ImageUnderlay key={r.id} reference={r} z={Z_IMAGE} renderOrder={-4} />
      ))}
    </>
  );
};
