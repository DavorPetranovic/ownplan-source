/**
 * Documentation schedules (v103, gaps G24 and G25): the door and window
 * schedule with its full column set, the finishes schedule, the drawing index,
 * the planting schedule and the materials legend. Each builds the neutral cells
 * of `tables.ts` ({@link ScheduleTableData}); the canvas table and both sheet
 * emitters (SVG + PDF through `export/annoPrint.ts`) draw them, so the screen
 * and the prints agree.
 *
 * Every table has a fixed column list; a schedule annotation picks the columns
 * it shows (`ScheduleAnno.columns`, absent = the table's defaults). Pure.
 */
import type {
  Id,
  OpeningGlazing,
  OpeningKind,
  OpeningScheduleSpec,
  SceneModel,
  ScheduleAnno,
  ScheduleTable,
  WallOpening,
} from '../types';
import { LEVEL_0_ID, isFreeOpening } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { normalLeft } from '../geometry/vec2';
import { pointInPolygon } from '../geometry/pointInPolygon';
import { signedPolygonArea } from '../geometry/polygon';
import { openingLevelId, openingSpanPoints, openingThickness } from '../wall/openings';
import { roomScheduleRows, resolveRoomBoundary, roomLevelId, roomsOf } from '../rooms';
import { sheetsInBookOrder, sheetNumberOf } from '../doc/numbering';
import type { IssueTextContext } from '../layout/sheetText';
import { plantName } from '../planting/plan';
import { plantingAreaRows } from '../planting/schedule';
import { speciesOr } from '../planting/species';
import { openingMarkGroups } from './openingMarks';
import { LANDSCAPED_CLASSES, liveRegions, liveTerrains, SURFACE_CLASS_LABELS } from './surfaces';
import type { ScheduleTableData, TableColumn } from './tables';

/** The tables this module builds. */
export type DocTable = 'openings' | 'finishes' | 'drawings' | 'planting' | 'materials';

export const DOC_TABLES: readonly DocTable[] = ['openings', 'finishes', 'drawings', 'planting', 'materials'];

/** True for a table this module builds. */
export const isDocTable = (t: ScheduleTable | undefined): t is DocTable => (DOC_TABLES as readonly unknown[]).includes(t);

/** One column a table can show: its key (stored in `ScheduleAnno.columns`) and how it prints. */
export interface DocColumn extends TableColumn {
  key: string;
}

const col = (key: string, head: string, width: number, align: 'start' | 'end' = 'start'): DocColumn => ({ key, head, width, align });

/** Every column of each table, in table order. */
export const DOC_COLUMNS: Record<DocTable, readonly DocColumn[]> = {
  openings: [
    col('mark', 'Mark', 11),
    col('type', 'Type', 26),
    col('width', 'Width', 12, 'end'),
    col('height', 'Height', 12, 'end'),
    col('sill', 'Sill', 11, 'end'),
    col('head', 'Head', 11, 'end'),
    col('frame', 'Frame', 24),
    col('glazing', 'Glazing', 24),
    col('uValue', 'U-value', 13, 'end'),
    col('shgc', 'SHGC', 11, 'end'),
    col('area', 'Area m²', 13, 'end'),
    col('orientation', 'Facing', 13),
    col('qty', 'Qty', 9, 'end'),
    col('remarks', 'Remarks', 30),
  ],
  finishes: [
    col('number', 'No.', 10),
    col('name', 'Room', 26),
    col('level', 'Level', 18),
    col('floor', 'Floor', 28),
    col('walls', 'Walls', 28),
    col('ceiling', 'Ceiling', 28),
  ],
  drawings: [
    col('number', 'No.', 14),
    col('name', 'Drawing', 50),
    col('revision', 'Rev', 10),
    col('date', 'Date', 20),
  ],
  planting: [
    col('name', 'Planting', 34),
    col('botanical', 'Botanical name', 36),
    col('material', 'Material', 26),
    col('class', 'Class', 20),
    col('size', 'Height x spread m', 26),
    col('status', 'Status', 16),
    col('qty', 'Qty', 9, 'end'),
    col('area', 'Area m²', 14, 'end'),
  ],
  materials: [
    col('name', 'Material', 28),
    col('manufacturer', 'Manufacturer', 26),
    col('product', 'Product', 28),
    col('colour', 'Colour', 20),
    col('code', 'Code', 16),
  ],
};

/** The columns each table shows when the annotation names none. */
export const DEFAULT_DOC_COLUMNS: Record<DocTable, readonly string[]> = {
  openings: ['mark', 'type', 'width', 'height', 'sill', 'head', 'glazing', 'uValue', 'shgc', 'area', 'orientation', 'qty'],
  finishes: ['number', 'name', 'floor', 'walls', 'ceiling'],
  drawings: ['number', 'name', 'revision', 'date'],
  planting: ['name', 'material', 'qty', 'area'],
  materials: ['name', 'manufacturer', 'product', 'colour', 'code'],
};

/** The default title of each table. */
export const DOC_TABLE_TITLES: Record<DocTable, string> = {
  openings: 'Door + window schedule',
  finishes: 'Finishes schedule',
  drawings: 'Drawing index',
  planting: 'Planting schedule',
  materials: 'Materials legend',
};

/**
 * The column keys a schedule shows, in table order: the stored list with
 * unknown keys dropped, or the defaults when it names none of this table's.
 */
export const scheduleColumnKeys = (table: DocTable, columns: readonly string[] | undefined): string[] => {
  const known = DOC_COLUMNS[table].map((c) => c.key);
  const picked = columns ? known.filter((k) => columns.includes(k)) : [];
  return picked.length > 0 ? picked : [...DEFAULT_DOC_COLUMNS[table]];
};

/** The columns of `table` after `columns` toggles `key` (the result is never empty). */
export const toggleScheduleColumn = (table: DocTable, columns: readonly string[] | undefined, key: string): string[] => {
  const cur = scheduleColumnKeys(table, columns);
  const next = cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key];
  const known = DOC_COLUMNS[table].map((c) => c.key);
  const ordered = known.filter((k) => next.includes(k));
  return ordered.length > 0 ? ordered : cur;
};

// ---------------------------------------------------------------- openings

/** Compass points, clockwise from north. */
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

/**
 * The project's true north in degrees clockwise from plan up (+Y). Read
 * defensively: `DocSettings.trueNorth` arrives with gap G20; absent = plan up.
 */
export const scheduleTrueNorth = (m: SceneModel): number => {
  const t = (m.docSettings as { trueNorth?: unknown } | undefined)?.trueNorth;
  return typeof t === 'number' && Number.isFinite(t) ? t : 0;
};

/** The compass point of a plan direction, measured from true north. */
export const compassPoint = (dir: Vec2, trueNorthDeg = 0): string => {
  const plan = (Math.atan2(dir[0], dir[1]) * 180) / Math.PI; // clockwise from +Y
  const bearing = (((plan - trueNorthDeg) % 360) + 360) % 360;
  return COMPASS[Math.round(bearing / 45) % 8];
};

/**
 * The plan direction an opening faces (its outside), or null when its wall or
 * span is invalid. The outside is the side of the wall away from the storey's
 * rooms: a point a short step off each face is tested against the rooms of the
 * wall's storey, and the side not in a room wins. When both or neither side is
 * in a room, the side away from the centre of the storey's walls wins.
 * A free opening (v118) is tested on its own storey with its own depth; with
 * no room on either side it faces the side it swings to.
 */
/**
 * Stage 17: what {@link openingFacing} reads per storey (the storey's room
 * outlines and the centre of its wall baselines), worked out once per storey
 * for a whole schedule instead of once per opening. Same values, same order.
 */
export interface FacingContext {
  rings(level: Id): Vec2[][];
  /** The centre of the storey's wall baseline points; null when it has none. */
  centre(level: Id): Vec2 | null;
}

export const facingContext = (m: SceneModel): FacingContext => {
  const rings = new Map<Id, Vec2[][]>();
  const centres = new Map<Id, Vec2 | null>();
  return {
    rings: (level) => {
      let r = rings.get(level);
      if (!r) {
        r = roomsOf(m)
          .filter((x) => roomLevelId(x) === level)
          .map((x) => resolveRoomBoundary(m, x).outer);
        rings.set(level, r);
      }
      return r;
    },
    centre: (level) => {
      if (centres.has(level)) return centres.get(level)!;
      let sx = 0;
      let sy = 0;
      let k = 0;
      for (const ww of Object.values(m.walls)) {
        if ((ww.levelId ?? LEVEL_0_ID) !== level) continue;
        for (const p of ww.baseline) {
          sx += p[0];
          sy += p[1];
          k += 1;
        }
      }
      const c: Vec2 | null = k === 0 ? null : [sx / k, sy / k];
      centres.set(level, c);
      return c;
    },
  };
};

export const openingFacing = (m: SceneModel, o: WallOpening, ctx: FacingContext = facingContext(m)): Vec2 | null => {
  const thickness = openingThickness(m, o);
  const span = openingSpanPoints(m, o);
  if (thickness === null || !span) return null;
  const dx = span.end[0] - span.start[0];
  const dy = span.end[1] - span.start[1];
  const len = Math.hypot(dx, dy);
  if (len === 0) return null;
  const n = normalLeft([dx / len, dy / len]);
  const mid: Vec2 = [(span.start[0] + span.end[0]) / 2, (span.start[1] + span.end[1]) / 2];
  const step = thickness + 300;
  const left: Vec2 = [mid[0] + n[0] * step, mid[1] + n[1] * step];
  const right: Vec2 = [mid[0] - n[0] * step, mid[1] - n[1] * step];
  const level = openingLevelId(m, o);
  const rings = ctx.rings(level);
  const inRoom = (p: Vec2): boolean => rings.some((ring) => ring.length >= 3 && pointInPolygon(p, ring));
  const li = inRoom(left);
  const ri = inRoom(right);
  if (li !== ri) return li ? [-n[0], -n[1]] : n;
  // Rooms on both sides: an interior opening, which faces nowhere.
  if (li && ri) return null;
  // A free opening stands clear of the storey's walls: it faces the side it swings to.
  if (isFreeOpening(o)) return o.flipSwing ? [-n[0], -n[1]] : n;
  // Fallback: away from the centre of the storey's wall baselines.
  const c = ctx.centre(level);
  if (!c) return n;
  const away = (mid[0] - c[0]) * n[0] + (mid[1] - c[1]) * n[1];
  return away >= 0 ? n : [-n[0], -n[1]];
};

/** A change to schedule data: a value sets a field, null clears it, absent leaves it. */
export interface OpeningSpecPatch {
  frame?: string | null;
  glazingType?: string | null;
  uValue?: number | null;
  shgc?: number | null;
}

/**
 * `spec` with `patch` applied, or undefined when nothing is left. Blank text
 * and non-finite or negative numbers clear their field; SHGC is capped at 1.
 */
export const patchOpeningSpec = (spec: OpeningScheduleSpec | undefined, patch: OpeningSpecPatch): OpeningScheduleSpec | undefined => {
  const out: OpeningScheduleSpec = { ...(spec ?? {}) };
  const glazing: OpeningGlazing = { ...(spec?.glazing ?? {}) };
  const text = (v: string | null | undefined): string | null | undefined => (v === undefined ? undefined : v === null ? null : v.trim() || null);
  const numb = (v: number | null | undefined, max = Infinity): number | null | undefined =>
    v === undefined ? undefined : v === null || !Number.isFinite(v) || v < 0 ? null : Math.min(v, max);
  const frame = text(patch.frame);
  if (frame === null) delete out.frame;
  else if (frame !== undefined) out.frame = frame;
  const gt = text(patch.glazingType);
  if (gt === null) delete glazing.type;
  else if (gt !== undefined) glazing.type = gt;
  const u = numb(patch.uValue);
  if (u === null) delete glazing.uValue;
  else if (u !== undefined) glazing.uValue = u;
  const g = numb(patch.shgc, 1);
  if (g === null) delete glazing.shgc;
  else if (g !== undefined) glazing.shgc = g;
  if (Object.keys(glazing).length > 0) out.glazing = glazing;
  else delete out.glazing;
  return Object.keys(out).length > 0 ? out : undefined;
};

/** One row of the door and window schedule: openings alike in every scheduled field. */
export interface OpeningDocRow {
  mark: string;
  kind: OpeningKind;
  typeName: string;
  width: number;
  /** Clear height, sill to head (mm). */
  height: number;
  sill: number;
  /** Head height above the wall base, or a free opening's storey floor (mm). */
  head: number;
  frame: string;
  glazing: string;
  uValue: number | null;
  shgc: number | null;
  /** Area of one opening (m2). */
  areaM2: number;
  /** The compass points the openings of this row face, in compass order. */
  facing: string[];
  count: number;
  remarks: string;
  openingIds: Id[];
}

/**
 * The door and window schedule rows (v103). Openings share a row (and a mark)
 * when kind, type, size, frame, glazing and remarks all match; the facing
 * column lists every direction the row's openings face. The grouping and the
 * marks are `openingMarkGroups`'s, which the plan tags read too; doors come
 * before windows in the list.
 */
export const openingDocRows = (m: SceneModel): OpeningDocRow[] => {
  const north = scheduleTrueNorth(m);
  const facingCtx = facingContext(m);
  const order = (c: string): number => COMPASS.indexOf(c as (typeof COMPASS)[number]);
  const out = openingMarkGroups(m).map(({ mark, kind, fields, openings }): OpeningDocRow => {
    const { typeName, sill, head, spec, remarks } = fields;
    const { width } = openings[0];
    const facing = new Set<string>();
    for (const o of openings) {
      const dir = openingFacing(m, o, facingCtx);
      if (dir) facing.add(compassPoint(dir, north));
    }
    return {
      mark,
      kind,
      typeName,
      width,
      height: Math.max(0, head - sill),
      sill,
      head,
      frame: spec.frame ?? '',
      glazing: spec.glazing?.type ?? '',
      uValue: spec.glazing?.uValue ?? null,
      shgc: spec.glazing?.shgc ?? null,
      areaM2: (width * Math.max(0, head - sill)) / 1e6,
      facing: [...facing].sort((a, b) => order(a) - order(b)),
      count: openings.length,
      remarks,
      openingIds: openings.map((o) => o.id),
    };
  });
  return out.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'door' ? -1 : 1));
};

const mm = (v: number): string => `${Math.round(v)}`;
const num = (v: number | null, digits: number): string => (v === null ? '' : `${Number(v.toFixed(digits))}`);

const openingCells = (r: OpeningDocRow): Record<string, string> => ({
  mark: r.mark,
  type: r.typeName,
  width: mm(r.width),
  height: mm(r.height),
  sill: mm(r.sill),
  head: mm(r.head),
  frame: r.frame,
  glazing: r.glazing,
  uValue: num(r.uValue, 2),
  shgc: num(r.shgc, 2),
  area: r.areaM2.toFixed(2),
  orientation: r.facing.join(', '),
  qty: `${r.count}`,
  remarks: r.remarks,
});

// ---------------------------------------------------------------- the others

/** The finishes schedule rows: every room with at least one finish, in room schedule order. */
const finishesCells = (m: SceneModel): Record<string, string>[] =>
  roomScheduleRows(m)
    .filter((r) => r.floor || r.walls || r.ceiling)
    .map((r) => ({ number: r.number, name: r.name, level: r.level, floor: r.floor, walls: r.walls, ceiling: r.ceiling }));

/** A sheet field by name, matched trimmed and case-insensitively. */
const fieldOf = (fields: Record<string, string> | undefined, name: string): string => {
  for (const [k, v] of Object.entries(fields ?? {})) if (k.trim().toLowerCase() === name.toLowerCase()) return v?.trim() ?? '';
  return '';
};

/**
 * The drawing index rows: every sheet in book order with its number, name,
 * revision and date. Revision and date come from the Issue ledger (the
 * revision each sheet last went out at, `issueBySheet`), else the sheet's own
 * title block; the date falls back to a Date field (sheet first, then its group).
 */
const drawingCells = (m: SceneModel, issueBySheet?: Readonly<Record<Id, IssueTextContext>>): Record<string, string>[] =>
  sheetsInBookOrder(m).map((s) => {
    const group = s.groupId ? m.sheetGroups?.[s.groupId] : undefined;
    const issue = issueBySheet?.[s.id];
    return {
      number: sheetNumberOf(m, s),
      name: s.name,
      revision: issue?.revision?.trim() || s.titleBlock?.revision?.trim() || '',
      date: (issue?.revision ? issue.revisionDate?.trim() : '') || s.titleBlock?.date?.trim() || fieldOf(s.fields, 'Date') || fieldOf(group?.fields, 'Date'),
    };
  });

/**
 * The planting schedule rows: the planted terrain regions (classed deep soil
 * or landscaped; a region with no class is left out) on live terrains, grouped by name (the material's name when the
 * region has none) and material, with their count and plan area.
 */
const plantingCells = (m: SceneModel, shown: readonly string[]): Record<string, string>[] => {
  const rows = new Map<string, { name: string; material: string; cls: string; qty: number; areaMm2: number }>();
  for (const t of liveTerrains(m)) {
    for (const r of liveRegions(t)) {
      const cls = r.surfaceClass;
      if (!cls || !LANDSCAPED_CLASSES.has(cls)) continue;
      const material = m.materials[r.materialId]?.name ?? '';
      const name = r.name?.trim() || material || 'Planting';
      const key = `${name}|${material}|${cls}`;
      const area = Math.abs(signedPolygonArea(r.outline));
      const row = rows.get(key);
      if (row) {
        row.qty += 1;
        row.areaMm2 += area;
      } else rows.set(key, { name, material, cls: SURFACE_CLASS_LABELS[cls], qty: 1, areaMm2: area });
    }
  }
  const regions = [...rows.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((r) => ({ name: r.name, material: r.material, class: r.cls, qty: `${r.qty}`, area: (r.areaMm2 / 1e6).toFixed(1) }));
  return [...plantCells(m, shown), ...areaCells(m), ...regions];
};

/** The planting areas of the planting schedule: a row per species with its estimated number of plants (v124). */
const areaCells = (m: SceneModel): Record<string, string>[] =>
  plantingAreaRows(m.plantingAreas).map(({ area, element, values: v }) => ({
    name: v.species ? `${v.name}, ${v.species}` : v.name,
    botanical: v.botanical,
    material: '',
    class: element,
    size: '',
    status: PLANT_STATUS[area.renovation ?? 'existing'],
    qty: v.plants === undefined ? '' : `${v.plants}`,
    area: v.area === undefined ? '' : v.area.toFixed(1),
  }));

const PLANT_STATUS = { existing: 'Retain', demolition: 'Remove', proposed: 'Proposed' } as const;

/** The single plants of the planting schedule: one row per name, size and status with their count, as far as `shown` lists those columns (v124). */
const plantCells = (m: SceneModel, shown: readonly string[]): Record<string, string>[] => {
  const rows = new Map<string, Record<string, string> & { qty: string }>();
  const metres = (v: number): string => String(Math.round(v / 100) / 10);
  for (const p of Object.values(m.plants ?? {})) {
    const name = plantName(p);
    const size = shown.includes('size') ? `${metres(p.height)} x ${metres(p.spread)}` : '';
    const status = shown.includes('status') ? PLANT_STATUS[p.renovation ?? 'existing'] : '';
    const key = `${name}|${p.speciesId}|${size}|${status}`;
    const row = rows.get(key);
    if (row) row.qty = `${Number(row.qty) + 1}`;
    else rows.set(key, { name, botanical: speciesOr(p.speciesId, p.form).botanical, material: '', class: '', size, status, qty: '1', area: '' });
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name) || a.size.localeCompare(b.size, undefined, { numeric: true }));
};

/** The materials legend rows: every material with product data, by name. */
const materialCells = (m: SceneModel): Record<string, string>[] =>
  Object.values(m.materials)
    .filter((mat) => mat.product && Object.values(mat.product).some((v) => typeof v === 'string' && v.trim()))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((mat) => ({
      name: mat.name,
      manufacturer: mat.product?.manufacturer?.trim() ?? '',
      product: mat.product?.product?.trim() ?? '',
      colour: mat.product?.colour?.trim() ?? '',
      code: mat.product?.code?.trim() ?? '',
    }));

const EMPTY: Record<DocTable, string> = {
  openings: 'no openings yet',
  finishes: 'no room finishes yet',
  drawings: 'no sheets yet',
  planting: 'no plants or planted regions yet',
  materials: 'no product data on materials',
};

/** The cells of a documentation table with the columns `columns` picks (absent = the defaults). */
export const docScheduleTable = (
  m: SceneModel,
  table: DocTable,
  columns?: readonly string[],
  issueBySheet?: Readonly<Record<Id, IssueTextContext>>,
): ScheduleTableData => {
  const keys = scheduleColumnKeys(table, columns);
  const cols = keys.map((k) => DOC_COLUMNS[table].find((c) => c.key === k)!);
  const cells =
    table === 'openings'
      ? openingDocRows(m).map(openingCells)
      : table === 'finishes'
        ? finishesCells(m)
        : table === 'drawings'
          ? drawingCells(m, issueBySheet)
          : table === 'planting'
            ? plantingCells(m, keys)
            : materialCells(m);
  return {
    title: DOC_TABLE_TITLES[table],
    columns: cols.map(({ head, align, width }) => ({ head, align, width })),
    rows: cells.map((c) => keys.map((k) => c[k] ?? '')),
    empty: EMPTY[table],
  };
};

/** The cells a schedule annotation of a documentation table shows. */
export const scheduleAnnoTable = (
  m: SceneModel,
  anno: ScheduleAnno,
  issueBySheet?: Readonly<Record<Id, IssueTextContext>>,
): ScheduleTableData | null => (isDocTable(anno.table) ? docScheduleTable(m, anno.table, anno.columns, issueBySheet) : null);
