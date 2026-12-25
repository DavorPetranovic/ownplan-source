/**
 * Whether a pointer-driven command is running: the one list every layer reads
 * (the command registry's Arrow tool and tile gate, the status bar, and the
 * slices that must not act under a running command). It lives in the state
 * layer so a slice can read it without importing the UI.
 */
import type { AppState } from './store';

/** True while any pointer-driven command owns the plan (the Arrow tool is "none of these"). */
export const commandRunning = (s: AppState): boolean =>
  Boolean(
    s.draw ||
      s.measure ||
      s.crop ||
      s.setOrigin ||
      s.rotateRef ||
      s.contour ||
      s.spot ||
      s.region ||
      s.move ||
      s.rotate ||
      s.mirror ||
      s.split ||
      s.pushpull ||
      s.moveDim ||
      s.reassign ||
      s.jog ||
      s.annoDim ||
      s.alignDim ||
      s.textTool ||
      s.sectionTool ||
      s.openingTool ||
      s.stairTool ||
      s.structuralTool ||
      s.plantTool ||
      s.lampTool ||
      s.siteTool ||
      s.roomTool ||
      s.roofTool ||
      s.roofGablePick ||
      s.datumTool ||
      s.freeformTool ||
      s.freeformPushPullArmed ||
      s.freeformEdgeMoveArmed ||
      s.reviewTool ||
      s.placePanelOpen ||
      s.linkSourceId ||
      s.solidOpDraft ||
      s.offset ||
      s.regionCombine,
  );

/** Whether a pointer tool is armed (a running command, a level tool or an annotation tool). */
export const planToolArmed = (s: AppState): boolean => commandRunning(s) || !!s.levelTool || !!s.annoTool;
