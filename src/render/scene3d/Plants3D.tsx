/**
 * Plants in 3D (v124) as their simple bodies, standing on the terrain or the
 * storey: trunk and crown through the shared `SolidMesh`, on the tile's layer
 * and renovation filters.
 *
 * Picking: a plant takes a click on its trunk or on the inner part of its
 * crown. The rest of the crown is open to the click, so the wall, the window
 * or the ground behind a tree stays selectable; with nothing behind it the
 * plant takes the click there too. The crown's faces therefore answer no ray,
 * and two unseen crowns take the plant's own clicks.
 *
 * A plant whose picture stands, or is on its way (Planting3D.tsx), draws no
 * body here: what is left is its clicks, and its body's edges while it is
 * selected.
 */
import { memo, useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { useStore as useR3fStore } from '@react-three/fiber';
import { SMALL_PLANT, isLayerHidden, isRenoHidden, plantBodies, plantBodyParts, renoStyle, statusOf, type Id, type MeshData, type Plant } from '@core/index';
import { useStore, isMultiSelected } from '@state/store';
import { COLORS } from '../edgeStyle';
import { useStyle3d } from '../useStyle3d';
import { useHiddenLayerIds3d, useRenoContext3d } from '../usePane3dView';
import { useDrawnElsewhere } from '../vegetation/pictured';
import { useGround } from '../vegetation/usePlanting';
import { SolidMesh, type SolidBody } from './SolidMesh';
import { useBodyLease, useReleaseRetired } from './useBodyLease';
import { solidClick3d } from './solidClick3d';
import { useLazyPick3d } from './usePick3d';

/** The share of the crown, from its axis, that takes a click; a small plant takes one anywhere. */
const CROWN_PICK = 0.6;

interface Item {
  id: Id;
  plant: Plant;
  z: number;
  parts: { part: 'trunk' | 'crown'; body: SolidBody; color: string }[];
  renoTint?: string;
}

const pickGeometry = (mesh: MeshData): THREE.BufferGeometry => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  return g;
};

/** Marks the unseen whole crowns: a click that meets nothing else belongs to the nearest of them. */
const OUTER_CROWN = { plantOuterCrown: true };

/** An unseen trunk, or a crown `share` as wide as the plant's: it takes the plant's clicks and hides nothing from the front face test. */
const PartPick = ({ plant, z, share, pick }: { plant: Plant; z: number; share: number | 'trunk'; pick: ReturnType<typeof useLazyPick3d> }) => {
  const r3f = useR3fStore();
  const outer = share === 1 && plant.spread > SMALL_PLANT;
  const geom = useMemo(() => {
    const part = share === 'trunk' ? 'trunk' : 'crown';
    const sized = share === 'trunk' || share === 1 ? plant : { ...plant, spread: plant.spread * share };
    const body = plantBodyParts(sized, z).find((b) => b.part === part);
    return body ? pickGeometry(body.mesh) : null;
  }, [plant, z, share]);
  useEffect(() => () => geom?.dispose(), [geom]);
  if (!geom) return null;
  return (
    <mesh
      geometry={geom}
      visible={false}
      userData={outer ? OUTER_CROWN : undefined}
      onClick={(e) => {
        if (outer && e.intersections.some((i) => !i.eventObject.userData.plantOuterCrown)) return;
        solidClick3d(e, () => r3f.getState().scene, (shiftKey, clientX, clientY) => {
          const c = pick();
          if (c) useStore.getState().commitPick3d(c, shiftKey, clientX, clientY);
        });
      }}
    >
      <meshBasicMaterial side={THREE.DoubleSide} />
    </mesh>
  );
};

const noRaycast = (): void => {};

/** The edges of a pictured plant's body, while it is selected. */
const PlantEdges = ({ plant, z }: { plant: Plant; z: number }) => {
  const geom = useMemo(() => {
    const points: number[] = [];
    for (const { mesh } of plantBodyParts(plant, z)) {
      const faces = pickGeometry(mesh);
      const edges = new THREE.EdgesGeometry(faces, 20);
      points.push(...edges.getAttribute('position').array);
      faces.dispose();
      edges.dispose();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    return g;
  }, [plant, z]);
  useEffect(() => () => geom.dispose(), [geom]);
  return (
    <lineSegments geometry={geom} raycast={noRaycast}>
      <lineBasicMaterial color={COLORS.selected} toneMapped={false} />
    </lineSegments>
  );
};

const PlantSolid = memo(({ item, pictured }: { item: Item; pictured: boolean }) => {
  const { id } = item;
  const selected = useStore((s) => (s.selection?.kind === 'plant' && s.selection.id === id) || isMultiSelected(s.multiSelection, 'plant', id));
  const pick = useLazyPick3d('plant', id);
  const crowns = (
    <>
      <PartPick plant={item.plant} z={item.z} share={1} pick={pick} />
      {item.plant.spread > SMALL_PLANT && <PartPick plant={item.plant} z={item.z} share={CROWN_PICK} pick={pick} />}
    </>
  );
  if (pictured) {
    return (
      <>
        {crowns}
        <PartPick plant={item.plant} z={item.z} share="trunk" pick={pick} />
        {selected && <PlantEdges plant={item.plant} z={item.z} />}
      </>
    );
  }
  return (
    <>
      {item.parts.map(({ part, body, color }) => (
        <SolidMesh
          key={part}
          body={body}
          color={color}
          renoTint={item.renoTint}
          roughness={1}
          opacity={1}
          selected={selected}
          batch
          {...(part === 'trunk' ? { pick } : { inert: true, unbatchedFaces: true })}
        />
      ))}
      {crowns}
    </>
  );
});
PlantSolid.displayName = 'PlantSolid';

export const Plants3D = () => {
  const model = useStore((s) => s.model);
  const { plants, levels } = model;
  // The slabs and the terrain under the plants: another object when one of them changed.
  const ground = useGround(model);
  const hiddenLayerIds = useHiddenLayerIds3d();
  const reno = useRenoContext3d();
  const { smoothAngle } = useStyle3d();
  const lease = useBodyLease();
  const drawnElsewhere = useDrawnElsewhere();

  const items = useMemo(() => {
    lease.begin();
    const out = plantBodies(model, (p) => isRenoHidden(p, reno) || isLayerHidden(p.layerId, hiddenLayerIds), ground).map(
      ({ plant, z, parts }): Item => ({
        id: plant.id,
        plant,
        z,
        parts: parts.map(({ part, mesh, color }) => ({ part, body: lease.get(mesh, smoothAngle), color })),
        renoTint: renoStyle(statusOf(plant), reno)?.materialColor,
      }),
    );
    lease.end();
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plants, levels, ground, hiddenLayerIds, reno, smoothAngle, lease]);
  useReleaseRetired(lease, items);

  return (
    <>
      {items.map((item) => (
        <PlantSolid key={item.id} item={item} pictured={item.renoTint === undefined && drawnElsewhere(item.plant.speciesId)} />
      ))}
    </>
  );
};
