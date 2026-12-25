/**
 * The display-order elements of the live selection (v106, Dev Note
 * 78e75d34): its top-level polylines, filled regions, plan text notes and
 * plan dimensions. The store's reorder action, the Edit menu commands and the
 * palette's Order pill all read it from here.
 */
import { selectionStackRefs, type StackRef } from '@core/index';
import type { AppState } from '../store';

type SelectionState = Pick<
  AppState,
  | 'model'
  | 'activeGroupId'
  | 'activeTerrainId'
  | 'selectedEdgeIds'
  | 'selectedExtrusionId'
  | 'selectedRevolveId'
  | 'selectedTerrainId'
  | 'selectedWallId'
  | 'selectedGroupId'
  | 'selectedAnnotationId'
  | 'selectedFilledRegionId'
  | 'selectedImportedModelId'
  | 'multiSelection'
>;

/** The stack elements the selection names; none while a group or terrain is open. */
export const selectionStackRefsOf = (s: SelectionState): StackRef[] =>
  s.activeGroupId !== null || s.activeTerrainId !== null
    ? []
    : selectionStackRefs(s.model, {
        edgeIds: s.selectedEdgeIds,
        extrusionId: s.selectedExtrusionId,
        revolveId: s.selectedRevolveId,
        terrainId: s.selectedTerrainId,
        wallId: s.selectedWallId,
        groupId: s.selectedGroupId,
        annotationId: s.selectedAnnotationId,
        filledRegionId: s.selectedFilledRegionId,
        importedModelId: s.selectedImportedModelId,
        multi: s.multiSelection,
      });

/** Whether the selection holds something to bring to front or send to back. */
export const hasStackSelection = (s: SelectionState): boolean => selectionStackRefsOf(s).length > 0;
