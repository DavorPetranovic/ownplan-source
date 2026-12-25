/**
 * Plan stairs (v67 stage 1): outline + tread nosings + the UP arrow, derived
 * from the stair's seed by `core/stairs/resolve.ts:resolveStair` (v78: whatever
 * rings and segments its builder gives). The footprint is a hover-pick candidate
 * (`pick.ts` kind 'stair'): it pre-highlights, shows in the Tab list, and a
 * click opens the stair palette.
 * The look comes from the stair's style (`core/stairs/style.ts`): the symbol is
 * split at the break line where the flight meets the plan's cut height, each
 * part drawn with the style's pen and line type, and a style can show the stair
 * on the storey it arrives at too (`stairStoreyRole`).
 * Dimmed + inert inside open group/terrain contexts, like walls.
 * A stair under a handle drag in the stair editor is drawn from the draft
 * (`stairDraft`), so the plan follows the drag live.
 */
import { useMemo } from 'react';
import { Line } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import {
  resolveStair,
  resolveStairStyle,
  stairAnchorPoint,
  stairBreakCutZ,
  stairPlanSymbol,
  isLayerHidden,
  isRenoHidden,
  statusOf,
  type RenoContext,
  type SceneModel,
  type Stair,
  type StairStoreyRole,
} from '@core/index';
import { useRenoContext } from '../useRenoContext';
import { useStore, isMultiSelected } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { useTileLevelId, useTileView } from '../tileContext';
import { COLORS } from '../edgeStyle';
import { usePlanCutOn } from './PlanCut2D';
import { planStair, stairPlanRole, stairSymbolShown } from './stairPlan2d';
import { StairSymbolLines } from './StairSymbolLines';

const Z = 0.03; // just above the wall linework

/**
 * The anchor point of the selected stair: a small ring with a cross, the same
 * size on screen at any zoom. It follows a running Move of the stair, and a
 * running Move anchor shows it where the click would put it.
 */
const AnchorMark = ({ stair, dx, dy }: { stair: Stair; dx: number; dy: number }) => {
  const zoom = useThree((s) => s.camera.zoom) || 1;
  const ax = useStore((s) => (s.move?.target.kind === 'stairAnchor' && s.move.target.id === stair.id ? s.move.dx : 0));
  const ay = useStore((s) => (s.move?.target.kind === 'stairAnchor' && s.move.target.id === stair.id ? s.move.dy : 0));
  const a = stairAnchorPoint(stair);
  const x = a[0] + dx + ax;
  const y = a[1] + dy + ay;
  const r = 6 / zoom;
  const ring: [number, number, number][] = [];
  for (let i = 0; i <= 16; i++) ring.push([x + Math.cos((i * Math.PI) / 8) * r, y + Math.sin((i * Math.PI) / 8) * r, Z + 0.01]);
  const cross: [number, number, number][] = [
    [x - r * 1.8, y, Z + 0.01],
    [x + r * 1.8, y, Z + 0.01],
    [x, y - r * 1.8, Z + 0.01],
    [x, y + r * 1.8, Z + 0.01],
  ];
  return (
    <>
      <Line points={ring} color={COLORS.selected} lineWidth={1.5} />
      <Line points={cross} segments color={COLORS.selected} lineWidth={1.5} />
    </>
  );
};

const StairView = ({
  stair,
  model,
  role,
  reno,
  dimmed,
}: {
  stair: Stair;
  model: SceneModel;
  /** The storey this plan shows the stair on: its own, or the one it arrives at. */
  role: StairStoreyRole;
  reno: RenoContext | null;
  dimmed: boolean;
}) => {
  const levels = model.levels;
  const active = useStore((s) => s.selectedStairId === stair.id || isMultiSelected(s.multiSelection, 'stair', stair.id));
  // A running Move of this stair previews it at the live offset. Only the
  // placement shifts: the whole record (seed included) is resolved as stored.
  const moveDx = useStore((s) => (s.move?.target.kind === 'stair' && s.move.target.id === stair.id ? s.move.dx : 0));
  const moveDy = useStore((s) => (s.move?.target.kind === 'stair' && s.move.target.id === stair.id ? s.move.dy : 0));
  // A handle drag in the stair editor previews its sizes here before it commits.
  const draft = useStore((s) => (s.stairDraft?.id === stair.id ? s.stairDraft : null));
  const resolved = useMemo(
    () => resolveStair({ levels }, planStair(stair, draft, moveDx, moveDy)),
    [stair, draft, levels, moveDx, moveDy],
  );
  // The hover-pick pre-highlight (also what Tab has stepped to).
  const pre = useStore((s) => {
    const c = s.hover ? s.hover.candidates[s.hover.index] : null;
    return c?.kind === 'stair' && c.id === stair.id;
  });
  const lit = !dimmed && (active || pre);
  // Selected, pre-highlighted and dimmed stairs draw in one colour; at rest each
  // stroke takes its pen's colour (renovation folded in by the stroke resolver).
  const inkOverride = dimmed ? COLORS.gridMajor : active ? COLORS.selected : pre ? COLORS.preselect : undefined;
  // Plan cut (v73): the cut and the projection draw the real flight, so the
  // symbolic outline + treads show only while the stair is being edited; the
  // UP arrow is annotation and always stays. A stair with no body in the cut
  // (all parts off, a degenerate flight, a seed this build cannot draw) keeps
  // its symbol. A drag in the stair editor shows it too: the cut follows on
  // release only. On the storey above the symbol is all there is.
  const planCut = usePlanCutOn();
  const body = stairSymbolShown(planCut, active || pre || draft !== null, resolved, role);

  // The break is taken at the plan's cut height (a saved view may carry its own).
  const levelId = useTileLevelId();
  const viewCut = useTileView()?.cutHeight;
  const planScale = useDisplayPrefs((s) => s.planScale);
  const stairStyles = model.stairStyles;
  const style = useMemo(() => resolveStairStyle({ stairStyles }, stair), [stairStyles, stair]);
  const cutZ = stairBreakCutZ(model, stair, role, levelId, viewCut);
  const symbol = useMemo(
    () => stairPlanSymbol(resolved, style, { storey: role, cutZ, planScale, body }),
    [resolved, style, role, cutZ, planScale, body],
  );

  return (
    <>
      <StairSymbolLines
        symbol={symbol}
        model={model}
        status={statusOf(stair)}
        reno={reno}
        planScale={planScale}
        inkOverride={inkOverride}
        lit={lit}
        dimmed={dimmed}
        z={Z}
      />
      {active && !dimmed && <AnchorMark stair={stair} dx={moveDx} dy={moveDy} />}
    </>
  );
};

export const Stairs2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const activeLevelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  // The Navigator eye's element hides (UI-97).
  const hiddenElementIds = useStore((s) => s.hiddenElementIds);
  const reno = useRenoContext(activeGroupId !== null || activeTerrainId !== null);
  const stairs = Object.values(model.stairs ?? {});
  if (stairs.length === 0) return null;
  const topLevel = activeGroupId === null && activeTerrainId === null;
  return (
    <>
      {stairs.map((s) => {
        if (isLayerHidden(s.layerId, hiddenLayerIds)) return null;
        if (topLevel && hiddenElementIds[s.id]) return null;
        // Its own storey, or the storey it arrives at when its style shows it there
        // (also behind an open group or terrain, where the plan cut makes the same call).
        const role = stairPlanRole(model, s, activeLevelId, topLevel);
        if (role === null) return null;
        // Renovation filter: a stair hides and recolours with its status, like a wall.
        if (isRenoHidden(s, reno)) return null;
        return <StairView key={s.id} stair={s} model={model} role={role} reno={reno} dimmed={!topLevel} />;
      })}
    </>
  );
};
