// @vitest-environment jsdom
/**
 * Browser-test round 34, group a:
 * 1. Showing a hidden layer again drops its entry from hiddenLayerIds.
 * 2. A plan tile's hover ends when the pointer leaves the tile, unless it
 *    moves onto the Tab candidate list.
 * 3. The Sheets window closes an action palette left open on the canvas.
 * 4. The Publish Check stage shows one file's size once (on its row).
 * 5. The issue set File name template field carries its full text as a
 *    tooltip and takes the column's width.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

vi.mock('@render/Viewport2D', () => ({ Viewport2D: () => null }));
vi.mock('@render/Viewport3D', () => ({ Viewport3D: () => null }));
vi.mock('@state/issuePublish', async (orig) => ({
  ...(await orig<typeof import('@state/issuePublish')>()),
  renderIssue: vi.fn(),
  recordIssue: vi.fn(),
  downloadFile: vi.fn(),
}));

import { emptyModel, newIssueDocument, type IssueSet, type SceneModel } from '@core/index';
import { useStore, type HoverState } from '@state/store';
import * as publish from '@state/issuePublish';
import { canvasOf } from '@state/tileLayout';
import { hoverEndsOnTileLeave, markHoverTile } from '@state/slices/hover';
import { ViewTiles } from '@ui/tiles/ViewTiles';
import { SheetsWindow } from '@ui/panels/SheetsWindow';
import { PublishDialog, resetPublishDrafts } from '@ui/issues/PublishDialog';
import { IssueSetEditor } from '@ui/issues/IssueSetEditor';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useStore.setState(INITIAL_STATE, true);
  resetPublishDrafts();
});

describe('1. hiddenLayerIds lists hidden layers only', () => {
  it('a hide then show leaves no entry', () => {
    useStore.setState({ hiddenLayerIds: {} });
    s().toggleLayerVisibility('L1');
    expect(s().hiddenLayerIds).toEqual({ L1: true });
    s().toggleLayerVisibility('L1');
    expect(s().hiddenLayerIds).toEqual({});
    expect('L1' in s().hiddenLayerIds).toBe(false);
  });

  it('other hidden layers stay hidden', () => {
    useStore.setState({ hiddenLayerIds: { A: true } });
    s().toggleLayerVisibility('B');
    s().toggleLayerVisibility('B');
    expect(s().hiddenLayerIds).toEqual({ A: true });
  });
});

describe('2. a plan tile hover ends when the pointer leaves the tile', () => {
  const hoverFrom = (tileId: string): HoverState => {
    const hover: HoverState = {
      candidates: [{ kind: 'wall', id: 'w1' } as unknown as HoverState['candidates'][number]],
      index: 0,
      screen: [10, 10],
      listVisible: false,
    };
    markHoverTile(hover, tileId);
    return hover;
  };
  const planTile = () => Object.values(s().tiles.tiles).find((t) => canvasOf(t.item.kind) === '2d')!;
  const tileEl = (id: string) => document.querySelector(`[data-tile="${id}"]`)!;

  it('leaving for another tile clears the hover', () => {
    loadDemo();
    // The default opens one 2D tile: build the plan-over-3D split this test needs.
    s().setViewportLayout('split-h');
    render(<ViewTiles />);
    const plan = planTile();
    const other = Object.values(s().tiles.tiles).find((t) => t.id !== plan.id)!;
    act(() => useStore.setState({ hover: hoverFrom(plan.id) }));
    fireEvent.pointerLeave(tileEl(plan.id), { relatedTarget: tileEl(other.id) });
    expect(s().hover).toBeNull();
  });

  it('moving onto the candidate list keeps it', () => {
    loadDemo();
    render(<ViewTiles />);
    const plan = planTile();
    // React-drawn like the real HoverPickList (React reports a leave to an
    // element it does not manage as a leave to the window).
    render(
      <div className="pick-list">
        <button type="button">Candidate row</button>
      </div>,
    );
    const row = screen.getByRole('button', { name: 'Candidate row' });
    const hover = { ...hoverFrom(plan.id), listVisible: true };
    markHoverTile(hover, plan.id);
    act(() => useStore.setState({ hover }));
    fireEvent.pointerLeave(tileEl(plan.id), { relatedTarget: row });
    expect(s().hover).toBe(hover);
  });

  it("another tile's hover is not touched", () => {
    const hover = hoverFrom('t-a');
    expect(hoverEndsOnTileLeave(hover, 't-b', null)).toBe(false);
    expect(hoverEndsOnTileLeave(hover, 't-a', null)).toBe(true);
    expect(hoverEndsOnTileLeave(null, 't-a', null)).toBe(false);
  });
});

describe('3. the Sheets window closes an open action palette', () => {
  it('closes a drawing palette on mount', () => {
    loadDemo();
    useStore.setState({ palette: { target: { kind: 'drawing', sheetId: 's1', id: 'p1' }, x: 100, y: 100 } });
    render(<SheetsWindow onClose={() => {}} />);
    expect(s().palette).toBeNull();
  });
});

const publishFixture = (): SceneModel => {
  const m = emptyModel();
  m.views.v1 = { id: 'v1', name: 'Ground', kind: 'plan', levelId: Object.keys(m.levels)[0], scale: 100 };
  m.sheetGroups.da = { id: 'da', name: 'DA', order: 0, numberPrefix: 'DA' };
  m.sheets.s1 = {
    id: 's1', name: 'Site', number: 'DA1', size: 'A1', groupId: 'da',
    viewports: { p1: { id: 'p1', viewId: 'v1', number: '1', sheetRect: { x: 20, y: 60, w: 100, h: 80 } } },
  };
  m.sheetOrder = ['s1'];
  const set: IssueSet = {
    id: 'set', name: 'DA', purposeDefault: 'DA lodgement',
    documents: [newIssueDocument('d1', 'Plans', [{ kind: 'group', groupId: 'da' }])],
  };
  m.issueSets.set = set;
  useStore.setState({ model: m, history: { past: [], future: [] }, issueLedger: 'ready', issues: [] });
  return m;
};

describe('4. the Check stage shows a size once', () => {
  const check = async (sizes: number[]) => {
    const m = publishFixture();
    const written = sizes.map((n, i) => ({
      file: { name: `DA-Plans-${i}.pdf`, documentId: 'd1', part: i },
      bytes: new Uint8Array(n),
      mime: 'application/pdf',
      sha256: String(i),
    }));
    const run = { setId: 'set', model: m, written } as unknown as publish.RenderedIssue;
    vi.mocked(publish.renderIssue).mockResolvedValue({ ok: true, run });
    render(<PublishDialog setId="set" />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    });
  };

  it('one file: the size is on its row only', async () => {
    await check([6 * 1024]);
    expect(screen.getAllByText('6 KB')).toHaveLength(1);
    expect(screen.getByText('6 KB')).toHaveClass('is-len');
  });

  it('several files: each row plus the total', async () => {
    await check([2 * 1024, 4 * 1024]);
    expect(screen.getByText('2 KB')).toHaveClass('is-len');
    expect(screen.getByText('4 KB')).toHaveClass('is-len');
    expect(screen.getByText('6 KB')).not.toHaveClass('is-len');
  });
});

describe('5. the File name template field', () => {
  it('has the full template as its tooltip and a full-width column', () => {
    loadDemo();
    const id = s().addIssueSet('DA')!;
    render(<IssueSetEditor setId={id} />);
    const input = screen.getByRole('textbox', { name: 'File name template' });
    const doc = s().model.issueSets[id].documents[0];
    expect(doc.fileNameTemplate.length).toBeGreaterThan(0);
    expect(input).toHaveAttribute('title', doc.fileNameTemplate);
    const field = input.closest('.is-field') as HTMLElement;
    expect(field.style.gridTemplateColumns).toBe('minmax(0, 1fr)');
    const insert = screen.getByRole('combobox', { name: 'Insert a field into the file name' });
    expect((insert.closest('.is-field') as HTMLElement).style.gridTemplateColumns).toBe('minmax(0, 1fr)');
  });
});
