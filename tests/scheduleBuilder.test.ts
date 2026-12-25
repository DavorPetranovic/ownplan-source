/**
 * The schedule builder (v114, Dev Note 2726109b): sources and their fields,
 * conditions with All / Any and groups, columns, sort, grouping with
 * subtotals, itemize off, totals, and the v111 -> v114 migration of the
 * fixed tables into definitions that list the same rows.
 */
import { describe, expect, it } from 'vitest';
import {
  cleanScheduleDefinition,
  defaultColumns,
  definitionForTable,
  fieldPickLabel,
  kindDefaults,
  meetsCondition,
  newScheduleDefinition,
  parseScheduleNumber,
  retargetDefinition,
  scheduleField,
  scheduleRows,
  SCHEDULE_PRESETS,
  schedulePresetCounts,
  scheduleSourceCounts,
  definitionTableData,
  deserializeModel,
  emptyModel,
  fieldsForSources,
  insertSchedulesDemo,
  meetsConditions,
  scheduleTableData,
  SCHEDULE_FIELDS,
  SCHEDULE_SOURCES,
  serializeModel,
  type ScheduleDefinition,
  type ScheduleTable,
  type SceneModel,
} from '@core/index';

const demo = (): SceneModel => {
  const m = emptyModel();
  insertSchedulesDemo(m);
  return m;
};

const def = (d: Partial<ScheduleDefinition> & Pick<ScheduleDefinition, 'sources' | 'columns'>): ScheduleDefinition => ({
  match: 'all',
  conditions: [],
  ...d,
});

describe('fields', () => {
  it('every source fills at least a name-like field and the count', () => {
    for (const s of SCHEDULE_SOURCES) {
      const keys = fieldsForSources([s]).map((f) => f.key);
      expect(keys, s).toContain('count');
      expect(keys.length, s).toBeGreaterThan(1);
    }
    expect(new Set(SCHEDULE_FIELDS.map((f) => f.key)).size).toBe(SCHEDULE_FIELDS.length);
  });

  it('lists every source with one cell per column', () => {
    const m = demo();
    for (const s of SCHEDULE_SOURCES) {
      const cols = fieldsForSources([s]).map((f) => f.key);
      const t = definitionTableData(m, def({ sources: [s], columns: cols }), s);
      expect(t.columns.length, s).toBe(cols.length);
      for (const r of t.rows) expect(r.length, s).toBe(cols.length);
    }
  });
});

describe('conditions', () => {
  const v = { name: 'Bedroom 2', level: 'Level 1', area: 12.345, width: 820 };
  it('compares text case-blind and numbers at the printed precision', () => {
    expect(meetsConditions(v, { match: 'all', conditions: [{ field: 'name', op: 'contains', value: 'bed' }] })).toBe(true);
    expect(meetsConditions(v, { match: 'all', conditions: [{ field: 'name', op: 'is', value: 'bedroom 2' }] })).toBe(true);
    expect(meetsConditions(v, { match: 'all', conditions: [{ field: 'name', op: 'startsWith', value: 'Kit' }] })).toBe(false);
    expect(meetsConditions(v, { match: 'all', conditions: [{ field: 'area', op: 'is', value: '12.35' }] })).toBe(true);
    expect(meetsConditions(v, { match: 'all', conditions: [{ field: 'width', op: 'gt', value: '800' }] })).toBe(true);
    expect(meetsConditions(v, { match: 'all', conditions: [{ field: 'width', op: 'le', value: '800' }] })).toBe(false);
    expect(meetsConditions(v, { match: 'all', conditions: [{ field: 'sill', op: 'empty' }] })).toBe(true);
    expect(meetsConditions(v, { match: 'all', conditions: [{ field: 'name', op: 'notEmpty' }] })).toBe(true);
  });

  it('combines by All / Any, with a bracketed group', () => {
    const level1 = { field: 'level', op: 'is' as const, value: 'Level 1' };
    const kitchen = { field: 'name', op: 'is' as const, value: 'Kitchen' };
    expect(meetsConditions(v, { match: 'all', conditions: [level1, kitchen] })).toBe(false);
    expect(meetsConditions(v, { match: 'any', conditions: [level1, kitchen] })).toBe(true);
    // Level 1 AND (Kitchen OR wider than 800)
    const wide = { field: 'width', op: 'gt' as const, value: '800' };
    expect(meetsConditions(v, { match: 'all', conditions: [level1, { match: 'any', conditions: [kitchen, wide] }] })).toBe(true);
    expect(meetsConditions(v, { match: 'all', conditions: [level1, { match: 'all', conditions: [kitchen, wide] }] })).toBe(false);
    // An empty group, and a condition with no value yet, are left out.
    expect(meetsConditions(v, { match: 'all', conditions: [level1, { match: 'any', conditions: [] }] })).toBe(true);
    expect(meetsConditions(v, { match: 'all', conditions: [level1, { field: 'name', op: 'is', value: ' ' }] })).toBe(true);
    expect(meetsConditions(v, { match: 'all', conditions: [level1, { match: 'any', conditions: [{ field: 'name', op: 'is' }] }] })).toBe(true);
  });
});

describe('table', () => {
  it('filters, orders columns and sorts', () => {
    const m = demo();
    const all = definitionTableData(m, def({ sources: ['opening'], columns: ['mark', 'width'] }), 'x');
    expect(all.rows.length).toBeGreaterThan(2);
    const wide = definitionTableData(
      m,
      def({ sources: ['opening'], columns: ['width', 'mark'], conditions: [{ field: 'width', op: 'ge', value: '900' }], sort: [{ field: 'width', desc: true }] }),
      'x',
    );
    expect(wide.columns.map((c) => c.head)).toEqual(['Width', 'Mark']);
    expect(wide.rows.length).toBeGreaterThan(0);
    expect(wide.rows.length).toBeLessThan(all.rows.length);
    const widths = wide.rows.map((r) => Number(r[0]));
    for (const w of widths) expect(w).toBeGreaterThanOrEqual(900);
    expect([...widths].sort((a, b) => b - a)).toEqual(widths);
  });

  it('itemize off merges alike rows and counts them; groups take headings and subtotals; a total closes', () => {
    const m = demo();
    const itemized = definitionTableData(m, def({ sources: ['opening'], columns: ['element', 'count'] }), 'x');
    const merged = definitionTableData(m, def({ sources: ['opening'], columns: ['element', 'count'], itemize: false, totals: true }), 'x');
    expect(merged.rows.map((r) => r[0]).sort()).toEqual(['Door', 'Window']);
    const sum = merged.rows.reduce((a, r) => a + Number(r[1]), 0);
    expect(sum).toBe(itemized.rows.length);
    expect(merged.total).toEqual(['Total', String(sum)]);
    const grouped = definitionTableData(
      m,
      def({ sources: ['opening'], columns: ['mark', 'count'], itemize: false, groupBy: 'element', subtotals: true }),
      'x',
    );
    expect(grouped.rowKinds?.filter((k) => k === 'group').length).toBe(2);
    expect(grouped.rowKinds?.filter((k) => k === 'subtotal').length).toBe(2);
    expect(grouped.rows[0][0]).toBe('Element: Door');
    const subtotals = grouped.rows.filter((_, i) => grouped.rowKinds![i] === 'subtotal').map((r) => Number(r[1]));
    expect(subtotals.reduce((a, b) => a + b, 0)).toBe(itemized.rows.length);
  });

  it('lists several kinds at once, a field one kind lacks left blank', () => {
    const m = demo();
    const t = definitionTableData(m, def({ sources: ['wall', 'opening'], columns: ['element', 'width', 'length'] }), 'x');
    const kinds = new Set(t.rows.map((r) => r[0]));
    expect(kinds).toEqual(new Set(['Wall', 'Door', 'Window']));
    for (const r of t.rows) {
      if (r[0] === 'Wall') expect(r[1]).toBe('');
      else expect(r[2]).toBe('');
    }
  });
});

describe('plants and planting areas', () => {
  const planted = (): SceneModel => {
    const m = demo();
    const plant = (id: string, speciesId: string, height: number, spread: number) =>
      ({ id, form: 'tree', speciesId, position: [0, 0], height, spread, seed: 1, levelId: 'level-0' }) as never;
    m.plants = { a: plant('a', 'acer-rubrum', 9000, 4000), b: plant('b', 'acer-rubrum', 6000, 4000), c: plant('c', 'acer-rubrum', 12000, 4000), d: plant('d', 'quercus-alba', 8000, 5000) };
    const area = (id: string, side: number) =>
      ({ id, name: id, kind: 'lawn', boundary: [[0, 0], [side, 0], [side, 1000], [0, 1000]], holes: [], seed: 1, levelId: 'level-0' }) as never;
    m.plantingAreas = { Bed: area('Bed', 6440), Wood: area('Wood', 143180) };
    return m;
  };

  it('counts plants by species with the range of their sizes', () => {
    const t = definitionTableData(planted(), def({ sources: ['plant'], columns: ['name', 'count', 'heights', 'spreads'], itemize: false }), 'x');
    expect(t.rows.map((r) => r.slice(1)).sort()).toEqual([['1', '8000', '5000'], ['3', '6000 to 12000', '4000']]);
    // Heights of their own still keep plants apart.
    expect(definitionTableData(planted(), def({ sources: ['plant'], columns: ['name', 'count', 'height'], itemize: false }), 'x').rows).toHaveLength(4);
  });

  it('prints a planting area of 100 m² and more in whole numbers', () => {
    const t = definitionTableData(planted(), def({ sources: ['plantingArea'], columns: ['name', 'area'], totals: true }), 'x');
    expect(t.rows).toEqual([['Bed', '6.4'], ['Wood', '143']]);
    expect(t.total).toEqual(['Total', '150']);
    const is = (value: string) => definitionTableData(planted(), def({ sources: ['plantingArea'], columns: ['name'], conditions: [{ field: 'area', op: 'is', value }] }), 'x').rows;
    expect(is('143')).toEqual([['Wood']]);
    expect(is('6.4')).toEqual([['Bed']]);
  });

  it('widens a column where its longest cell would reach the next one', () => {
    const m = planted();
    const width = () => definitionTableData(m, def({ sources: ['plantingArea'], columns: ['name', 'area'] }), 'x').columns.map((c) => c.width);
    expect(width()).toEqual([30, 16]);
    m.plantingAreas!.Wood.name = 'Wood above the lower river terrace';
    expect(width()[0]).toBeGreaterThan(36);
    m.plantingAreas!.Wood.name = 'Wood '.repeat(60);
    expect(width()).toEqual([60, 16]);
  });
});

describe('v111 migration', () => {
  /** The rows each fixed table listed come back from its definition (the cells, the title aside). */
  const SAME: ScheduleTable[] = ['openings', 'finishes', 'drawings', 'materials', 'wallTypes', 'keynotes'];
  it.each(SAME)('%s lists the same cells', (table) => {
    const m = demo();
    const old = scheduleTableData(m, table);
    const d = definitionForTable(table)!;
    const now = definitionTableData(m, d, old.title);
    expect(now.columns.map((c) => c.head).length).toBe(old.columns.length);
    expect(now.rows).toEqual(old.rows);
  });

  it('rooms keep their rows and total', () => {
    const m = demo();
    const old = scheduleTableData(m, 'rooms');
    const now = definitionTableData(m, definitionForTable('rooms')!, old.title);
    expect(now.rows).toEqual(old.rows.map((r) => r.slice(0, 7)));
    expect(now.total?.[3]).toBe(old.total?.[3]);
  });

  it('planting lists the same names, counts and materials', () => {
    const m = demo();
    const old = scheduleTableData(m, 'planting');
    const now = definitionTableData(m, definitionForTable('planting')!, old.title);
    expect(now.rows.map((r) => r.slice(0, 3))).toEqual(old.rows.map((r) => r.slice(0, 3)));
  });

  it('carries picked columns over and loads a v111 save as definitions and reports', () => {
    expect(definitionForTable('openings', ['mark', 'orientation', 'qty'])!.columns).toEqual(['mark', 'facing', 'count']);
    expect(definitionForTable('area')).toBeNull();
    const m = demo();
    const raw = JSON.parse(serializeModel(m));
    raw.version = 111;
    raw.schedules = {
      a: { id: 'a', name: 'Joinery', table: 'openings', columns: ['mark', 'width'] },
      b: { id: 'b', name: 'GFA', table: 'cutFill' },
      c: { id: 'c', name: 'Rooms', table: 'rooms' },
    };
    const back = deserializeModel(JSON.stringify(raw));
    expect(back.schedules!.a.definition).toEqual({ sources: ['opening'], match: 'all', conditions: [], columns: ['mark', 'width'], itemize: false });
    expect(back.schedules!.b).toEqual({ id: 'b', name: 'GFA', report: 'cutFill' });
    expect(back.schedules!.c.definition!.totals).toBe(true);
    expect('table' in back.schedules!.a).toBe(false);
  });

  it('cleans a stored definition', () => {
    expect(cleanScheduleDefinition({ sources: ['room', 'nope', 'room'], conditions: [{ field: 'name', op: 'bad' }, { field: 'name', op: 'is', value: 'x' }] })).toEqual({
      sources: ['room'],
      match: 'all',
      conditions: [{ field: 'name', op: 'is', value: 'x' }],
      columns: ['number', 'name', 'level', 'area'],
    });
    expect(cleanScheduleDefinition('x')).toBeNull();
  });
});

describe('kind changes', () => {
  it('ticking kinds re-defaults untouched columns and itemize (walls list one row each)', () => {
    const m = demo();
    const { def: d, dropped } = retargetDefinition(newScheduleDefinition(['opening']), ['wall', 'room'], { reseed: false });
    expect(dropped).toBe(0);
    expect(d.columns).toEqual(defaultColumns(['wall', 'room']));
    expect(d.itemize).toBeUndefined();
    const walls = scheduleSourceCounts(m).wall;
    const t = definitionTableData(m, { ...d, sources: ['wall'] }, 'x');
    expect(walls).toBeGreaterThan(2);
    expect(t.rows.length).toBe(walls);
  });

  it('a picked kind reseeds from its defaults, keeping the conditions it fills', () => {
    const start = def({
      sources: ['opening'],
      columns: ['mark', 'width'],
      itemize: false,
      conditions: [
        { field: 'width', op: 'gt', value: '900' },
        { field: 'level', op: 'is', value: 'L1' },
      ],
    });
    const { def: d, dropped } = retargetDefinition(start, ['wall'], { reseed: true });
    expect(d.columns).toEqual(defaultColumns(['wall']));
    expect(d.sort).toEqual([{ field: 'level' }, { field: 'name' }]);
    expect(d.itemize).toBeUndefined();
    expect(d.conditions).toEqual([{ field: 'level', op: 'is', value: 'L1' }]);
    expect(dropped).toBe(1);
    expect(d).toEqual({ ...kindDefaults('wall'), conditions: d.conditions });
  });

  it("customised columns keep what still fills and gain the new kinds' defaults", () => {
    const start = def({
      sources: ['wall'],
      columns: ['length', 'name', 'thickness'],
      sort: [{ field: 'length' }],
      groupBy: 'level',
      subtotals: true,
      headings: { name: 'Wall', length: 'Run' },
    });
    const { def: d, dropped } = retargetDefinition(start, ['wall', 'room'], { reseed: false });
    expect(d.columns.slice(0, 3)).toEqual(['length', 'name', 'thickness']);
    for (const k of defaultColumns(['room'])) expect(d.columns).toContain(k);
    expect(d.sort).toEqual([{ field: 'length' }]);
    expect(d.groupBy).toBe('level');
    expect(d.headings).toEqual({ name: 'Wall', length: 'Run' });
    expect(dropped).toBe(0);
    // Dropping walls drops the wall-only sort key.
    const back = retargetDefinition(d, ['room'], { reseed: false });
    expect(back.def.columns).not.toContain('length');
    expect(back.def.sort).toBeUndefined();
    expect(back.def.headings).toEqual({ name: 'Wall' });
    expect(back.dropped).toBe(1);
  });

  it('a reseed drops the headings printed for the old kind', () => {
    for (const t of ['finishes', 'drawings', 'materials', 'planting'] as const) {
      const { def: d } = retargetDefinition(definitionForTable(t)!, ['wall'], { reseed: true });
      expect(d.headings, t).toBeUndefined();
    }
  });

  it('a condition an added kind can never meet is dropped and counted', () => {
    const door = SCHEDULE_PRESETS.find((p) => p.id === 'door')!.start() as ScheduleDefinition;
    const walls = retargetDefinition(door, ['wall'], { reseed: true });
    expect(walls.def.conditions).toEqual([]);
    expect(walls.dropped).toBe(1);
    const ticked = retargetDefinition(door, ['opening', 'wall'], { reseed: false });
    expect(ticked.def.conditions).toEqual([]);
    expect(ticked.dropped).toBe(1);
    // A slab label still meets "Element is Slab" when slabs are ticked in.
    const slab = def({ sources: ['wall'], columns: ['name'], conditions: [{ field: 'element', op: 'isNot', value: 'Door' }] });
    expect(retargetDefinition(slab, ['wall', 'slab'], { reseed: false }).dropped).toBe(0);
    const finishes = retargetDefinition(definitionForTable('finishes')!, ['room', 'wall'], { reseed: false });
    expect(finishes.def.conditions).toEqual([]);
    expect(finishes.dropped).toBe(3);
    // Unticking a kind keeps the conditions the rest still meet.
    const back = retargetDefinition(def({ sources: ['wall', 'room'], columns: ['name'], conditions: [{ field: 'level', op: 'is', value: 'L1' }] }), ['room'], { reseed: false });
    expect(back.dropped).toBe(0);
  });

  it('merging rows with no summing column gains a Qty column', () => {
    const start = def({ sources: ['wall'], columns: ['name', 'type'], itemize: false });
    const { def: d } = retargetDefinition(start, ['wall', 'stair'], { reseed: false });
    expect(d.itemize).toBe(false);
    expect(d.columns[d.columns.length - 1]).toBe('count');
  });
});

describe('filter precision', () => {
  it('wall-type thickness filters at the 0.1 mm it prints', () => {
    const c = { field: 'thickness', op: 'is' as const, value: '242.5' };
    expect(meetsCondition({ thickness: 242.1 }, c, ['wallType'])).toBe(false);
    expect(meetsCondition({ thickness: 242.5 }, c, ['wallType'])).toBe(true);
    expect(meetsCondition({ thickness: 242.1 }, { ...c, op: 'isNot' }, ['wallType'])).toBe(true);
    expect(meetsConditions({ thickness: 242.1 }, { match: 'all', conditions: [c], sources: ['wallType'] })).toBe(false);
    // Walls print whole mm.
    expect(meetsCondition({ thickness: 242.1 }, { ...c, value: '242' }, ['wall'])).toBe(true);
  });
});

describe('typed numbers', () => {
  const width = scheduleField('width');
  it('reads units and metres', () => {
    expect(parseScheduleNumber('0.9 m', width)).toBe('900');
    expect(parseScheduleNumber('900mm', width)).toBe('900');
    expect(parseScheduleNumber('2.4m', scheduleField('height'))).toBe('2400');
    expect(parseScheduleNumber('1,200', width)).toBe('1200');
    expect(parseScheduleNumber('12.5 m²', scheduleField('area'))).toBe('12.5');
    expect(parseScheduleNumber('abc', width)).toBeNull();
    expect(parseScheduleNumber('  ', width)).toBeNull();
  });

  it('a stored "900mm" condition matches a 900 mm opening', () => {
    expect(meetsCondition({ width: 900 }, { field: 'width', op: 'is', value: '900mm' })).toBe(true);
    expect(meetsCondition({ width: 900 }, { field: 'width', op: 'ge', value: '0.9 m' })).toBe(true);
  });
});

describe('empty text', () => {
  it('names the missing kind, then the condition that keeps no row', () => {
    expect(definitionTableData(emptyModel(), newScheduleDefinition(['room']), 'x').empty).toBe('No rooms in the project yet.');
    expect(definitionTableData(emptyModel(), newScheduleDefinition(['opening']), 'x').empty).toBe('No doors or windows in the project yet.');
    const m = demo();
    const culprit = def({
      sources: ['wall'],
      columns: ['name'],
      conditions: [
        { field: 'name', op: 'notEmpty' },
        { field: 'level', op: 'is', value: 'Level 9' },
      ],
    });
    const t = definitionTableData(m, culprit, 'x');
    expect(t.rows).toEqual([]);
    expect(t.empty).toBe('No rows meet the filter: Level is "Level 9" matches none.');
    const together = def({
      sources: ['opening'],
      columns: ['mark'],
      conditions: [
        { field: 'element', op: 'is', value: 'Door' },
        { field: 'element', op: 'is', value: 'Window' },
      ],
    });
    expect(definitionTableData(m, together, 'x').empty).toBe('No rows meet the filter together.');
  });
});

describe('headings', () => {
  it('a renamed heading prints in the head; blank and unknown ones are dropped on clean', () => {
    const m = demo();
    const t = definitionTableData(m, def({ sources: ['room'], columns: ['number', 'name'], headings: { name: 'Room' } }), 'x');
    expect(t.columns.map((c) => c.head)).toEqual(['No.', 'Room']);
    expect(cleanScheduleDefinition({ sources: ['room'], columns: ['name'], headings: { name: ' ', area: 'A' } })!.headings).toBeUndefined();
    expect(cleanScheduleDefinition({ sources: ['room'], columns: ['name'], headings: { name: 'Room' } })!.headings).toEqual({ name: 'Room' });
  });

  it('migrated tables print their v111 heads', () => {
    expect(definitionForTable('finishes')!.headings).toEqual({ name: 'Room' });
    expect(definitionForTable('drawings')!.headings).toEqual({ name: 'Drawing' });
    expect(definitionForTable('materials')!.headings).toEqual({ name: 'Material' });
    expect(definitionForTable('planting')!.headings).toEqual({ name: 'Planting' });
    expect(definitionForTable('openings')!.headings).toEqual({ unitArea: 'Area m²' });
    expect(definitionForTable('openings', ['mark'])!.headings).toBeUndefined();
    const m = demo();
    for (const table of ['openings', 'finishes', 'drawings', 'materials', 'wallTypes', 'keynotes'] as const) {
      const old = scheduleTableData(m, table);
      expect(definitionTableData(m, definitionForTable(table)!, 'x').columns.map((c) => c.head), table).toEqual(old.columns.map((c) => c.head));
    }
  });

  it('wall types print thickness to 0.1 mm', () => {
    const m = demo();
    m.wallTypes = {
      wt: {
        id: 'wt',
        name: 'Lining',
        mark: 'WT1',
        skins: [
          { name: 'Board', thickness: 12.5, function: 'finish' },
          { name: 'Stud', thickness: 90, function: 'structure' },
        ],
        core: [1, 1],
      },
    };
    const t = definitionTableData(m, def({ sources: ['wallType'], columns: ['name', 'thickness'] }), 'x');
    expect(t.rows[0][1]).toBe('102.5');
    const old = scheduleTableData(m, 'wallTypes');
    expect(t.rows.length).toBeGreaterThan(0);
    expect(t.rows.map((r) => r[1])).toEqual(old.rows.map((r) => r[2]));
    for (const r of t.rows) expect(r[1]).toMatch(/^\d+(\.\d)?$/);
  });
});

describe('presets', () => {
  it('every preset starts clean, the door preset lists only doors', () => {
    const m = demo();
    const counts = schedulePresetCounts(m);
    for (const p of SCHEDULE_PRESETS) {
      const s = p.start();
      if (typeof s === 'string') continue;
      expect(cleanScheduleDefinition(s), p.id).toEqual(s);
      if (p.count) expect(p.count(m), p.id).toBe(counts[p.id]);
    }
    const door = SCHEDULE_PRESETS.find((p) => p.id === 'door')!.start() as ScheduleDefinition;
    const t = definitionTableData(m, door, 'x');
    const element = door.columns.indexOf('element');
    expect(t.rows.length).toBeGreaterThan(0);
    for (const r of t.rows) expect(r[element]).toBe('Door');
    expect(counts.door).toBeGreaterThan(0);
    // A preset with a filter counts the rows it keeps.
    for (const id of ['finishes', 'materials', 'planting']) {
      const p = SCHEDULE_PRESETS.find((x) => x.id === id)!;
      expect(counts[id], id).toBe(scheduleRows(m, p.start() as ScheduleDefinition).length);
    }
  });
});

describe('picker labels', () => {
  it('say what a field is and its unit, never twice in one source set', () => {
    expect(fieldPickLabel(scheduleField('wallFinish')!)).toBe('Wall finish');
    expect(fieldPickLabel(scheduleField('width')!)).toBe('Width (mm)');
    expect(fieldPickLabel(scheduleField('area')!)).toBe('Area m²');
    for (const set of [...SCHEDULE_SOURCES.map((s) => [s]), [...SCHEDULE_SOURCES]]) {
      const labels = fieldsForSources(set).map(fieldPickLabel);
      expect(new Set(labels).size, set.join()).toBe(labels.length);
    }
  });
});
