/**
 * 3D swept bodies (the sweep verb). Mirrors `Revolves3D`: turns the core's
 * `sweepMeshes(model)` (each cross-section swept along its rail) into styled
 * solids through the shared `SolidMesh`, so a sweep honours the 3D view style
 * (face style, edges on/off + width, crease angle), highlights when selected
 * and picks on a click (G34). Top-level solids; a sweep in a boolean op is
 * drawn by `BooleanSolids3D`.
 */

import { useMemo } from 'react';
import { sweepMeshes, resolveLook, isBooleanTarget, isOperator, isRenoHidden, isLayerHidden, renoStyle, statusOf, type ResolvedTexture, type SurfaceExtras } from '@core/index';
import { useStore } from '@state/store';
import { useStyle3d } from '../useStyle3d';
import { useHiddenLayerIds3d, useRenoContext3d } from '../usePane3dView';
import { SolidMesh, type SolidBody } from './SolidMesh';
import { useBodyLease, useReleaseRetired } from './useBodyLease';

export const Sweeps3D = () => {
  const model = useStore((s) => s.model);
  const selectedId = useStore((s) => (s.selection?.kind === 'sweep' ? s.selection.id : null));
  const focusActive = useStore((s) => s.objectMemberFocus !== null);
  const commitPick3d = useStore((s) => s.commitPick3d);
  const hiddenLayerIds = useHiddenLayerIds3d();
  const reno = useRenoContext3d();
  const { smoothAngle } = useStyle3d();
  const lease = useBodyLease();

  const items = useMemo(() => {
    const out: { id: string; body: SolidBody; color: string; renoTint?: string; metalness: number; roughness: number; opacity: number; texture: ResolvedTexture | null; surface?: SurfaceExtras }[] = [];
    lease.begin();
    for (const [id, data] of Object.entries(sweepMeshes(model))) {
      const sweep = model.sweeps[id];
      if (!sweep || isBooleanTarget(model, id) || isOperator(model, id)) continue;
      if (isRenoHidden(sweep, reno) || isLayerHidden(sweep.layerId, hiddenLayerIds)) continue;
      const look = resolveLook(model, sweep.materialId);
      out.push({
        id,
        body: lease.get(data, smoothAngle),
        color: look.color,
        renoTint: renoStyle(statusOf(sweep), reno)?.materialColor,
        metalness: look.metalness,
        roughness: look.roughness,
        opacity: look.opacity,
        texture: look.texture,
        surface: look.surface,
      });
    }
    lease.end();
    return out;
  }, [model, reno, hiddenLayerIds, smoothAngle, lease]);
  useReleaseRetired(lease, items);

  return (
    <>
      {items.map(({ id, body, color, renoTint, metalness, roughness, opacity, texture, surface }) => (
        <SolidMesh
          key={id}
          body={body}
          color={color}
          renoTint={renoTint}
          metalness={metalness}
          roughness={roughness}
          opacity={opacity}
          texture={texture}
          surface={surface}
          selected={id === selectedId}
          ghost={focusActive}
          batch
          onPick={(shift, x, y) => commitPick3d({ kind: 'sweep', id }, shift, x, y)}
        />
      ))}
    </>
  );
};
