/**
 * Neutral schedule tables (v88): the cells of the roof catchment and cut and
 * fill schedules, built once in core. The canvas table and the sheet emitters
 * (SVG + PDF through `export/annoPrint.ts`) both draw these, so the screen and
 * the prints show the same numbers.
 */
import type { SceneModel } from '../types';
import { cutFillRows, roofCatchment } from './surfaces';

export type SiteTable = 'roofCatchment' | 'cutFill';

export interface TableColumn {
  head: string;
  align: 'start' | 'end';
  /** Column width on paper (mm). */
  width: number;
}

export interface ScheduleTableData {
  title: string;
  columns: TableColumn[];
  rows: string[][];
  /**
   * What each row is when a built schedule groups (v114): a group heading,
   * a listed row or a group's subtotal. Absent = every row is listed.
   */
  rowKinds?: ('row' | 'group' | 'subtotal')[];
  /** Total row (absent = none). */
  total?: string[];
  /** Shown in place of the rows when there are none. */
  empty: string;
}

export const SITE_TABLE_TITLES: Record<SiteTable, string> = {
  roofCatchment: 'Roof catchment',
  cutFill: 'Cut and fill',
};

const f1 = (v: number): string => v.toFixed(1);
const f2 = (v: number): string => v.toFixed(2);

/** The cells of a site table. Units in heads use ² and ³; emitters without them substitute. */
export const siteScheduleTable = (m: SceneModel, table: SiteTable): ScheduleTableData => {
  if (table === 'roofCatchment') {
    const c = roofCatchment(m);
    return {
      title: SITE_TABLE_TITLES.roofCatchment,
      columns: [
        { head: 'Roof', align: 'start', width: 40 },
        { head: 'Plan m²', align: 'end', width: 20 },
      ],
      // v101: each roof's downpipes follow it, indented.
      rows: c.rows.flatMap((r) => [[r.name, f1(r.areaM2)], ...(r.downpipes ?? []).map((d) => [`  ${d.label}`, f1(d.areaM2)])]),
      total: c.rows.length > 1 ? ['Total', f1(c.totalM2)] : undefined,
      empty: 'no roofs yet',
    };
  }
  const rows = cutFillRows(m);
  const sum = (k: 'cutM3' | 'fillM3' | 'netM3'): number => rows.reduce((a, r) => a + r[k], 0);
  return {
    title: SITE_TABLE_TITLES.cutFill,
    columns: [
      { head: 'Pad', align: 'start', width: 26 },
      { head: 'RL', align: 'end', width: 14 },
      { head: 'Cut m³', align: 'end', width: 14 },
      { head: 'Fill m³', align: 'end', width: 14 },
      { head: 'Net m³', align: 'end', width: 14 },
    ],
    rows: rows.map((r) => [r.name, f2(r.levelMm / 1000), f1(r.cutM3), f1(r.fillM3), f1(r.netM3)]),
    total: rows.length > 1 ? ['Total', '', f1(sum('cutM3')), f1(sum('fillM3')), f1(sum('netM3'))] : undefined,
    empty: 'no pads over existing ground',
  };
};
