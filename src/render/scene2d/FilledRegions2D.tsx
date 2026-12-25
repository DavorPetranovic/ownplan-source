/**
 * Filled regions (first-class 2D poché areas) for the 2D plan.
 *
 * Mirrors {@link Faces2D}: each region draws a translucent, **clickable** body
 * (outer profile minus holes, earcut-tessellated) that claims the press and commits
 * the hover pick — so a click selects the whole region (→ Add/Subtract area, fill,
 * move, delete), while Tab drills into one of its outline **edges**. The outline
 * itself is drawn + made editable by {@link Edges2D} (its edges are real edges,
 * exactly like a solid's face), and the poché hatch/solid by {@link Fills2D}; this
 * layer is just the interactive body + selection highlight.
 *
 * A region can also be a **group member** (drawn inside an open group). Its body is
 * then wrapped in the group's transform (its stored geometry is local): selectable
 * as a region while the group is open, a whole-group pick target when the group is
 * closed at top level, and dimmed + inert when a different context is open — exactly
 * like {@link Faces2D}'s member solids.
 */

import { useEffect, useMemo } from 'react';
import { itemPlacement, STACK_SUB, useAnnoStack, type StackPlacement } from './annoStack';
import { triangulateFlat } from '@core/blocks/polygon-triangulation-2d';
import * as THREE from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import {
  type SceneModel,
  type LevelVisible,
  isRenoHidden,
  isLayerHidden,
  isGroupHidden,
  isShownOnLevel,
  buildLevelIndex,
  filledRegionRings,
  groupFilledRegionIds,
} from '@core/index';
import { useStore, isMultiSelected } from '@state/store';
import { useTileLevelId, useTileReveal } from '../tileContext';
import { bodyTint } from './bodyTint';
import { useRenoContext } from '../useRenoContext';
import { TransformedGroup } from './context';
import { usePreselectedFilledRegion, usePreselectedGroup } from './usePreselect';

const ZBODY = -0.5; // interactive body: behind edges, in front of the poché fill (-0.6)

/** How a rendered region body behaves: a selectable region, a group pick, or inert. */
type RegionRole =
  | { kind: 'region' } // active-context region → selects the filled region
  | { kind: 'group'; groupId: string } // closed group at top level → select / open the group
  | { kind: 'dimmed' }; // outside the open context → faint + non-interactive

/** Earcut fill geometry for outer-minus-holes, flat at z=0 (mesh positioned at ZBODY). */
const buildGeometry = (model: SceneModel, id: string): THREE.BufferGeometry | null => {
  const { outer, holes } = filledRegionRings(model, id);
  if (outer.length < 3) return null;
  const flat: number[] = [];
  for (const p of outer) flat.push(p[0], p[1]);
  const holeStarts: number[] = [];
  let cursor = outer.length;
  for (const h of holes) {
    if (h.length < 3) continue;
    holeStarts.push(cursor);
    for (const p of h) flat.push(p[0], p[1]);
    cursor += h.length;
  }
  const tris = triangulateFlat(flat, holeStarts);
  if (tris.length === 0) return null;
  const count = flat.length / 2;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = flat[i * 2];
    positions[i * 3 + 1] = flat[i * 2 + 1];
    positions[i * 3 + 2] = 0;
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setIndex(new THREE.BufferAttribute(new Uint32Array(tris), 1));
  return geom;
};

const RegionView = ({ model, id, role, place }: { model: SceneModel; id: string; role: RegionRole; place?: StackPlacement }) => {
  const commitPick = useStore((s) => s.commitPick);
  const enterGroup = useStore((s) => s.enterGroup);
  const regionSelected = useStore(
    (s) =>
      role.kind === 'region' &&
      (s.selectedFilledRegionId === id || isMultiSelected(s.multiSelection, 'filledRegion', id)),
  );
  const groupSelected = useStore(
    (s) =>
      role.kind === 'group' &&
      (s.selectedGroupId === role.groupId || isMultiSelected(s.multiSelection, 'group', role.groupId)),
  );
  // Both hooks run unconditionally; the irrelevant one is queried with a
  // non-matching id and stays false (mirrors Faces2D).
  const preRegion = usePreselectedFilledRegion(role.kind === 'region' ? id : '');
  const preGroup = usePreselectedGroup(role.kind === 'group' ? role.groupId : '');

  const geom = useMemo(() => buildGeometry(model, id), [model, id]);
  useEffect(() => () => geom?.dispose(), [geom]);
  if (!geom) return null;

  const dimmed = role.kind === 'dimmed';
  const selected = role.kind === 'region' ? regionSelected : role.kind === 'group' ? groupSelected : false;
  const pre = role.kind === 'region' ? preRegion : role.kind === 'group' ? preGroup : false;

  // Faint at rest (the poché fill + outline carry the look); brightens on
  // hover/selection. A dimmed body washes out grey. Even a near-transparent mesh
  // stays raycast-hittable so a click still commits the pick.
  const { color: bodyColor, opacity: bodyOpacity } = bodyTint(selected, pre, dimmed);

  const handlers = dimmed
    ? {}
    : {
        onPointerDown: (e: ThreeEvent<PointerEvent>) => e.stopPropagation(),
        onClick: (e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          commitPick(e.nativeEvent.shiftKey, e.nativeEvent.clientX, e.nativeEvent.clientY);
        },
        onDoubleClick:
          role.kind === 'group'
            ? (e: ThreeEvent<MouseEvent>) => {
                e.stopPropagation();
                enterGroup(role.groupId);
              }
            : undefined,
      };

  return (
    <mesh geometry={geom} position={[0, 0, place ? place.z : ZBODY]} renderOrder={place ? place.renderOrder : -1} frustumCulled={false} {...handlers}>
      <meshBasicMaterial color={bodyColor} transparent opacity={bodyOpacity} depthWrite={false} />
    </mesh>
  );
};

export const FilledRegions2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const revealHidden = useTileReveal();
  const activeLevelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  // Object Editor member focus (v60) — see Faces2D's identical treatment.
  const focusedId = useStore((s) => s.objectMemberFocus?.memberId ?? null);
  // Renovation filter (hide; the poché tint lives in Fills2D). Top level only.
  const reno = useRenoContext(activeGroupId !== null || activeTerrainId !== null || revealHidden);

  // Interactive at top level with no terrain/group context open, on the active
  // storey — mirrors Faces2D / Terrain2D. Inside a context, top-level regions dim.
  const modelActive = activeGroupId === null && activeTerrainId === null && !revealHidden;
  const levelIndex = buildLevelIndex(model);
  const onLevel = (el: LevelVisible) => !modelActive || isShownOnLevel(el, activeLevelId, levelIndex);
  // A display order (v106): the body of a region in front of the model draws
  // over its own fill (sub-layer 3 of its unit), so its selection tint shows.
  const stack = useAnnoStack();
  const placeOf = (id: string): StackPlacement | undefined => {
    const it = stack?.get(`region:${id}`);
    return it && it.tier > 0 ? itemPlacement(it, STACK_SUB.body) : undefined;
  };

  const groups = Object.values(model.groups);
  const memberGroup = new Map<string, string>(); // filledRegionId → owning groupId
  for (const g of groups) for (const id of groupFilledRegionIds(model, g)) memberGroup.set(id, g.id);

  const topLevel = Object.values(model.filledRegions).filter(
    (fr) =>
      !memberGroup.has(fr.id) &&
      onLevel(fr) &&
      !isRenoHidden(fr, reno) &&
      !isLayerHidden(fr.layerId, hiddenLayerIds),
  );

  return (
    <>
      {/* Top-level regions: selectable at top level, dimmed inside a context. */}
      {topLevel.map((fr) => (
        <RegionView
          key={fr.id}
          model={model}
          id={fr.id}
          place={placeOf(fr.id)}
          role={
            modelActive && (!focusedId || fr.id === focusedId) ? { kind: 'region' } : { kind: 'dimmed' }
          }
        />
      ))}

      {/* Each group's filled-region members, wrapped in the group transform. When the
          group is open they are selectable regions; at top level the whole group is
          the pick target; otherwise (a different context open) they are dimmed. */}
      {groups.map((g) => {
        if (isGroupHidden(g, hiddenLayerIds)) return null;
        if (g.id !== activeGroupId && !onLevel(g)) return null;
        if (isRenoHidden(g, reno)) return null;
        const members = groupFilledRegionIds(model, g);
        if (members.length === 0) return null;
        const isOpen = g.id === activeGroupId;
        return (
          <TransformedGroup key={g.id} group={g}>
            {members.map((frId) => {
              const fr = model.filledRegions[frId];
              if (!fr || isLayerHidden(fr.layerId, hiddenLayerIds)) return null;
              const role: RegionRole = isOpen
                ? { kind: 'region' }
                : modelActive
                  ? { kind: 'group', groupId: g.id }
                  : { kind: 'dimmed' };
              return <RegionView key={frId} model={model} id={frId} role={role} />;
            })}
          </TransformedGroup>
        );
      })}
    </>
  );
};
