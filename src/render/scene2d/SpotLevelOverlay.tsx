/**
 * The Spot level tool on a plan (v94, gap G16). The cursor snaps like the
 * Dimension tool (model vertices and edges, the origin, an underlay) and
 * shows the RL it would read there; a click places a spot level on the
 * active storey, and the tool stays armed. Escape ends it (globalKeys).
 */
import { useRef } from 'react';
import { Html } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import { formatRL, isRoofPlanView, spotLevelHeight } from '@core/index';
import { useTileView } from '../tileContext';
import { useStore } from '@state/store';
import { type DxfSnapKind } from '@state/dxf/dxfPick';
import { usePlanSnap, SnapMarker } from './planSnap';
import { CapturePlane } from './capturePlane';

const ZP = 1;
const ZL = 0.32;

export const SpotLevelOverlay = () => {
  const tool = useStore((s) => (s.levelTool?.kind === 'spotLevel' ? s.levelTool : null));
  const model = useStore((s) => s.model);
  const levelId = useStore((s) => s.activeLevelId);
  const view = useTileView();
  const { zoom, resolve } = usePlanSnap({ modelGeometry: true });
  const snapKind = useRef<DxfSnapKind | null>(null);
  if (!tool) return null;

  const drive = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): [number, number] => {
    const { active, kind } = resolve([e.point.x, e.point.y]);
    snapKind.current = kind;
    useStore.getState().levelToolCursor(active);
    return active;
  };
  const cursor = tool.cursor && !tool.hostViewId ? tool.cursor : null;
  const reading = cursor
    ? spotLevelHeight(model, cursor, levelId ?? undefined, { viewCutHeight: view?.cutHeight, roofPlan: isRoofPlanView(view) })
    : null;

  return (
    <>
      <CapturePlane
        z={ZP}
        onPointerMove={(e: ThreeEvent<PointerEvent>) => drive(e)}
        onClick={(e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          useStore.getState().placeLevelToolPoint(drive(e));
        }}
      />
      {cursor && snapKind.current && <SnapMarker p={cursor} kind={snapKind.current} zoom={zoom} />}
      {cursor && (
        <Html wrapperClass="plan-html" position={[cursor[0] + 16 / zoom, cursor[1] + 16 / zoom, ZL]} center style={{ pointerEvents: 'none' }}>
          <div className="measure-label">{reading ? formatRL(model, reading.z) : 'RL ?'}</div>
        </Html>
      )}
    </>
  );
};
