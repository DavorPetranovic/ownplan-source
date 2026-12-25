/**
 * Plan railings (v95). Each railing draws its rail (or solid wall) outline seen
 * from above and its posts as small squares (`railingPlan`). The rail is a
 * hover-pick candidate (`pick.ts` kind 'railing'): it pre-highlights, shows in
 * the Tab list, and a click opens the railing's palette.
 *
 * Follows Structural2D: dimmed inside open group / terrain contexts, hidden
 * with its layer, the Navigator eye and the renovation filter, drawn on its
 * home storey only, and at the live offset of a running Move. With the plan
 * cut on, the cut draws the real bodies, so a railing at rest draws nothing
 * here; it still picks and shows its outline while selected or pre-highlighted.
 */
import { useMemo } from 'react';
import { Line } from '@react-three/drei';
import {
  isLayerHidden,
  isRenoHidden,
  railingMovedBy,
  railingOnStorey,
  railingPlan,
  renoStyle,
  statusOf,
  type Railing,
  type RenoContext,
  type SceneModel,
} from '@core/index';
import { useStore, isMultiSelected } from '@state/store';
import { useTileLevelId } from '../tileContext';
import { COLORS } from '../edgeStyle';
import { useRenoContext } from '../useRenoContext';
import { usePlanCutOn } from './PlanCut2D';
import { useStable } from '../useStable';

const Z = 0.031; // just above the stairs it stands on

type P3 = [number, number, number];

const RailingView = ({ railing, model, reno, dimmed }: { railing: Railing; model: SceneModel; reno: RenoContext | null; dimmed: boolean }) => {
  const active = useStore(
    (s) => (s.selection?.kind === 'railing' && s.selection.id === railing.id) || isMultiSelected(s.multiSelection, 'railing', railing.id),
  );
  const pre = useStore((s) => {
    const c = s.hover ? s.hover.candidates[s.hover.index] : null;
    return c?.kind === 'railing' && c.id === railing.id;
  });
  const moveDx = useStore((s) => (s.move?.target.kind === 'railing' && s.move.target.id === railing.id ? s.move.dx : 0));
  const moveDy = useStore((s) => (s.move?.target.kind === 'railing' && s.move.target.id === railing.id ? s.move.dy : 0));
  const planCut = usePlanCutOn();
  const plan = useMemo(
    () => railingPlan(model, moveDx || moveDy ? railingMovedBy(railing, [moveDx, moveDy]) : railing),
    [model, railing, moveDx, moveDy],
  );
  if (!plan) return null;
  const inHand = active || pre || moveDx !== 0 || moveDy !== 0;
  if (planCut && !inHand) return null;
  const reStyle = renoStyle(statusOf(railing), reno);
  const ink = dimmed ? COLORS.gridMajor : active ? COLORS.selected : pre ? COLORS.preselect : reStyle?.color ?? COLORS.plain;
  const width = !dimmed && inHand ? 2 : 1;
  const segs: P3[] = plan.lines.flatMap(([a, b]) => [
    [a[0], a[1], Z] as P3,
    [b[0], b[1], Z] as P3,
  ]);
  for (const ring of plan.posts)
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      segs.push([a[0], a[1], Z], [b[0], b[1], Z]);
    }
  return <RailingLines segs={segs} ink={ink} width={width} />;
};

/** The railing's linework; equal segments keep their array, so an unrelated commit keeps the geometry (stage 15). */
const RailingLines = ({ segs, ink, width }: { segs: P3[]; ink: string; width: number }) => {
  const stable = useStable(segs);
  if (stable.length < 2) return null;
  return <Line points={stable} segments color={ink} lineWidth={width} />;
};

export const Railings2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const activeLevelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const hiddenElementIds = useStore((s) => s.hiddenElementIds);
  const topLevel = activeGroupId === null && activeTerrainId === null;
  const reno = useRenoContext(!topLevel);
  const railings = Object.values(model.railings ?? {});
  if (railings.length === 0) return null;
  return (
    <>
      {railings.map((r) => {
        if (isLayerHidden(r.layerId, hiddenLayerIds)) return null;
        if (topLevel && hiddenElementIds[r.id]) return null;
        if (activeLevelId && topLevel && !railingOnStorey(model, r, activeLevelId)) return null;
        if (isRenoHidden(r, reno)) return null;
        return <RailingView key={r.id} railing={r} model={model} reno={reno} dimmed={!topLevel} />;
      })}
    </>
  );
};
