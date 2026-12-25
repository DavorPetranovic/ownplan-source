/**
 * Load normalisation of the v103 schedule data (gaps G24, G25): schedule
 * columns, opening frame and glazing (on types and openings), opening remarks
 * and material product data. Additive fields, so nothing migrates; a value of
 * the wrong shape is dropped so the schedules never print garbage.
 */
import { cleanScheduleDefinition } from '../schedule/builder';
import { definitionForTable } from '../schedule/fixedTables';
import { SCHEDULE_REPORTS, SCHEDULE_TABLES, type ScheduleReport, type ScheduleTable, type MaterialProduct, type OpeningScheduleSpec, type SceneModel, type Space, type Id } from '../types';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);
const nonNeg = (v: unknown, max = Infinity): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(v, max) : undefined;

/** A clean copy of stored opening schedule data, or undefined when nothing valid is left. */
export const cleanOpeningSpec = (raw: unknown): OpeningScheduleSpec | undefined => {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const out: OpeningScheduleSpec = {};
  const frame = str(r.frame);
  if (frame) out.frame = frame;
  if (r.glazing && typeof r.glazing === 'object') {
    const g = r.glazing as Record<string, unknown>;
    const glazing = {
      ...(str(g.type) ? { type: str(g.type) } : {}),
      ...(nonNeg(g.uValue) !== undefined ? { uValue: nonNeg(g.uValue) } : {}),
      ...(nonNeg(g.shgc, 1) !== undefined ? { shgc: nonNeg(g.shgc, 1) } : {}),
    };
    if (Object.keys(glazing).length > 0) out.glazing = glazing;
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

const cleanProduct = (raw: unknown): MaterialProduct | undefined => {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const out: MaterialProduct = {};
  for (const k of ['manufacturer', 'product', 'colour', 'code'] as const) {
    const v = str(r[k]);
    if (v) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

/** Normalise one model's v103 schedule data in place. */
export const normalizeScheduleData = (m: SceneModel): void => {
  for (const a of Object.values(m.annotations ?? {})) {
    if (!a || a.kind !== 'schedule') continue;
    if (a.table !== undefined && !(SCHEDULE_TABLES as readonly unknown[]).includes(a.table)) delete a.table;
    if (a.columns !== undefined) {
      const cols = Array.isArray(a.columns) ? a.columns.filter((c): c is string => typeof c === 'string') : [];
      if (cols.length > 0) a.columns = cols;
      else delete a.columns;
    }
  }
  for (const o of Object.values(m.openings ?? {})) {
    if (!o) continue;
    if (o.spec !== undefined) {
      const spec = cleanOpeningSpec(o.spec);
      if (spec) o.spec = spec;
      else delete o.spec;
    }
    if (o.remarks !== undefined && !str(o.remarks)) delete o.remarks;
  }
  for (const t of Object.values(m.openingTypes ?? {})) {
    if (!t || t.spec === undefined) continue;
    const spec = cleanOpeningSpec(t.spec);
    if (spec) t.spec = spec;
    else delete t.spec;
  }
  for (const mat of Object.values(m.materials ?? {})) {
    if (!mat || mat.product === undefined) continue;
    const p = cleanProduct(mat.product);
    if (p) mat.product = p;
    else delete mat.product;
  }
  normalizeProjectSchedules(m);
};

/**
 * v111: project schedules and their sheet drawings. A schedule needs an id,
 * a name and a table this build reads; a drawing of a schedule that is gone
 * is dropped, like a drawing of a deleted view.
 */
export const normalizeProjectSchedules = (m: SceneModel): void => {
  const raw = (m as { schedules?: unknown }).schedules;
  if (raw !== undefined) {
    const clean: NonNullable<SceneModel['schedules']> = {};
    if (raw && typeof raw === 'object') {
      for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
        const r = v as Record<string, unknown> | null;
        if (!r || typeof r !== 'object') continue;
        const name = str(r.name) ?? 'Schedule';
        // v114: a definition, a calculated report, or both (the report shows, the definition is parked).
        const def = r.definition !== undefined ? cleanScheduleDefinition(r.definition) : null;
        const report = (SCHEDULE_REPORTS as readonly unknown[]).includes(r.report) ? (r.report as ScheduleReport) : null;
        if (def || report) {
          clean[id] = { id, name, ...(def ? { definition: def } : {}), ...(report ? { report } : {}) };
          continue;
        }
        // v111 -> v114: a fixed table becomes the definition that lists its rows.
        if (!(SCHEDULE_TABLES as readonly unknown[]).includes(r.table)) continue;
        const table = r.table as ScheduleTable;
        const cols = Array.isArray(r.columns) ? r.columns.filter((c): c is string => typeof c === 'string') : [];
        const migrated = definitionForTable(table, cols);
        if (migrated) clean[id] = { id, name, definition: migrated };
        else if ((SCHEDULE_REPORTS as readonly unknown[]).includes(table)) clean[id] = { id, name, report: table as ScheduleReport };
      }
    }
    if (Object.keys(clean).length) m.schedules = clean;
    else delete m.schedules;
  }
  for (const sheet of Object.values(m.sheets ?? {})) {
    for (const vp of Object.values(sheet?.viewports ?? {})) {
      if (!vp || vp.scheduleId === undefined) continue;
      if (typeof vp.scheduleId !== 'string' || !m.schedules?.[vp.scheduleId]) delete sheet.viewports[vp.id];
    }
  }
};

/** Normalise the hosted types' schedule data on a project's Spaces in place. */
export const normalizeSpaceSpecs = (spaces: Record<Id, Space>): void => {
  for (const s of Object.values(spaces)) {
    if (!s?.object || s.object.spec === undefined) continue;
    const spec = cleanOpeningSpec(s.object.spec);
    if (spec) s.object.spec = spec;
    else delete s.object.spec;
  }
};
