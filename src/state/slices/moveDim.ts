/**
 * Move-dimension slice (P0-T4): interactively reposition a link's dimension
 * marker along the edges (its display-only lateral `dimOffset`). The cursor
 * drives `offset` until the user types a value; commit writes it through
 * `setLinkDimOffset` as a single undoable step.
 */
import { linkDimSegment } from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { planTransformRefused } from './tiles';

type MoveDimSlice = Pick<
  AppState,
  | 'moveDim'
  | 'startMoveDim'
  | 'moveDimCursor'
  | 'setMoveDimOffset'
  | 'beginMoveDimKeyboard'
  | 'commitMoveDim'
  | 'cancelMoveDim'
>;

export const createMoveDimSlice: StoreSlice<MoveDimSlice> = (set, get) => ({
  moveDim: null,

  startMoveDim: (linkId) => {
    if (planTransformRefused(get())) return;
    const { model } = get();
    const link = model.links[linkId];
    if (!link) return;
    set({
      moveDim: { linkId, offset: link.dimOffset ?? 0, keyboard: false },
      move: null,
      split: null,
      draw: null,
      pushpull: null,
      linkSourceId: null,
    });
  },

  moveDimCursor: (point) => {
    const { moveDim, model } = get();
    if (!moveDim || moveDim.keyboard) return;
    const link = model.links[moveDim.linkId];
    if (!link) return;
    const segment = linkDimSegment(model, link);
    if (!segment) return;
    // Lateral position of the cursor along t (perpendicular to the offset
    // direction n), measured from the dimension's base point a.
    const { a, n } = segment;
    const t: [number, number] = [-n[1], n[0]];
    const offset = (point[0] - a[0]) * t[0] + (point[1] - a[1]) * t[1];
    set({ moveDim: { ...moveDim, offset } });
  },

  setMoveDimOffset: (value) => {
    const { moveDim } = get();
    if (!moveDim) return;
    set({ moveDim: { ...moveDim, offset: value, keyboard: true } });
  },

  beginMoveDimKeyboard: () => {
    const { moveDim } = get();
    if (moveDim && !moveDim.keyboard) set({ moveDim: { ...moveDim, keyboard: true } });
  },

  commitMoveDim: () => {
    const { moveDim } = get();
    if (!moveDim) return;
    get().setLinkDimOffset(moveDim.linkId, moveDim.offset); // single undoable step
    set({ moveDim: null, palette: null });
  },

  cancelMoveDim: () => set({ moveDim: null }),
});
