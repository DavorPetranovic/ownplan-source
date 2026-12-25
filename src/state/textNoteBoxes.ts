/**
 * Measured glyph boxes of the plan's text notes (world mm, unrotated, centred
 * on the note's anchor, or on the box centre a text box carries). Troika lays
 * text out asynchronously, so only the
 * renderer knows a note's real size: `TextAnnoView` records it on every layout
 * and the hover-pick (`updateHoverAt`) reads it to offer the note as a Tab
 * candidate. A plain module map, not store state: a layout must not re-render
 * the app, and the boxes are a cache of what is drawn, never saved.
 */
import type { Id, TextNoteBox } from '@core/index';

export const textNoteBoxes = new Map<Id, TextNoteBox>();

/** Record a note's box: `setTextNoteBox(id, [w, h, cx?, cy?])`, or the legacy `(id, w, h)`. */
export function setTextNoteBox(id: Id, box: TextNoteBox): void;
export function setTextNoteBox(id: Id, width: number, height: number): void;
export function setTextNoteBox(id: Id, box: TextNoteBox | number, height?: number): void {
  textNoteBoxes.set(id, typeof box === 'number' ? [box, height ?? 0] : box);
}
