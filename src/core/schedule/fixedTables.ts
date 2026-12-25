/**
 * The fixed tables of v111 as builder definitions: what the v114 migration and
 * the starting sets list. Pure.
 */
import type { ScheduleCondition, ScheduleDefinition, ScheduleTable } from '../types';
import { scheduleField } from './builder';
import { LANDSCAPED_CLASSES, SURFACE_CLASS_LABELS } from './surfaces';

/** v111 column keys of the documentation tables, as builder fields. */
const COLUMN_MAP: Record<string, string> = {
  area: 'unitArea',
  orientation: 'facing',
  qty: 'count',
  floor: 'floorFinish',
  walls: 'wallFinish',
  ceiling: 'ceilingFinish',
};

const DEFAULT_V111: Partial<Record<ScheduleTable, string[]>> = {
  openings: ['mark', 'type', 'width', 'height', 'sill', 'head', 'glazing', 'uValue', 'shgc', 'area', 'orientation', 'qty'],
  finishes: ['number', 'name', 'floor', 'walls', 'ceiling'],
  drawings: ['number', 'name', 'revision', 'date'],
  planting: ['name', 'material', 'qty', 'area'],
  materials: ['name', 'manufacturer', 'product', 'colour', 'code'],
};

const notEmpty = (field: string): ScheduleCondition => ({ field, op: 'notEmpty' });

/**
 * The definition that lists the rows a v111 fixed table listed, with its
 * columns (v114 migration), or null for a calculated report.
 */
export const definitionForTable = (table: ScheduleTable, columns?: readonly string[]): ScheduleDefinition | null => {
  const d = listingForTable(table, columns);
  // The heads the v111 table printed where they differ from the field labels.
  const heads = V111_HEADINGS[table];
  if (d && heads) {
    const kept = Object.entries(heads).filter(([k]) => d.columns.includes(k));
    if (kept.length) d.headings = Object.fromEntries(kept);
  }
  return d;
};

const V111_HEADINGS: Partial<Record<ScheduleTable, Record<string, string>>> = {
  finishes: { name: 'Room' },
  drawings: { name: 'Drawing' },
  materials: { name: 'Material' },
  planting: { name: 'Planting' },
  openings: { unitArea: 'Area m²' },
};

const listingForTable = (table: ScheduleTable, columns?: readonly string[]): ScheduleDefinition | null => {
  const cols = (fallback: string[]): string[] => {
    const picked = columns?.length ? columns : DEFAULT_V111[table] ?? fallback;
    return picked.map((k) => (table === 'planting' && k === 'area' ? 'area' : COLUMN_MAP[k] ?? k)).filter((k) => scheduleField(k));
  };
  const base = { match: 'all' as const, conditions: [] as ScheduleDefinition['conditions'] };
  switch (table) {
    case 'openings':
      return { ...base, sources: ['opening'], columns: cols([]), itemize: false };
    case 'rooms':
      return { ...base, sources: ['room'], columns: ['number', 'name', 'level', 'area', 'floorFinish', 'wallFinish', 'ceilingFinish'], totals: true };
    case 'finishes':
      return { sources: ['room'], match: 'any', conditions: ['floorFinish', 'wallFinish', 'ceilingFinish'].map(notEmpty), columns: cols([]) };
    case 'drawings':
      return { ...base, sources: ['sheet'], columns: cols([]) };
    case 'planting':
      return {
        sources: ['surface'],
        match: 'any',
        conditions: [...LANDSCAPED_CLASSES].map((c) => ({ field: 'class', op: 'is' as const, value: SURFACE_CLASS_LABELS[c] })),
        columns: cols([]),
        itemize: false,
      };
    case 'materials':
      return { sources: ['material'], match: 'any', conditions: ['manufacturer', 'product', 'colour', 'code'].map(notEmpty), columns: cols([]) };
    case 'wallTypes':
      return { ...base, sources: ['wallType'], columns: ['mark', 'name', 'thickness', 'skins', 'wallCount'] };
    case 'keynotes':
      return { ...base, sources: ['keynote'], columns: ['code', 'text'] };
    default:
      return null;
  }
};
