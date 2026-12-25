/**
 * Plan regions (v73) as selectable, editable plan elements (Dev Notes a56e7cd0).
 * PlanCut2D draws every region's boundary as a thin dashed line; this layer adds
 * the interaction on top of it:
 *   - the hover-picked region's outline pre-highlights (pick: core/pick.ts);
 *   - the selected region shows its outline in the selection colour with the
 *     shared ring-edit handles (RingEditHandles, as the reference clip edit):
 *     drag a corner to move it, drag a midpoint diamond to add a corner,
 *     double-click a corner to delete it (a region keeps at least 3).
 * The drag is a local draft; releasing writes the outline once through
 * `updatePlanRegion`, so each gesture is a single undo step.
 * Shown only with the plan cut display on, at top level, on the region's storey.
 */

import { useRef, useState } from 'react';
import { Line } from '@react-three/drei';
import { useStore } from '@state/store';
import { insertedOutlineVertex, movedOutlineVertex } from '@state/slices/planRegions';
import { COLORS } from '../edgeStyle';
import { useTileLevelId } from '../tileContext';
import { usePlanCutOn } from './PlanCut2D';
import { isCommandActive2d } from './commandActive';
import { RingEditHandles, type Pt } from './RingEditHandles';

const Z_PRE = 0.3; // pre-highlight outline: above the plan linework, below handles

type Draft = { outline: Pt[]; index: number; changed: boolean };

/** The selected region's outline handles (mounted only while it is editable). */
const PlanRegionHandles = ({ regionId, outline }: { regionId: string; outline: Pt[] }) => {
  const updatePlanRegion = useStore((s) => s.updatePlanRegion);
  const deletePlanRegionVertex = useStore((s) => s.deletePlanRegionVertex);
  const setNotice = useStore((s) => s.setNotice);
  const openPalette = useStore((s) => s.openPalette);
  const draftRef = useRef<Draft | null>(null);
  const [draft, setDraftState] = useState<Draft | null>(null);
  const setDraft = (d: Draft | null) => {
    draftRef.current = d;
    setDraftState(d);
  };

  const rings: Pt[][] = [draft ? draft.outline : outline];
  return (
    <RingEditHandles
      rings={rings}
      drag={draft ? { ring: 0, index: draft.index } : null}
      isDragging={() => draftRef.current !== null}
      ringColor={() => COLORS.selected}
      onGrabVertex={(_ring, index) => setDraft({ outline: outline.map((p) => [p[0], p[1]] as Pt), index, changed: false })}
      onInsertVertex={(_ring, edgeIndex, p) => {
        const next = insertedOutlineVertex(outline, edgeIndex, p);
        if (next) setDraft({ outline: next as Pt[], index: edgeIndex + 1, changed: true });
      }}
      onDragTo={(p) => {
        const d = draftRef.current;
        if (!d) return;
        const next = movedOutlineVertex(d.outline, d.index, p);
        if (next) setDraft({ ...d, outline: next as Pt[], changed: true });
      }}
      onRelease={() => {
        const d = draftRef.current;
        setDraft(null);
        if (d?.changed) updatePlanRegion(regionId, { outline: d.outline });
      }}
      // A click on a corner (no drag) opens its palette: Move, Delete node.
      onClickVertex={(_ring, index, x, y) => openPalette({ kind: 'planRegion', id: regionId, vertex: index }, x, y)}
      onDeleteVertex={(_ring, index) => {
        setDraft(null);
        if (!deletePlanRegionVertex(regionId, index)) setNotice('A plan region keeps at least 3 corners.');
      }}
    />
  );
};

export const PlanRegions2D = () => {
  const planCut = usePlanCutOn();
  const levelId = useTileLevelId();
  const topLevel = useStore((s) => s.activeGroupId === null && s.activeTerrainId === null);
  const idle = useStore((s) => !isCommandActive2d(s) && !s.crop);
  const selectedId = useStore((s) => s.selectedPlanRegionId);
  const preId = useStore((s) => {
    const c = s.hover ? s.hover.candidates[s.hover.index] : null;
    return c?.kind === 'planRegion' ? c.id : null;
  });
  // The part of the outline the hover (or Tab) is on: one edge or one corner.
  const prePart = useStore((s) => {
    const c = s.hover ? s.hover.candidates[s.hover.index] : null;
    if (c?.kind !== 'planRegion') return null;
    return c.vertex !== undefined ? `n${c.vertex}` : c.edge !== undefined ? `e${c.edge}` : null;
  });
  const regions = useStore((s) => s.model.planRegions);
  if (!planCut || !topLevel || !regions) return null;

  const onStorey = (id: string | null) => {
    const r = id ? regions[id] : undefined;
    return r && r.levelId === levelId && r.outline.length >= 3 ? r : null;
  };
  const selected = onStorey(selectedId);
  const pre = preId !== selectedId ? onStorey(preId) : null;
  const partOf = onStorey(preId);
  const partIndex = prePart ? Number(prePart.slice(1)) : -1;
  const partA = partOf && partIndex >= 0 ? partOf.outline[partIndex] : undefined;
  const partB = partOf && partA ? partOf.outline[(partIndex + 1) % partOf.outline.length] : undefined;

  return (
    <>
      {pre && (
        <Line
          points={[...pre.outline, pre.outline[0]].map((p) => [p[0], p[1], Z_PRE] as [number, number, number])}
          color={COLORS.preselect}
          lineWidth={2}
        />
      )}
      {prePart?.[0] === 'e' && partA && partB && (
        <Line
          points={[
            [partA[0], partA[1], Z_PRE],
            [partB[0], partB[1], Z_PRE],
          ]}
          color={COLORS.preselect}
          lineWidth={4}
        />
      )}
      {prePart?.[0] === 'n' && partA && (
        <points key={prePart} position={[partA[0], partA[1], Z_PRE]}>
          <bufferGeometry>
            <bufferAttribute attach="attributes-position" args={[new Float32Array(3), 3]} />
          </bufferGeometry>
          <pointsMaterial color={COLORS.preselect} size={12} sizeAttenuation={false} />
        </points>
      )}
      {selected && idle && (
        <PlanRegionHandles key={selected.id} regionId={selected.id} outline={selected.outline as Pt[]} />
      )}
      {selected && !idle && (
        <Line
          points={[...selected.outline, selected.outline[0]].map((p) => [p[0], p[1], Z_PRE] as [number, number, number])}
          color={COLORS.selected}
          lineWidth={2}
        />
      )}
    </>
  );
};
