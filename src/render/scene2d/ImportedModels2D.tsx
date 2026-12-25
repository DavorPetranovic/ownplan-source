/**
 * Plan **footprint** for an imported 3D model (v61) — the pick surface, drawn
 * as a translucent clickable fill mirroring `Revolves2D`. The footprint ring is
 * `importedFootprint` (convex hull of the oriented body, already placed by
 * rotation + position in world coords); the projection LINEWORK on top is drawn
 * separately by `Projections2D`.
 *
 * Imported models are always top level, so roles reduce to: selectable when the
 * model context is active, dimmed (faint + inert) inside a group/terrain
 * editing context. Clicks route through `commitPick` like every footprint fill.
 */

import { useEffect, useMemo } from 'react';
import { triangulateFlat } from '@core/blocks/polygon-triangulation-2d';
import * as THREE from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import {
  type ImportedModel,
  type LevelVisible,
  importedFootprint,
  isRenoHidden,
  isLayerHidden,
  isShownOnLevel,
  buildLevelIndex,
  renoStyle,
  statusOf,
} from '@core/index';
import { usePlanCutOn, usePlanCutDrawnIds } from './PlanCut2D';
import { useStore, isMultiSelected } from '@state/store';
import { useTileLevelId, useTileReveal } from '../tileContext';
import { COLORS } from '../edgeStyle';
import { useRenoContext } from '../useRenoContext';
import { usePreselectedImportedModel } from './usePreselect';
import { activeTraceOf } from '@state/workingCopy';

const Z = -0.5; // behind edges (z=0) + vertices, in front of the marquee back-plane (z=-1)

/** Triangulated footprint fill (flat at z=0), or null when degenerate. */
const buildFootprintGeometry = (ring: ReturnType<typeof importedFootprint>): THREE.BufferGeometry | null => {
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

const ImportedFootprint = ({
  im,
  dimmed,
  renoFill,
}: {
  im: ImportedModel;
  dimmed: boolean;
  /** Renovation override poché colour (the filter's 'override' action). */
  renoFill?: string;
}) => {
  const model = useStore((s) => s.model);
  const commitPick = useStore((s) => s.commitPick);
  const selected = useStore((s) => s.selectedImportedModelId === im.id || isMultiSelected(s.multiSelection, 'importedModel', im.id));
  // A trace reference turns the active Space to wireframe: resting fills go clear.
  // Plan cut (v73): the resting wash stands down like under a trace (the cut
  // draws the solid); the mesh stays the pick target, selection tints stay.
  const planCut = usePlanCutOn();
  const traceActive = useStore((s) => !!activeTraceOf(s)) || planCut;
  const preselected = usePreselectedImportedModel(im.id);

  // Rebuilds only when the record changes (footprint hull is cached underneath;
  // a move/rotate re-places the small ring — cheap).
  const geom = useMemo(() => buildFootprintGeometry(importedFootprint(model, im)), [model, im]);
  useEffect(() => () => geom?.dispose(), [geom]);
  if (!geom) return null;

  let color: string = COLORS.plain;
  let opacity = traceActive ? 0 : 0.1;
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
        // Route through the shared hover-pick commit (mirrors Revolves2D) so a
        // click resolves to whatever Tab last highlighted, not whichever
        // coincident-Z mesh the raycaster hits first.
        onClick: (e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          commitPick(e.nativeEvent.shiftKey, e.nativeEvent.clientX, e.nativeEvent.clientY);
        },
      };

  return (
    <mesh geometry={geom} position={[0, 0, Z]} renderOrder={-1} frustumCulled={false} {...handlers}>
      <meshBasicMaterial color={color} transparent opacity={opacity} depthWrite={false} />
    </mesh>
  );
};

export const ImportedModels2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const revealHidden = useTileReveal();
  const activeLevelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const focusActive = useStore((s) => s.objectMemberFocus !== null);

  // Interactive only at top level with no group/terrain context open (v60 focus
  // dims them too) — the same rule as Revolves2D.
  const modelActive = activeGroupId === null && activeTerrainId === null && !revealHidden && !focusActive;
  const levelIndex = buildLevelIndex(model);
  const onLevel = (el: LevelVisible) => !modelActive || isShownOnLevel(el, activeLevelId, levelIndex);
  // A model of another storey that the plan cut draws here (the pick offers it too).
  const cutDrawn = usePlanCutDrawnIds(modelActive);
  const reno = useRenoContext(!modelActive);

  const shown = Object.values(model.importedModels).filter(
    (im) => (onLevel(im) || !!cutDrawn?.has(im.id)) && !isRenoHidden(im, reno) && !isLayerHidden(im.layerId, hiddenLayerIds),
  );

  return (
    <>
      {shown.map((im) => (
        <ImportedFootprint
          key={im.id}
          im={im}
          dimmed={!modelActive}
          renoFill={renoStyle(statusOf(im), reno)?.fillColor}
        />
      ))}
    </>
  );
};
