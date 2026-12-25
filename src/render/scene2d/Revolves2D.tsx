/**
 * Plan **footprint** for a placed revolve (the lathe verb). A revolve stores no
 * plan geometry — its profile is a radius/height cross-section — so, unlike an
 * extrusion (whose outer profile *is* its footprint, drawn by `Faces2D`), a
 * revolve had no 2D representation and could only be picked from the Navigator.
 * This draws the derived footprint (`revolveFootprint`) as a translucent,
 * **clickable** fill just behind the edges, mirroring `Faces2D`:
 *
 * - A **top-level** revolve selects itself (opens the Revolve palette).
 * - A revolve **inside an open group** selects itself (individually editable).
 * - A revolve in a **closed group** at top level selects / opens the group (its
 *   only pick target when the group holds no extrusion faces).
 * - Elsewhere (a different group / terrain context open) it renders faint + inert.
 *
 * Grouped members are drawn once per instance, wrapped in the instance transform
 * (`TransformedGroup`) since their footprint is built in the def-local frame.
 */

import { useEffect, useMemo } from 'react';
import { triangulateFlat } from '@core/blocks/polygon-triangulation-2d';
import * as THREE from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import {
  type RevolveSolid,
  type Id,
  type LevelVisible,
  revolveFootprint,
  isRenoHidden,
  isLayerHidden,
  isShownOnLevel,
  isGroupHidden,
  buildLevelIndex,
  defMemberIds,
  renoStyle,
  statusOf,
} from '@core/index';
import { usePlanCutOn, usePlanCutDrawnIds } from './PlanCut2D';
import { useStore, isMultiSelected } from '@state/store';
import { useTileLevelId, useTileReveal } from '../tileContext';
import { COLORS } from '../edgeStyle';
import { useRenoContext } from '../useRenoContext';
import { TransformedGroup } from './context';
import { usePreselectedRevolve, usePreselectedGroup } from './usePreselect';
import { activeTraceOf } from '@state/workingCopy';
import { useStable } from '../useStable';

const Z = -0.5; // behind edges (z=0) + vertices, in front of the marquee back-plane (z=-1)

/** How a rendered footprint behaves: selects the revolve, selects/opens its group, or inert. */
type RevolveRole =
  | { kind: 'revolve'; revolveId: Id } // active context → selects the solid
  | { kind: 'group'; groupId: Id } // closed group at top level → select / open the group
  | { kind: 'dimmed' }; // outside the active context → faint + non-interactive

/** Triangulated footprint fill (flat at z=0), or null when degenerate. */
const buildFootprintGeometry = (ring: ReturnType<typeof revolveFootprint>): THREE.BufferGeometry | null => {
  if (ring.length < 3) return null;
  const flat: number[] = [];
  for (const p of ring) flat.push(p[0], p[1]);
  const tris = triangulateFlat(flat, []);
  if (tris.length === 0) return null;
  const positions = new Float32Array(ring.length * 3);
  for (let i = 0; i < ring.length; i++) {
    positions[i * 3] = ring[i][0];
    positions[i * 3 + 1] = ring[i][1];
    positions[i * 3 + 2] = 0;
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setIndex(new THREE.BufferAttribute(new Uint32Array(tris), 1));
  return geom;
};

const RevolveFootprint = ({
  revolve,
  role,
  renoFill,
}: {
  revolve: RevolveSolid;
  role: RevolveRole;
  /** Renovation override poché colour (the filter's 'override' action). */
  renoFill?: string;
}) => {
  const model = useStore((s) => s.model);
  const commitPick = useStore((s) => s.commitPick);
  const enterGroup = useStore((s) => s.enterGroup);
  const selected = useStore(
    (s) =>
      (role.kind === 'revolve' && (s.selectedRevolveId === role.revolveId || isMultiSelected(s.multiSelection, 'revolve', role.revolveId))) ||
      (role.kind === 'group' && s.selectedGroupId === role.groupId),
  );
  // A trace reference turns the active Space to wireframe: resting fills go clear.
  // Plan cut (v73): the resting wash stands down like under a trace (the cut
  // draws the solid); the mesh stays the pick target, selection tints stay.
  const planCut = usePlanCutOn();
  const traceActive = useStore((s) => !!activeTraceOf(s)) || planCut;
  // Hover pre-highlight (both hooks run unconditionally; the irrelevant one is
  // queried with a non-matching id and stays false).
  const preRevolve = usePreselectedRevolve(role.kind === 'revolve' ? role.revolveId : '');
  const preGroup = usePreselectedGroup(role.kind === 'group' ? role.groupId : '');

  // Rebuilds only when the model (hence body geometry) changes — not on hover.
  // Stage 15: an equal footprint keeps its array (useStable), so a commit that leaves this revolve's
  // outline alone keeps its geometry and uploads nothing.
  const footprint = useStable(useMemo(() => revolveFootprint(model, revolve), [model, revolve]));
  const geom = useMemo(() => buildFootprintGeometry(footprint), [footprint]);
  useEffect(() => () => geom?.dispose(), [geom]);
  if (!geom) return null;

  const dimmed = role.kind === 'dimmed';
  const preselected = role.kind === 'revolve' ? preRevolve : role.kind === 'group' ? preGroup : false;
  let color: string = COLORS.plain;
  let opacity = traceActive ? 0 : 0.1;
  // Renovation override tints the resting fill (dev-note fix: a demolition
  // revolve's footprint stayed plain in plan); selection states still win.
  if (renoFill && !dimmed) {
    color = renoFill;
    opacity = traceActive ? 0 : 0.3;
  }
  if (dimmed) {
    color = COLORS.gridMajor;
    opacity = 0.12;
  } else if (selected) {
    color = COLORS.selected;
    opacity = 0.16;
  } else if (preselected) {
    color = COLORS.preselect;
    opacity = 0.22;
  }

  const handlers = dimmed
    ? {}
    : {
        onPointerDown: (e: ThreeEvent<PointerEvent>) => e.stopPropagation(),
        // Route through the shared hover-pick commit (mirrors Faces2D) so a click
        // resolves to whatever Tab last highlighted (`hover.index`), not whichever
        // coincident-Z mesh the raycaster happens to hit first — stacked/overlapping
        // revolve footprints previously bypassed this and could select a DIFFERENT
        // revolve than the one Tab was showing as pre-selected (dev-note bug).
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
    <mesh geometry={geom} position={[0, 0, Z]} renderOrder={-1} frustumCulled={false} {...handlers}>
      <meshBasicMaterial color={color} transparent opacity={opacity} depthWrite={false} />
    </mesh>
  );
};

export const Revolves2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const revealHidden = useTileReveal();
  const activeLevelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  // Object Editor member focus (v60): a revolve is never itself focusable (it
  // opens its own revolve editor instead — see ObjectEditorPanel), but it dims
  // like any other member while a sibling extrusion/filled-region is focused.
  const focusActive = useStore((s) => s.objectMemberFocus !== null);

  // Revolves are interactive only at top level with no group/terrain context open.
  const modelActive = activeGroupId === null && activeTerrainId === null && !revealHidden && !focusActive;
  const levelIndex = buildLevelIndex(model);
  const onLevel = (el: LevelVisible) => !modelActive || isShownOnLevel(el, activeLevelId, levelIndex);
  // A top-level revolve of another storey that the plan cut draws here (the pick offers it too).
  const cutDrawn = usePlanCutDrawnIds(modelActive);
  const reno = useRenoContext(!modelActive);

  const groups = Object.values(model.groups);
  const memberGroup = new Map<Id, Id>(); // revolveId → owning groupId
  for (const g of groups) for (const mid of defMemberIds(model, g)) if (model.revolves[mid]) memberGroup.set(mid, g.id);

  const topLevel = Object.values(model.revolves).filter(
    (r) =>
      !memberGroup.has(r.id) &&
      (onLevel(r) || !!cutDrawn?.has(r.id)) &&
      !isRenoHidden(r, reno) &&
      !isLayerHidden(r.layerId, hiddenLayerIds),
  );

  return (
    <>
      {/* Top-level revolves: selectable at top level, dimmed inside a group/terrain. */}
      {topLevel.map((r) => (
        <RevolveFootprint
          key={r.id}
          revolve={r}
          role={modelActive ? { kind: 'revolve', revolveId: r.id } : { kind: 'dimmed' }}
          renoFill={renoStyle(statusOf(r), reno)?.fillColor}
        />
      ))}

      {/* Each group's revolve members, wrapped in the instance transform. Open group →
          selectable revolve; closed group at top level → the group is the pick target;
          otherwise dimmed. */}
      {groups.map((g) => {
        if (isGroupHidden(g, hiddenLayerIds)) return null;
        if (g.id !== activeGroupId && !onLevel(g)) return null;
        if (isRenoHidden(g, reno)) return null;
        const isOpen = g.id === activeGroupId;
        // Members take the group's status (the unit carries the renovation).
        const groupFill = renoStyle(statusOf(g), reno)?.fillColor;
        return (
          <TransformedGroup key={g.id} group={g}>
            {defMemberIds(model, g).map((mid) => {
              const r = model.revolves[mid];
              if (!r || isLayerHidden(r.layerId, hiddenLayerIds)) return null;
              const role: RevolveRole = isOpen
                ? { kind: 'revolve', revolveId: mid }
                : modelActive
                  ? { kind: 'group', groupId: g.id }
                  : { kind: 'dimmed' };
              return <RevolveFootprint key={mid} revolve={r} role={role} renoFill={groupFill} />;
            })}
          </TransformedGroup>
        );
      })}
    </>
  );
};
