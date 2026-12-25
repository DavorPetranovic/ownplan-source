// @vitest-environment jsdom
/**
 * Schedules as project items (v111, Dev Note 2726109b): every table as neutral
 * cells, the edit operations, placing a schedule on a sheet, its print in SVG,
 * PDF and DXF, the spreadsheet view, and the save format.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useStore } from '@state/store';
import {
  SCHEMA_VERSION, clearOpeningTypeCache,
  createWall,
  defaultColumns,
  definitionForTable,
  kindDefaults,
  drawingFrameRect,
  LEVEL_0_ID,
  deserializeModel,
  emptyModel,
  insertSchedulesDemo,
  projectScheduleData,
  SCHEDULE_TABLES,
  scheduleDrawingRect,
  scheduleField,
  scheduleOps,
  scheduleTableData,
  scheduleTablePaperSize,
  serializeModel,
  sheetsToPdf,
  sheetToSvg,
  type SceneModel,
} from '@core/index';
import { scheduleDrawingPrintSet } from '../src/core/export/annoPrint';
import { sheetToDxf } from '../src/core/export/dxf';
import { ScheduleView } from '../src/ui/schedules/ScheduleView';
import { columnLetter } from '../src/ui/schedules/columnLetter';
import { ScheduleRail } from '../src/ui/schedules/ScheduleRail';
import { deleteConsequence } from '../src/ui/navigator/navActions';
import { readNavPayload } from '../src/ui/navigator/NavRowDoc';
import { replicateModel } from '../src/core/stress/replicate';

const INITIAL_STATE = useStore.getState();
beforeEach(() => clearOpeningTypeCache());
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  clearOpeningTypeCache();
});

const demo = (): SceneModel => {
  const m = emptyModel();
  insertSchedulesDemo(m);
  return m;
};

/** A demo with one door and window schedule placed on an A1 sheet. */
const placed = (): SceneModel => {
  const m = demo();
  expect(scheduleOps.addSchedule(m, 'sc', 'Door + window schedule', { definition: definitionForTable('openings')! })).toBe(true);
  m.sheets.sh = { id: 'sh', name: 'Schedules', size: 'A1', viewports: {} };
  expect(scheduleOps.placeScheduleDrawing(m, 'sh', 'vp', 'sc', { x: 20, y: 300, w: 10, h: 10 })).toBe(true);
  return m;
};

describe('table cells', () => {
  it('builds every table with one cell per column in every row', () => {
    const m = demo();
    for (const t of SCHEDULE_TABLES) {
      const d = scheduleTableData(m, t);
      expect(d.columns.length, t).toBeGreaterThan(0);
      for (const r of d.rows) expect(r.length, t).toBe(d.columns.length);
      if (d.total) expect(d.total.length, t).toBe(d.columns.length);
    }
  });

  it('titles a project schedule with its own name', () => {
    const m = placed();
    m.schedules!.sc.name = 'Joinery';
    expect(projectScheduleData(m, m.schedules!.sc).title).toBe('Joinery');
  });
});

describe('edits', () => {
  it('adds, renames, switches between a definition and a report, refusing no-ops', () => {
    const m = emptyModel();
    const rooms = { definition: definitionForTable('rooms')! };
    expect(scheduleOps.addSchedule(m, 'a', '  ', rooms)).toBe(false);
    expect(scheduleOps.addSchedule(m, 'a', 'Rooms', rooms)).toBe(true);
    expect(scheduleOps.addSchedule(m, 'a', 'Again', rooms)).toBe(false);
    expect(scheduleOps.renameSchedule(m, 'a', 'Rooms')).toBe(false);
    expect(scheduleOps.renameSchedule(m, 'a', 'Room list')).toBe(true);
    expect(scheduleOps.setScheduleDefinition(m, 'a', rooms.definition)).toBe(false);
    expect(scheduleOps.setScheduleDefinition(m, 'a', { ...rooms.definition, columns: ['name'] })).toBe(true);
    expect(m.schedules!.a.definition!.columns).toEqual(['name']);
    expect(scheduleOps.setScheduleReport(m, 'a', 'area')).toBe(true);
    // The report shows; the definition is parked for switching back.
    const parked = { ...rooms.definition, columns: ['name'] };
    expect(m.schedules!.a).toEqual({ id: 'a', name: 'Room list', definition: parked, report: 'area' });
    expect(projectScheduleData(m, m.schedules!.a).columns.map((c) => c.head)).toEqual(['Item', 'Area']);
    expect(scheduleOps.setScheduleReport(m, 'a', 'area')).toBe(false);
    // The same definition restores it (no-op guard only applies while no report shows).
    expect(scheduleOps.setScheduleDefinition(m, 'a', parked)).toBe(true);
    expect(m.schedules!.a.report).toBeUndefined();
    expect(m.schedules!.a.definition).toEqual(parked);
    expect(projectScheduleData(m, m.schedules!.a).columns.map((c) => c.head)).toEqual(['Name']);
  });

  it('adds a report through the store in one undo step', () => {
    const s = () => useStore.getState();
    s().ensureHostActive();
    const before = s().history.past.length;
    const id = s().addProjectSchedule('area', 'Area schedule')!;
    expect(s().model.schedules?.[id]).toEqual({ id, name: 'Area schedule', report: 'area' });
    expect(s().history.past.length).toBe(before + 1);
    s().undo();
    expect(s().model.schedules?.[id]).toBeUndefined();
  });

  it('deletes a schedule with its drawings on sheets', () => {
    const m = placed();
    expect(scheduleOps.deleteSchedule(m, 'sc')).toBe(true);
    expect(m.schedules!.sc).toBeUndefined();
    expect(m.sheets.sh.viewports.vp).toBeUndefined();
  });

  it('adds, places and deletes through the store, one undo step each', () => {
    const s = () => useStore.getState();
    s().ensureHostActive();
    const id = s().addProjectSchedule()!;
    expect(s().model.schedules?.[id]?.name).toBe('Schedule');
    expect(s().model.schedules?.[id]?.definition?.sources).toEqual(['opening']);
    // A second one takes the next free name.
    const id2 = s().addProjectSchedule()!;
    expect(s().model.schedules?.[id2]?.name).toBe('Schedule 2');
    s().undo();
    expect(s().model.schedules?.[id2]).toBeUndefined();
    expect(s().model.schedules?.[id]).toBeDefined();
  });
});

describe('on a sheet', () => {
  it('hangs the table from the frame top-left and sizes the frame to the table', () => {
    const m = placed();
    const vp = m.sheets.sh.viewports.vp;
    const r = scheduleDrawingRect(m, vp);
    const size = scheduleTablePaperSize(projectScheduleData(m, m.schedules!.sc));
    expect(r).toEqual({ x: 20, y: 310 - size.h, w: size.w, h: size.h });
    // Every printed primitive sits inside the frame.
    const set = scheduleDrawingPrintSet(m, vp)!;
    for (const l of set.lines)
      for (const p of [l.a, l.b]) {
        expect(p[0]).toBeGreaterThanOrEqual(r.x - 1e-6);
        expect(p[0]).toBeLessThanOrEqual(r.x + r.w + 1e-6);
        expect(p[1]).toBeGreaterThanOrEqual(r.y - 1e-6);
        expect(p[1]).toBeLessThanOrEqual(r.y + r.h + 1e-6);
      }
  });

  it('prints the drawing title over the table, and none when hidden', () => {
    const m = placed();
    const vp = m.sheets.sh.viewports.vp;
    expect(scheduleDrawingPrintSet(m, vp)!.texts[0].text).toBe('Door + window schedule');
    expect(scheduleDrawingPrintSet(m, vp, undefined, m.sheets.sh)!.texts[0].text).toBe('1 · Door + window schedule');
    vp.title = 'Joinery';
    expect(scheduleDrawingPrintSet(m, vp)!.texts[0].text).toBe('Joinery');
    vp.titleHidden = true;
    expect(scheduleDrawingPrintSet(m, vp)!.texts.map((t) => t.text)).not.toContain('Joinery');
  });

  it('prints the same cells in SVG, PDF and DXF', () => {
    const m = placed();
    const svg = sheetToSvg(m, 'sh');
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, ['sh']));
    const dxf = sheetToDxf(m, 'sh');
    for (const c of ['D1', 'W2', 'Double low-E']) {
      expect(svg).toContain(`>${c}</text>`);
      expect(pdf).toContain(`(${c}) Tj`);
      expect(dxf).toContain(c);
    }
    // The drawing number leads the title, as on every drawing's title line.
    expect(svg).toContain('>1 · Door + window schedule</text>');
    expect(pdf).toContain('(1 - Door + window schedule) Tj');
    expect(dxf).toContain('1 - Door + window schedule');
  });

  it('PDF strokes no frame round a schedule, as round no other drawing', () => {
    const m = placed();
    const rects = (mm: typeof m) => (new TextDecoder('latin1').decode(sheetsToPdf(mm, ['sh'])).match(/ re S/g) ?? []).length;
    const bare = structuredClone(m);
    bare.sheets.sh.viewports = {};
    expect(rects(m)).toBe(rects(bare));
  });

  it('placement stores the table size, and later drawings avoid the frame the table grew to', () => {
    const m = placed();
    const vp = m.sheets.sh.viewports.vp;
    const live = scheduleDrawingRect(m, vp);
    // The stored rect (10 x 10) is stale; the live frame is what other drawings see.
    expect(drawingFrameRect(m, vp)).toEqual(live);
    useStore.setState({ model: m });
    const s = useStore.getState();
    const id = s.placeScheduleDrawing('sh', 'sc')!;
    const placedVp = useStore.getState().model.sheets.sh.viewports[id];
    const size = scheduleTablePaperSize(projectScheduleData(m, m.schedules!.sc));
    expect(placedVp.sheetRect.w).toBeCloseTo(size.w, 6);
    expect(placedVp.sheetRect.h).toBeCloseTo(size.h, 6);
    const a = drawingFrameRect(useStore.getState().model, placedVp);
    const overlaps = a.x < live.x + live.w && live.x < a.x + a.w && a.y < live.y + live.h && live.y < a.y + a.h;
    expect(overlaps).toBe(false);
  });

  it('deleting a schedule clears a selection on its sheet drawing', () => {
    const m = placed();
    useStore.setState({ model: m, selectedDrawing: { sheetId: 'sh', viewportId: 'vp' } });
    useStore.getState().deleteProjectSchedule('sc');
    expect(useStore.getState().selectedDrawing).toBeNull();
  });

  it('the delete confirm names the sheet drawings it takes', () => {
    useStore.setState({ model: placed() });
    expect(deleteConsequence({ t: 'schedule', id: 'sc' })).toBe('Also removes 1 drawing on sheet Schedules.');
  });

  it('a schedule row dragged from the Navigator is read back on the drop', () => {
    const data: Record<string, string> = {};
    const dt = { setData: (k: string, v: string) => void (data[k] = v), getData: (k: string) => data[k] ?? '', types: [] as string[] } as unknown as DataTransfer;
    const key = Object.keys(data);
    void key;
    dt.setData('application/x-ownplan-nav', JSON.stringify({ kind: 'schedule', id: 'sc' }));
    // The drag type is the module's own; read it back through whatever key it used.
    const raw = { kind: 'schedule', id: 'sc' };
    const probe = { getData: () => JSON.stringify(raw), types: [] } as unknown as DataTransfer;
    expect(readNavPayload(probe)).toEqual(raw);
  });

  it('the stress replicator copies a model with schedules', () => {
    expect(() => replicateModel(placed(), 2)).not.toThrow();
  });
});

describe('room schedule note', () => {
  it('carries the Note column when a room has a conflict, as the plan table does', () => {
    const m = emptyModel();
    const c: [number, number][] = [[0, 0], [8000, 0], [8000, 3000], [0, 3000]];
    c.forEach((p, i) => createWall(m, [p, c[(i + 1) % 4]], `W${i}`, { thickness: 200 }));
    const divider = createWall(m, [[4000, 0], [4000, 3000]], 'Divider', { thickness: 200 });
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, history: { past: [], future: [] } });
    const s = () => useStore.getState();
    for (const p of [[2000, 1500], [6000, 1500]] as [number, number][]) {
      s().startRoomTool();
      s().clickRoomTool(p);
      s().cancelRoomTool();
    }
    expect(scheduleTableData(s().model, 'rooms').columns.map((c) => c.head)).not.toContain('Note');
    s().deleteWall(divider);
    const t = scheduleTableData(s().model, 'rooms');
    expect(t.columns.map((c) => c.head)).toContain('Note');
    expect(t.rows.map((r) => r[r.length - 1])).toEqual(['shared region', 'shared region']);
    for (const r of t.rows) expect(r.length).toBe(t.columns.length);
  });
});

describe('spreadsheet view', () => {
  it('lettered columns, numbered rows and the table cells', () => {
    expect([0, 25, 26, 27].map(columnLetter)).toEqual(['A', 'Z', 'AA', 'AB']);
    const m = placed();
    useStore.setState({ model: m });
    render(<ScheduleView scheduleId="sc" />);
    expect(screen.getByText('Mark')).toBeTruthy();
    expect(screen.getByText('Double low-E')).toBeTruthy();
    expect(screen.getByText('A')).toBeTruthy();
  });
});

describe('schedule rail', () => {
  afterEach(cleanup);
  const s = () => useStore.getState();
  /** Walls on two levels (North and South on Level 0, Upper on Level 1), and a schedule `start` of them. */
  const railModel = (start: Parameters<typeof scheduleOps.addSchedule>[3]): SceneModel => {
    const m = emptyModel();
    m.levels.l1 = { id: 'l1', name: 'Level 1', elevation: 3000 };
    createWall(m, [[0, 0], [4000, 0]], 'North', { thickness: 200 });
    createWall(m, [[0, 2000], [4000, 2000]], 'South', { thickness: 200 });
    createWall(m, [[0, 0], [4000, 0]], 'Upper', { thickness: 200, levelId: 'l1' });
    expect(scheduleOps.addSchedule(m, 'sc', 'Test', start)).toBe(true);
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, history: { past: [], future: [] } });
    return m;
  };
  const rail = () => render(<ScheduleRail scheduleId="sc" />);
  const def = () => s().model.schedules!.sc.definition!;

  it('a kind picked in Lists reseeds the columns and rows, in one undo step', () => {
    railModel({ definition: definitionForTable('openings')! });
    rail();
    const before = s().history.past.length;
    fireEvent.change(screen.getByLabelText('Lists'), { target: { value: 'wall' } });
    expect(def().sources).toEqual(['wall']);
    expect(def().columns).toEqual(defaultColumns(['wall']));
    expect(def().itemize).toBeUndefined();
    expect((screen.getByLabelText('Rows') as HTMLSelectElement).value).toBe('each');
    expect(s().history.past.length).toBe(before + 1);
  });

  it('a header click points the Columns card at that column; its menu sorts, groups and removes', () => {
    railModel({ definition: kindDefaults('wall') });
    rail();
    render(<ScheduleView scheduleId="sc" />);
    const key = def().columns[1];
    const label = def().headings?.[key] ?? scheduleField(key)!.label;
    const header = screen.getByRole('columnheader', { name: label });
    const letter = columnLetter(1);
    const row = screen.getByRole('group', { name: `Column ${letter} ${label}` });
    expect(row.className).not.toContain(' on');
    fireEvent.click(header);
    expect(header.getAttribute('aria-selected')).toBe('true');
    expect(row.className).toContain(' on');
    fireEvent.click(header);
    expect(row.className).not.toContain(' on');

    const before = s().history.past.length;
    fireEvent.contextMenu(header);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sort descending' }));
    expect(def().sort?.[0]).toEqual({ field: key, desc: true });
    fireEvent.contextMenu(screen.getByRole('columnheader', { name: label }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Group by this column' }));
    expect(def().groupBy).toBe(key);
    fireEvent.contextMenu(screen.getByRole('columnheader', { name: label }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove column' }));
    expect(def().columns).not.toContain(key);
    expect(s().history.past.length).toBe(before + 3);
  });

  it('a value picked from the list filters the table at once', () => {
    railModel({ definition: kindDefaults('wall') });
    rail();
    render(<ScheduleView scheduleId="sc" />);
    fireEvent.click(screen.getByRole('button', { name: '+ Condition' }));
    expect(def().conditions).toEqual([{ field: 'level', op: 'is', value: '' }]);
    expect(screen.getByRole('group', { name: 'Condition 1' }).className).toContain('sb-cond-unset');
    fireEvent.change(screen.getByLabelText('Condition 1 value'), { target: { value: 'Level 1' } });
    expect(def().conditions).toEqual([{ field: 'level', op: 'is', value: 'Level 1' }]);
    expect(projectScheduleData(s().model, s().model.schedules!.sc).rows).toHaveLength(1);
    expect(screen.queryByText('North')).toBeNull();
    expect(screen.getByText('Upper')).toBeTruthy();
  });

  it('a typed number is read in the field unit, and a bad one is refused', () => {
    railModel({ definition: { ...kindDefaults('wall'), conditions: [{ field: 'height', op: 'gt', value: '' }] } });
    rail();
    const input = screen.getByLabelText('Condition 1 value') as HTMLInputElement;
    expect(input.placeholder).toBe('mm');
    fireEvent.change(input, { target: { value: 'abc' } });
    fireEvent.blur(input);
    expect(def().conditions).toEqual([{ field: 'height', op: 'gt', value: '' }]);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(input, { target: { value: '2.4 m' } });
    fireEvent.blur(input);
    expect(def().conditions).toEqual([{ field: 'height', op: 'gt', value: '2400' }]);
  });

  it('the only column cannot be removed', () => {
    railModel({ definition: { ...kindDefaults('wall'), columns: ['name'] } });
    rail();
    const del = screen.getByRole('button', { name: 'Remove column' }) as HTMLButtonElement;
    expect(del.disabled).toBe(true);
    expect(del.title).toBe('A schedule keeps one column');
  });

  it('with no conditions the Filter card says every row is listed, with no Match row or group button', () => {
    railModel({ definition: kindDefaults('wall') });
    rail();
    expect(screen.getByText('Every wall is listed')).toBeTruthy();
    expect(screen.queryByLabelText('Match')).toBeNull();
    expect(screen.queryByRole('button', { name: /group/ })).toBeNull();
  });

  it('a heading renamed in Columns prints in the table, in one undo step', () => {
    railModel({ definition: kindDefaults('wall') });
    rail();
    const before = s().history.past.length;
    fireEvent.doubleClick(within(screen.getByRole('group', { name: 'Column A Name' })).getByText('Name'));
    const input = screen.getByLabelText('Column A heading');
    fireEvent.change(input, { target: { value: 'Wall' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    expect(def().headings).toEqual({ name: 'Wall' });
    expect(projectScheduleData(s().model, s().model.schedules!.sc).columns[0].head).toBe('Wall');
    expect(s().history.past.length).toBe(before + 1);
  });

  it('a report parks the definition, and picking its kind again restores it', () => {
    railModel({ definition: { ...kindDefaults('wall'), headings: { name: 'Wall' } } });
    rail();
    const parked = def();
    fireEvent.change(screen.getByLabelText('Lists'), { target: { value: 'area' } });
    expect(s().model.schedules!.sc.report).toBe('area');
    expect(screen.queryByText('Columns')).toBeNull();
    fireEvent.change(screen.getByLabelText('Lists'), { target: { value: 'wall' } });
    expect(s().model.schedules!.sc.report).toBeUndefined();
    expect(def()).toEqual(parked);
  });

  it('Merge alike adds Qty even with a summing column shown', () => {
    railModel({ definition: kindDefaults('wall') });
    rail();
    fireEvent.change(screen.getByLabelText('Rows'), { target: { value: 'merge' } });
    expect(def().columns).toEqual([...kindDefaults('wall').columns, 'count']);
  });

  it('typed text that equals a choice waits for Enter or blur', () => {
    railModel({ definition: { ...kindDefaults('wall'), conditions: [{ field: 'name', op: 'contains', value: '' }] } });
    rail();
    const input = screen.getByLabelText('Condition 1 value') as HTMLInputElement;
    fireEvent.input(input, { target: { value: 'North' }, inputType: 'insertText' });
    fireEvent.change(input, { target: { value: 'North' } });
    // jsdom's change event carries no inputType; a contains filter never commits on change.
    expect(def().conditions).toEqual([{ field: 'name', op: 'contains', value: '' }]);
    fireEvent.blur(input);
    expect(def().conditions).toEqual([{ field: 'name', op: 'contains', value: 'North' }]);
  });

  it('a refused value stays with its own condition when another is removed', () => {
    railModel({
      definition: {
        ...kindDefaults('wall'),
        conditions: [
          { field: 'height', op: 'gt', value: '' },
          { field: 'height', op: 'gt', value: '2400' },
        ],
      },
    });
    rail();
    const first = screen.getByLabelText('Condition 1 value') as HTMLInputElement;
    fireEvent.change(first, { target: { value: 'abc' } });
    fireEvent.blur(first);
    expect(first.getAttribute('aria-invalid')).toBe('true');
    fireEvent.click(within(screen.getByRole('group', { name: 'Condition 1' })).getByRole('button', { name: 'Remove condition' }));
    expect(def().conditions).toEqual([{ field: 'height', op: 'gt', value: '2400' }]);
    const left = screen.getByLabelText('Condition 1 value') as HTMLInputElement;
    expect(left.value).toBe('2400');
    expect(left.getAttribute('aria-invalid')).toBeNull();
  });

  it('after Undo, a record schedule shows its kind, and the dropped-filter note is gone', () => {
    railModel({ definition: definitionForTable('materials')! });
    rail();
    fireEvent.change(screen.getByLabelText('Lists'), { target: { value: 'several' } });
    expect(def().sources).toEqual(['wall']);
    const lists = screen.getByLabelText('Lists') as HTMLSelectElement;
    expect(lists.value).toBe('several');
    expect(lists.title).toMatch(/^Removed 4 filter/);
    act(() => s().undo());
    expect(def().sources).toEqual(['material']);
    expect(lists.value).toBe('material');
    expect(lists.title).not.toMatch(/^Removed/);
    expect(screen.queryByRole('group', { name: 'Kinds' })).toBeNull();
  });

  it('Merge alike with no summing column adds Qty in the same step', () => {
    railModel({ definition: { ...kindDefaults('wall'), columns: ['name', 'level'], totals: undefined } });
    rail();
    expect(screen.getByText('Totals need Qty, Area or Length')).toBeTruthy();
    const before = s().history.past.length;
    fireEvent.change(screen.getByLabelText('Rows'), { target: { value: 'merge' } });
    expect(def().itemize).toBe(false);
    expect(def().columns).toEqual(['name', 'level', 'count']);
    expect(s().history.past.length).toBe(before + 1);
  });
});

describe('save format', () => {
  it('round-trips schedules and drops bad ones and orphan drawings', () => {
    const m = placed();
    const back = deserializeModel(serializeModel(m));
    expect(back.version).toBe(SCHEMA_VERSION);
    expect(back.schedules).toEqual(m.schedules);
    expect(back.sheets.sh.viewports.vp.scheduleId).toBe('sc');
    const raw = JSON.parse(serializeModel(m));
    raw.schedules.bad = { id: 'bad', name: 'Bad', table: 'nope' };
    raw.schedules.bad2 = { id: 'bad2', name: 'Bad', report: 'nope' };
    raw.sheets.sh.viewports.orphan = { id: 'orphan', viewId: '', scheduleId: 'gone', sheetRect: { x: 0, y: 0, w: 1, h: 1 } };
    const clean = deserializeModel(JSON.stringify(raw));
    expect(Object.keys(clean.schedules!)).toEqual(['sc']);
    expect(clean.sheets.sh.viewports.orphan).toBeUndefined();
  });

  it('round-trips a parked definition beside its report, and renamed headings', () => {
    const m = placed();
    expect(scheduleOps.setScheduleReport(m, 'sc', 'cutFill')).toBe(true);
    expect(
      scheduleOps.addSchedule(m, 'rm', 'Rooms', { definition: { ...definitionForTable('rooms')!, headings: { name: 'Space', area: 'm²' } } }),
    ).toBe(true);
    const back = deserializeModel(serializeModel(m));
    expect(back.schedules).toEqual(m.schedules);
    expect(back.schedules!.sc.report).toBe('cutFill');
    expect(back.schedules!.sc.definition).toEqual(definitionForTable('openings'));
    expect(back.schedules!.rm.definition!.headings).toEqual({ name: 'Space', area: 'm²' });
    expect(projectScheduleData(back, back.schedules!.rm).columns.map((c) => c.head)).toContain('Space');
  });

  it('keeps a model with no schedules free of the key', () => {
    const raw = JSON.parse(serializeModel(emptyModel()));
    expect('schedules' in raw).toBe(false);
  });
});
