// @vitest-environment jsdom
/**
 * Gaps G24 and G25 (v103): the full door and window schedule (type, sizes,
 * frame, glazing with U-value and SHGC, area, facing, remarks; configurable
 * columns), the finishes schedule, the drawing index, the planting schedule
 * and the materials legend. Every table is built once in core and printed in
 * both emitters; the facing is checked on the rooms demo plan.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { hostModel, useStore } from '@state/store';
import {
  SCHEMA_VERSION, clearOpeningTypeCache,
  compassPoint,
  createOpening,
  createWall,
  deserializeModel,
  docOps,
  docScheduleTable,
  draftIssueContexts,
  emptyModel,
  openingFacing,
  sheetsInBookOrder,
  type Issue,
  insertSchedulesDemo,
  openingDocRows,
  patchOpeningSpec,
  scheduleColumnKeys,
  serializeModel,
  sheetsToPdf,
  sheetToSvg,
  toggleScheduleColumn,
  type Id,
  type SceneModel,
} from '@core/index';
import { annotationPrintSet } from '../src/core/export/annoPrint';
import { SiteScheduleTable } from '../src/render/scene2d/SiteScheduleTable';
import { ScheduleCard } from '../src/ui/panels/kinds/ScheduleCard';
import { MaterialProductFields } from '../src/ui/panels/MaterialsWindow';
import { buildOpeningTypeFixture } from './helpers/openingTypeFixture';

const { setSheetField } = docOps;
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
beforeEach(() => clearOpeningTypeCache());
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  clearOpeningTypeCache();
});

const demo = (): { m: SceneModel; scheduleIds: Id[]; openingIds: Id[] } => {
  const m = emptyModel();
  const r = insertSchedulesDemo(m);
  return { m, ...r };
};

const scheduleOf = (m: SceneModel, table: string): Id => Object.values(m.annotations).find((a) => a.kind === 'schedule' && a.table === table)!.id;

describe('door and window schedule (G24)', () => {
  it('lists type, sizes, glazing, area, facing and quantity per mark', () => {
    const { m } = demo();
    const rows = openingDocRows(m);
    expect(rows.map((r) => [r.mark, r.count, r.facing.join(', ')])).toEqual([
      ['D1', 2, 'E, S'],
      ['W1', 3, 'N, E, S'],
      ['W2', 1, 'W'],
    ]);
    expect(docScheduleTable(m, 'openings').rows).toEqual([
      ['D1', 'Door - Single Hinged', '820', '2100', '0', '2100', '', '', '', '1.72', 'E, S', '2'],
      ['W1', 'Window - Sliding', '1800', '1200', '900', '2100', 'Double clear', '4.3', '0.57', '2.16', 'N, E, S', '3'],
      ['W2', 'Window - Sliding', '1200', '1200', '900', '2100', 'Double low-E', '2.9', '0.4', '1.44', 'W', '1'],
    ]);
  });

  it('takes frame and glazing from the type, and an opening override wins field by field', () => {
    const { m } = demo();
    const t = docScheduleTable(m, 'openings', ['mark', 'frame', 'glazing', 'uValue', 'remarks']);
    expect(t.columns.map((c) => c.head)).toEqual(['Mark', 'Frame', 'Glazing', 'U-value', 'Remarks']);
    expect(t.rows[1]).toEqual(['W1', 'Aluminium, powder coated', 'Double clear', '4.3', '']);
    // W2 overrides the glazing only: the frame still comes from its type.
    expect(t.rows[2]).toEqual(['W2', 'Aluminium, powder coated', 'Double low-E', '2.9', 'Obscure glass']);
  });

  it('measures the facing from true north when the project states one', () => {
    const { m } = demo();
    (m.docSettings as { trueNorth?: number }).trueNorth = 90;
    expect(openingDocRows(m).find((r) => r.mark === 'W1')!.facing).toEqual(['N', 'E', 'W']);
    expect(compassPoint([0, 1])).toBe('N');
    expect(compassPoint([1, -1])).toBe('SE');
    expect(compassPoint([0, 1], 45)).toBe('NW');
  });

  it('leaves a door between two rooms without a facing', () => {
    const { m } = demo();
    // The Living / Bedroom wall (y = 4000) has a room on each side.
    const wall = Object.values(m.walls).find((w) => w.baseline[0][1] === 4000 && w.baseline[1][1] === 4000)!;
    const id = createOpening(m, { wallId: wall.id, segIndex: 0, distance: 2500, width: 820, kind: 'door', headHeight: 2100 })!;
    expect(openingFacing(m, m.openings![id])).toBeNull();
    const row = openingDocRows(m).find((r) => r.openingIds.includes(id))!;
    expect(row.facing).toEqual([]);
  });

  it('gives two types with the same name their own marks', () => {
    const { m } = demo();
    m.openingTypes!.t2 = { ...m.openingTypes!['demo-type-window'], id: 't2' };
    const w1 = openingDocRows(m).find((r) => r.mark === 'W1')!;
    const moved = w1.openingIds[2];
    m.openings![moved].typeId = 't2';
    const rows = openingDocRows(m);
    expect(rows.find((r) => r.mark === 'W1')!.count).toBe(2);
    const split = rows.find((r) => r.openingIds.includes(moved))!;
    expect(split.mark).not.toBe('W1');
    expect(split.typeName).toBe(w1.typeName);
    expect(split.count).toBe(1);
  });

  it('keeps the classic marks for openings without schedule data', () => {
    const { m } = demo();
    for (const o of Object.values(m.openings!)) {
      delete o.spec;
      delete o.remarks;
    }
    // W2 now matches only by size: still its own mark (another width).
    expect(openingDocRows(m).map((r) => r.mark)).toEqual(['D1', 'W1', 'W2']);
  });
});

describe('configurable columns', () => {
  it('falls back to the defaults and keeps table order', () => {
    expect(scheduleColumnKeys('drawings', undefined)).toEqual(['number', 'name', 'revision', 'date']);
    expect(scheduleColumnKeys('drawings', ['date', 'bogus', 'number'])).toEqual(['number', 'date']);
    expect(scheduleColumnKeys('drawings', ['bogus'])).toEqual(['number', 'name', 'revision', 'date']);
    expect(toggleScheduleColumn('finishes', undefined, 'level')).toEqual(['number', 'name', 'level', 'floor', 'walls', 'ceiling']);
    expect(toggleScheduleColumn('finishes', ['name'], 'name')).toEqual(['name']); // never empty
    expect(toggleScheduleColumn('openings', undefined, 'qty')).not.toContain('qty');
  });

  it('patches schedule data field by field', () => {
    const a = patchOpeningSpec(undefined, { frame: ' Timber ', uValue: 3.1, shgc: 1.4 });
    expect(a).toEqual({ frame: 'Timber', glazing: { uValue: 3.1, shgc: 1 } });
    expect(patchOpeningSpec(a, { frame: null, uValue: null, shgc: -1 })).toBeUndefined();
  });
});

describe('finishes, drawing index, planting and materials (G25)', () => {
  it('builds each table from the model', () => {
    const { m } = demo();
    expect(docScheduleTable(m, 'finishes').rows.map((r) => r.slice(1))).toEqual([
      ['Living', 'Timber', 'Paint', 'Plasterboard'],
      ['Bedroom', 'Carpet', 'Paint', 'Plasterboard'],
    ]);
    expect(docScheduleTable(m, 'drawings').rows).toEqual([
      ['A-001', 'Cover and drawing index', 'B', '2026-11-21'],
      ['A-101', 'Ground floor plan', 'C', '2026-11-21'],
      ['A-501', 'Door and window schedule', 'A', '2026-11-14'],
    ]);
    expect(docScheduleTable(m, 'planting').rows).toEqual([
      ['Lomandra longifolia', 'Garden bed', '2', '20.0'],
      ['Westringia fruticosa', 'Garden bed', '1', '26.0'],
    ]);
    expect(docScheduleTable(m, 'materials').rows).toEqual([
      ['Carpet', 'Example Flooring Co', 'Loop pile', 'Stone', 'FL-02'],
      ['Garden bed', '', 'Native mulch', '', 'LS-01'],
      ['Paint', 'Example Paints', 'Interior low sheen', 'Warm White', 'PT-01'],
      ['Timber', 'Example Timber Co', 'Hardwood flooring 130', 'Natural', 'FL-01'],
    ]);
  });

  it('reads the revision a sheet last went out at from the Issue ledger', () => {
    const { m } = demo();
    const sh = sheetsInBookOrder(m)[0];
    delete sh.titleBlock;
    // The app refuses a Revision sheet field (a built-in issue token).
    expect(setSheetField(m, sh.id, 'Revision', 'D')).toBe(false);
    expect(docScheduleTable(m, 'drawings').rows[0]).toEqual(['A-001', 'Cover and drawing index', '', '']);
    const issues = [
      { seq: 1, date: '2026-12-01', sheets: [{ sheetId: sh.id, revision: 'C' }] },
      { seq: 2, date: '2026-12-08', sheets: [{ sheetId: sh.id, revision: 'D' }] },
    ] as unknown as Issue[];
    const issueBySheet = draftIssueContexts(issues);
    expect(docScheduleTable(m, 'drawings', undefined, issueBySheet).rows[0]).toEqual(['A-001', 'Cover and drawing index', 'D', '2026-12-08']);
    // An issued revision wins over a title block; a Date field fills an unissued sheet.
    const [, second] = sheetsInBookOrder(m);
    expect(docScheduleTable(m, 'drawings', undefined, { [second.id]: { revision: 'E', revisionDate: '2026-12-09' } }).rows[1]).toEqual([
      'A-101',
      'Ground floor plan',
      'E',
      '2026-12-09',
    ]);
    expect(setSheetField(m, sh.id, 'Date', '2026-12-01')).toBe(true);
    expect(docScheduleTable(m, 'drawings').rows[0]).toEqual(['A-001', 'Cover and drawing index', '', '2026-12-01']);
  });

  it('prints the issued revision in the drawing index on both emitters', () => {
    const { m } = demo();
    const sh = sheetsInBookOrder(m)[0];
    delete sh.titleBlock;
    m.views.p = { id: 'p', name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
    m.sheets.sh = { id: 'sh', name: 'Print', size: 'A0', viewports: { vp: { id: 'vp', viewId: 'p', sheetRect: { x: 20, y: 20, w: 1100, h: 780 } } } };
    const issueBySheet = { [sh.id]: { revision: 'Q', revisionDate: '2026-12-24' } };
    expect(annotationPrintSet(m, m.views.p, 'level-0', { issueBySheet }).texts.map((t) => t.text)).toContain('2026-12-24');
    const svg = sheetToSvg(m, 'sh', undefined, undefined, { issueBySheet });
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, ['sh'], undefined, undefined, { issueBySheet }));
    for (const c of ['Q', '2026-12-24']) {
      expect(svg).toContain(`>${c}</text>`);
      expect(pdf).toContain(`(${c}) Tj`);
    }
  });

  it('lists only classed planting on live terrains', () => {
    const { m } = demo();
    const before = docScheduleTable(m, 'planting').rows;
    const t = Object.values(m.terrains)[0];
    const bed = Object.values(t.regions!)[0];
    const sq: [number, number][] = [[0, 0], [4000, 0], [4000, 3000], [0, 3000]];
    t.regions!.drive = { ...bed, id: 'drive', name: 'Concrete driveway', outline: sq, surfaceClass: undefined };
    t.regions!.gone = { ...bed, id: 'gone', name: 'Removed bed', outline: sq, renovation: 'demolition' } as typeof bed;
    t.regions!.flat = { ...bed, id: 'flat', name: 'Degenerate', outline: sq.slice(0, 2) };
    expect(docScheduleTable(m, 'planting').rows).toEqual(before);
    // A demolished terrain plants nothing.
    (t as { renovation?: string }).renovation = 'demolition';
    expect(docScheduleTable(m, 'planting').rows).toEqual([]);
  });

  it('says so when a table has nothing to list', () => {
    const m = emptyModel();
    for (const t of ['openings', 'finishes', 'drawings', 'planting', 'materials'] as const) {
      const d = docScheduleTable(m, t);
      expect(d.rows).toEqual([]);
      expect(d.empty).toMatch(/^no /);
    }
  });
});

describe('every table prints in both emitters', () => {
  const placed = () => {
    const { m } = demo();
    m.views.p = { id: 'p', name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
    m.sheets.sh = { id: 'sh', name: 'Print', size: 'A0', viewports: { vp: { id: 'vp', viewId: 'p', sheetRect: { x: 20, y: 20, w: 1100, h: 780 } } } };
    return m;
  };
  const cells = ['Door + window schedule', 'Finishes schedule', 'Drawing index', 'Planting schedule', 'Materials legend', 'Area m2', 'W2', 'Double low-E', 'N, E, S', 'Plasterboard', 'A-501', 'Lomandra longifolia', 'FL-01'];

  it('prints the core cells as primitives', () => {
    const m = placed();
    const texts = annotationPrintSet(m, m.views.p, 'level-0').texts.map((t) => t.text);
    for (const c of cells) expect(texts).toContain(c);
  });

  it('draws the same text in the SVG and the PDF', () => {
    const m = placed();
    const svg = sheetToSvg(m, 'sh');
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, ['sh']));
    for (const c of cells) {
      expect(svg).toContain(`>${c}</text>`);
      expect(pdf).toContain(`(${c}) Tj`);
    }
  });

  it('draws the same cells on the canvas', () => {
    const { m } = demo();
    render(<SiteScheduleTable data={docScheduleTable(m, 'openings')} />);
    expect(screen.getByText('Door + window schedule')).toBeTruthy();
    expect(screen.getByText('Area m²')).toBeTruthy();
    expect(screen.getByText('Double low-E')).toBeTruthy();
  });
});

describe('save format', () => {
  it('round-trips the schedule data and drops malformed values', () => {
    const { m, openingIds } = demo();
    const back = deserializeModel(serializeModel(m));
    expect(back.version).toBe(SCHEMA_VERSION);
    expect(docScheduleTable(back, 'openings').rows).toEqual(docScheduleTable(m, 'openings').rows);
    const raw = JSON.parse(serializeModel(m));
    raw.openings[openingIds[0]].spec = { frame: 7, glazing: { uValue: -1, shgc: 3, type: '' } };
    raw.openings[openingIds[0]].remarks = '  ';
    const sched = Object.keys(raw.annotations).find((k) => raw.annotations[k].table === 'drawings')!;
    raw.annotations[sched].columns = ['date', 3];
    const bogus = Object.keys(raw.annotations).find((k) => raw.annotations[k].table === 'planting')!;
    raw.annotations[bogus].table = 'nonsense';
    const mat = Object.keys(raw.materials).find((k) => raw.materials[k].name === 'Timber')!;
    raw.materials[mat].product = { code: 5 };
    const n = deserializeModel(JSON.stringify(raw));
    expect(n.openings![openingIds[0]].spec).toEqual({ glazing: { shgc: 1 } });
    expect(n.openings![openingIds[0]].remarks).toBeUndefined();
    expect(n.annotations[sched]).toMatchObject({ columns: ['date'] });
    expect((n.annotations[bogus] as { table?: string }).table).toBeUndefined();
    expect(n.materials[mat].product).toBeUndefined();
  });
});

describe('store', () => {
  it('sets an opening override and remarks, one undo step each', () => {
    const { m, openingIds } = demo();
    useStore.getState().loadJson(serializeModel(m));
    const id = openingIds[1];
    s().setOpeningScheduleData(id, { uValue: 1.9, remarks: 'Bathroom' });
    expect(s().model.openings![id]).toMatchObject({ spec: { glazing: { uValue: 1.9 } }, remarks: 'Bathroom' });
    s().setOpeningScheduleData(id, { uValue: null, remarks: null });
    expect(s().model.openings![id].spec).toBeUndefined();
    expect(s().model.openings![id].remarks).toBeUndefined();
    s().undo();
    expect(s().model.openings![id].remarks).toBe('Bathroom');
  });

  it('sets the columns and the title of a schedule', () => {
    const { m } = demo();
    useStore.getState().loadJson(serializeModel(m));
    const id = scheduleOf(s().model, 'openings');
    s().setScheduleColumns(id, ['mark', 'qty']);
    expect(s().model.annotations[id]).toMatchObject({ columns: ['mark', 'qty'] });
    s().setScheduleColumns(id, null);
    expect(s().model.annotations[id]).not.toHaveProperty('columns');
    s().setScheduleTitle(id, 'Windows');
    expect(s().model.annotations[id]).toMatchObject({ title: 'Windows' });
    s().setScheduleTitle(id, ' ');
    expect(s().model.annotations[id]).not.toHaveProperty('title');
  });

  it('stores a type spec on its Space and the snapshot follows', () => {
    const fx = buildOpeningTypeFixture();
    s().setSpaceObjectHost(fx.spaceId, 'door');
    const home = emptyModel();
    const w = createWall(home, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
    home.walls[w].height = 3000;
    useStore.setState({ model: home, history: { past: [], future: [] } });
    const id = s().addOpening({ wallId: w, segIndex: 0, distance: 1000, width: 920, kind: 'door', headHeight: 2100 })!;
    s().setOpeningType(id, fx.spaceId);
    const past = s().history.past.length;
    s().setOpeningTypeSpec(fx.spaceId, { frame: 'Steel', glazingType: 'Laminated', uValue: 5.2 });
    expect(s().spaces[fx.spaceId].object!.spec).toEqual({ frame: 'Steel', glazing: { type: 'Laminated', uValue: 5.2 } });
    // Space metadata: no undo step, so no undo can half-revert it.
    expect(s().history.past.length).toBe(past);
    // The host model's snapshot follows on the next sync (each Space activation).
    s().syncOpeningTypes();
    expect(s().model.openingTypes![fx.spaceId].spec).toEqual({ frame: 'Steel', glazing: { type: 'Laminated', uValue: 5.2 } });
    expect(docScheduleTable(s().model, 'openings', ['mark', 'frame', 'glazing']).rows).toEqual([['D1', 'Steel', 'Laminated']]);
  });
});

describe('Properties card', () => {
  it('edits the placed table in the schedule builder, with no column picker of its own', () => {
    const { m } = demo();
    useStore.getState().loadJson(serializeModel(m));
    const id = scheduleOf(s().model, 'finishes');
    s().setScheduleColumns(id, ['number', 'name', 'level']);
    render(<ScheduleCard id={id} />);
    expect(screen.queryByRole('checkbox')).toBeNull();
    const ids = Object.keys(hostModel(s()).schedules ?? {});
    const before = ids.length;
    fireEvent.click(screen.getByRole('button', { name: 'Edit schedule' }));
    const all = Object.values(hostModel(s()).schedules ?? {});
    expect(all.length).toBe(before + 1);
    const made = all.find((x) => !ids.includes(x.id))!;
    expect(made.definition?.columns).toEqual(['number', 'name', 'level']);
    // A second press opens the same schedule instead of making another.
    fireEvent.click(screen.getByRole('button', { name: 'Edit schedule' }));
    expect(Object.keys(hostModel(s()).schedules ?? {}).length).toBe(before + 1);
  });
});

describe('materials window', () => {
  it('writes product data and clears it when every field is blank', () => {
    const got: unknown[] = [];
    const mat = { id: 'm1', name: 'Brick', color: '#aa5533', roughness: 0.8, metalness: 0, product: { code: 'BR-01' } };
    render(<MaterialProductFields mat={mat} onChange={(p) => got.push(p)} />);
    const maker = screen.getByLabelText('Manufacturer') as HTMLInputElement;
    fireEvent.change(maker, { target: { value: ' Example Bricks ' } });
    fireEvent.blur(maker);
    expect(got[0]).toEqual({ code: 'BR-01', manufacturer: 'Example Bricks' });
    const code = screen.getByLabelText('Code') as HTMLInputElement;
    fireEvent.change(code, { target: { value: '' } });
    fireEvent.blur(code);
    expect(got[1]).toBeUndefined();
    expect(got).toHaveLength(2);
  });
});
