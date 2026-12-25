/**
 * Plan **footprints** of sweeps and lofts (G34): the pick surface, drawn as a
 * translucent clickable fill under the projected linework (`Projections2D`
 * draws the body's lines). Mirrors `ImportedModels2D`: the footprint is the
 * core's `sweepFootprint` / `loftFootprint` (the same ring `pickCandidatesAt`
 * tests), and a click routes through `commitPick` so Tab and pending gestures
 * behave as for every other element. Interactive at top level only; inside a
 * group or terrain context (or an object-editor focus) they render faint and inert.
 */

import { useEffect, useMemo } from 'react';
import { triangulateFlat } from '@core/blocks/polygon-triangulation-2d';
import * as THREE from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import {
  type Id,
  type LevelVisible,
  type RenovationAware,
  sweepFootprint,
  loftFootprint,
  isRenoHidden,
  isLayerHidden,
  isShownOnLevel,
  buildLevelIndex,
  renoStyle,
  statusOf,
} from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';
import { usePlanCutOn, usePlanCutDrawnIds } from './PlanCut2D';
import { useStore } from '@state/store';
import { useTileLevelId, useTileReveal } from '../tileContext';
import { COLORS } from '../edgeStyle';
import { useRenoContext } from '../useRenoContext';
import { usePreselectedSolidKind } from './usePreselect';
import { activeTraceOf } from '@state/workingCopy';

const Z = -0.5; // behind edges (z=0) + vertices, in front of the marquee back-plane (z=-1)

const buildFootprintGeometry = (ring: Vec2[]): THREE.BufferGeometry | null => {
  if (ring.length < 3) return null;
  const flat: number[] = [];
  for (const p of ring) flat.push(p[0], p[1]);
  const tris = triangulateFlat(flat, []);
  if (tris.length === 0) return null;
  const positions = new Float32Array(ring.length * 3);
  for (let i = 0; i < ring.length; i++) {
    positions[i * 3] = ring[i][0];
    positions[i * 3 + 1] = ring[i][1];
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setIndex(new THREE.BufferAttribute(new Uint32Array(tris), 1));
  return geom;
};

const Footprint = ({ kind, id, ring, dimmed, renoFill }: { kind: 'sweep' | 'loft'; id: Id; ring: Vec2[]; dimmed: boolean; renoFill?: string }) => {
  const commitPick = useStore((s) => s.commitPick);
  const selected = useStore((s) => s.selection?.kind === kind && s.selection.id === id);
  const planCut = usePlanCutOn();
  const traceActive = useStore((s) => !!activeTraceOf(s)) || planCut;
  const preselected = usePreselectedSolidKind(kind, id);
  const geom = useMemo(() => buildFootprintGeometry(ring), [ring]);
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
      <meshBasicMaterial color={color} transparent opacity={opacity} depthWrite={false} />
    </mesh>
  );
};

export const SweepsLofts2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const revealHidden = useTileReveal();
  const activeLevelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const hiddenElementIds = useStore((s) => s.hiddenElementIds);
  const focusActive = useStore((s) => s.objectMemberFocus !== null);

  const modelActive = activeGroupId === null && activeTerrainId === null && !revealHidden && !focusActive;
  const reno = useRenoContext(!modelActive);
  // A sweep or loft of another storey that the plan cut draws here (the pick offers it too).
  const cutDrawn = usePlanCutDrawnIds(modelActive);

  const shown = useMemo(() => {
    const levelIndex = buildLevelIndex(model);
    const onLevel = (el: LevelVisible & { id: Id }) =>
      !modelActive || isShownOnLevel(el, activeLevelId, levelIndex) || !!cutDrawn?.has(el.id);
    const out: { kind: 'sweep' | 'loft'; id: Id; ring: Vec2[]; renoFill?: string }[] = [];
    const visible = (el: LevelVisible & RenovationAware & { id: Id; layerId?: Id }) =>
      onLevel(el) && !isRenoHidden(el, reno) && !isLayerHidden(el.layerId, hiddenLayerIds) && !hiddenElementIds?.[el.id];
    for (const sw of Object.values(model.sweeps)) {
      if (!visible(sw)) continue;
      out.push({ kind: 'sweep', id: sw.id, ring: sweepFootprint(model, sw), renoFill: renoStyle(statusOf(sw), reno)?.fillColor });
    }
    for (const lf of Object.values(model.lofts)) {
      if (!visible(lf)) continue;
      out.push({ kind: 'loft', id: lf.id, ring: loftFootprint(model, lf), renoFill: renoStyle(statusOf(lf), reno)?.fillColor });
    }
    return out;
  }, [model, modelActive, activeLevelId, reno, hiddenLayerIds, hiddenElementIds, cutDrawn]);

  return (
    <>
      {shown.map((f) => (
        <Footprint key={f.id} kind={f.kind} id={f.id} ring={f.ring} dimmed={!modelActive} renoFill={f.renoFill} />
      ))}
    </>
  );
};
