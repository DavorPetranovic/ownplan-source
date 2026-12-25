/**
 * Free doors and windows in the plan (v118): the ones with no host wall, which
 * Walls2D (drawing each opening inside its wall) never reaches. Each draws the
 * same `OpeningSymbol` (jambs, leaf and arc, or the window frame and glazing)
 * with the same preselect and selected emphasis; the hover-pick is `pick.ts`
 * kind 'opening'.
 *
 * Follows Railings2D: dimmed inside open group / terrain contexts, hidden with
 * its layer, the Navigator eye and the renovation filter, drawn on its home
 * storey only. The plan cut draws no opening bodies, so the symbol always draws.
 */
import {
  isFreeOpening,
  isLayerHidden,
  isRenoHidden,
  renoStyle,
  statusOf,
  type FreeOpening,
} from '@core/index';
import { useStore } from '@state/store';
import { useTileLevelId, useTileReveal } from '../tileContext';
import { COLORS } from '../edgeStyle';
import { useRenoContext } from '../useRenoContext';
import { OpeningSymbol } from './Walls2D';
import { PlanBatch2D } from './PlanBatch2D';

export const FreeOpenings2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const revealHidden = useTileReveal();
  const activeLevelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const hiddenElementIds = useStore((s) => s.hiddenElementIds);
  const topLevel = activeGroupId === null && activeTerrainId === null && !revealHidden;
  const reno = useRenoContext(!topLevel);
  const free = Object.values(model.openings ?? {}).filter((o): o is FreeOpening => isFreeOpening(o));
  if (free.length === 0) return null;
  return (
    <PlanBatch2D name="freeOpenings">
      {free.map((o) => {
        if (isLayerHidden(o.layerId, hiddenLayerIds)) return null;
        if (topLevel && (hiddenElementIds[o.id] || (activeLevelId && o.levelId !== activeLevelId))) return null;
        if (isRenoHidden(o, reno)) return null;
        const color = topLevel ? (renoStyle(statusOf(o), reno)?.color ?? COLORS.plain) : COLORS.gridMajor;
        return <OpeningSymbol key={o.id} opening={o} color={color} interactive={topLevel} />;
      })}
    </PlanBatch2D>
  );
};
