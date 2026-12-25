/**
 * Planting areas in plan (v124): a pale fill, the outline and the marks of what
 * grows there (core's `plantingAreaPlan`, the lines the sheet and the DXF get
 * too), under everything built. Clicks go through `commitPick`, so a wall or a
 * tree over the area keeps the pick order.
 *
 * A selected area shows its outline with the shared ring handles: drag a corner
 * to move it, drag a midpoint to add one, double click a corner to delete it,
 * click it for its palette. A drag is a draft, written once on release.
 */
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Line } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import {
  PLANTING_PLAN_FILL,
  PLANTING_PLAN_INK,
  PLANTING_PLAN_OPACITY,
  plantingAreaPlan,
  plantingAreasOnPlan,
  renoStyle,
  statusOf,
  type PlantingArea,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { useStore, isMultiSelected } from '@state/store';
import { insertedOutlineVertex, movedOutlineVertex } from '@state/slices/planRegions';
import { SELF_CROSSING_NOTICE } from '@state/slices/draw';
import { COLORS } from '../edgeStyle';
import { useTileLevelId, useTileReveal } from '../tileContext';
import { useRenoContext } from '../useRenoContext';
import { BatchLine, PlanBatch2D } from './PlanBatch2D';
import type { P3 } from './planBatch';
import { RingEditHandles, type Pt } from './RingEditHandles';
import { roomFillGeometry } from './Rooms2D';
import { isCommandActive2d } from './commandActive';

const Z_FILL = -0.65; // over the terrain (-0.7), under slab fills (-0.6)
const Z_LINE = 0.02;
const Z_PRE = 0.3; // pre-highlight: above the plan linework, below the handles

const segments = (lines: readonly [Vec2, Vec2][]): P3[] => lines.flatMap(([a, b]) => [[a[0], a[1], Z_LINE] as P3, [b[0], b[1], Z_LINE] as P3]);

const lineCache = new WeakMap<PlantingArea, { outline: P3[]; marks: P3[] }>();
const linesOf = (a: PlantingArea) => {
  const hit = lineCache.get(a);
  if (hit) return hit;
  const plan = plantingAreaPlan(a);
  const out = { outline: segments(plan.outline), marks: segments(plan.marks) };
  lineCache.set(a, out);
  return out;
};

const AreaFill = memo(function AreaFill({ area, color, dimmed }: { area: PlantingArea; color: string; dimmed: boolean }) {
  const commitPick = useStore((s) => s.commitPick);
  const selected = useStore((s) => (s.selection?.kind === 'plantingArea' && s.selection.id === area.id) || isMultiSelected(s.multiSelection, 'plantingArea', area.id));
  const lit = useStore((s) => {
    const c = s.hover?.candidates[s.hover.index];
    return c?.kind === 'plantingArea' && c.id === area.id;
  });
  const rings = plantingAreaPlan(area).rings;
  const geom = useMemo(() => roomFillGeometry(rings[0], rings.slice(1)), [rings]);
  useEffect(() => () => geom?.dispose(), [geom]);
  if (!geom) return null;
  const on = !dimmed && (selected || lit);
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
    <mesh geometry={geom} position={[0, 0, Z_FILL]} renderOrder={-2} frustumCulled={false} {...handlers}>
      <meshBasicMaterial
        color={on ? (selected ? COLORS.selected : COLORS.preselect) : color}
        transparent
        opacity={on ? 0.25 : PLANTING_PLAN_OPACITY * (dimmed ? 0.35 : 1)}
        depthWrite={false}
      />
    </mesh>
  );
});

type Draft = { ring: number; index: number; pts: Pt[]; changed: boolean };

const AreaHandles = ({ area }: { area: PlantingArea }) => {
  const setRing = useStore((s) => s.setPlantingAreaRing);
  const deleteVertex = useStore((s) => s.deletePlantingAreaVertex);
  const setNotice = useStore((s) => s.setNotice);
  const openPalette = useStore((s) => s.openPalette);
  const draftRef = useRef<Draft | null>(null);
  const [draft, setDraftState] = useState<Draft | null>(null);
  const setDraft = (d: Draft | null) => {
    draftRef.current = d;
    setDraftState(d);
  };
  const own = plantingAreaPlan(area).rings as Pt[][];
  return (
    <RingEditHandles
      rings={draft ? own.map((r, i) => (i === draft.ring ? draft.pts : r)) : own}
      drag={draft ? { ring: draft.ring, index: draft.index } : null}
      isDragging={() => draftRef.current !== null}
      ringColor={() => COLORS.selected}
      onGrabVertex={(ring, index) => setDraft({ ring, index, pts: own[ring], changed: false })}
      onInsertVertex={(ring, edge, p) => {
        const next = insertedOutlineVertex(own[ring], edge, p);
        if (next) setDraft({ ring, index: edge + 1, pts: next as Pt[], changed: true });
      }}
      onDragTo={(p) => {
        const d = draftRef.current;
        const next = d && movedOutlineVertex(d.pts, d.index, p);
        if (next) setDraft({ ...d, pts: next as Pt[], changed: true });
      }}
      onRelease={() => {
        const d = draftRef.current;
        setDraft(null);
        if (d?.changed && !setRing(area.id, d.ring, d.pts)) setNotice(SELF_CROSSING_NOTICE);
      }}
      onClickVertex={(ring, vertex, x, y) => openPalette({ kind: 'plantingArea', id: area.id, ring, vertex }, x, y)}
      onDeleteVertex={(ring, index) => {
        setDraft(null);
        if (!deleteVertex(area.id, ring, index)) setNotice('An outline keeps at least 3 corners and never crosses itself.');
      }}
    />
  );
};

/** The edge or corner under the pointer, lit on its own. */
const PartHighlight = ({ areas }: { areas: readonly PlantingArea[] }) => {
  const part = useStore((s) => {
    const c = s.hover?.candidates[s.hover.index];
    if (c?.kind !== 'plantingArea' || (c.edge === undefined && c.vertex === undefined)) return null;
    return `${c.id}|${c.ring ?? 0}|${c.vertex !== undefined ? 'n' : 'e'}|${c.vertex ?? c.edge}`;
  });
  if (!part) return null;
  const [id, ringAt, kind, index] = part.split('|');
  const area = areas.find((a) => a.id === id);
  const ring = area && plantingAreaPlan(area).rings[Number(ringAt)];
  const a = ring?.[Number(index)];
  if (!ring || !a) return null;
  const b = ring[(Number(index) + 1) % ring.length];
  return kind === 'e' ? (
    <Line points={[[a[0], a[1], Z_PRE], [b[0], b[1], Z_PRE]]} color={COLORS.preselect} lineWidth={4} />
  ) : (
    <points key={part} position={[a[0], a[1], Z_PRE]}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[new Float32Array(3), 3]} />
      </bufferGeometry>
      <pointsMaterial color={COLORS.preselect} size={12} sizeAttenuation={false} />
    </points>
  );
};

export const PlantingAreas2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const focusActive = useStore((s) => s.objectMemberFocus !== null);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const hiddenElementIds = useStore((s) => s.hiddenElementIds);
  const idle = useStore((s) => !isCommandActive2d(s) && !s.crop);
  const selectedId = useStore((s) => (s.selection?.kind === 'plantingArea' ? s.selection.id : null));
  const revealHidden = useTileReveal();
  const levelId = useTileLevelId();
  const modelActive = activeGroupId === null && activeTerrainId === null && !revealHidden && !focusActive;
  const reno = useRenoContext(!modelActive);
  const areas = useMemo(
    () => plantingAreasOnPlan(model, levelId, hiddenLayerIds, reno).filter((a) => !hiddenElementIds?.[a.id]),
    [model, levelId, hiddenLayerIds, hiddenElementIds, reno],
  );
  if (areas.length === 0) return null;

  const opacity = modelActive ? 1 : 0.35;
  const selected = modelActive ? areas.find((a) => a.id === selectedId) : undefined;
  return (
    <>
      <PlanBatch2D name="planting-areas">
        {areas.map((a) => {
          const lines = linesOf(a);
          const color = renoStyle(statusOf(a), reno)?.color ?? PLANTING_PLAN_INK;
          return [
            <BatchLine key={`${a.id}:o`} points={lines.outline} segments color={a.id === selectedId ? COLORS.selected : color} lineWidth={1} transparent opacity={opacity} />,
            lines.marks.length > 0 && <BatchLine key={`${a.id}:m`} points={lines.marks} segments color={color} lineWidth={0.8} transparent opacity={opacity * 0.8} />,
          ];
        })}
      </PlanBatch2D>
      {areas.map((a) => (
        <AreaFill key={a.id} area={a} color={renoStyle(statusOf(a), reno)?.fillColor ?? PLANTING_PLAN_FILL[a.kind]} dimmed={!modelActive} />
      ))}
      {modelActive && <PartHighlight areas={areas} />}
      {selected && idle && <AreaHandles key={selected.id} area={selected} />}
    </>
  );
};
