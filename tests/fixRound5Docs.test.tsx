// @vitest-environment jsdom
/**
 * Browser-test round 5, docs group: an own sequence never numbers below its
 * Start; Publish checks and renders the model it saved; a run error clears
 * once the model moves; Place on open sheet selects the new drawing; a
 * drawing palette closes when the selection or rail moves on; a sheet
 * template fits its page; the Sheets window says why Export SVG is off and
 * shows sheet numbers; a row with no editor empties the rail.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import {
  emptyModel,
  newIssueDocument,
  nextSheetNumber,
  planFitBounds,
  type IssueRunInput,
  type IssueSet,
  type SceneModel,
} from '../src/core/index';
import { useStore } from '@state/store';
import { savedJson } from './helpers/saveBody';
import { renderIssue } from '@state/issuePublish';
import { placeOnOpenSheet, railFollowsRow } from '@ui/navigator/navActions';
import { PublishDialog } from '@ui/issues/PublishDialog';
import { SheetsWindow, SVG_EXPORT_NEEDS_SHEET } from '@ui/panels/SheetsWindow';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  vi.unstubAllGlobals();
});
const s = () => useStore.getState();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** A DA group holding DA1 and DA2, a plan view, an issue set over the group. */
const host = (): SceneModel => {
  const m = emptyModel();
  m.views.v1 = { id: 'v1', name: 'Ground', kind: 'plan', levelId: 'level-0', scale: 100 };
  m.sheetGroups.da = { id: 'da', name: 'DA', order: 0, numberPrefix: 'DA' };
  m.sheets.s1 = {
    id: 's1', name: 'Site', number: 'DA1', size: 'A1', groupId: 'da',
    viewports: { p1: { id: 'p1', viewId: 'v1', number: '1', sheetRect: { x: 20, y: 60, w: 100, h: 80 } } },
  };
  m.sheets.s2 = {
    id: 's2', name: 'Ground', number: 'DA2', size: 'A1', groupId: 'da',
    viewports: { p2: { id: 'p2', viewId: 'v1', number: '1', sheetRect: { x: 20, y: 60, w: 100, h: 80 } } },
  };
  m.sheetOrder = ['s1', 's2'];
  const set: IssueSet = { id: 'set', name: 'DA', documents: [newIssueDocument('d1', 'Plans', [{ kind: 'group', groupId: 'da' }])] };
  m.issueSets.set = set;
  return m;
};
const load = (m: SceneModel = host()) => useStore.setState({ model: m, history: { past: [], future: [] } });

const runInput = (): IssueRunInput => ({ purpose: 'DA lodgement', date: '2026-10-31', revision: 'A', revised: new Set(['s1', 's2']), current: {} });

describe('1. own sequence starts at Start', () => {
  it('DA1, DA2 then Own sequence 100 / 10 / 3 gives DA100', () => {
    const m = host();
    m.sheetGroups.da.numbering = { mode: 'own', start: 100, step: 10, digits: 3 };
    expect(nextSheetNumber(m, 'da')).toBe('DA100');
  });
  it('Start 1, Step 1, Digits 2 continues past the highest: DA03', () => {
    const m = host();
    m.sheetGroups.da.numbering = { mode: 'own', start: 1, step: 1, digits: 2 };
    expect(nextSheetNumber(m, 'da')).toBe('DA03');
  });
});

describe('2. Publish checks and renders the saved snapshot', () => {
  it('an edit landing during the save is neither checked nor printed', async () => {
    load();
    let savedBody: unknown = '';
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/save') {
        savedBody = init?.body ?? '';
        // An undo / edit lands while the save is in flight: a duplicate number.
        const m = structuredClone(s().model);
        m.sheets.s2.number = 'DA1';
        useStore.setState({ model: m });
        return json({ ok: true, version: 7 });
      }
      return new Response('', { status: 404 });
    });
    const r = await renderIssue('set', runInput(), { onProgress: () => {}, cancelled: () => false });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.run.saveVersion).toBe(7);
    expect(r.run.model.sheets.s2.number).toBe('DA2');
    // The body is a parts frame (stage 14): read the JSON it holds.
    expect(await savedJson(savedBody)).toContain('"DA2"');
    expect(s().model.sheets.s2.number).toBe('DA1');
  });
});

describe('3. a run error clears once the model moves', () => {
  it('the save failure message goes when the reviewed model changes', async () => {
    load();
    useStore.setState({ issueLedger: 'ready', issues: [] });
    vi.stubGlobal('fetch', async () => json({ ok: false, error: 'boom' }, 500));
    render(<PublishDialog setId="set" />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    });
    expect(await screen.findByText(/could not be saved/)).toBeInTheDocument();
    act(() => {
      const m = structuredClone(s().model);
      m.sheets.s1.name = 'Site plan';
      useStore.setState({ model: m });
    });
    expect(screen.queryByText(/could not be saved/)).toBeNull();
  });
});

describe('4. Place on open sheet selects the new drawing', () => {
  it('selects it, as the Place menu and a drop do', () => {
    const m = host();
    // A view the sheet does not show yet (a second drawing of v1 is refused, round 22).
    m.views.v2 = { id: 'v2', name: 'Upper', kind: 'plan', levelId: 'level-0', scale: 100 };
    load(m);
    useStore.setState({ activeSheetId: 's1' });
    expect(placeOnOpenSheet({ t: 'view', id: 'v2' })).toBe(true);
    const sel = s().selectedDrawing;
    expect(sel?.sheetId).toBe('s1');
    expect(sel && sel.viewportId !== 'p1' && s().model.sheets.s1.viewports[sel.viewportId]).toBeTruthy();
  });
});

describe('5. a drawing palette follows the selection', () => {
  const openOn = (id: string) => useStore.setState({ palette: { target: { kind: 'drawing', sheetId: 's1', id }, x: 0, y: 0 } });
  it('closes on Esc (selection cleared) and when another drawing is selected', () => {
    load();
    useStore.setState({ activeSheetId: 's1' });
    openOn('p1');
    s().selectDrawing({ sheetId: 's1', viewportId: 'p1' });
    expect(s().palette).not.toBeNull();
    s().selectDrawing(null);
    expect(s().palette).toBeNull();
    openOn('p1');
    s().selectDrawing({ sheetId: 's2', viewportId: 'p2' });
    expect(s().palette).toBeNull();
  });
  it('closes when the rail or a Navigator row moves to another drawing', () => {
    load();
    openOn('p1');
    s().setRailItem({ kind: 'drawing', sheetId: 's1', viewportId: 'p1' });
    expect(s().palette).not.toBeNull();
    s().setRailItem({ kind: 'drawing', sheetId: 's2', viewportId: 'p2' });
    expect(s().palette).toBeNull();
    openOn('p1');
    railFollowsRow({ action: 'open', target: { t: 'drawing', sheetId: 's2', viewportId: 'p2' } });
    expect(s().palette).toBeNull();
  });
});

describe('6. a sheet template fits its page', () => {
  it('an empty template frames the page; content outside it widens the frame', () => {
    const m = emptyModel();
    expect(planFitBounds(m)).toBeNull();
    expect(planFitBounds(m, { size: 'A1' })).toEqual({ minX: 0, minY: 0, maxX: 841, maxY: 594 });
    m.annotations.t = { id: 't', kind: 'text', text: 'x', position: [-10, 700] } as SceneModel['annotations'][string];
    expect(planFitBounds(m, { size: 'A1' })).toEqual({ minX: -10, minY: 0, maxX: 841, maxY: 700 });
  });
});

describe('7. Sheets window', () => {
  it('says why Export SVG is off and shows each sheet number', () => {
    load();
    useStore.setState({ activeSheetId: null });
    render(<SheetsWindow onClose={() => {}} />);
    const exp = screen.getByRole('button', { name: /Export SVG/i });
    expect(exp).toBeDisabled();
    expect(exp).toHaveAttribute('title', SVG_EXPORT_NEEDS_SHEET);
    expect(screen.getByText('DA1')).toBeInTheDocument();
    expect(screen.getByText('DA2')).toBeInTheDocument();
  });
});

describe('8. a row with no editor empties the rail', () => {
  it('a folder row lets go of the previous view (since round 28 the folder has an editor of its own)', () => {
    load();
    useStore.setState({ railItem: { kind: 'view', id: 'v1' } });
    railFollowsRow({ action: 'toggle', target: { t: 'folder', id: 'f1' } });
    expect(s().railItem).toEqual({ kind: 'folder', id: 'f1' });
  });
  it('a model row leaves the rail to its canvas selection', () => {
    load();
    useStore.setState({ railItem: { kind: 'view', id: 'v1' } });
    railFollowsRow({ action: 'select', target: { t: 'group', id: 'g' } });
    expect(s().railItem).toEqual({ kind: 'view', id: 'v1' });
  });
});
