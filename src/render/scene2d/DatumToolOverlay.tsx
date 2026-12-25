/**
 * Object editor datums drawn like a line (Dev Note 2026-11-13: "Datums should be
 * drawable - like you draw reference planes in Revit").
 *
 * `DatumToolOverlay`: while the Datum tool is armed, two clicks in a Top, Front,
 * Side or Left tile draw a line; the datum is the axis-aligned plane that line
 * is the trace of (`datumFromLine`). The first click fixes where the plane is,
 * the second only says which way the line runs, so the rubber band locks to
 * horizontal or vertical. The tool stays armed; Escape ends it. Mounted in
 * every 2D tile (not under PlanInputOnly): it is native to elevations too.
 *
 * `ObjectDatumsTop2D`: the X and Y datums as dashed lines in the Top tile. The
 * elevations already draw the datums they cut (ObjectElevation2D); without
 * this a datum drawn in Top would not show where it was drawn.
 */
import { useEffect, useMemo, useRef } from 'react';
import { Line } from '@react-three/drei';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import { buildElevationScene, snapDatumPoint, datumViewOf } from '@core/index';
import { usePlanSnap, OriginMarker, SnapMarker } from './planSnap';
import type { DxfSnapKind } from '@state/dxf/dxfPick';
import { useStore } from '@state/store';
import { tileSketchPlane } from '@state/slices/tiles';
import { useTileId } from '../tileContext';
import { COLORS } from '../edgeStyle';
import { CapturePlane } from './capturePlane';
import { otherPlanCommandRunning } from './commandActive';

const DATUM_COLOR = '#ff3ea5'; // as ObjectElevation2D
const ZP = 1; // capture plane
const ZL = 0.35; // rubber band
const SNAP_PX = 10;

type Pt = [number, number];
type P3 = [number, number, number];

export const DatumToolOverlay = () => {
  const tileId = useTileId();
  const tool = useStore((s) => s.datumTool);
  const plane = useStore((s) => tileSketchPlane(s, tileId));
  const model = useStore((s) => s.model);
  const setCursor = useStore((s) => s.setDatumToolCursor);
  const click = useStore((s) => s.datumToolClick);
  const cancel = useStore((s) => s.cancelDatumTool);
  const zoom = useThree((s) => s.camera.zoom) || 1;
  // Another command taking the plan ends this tool.
  const displaced = useStore((s) => !!s.datumTool && otherPlanCommandRunning(s, 'datumTool'));
  useEffect(() => {
    if (displaced) cancel();
  }, [displaced, cancel]);

  // In Top the cursor snaps like any plan line (origin, geometry); in an
  // elevation to the origin, member corners, existing datums and the axes.
  const planSnap = usePlanSnap({ modelGeometry: true });
  const scene = useMemo(() => (tool && plane !== 'top' ? buildElevationScene(model, plane) : null), [tool, model, plane]);
  // What the cursor locked onto on the last move (drives the snap glyph); a ref,
  // read on the cursor re-render.
  const snapKindRef = useRef<DxfSnapKind | null>(null);
  if (!tool) return null;
  const resolve = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): Pt => {
    const p: Pt = [e.point.x, e.point.y];
    if (!scene) {
      const r = planSnap.resolve(p);
      snapKindRef.current = r.kind;
      return r.active;
    }
    const q = snapDatumPoint(scene, p, SNAP_PX / zoom) as Pt;
    // A point target moves both coordinates, a line (datum, axis) one.
    const moved = (q[0] !== p[0] ? 1 : 0) + (q[1] !== p[1] ? 1 : 0);
    snapKindRef.current = moved === 2 ? 'end' : moved === 1 ? 'line' : null;
    return q;
  };
  // The cursor of this tile (before the first click it follows the tile it is over).
  const here = tool.plane === plane ? tool.cursor : null;
  const atOrigin = !!here && here[0] === 0 && here[1] === 0;

  // The rubber band belongs to the tile the first click was in.
  const a = tool.plane === plane ? tool.a : null;
  const c = tool.plane === plane ? tool.cursor : null;
  let band: P3[] | null = null;
  if (a && c) {
    const horizontal = Math.abs(c[0] - a[0]) >= Math.abs(c[1] - a[1]);
    const len = Math.max(Math.abs(horizontal ? c[0] - a[0] : c[1] - a[1]), 40 / zoom);
    const sign = (horizontal ? c[0] - a[0] : c[1] - a[1]) < 0 ? -1 : 1;
    band = horizontal
      ? [[a[0] - sign * len * 0.15, a[1], ZL], [a[0] + sign * len * 1.15, a[1], ZL]]
      : [[a[0], a[1] - sign * len * 0.15, ZL], [a[0], a[1] + sign * len * 1.15, ZL]];
  }

  return (
    <>
      <CapturePlane
        z={ZP}
        onPointerMove={(e: ThreeEvent<PointerEvent>) => setCursor(resolve(e), plane)}
        onClick={(e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          click(resolve(e), plane);
        }}
      />
      {band && <Line points={band} color={COLORS.preselect} lineWidth={2} dashed dashSize={90} gapSize={60} />}
      {/* The origin as a snap target, lit when the cursor is locked on it, and
          the glyph of any other lock, as the plan's line tools show them. */}
      <OriginMarker origin={[0, 0]} cursor={here} zoom={zoom} />
      {here && !atOrigin && snapKindRef.current && <SnapMarker p={here} kind={snapKindRef.current} zoom={zoom} />}
    </>
  );
};

export const ObjectDatumsTop2D = () => {
  const tileId = useTileId();
  const isTop = useStore((s) => !!s.spaces[s.activeSpaceId]?.object && tileSketchPlane(s, tileId) === 'top');
  const model = useStore((s) => s.model);
  const selectedPlaneId = useStore((s) => s.selectedPlaneId);
  // The hover-pick pre-highlight (also what Tab has stepped to).
  const hoveredId = useStore((s) => {
    const c = s.hover ? s.hover.candidates[s.hover.index] : null;
    return c?.kind === 'datum' ? c.id : null;
  });
  const lines = useMemo(() => {
    if (!isTop || Object.keys(model.referencePlanes ?? {}).length === 0) return [];
    // Each datum as its quad projects into Top: X / Y datums edge-on (a line),
    // Z datums face-on (the quad's outline).
    const view = datumViewOf(model, 'top');
    const r = view.rect;
    const z = 0.02;
    const out: { id: string; points: P3[] }[] = view.lines.map((d) => ({
      id: d.id,
      points: d.orient === 'v' ? [[d.at, r.vMin, z], [d.at, r.vMax, z]] : [[r.hMin, d.at, z], [r.hMax, d.at, z]],
    }));
    for (const id of view.faces)
      out.push({ id, points: [[r.hMin, r.vMin, z], [r.hMax, r.vMin, z], [r.hMax, r.vMax, z], [r.hMin, r.vMax, z], [r.hMin, r.vMin, z]] });
    return out;
  }, [isTop, model]);
  if (lines.length === 0) return null;
  return (
    <>
      {lines.map((l) => (
        <Line
          key={l.id}
          points={l.points}
          color={l.id === selectedPlaneId ? COLORS.selected : l.id === hoveredId ? COLORS.preselect : DATUM_COLOR}
          lineWidth={1.5}
          dashed
          dashSize={90}
          gapSize={60}
        />
      ))}
    </>
  );
};
