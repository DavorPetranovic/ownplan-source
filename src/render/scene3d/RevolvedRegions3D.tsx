/**
 * 3D interpretation of a **revolve Space**: every drawn Region (extrusion record)
 * is rendered as its outer profile revolved around the vertical world axis at
 * x = 0 — plan x reads as radius, plan y as height — using the Space's sweep
 * angle. Mounted by Viewport3D *instead of* `Extrusions3D` when the active Space
 * has the `revolve` flag; mirrors `Revolves3D`'s mesh/material/filter shape.
 * Straddling or degenerate regions simply don't produce a body (same policy as
 * degenerate solids elsewhere). Holes are ignored in v1 (outer ring only).
 */

import { useMemo } from 'react';
import {
  revolveUprightOutline,
  profileRing,
  resolveLook,
  type ResolvedTexture,
  type SurfaceExtras,
  isBooleanTarget,
  isOperator,
  isRenoHidden,
  isLayerHidden,
  renoStyle,
  statusOf,
  variableFor,
  ringAtRadius,
} from '@core/index';
import { useStore } from '@state/store';
import { useStyle3d } from '../useStyle3d';
import { useHiddenLayerIds3d, useRenoContext3d } from '../usePane3dView';
import { SolidMesh, type SolidBody } from './SolidMesh';
import { useBodyLease, useReleaseRetired } from './useBodyLease';

const AXIS_ORIGIN: [number, number] = [0, 0];
const AXIS_DIR: [number, number] = [0, 1];

export const RevolvedRegions3D = () => {
  const model = useStore((s) => s.model);
  const hiddenLayerIds = useHiddenLayerIds3d();
  const revolve = useStore((s) => s.spaces[s.activeSpaceId]?.revolve);
  const reno = useRenoContext3d();
  // Crease threshold rebuilds the bodies; other style prefs live in SolidMesh.
  const { smoothAngle: smoothAngle3d } = useStyle3d();
  const lease = useBodyLease();

  const sweep = ((Math.max(1, Math.min(360, revolve?.sweepAngleDeg ?? 360)) * Math.PI) / 180) || 2 * Math.PI;

  const bodies = useMemo(() => {
    const out: { id: string; body: SolidBody; color: string; renoTint?: string; metalness: number; roughness: number; opacity: number; texture: ResolvedTexture | null; surface?: SurfaceExtras }[] = [];
    lease.begin();
    for (const ex of Object.values(model.extrusions)) {
      if (isBooleanTarget(model, ex.id) || isOperator(model, ex.id)) continue;
      if (isRenoHidden(ex, reno)) continue;
      if (isLayerHidden(ex.layerId, hiddenLayerIds)) continue;
      // A bound Radius variable (model-scoped, v48 — authored right in this
      // editor) drives the revolved preview — the same value carries onto the
      // placed solid, so the editor shows exactly what placement will produce.
      const authored = profileRing(model, ex.outerProfileId);
      const radiusVar = variableFor(model.variables, 'regionRadius', ex.id);
      const ring = radiusVar ? ringAtRadius(authored, AXIS_ORIGIN, AXIS_DIR, radiusVar.value) : authored;
      const mesh = revolveUprightOutline(ring, AXIS_ORIGIN, AXIS_DIR, sweep, 0);
      if (!mesh) continue; // straddles the axis / degenerate — no body
      const look = resolveLook(model, ex.materialId);
      const renoTint = renoStyle(statusOf(ex), reno)?.materialColor;
      out.push({
        id: ex.id,
        body: lease.get(mesh, smoothAngle3d),
        color: look.color,
        renoTint,
        metalness: look.metalness,
        roughness: look.roughness,
        opacity: look.opacity,
        texture: look.texture,
        surface: look.surface,
      });
    }
    lease.end();
    return out;
  }, [model, sweep, reno, hiddenLayerIds, smoothAngle3d, lease]);
  useReleaseRetired(lease, bodies);

  return (
    <>
      {bodies.map(({ id, body, color, renoTint, metalness, roughness, opacity, texture, surface }) => (
        <SolidMesh key={id} body={body} color={color} renoTint={renoTint} metalness={metalness} roughness={roughness} opacity={opacity} texture={texture} surface={surface} />
      ))}
    </>
  );
};
