/**
 * Schedules as project items (v111, Dev Note 2726109b): the cells of any
 * schedule table in the neutral {@link ScheduleTableData} form, so the
 * spreadsheet view, the sheet drawing and the SVG and PDF prints all read one
 * source. The tables that print through their own code on plans (area, rooms,
 * wall types, keynotes) are turned into the same cells here. Pure.
 */
import type { Id, ProjectSchedule, SceneModel, ScheduleReport, ScheduleTable, Viewport } from '../types';
import { definitionTableData } from './builder';
import { SCHEDULE_TABLES } from '../types';
import { roomScheduleRows } from '../rooms';
import { wallTypeScheduleRows } from '../wall/wallTypes';
import { keynoteLegendRows } from '../annotation/annoKit';
import type { IssueTextContext } from '../layout/sheetText';
import { daScheduleRows } from './area';
import { DOC_TABLE_TITLES, docScheduleTable, isDocTable } from './docTables';
import { siteScheduleTable, SITE_TABLE_TITLES, type ScheduleTableData } from './tables';

/** What the New menu and the table picker call each table. */
export const SCHEDULE_TABLE_LABELS: Readonly<Record<ScheduleTable, string>> = {
  area: 'Area schedule',
  openings: DOC_TABLE_TITLES.openings,
  rooms: 'Room schedule',
  finishes: DOC_TABLE_TITLES.finishes,
  drawings: DOC_TABLE_TITLES.drawings,
  planting: DOC_TABLE_TITLES.planting,
  materials: DOC_TABLE_TITLES.materials,
  wallTypes: 'Wall type schedule',
  keynotes: 'Keynotes',
  roofCatchment: SITE_TABLE_TITLES.roofCatchment,
  cutFill: SITE_TABLE_TITLES.cutFill,
};

/** True for a stored table name. */
export const isScheduleTable = (x: unknown): x is ScheduleTable => (SCHEDULE_TABLES as readonly unknown[]).includes(x);

/** The cells of `table` with the columns `columns` picks (only the tables with a column list read it). */
export const scheduleTableData = (
  m: SceneModel,
  table: ScheduleTable,
  columns?: readonly string[],
  issueBySheet?: Readonly<Record<Id, IssueTextContext>>,
): ScheduleTableData => {
  if (isDocTable(table)) return docScheduleTable(m, table, columns, issueBySheet);
  if (table === 'roofCatchment' || table === 'cutFill') return siteScheduleTable(m, table);
  if (table === 'rooms') {
    const rows = roomScheduleRows(m);
    const total = rows.reduce((a, r) => a + r.areaMm2, 0);
    // A room another room counts the region for says why its area is blank (roomScheduleColumns).
    const noted = rows.some((r) => r.note);
    const t: ScheduleTableData = {
      title: SCHEDULE_TABLE_LABELS.rooms,
      columns: [
        { head: 'No.', align: 'start', width: 12 },
        { head: 'Name', align: 'start', width: 32 },
        { head: 'Level', align: 'start', width: 20 },
        { head: 'Area m²', align: 'end', width: 18 },
        { head: 'Floor', align: 'start', width: 24 },
        { head: 'Walls', align: 'start', width: 24 },
        { head: 'Ceiling', align: 'start', width: 24 },
      ],
      rows: rows.map((r) => [r.number, r.name, r.level, r.area ? (r.areaMm2 / 1e6).toFixed(2) : '', r.floor, r.walls, r.ceiling]),
      total: rows.length > 1 ? ['', 'Total', '', (total / 1e6).toFixed(2), '', '', ''] : undefined,
      empty: 'no rooms yet',
    };
    if (noted) {
      t.columns.push({ head: 'Note', align: 'start', width: 24 });
      t.rows = t.rows.map((c, i) => [...c, rows[i].note]);
      if (t.total) t.total = [...t.total, ''];
    }
    return t;
  }
  if (table === 'wallTypes') {
    return {
      title: SCHEDULE_TABLE_LABELS.wallTypes,
      columns: [
        { head: 'Mark', align: 'start', width: 14 },
        { head: 'Name', align: 'start', width: 38 },
        { head: 'Thickness', align: 'end', width: 18 },
        { head: 'Skins', align: 'start', width: 90 },
        { head: 'Walls', align: 'end', width: 12 },
      ],
      rows: wallTypeScheduleRows(m).map((r) => [r.mark, r.name, String(Math.round(r.thickness * 10) / 10), r.skins, String(r.count)]),
      empty: 'no wall types yet',
    };
  }
  if (table === 'keynotes') {
    return {
      title: SCHEDULE_TABLE_LABELS.keynotes,
      columns: [
        { head: 'Code', align: 'start', width: 12 },
        { head: 'Note', align: 'start', width: 68 },
      ],
      rows: keynoteLegendRows(m).map((k) => [k.code, k.text]),
      empty: 'no keynotes yet',
    };
  }
  return {
    title: SCHEDULE_TABLE_LABELS.area,
    columns: [
      { head: 'Item', align: 'start', width: 44 },
      { head: 'Area', align: 'end', width: 20 },
    ],
    rows: daScheduleRows(m).map((r) => [r.label, r.label.includes('%') ? r.areaM2.toFixed(1) : `${r.areaM2.toFixed(1)} m²`]),
    empty: 'no areas yet',
  };
};

/** The cells a project schedule shows, titled with its name: its report while set, else its definition. */
export const projectScheduleData = (
  m: SceneModel,
  s: ProjectSchedule,
  issueBySheet?: Readonly<Record<Id, IssueTextContext>>,
): ScheduleTableData =>
  !s.report && s.definition
    ? definitionTableData(m, s.definition, s.name, { issueBySheet })
    : { ...scheduleTableData(m, s.report ?? 'area', undefined, issueBySheet), title: s.name };

/** What the report picker calls each calculated report (v114). */
export const SCHEDULE_REPORT_LABELS: Readonly<Record<ScheduleReport, string>> = {
  area: SCHEDULE_TABLE_LABELS.area,
  roofCatchment: SCHEDULE_TABLE_LABELS.roofCatchment,
  cutFill: SCHEDULE_TABLE_LABELS.cutFill,
};

/** Paper layout of a printed table (mm): row pitch, title band and the rules' gaps. */
export const SCHEDULE_PRINT = { pitch: 4.2, titleBand: 1.4, ruleGap: 1.2, foot: 1.4 } as const;

/**
 * The paper size (mm) a table takes when printed by the sheet emitters: the
 * column widths across, the title, header, rows and total down. A sheet
 * drawing of a schedule sizes its frame from it.
 */
export const scheduleTablePaperSize = (t: ScheduleTableData): { w: number; h: number } => {
  const w = t.columns.reduce((a, c) => a + c.width, 0);
  const rows = Math.max(1, t.rows.length) + 1 + (t.total ? 1 : 0);
  const h = SCHEDULE_PRINT.titleBand + rows * SCHEDULE_PRINT.pitch + SCHEDULE_PRINT.ruleGap * (t.total ? 2 : 1) + SCHEDULE_PRINT.foot + 3.2;
  return { w, h };
};

/** How many times its natural size a schedule drawing prints its table: 1 over the drawing's scale, 1 without one. */
export const scheduleDrawingSize = (vp: Pick<Viewport, 'scale'>): number => (vp.scale && vp.scale > 0 ? 1 / vp.scale : 1);

/**
 * The frame a schedule drawing takes on its sheet (paper mm, y-up): the
 * table's live size hung from the stored frame's top-left corner, so a table
 * that gains rows grows downward. A gone schedule keeps the stored frame.
 */
export const scheduleDrawingRect = (m: SceneModel, vp: Viewport): { x: number; y: number; w: number; h: number } => {
  const s = vp.scheduleId ? m.schedules?.[vp.scheduleId] : undefined;
  if (!s) return vp.sheetRect;
  const size = scheduleTablePaperSize(projectScheduleData(m, s));
  const k = scheduleDrawingSize(vp);
  const top = vp.sheetRect.y + vp.sheetRect.h;
  return { x: vp.sheetRect.x, y: top - size.h * k, w: size.w * k, h: size.h * k };
};

/** The project's schedules in name order. */
export const schedulesOf = (m: Pick<SceneModel, 'schedules'>): ProjectSchedule[] =>
  Object.values(m.schedules ?? {}).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
