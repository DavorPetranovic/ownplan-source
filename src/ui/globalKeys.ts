/**
 * The app-level Escape / Delete keydown handler (extracted from `App.tsx` so
 * the routing is unit-testable). Escape drops the draft of a running stair
 * editor drag, else cancels the active command, then closes
 * a focused stair editor, then clears the current selection, then steps out of
 * the open group/terrain/member-focus context, then leaves an open project item
 * for the model; Delete/Backspace removes the selection. Both are skipped while
 * typing in a field or while a command that owns the keyboard is armed.
 */
import { isHostActiveOf, viewOf } from '@core/index';
import type { AppState } from '@state/store';
import { canvasOf, cutBackItem } from '@state/tileLayout';
import { arrowAxis, axisLockAnchorOf, axisLockRunning } from '@state/axisLock';
import { takesAxisKeys } from './axisFields';
import { drawOwnsKeys } from '@state/drawRepeat';

/**
 * Whether Tab cycles the hover-pick candidates (S5, per tile): it does in the
 * tile under the cursor, else in the last tile the cursor was over (so a
 * stray cursor over the palette or chrome cannot break it), when that tile
 * draws in 2D (a plan or a sheet). A 3D tile has no candidates yet.
 */
export const tabCyclesHover = (s: AppState, lastTileId: string | null): boolean => {
  const id = s.hoveredTileId ?? lastTileId;
  const t = id ? s.tiles.tiles[id] : undefined;
  if (t) return canvasOf(t.item.kind) === '2d' || canvasOf(t.item.kind) === 'sheet';
  return (s.hoveredViewport ?? '2d') === '2d';
};

/**
 * Whether Tab belongs to the surface that holds focus, so the tiles leave it
 * alone: a dialog (floating palette window, command palette, shortcuts sheet)
 * and the stair editor, whose controls and dimension values are reached by Tab.
 */
export const tabStaysInside = (el: Element | null): boolean =>
  !!el?.closest('.float-palette, .cmd-palette, .shortcuts-sheet, .se-tile');

const isFieldFocused = (): boolean => {
  const el = document.activeElement;
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
};

export const handleGlobalKey = (s: AppState, e: KeyboardEvent): void => {
  // The Projects page owns the keyboard while it is open (its own Escape closes it).
  if (s.showProjects) return;
  // The draw HUD listens on the same window: an Escape it took (the tool ended) must not also close the
  // group or drop the selection, nor a Backspace that took back a point delete the selected element.
  if ((e.key === 'Escape' || e.key === 'Backspace') && e.defaultPrevented) return;
  // A handle drag in the stair editor owns Escape: its draft goes, and nothing
  // else reacts (the editor stays open, the selection stays).
  if (s.stairDraft && e.key === 'Escape') {
    e.preventDefault();
    s.setStairDraft(s.stairDraft.id, null);
    return;
  }
  // A plain arrow locks the drafting command (or handle drag) in hand to that
  // axis; Move and Measure have their own lock on the same keys.
  // Move's lock is toggled here too, never in its HUD: the HUD is absent in an
  // object or revolve editor while the Move stays armed.
  const axis = arrowAxis(e);
  if (axis && !s.measure && (s.move || axisLockRunning(s))) {
    // In a field the arrows are the field's, but for the command's own distance
    // fields once there is a point to lock from (Shift+arrow still selects text).
    const own = takesAxisKeys(document.activeElement) && !e.shiftKey && !!(s.move ? s.move.base : axisLockAnchorOf(s));
    if (own || !isFieldFocused()) {
      e.preventDefault();
      if (s.move) s.toggleMoveAxisLock(axis);
      else s.toggleAxisLock(axis);
      return;
    }
  }
  // Escape cancels the (HUD-less) dimension placement command.
  if (s.annoDim) {
    if (e.key === 'Escape') {
      e.preventDefault();
      s.cancelDimension();
    }
    return;
  }
  // Escape drops the level tool's picked points, then ends the tool (v94).
  if (s.levelTool) {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (s.levelTool.clicks.length) s.startLevelTool(s.levelTool.kind);
      else s.cancelLevelTool();
    }
    return;
  }
  // Escape cancels the (HUD-less) section-line placement command.
  if (s.sectionTool) {
    if (e.key === 'Escape') {
      e.preventDefault();
      s.cancelSectionLine();
    }
    return;
  }
  // Escape ends the (HUD-less) Datum tool.
  if (s.datumTool) {
    if (e.key === 'Escape') {
      e.preventDefault();
      s.cancelDatumTool();
    }
    return;
  }
  // Escape drops the stair tool's base point, then ends the tool.
  if (s.stairTool) {
    if (e.key === 'Escape') {
      e.preventDefault();
      s.cancelStairTool(true);
    }
    return;
  }
  // The Free form tool: Escape drops the face in progress, then releases the picked plane, then ends the tool;
  // Enter closes a polygon; Backspace removes its last point (as the draw tool).
  if (s.freeformTool) {
    if (e.key === 'Escape') {
      e.preventDefault();
      s.cancelFreeformTool(true);
    } else if (e.key === 'Enter' && !isFieldFocused()) {
      e.preventDefault();
      s.freeformToolFinish();
    } else if (e.key === 'Backspace' && !isFieldFocused()) {
      e.preventDefault();
      s.freeformToolBack();
    }
    return;
  }
  // A push/pull owns the keyboard here (plan and 3D, palette up or not, from
  // the distance box on the canvas too): Escape steps back (the reference,
  // then the pull; the Push/pull tool ends below), Enter applies, Tab focuses
  // the distance box.
  if (s.pushpull) {
    if (e.key === 'Escape') {
      e.preventDefault();
      s.stepBackPushPull();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      s.commitPushPull();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      s.beginPushPullKeyboard();
      s.focusPushPullBox();
    }
    return;
  }
  // Escape ends the armed Push/pull tool of a free form's edit mode (after a running push/pull, below).
  if (s.freeformPushPullArmed && !s.pushpull && e.key === 'Escape') {
    e.preventDefault();
    s.cancelFreeformPushPull();
    return;
  }
  // An edge move of a free form whose palette (and with it MoveControls' own
  // keys) is not up: Escape cancels it and Enter applies it here. With the
  // palette up, Escape reaches the shared Move fallback below.
  if (s.move?.target.kind === 'freeformEdge' && s.palette?.target.kind !== 'freeformEdge') {
    if (e.key === 'Escape') {
      e.preventDefault();
      s.cancelMove();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      s.commitMove();
    }
    return;
  }
  // Escape ends the armed Move Edge tool of a free form's edit mode (after a running edge move).
  if (s.freeformEdgeMoveArmed && !s.move && e.key === 'Escape') {
    e.preventDefault();
    s.cancelFreeformEdgeMove();
    return;
  }
  // Escape ends the Room tool.
  if (s.roomTool) {
    if (e.key === 'Escape') {
      e.preventDefault();
      s.cancelRoomTool();
    }
    return;
  }
  // Escape drops a site mark's start point, then ends the Site tool.
  if (s.siteTool) {
    if (e.key === 'Escape') {
      e.preventDefault();
      s.cancelSiteTool(true);
    }
    return;
  }
  // Escape drops a beam's start point, then ends the Beam / Column tool.
  if (s.structuralTool) {
    if (e.key === 'Escape') {
      e.preventDefault();
      s.cancelStructuralTool(true);
    }
    return;
  }
  if (s.plantTool) {
    if (e.key === 'Escape') {
      e.preventDefault();
      s.cancelPlantTool();
    }
    return;
  }
  if (s.lampTool) {
    if (e.key === 'Escape') {
      e.preventDefault();
      s.cancelLampTool();
    }
    return;
  }
  // Roof tool: Escape drops the outline in progress, then ends the tool;
  // Enter closes the outline square and places the roof.
  // A key typed in a field (the New roof card, Roof Properties) stays there.
  if ((s.roofTool || s.roofGablePick) && isFieldFocused()) return;
  if (s.roofTool) {
    if (e.key === 'Escape') {
      e.preventDefault();
      s.cancelRoofTool(true);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      s.finishRoofTool();
    }
    return;
  }
  // Escape (or Enter) ends the roof's gable-end pick.
  if (s.roofGablePick) {
    if (e.key === 'Escape' || e.key === 'Enter') {
      e.preventDefault();
      s.endRoofGablePick();
    }
    return;
  }
  // Escape ends the (HUD-less) Door / Window tool.
  if (s.openingTool) {
    if (e.key === 'Escape') {
      e.preventDefault();
      // A door waiting for its second click (or a free centre) is dropped first; the tool stays on.
      s.cancelOpeningTool(true);
    }
    return;
  }
  // The annotation kit tool (v97): Enter adds the leader or closes the cloud;
  // Escape drops the cloud corners picked so far, then ends the tool. A key
  // typed in its HUD (keynote list, templates) stays there.
  if (s.annoTool) {
    if (isFieldFocused()) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      s.cancelAnnoTool(true);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      s.finishAnnoTool();
    }
    return;
  }
  // The text tool owns the keyboard (typing in its HUD); Escape ends it.
  if (s.textTool) {
    if (e.key === 'Escape') {
      e.preventDefault();
      s.cancelTextTool();
    }
    return;
  }
  // Add vertex and Divide own the keyboard, here rather than in a palette HUD so
  // the keys work with no palette open and from the boxes on the canvas:
  // Escape cancels, Enter commits, Tab (Shift+Tab) moves between the boxes.
  if (s.split) {
    if (e.key === 'Escape') {
      e.preventDefault();
      s.cancelSplit();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      s.commitSplit();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      s.cycleSplitFocus(e.shiftKey ? -1 : 1);
    }
    return;
  }
  // An armed move/rotate/mirror owns the keyboard — but its Escape→cancel
  // lives in a HUD (MoveControls/RotateControls/MirrorControls) that is only
  // mounted while a palette shows it. In the object editor, member picks
  // route to the face/datum palettes, so the HUD can be absent with the
  // command still armed; without this fallback, Escape closed the palette and
  // left "+ Multi" stuck in its place state (dev-note, 2026-07-16). The HUD's
  // own handler still runs after this one — cancelling twice is harmless
  // (idempotent), and Enter/Tab pass through untouched for it.
  if (s.rotate || s.mirror || s.move) {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (s.rotate) s.cancelRotate();
      if (s.mirror) s.cancelMirror();
      if (s.move) s.cancelMove();
    }
    return;
  }
  // Escape ends a running Offset or a pending region combine (G34), even from
  // the Offset distance field.
  if ((s.offset || s.regionCombine) && e.key === 'Escape') {
    e.preventDefault();
    if (s.offset) s.cancelOffset();
    if (s.regionCombine) s.cancelRegionCombine();
    return;
  }
  // Escape ends the Object tool (after the Move of an object on the cursor, above).
  if (s.placePanelOpen && e.key === 'Escape') {
    e.preventDefault();
    s.togglePlacePanel();
    return;
  }
  if (
    // With nothing placed, a tool that stays on leaves Delete to the selection. Escape ends it in its
    // HUD, and Backspace takes points back there: one press too many deletes nothing.
    (s.draw && (e.key !== 'Delete' || drawOwnsKeys(s.draw))) ||
    s.measure ||
    s.crop ||
    s.setOrigin ||
    s.rotateRef ||
    s.contour ||
    s.spot ||
    s.moveDim ||
    s.reassign ||
    s.jog
  )
    return;
  const el = document.activeElement;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return;

  if (e.key === 'Escape') {
    // A focused stair editor closes first (its tile closes, or turns back into
    // the view it replaced); the stair stays selected.
    const inHand = s.tiles.tiles[s.tiles.focusedTileId];
    if (inHand?.item.kind === 'stair') {
      e.preventDefault();
      s.closeStairEditor(inHand.item.refId ?? undefined);
      return;
    }
    // First Escape cancels any active selection (and a pending link / open
    // palette); a further Escape with nothing selected steps out of the
    // current group context.
    const hasSelection =
      s.selectedEdgeIds.length > 0 ||
      s.selectedLinkId ||
      s.selectedVertex ||
      s.selectedGroupId ||
      s.selectedExtrusionId ||
      s.selectedTerrainId ||
      s.selectedAnnotationId ||
      s.selectedSectionLineId ||
      s.selectedPlanRegionId ||
      s.selectedOpeningId ||
      s.selectedStairId ||
      s.selectedStructuralId ||
      s.selectedRoomId ||
      s.selectedRoofId ||
      s.selection?.kind === 'railing' ||
      s.selection?.kind === 'freeform' ||
      s.selection?.kind === 'plant' ||
      s.selection?.kind === 'plantingArea' ||
      s.selection?.kind === 'lamp' ||
      s.selection?.kind === 'reference' ||
      s.multiSelection.length > 0 ||
      s.palette ||
      s.linkSourceId ||
      s.solidOpDraft ||
      s.alignDim;
    if (hasSelection) {
      e.preventDefault();
      s.clearSelection();
    } else if (s.freeformEditId) {
      // With nothing left to deselect, Escape leaves the free form's edit mode.
      e.preventDefault();
      s.exitFreeformEdit();
    } else if (s.activeGroupId) {
      e.preventDefault();
      s.exitGroup();
    } else if (s.activeTerrainId) {
      e.preventDefault();
      s.exitTerrain();
    } else if (s.objectMemberFocus) {
      // Object Editor member focus (v60): once nothing's left to deselect
      // and there's no group/terrain to step out of, Escape leaves focus
      // mode and returns to the whole object.
      e.preventDefault();
      s.exitObjectMemberFocus();
    } else if (s.activeSheetId) {
      // A focused sheet tile handles its own Escape (SheetView closes the
      // sheet in its tile); the plan tiles' section and item stay as they are.
    } else if (s.activeViewId && viewOf(s, s.activeViewId)?.sectionLineId) {
      // Section display (stage 2): Escape steps out of the live section back
      // to the plan (the Navigator is the other way back). With the section
      // in a tile, only a focused section tile steps back, to the plan it
      // showed before the section; with none recorded the section stays.
      const shownInTile = Object.values(s.tiles.tiles).some(
        (t) => t.item.kind === 'cut' && t.item.refId === s.activeViewId,
      );
      if (!shownInTile) {
        e.preventDefault();
        s.setActiveView(null);
      } else {
        const back = cutBackItem(s.tiles, s.tiles.focusedTileId);
        if (back) {
          e.preventDefault();
          s.showInTile(s.tiles.focusedTileId, back);
        }
      }
    } else if (s.spaces && !isHostActiveOf(s)) {
      // One-model lens: with nothing else to step out of, Escape leaves the
      // open item (2D drawing, sheet template, definition) for the item it
      // was opened from, like the item bar's back crumb (M7 A).
      e.preventDefault();
      s.closeItem();
    }
    return;
  }
  if (e.key !== 'Delete' && e.key !== 'Backspace') return;
  // In a focused stair editor the selection is the stair being edited, held
  // for the editor's whole life: the delete keys leave it alone there.
  if (s.tiles.tiles[s.tiles.focusedTileId]?.item.kind === 'stair') return;
  if (
    s.selectedEdgeIds.length === 0 &&
    !s.selectedLinkId &&
    !s.selectedGroupId &&
    !s.selectedExtrusionId &&
    !s.selectedTerrainId &&
    !s.selectedWallId &&
    !s.selectedAnnotationId &&
    !s.selectedSectionLineId &&
    !s.selectedPlanRegionId &&
    !s.selectedOpeningId &&
    !s.selectedStairId &&
    !s.selectedStructuralId &&
    !s.selectedRoomId &&
    !s.selectedRoofId &&
    s.selection?.kind !== 'railing' &&
    s.selection?.kind !== 'freeform' &&
    s.selection?.kind !== 'plant' &&
    s.selection?.kind !== 'plantingArea' &&
    s.selection?.kind !== 'lamp' &&
    s.selection?.kind !== 'reference' &&
    s.multiSelection.length === 0
  )
    return;
  e.preventDefault();
  // A selected underlay picked by a boundary corner: Delete takes the corner, as Delete vertex does.
  const t = s.palette?.target;
  if (s.selection?.kind === 'reference' && t?.kind === 'reference' && t.ring !== undefined && t.vertex !== undefined) {
    s.deleteReferenceVertex(t.id, t.ring, t.vertex);
    return;
  }
  s.deleteSelection();
};
