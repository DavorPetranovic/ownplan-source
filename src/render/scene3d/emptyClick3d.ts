/**
 * A left click on empty space in a 3D view (Dev Note 7f422ecd): it clears the
 * selection like the plan's empty click (`clearSelection` stays inside an open
 * group or terrain), unless a command, draft or two-click gesture is armed.
 * With nothing left to deselect it leaves a free form's edit mode. A click on
 * an edge of the free form in edit never arrives here, also not one beside the
 * body: the edge pick surface takes it first (freeformEdgePick.ts).
 */
import { useStore, type AppState } from '@state/store';
import { isCommandActive2d, planCommandRunning } from '../scene2d/commandActive';

/**
 * Whether a command, draft or two-click gesture is armed, so an empty 3D click
 * leaves the selection alone: `clearSelection` also drops a solid-op draft, a
 * link or glue source and an align dimension, and a missed click must not
 * cancel what the user is in the middle of.
 */
export const gestureArmed3d = (s: AppState): boolean =>
  isCommandActive2d(s) ||
  planCommandRunning(s) ||
  !!(
    s.solidOpDraft ||
    s.linkSourceId ||
    s.glueSource ||
    s.vertexLinkSource ||
    s.datumLinkSource ||
    s.regionCombine ||
    s.reassign ||
    s.alignDim
  );

/** The empty click: clears the hover and the selection, unless a gesture is armed. */
export const emptyClick3d = (): void => {
  const s = useStore.getState();
  if (gestureArmed3d(s)) return;
  if (s.hover) useStore.setState({ hover: null });
  // In a free form's edit mode the first empty click deselects, the next one leaves the mode.
  if (s.freeformEditId && !s.selection && !s.palette && s.multiSelection.length === 0 && s.selectedEdgeIds.length === 0) {
    s.exitFreeformEdit();
    return;
  }
  s.clearSelection();
};
