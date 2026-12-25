/**
 * Plant tool overlay for the 2D plan (v124), on the Column tool's model: while
 * the tool is armed a capture plane tracks the cursor, snapping as the plan's
 * line tools do; the crown and trunk preview at the cursor and every click
 * places one plant with the tool's values. Escape (globalKeys) ends the tool.
 */
import { useEffect, useMemo, useRef } from 'react';
import { Line } from '@react-three/drei';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import { genericSpecies, plantCrownRing, plantSpecies, plantTrunk, type Plant } from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import type { DxfSnapKind } from '@state/dxf/dxfPick';
import { useStore } from '@state/store';
import { COLORS } from '../edgeStyle';
import { CapturePlane } from './capturePlane';
import { otherPlanCommandRunning } from './commandActive';
import { usePlanSnap, SnapMarker } from './planSnap';

const ZP = 1; // capture plane: in front of the plan
const ZL = 0.35; // preview linework

type P3 = [number, number, number];
const closed = (ring: readonly Vec2[]): P3[] => [...ring, ring[0]].map((p): P3 => [p[0], p[1], ZL]);

export const PlantToolOverlay = () => {
  const tool = useStore((s) => s.plantTool);
  const { species, height, spread } = useStore((s) => s.toolDefaults.plant);
  const setCursor = useStore((s) => s.setPlantToolCursor);
  const click = useStore((s) => s.clickPlantTool);
  const cancel = useStore((s) => s.cancelPlantTool);
  const zoom = useThree((s) => s.camera.zoom) || 1;
  // Another command taking the plan (Wall, Move, Measure...) ends this tool.
  const displaced = useStore((s) => !!s.plantTool && otherPlanCommandRunning(s, 'plantTool'));
  useEffect(() => {
    if (displaced) cancel();
  }, [displaced, cancel]);

  const planSnap = usePlanSnap({ modelGeometry: true });
  const snapKindRef = useRef<DxfSnapKind | null>(null);
  const cursor = tool?.cursor ?? null;
  const rings = useMemo(() => {
    if (!cursor) return null;
    const s = plantSpecies(species) ?? genericSpecies('tree');
    const ghost: Plant = { id: 'plant-preview', speciesId: s.id, form: s.form, position: cursor, height, spread, seed: 0 };
    const trunk = plantTrunk(ghost);
    return [closed(plantCrownRing(ghost)), ...(trunk ? [closed(plantCrownRing({ ...ghost, spread: trunk }))] : [])];
  }, [cursor, species, height, spread]);

  if (!tool) return null;
  const resolve = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): [number, number] => {
    const r = planSnap.resolve([e.point.x, e.point.y]);
    snapKindRef.current = r.kind;
    return r.active;
  };
  return (
    <>
      <CapturePlane
        z={ZP}
        onPointerMove={(e: ThreeEvent<PointerEvent>) => setCursor(resolve(e))}
        onClick={(e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          click(resolve(e));
        }}
      />
      {rings?.map((ring, i) => (
        <Line key={i} points={ring} color={COLORS.preselect} lineWidth={2} />
      ))}
      {cursor && snapKindRef.current && <SnapMarker p={cursor} kind={snapKindRef.current} zoom={zoom} />}
    </>
  );
};
