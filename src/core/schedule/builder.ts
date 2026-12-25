/**
 * The schedule builder (v114, Dev Note 2726109b): a schedule is a definition
 * the user builds in Properties (the elements or records it lists, the
 * conditions a row meets, the columns in order, the sort, an optional
 * grouping with subtotals) instead of one of a set of fixed tables.
 *
 * Every source turns its elements into rows of field values; the fields are
 * the elements' real properties (name, layer, level, renovation, type,
 * dimensions, material...). A field one source lacks is blank on its rows.
 * The result is the neutral {@link ScheduleTableData} the spreadsheet view,
 * the sheet drawing and the SVG, PDF and DXF prints all read. Pure.
 */
import type {
  Id,
  ScheduleCondition,
  ScheduleConditionGroup,
  ScheduleDefinition,
  ScheduleOp,
  ScheduleSource,
  SceneModel,
} from '../types';
import { DEFAULT_DIM_STYLE_ID, LEVEL_0_ID, SCHEDULE_OPS, SCHEDULE_SOURCES, isFreeOpening } from '../types';
import { orderedLevels, wallHeight, wallThickness } from '../model';
import { roomScheduleRows, roomsOf, roomLevelId } from '../rooms';
import { wallSegmentLength } from '../wall/openings';
import { wallTypeScheduleRows } from '../wall/wallTypes';
import { keynoteLegendRows } from '../annotation/annoKit';
import { roofPitch } from '../roofs/resolve';
import { resolveStair, stairRiserHeights } from '../stairs/resolve';
import { resolveSectionProfile } from '../profiles/resolve';
import { slabTypeOf } from '../slabs';
import { extrusionAreaMm2 } from '../annotation/measure';
import { groupedMm, pathLength, signedPolygonArea } from '../geometry/polygon';
import { textAdvance } from '../text/fonts';
import { statusOf } from '../renovation';
import { plantElement, plantingAreaRows, plantValues, plantsInOrder } from '../planting/schedule';
import { lampValues, lampsInOrder } from '../lamp/schedule';
import { sheetsInBookOrder, sheetNumberOf } from '../doc/numbering';
import type { IssueTextContext } from '../layout/sheetText';
import { compassPoint, facingContext, openingDocRows, openingFacing, scheduleTrueNorth } from './docTables';
import { liveRegions, liveTerrains, SURFACE_CLASS_LABELS } from './surfaces';
import type { ScheduleTableData } from './tables';

// ---------------------------------------------------------------- vocabulary

/** What the kind picker calls each source. */
export const SCHEDULE_SOURCE_LABELS: Readonly<Record<ScheduleSource, string>> = {
  wall: 'Walls',
  opening: 'Doors + windows',
  room: 'Rooms',
  slab: 'Slabs + solids',
  roof: 'Roofs',
  column: 'Columns',
  beam: 'Beams',
  stair: 'Stairs',
  railing: 'Railings',
  plant: 'Plants',
  plantingArea: 'Planting areas',
  lamp: 'Lamps',
  surface: 'Site surfaces',
  wallType: 'Wall types',
  material: 'Materials',
  sheet: 'Sheets',
  keynote: 'Keynotes',
};

/** The element kinds a schedule lists from the model, in picker order. */
export const SCHEDULE_MODEL_SOURCES: readonly ScheduleSource[] = ['wall', 'opening', 'room', 'slab', 'roof', 'column', 'beam', 'stair', 'railing', 'plant', 'plantingArea', 'lamp', 'surface'];

/** The project records a schedule lists, in picker order. */
export const SCHEDULE_RECORD_SOURCES: readonly ScheduleSource[] = ['wallType', 'material', 'sheet', 'keynote'];

/** Short source labels for the narrow Lists picker. */
export const SCHEDULE_SOURCE_SHORT_LABELS: Readonly<Record<ScheduleSource, string>> = {
  ...SCHEDULE_SOURCE_LABELS,
  opening: 'Doors, windows',
  slab: 'Slabs',
  surface: 'Surfaces',
};

/** What a sentence calls the things each source lists ("No rooms in the project yet."). */
export const SCHEDULE_SOURCE_NOUNS: Readonly<Record<ScheduleSource, string>> = {
  wall: 'walls',
  opening: 'doors or windows',
  room: 'rooms',
  slab: 'slabs or solids',
  roof: 'roofs',
  column: 'columns',
  beam: 'beams',
  stair: 'stairs',
  railing: 'railings',
  plant: 'plants',
  plantingArea: 'planting areas',
  lamp: 'lamps',
  surface: 'site surfaces',
  wallType: 'wall types',
  material: 'materials',
  sheet: 'sheets',
  keynote: 'keynotes',
};

/** What the operator picker calls each operator. */
export const SCHEDULE_OP_LABELS: Readonly<Record<ScheduleOp, string>> = {
  is: 'is',
  isNot: 'is not',
  contains: 'contains',
  notContains: 'does not contain',
  startsWith: 'starts with',
  lt: '<',
  le: '≤',
  gt: '>',
  ge: '≥',
  empty: 'is empty',
  notEmpty: 'is not empty',
};

/** Operators that take no value. */
export const opTakesValue = (op: ScheduleOp): boolean => op !== 'empty' && op !== 'notEmpty';

/** The operators a field offers: text fields compare words, number fields compare sizes. */
export const opsForField = (f: ScheduleField | undefined): ScheduleOp[] =>
  f?.type === 'number'
    ? ['is', 'isNot', 'lt', 'le', 'gt', 'ge', 'empty', 'notEmpty']
    : ['is', 'isNot', 'contains', 'notContains', 'startsWith', 'empty', 'notEmpty'];

/** One field a schedule can filter, show, sort or group by. */
export interface ScheduleField {
  key: string;
  /** Column head (and picker label unless `pick` says otherwise). */
  label: string;
  /** Picker label where the head alone is ambiguous ("Walls" of a room = "Wall finish"). */
  pick?: string;
  /** Display unit of a number field, named in pickers and stripped from typed values. */
  unit?: 'mm' | 'm²' | '°' | 'lm' | 'K';
  type: 'text' | 'number';
  /** Decimals a number prints with. */
  digits?: number;
  /** Trailing zeros dropped (`digits` is then the most it prints). */
  trim?: boolean;
  /** Values of 100 and more print whole: the outline of a wood is not known to a tenth of a square metre. */
  coarse?: boolean;
  /** Column width on paper (mm). */
  width: number;
  /**
   * How alike rows merge when a schedule is not itemized, and what totals
   * read: 'sum' adds (and totals), 'list' joins the distinct values, 'range'
   * prints the smallest to the largest; absent = the rows must agree.
   */
  agg?: 'sum' | 'list' | 'range';
  /** The order a 'list' field joins its values in (absent = natural order). */
  listOrder?: readonly string[];
  /** The sources that fill it. */
  sources: readonly ScheduleSource[];
  /** Print precision for a schedule that lists only this source (wall types print 0.1 mm). */
  bySource?: Partial<Record<ScheduleSource, Pick<ScheduleField, 'digits' | 'trim' | 'coarse'>>>;
}

const ELEMENTS: readonly ScheduleSource[] = ['wall', 'opening', 'room', 'slab', 'roof', 'column', 'beam', 'stair', 'railing', 'plant', 'plantingArea', 'lamp'];

/** The Element values each element kind's rows carry (a filter on Element meets only these). */
export const SCHEDULE_ELEMENT_LABELS: Readonly<Partial<Record<ScheduleSource, readonly string[]>>> = {
  wall: ['Wall'],
  opening: ['Door', 'Window'],
  room: ['Room'],
  slab: ['Slab', 'Ceiling', 'Ramp', 'Footing'],
  roof: ['Roof'],
  column: ['Column'],
  beam: ['Beam'],
  stair: ['Stair'],
  railing: ['Railing'],
  plant: ['Tree', 'Shrub', 'Plant', 'Grass'],
  plantingArea: ['Lawn', 'Meadow', 'Planting'],
  lamp: ['Lamp'],
};
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

const fld = (
  key: string,
  label: string,
  sources: readonly ScheduleSource[],
  width: number,
  extra: Partial<Pick<ScheduleField, 'type' | 'digits' | 'trim' | 'agg' | 'listOrder' | 'pick' | 'unit' | 'bySource'>> = {},
): ScheduleField => ({ key, label, type: extra.digits !== undefined || extra.type === 'number' ? 'number' : 'text', width, sources, ...extra });

/** Every field, in the order the pickers list them. */
export const SCHEDULE_FIELDS: readonly ScheduleField[] = [
  fld('element', 'Element', ELEMENTS, 16),
  fld('mark', 'Mark', ['opening', 'wall', 'wallType', 'plant', 'lamp'], 11),
  fld('number', 'No.', ['room', 'sheet'], 12),
  fld('code', 'Code', ['keynote', 'material'], 12),
  fld('name', 'Name', [...ELEMENTS.filter((s) => s !== 'opening'), 'surface', 'wallType', 'material', 'sheet'], 30),
  fld('species', 'Species', ['plantingArea'], 28),
  fld('botanical', 'Botanical name', ['plant', 'plantingArea'], 36),
  fld('type', 'Type', ['wall', 'opening', 'slab', 'railing', 'lamp'], 26),
  fld('level', 'Level', [...ELEMENTS], 20),
  fld('layer', 'Layer', [...ELEMENTS, 'surface'], 20),
  fld('renovation', 'Renovation', [...ELEMENTS, 'surface'], 18),
  fld('material', 'Material', ['wall', 'slab', 'roof', 'column', 'beam', 'railing', 'surface'], 24),
  fld('profile', 'Profile', ['column', 'beam'], 22),
  fld('class', 'Class', ['surface', 'slab'], 20),
  fld('width', 'Width', ['opening'], 12, { digits: 0, unit: 'mm' }),
  fld('height', 'Height', ['opening', 'wall', 'column', 'railing', 'plant', 'lamp'], 12, { digits: 0, unit: 'mm' }),
  fld('spread', 'Spread', ['plant'], 12, { digits: 0, unit: 'mm' }),
  fld('trunk', 'Trunk', ['plant'], 12, { digits: 0, unit: 'mm' }),
  fld('heights', 'Height', ['plant'], 24, { digits: 0, unit: 'mm', agg: 'range', pick: 'Height, smallest to largest' }),
  fld('spreads', 'Spread', ['plant'], 24, { digits: 0, unit: 'mm', agg: 'range', pick: 'Spread, smallest to largest' }),
  fld('thickness', 'Thickness', ['wall', 'slab', 'roof', 'wallType'], 14, { digits: 0, unit: 'mm', bySource: { wallType: { digits: 1, trim: true } } }),
  fld('length', 'Length', ['wall', 'column', 'beam', 'railing', 'lamp'], 14, { digits: 0, agg: 'sum', unit: 'mm' }),
  fld('output', 'Output lm', ['lamp'], 14, { digits: 0, agg: 'sum', unit: 'lm' }),
  fld('temperature', 'Colour K', ['lamp'], 14, { digits: 0, unit: 'K', pick: 'Colour temperature K' }),
  fld('sill', 'Sill', ['opening'], 11, { digits: 0, unit: 'mm' }),
  fld('head', 'Head', ['opening'], 11, { digits: 0, unit: 'mm' }),
  fld('pitch', 'Pitch °', ['roof'], 12, { digits: 1, unit: '°' }),
  fld('risers', 'Risers', ['stair'], 11, { digits: 0 }),
  fld('riser', 'Riser', ['stair'], 11, { digits: 0, unit: 'mm' }),
  fld('area', 'Area m²', ['room', 'slab', 'surface', 'plantingArea'], 16, { digits: 2, agg: 'sum', unit: 'm²', bySource: { plantingArea: { digits: 1, coarse: true } } }),
  fld('plants', 'Plants', ['plantingArea'], 12, { digits: 0, agg: 'sum', pick: 'Estimated plants' }),
  fld('unitArea', 'Area m² (each)', ['opening'], 13, { digits: 2, unit: 'm²' }),
  fld('frame', 'Frame', ['opening'], 24),
  fld('glazing', 'Glazing', ['opening'], 24),
  fld('uValue', 'U-value', ['opening'], 13, { digits: 2, trim: true }),
  fld('shgc', 'SHGC', ['opening'], 11, { digits: 2, trim: true }),
  fld('facing', 'Facing', ['opening'], 13, { agg: 'list', listOrder: COMPASS }),
  fld('floorFinish', 'Floor', ['room'], 28, { pick: 'Floor finish' }),
  fld('wallFinish', 'Walls', ['room'], 28, { pick: 'Wall finish' }),
  fld('ceilingFinish', 'Ceiling', ['room'], 28, { pick: 'Ceiling finish' }),
  fld('skins', 'Skins', ['wallType'], 90),
  fld('wallCount', 'Walls', ['wallType'], 12, { digits: 0, agg: 'sum', pick: 'Wall count' }),
  fld('manufacturer', 'Manufacturer', ['material'], 26),
  fld('product', 'Product', ['material'], 28),
  fld('colour', 'Colour', ['material'], 20),
  fld('revision', 'Rev', ['sheet'], 10),
  fld('date', 'Date', ['sheet'], 20),
  fld('text', 'Note', ['keynote'], 68, { pick: 'Keynote text' }),
  fld('remarks', 'Remarks', ['opening'], 30),
  fld('note', 'Note', ['room'], 24, { pick: 'Room note' }),
  fld('count', 'Qty', SCHEDULE_SOURCES, 9, { digits: 0, agg: 'sum' }),
];

const FIELD_BY_KEY = new Map(SCHEDULE_FIELDS.map((f) => [f.key, f] as const));

/** The field of `key`, or undefined for a key this build does not know. */
export const scheduleField = (key: string): ScheduleField | undefined => FIELD_BY_KEY.get(key);

/** What a picker calls a field: its pick label, with its unit when the label does not name it ("Width (mm)"). */
export const fieldPickLabel = (f: ScheduleField): string => {
  const l = f.pick ?? f.label;
  return f.unit && !l.includes(f.unit) ? `${l} (${f.unit})` : l;
};

/** A field as a schedule of `sources` prints it: a source's own precision when it is the only one listed. */
export const fieldForSources = (f: ScheduleField, sources: readonly ScheduleSource[]): ScheduleField => {
  const filling = sources.filter((s) => f.sources.includes(s));
  const o = filling.length ? f.bySource?.[filling[0]] : undefined;
  return o && filling.every((s) => f.bySource?.[s] === o) ? { ...f, ...o } : f;
};

/** The fields at least one of `sources` fills, in picker order. */
export const fieldsForSources = (sources: readonly ScheduleSource[]): ScheduleField[] =>
  SCHEDULE_FIELDS.filter((f) => f.sources.some((s) => sources.includes(s)));

/** True for a stored source name. */
export const isScheduleSource = (x: unknown): x is ScheduleSource => (SCHEDULE_SOURCES as readonly unknown[]).includes(x);

/** True for a stored operator name. */
export const isScheduleOp = (x: unknown): x is ScheduleOp => (SCHEDULE_OPS as readonly unknown[]).includes(x);

/** True when a condition entry is a bracketed group. */
export const isConditionGroup = (c: ScheduleCondition | ScheduleConditionGroup): c is ScheduleConditionGroup =>
  Array.isArray((c as ScheduleConditionGroup).conditions);

// ---------------------------------------------------------------- rows

/** A row's values by field key: text, a number in the field's display units, or blank. */
export type ScheduleValues = Record<string, string | number | undefined>;

/** One row before formatting. */
export interface ScheduleRowValues {
  source: ScheduleSource;
  id: Id;
  values: ScheduleValues;
}

const RENO: Record<string, string> = { existing: 'Existing', demolition: 'Demolition', proposed: 'Proposed' };

/** What the rows read besides the model. */
export interface ScheduleContext {
  issueBySheet?: Readonly<Record<Id, IssueTextContext>>;
}

const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byName = <T extends { name?: string }>(a: T, b: T): number => natural.compare(a.name ?? '', b.name ?? '');

/** A sheet field by name, matched trimmed and case-insensitively. */
const fieldOf = (fields: Record<string, string> | undefined, name: string): string => {
  for (const [k, v] of Object.entries(fields ?? {})) if (k.trim().toLowerCase() === name.toLowerCase()) return v?.trim() ?? '';
  return '';
};

/** The rows one source lists, in its natural order. */
const sourceRows = (m: SceneModel, source: ScheduleSource, ctx: ScheduleContext): ScheduleRowValues[] => {
  const level = (id: Id | undefined): string => m.levels[id ?? LEVEL_0_ID]?.name ?? '';
  const layer = (id: Id | undefined): string => (id ? m.layers[id]?.name ?? '' : '');
  const material = (id: Id | undefined): string => (id ? m.materials[id]?.name ?? '' : '');
  const common = (x: { layerId?: Id; levelId?: Id; renovation?: string }, element: string) => ({
    element,
    level: level(x.levelId),
    layer: layer(x.layerId),
    renovation: RENO[x.renovation ?? 'existing'] ?? '',
    count: 1,
  });
  const row = (id: Id, values: ScheduleValues): ScheduleRowValues => ({ source, id, values });
  switch (source) {
    case 'wall':
      return Object.values(m.walls)
        .sort(byName)
        .map((w) => {
          let length = 0;
          for (let i = 0; i + 1 < w.baseline.length; i++) length += wallSegmentLength(m, w.id, i) ?? 0;
          const t = w.wallTypeId ? m.wallTypes?.[w.wallTypeId] : undefined;
          return row(w.id, {
            ...common(w, 'Wall'),
            name: w.name,
            type: t?.name ?? '',
            mark: t?.mark?.trim() ?? '',
            material: material(w.materialId),
            thickness: wallThickness(m, w),
            height: wallHeight(m, w),
            length,
          });
        });
    case 'opening': {
      // In the door and window schedule's order (doors first, by mark), each
      // opening with its group's mark and scheduled fields.
      const north = scheduleTrueNorth(m);
      const fctx = facingContext(m);
      return openingDocRows(m).flatMap((r) =>
        r.openingIds.flatMap((oid) => {
          const o = m.openings?.[oid];
          // A hosted opening's level, layer and status are its wall's; a free one (v118) carries its own.
          const host = !o ? undefined : isFreeOpening(o) ? o : m.walls[o.wallId];
          if (!o || !host) return [];
          const dir = openingFacing(m, o, fctx);
          return [
            row(oid, {
              ...common(host, r.kind === 'door' ? 'Door' : 'Window'),
              mark: r.mark,
              type: r.typeName,
              width: r.width,
              height: r.height,
              sill: r.sill,
              head: r.head,
              frame: r.frame,
              glazing: r.glazing,
              uValue: r.uValue ?? undefined,
              shgc: r.shgc ?? undefined,
              unitArea: r.areaM2,
              facing: dir ? compassPoint(dir, north) : '',
              remarks: r.remarks,
            }),
          ];
        }),
      );
    }
    case 'room': {
      const rooms = new Map(roomsOf(m).map((r) => [r.id, r] as const));
      return roomScheduleRows(m).map((r) => {
        const room = rooms.get(r.id);
        return row(r.id, {
          ...common({ layerId: room?.layerId, levelId: room ? roomLevelId(room) : undefined, renovation: room?.renovation }, 'Room'),
          number: r.number,
          name: r.name,
          area: r.area ? r.areaMm2 / 1e6 : undefined,
          floorFinish: r.floor,
          wallFinish: r.walls,
          ceilingFinish: r.ceiling,
          note: r.note,
        });
      });
    }
    case 'slab':
      return Object.values(m.extrusions)
        .sort(byName)
        .map((ex) => {
          const part = ex.part ? ex.part[0].toUpperCase() + ex.part.slice(1) : 'Slab';
          return row(ex.id, {
            ...common(ex, part),
            name: ex.name,
            type: slabTypeOf(m, ex)?.name ?? '',
            material: material(ex.materialId),
            class: ex.surfaceClass ? SURFACE_CLASS_LABELS[ex.surfaceClass] : '',
            thickness: ex.height,
            area: extrusionAreaMm2(m, ex.id) / 1e6,
          });
        });
    case 'roof':
      return Object.values(m.roofs ?? {})
        .sort(byName)
        .map((r) =>
          row(r.id, {
            ...common(r, 'Roof'),
            name: r.name,
            material: material(r.materialId),
            thickness: r.thickness,
            pitch: (roofPitch(m, r) * 180) / Math.PI,
          }),
        );
    case 'column':
    case 'beam':
      return Object.values(m.structuralMembers ?? {})
        .filter((x) => x.kind === source)
        .sort(byName)
        .map((x) =>
          row(x.id, {
            ...common(x, x.kind === 'beam' ? 'Beam' : 'Column'),
            name: x.name,
            profile: resolveSectionProfile(m, x.sectionProfileId).name,
            material: material(x.materialId),
            ...(x.kind === 'beam'
              ? { length: Math.hypot(x.end[0] - x.start[0], x.end[1] - x.start[1], x.endZ - x.startZ) }
              : { height: x.height, length: x.height }),
          }),
        );
    case 'stair':
      return Object.values(m.stairs ?? {})
        .sort(byName)
        .map((s) => {
          const metrics = resolveStair(m, s).metrics;
          // A first riser of its own height prints beside the others.
          const heights = stairRiserHeights(metrics, 0);
          const riser = heights.length > 1 ? heights.join(' / ') : metrics.riserHeight;
          return row(s.id, { ...common(s, 'Stair'), name: s.name, risers: metrics.risers, riser });
        });
    case 'railing':
      return Object.values(m.railings ?? {})
        .sort(byName)
        .map((r) =>
          row(r.id, {
            ...common(r, 'Railing'),
            name: r.name,
            type: r.type[0].toUpperCase() + r.type.slice(1),
            material: material(r.materialId),
            height: r.height,
            length: pathLength(r.closed ? [...r.path, r.path[0]] : r.path),
          }),
        );
    case 'plant':
      return plantsInOrder(m.plants).map((p) => row(p.id, { ...common(p, plantElement(p)), ...plantValues(p) }));
    case 'plantingArea':
      return plantingAreaRows(m.plantingAreas).map(({ area, element, values }) => row(area.id, { ...common(area, element), ...values }));
    case 'lamp':
      return lampsInOrder(m.lamps).map((l) => row(l.id, { ...common(l, 'Lamp'), ...lampValues(l) }));
    case 'surface':
      return liveTerrains(m).flatMap((t) =>
        liveRegions(t)
          .map((r) => {
            const mat = material(r.materialId);
            return row(r.id, {
              layer: layer(t.layerId),
              renovation: RENO[statusOf(t)] ?? '',
              count: 1,
              name: r.name?.trim() || mat,
              material: mat,
              class: r.surfaceClass ? SURFACE_CLASS_LABELS[r.surfaceClass] : '',
              area: Math.abs(signedPolygonArea(r.outline)) / 1e6,
            });
          })
          .sort((a, b) => natural.compare(String(a.values.name), String(b.values.name))),
      );
    case 'wallType':
      return wallTypeScheduleRows(m).map((t) =>
        row(t.id, { mark: t.mark, name: t.name, thickness: t.thickness, skins: t.skins, wallCount: t.count, count: 1 }),
      );
    case 'material':
      return Object.values(m.materials)
        .sort(byName)
        .map((mat) =>
          row(mat.id, {
            name: mat.name,
            manufacturer: mat.product?.manufacturer?.trim() ?? '',
            product: mat.product?.product?.trim() ?? '',
            colour: mat.product?.colour?.trim() ?? '',
            code: mat.product?.code?.trim() ?? '',
            count: 1,
          }),
        );
    case 'sheet':
      return sheetsInBookOrder(m).map((s) => {
        const group = s.groupId ? m.sheetGroups?.[s.groupId] : undefined;
        const issue = ctx.issueBySheet?.[s.id];
        return row(s.id, {
          number: sheetNumberOf(m, s),
          name: s.name,
          revision: issue?.revision?.trim() || s.titleBlock?.revision?.trim() || '',
          date:
            (issue?.revision ? issue.revisionDate?.trim() : '') ||
            s.titleBlock?.date?.trim() ||
            fieldOf(s.fields, 'Date') ||
            fieldOf(group?.fields, 'Date'),
          count: 1,
        });
      });
    case 'keynote':
      return keynoteLegendRows(m).map((k) => row(k.id, { code: k.code, text: k.text, count: 1 }));
  }
};

/** How many rows each source lists in `m` (a picker shows them; 0 = none in the project). */
export const scheduleSourceCounts = (m: SceneModel, ctx: ScheduleContext = {}): Record<ScheduleSource, number> =>
  Object.fromEntries(SCHEDULE_SOURCES.map((s) => [s, sourceRows(m, s, ctx).length])) as Record<ScheduleSource, number>;

/** How many doors and how many windows the opening rows list. */
export const openingKindCounts = (m: SceneModel): { door: number; window: number } => {
  const out = { door: 0, window: 0 };
  for (const r of openingDocRows(m))
    for (const oid of r.openingIds) {
      const o = m.openings?.[oid];
      if (o && (isFreeOpening(o) || m.walls[o.wallId])) out[r.kind === 'door' ? 'door' : 'window']++;
    }
  return out;
};

// ---------------------------------------------------------------- conditions

const blank = (v: string | number | undefined): boolean => v === undefined || (typeof v === 'string' && v.trim() === '');

const asNumber = (s: string | undefined): number | null => {
  if (s === undefined) return null;
  const n = Number(s.trim().replace(/,/g, ''));
  return s.trim() !== '' && Number.isFinite(n) ? n : null;
};

/**
 * A typed number for a number field, normalised: spaces and thousands commas
 * dropped, a trailing unit (mm, m², m2, °, deg, lm, K) stripped, and for a field in
 * mm a trailing lone "m" read as metres ("0.9 m" = "900"). Null when no number is left.
 */
export const parseScheduleNumber = (text: string, field: ScheduleField | undefined): string | null => {
  let t = text.trim().replace(/[\s,]/g, '');
  if (!t) return null;
  let scale = 1;
  const unit = /(mm|m²|m2|°|deg|lm|k)$/i.exec(t);
  if (unit) t = t.slice(0, -unit[1].length);
  else if (field?.unit === 'mm' && /[\d.]m$/i.test(t)) {
    t = t.slice(0, -1);
    scale = 1000;
  }
  if (!t) return null;
  const n = Number(t) * scale;
  return Number.isFinite(n) ? String(Number(n.toPrecision(12))) : null;
};

/**
 * Whether `values` meets one condition. An unknown field never matches (except
 * "is empty"). Numbers compare at the precision a schedule of `sources` prints.
 */
export const meetsCondition = (values: ScheduleValues, c: ScheduleCondition, sources?: readonly ScheduleSource[]): boolean => {
  const base = scheduleField(c.field);
  const f = base && sources ? fieldForSources(base, sources) : base;
  const v = f ? values[c.field] : undefined;
  if (c.op === 'empty') return blank(v);
  if (c.op === 'notEmpty') return !blank(v);
  if (!f) return false;
  const want = (c.value ?? '').trim();
  if (f.type === 'number') {
    const n = typeof v === 'number' ? v : asNumber(typeof v === 'string' ? v : undefined);
    const p = parseScheduleNumber(want, f);
    const w = p === null ? null : Number(p);
    if (w === null) return c.op === 'isNot' ? n !== null : false;
    if (n === null) return c.op === 'isNot';
    // Equality at the precision the column prints.
    const eps = 0.5 * 10 ** -printedDigits(f, n);
    switch (c.op) {
      case 'is':
        return Math.abs(n - w) < eps;
      case 'isNot':
        return Math.abs(n - w) >= eps;
      case 'lt':
        return n < w;
      case 'le':
        return n <= w + eps / 2;
      case 'gt':
        return n > w;
      case 'ge':
        return n >= w - eps / 2;
      default:
        return false;
    }
  }
  const have = blank(v) ? '' : String(v).trim().toLowerCase();
  const w = want.toLowerCase();
  switch (c.op) {
    case 'is':
      return have === w;
    case 'isNot':
      return have !== w;
    case 'contains':
      return have.includes(w);
    case 'notContains':
      return !have.includes(w);
    case 'startsWith':
      return have.startsWith(w);
    case 'lt':
      return natural.compare(have, w) < 0;
    case 'le':
      return natural.compare(have, w) <= 0;
    case 'gt':
      return natural.compare(have, w) > 0;
    case 'ge':
      return natural.compare(have, w) >= 0;
  }
};

const combine = (match: 'all' | 'any', tests: boolean[]): boolean =>
  tests.length === 0 ? true : match === 'all' ? tests.every(Boolean) : tests.some(Boolean);

/** A condition still waiting for its value (just added in Properties): it filters nothing yet. */
const unset = (c: ScheduleCondition): boolean => opTakesValue(c.op) && !(c.value ?? '').trim();

/**
 * Whether `values` meets a definition's conditions (none = every row). A
 * condition with no value yet, and a group left with none, are left out.
 */
export const meetsConditions = (
  values: ScheduleValues,
  d: Pick<ScheduleDefinition, 'match' | 'conditions'> & { sources?: readonly ScheduleSource[] },
): boolean =>
  combine(
    d.match,
    d.conditions
      .map((c) => (isConditionGroup(c) ? { ...c, conditions: c.conditions.filter((x) => !unset(x)) } : c))
      .filter((c) => (isConditionGroup(c) ? c.conditions.length > 0 : !unset(c)))
      .map((c) =>
        isConditionGroup(c) ? combine(c.match, c.conditions.map((x) => meetsCondition(values, x, d.sources))) : meetsCondition(values, c, d.sources),
      ),
  );

// ---------------------------------------------------------------- evaluation

/** The rows a definition lists, filtered and sorted, before grouping and formatting. */
export const scheduleRows = (m: SceneModel, d: ScheduleDefinition, ctx: ScheduleContext = {}): ScheduleRowValues[] =>
  sortRows(m, d, listedRows(m, d, ctx).filter((r) => meetsConditions(r.values, d)));

/** Every row a definition's sources list, unfiltered, in source order. */
const listedRows = (m: SceneModel, d: ScheduleDefinition, ctx: ScheduleContext): ScheduleRowValues[] =>
  SCHEDULE_SOURCES.filter((s) => d.sources.includes(s)).flatMap((s) => sourceRows(m, s, ctx));

/** `rows` in a definition's group-then-sort order (stable). */
const sortRows = (m: SceneModel, d: ScheduleDefinition, rows: ScheduleRowValues[]): ScheduleRowValues[] => {
  const levelRank = new Map(orderedLevels(m).map((l, i) => [l.name, i] as const));
  const keys = [...(d.groupBy && scheduleField(d.groupBy) ? [{ field: d.groupBy }] : []), ...(d.sort ?? [])].filter((k) =>
    scheduleField(k.field),
  );
  if (keys.length === 0) return rows;
  const cmp = (field: string, a: string | number | undefined, b: string | number | undefined): number => {
    // Blanks last, whichever way.
    if (blank(a) || blank(b)) return blank(a) === blank(b) ? 0 : blank(a) ? 1 : -1;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    if (field === 'level') return (levelRank.get(String(a)) ?? 1e9) - (levelRank.get(String(b)) ?? 1e9) || natural.compare(String(a), String(b));
    return natural.compare(String(a), String(b));
  };
  return rows
    .map((r, i) => ({ r, i }))
    .sort((x, y) => {
      for (const k of keys) {
        const a = x.r.values[k.field];
        const b = y.r.values[k.field];
        const c = cmp(k.field, a, b);
        if (c !== 0) return blank(a) || blank(b) ? c : (k as { desc?: boolean }).desc ? -c : c;
      }
      return x.i - y.i;
    })
    .map((x) => x.r);
};

/** The decimals a number prints with in a column. */
const printedDigits = (f: ScheduleField | undefined, v: number): number => (f?.coarse && Math.abs(v) >= 100 ? 0 : f?.digits ?? 0);

/** One printable cell of a value. */
export const formatScheduleValue = (f: ScheduleField | undefined, v: string | number | undefined): string => {
  if (v === undefined) return '';
  if (typeof v === 'number') return !Number.isFinite(v) ? '' : f?.trim ? `${Number(v.toFixed(printedDigits(f, v)))}` : v.toFixed(printedDigits(f, v));
  return v;
};

/** Rows alike in every other shown column become one: sums add, lists join, a range runs from the smallest to the largest. */
const mergeAlike = (rows: ScheduleValues[], fields: ScheduleField[]): ScheduleValues[] => {
  const out = new Map<string, ScheduleValues>();
  const keyFields = fields.filter((f) => !f.agg);
  const spans = new Map<ScheduleValues, Record<string, [number, number]>>();
  for (const r of rows) {
    const key = JSON.stringify(keyFields.map((f) => formatScheduleValue(f, r[f.key])));
    const hit = out.get(key);
    if (!hit) {
      out.set(key, { ...r });
      continue;
    }
    for (const f of fields) {
      if (f.agg === 'sum') {
        const a = hit[f.key];
        const b = r[f.key];
        hit[f.key] = typeof a === 'number' || typeof b === 'number' ? (typeof a === 'number' ? a : 0) + (typeof b === 'number' ? b : 0) : undefined;
      } else if (f.agg === 'list') {
        const parts = new Set(
          [hit[f.key], r[f.key]].flatMap((v) => (blank(v) ? [] : String(v).split(', '))),
        );
        const order = f.listOrder;
        hit[f.key] = [...parts]
          .sort((a, b) => (order ? order.indexOf(a) - order.indexOf(b) : natural.compare(a, b)))
          .join(', ');
      } else if (f.agg === 'range' && typeof r[f.key] === 'number') {
        const span = spans.get(hit) ?? {};
        spans.set(hit, span);
        const was = hit[f.key];
        const v = r[f.key] as number;
        const [lo, hi] = span[f.key] ?? (typeof was === 'number' ? [was, was] : [v, v]);
        span[f.key] = [Math.min(lo, v), Math.max(hi, v)];
        const [a, b] = span[f.key].map((x) => formatScheduleValue(f, x));
        hit[f.key] = a === b ? span[f.key][0] : `${a} to ${b}`;
      }
    }
  }
  return [...out.values()];
};

/** A total over `rows`: summing columns add, the first other column says `label`. */
const totalRow = (rows: ScheduleValues[], fields: ScheduleField[], label: string): string[] => {
  const cells = fields.map((f) => {
    if (f.agg !== 'sum') return '';
    const nums = rows.map((r) => r[f.key]).filter((v): v is number => typeof v === 'number');
    return nums.length ? formatScheduleValue(f, nums.reduce((a, b) => a + b, 0)) : '';
  });
  const at = fields.findIndex((f) => f.agg !== 'sum');
  if (at >= 0) cells[at] = label;
  return cells;
};

/** The columns a definition shows: its known keys, else the sources' first field. */
export const definitionColumns = (d: ScheduleDefinition): ScheduleField[] => {
  const known = d.columns.map((k) => scheduleField(k)).filter((f): f is ScheduleField => !!f);
  return (known.length ? known : fieldsForSources(d.sources).slice(0, 1)).map((f) => fieldForSources(f, d.sources));
};

/** The condition text an empty-table note quotes: `Level is "Level 9"`. */
const conditionText = (c: ScheduleCondition): string => {
  const f = scheduleField(c.field);
  const name = f ? fieldPickLabel(f) : c.field;
  return opTakesValue(c.op) ? `${name} ${SCHEDULE_OP_LABELS[c.op]} "${(c.value ?? '').trim()}"` : `${name} ${SCHEDULE_OP_LABELS[c.op]}`;
};

/**
 * Why a definition lists nothing: no kind picked, none of its kinds in the
 * project, or the filter (naming the first condition that alone keeps no row).
 */
const emptyText = (d: ScheduleDefinition, listed: ScheduleRowValues[]): string => {
  if (d.sources.length === 0) return 'Pick what this schedule lists in Properties';
  if (listed.length === 0) {
    const nouns = SCHEDULE_SOURCES.filter((s) => d.sources.includes(s)).map((s) => SCHEDULE_SOURCE_NOUNS[s]);
    return `No ${nouns.join(' or ')} in the project yet.`;
  }
  let group = 0;
  for (const c of d.conditions) {
    if (isConditionGroup(c)) group++;
    const alone = { match: 'all' as const, conditions: [c], sources: d.sources };
    // An unset condition (or a group of them) filters nothing, so it is never the culprit.
    if (listed.some((r) => meetsConditions(r.values, alone))) continue;
    return isConditionGroup(c)
      ? `No rows meet the filter: group ${group} matches none.`
      : `No rows meet the filter: ${conditionText(c)} matches none.`;
  }
  return 'No rows meet the filter together.';
};

/** Text height of a printed cell and the gap after it (paper mm). */
const CELL_TEXT = 2.6;
const CELL_GAP = 3;

/** The width a column prints at: its own, or wider (up to twice) where its longest cell would reach the next column. */
const columnWidth = (f: ScheduleField, cells: string[]): number =>
  Math.max(f.width, Math.min(2 * f.width, Math.ceil(Math.max(0, ...cells.map((c) => textAdvance(c, {}, CELL_TEXT))) + CELL_GAP)));

/** Printed numbers grouped by thousands ("17,500", "900 to 1,200"). */
const groupThousands = (cell: string): string => cell.replace(/\d{4,}/g, (d) => groupedMm(Number(d)));

/** The cells of a built schedule, titled `title`. A project whose dimensions print whole millimetres ("17,500") writes the numbers of its schedules alike. */
export const definitionTableData = (m: SceneModel, d: ScheduleDefinition, title: string, ctx: ScheduleContext = {}): ScheduleTableData => {
  const fields = definitionColumns(d);
  const listed = listedRows(m, d, ctx);
  const rows = sortRows(m, d, listed.filter((r) => meetsConditions(r.values, d))).map((r) => r.values);
  const groupField = d.groupBy ? scheduleField(d.groupBy) : undefined;
  const group = groupField ? fieldForSources(groupField, d.sources) : undefined;
  const merge = (rs: ScheduleValues[]): ScheduleValues[] => (d.itemize === false ? mergeAlike(rs, fields) : rs);
  const thousands = m.dimStyles?.[DEFAULT_DIM_STYLE_ID]?.numberFormat === 'mm';
  const grouped = thousands ? fields.map((f) => f.type === 'number') : [];
  const printed = (cells: string[]): string[] => cells.map((c, i) => (grouped[i] ? groupThousands(c) : c));
  const cellsOf = (r: ScheduleValues): string[] => printed(fields.map((f) => formatScheduleValue(f, r[f.key])));
  const out: string[][] = [];
  const kinds: ('row' | 'group' | 'subtotal')[] = [];
  const hasSums = fields.some((f) => f.agg === 'sum');
  if (group) {
    const groups = new Map<string, ScheduleValues[]>();
    for (const r of rows) {
      const k = formatScheduleValue(group, r[group.key]);
      const g = groups.get(k);
      if (g) g.push(r);
      else groups.set(k, [r]);
    }
    for (const [k, rs] of groups) {
      out.push(fields.map((_, i) => (i === 0 ? `${d.headings?.[group.key] ?? group.label}: ${(thousands && group.type === 'number' ? groupThousands(k) : k) || '(none)'}` : '')));
      kinds.push('group');
      for (const r of merge(rs)) {
        out.push(cellsOf(r));
        kinds.push('row');
      }
      if (d.subtotals && hasSums) {
        out.push(printed(totalRow(rs, fields, 'Subtotal')));
        kinds.push('subtotal');
      }
    }
  } else {
    for (const r of merge(rows)) {
      out.push(cellsOf(r));
      kinds.push('row');
    }
  }
  return {
    title,
    columns: fields.map((f, i) => ({
      head: d.headings?.[f.key] ?? f.label,
      align: f.type === 'number' ? 'end' : 'start',
      width: columnWidth(f, out.flatMap((r, k) => (kinds[k] === 'row' ? [r[i]] : []))),
    })),
    rows: out,
    ...(kinds.some((k) => k !== 'row') ? { rowKinds: kinds } : {}),
    total: d.totals && hasSums && rows.length > 1 ? printed(totalRow(rows, fields, 'Total')) : undefined,
    empty: rows.length === 0 ? emptyText(d, listed) : '',
  };
};

/** The distinct values a field takes over a definition's sources (unfiltered), for a value picker. */
export const fieldValueChoices = (m: SceneModel, sources: readonly ScheduleSource[], key: string, ctx: ScheduleContext = {}): string[] => {
  const known = scheduleField(key);
  if (!known) return [];
  const f = fieldForSources(known, sources);
  const seen = new Set<string>();
  for (const s of SCHEDULE_SOURCES.filter((x) => sources.includes(x) && f.sources.includes(x)))
    for (const r of sourceRows(m, s, ctx)) {
      const v = formatScheduleValue(f, r.values[key]);
      if (v) seen.add(v);
    }
  return [...seen].sort((a, b) => natural.compare(a, b)).slice(0, 200);
};

// ---------------------------------------------------------------- defaults and migration

/** The columns a new schedule of `sources` starts with. */
export const defaultColumns = (sources: readonly ScheduleSource[]): string[] => {
  const s = sources[0];
  const by: Partial<Record<ScheduleSource, string[]>> = {
    wall: ['name', 'type', 'level', 'thickness', 'height', 'length'],
    opening: ['mark', 'element', 'type', 'width', 'height', 'sill', 'count'],
    room: ['number', 'name', 'level', 'area'],
    slab: ['name', 'type', 'level', 'thickness', 'area'],
    roof: ['name', 'level', 'pitch', 'thickness', 'material'],
    column: ['name', 'profile', 'level', 'material', 'height'],
    beam: ['name', 'profile', 'level', 'material', 'length'],
    stair: ['name', 'level', 'risers', 'riser'],
    railing: ['name', 'type', 'level', 'height', 'length'],
    plant: ['mark', 'name', 'botanical', 'height', 'spread', 'renovation'],
    plantingArea: ['name', 'element', 'area', 'species', 'botanical', 'plants'],
    lamp: ['mark', 'name', 'type', 'level', 'output', 'temperature', 'count'],
    surface: ['name', 'material', 'class', 'area'],
    wallType: ['mark', 'name', 'thickness', 'skins', 'wallCount'],
    material: ['name', 'manufacturer', 'product', 'colour', 'code'],
    sheet: ['number', 'name', 'revision', 'date'],
    keynote: ['code', 'text'],
  };
  if (sources.length > 1) return ['element', 'name', 'level', 'layer'].filter((k) => fieldsForSources(sources).some((f) => f.key === k));
  return s ? by[s] ?? ['name'] : ['name'];
};

/** The itemize a schedule of `sources` starts with: doors and windows alike merge, the rest list one row each. */
export const defaultItemize = (sources: readonly ScheduleSource[]): false | undefined =>
  sources.length === 1 && sources[0] === 'opening' ? false : undefined;

/** The definition a schedule of one kind starts with: its columns, and the sort and total that kind reads best with. */
export const kindDefaults = (source: ScheduleSource): ScheduleDefinition => {
  const d: ScheduleDefinition = { sources: [source], match: 'all', conditions: [], columns: defaultColumns([source]) };
  if (source === 'wall') d.sort = [{ field: 'level' }, { field: 'name' }];
  if (['wall', 'room', 'slab', 'beam', 'railing', 'plantingArea', 'surface'].includes(source)) d.totals = true;
  if (defaultItemize([source]) === false) d.itemize = false;
  return d;
};

/** A new schedule's definition (absent = doors and windows, alike ones counted on one row). */
export const newScheduleDefinition = (sources: ScheduleSource[] = ['opening']): ScheduleDefinition =>
  sources.length === 1
    ? kindDefaults(sources[0])
    : { sources: [...sources], match: 'all', conditions: [], columns: defaultColumns(sources) };

/** A stored definition cleaned to what this build reads, or null when nothing usable is left. */
export const cleanScheduleDefinition = (raw: unknown): ScheduleDefinition | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const sources = Array.isArray(r.sources) ? [...new Set(r.sources.filter(isScheduleSource))] : [];
  const match = (v: unknown): 'all' | 'any' => (v === 'any' ? 'any' : 'all');
  const cond = (c: unknown): ScheduleCondition | null => {
    if (!c || typeof c !== 'object') return null;
    const x = c as Record<string, unknown>;
    if (typeof x.field !== 'string' || !isScheduleOp(x.op)) return null;
    return { field: x.field, op: x.op, ...(typeof x.value === 'string' ? { value: x.value } : {}) };
  };
  const conditions: ScheduleDefinition['conditions'] = [];
  for (const c of Array.isArray(r.conditions) ? r.conditions : []) {
    if (c && typeof c === 'object' && Array.isArray((c as { conditions?: unknown }).conditions)) {
      const g = c as { match?: unknown; conditions: unknown[] };
      conditions.push({ match: match(g.match), conditions: g.conditions.map(cond).filter((x): x is ScheduleCondition => !!x) });
    } else {
      const x = cond(c);
      if (x) conditions.push(x);
    }
  }
  const columns = Array.isArray(r.columns) ? r.columns.filter((c): c is string => typeof c === 'string') : [];
  const sort = Array.isArray(r.sort)
    ? r.sort.flatMap((s) =>
        s && typeof s === 'object' && typeof (s as { field?: unknown }).field === 'string'
          ? [{ field: (s as { field: string }).field, ...((s as { desc?: unknown }).desc === true ? { desc: true } : {}) }]
          : [],
      )
    : [];
  const d: ScheduleDefinition = {
    sources,
    match: match(r.match),
    conditions,
    columns: columns.length ? columns : defaultColumns(sources),
  };
  if (sort.length) d.sort = sort;
  if (typeof r.groupBy === 'string' && r.groupBy) d.groupBy = r.groupBy;
  if (r.subtotals === true) d.subtotals = true;
  if (r.itemize === false) d.itemize = false;
  if (r.totals === true) d.totals = true;
  if (r.headings && typeof r.headings === 'object' && !Array.isArray(r.headings)) {
    const heads = Object.entries(r.headings as Record<string, unknown>).flatMap(([k, v]) =>
      typeof v === 'string' && v.trim() && d.columns.includes(k) ? [[k, v.trim()] as const] : [],
    );
    if (heads.length) d.headings = Object.fromEntries(heads);
  }
  return d;
};
