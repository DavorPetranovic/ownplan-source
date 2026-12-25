/**
 * 3D roofs (v83). Each roof draws the world part meshes of `resolveRoof`, one
 * styled solid per plane piece through the shared `SolidMesh`, in the roof's
 * material colour, so face style, edges, shadows and renovation tint follow
 * the 3D view style like walls and stairs. An unsolved roof draws nothing.
 *
 * One component per roof with its own geometry memo keyed on what the body
 * depends on (`roofBodyKey`): a commit elsewhere in the model rebuilds no roof.
 */
import { memo, useMemo } from 'react';
import { renoStyle, resolveLook, statusOf, type Roof } from '@core/index';
import { useStore, isMultiSelected } from '@state/store';
import { useLazyPick3d } from './usePick3d';
import { useStyle3d } from '../useStyle3d';
import { useHiddenLayerIds3d, useRenoContext3d } from '../usePane3dView';
import { SolidMesh, buildSolidBody } from './SolidMesh';
import { roofBodyKey, roofColor3d, roofOpeningLooks3d, roofParts3d, visibleRoofs3d } from './roofParts3d';

export const Roof3D = memo(({ roof, renoTint }: { roof: Roof; renoTint?: string }) => {
  const levels = useStore((s) => s.model.levels);
  const parameters = useStore((s) => s.model.parameters);
  const openingTypes = useStore((s) => s.model.openingTypes);
  const materials = useStore((s) => s.model.materials);
  const textures = useStore((s) => s.model.textures);
  const selected = useStore((s) => s.selectedRoofId === roof.id || isMultiSelected(s.multiSelection, 'roof', roof.id));
  const pick = useLazyPick3d('roof', roof.id);
  // Crease threshold rebuilds the bodies; other style prefs live in SolidMesh.
  const { smoothAngle: smoothAngle3d } = useStyle3d();
  const bodyKey = roofBodyKey({ levels, parameters, openingTypes }, roof);
  const parts = useMemo(
    () =>
      roofParts3d({ levels, parameters, openingTypes, materials, textures }, roof).map((p) => ({
        key: p.key,
        body: buildSolidBody(p.mesh, smoothAngle3d),
        color: p.color,
        opacity: p.opacity,
        metalness: p.metalness,
        roughness: p.roughness,
      })),
    // `bodyKey` stands for `roof`, `levels` and `parameters`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bodyKey, smoothAngle3d],
  );
  // The looks of the skylight parts come from here: `bodyKey` holds none of them.
  const skylights = useMemo(
    () => roofOpeningLooks3d({ levels, parameters, openingTypes, materials, textures }, roof),
    [levels, parameters, openingTypes, materials, textures, roof],
  );
  const color = roofColor3d({ materials }, roof);
  // The roof material's finish, image and opacity, on the parts that take the roof's colour (an accessory keeps its own).
  const look = useMemo(() => resolveLook({ materials, textures }, roof.materialId), [materials, textures, roof.materialId]);
  return (
    <>
      {parts.map(({ key, body, ...part }) => {
        const own = skylights.get(key) ?? (part.color ? { ...part, texture: null, surface: undefined } : { ...look, color });
        return <SolidMesh key={key} body={body} color={own.color ?? color} metalness={own.metalness} roughness={own.roughness} texture={own.texture ?? null} surface={own.surface} opacity={own.opacity} renoTint={renoTint} selected={selected} pick={pick} batch />;
      })}
    </>
  );
});
Roof3D.displayName = 'Roof3D';

export const Roofs3D = () => {
  const roofs = useStore((s) => s.model.roofs);
  const hiddenLayerIds = useHiddenLayerIds3d();
  // Renovation filter applies to the whole-model 3D preview unconditionally.
  const reno = useRenoContext3d();
  const visible = useMemo(() => visibleRoofs3d({ roofs }, reno, hiddenLayerIds), [roofs, reno, hiddenLayerIds]);
  return (
    <>
      {visible.map((r) => (
        <Roof3D key={r.id} roof={r} renoTint={renoStyle(statusOf(r), reno)?.materialColor} />
      ))}
    </>
  );
};
