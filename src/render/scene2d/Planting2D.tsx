/**
 * Plants in plan (v124): each one's symbol (crown, trunk, and the mark of a
 * tree to keep or to remove), batched as the placed objects' symbols are, and
 * a clickable crown area. The symbol is core's `plantSymbol`, the same paths
 * the sheet prints (planPrint.ts), so screen and paper agree.
 *
 * A click goes through `commitPick`, so a crown over a wall or a slab leaves
 * the pick order (and Tab) to `pickCandidatesAt`.
 */
import { memo, useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import { SYMBOL_INK, plantCrownRing, plantSymbol, plantsOnPlan, renoStyle, statusOf, type Id, type Plant } from '@core/index';
import { useStore, isMultiSelected } from '@state/store';
import { COLORS } from '../edgeStyle';
import { useTileLevelId, useTileReveal } from '../tileContext';
import { useRenoContext } from '../useRenoContext';
import { PlanBatch2D } from './PlanBatch2D';
import { PlanSymbolView, symbolGeomOf, type SymbolGeom } from './PlanSymbols2D';
import { usePreselectedSolidKind } from './usePreselect';

const Z = -0.52; // over the crown fills, behind edges (z 0)

const geomCache = new WeakMap<Plant, SymbolGeom>();
const plantGeom = (p: Plant): SymbolGeom => {
  const hit = geomCache.get(p);
  if (hit) return hit;
  const out = symbolGeomOf(plantSymbol(p));
  geomCache.set(p, out);
  return out;
};

const crownGeometry = (p: Plant): THREE.BufferGeometry => {
  const ring = plantCrownRing(p);
  const positions = new Float32Array(ring.length * 3);
  ring.forEach((q, i) => positions.set([q[0], q[1], 0], i * 3));
  const index: number[] = [];
  for (let i = 1; i + 1 < ring.length; i++) index.push(0, i, i + 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setIndex(index);
  return g;
};

const Crown = memo(function Crown({ plant, dimmed }: { plant: Plant; dimmed: boolean }) {
  const commitPick = useStore((s) => s.commitPick);
  const selected = useStore((s) => (s.selection?.kind === 'plant' && s.selection.id === plant.id) || isMultiSelected(s.multiSelection, 'plant', plant.id));
  const preselected = usePreselectedSolidKind('plant', plant.id);
  const geom = useMemo(() => crownGeometry(plant), [plant]);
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
      <meshBasicMaterial color={selected ? COLORS.selected : COLORS.preselect} transparent opacity={!lit ? 0 : selected ? 0.2 : 0.22} depthWrite={false} />
    </mesh>
  );
});

export const Planting2D = () => {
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

  const drawn = useMemo(() => {
    // Largest crown first, so a shrub under a tree draws and picks over it.
    const out: { id: Id; plant: Plant; geom: SymbolGeom; color: string }[] = [];
    for (const plant of plantsOnPlan(model, levelId, hiddenLayerIds, reno)) {
      if (hiddenElementIds?.[plant.id]) continue;
      out.push({ id: plant.id, plant, geom: plantGeom(plant), color: renoStyle(statusOf(plant), reno)?.color ?? SYMBOL_INK });
    }
    return out;
  }, [model, levelId, hiddenLayerIds, hiddenElementIds, reno]);

  if (drawn.length === 0) return null;
  const opacity = modelActive ? 1 : 0.35;
  return (
    <>
      <PlanBatch2D name="plants">
        {drawn.map((d) => (
          <PlanSymbolView key={d.id} geom={d.geom} color={d.color} opacity={opacity} />
        ))}
      </PlanBatch2D>
      {drawn.map((d) => (
        <Crown key={d.id} plant={d.plant} dimmed={!modelActive} />
      ))}
    </>
  );
};
