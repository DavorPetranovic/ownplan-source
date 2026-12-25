/**
 * Clipboard slice: copy the current selection to a transient snapshot, then paste
 * it back as fresh entities on the active storey. The heavy lifting (gathering the
 * closed entity set, re-cloning with new ids) lives in `core/clipboard.ts`; this
 * slice just bridges it to the store's selection state and the undoable `commit`.
 *
 * The clipboard is transient view state (not persisted, not in undo history) and
 * lives at the store's top level, so it survives Space switches — copy in one
 * Space, paste in another. Paste is in place (same XY) on the active storey and
 * leaves the new items selected. With a group open, the lines, solids, lathe
 * solids and fills of the paste join that group (adopted into its def, coordinates converted between
 * the two frames) and only they stay selected; the other kinds stay top level where they were copied.
 */
import {
  collectClipboard,
  cloneInto,
  clipboardIsEmpty,
  isEmptySelection,
  adoptPastedIntoDef,
  groupMemberPart,
  reframePasted,
} from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { plantVaryOf } from './planting';
import { selectedFromPasted } from './clearTransient';

type ClipboardSlice = Pick<AppState, 'clipboard' | 'copySelection' | 'cutSelection' | 'pasteClipboard'>;

export const createClipboardSlice: StoreSlice<ClipboardSlice> = (set, get, commit) => ({
  clipboard: null,

  copySelection: () => {
    const s = get();
    const refs = s.currentSelectionRefs();
    if (isEmptySelection(refs)) return;
    // Record the frame the copy was taken in (open group = local coords), so a
    // paste into a different frame can convert coordinates.
    set({ clipboard: collectClipboard(s.model, refs, s.activeLevelId, s.activeGroupId) });
  },

  // Cut = copy + delete: the snapshot lands on the clipboard, the originals go
  // (one undoable delete). A paste brings them back as fresh entities.
  cutSelection: () => {
    const s = get();
    const refs = s.currentSelectionRefs();
    if (isEmptySelection(refs)) return;
    set({ clipboard: { ...collectClipboard(s.model, refs, s.activeLevelId, s.activeGroupId), cut: [] } });
    s.deleteSelection();
  },

  pasteClipboard: () => {
    const { clipboard, activeLevelId, activeGroupId } = get();
    if (!clipboard || clipboardIsEmpty(clipboard)) return;
    const { plants } = get().model;
    const putBack = !!clipboard.cut && ![...Object.keys(clipboard.plants ?? {}), ...clipboard.cut].some((id) => plants?.[id]);
    let pasted!: ReturnType<typeof cloneInto>;
    let adopted = false;
    commit((m) => {
      pasted = cloneInto(m, clipboard, activeLevelId, false, putBack ? 'none' : plantVaryOf(get()));
      // Pasting with a group open lands INSIDE that group (dev note): convert
      // the clones a group can hold from the copy's frame into the open group's
      // local frame (so they appear where the copy visually was), then adopt
      // them into the def. Every other kind (walls, stairs, roofs, notes, ...)
      // stays top level in world coordinates, where it was copied.
      // The source frame is the group's transform recorded at copy time, so a
      // paste into another Space (or after the group moved or went) still lands
      // where the copy showed.
      const sourceGroupId = clipboard.sourceGroupId ?? null;
      if (sourceGroupId !== activeGroupId) {
        const source = sourceGroupId
          ? (clipboard.sourceGroupTransform ?? m.groups[sourceGroupId]?.transform)
          : undefined;
        const target = activeGroupId ? m.groups[activeGroupId]?.transform : undefined;
        reframePasted(m, groupMemberPart(pasted), source, target);
      }
      const group = activeGroupId ? m.groups[activeGroupId] : undefined;
      if (group) {
        adoptPastedIntoDef(m, pasted, group);
        adopted = true;
      }
      return m;
    });
    if (putBack) set({ clipboard: { ...clipboard, cut: [...clipboard.cut!, ...(pasted.plantIds ?? [])] } });
    // Select the paste (open paths/loose edges as edges, every other kind as an
    // object), the same way a Move / Rotate / Mirror copy selects its copies.
    // With a group open only its new members: Move / Rotate / Mirror then work in
    // the group's local frame, which would send top-level kinds the wrong way.
    set({ ...selectedFromPasted(adopted ? groupMemberPart(pasted) : pasted), palette: null });
  },
});
