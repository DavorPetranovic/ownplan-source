/**
 * What a plan tile draws, as the snap filter of the transform commands (Move,
 * Rotate, Mirror, push/pull, Split): the storey, layers and renovation filter
 * its renderers read, so the cursor never locks onto geometry that is not on
 * screen. Like the renderers, the storey and the status filter stand down in an
 * open group or terrain and in reveal mode; hidden layers always apply.
 */
import {
  buildLevelIndex,
  isElementOnStorey,
  isRoofPlanView,
  partsPlanOf,
  planCutJobs,
  planCutPieceDraws,
  planCutPieces,
  planCutProjectedReach,
  planRangeAreas,
  renoContext,
  withElementHides,
  type Id,
  type SelectionRefs,
  type SnapVisibility,
  hiddenTextBoxEdgeIds,
} from '@core/index';
import { boxTargetIdOf, pairingOf, textBoxFocusOf } from './textBoxFocus';
import { useDisplayPrefs } from './displayPrefs';
import { tileViewpoint } from './slices/tiles';
import type { AppState, MoveState } from './store';

/** The ids of the elements a running Move, Rotate or Mirror carries, or undefined. */
const inHandIds = (
  target: MoveState['target'] | undefined,
  rotateRefs: SelectionRefs | undefined,
  mirrorRefs: SelectionRefs | undefined,
): ReadonlySet<Id> | undefined => {
  const ids = new Set<Id>();
  const addRefs = (refs: SelectionRefs | undefined) => {
    if (refs) for (const list of Object.values(refs) as (Id[] | undefined)[]) for (const id of list ?? []) ids.add(id);
  };
  addRefs(rotateRefs);
  addRefs(mirrorRefs);
  if (target?.kind === 'selection') addRefs(target.refs);
  else if (target) {
    if ('id' in target) ids.add(target.id);
    if ('groupId' in target) ids.add(target.groupId);
    if ('edgeId' in target) ids.add(target.edgeId);
    if ('wallId' in target) ids.add(target.wallId);
    if ('terrainId' in target) ids.add(target.terrainId);
  }
  return ids.size ? ids : undefined;
};

// The elements the plan cut draws on a storey, kept per model, storey, cut
// height and layer set: a new command (a new target) reuses them; an edit recuts.
let lastDrawn: { key: readonly unknown[]; ids: ReadonlySet<Id> } | null = null;
export const planCutDrawnIds = (model: AppState['model'], levelId: Id, cutHeight: number | undefined, layers: Record<Id, boolean>): ReadonlySet<Id> => {
  const key = [model, levelId, cutHeight, layers];
  if (lastDrawn && lastDrawn.key.every((k, i) => k === key[i])) return lastDrawn.ids;
  const index = buildLevelIndex(model);
  const onStorey = new Map<Id, boolean>();
  const ids = new Set<Id>();
  for (const p of planCutPieces(planCutJobs(model, layers, levelId), planRangeAreas(model, levelId, cutHeight))) {
    const id = p.job.selectId;
    if (ids.has(id)) continue;
    let on = onStorey.get(id);
    if (on === undefined) onStorey.set(id, (on = isElementOnStorey(model, id, levelId, index)));
    // A piece can draw nothing: a wall standing on the storey above touches the range's top.
    if (planCutPieceDraws(p.job, p.area.range, on)) ids.add(id);
  }
  // An element drawn as a projection (v105, v108) shows where the cut would have drawn it.
  for (const id of planCutProjectedReach(model, layers, levelId, cutHeight)) ids.add(id);
  lastDrawn = { key, ids };
  return ids;
};

// The last answer, kept while nothing it reads changes: `allSnapCandidates`
// memoizes its list by this identity, and the pointer asks on every move.
let last: { key: readonly unknown[]; vis: SnapVisibility } | null = null;

/** What tile `tileId` draws (null: the live plan). */
export const snapVisibilityOf = (s: AppState, tileId: string | null = null): SnapVisibility => {
  const { model, hiddenLayerIds, hiddenElementIds, activeRenovationFilterId } = s;
  const vp = tileViewpoint(s, tileId);
  const view = vp.viewId ? model.views[vp.viewId] ?? null : null;
  const topLevel = !s.activeGroupId && !s.activeTerrainId && !(s.revealHiddenInView && vp.live);
  const open = !!s.activeGroupId || !!s.activeTerrainId;
  const roofPlan = isRoofPlanView(view);
  // The cut draws in an open group and in reveal too, dimmed.
  const planCut = useDisplayPrefs.getState().planCut && !roofPlan;
  const key = [
    model, vp.levelId, view, hiddenLayerIds, hiddenElementIds, activeRenovationFilterId, topLevel, open, planCut,
    s.move?.target, s.rotate?.refs, s.mirror?.refs,
    s.selectedAnnotationId, s.multiSelection, s.selectedEdgeIds, s.selectedVertex, boxTargetIdOf(s), pairingOf(s), s.selectedLinkId,
  ];
  if (last && last.key.every((k, i) => k === key[i])) return last.vis;
  const layers = hiddenLayerIds ?? {};
  const hides = (filter: ReturnType<typeof renoContext>) => withElementHides(filter, model.renovationStyles, hiddenElementIds);
  const reno = open ? null : hides(renoContext(model, activeRenovationFilterId));
  const vis: SnapVisibility = {
    levelId: topLevel ? vp.levelId ?? null : null,
    hiddenLayerIds: layers,
    reno: topLevel ? reno : null,
    placed: { levelId: open ? null : vp.levelId ?? null, reno, roofLevelId: vp.levelId ?? null, roofReno: open ? hides(null) : reno, roofPlan },
    partsPlan: partsPlanOf(view),
    inHand: inHandIds(s.move?.target, s.rotate?.refs, s.mirror?.refs),
    // The plan cut draws what stands in the storey's range, whichever storey it belongs to.
    drawnIds: planCut ? planCutDrawnIds(model, vp.levelId, view?.cutHeight, layers) : undefined,
    // An unframed text box (v112) draws only while it is in hand.
    offEdges: hiddenTextBoxEdgeIds(model, textBoxFocusOf(s)),
  };
  last = { key, vis };
  return vis;
};
