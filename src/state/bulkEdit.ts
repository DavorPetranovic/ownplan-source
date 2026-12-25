/**
 * One edit applied to several elements as one undo step. Each element goes
 * through its own setter (`updateStructural`, `updateRoof`, ...), so the rules
 * that setter holds (a refused value, a field of the wrong kind) still hold per
 * element; the gesture machinery composes the commits into a single one.
 *
 * The setters of one call read the model as it was before the edit, so this
 * serves edits where no element's result depends on another's. Doors and
 * windows share a wall and check each other: they go through `updateOpenings`.
 */
import type { Id } from '@core/index';
import { endGesture, inGesture } from './gesture';

let runs = 0;

export const bulkEdit = (ids: readonly Id[], edit: (id: Id) => void): void => {
  const key = `bulk:${++runs}`;
  inGesture(key, () => ids.forEach((id) => edit(id)));
  endGesture(key, { close: true });
};
