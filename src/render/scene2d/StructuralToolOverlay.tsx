/**
 * Beam / Column tool overlay for the 2D plan (v82), on the Stair tool's model.
 * While the tool is armed a capture plane tracks the cursor, snapping like the
 * plan's line tools (model geometry, walls, stairs and other members included).
 * Column: the profile previews at the cursor and every click places one.
 * Beam: the first click sets the start; after it the beam previews from the
 * start to the cursor (locked to the axes within 4 degrees, as it will be
 * placed) and the second click places it, chaining the next beam from its end.
 * The ghost is drawn by `structuralPlan` from a temporary record carrying the
 * tool's values (`toolDefaults.beam` / `.column`), so it matches what lands.
 * Escape (globalKeys) drops a beam's start, then ends the tool.
 */
import { useEffect, useMemo, useRef } from 'react';
import { Line } from '@react-three/drei';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import { isCardinalPoint, structuralPlan, type StructuralMember } from '@core/index';
import type { DxfSnapKind } from '@state/dxf/dxfPick';
import { useStore } from '@state/store';
import { beamEndAt } from '@state/slices/structural';
import { COLORS } from '../edgeStyle';
import { CapturePlane } from './capturePlane';
import { otherPlanCommandRunning } from './commandActive';
import { usePlanSnap, SnapMarker } from './planSnap';

const ZP = 1; // capture plane: in front of the plan
const ZL = 0.35; // preview linework

type Pt = [number, number];
type P3 = [number, number, number];

export const StructuralToolOverlay = () => {
  const tool = useStore((s) => s.structuralTool);
  const beam = useStore((s) => s.toolDefaults.beam);
  const column = useStore((s) => s.toolDefaults.column);
  const levels = useStore((s) => s.model.levels);
  const sectionProfiles = useStore((s) => s.model.sectionProfiles);
  const levelId = useStore((s) => s.activeLevelId);
  const setCursor = useStore((s) => s.setStructuralToolCursor);
  const click = useStore((s) => s.clickStructuralTool);
  const cancel = useStore((s) => s.cancelStructuralTool);
  const zoom = useThree((s) => s.camera.zoom) || 1;
  // Another command taking the plan (Wall, Move, Measure...) ends this tool.
  const displaced = useStore((s) => !!s.structuralTool && otherPlanCommandRunning(s, 'structuralTool'));
  useEffect(() => {
    if (displaced) cancel();
  }, [displaced, cancel]);

  const planSnap = usePlanSnap({ modelGeometry: true });
  const snapKindRef = useRef<DxfSnapKind | null>(null);

  const kind = tool?.kind ?? null;
  const start = tool?.start ?? null;
  const cursor = tool?.cursor ?? null;
  const preview = useMemo(() => {
    if (!kind || !cursor) return null;
    let ghost: StructuralMember;
    if (kind === 'beam') {
      // Before the first click there is no line yet: the snap marker is the preview.
      if (!start) return null;
      const end = beamEndAt(start, cursor);
      if (Math.hypot(end[0] - start[0], end[1] - start[1]) < 1) return null;
      ghost = {
        id: 'structural-preview',
        name: '',
        kind: 'beam',
        start,
        end,
        startZ: beam.startZ,
        endZ: beam.endZ,
        ...(beam.sectionProfileId ? { sectionProfileId: beam.sectionProfileId } : {}),
        ...(isCardinalPoint(beam.anchor) ? { anchor: beam.anchor } : {}),
        roll: beam.roll,
        mirrored: beam.mirrored,
        ...(levelId ? { levelId } : {}),
      };
    } else {
      ghost = {
        id: 'structural-preview',
        name: '',
        kind: 'column',
        position: cursor,
        rotation: column.rotation,
        baseOffset: column.baseOffset,
        topLinked: column.topLinked,
        ...(column.topLevelId ? { topLevelId: column.topLevelId } : {}),
        topOffset: column.topOffset,
        height: column.height,
        ...(column.sectionProfileId ? { sectionProfileId: column.sectionProfileId } : {}),
        ...(isCardinalPoint(column.anchor) ? { anchor: column.anchor } : {}),
        mirrored: column.mirrored,
        ...(levelId ? { levelId } : {}),
      };
    }
    const plan = structuralPlan({ levels, sectionProfiles }, ghost);
    if (!plan) return null;
    const outlines: P3[][] = plan.rings
      .filter((ring) => ring.length >= 2)
      .map((ring) => [...ring, ring[0]].map((p): P3 => [p[0], p[1], ZL]));
    const axis: P3[] = kind === 'beam' ? plan.axis.map((p): P3 => [p[0], p[1], ZL]) : [];
    return { outlines, axis };
  }, [kind, start, cursor, beam, column, levels, sectionProfiles, levelId]);

  if (!tool) return null;
  const resolve = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): Pt => {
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
      {preview && (
        <>
          {preview.outlines.map((ring, i) => (
            <Line key={i} points={ring} color={COLORS.preselect} lineWidth={2} />
          ))}
          {preview.axis.length === 2 && <Line points={preview.axis} color={COLORS.preselect} lineWidth={1} dashed dashSize={200} gapSize={100} />}
        </>
      )}
      {cursor && snapKindRef.current && <SnapMarker p={cursor} kind={snapKindRef.current} zoom={zoom} />}
    </>
  );
};
