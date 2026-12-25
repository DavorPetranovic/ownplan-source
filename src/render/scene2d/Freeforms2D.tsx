/**
 * Plan **area** of free forms (v119): the pick surface, drawn as a translucent
 * clickable fill under the projected linework (`Projections2D` draws the
 * body's lines, as it does for a loft). Mirrors `SweepsLofts2D`. The area is
 * the core's `freeformPlanTriangles`, the same triangles `pickCandidatesAt`
 * tests, so what picks is what is drawn. A click routes through `commitPick`
 * so Tab and pending gestures behave as for every other element. Interactive
 * at top level only; inside a group or terrain context (or an object-editor
 * focus) they render faint and inert, and while one free form is open for
 * editing the others do.
 */

import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import {
  type Freeform,
  type Id,
  type LevelVisible,
  freeformPlanTriangles,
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
import { usePreselectedSolidKind } from './usePreselect';
import { activeTraceOf } from '@state/workingCopy';

const Z = -0.5; // behind edges (z=0) + vertices, in front of the marquee back-plane (z=-1)

/** The plan triangles as a flat fill at z=0, or null when the free form has no plan area. */
const buildAreaGeometry = (tris: Float64Array): THREE.BufferGeometry | null => {
  if (tris.length < 6) return null;
  const count = tris.length / 2;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = tris[i * 2];
    positions[i * 3 + 1] = tris[i * 2 + 1];
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return geom;
};

const Area = ({ ff, dimmed, renoFill }: { ff: Freeform; dimmed: boolean; renoFill?: string }) => {
  const commitPick = useStore((s) => s.commitPick);
  const selected = useStore(
    (s) => (s.selection?.kind === 'freeform' && s.selection.id === ff.id) || isMultiSelected(s.multiSelection, 'freeform', ff.id),
  );
  const planCut = usePlanCutOn();
  const traceActive = useStore((s) => !!activeTraceOf(s)) || planCut;
  const preselected = usePreselectedSolidKind('freeform', ff.id);
  const geom = useMemo(() => buildAreaGeometry(freeformPlanTriangles(ff)), [ff]);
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
        onClick: (e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          commitPick(e.nativeEvent.shiftKey, e.nativeEvent.clientX, e.nativeEvent.clientY);
        },
      };

  return (
    <mesh geometry={geom} position={[0, 0, Z]} renderOrder={-1} frustumCulled={false} {...handlers}>
      {/* Both sides: a sheet's face may look down. */}
      <meshBasicMaterial color={color} transparent opacity={opacity} depthWrite={false} side={THREE.DoubleSide} />
    </mesh>
  );
};

export const Freeforms2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const freeformEditId = useStore((s) => s.freeformEditId);
  const revealHidden = useTileReveal();
  const activeLevelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const hiddenElementIds = useStore((s) => s.hiddenElementIds);
  const focusActive = useStore((s) => s.objectMemberFocus !== null);

  const modelActive = activeGroupId === null && activeTerrainId === null && !revealHidden && !focusActive;
  const reno = useRenoContext(!modelActive);
  // A free form of another storey that the plan cut draws here (the pick offers it too).
  const cutDrawn = usePlanCutDrawnIds(modelActive);

  const shown = useMemo(() => {
    const levelIndex = buildLevelIndex(model);
    const onLevel = (el: LevelVisible & { id: Id }) =>
      !modelActive || isShownOnLevel(el, activeLevelId, levelIndex) || !!cutDrawn?.has(el.id);
    const out: { ff: Freeform; renoFill?: string }[] = [];
    for (const ff of Object.values(model.freeforms ?? {})) {
      if (!onLevel(ff) || isRenoHidden(ff, reno) || isLayerHidden(ff.layerId, hiddenLayerIds) || hiddenElementIds?.[ff.id]) continue;
      out.push({ ff, renoFill: renoStyle(statusOf(ff), reno)?.fillColor });
    }
    return out;
  }, [model, modelActive, activeLevelId, reno, hiddenLayerIds, hiddenElementIds, cutDrawn]);

  return (
    <>
      {shown.map(({ ff, renoFill }) => (
        <Area key={ff.id} ff={ff} dimmed={!modelActive || (freeformEditId !== null && freeformEditId !== ff.id)} renoFill={renoFill} />
      ))}
    </>
  );
};
