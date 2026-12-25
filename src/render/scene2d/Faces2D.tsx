/**
 * Filled polygon faces for the 2D plan.
 *
 * Each extrusion's closed region (outer profile minus its holes) is triangulated
 * with earcut — the same tessellation the 3D caps use — and drawn as a single
 * translucent fill just **behind** the edges (z < 0). The fill gives every
 * polygon a readable body at rest, brightens on mouse-over, and is **clickable**:
 *
 * - In the active editing context a face selects its **solid** (opens the face
 *   palette → push a hole, edit height, delete).
 * - A closed group's faces at top level act like the group's edges: click selects
 *   the group, double-click opens it.
 * - Geometry outside an open group renders faint + inert.
 *
 * Faces claim the press (`onPointerDown` stopPropagation) like edges/vertices, so
 * a click reliably selects rather than starting a marquee — box-selection starts
 * from empty space. Layering mirrors Edges2D; a group's faces are wrapped in its
 * transform so their local geometry lands at the group's world placement.
 */

import { memo, useEffect, useMemo } from 'react';
import { triangulateFlat } from '@core/blocks/polygon-triangulation-2d';
import * as THREE from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import { type Extrusion, type Id, type LevelVisible, type MultiPoly, extrusionPlanRegion, isGroupHidden, isLayerHidden, isRenoHidden, isShownOnLevel, buildLevelIndex, defMemberIds } from '@core/index';
import { usePlanCutOn } from './PlanCut2D';
import { useStore, isMultiSelected } from '@state/store';
import { useTileLevelId, useTileReveal } from '../tileContext';
import { COLORS } from '../edgeStyle';
import { useRenoContext } from '../useRenoContext';
import { TransformedGroup } from './context';
import { usePreselectedFace, usePreselectedGroup } from './usePreselect';
import { activeTraceOf } from '@state/workingCopy';

const Z = -0.5; // behind edges (z=0) + vertices, in front of the marquee back-plane (z=-1)

/** How a rendered face behaves: a selectable solid, a group pick, or inert. */
type FaceRole =
  | { kind: 'face'; extrusionId: Id } // active-context member → selects the solid
  | { kind: 'group'; groupId: Id } // closed group at top level → select / open the group
  | { kind: 'dimmed' }; // outside the open context → faint + non-interactive

/**
 * Triangulated fill geometry for an extrusion's plan region: its outer profile
 * minus its holes and stairwells (v89, one triangulation per piece), laid flat
 * at z=0 (the mesh is positioned at `Z`). Returns null if degenerate.
 */
const buildFaceGeometry = (pieces: MultiPoly): THREE.BufferGeometry | null => {
  const flat: number[] = [];
  const tris: number[] = [];
  for (const { outer, holes } of pieces) {
    if (outer.length < 3) continue;
    // Flat [x,y,...] ring (outer then each hole) + the hole start offsets earcut needs.
    const local: number[] = [];
    for (const p of outer) local.push(p[0], p[1]);
    const holeStarts: number[] = [];
    let cursor = outer.length;
    for (const h of holes) {
      if (h.length < 3) continue;
      holeStarts.push(cursor);
      for (const p of h) local.push(p[0], p[1]);
      cursor += h.length;
    }
    const base = flat.length / 2;
    const t = triangulateFlat(local, holeStarts);
    for (let i = 0; i < t.length; i++) tris.push(t[i] + base);
    flat.push(...local);
  }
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

/**
 * One extrusion's fill. Memoised on its props (incremental scale, stage 8):
 * the plan region comes from the 2D derived runtime, which hands back the same
 * object while the extrusion's inputs are unchanged, so a commit re-renders and
 * re-triangulates only the faces whose region, record or role changed.
 */
const Face = memo(function Face({
  extrusion,
  region,
  roleKind,
  roleId,
}: {
  extrusion: Extrusion;
  region: MultiPoly;
  roleKind: FaceRole['kind'];
  /** The extrusion id ('face') or group id ('group'); '' when dimmed. */
  roleId: Id;
}) {
  const role: FaceRole =
    roleKind === 'face' ? { kind: 'face', extrusionId: roleId } : roleKind === 'group' ? { kind: 'group', groupId: roleId } : { kind: 'dimmed' };
  const commitPick = useStore((s) => s.commitPick);
  const enterGroup = useStore((s) => s.enterGroup);
  const faceSelected = useStore(
    (s) =>
      role.kind === 'face' &&
      (s.selectedExtrusionId === role.extrusionId ||
        isMultiSelected(s.multiSelection, 'extrusion', role.extrusionId)),
  );
  const groupSelected = useStore(
    (s) =>
      role.kind === 'group' &&
      (s.selectedGroupId === role.groupId || isMultiSelected(s.multiSelection, 'group', role.groupId)),
  );
  // With a trace reference on, the active Space renders as wireframe too: resting
  // fills go transparent (selection/hover feedback stays). The mesh remains for
  // picking — a transparent material is still raycast-hit.
  // Plan cut (v73): the resting wash stands down like under a trace (the cut
  // draws the solid); the mesh stays the pick target, selection tints stay.
  const planCut = usePlanCutOn();
  const traceActive = useStore((s) => !!activeTraceOf(s)) || planCut;
  // Boolean pre-highlight (primitive selectors → re-render only when this fill's
  // own highlight flips). Both hooks run unconditionally; the irrelevant one is
  // queried with a non-matching id and stays false.
  const preFace = usePreselectedFace(role.kind === 'face' ? role.extrusionId : '');
  const preGroup = usePreselectedGroup(role.kind === 'group' ? role.groupId : '');

  // Rebuilds only when the plan region changes (not on hover, not on an unrelated commit).
  const geom = useMemo(() => buildFaceGeometry(region), [region]);
  useEffect(() => () => geom?.dispose(), [geom]);
  if (!geom) return null;

  const dimmed = role.kind === 'dimmed';
  const selected = role.kind === 'face' ? faceSelected : role.kind === 'group' ? groupSelected : false;
  // Pre-highlight this fill only when it is the active hover-pick candidate.
  const preselected = role.kind === 'face' ? preFace : role.kind === 'group' ? preGroup : false;

  let color: string = COLORS.plain;
  // No assigned fill → no resting wash (dev note, matching terrains): the face
  // paints only as role feedback (selected / preselected). The mesh stays
  // mounted as the pick target — a transparent material is still raycast-hit.
  const hasFill = Boolean(extrusion.fillId);
  let opacity = traceActive || !hasFill ? 0 : 0.1;
  if (dimmed) {
    color = COLORS.gridMajor;
    opacity = hasFill ? 0.12 : 0;
  } else if (selected) {
    color = COLORS.selected;
    opacity = 0.16;
  } else if (preselected) {
    color = COLORS.preselect;
    opacity = 0.22;
  }

  // Dimmed faces are inert. Interactive faces claim the press (so a click commits
  // the hover pick instead of starting a marquee); the pre-selected candidate
  // decides what is actually selected.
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
    <mesh geometry={geom} position={[0, 0, Z]} renderOrder={-1} frustumCulled={false} visible={opacity > 0} {...handlers}>
      <meshBasicMaterial color={color} transparent opacity={opacity} depthWrite={false} />
    </mesh>
  );
});

/** The props of one face from its role (primitives, so the memo compares them). */
const roleProps = (role: FaceRole): { roleKind: FaceRole['kind']; roleId: Id } =>
  role.kind === 'face'
    ? { roleKind: 'face', roleId: role.extrusionId }
    : role.kind === 'group'
      ? { roleKind: 'group', roleId: role.groupId }
      : { roleKind: 'dimmed', roleId: '' };

export const Faces2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const revealHidden = useTileReveal();
  const activeLevelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  // Object Editor member focus (v60): only the focused extrusion stays a
  // selectable face; every other member (and the focused one outside its own
  // context) dims — same visual language as a closed group.
  const focusedId = useStore((s) => s.objectMemberFocus?.memberId ?? null);

  // Model faces are interactive only at top level with no terrain context open.
  const modelActive = activeGroupId === null && activeTerrainId === null && !revealHidden;
  // Per-level plan filter (P2-T5): at top level only show elements shown on the
  // active storey (their home + relative span / allLevels).
  const levelIndex = buildLevelIndex(model);
  const onLevel = (el: LevelVisible) => !modelActive || isShownOnLevel(el, activeLevelId, levelIndex);
  // Renovation filter (hide only — the wash is a pick affordance; the status
  // recolour lives in the linework/poché). Top-level context only (D3).
  const reno = useRenoContext(!modelActive);

  const groups = Object.values(model.groups);
  const memberGroup = new Map<Id, Id>(); // extrusionId → owning groupId
  for (const g of groups) for (const exId of defMemberIds(model, g)) memberGroup.set(exId, g.id);

  const extrusions = Object.values(model.extrusions);
  const topLevel = extrusions.filter(
    (ex) =>
      !memberGroup.has(ex.id) &&
      !ex.roofPlan && // roof solids stay off floor plans (v69, visual finding V2)
      onLevel(ex) &&
      !isRenoHidden(ex, reno) &&
      !isLayerHidden(ex.layerId, hiddenLayerIds),
  );

  return (
    <>
      {/* Top-level extrusions: selectable solids at top level, dimmed inside a group. */}
      {topLevel.map((ex) => (
        <Face
          key={ex.id}
          extrusion={ex}
          region={extrusionPlanRegion(model, ex)}
          {...roleProps(
            modelActive && (!focusedId || ex.id === focusedId) ? { kind: 'face', extrusionId: ex.id } : { kind: 'dimmed' },
          )}
        />
      ))}

      {/* Each group's faces, wrapped in the group transform (local geometry). When the
          group is open its members are selectable solids; at top level the whole group
          is the pick target; otherwise (a different group is open) they are dimmed. */}
      {groups.map((g) => {
        if (isGroupHidden(g, hiddenLayerIds)) return null;
        // Hide closed groups not on the active storey (an open group always shows).
        if (g.id !== activeGroupId && !onLevel(g)) return null;
        if (isRenoHidden(g, reno)) return null; // hidden by the renovation filter
        const isOpen = g.id === activeGroupId;
        return (
          <TransformedGroup key={g.id} group={g}>
            {defMemberIds(model, g).map((exId) => {
              const ex = model.extrusions[exId];
              // A member on a hidden layer is dropped even though its group shows.
              if (!ex || isLayerHidden(ex.layerId, hiddenLayerIds)) return null;
              const role: FaceRole = isOpen
                ? { kind: 'face', extrusionId: exId }
                : modelActive
                  ? { kind: 'group', groupId: g.id }
                  : { kind: 'dimmed' };
              return <Face key={exId} extrusion={ex} region={extrusionPlanRegion(model, ex)} {...roleProps(role)} />;
            })}
          </TransformedGroup>
        );
      })}
    </>
  );
};
