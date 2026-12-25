/**
 * Builds Three.js meshes from the core's renderer-agnostic extrusion mesh data.
 * The model's XY plane maps to the ground; extrusion height runs up the +Z
 * axis here too (the 3D camera treats +Z as up via its `up` vector).
 *
 * Placement is driven by the core's {@link solidPlacements}: every ungrouped solid
 * is drawn once at identity, and every **grouped solid member is drawn once per
 * instance** that places it — under that instance's plan transform and shifted to
 * that instance's storey height. So a component placed on several storeys (or
 * duplicated as linked clones) renders a body for each instance, not just the
 * first. The extrusion mesh itself is built once per id and shared across the
 * instances that reuse it.
 *
 * Incremental scale stage 7: meshes come from the per-element derive and bodies
 * from the shared body store (`extrusionItems3d`, drawItems3d.ts), and the
 * placements the batcher draws in full are registered through `useBatchSync`;
 * only a selected, ghosted or see-through placement mounts a SolidMesh.
 */

import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { pickCandidate3d, type Id } from '@core/index';
import { useStore } from '@state/store';
import { useStyle3d } from '../useStyle3d';
import { useHiddenLayerIds3d, useRenoContext3d } from '../usePane3dView';
import { SolidMesh } from './SolidMesh';
import { extrusionItems3d, newExtrusionDerive } from './drawItems3d';
import { useBatchSync } from './useBatchSync';
import { usePick3dContext } from './usePick3d';

export const Extrusions3D = () => {
  const model = useStore((s) => s.model);
  // Selection is read outside the geometry memo so highlighting never re-tessellates.
  const selectedExtrusionId = useStore((s) => s.selectedExtrusionId);
  const multiSelection = useStore((s) => s.multiSelection);
  // A selected group highlights its members; the pick context decides what a 3D click selects.
  const selectedGroupId = useStore((s) => s.selectedGroupId);
  const pickCtx = usePick3dContext();
  // Object Editor member focus (v60): ghosting is a material-only concern too —
  // read outside the memo so entering/leaving focus never re-tessellates.
  const objectMemberFocus = useStore((s) => s.objectMemberFocus);
  const hiddenLayerIds = useHiddenLayerIds3d();
  // The renovation filter applies to the 3D preview unconditionally (the 3D view
  // is a whole-model preview, not an editing context).
  const reno = useRenoContext3d();
  // Crease threshold rebuilds the bodies (geometry + edge extraction) — a rare,
  // settings-tweak or view-switch event; the other style prefs are material-only.
  const style = useStyle3d();
  const smoothAngle3d = style.smoothAngle;

  const [derive] = useState(() => newExtrusionDerive());
  useEffect(() => {
    derive.lease.attach();
    return () => derive.lease.dispose();
  }, [derive]);
  const items = useMemo(
    () => extrusionItems3d(model, { reno, hiddenLayerIds, smoothAngle: smoothAngle3d }, derive),
    [model, hiddenLayerIds, reno, smoothAngle3d, derive],
  );
  // Dispose the bodies the store retired only once this rebuild has committed,
  // so no frame draws a geometry that is already disposed.
  useLayoutEffect(() => derive.lease.releaseRetired(), [items, derive]);

  const marked = useMemo(() => {
    // A selected group highlights its members' bodies (3D clicks select groups, decision 6).
    const isSelected = (id: Id, groupId: Id | null): boolean =>
      id === selectedExtrusionId ||
      (groupId !== null && groupId === selectedGroupId) ||
      multiSelection.some((r) => (r.kind === 'extrusion' && r.id === id) || (groupId !== null && r.kind === 'group' && r.id === groupId));
    const isGhost = (id: Id): boolean => !!objectMemberFocus && objectMemberFocus.memberId !== id;
    return items.map((it) => {
      const groupId = it.groupId ?? null;
      const selected = isSelected(it.id, groupId);
      const ghost = isGhost(it.id);
      const pick = pickCandidate3d(model, { kind: 'extrusion', id: it.id, groupId }, pickCtx);
      return selected || ghost ? { ...it, selected, ghost, pick } : { ...it, pick };
    });
    // The model is read for the pick rules only; `items` follows it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, selectedExtrusionId, selectedGroupId, multiSelection, objectMemberFocus, pickCtx]);

  const own = useBatchSync('extrusions', marked, style);
  return (
    <>
      {own.map((it) => (
        <SolidMesh
          key={it.key}
          body={it.body}
          position={it.position}
          rotation={it.rotation}
          color={it.color}
          renoTint={it.renoTint}
          metalness={it.metalness}
          roughness={it.roughness}
          texture={it.texture}
          surface={it.surface}
          opacity={it.opacity}
          selected={it.selected}
          ghost={it.ghost}
          pick={it.pick}
          batch
        />
      ))}
    </>
  );
};
