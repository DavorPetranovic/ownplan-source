/**
 * 3D wall bodies. Mirrors `Extrusions3D` / `Terrain3D`: it turns the core's
 * renderer-agnostic wall meshes (each wall's band outline extruded from its
 * level's elevation up by its height) into Three.js geometry. Walls are
 * world-coordinate (top-level only for now), so no group transform is involved.
 *
 * Each wall is its own mesh, so its crease outline would draw the rim of every
 * end face; at a seam with a same-look neighbour (same material and pen) those
 * edges are left off where the two walls meet flush (`dropSeamEdges3d`).
 *
 * Incremental scale stage 7: the bodies come from the per-element derive and
 * the shared body store (`wallItems3d`, drawItems3d.ts), so a commit re-meshes
 * only the walls whose inputs changed, and the walls the batcher draws in full
 * are registered through `useBatchSync` instead of mounting a SolidMesh each.
 */

import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { onBooleanEngineReady, pickCandidate3d } from '@core/index';
import { useStore } from '@state/store';
import { useStyle3d } from '../useStyle3d';
import { useHiddenLayerIds3d, useRenoContext3d } from '../usePane3dView';
import { SolidMesh } from './SolidMesh';
import { newWallDerive, wallItems3d } from './drawItems3d';
import { useBatchSync } from './useBatchSync';
import { usePick3dContext } from './usePick3d';

export const Walls3D = () => {
  const model = useStore((s) => s.model);
  // Selection and the pick context are read outside the geometry memo, so a
  // click never re-tessellates (stage 1, decision 6: walls select in 3D).
  const selectedWallId = useStore((s) => s.selectedWallId);
  const multiSelection = useStore((s) => s.multiSelection);
  const pickCtx = usePick3dContext();
  const hiddenLayerIds = useHiddenLayerIds3d();
  // Renovation filter applies to the whole-model 3D preview unconditionally.
  const reno = useRenoContext3d();
  // Crease threshold rebuilds the bodies; other style prefs are material-only.
  const style = useStyle3d();
  const smoothAngle3d = style.smoothAngle;
  // A plain wall next to a cut one reads the cut body (seam rule), which
  // arrives when the boolean engine has loaded.
  const [engineTick, setEngineTick] = useState(0);
  const [derive] = useState(() => newWallDerive());
  useEffect(() => onBooleanEngineReady(() => setEngineTick((t) => t + 1)), []);
  useEffect(() => {
    derive.lease.attach();
    return () => derive.lease.dispose();
  }, [derive]);

  const items = useMemo(
    () => wallItems3d(model, { reno, hiddenLayerIds, smoothAngle: smoothAngle3d }, derive),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [model, reno, hiddenLayerIds, smoothAngle3d, engineTick, derive],
  );
  // Dispose the bodies the store retired only once this rebuild has committed,
  // so no frame draws a geometry that is already disposed.
  useLayoutEffect(() => derive.lease.releaseRetired(), [items, derive]);

  const marked = useMemo(
    () =>
      items.map((it) => {
        const selected = it.id === selectedWallId || multiSelection.some((r) => r.kind === 'wall' && r.id === it.id);
        return { ...it, selected, pick: pickCandidate3d(model, { kind: 'wall', id: it.id }, pickCtx) };
      }),
    // The model is read for the pick rules only; `items` follows it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, selectedWallId, multiSelection, pickCtx],
  );

  const own = useBatchSync('walls', marked, style);
  return (
    <>
      {own.map((it) => (
        <SolidMesh
          key={it.key}
          body={it.body}
          color={it.color}
          renoTint={it.renoTint}
          metalness={it.metalness}
          roughness={it.roughness}
          texture={it.texture}
          surface={it.surface}
          opacity={it.opacity}
          selected={it.selected}
          pick={it.pick}
          batch
        />
      ))}
    </>
  );
};
