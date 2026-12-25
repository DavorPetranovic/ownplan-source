/**
 * Edits of project schedules (v111; v114 the builder): pure operations on the
 * host model, each one undo step through the doc slice. They return false
 * when refused (an empty name, a gone schedule, no change), so the slice
 * commits nothing.
 */
import type { Id, SceneModel, ScheduleDefinition, ScheduleReport } from '../types';
import { SCHEDULE_REPORTS } from '../types';
import { cleanScheduleDefinition } from './builder';
import { nextDrawingNumber } from '../doc/numbering';

/** What a schedule shows: a definition it lists, or a calculated report. */
export type ScheduleContent = { definition: ScheduleDefinition } | { report: ScheduleReport };

export const addSchedule = (m: SceneModel, id: Id, name: string, content: ScheduleContent): boolean => {
  const n = name.trim();
  if (!n || m.schedules?.[id]) return false;
  if ('report' in content) {
    if (!SCHEDULE_REPORTS.includes(content.report)) return false;
    m.schedules = { ...(m.schedules ?? {}), [id]: { id, name: n, report: content.report } };
    return true;
  }
  const d = cleanScheduleDefinition(content.definition);
  if (!d) return false;
  m.schedules = { ...(m.schedules ?? {}), [id]: { id, name: n, definition: d } };
  return true;
};

export const renameSchedule = (m: SceneModel, id: Id, name: string): boolean => {
  const s = m.schedules?.[id];
  const n = name.trim();
  if (!s || !n || n === s.name) return false;
  s.name = n;
  return true;
};

/** Replace what a schedule lists (a report it showed gives way; the same definition restores a parked one). */
export const setScheduleDefinition = (m: SceneModel, id: Id, definition: ScheduleDefinition): boolean => {
  const s = m.schedules?.[id];
  const d = cleanScheduleDefinition(definition);
  if (!s || !d || (!s.report && JSON.stringify(d) === JSON.stringify(s.definition))) return false;
  s.definition = d;
  delete s.report;
  return true;
};

/** Show a calculated report in place of a definition, which stays parked for switching back. */
export const setScheduleReport = (m: SceneModel, id: Id, report: ScheduleReport): boolean => {
  const s = m.schedules?.[id];
  if (!s || !SCHEDULE_REPORTS.includes(report) || s.report === report) return false;
  s.report = report;
  return true;
};

/**
 * Place schedule `scheduleId` on sheet `sheetId` as drawing `id`, its frame
 * `rect` (paper mm, y-up). The frame's top-left stays put; its size follows
 * the table (`scheduleDrawingRect`).
 */
export const placeScheduleDrawing = (
  m: SceneModel,
  sheetId: Id,
  id: Id,
  scheduleId: Id,
  rect: { x: number; y: number; w: number; h: number },
): boolean => {
  const sheet = m.sheets[sheetId];
  if (!sheet || sheet.viewports[id] || !m.schedules?.[scheduleId]) return false;
  sheet.viewports[id] = { id, viewId: '', scheduleId, sheetRect: rect, number: nextDrawingNumber(sheet) };
  return true;
};

/** Delete a schedule and every sheet drawing of it. */
export const deleteSchedule = (m: SceneModel, id: Id): boolean => {
  if (!m.schedules?.[id]) return false;
  delete m.schedules[id];
  for (const sheet of Object.values(m.sheets)) {
    for (const vp of Object.values(sheet.viewports)) if (vp.scheduleId === id) delete sheet.viewports[vp.id];
  }
  return true;
};
