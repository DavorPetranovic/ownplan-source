/**
 * 3D revolve bodies (the lathe verb). Turns the core's renderer-agnostic
 * per-section meshes (`revolveSectionMeshes(model, revolve)`) into Three.js
 * geometry — one styled solid per section so a multi-section revolve can carry a
 * different material per section, and (like `Walls3D` / `Extrusions3D`) each
 * section honours the 3D view style: face style, edge on/off + width, crease
 * smooth angle. It renders through the shared `SolidMesh`, so toggling edges in
 * the 3D view settings now draws revolve outlines just like prisms and walls.
 *
 * Placement follows `revolvePlacements` (the `solidPlacements` analogue): every
 * ungrouped revolve is drawn once at identity, and every revolve **member once per
 * instance** that places it — under that instance's plan transform and shifted to
 * its storey height. The section meshes are built in the revolve's stored
 * (def-local for a member) frame, so this placement carries the transform, exactly
 * like `Extrusions3D`. A revolve in a boolean op is drawn by `BooleanSolids3D`.
 */

import { useMemo } from 'react';
import { pickCandidate3d, type Id, revolveSectionMeshes, revolvePlacements, resolveLook, isBooleanTarget, isOperator, isGroupHidden, isRenoHidden, isLayerHidden, renoStyle, statusOf, type ResolvedTexture, type SurfaceExtras } from '@core/index';
import { useStore } from '@state/store';
import { useStyle3d } from '../useStyle3d';
import { useHiddenLayerIds3d, useRenoContext3d } from '../usePane3dView';
import { SolidMesh, type SolidBody } from './SolidMesh';
import { useBodyLease, useReleaseRetired } from './useBodyLease';
import { usePick3dContext } from './usePick3d';

export const Revolves3D = () => {
  const model = useStore((s) => s.model);
  const selectedRevolveId = useStore((s) => s.selectedRevolveId);
  // A grouped revolve shows its group's selection and picks as that group,
  // like a grouped extrusion (Extrusions3D); read outside the geometry memo.
  const selectedGroupId = useStore((s) => s.selectedGroupId);
  const multiSelection = useStore((s) => s.multiSelection);
  const pickCtx = usePick3dContext();
  // Object Editor member focus (v60): a revolve is never itself focusable (it
  // opens its own revolve editor instead), so it ghosts whenever ANY focus is
  // active — read outside the geometry memo, like selection.
  const focusActive = useStore((s) => s.objectMemberFocus !== null);
  const hiddenLayerIds = useHiddenLayerIds3d();
  const reno = useRenoContext3d();
  // Crease threshold rebuilds the bodies; other style prefs live in SolidMesh.
  const { smoothAngle: smoothAngle3d } = useStyle3d();
  const lease = useBodyLease();

  const items = useMemo(() => {
    const out: {
      key: string;
      id: string;
      groupId: Id | null;
      body: SolidBody;
      color: string;
      renoTint?: string;
      texture: ResolvedTexture | null;
      surface?: SurfaceExtras;
      metalness: number;
      roughness: number;
      opacity: number;
      position: [number, number, number];
      rotation: [number, number, number];
    }[] = [];
    lease.begin();
    for (const p of revolvePlacements(model)) {
      const revolve = model.revolves[p.revolveId];
      if (!revolve) continue;
      if (isBooleanTarget(model, revolve.id) || isOperator(model, revolve.id)) continue;
      // An instanced member follows its GROUP's status/layer; a top-level revolve its own.
      const group = p.groupId ? model.groups[p.groupId] : null;
      if (group && isGroupHidden(group, hiddenLayerIds)) continue;
      if (isLayerHidden(revolve.layerId, hiddenLayerIds)) continue;
      if (isRenoHidden(group ?? revolve, reno)) continue;
      const renoTint = renoStyle(statusOf(group ?? revolve), reno)?.materialColor;
      revolveSectionMeshes(model, revolve).forEach((s, i) => {
        const look = resolveLook(model, s.materialId);
        out.push({
          key: `${p.groupId ?? 'top'}:${revolve.id}:${i}${p.copy ? `:c${p.copy}` : ''}`,
          id: revolve.id,
          groupId: p.groupId,
          body: lease.get(s.mesh, smoothAngle3d),
          color: look.color,
          renoTint,
          metalness: look.metalness,
          roughness: look.roughness,
          opacity: look.opacity,
          texture: look.texture,
          surface: look.surface,
          position: p.position,
          rotation: [0, 0, p.rotation],
        });
      });
    }
    lease.end();
    return out;
  }, [model, reno, hiddenLayerIds, smoothAngle3d, lease]);
  useReleaseRetired(lease, items);

  const isSelected = (id: Id, groupId: Id | null): boolean =>
    id === selectedRevolveId ||
    (groupId === null && multiSelection.some((r) => r.kind === 'revolve' && r.id === id)) ||
    (groupId !== null && (groupId === selectedGroupId || multiSelection.some((r) => r.kind === 'group' && r.id === groupId)));

  return (
    <>
      {items.map(({ key, id, groupId, body, color, renoTint, metalness, roughness, opacity, texture, surface, position, rotation }) => (
        <SolidMesh
          key={key}
          body={body}
          color={color}
          renoTint={renoTint}
          metalness={metalness}
          roughness={roughness}
          opacity={opacity}
          texture={texture}
          surface={surface}
          position={position}
          rotation={rotation}
          selected={isSelected(id, groupId)}
          batch
          ghost={focusActive}
          pick={pickCandidate3d(model, { kind: 'revolve', id, groupId }, pickCtx)}
        />
      ))}
    </>
  );
};
