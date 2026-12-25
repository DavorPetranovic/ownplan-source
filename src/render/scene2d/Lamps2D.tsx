/**
 * Lamps in plan (v126): each one's symbol, batched as the plants' symbols are,
 * and a clickable area on it. The symbol is core's `lampSymbol`, the same paths
 * the sheet prints (planPrint.ts), so screen and paper agree. A lamp switched
 * off draws the same: the plan shows what hangs there.
 */
import { memo, useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import { SYMBOL_INK, lampRing, lampSymbol, lampsOnPlan, renoStyle, statusOf, type Lamp } from '@core/index';
import { useStore, isMultiSelected } from '@state/store';
import { COLORS } from '../edgeStyle';
import { useTileLevelId, useTileReveal } from '../tileContext';
import { useRenoContext } from '../useRenoContext';
import { PlanBatch2D } from './PlanBatch2D';
import { PlanSymbolView, symbolGeomOf, type SymbolGeom } from './PlanSymbols2D';
import { usePreselectedSolidKind } from './usePreselect';

const Z = -0.5; // over the fills and the crowns, behind edges (z 0)

const geomCache = new WeakMap<Lamp, SymbolGeom>();
const lampGeom = (l: Lamp): SymbolGeom => {
  const hit = geomCache.get(l);
  if (hit) return hit;
  const out = symbolGeomOf(lampSymbol(l));
  geomCache.set(l, out);
  return out;
};

const areaGeometry = (l: Lamp): THREE.BufferGeometry => {
  const ring = lampRing(l);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(ring.flatMap((q) => [q[0], q[1], 0])), 3));
  g.setIndex(ring.slice(2).flatMap((_, i) => [0, i + 1, i + 2]));
  return g;
};

const Area = memo(function Area({ lamp, dimmed }: { lamp: Lamp; dimmed: boolean }) {
  const commitPick = useStore((s) => s.commitPick);
  const selected = useStore((s) => (s.selection?.kind === 'lamp' && s.selection.id === lamp.id) || isMultiSelected(s.multiSelection, 'lamp', lamp.id));
  const preselected = usePreselectedSolidKind('lamp', lamp.id);
  const geom = useMemo(() => areaGeometry(lamp), [lamp]);
  useEffect(() => () => geom.dispose(), [geom]);
  const lit = !dimmed && (selected || preselected);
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
      <meshBasicMaterial color={selected ? COLORS.selected : COLORS.preselect} transparent opacity={!lit ? 0 : 0.45} depthWrite={false} />
    </mesh>
  );
});

export const Lamps2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const focusActive = useStore((s) => s.objectMemberFocus !== null);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const hiddenElementIds = useStore((s) => s.hiddenElementIds);
  const revealHidden = useTileReveal();
  const levelId = useTileLevelId();
  const modelActive = activeGroupId === null && activeTerrainId === null && !revealHidden && !focusActive;
  const reno = useRenoContext(!modelActive);

  const drawn = useMemo(
    () =>
      lampsOnPlan(model, levelId, hiddenLayerIds, reno)
        .filter((l) => !hiddenElementIds?.[l.id])
        .map((lamp) => ({ lamp, geom: lampGeom(lamp), color: renoStyle(statusOf(lamp), reno)?.color ?? SYMBOL_INK })),
    [model, levelId, hiddenLayerIds, hiddenElementIds, reno],
  );

  if (drawn.length === 0) return null;
  return (
    <>
      <PlanBatch2D name="lamps">
        {drawn.map((d) => (
          <PlanSymbolView key={d.lamp.id} geom={d.geom} color={d.color} opacity={modelActive ? 1 : 0.35} />
        ))}
      </PlanBatch2D>
      {drawn.map((d) => (
        <Area key={d.lamp.id} lamp={d.lamp} dimmed={!modelActive} />
      ))}
    </>
  );
};
