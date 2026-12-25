/**
 * 3D lofted bodies (the loft verb). Mirrors `Sweeps3D` / `Revolves3D`: turns
 * the core's `loftMeshes(model)` (a ruled skin through stacked sections) into
 * styled solids through the shared `SolidMesh` (3D view style, selection
 * highlight, click pick; G34). Top-level solids; a loft in a boolean op is
 * drawn by `BooleanSolids3D`.
 */

import { useMemo } from 'react';
import { loftMeshes, resolveLook, isBooleanTarget, isOperator, isRenoHidden, isLayerHidden, renoStyle, statusOf, type ResolvedTexture, type SurfaceExtras } from '@core/index';
import { useStore } from '@state/store';
import { useStyle3d } from '../useStyle3d';
import { useHiddenLayerIds3d, useRenoContext3d } from '../usePane3dView';
import { SolidMesh, type SolidBody } from './SolidMesh';
import { useBodyLease, useReleaseRetired } from './useBodyLease';

export const Lofts3D = () => {
  const model = useStore((s) => s.model);
  const selectedId = useStore((s) => (s.selection?.kind === 'loft' ? s.selection.id : null));
  const focusActive = useStore((s) => s.objectMemberFocus !== null);
  const commitPick3d = useStore((s) => s.commitPick3d);
  const hiddenLayerIds = useHiddenLayerIds3d();
  const reno = useRenoContext3d();
  const { smoothAngle } = useStyle3d();
  const lease = useBodyLease();

  const items = useMemo(() => {
    const out: { id: string; body: SolidBody; color: string; renoTint?: string; metalness: number; roughness: number; opacity: number; texture: ResolvedTexture | null; surface?: SurfaceExtras }[] = [];
    lease.begin();
    for (const [id, data] of Object.entries(loftMeshes(model))) {
      const loft = model.lofts[id];
      if (!loft || isBooleanTarget(model, id) || isOperator(model, id)) continue;
      if (isRenoHidden(loft, reno) || isLayerHidden(loft.layerId, hiddenLayerIds)) continue;
      const look = resolveLook(model, loft.materialId);
      out.push({
        id,
        body: lease.get(data, smoothAngle),
        color: look.color,
        renoTint: renoStyle(statusOf(loft), reno)?.materialColor,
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
          onPick={(shift, x, y) => commitPick3d({ kind: 'loft', id }, shift, x, y)}
        />
      ))}
    </>
  );
};
