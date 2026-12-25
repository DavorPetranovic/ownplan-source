/**
 * Door / Window tool overlay for the 2D plan (Dev Note 2026-11-13: "Door and
 * window as its own tool... still only to be inserted into wall"). While the
 * tool is armed a capture plane tracks the cursor; over a wall the opening is
 * previewed where a click would put it (`openingPlacementAt`): centred on the
 * cursor along the run, clamped to the run's ends. Red = the click is refused
 * (it would overlap another opening, or the run is too short). Off a wall
 * nothing is drawn and a click does nothing. A window is one click. A door is
 * two (Dev Note a50dc1c7): the first fixes it in the wall, then the preview
 * hangs it by the cursor (`doorHandingAt`: swing to the cursor's side of the
 * wall, hinge on the jamb at the cursor's end) and the second click places it.
 * The tool stays armed for the next opening; Escape drops a pending door,
 * then ends the tool.
 *
 * With Host None (v118) the cursor snaps like the structural tools and the
 * opening previews free: before the first click at the cursor, after it at
 * the fixed centre turned towards the cursor (`freeToolTurn`, the click's
 * rule), with a rubber band from the centre. Walls are ignored.
 */
import { useEffect, useMemo, useRef } from 'react';
import { Line } from '@react-three/drei';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import { openingQuad, openingSpanPoints, doorHandingAt, doorSwings, type FreeOpening, type WallOpening } from '@core/index';
import { freeToolTurn } from '@core/wall/freeOpenings';
import type { DxfSnapKind } from '@state/dxf/dxfPick';
import { useStore } from '@state/store';
import { freeToolSpec, openingToolPlacement } from '@state/slices/openings';
import { COLORS } from '../edgeStyle';
import { CapturePlane } from './capturePlane';
import { otherPlanCommandRunning } from './commandActive';
import { usePlanSnap, SnapMarker } from './planSnap';

const ZP = 1; // capture plane: in front of the plan
const ZL = 0.35; // preview linework
const REFUSED = '#ef4444';
const ARC_STEPS = 12;

type P3 = [number, number, number];

/** Plan linework of a free ghost: its frame quad, and a door's leaves and arcs (or a window's glazing line). */
const freeGhostLines = (model: Parameters<typeof openingQuad>[0], ghost: FreeOpening): { outline: P3[]; extra: P3[][] } | null => {
  const quad = openingQuad(model, ghost);
  if (!quad) return null;
  const at = (p: [number, number]): P3 => [p[0], p[1], ZL];
  const outline: P3[] = [...quad.corners, quad.corners[0]].map(at);
  const extra: P3[][] = [];
  if (ghost.kind === 'door') {
    for (const s of doorSwings(model, ghost)) extra.push(s.leaf.map(at), s.arc.map(at));
  } else {
    const [j0, j1] = quad.jambs;
    extra.push([at([(j0[0][0] + j0[1][0]) / 2, (j0[0][1] + j0[1][1]) / 2]), at([(j1[0][0] + j1[1][0]) / 2, (j1[0][1] + j1[1][1]) / 2])]);
  }
  return { outline, extra };
};

export const OpeningToolOverlay = () => {
  const tool = useStore((s) => s.openingTool);
  const model = useStore((s) => s.model);
  const activeLevelId = useStore((s) => s.activeLevelId);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const activeRenovationFilterId = useStore((s) => s.activeRenovationFilterId);
  const hiddenElementIds = useStore((s) => s.hiddenElementIds);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const toolDefaults = useStore((s) => s.toolDefaults);
  const workingRenovationStatus = useStore((s) => s.workingRenovationStatus);
  const setCursor = useStore((s) => s.setOpeningToolCursor);
  const placeOpeningAt = useStore((s) => s.placeOpeningAt);
  const cancel = useStore((s) => s.cancelOpeningTool);
  // Another command taking the plan (Wall, Move, Measure...) ends this tool.
  const displaced = useStore((s) => !!s.openingTool && otherPlanCommandRunning(s, 'openingTool'));
  useEffect(() => {
    if (displaced) cancel();
  }, [displaced, cancel]);

  const planSnap = usePlanSnap({ modelGeometry: true });
  const snapKindRef = useRef<DxfSnapKind | null>(null);
  const zoom = useThree((s) => s.camera.zoom) || 1;

  const cursor = tool?.cursor ?? null;
  const pending = tool?.pending ?? null;
  const free = !!tool && !!toolDefaults[tool.kind].standalone;
  const pendingFree = tool?.pendingFree ?? null;

  const freePreview = useMemo(() => {
    if (!tool || !free || !cursor) return null;
    const at = pendingFree?.at ?? cursor;
    const turn = pendingFree ? freeToolTurn(tool.kind, pendingFree.at, cursor) : null;
    const spec = freeToolSpec({ model, toolDefaults, activeLevelId, workingRenovationStatus }, tool.kind, tool.width, at, turn?.angle ?? 0);
    const ghost: FreeOpening = { id: 'opening-preview', ...spec, ...(turn?.flipSwing ? { flipSwing: true } : {}) };
    const lines = freeGhostLines(model, ghost);
    if (!lines) return null;
    const band: P3[] | null = pendingFree ? [[at[0], at[1], ZL], [cursor[0], cursor[1], ZL]] : null;
    return { ...lines, band };
  }, [tool, free, cursor, pendingFree, model, toolDefaults, activeLevelId, workingRenovationStatus]);

  const placement = useMemo(() => {
    if (!tool || !cursor || free) return null;
    // A placed door waiting for its second click: fixed in the wall, hung by the cursor.
    if (pending) return { spec: pending, reason: null, ...doorHandingAt(model, pending, cursor) };
    const view = { model, activeLevelId, hiddenLayerIds, activeRenovationFilterId, hiddenElementIds, activeGroupId, activeTerrainId };
    const p = openingToolPlacement(view, cursor, tool.kind, tool.width);
    return p ? { ...p, flipHinge: false } : null;
  }, [tool, free, pending, cursor, model, activeLevelId, hiddenLayerIds, activeRenovationFilterId, hiddenElementIds, activeGroupId, activeTerrainId]);

  const preview = useMemo(() => {
    if (!placement) return null;
    const ghost: WallOpening = { id: 'opening-preview', ...placement.spec };
    const quad = openingQuad(model, ghost);
    const span = openingSpanPoints(model, ghost);
    if (!quad || !span) return null;
    const outline: P3[] = [...quad.corners, quad.corners[0]].map((p) => [p[0], p[1], ZL]);
    const extra: P3[][] = [];
    if (ghost.kind === 'door') {
      // Leaf on the hinge jamb, swung to the cursor's side, and its quarter arc.
      const swing = placement.flipSwing ? -1 : 1;
      const n: [number, number] = [quad.normal[0] * swing, quad.normal[1] * swing];
      const hinge = placement.flipHinge ? span.end : span.start;
      const d: [number, number] = placement.flipHinge ? [-quad.dir[0], -quad.dir[1]] : [quad.dir[0], quad.dir[1]];
      const w = ghost.width;
      const arc: P3[] = [];
      for (let i = 0; i <= ARC_STEPS; i++) {
        const a = ((Math.PI / 2) * i) / ARC_STEPS;
        arc.push([
          hinge[0] + (d[0] * Math.cos(a) + n[0] * Math.sin(a)) * w,
          hinge[1] + (d[1] * Math.cos(a) + n[1] * Math.sin(a)) * w,
          ZL,
        ]);
      }
      extra.push([[hinge[0], hinge[1], ZL], arc[ARC_STEPS]], arc);
    } else {
      // Glazing line along the middle of the band.
      const [j0, j1] = quad.jambs;
      extra.push([
        [(j0[0][0] + j0[1][0]) / 2, (j0[0][1] + j0[1][1]) / 2, ZL],
        [(j1[0][0] + j1[1][0]) / 2, (j1[0][1] + j1[1][1]) / 2, ZL],
      ]);
    }
    return { outline, extra, color: placement.reason ? REFUSED : COLORS.preselect };
  }, [placement, model]);

  if (!tool) return null;
  // Host None snaps to the model like the structural tools; in a wall the band decides.
  const resolve = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): [number, number] => {
    if (!free) return [e.point.x, e.point.y];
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
          placeOpeningAt(resolve(e));
        }}
      />
      {freePreview && (
        <>
          <Line points={freePreview.outline} color={COLORS.preselect} lineWidth={2} />
          {freePreview.extra.map((pts, i) => (
            <Line key={i} points={pts} color={COLORS.preselect} lineWidth={1.5} />
          ))}
          {freePreview.band && <Line points={freePreview.band} color={COLORS.preselect} lineWidth={1} dashed dashSize={200} gapSize={100} />}
        </>
      )}
      {free && cursor && snapKindRef.current && <SnapMarker p={cursor} kind={snapKindRef.current} zoom={zoom} />}
      {preview && (
        <>
          <Line points={preview.outline} color={preview.color} lineWidth={2} />
          {preview.extra.map((pts, i) => (
            <Line key={i} points={pts} color={preview.color} lineWidth={1.5} />
          ))}
        </>
      )}
    </>
  );
};
