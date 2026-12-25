/**
 * The column a schedule's spreadsheet view points at in its builder (v114
 * follow-up): a header click in `ScheduleView` marks the column, and the
 * Columns card in `ScheduleRail` highlights and scrolls to its row. Transient
 * UI state: never saved, never an undo step.
 */
import { useSyncExternalStore } from 'react';
import type { Id } from '@core/index';

export type ScheduleColumnFocus = { scheduleId: Id; key: string } | null;

let focus: ScheduleColumnFocus = null;
const listeners = new Set<() => void>();

export const setScheduleColumnFocus = (next: ScheduleColumnFocus): void => {
  if (focus?.scheduleId === next?.scheduleId && focus?.key === next?.key) return;
  focus = next;
  listeners.forEach((l) => l());
};

export const getScheduleColumnFocus = (): ScheduleColumnFocus => focus;

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The focused column key of schedule `scheduleId`, or null. */
export const useScheduleColumnFocus = (scheduleId: Id): string | null =>
  useSyncExternalStore(subscribe, () => (focus?.scheduleId === scheduleId ? focus.key : null));
