// @vitest-environment jsdom
/**
 * Review round 29, UI group:
 * 2. Properties shows a linked view's working scale with the View settings
 *    card's changed marker while it differs from the stored scale.
 * 3. A sheet text field inherited from its group (or the project) says where
 *    the value comes from, and its input carries the full value as a tooltip.
 * 4. Record downloads nothing by itself; the done step's Download buttons do.
 * 5. The action palette closes when the Publish dialog opens and when the
 *    Navigator tab changes.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { emptyModel, newIssueDocument, type Issue, type IssueSet, type SceneModel, type View } from '../src/core/index';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import * as publish from '@state/issuePublish';
import { SCALE_NOT_SAVED, SheetRail, ViewRail, inheritedFieldSource } from '@ui/panels/DocRail';
import { PublishDialog, resetPublishDrafts } from '@ui/issues/PublishDialog';

vi.mock('@state/issuePublish', async (orig) => ({
  ...(await orig<typeof import('@state/issuePublish')>()),
  renderIssue: vi.fn(),
  recordIssue: vi.fn(),
  downloadFile: vi.fn(),
}));

const INITIAL_STATE = useStore.getState();
const INITIAL_NAV_TAB = useDisplayPrefs.getState().navTab;
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.getState().setNavTab(INITIAL_NAV_TAB);
  resetPublishDrafts();
});
const s = () => useStore.getState();

describe('2. Properties shows the working scale of the linked view', () => {
  const fixture = (): SceneModel => {
    const m = emptyModel();
    const levelId = Object.keys(m.levels)[0];
    const view: View = { id: 'vg', name: 'Ground floor', kind: 'plan', levelId, scale: 200 };
    m.views.vg = view;
    return m;
  };

  it('shows the working value with the changed marker while it differs', () => {
    useStore.setState({ model: fixture(), history: { past: [], future: [] }, settingsViewId: 'vg', workingScale: 100 });
    render(<ViewRail viewId="vg" />);
    expect(screen.getByRole('textbox', { name: 'Scale 1:' })).toHaveValue('100');
    expect(screen.getByLabelText(SCALE_NOT_SAVED)).toBeInTheDocument();
    expect(SCALE_NOT_SAVED).toBe('Changed, not saved to the view');
  });

  it('shows the stored value with no marker when nothing differs or another view is linked', () => {
    useStore.setState({ model: fixture(), history: { past: [], future: [] }, settingsViewId: 'vg', workingScale: 200 });
    const { unmount } = render(<ViewRail viewId="vg" />);
    expect(screen.getByRole('textbox', { name: 'Scale 1:' })).toHaveValue('200');
    expect(screen.queryByLabelText(SCALE_NOT_SAVED)).toBeNull();
    unmount();
    useStore.setState({ settingsViewId: null, workingScale: 100 });
    render(<ViewRail viewId="vg" />);
    expect(screen.getByRole('textbox', { name: 'Scale 1:' })).toHaveValue('200');
    expect(screen.queryByLabelText(SCALE_NOT_SAVED)).toBeNull();
  });

  it('keeps the working value and marker while another item is open (the model working copy is parked)', () => {
    useStore.setState({ model: fixture(), history: { past: [], future: [] }, settingsViewId: 'vg', workingScale: 100 });
    const hostId = s().activeSpaceId;
    s().addSpace('Detail', '2d');
    expect(s().activeSpaceId).not.toBe(hostId);
    expect(s().workingCopies[hostId]?.workingScale).toBe(100);
    render(<ViewRail viewId="vg" />);
    expect(screen.getByRole('textbox', { name: 'Scale 1:' })).toHaveValue('100');
    expect(screen.getByLabelText(SCALE_NOT_SAVED)).toBeInTheDocument();
  });
});

describe('3. inherited sheet text fields say where the value comes from', () => {
  const VALUE = 'Development Application';
  const fixture = (): SceneModel => {
    const m = emptyModel();
    m.sheetGroups.da = { id: 'da', name: 'DA', order: 0, numberPrefix: 'DA', fields: { Stage: VALUE } };
    m.sheets.s1 = { id: 's1', name: 'Site', number: 'DA1', size: 'A1', groupId: 'da', masterId: 'tpl', viewports: {} };
    m.sheetOrder = ['s1'];
    m.projectInfo = { p1: { id: 'p1', name: 'Client', value: 'Acme' } };
    return m;
  };
  const template = (): SceneModel => {
    const t = emptyModel();
    t.annotations = { a1: { id: 'a1', kind: 'text', text: '{{Stage}} {{Status}}' } } as unknown as SceneModel['annotations'];
    return t;
  };

  it('names the source next to the field and puts the full value in the tooltip', () => {
    const tpl = template();
    useStore.setState({ model: fixture(), history: { past: [], future: [] }, masterModelById: () => tpl });
    render(<SheetRail sheetId="s1" />);
    const input = screen.getByRole('textbox', { name: 'Stage' });
    expect(input).toHaveValue('');
    expect(input).toHaveAttribute('placeholder', VALUE);
    expect(input).toHaveAttribute('title', VALUE);
    expect(input.closest('label')!.textContent).toContain('(from group)');
    // A field nothing fills carries no source.
    const status = screen.getByRole('textbox', { name: 'Status' });
    expect(status).not.toHaveAttribute('title');
    expect(status.closest('label')!.textContent).not.toContain('(from');
  });

  it('a sheet value of its own drops the source; a project value reads as from the project', () => {
    const m = fixture();
    m.sheets.s1.fields = { Stage: 'Construction' };
    const tpl = template();
    useStore.setState({ model: m, history: { past: [], future: [] }, masterModelById: () => tpl });
    render(<SheetRail sheetId="s1" />);
    const input = screen.getByRole('textbox', { name: 'Stage' });
    expect(input).toHaveValue('Construction');
    expect(input.closest('label')!.textContent).not.toContain('(from');
    expect(inheritedFieldSource(m, { ...m.sheets.s1, fields: {} }, 'stage')).toBe('group');
    expect(inheritedFieldSource(m, m.sheets.s1, 'Client')).toBe('project');
    expect(inheritedFieldSource(m, m.sheets.s1, 'Status')).toBeNull();
  });
});

const publishFixture = () => {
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

describe('4. Record downloads nothing by itself', () => {
  it('ends on the Download buttons, and only a click downloads', async () => {
    const m = publishFixture();
    const written = [
      { file: { name: 'DA-Plans-A.pdf', documentId: 'd1', part: 0 }, bytes: new Uint8Array(10), mime: 'application/pdf', sha256: 'x' },
      { file: { name: 'DA-Plans-B.pdf', documentId: 'd1', part: 1 }, bytes: new Uint8Array(20), mime: 'application/pdf', sha256: 'y' },
    ];
    const run = { setId: 'set', model: m, written } as unknown as publish.RenderedIssue;
    vi.mocked(publish.renderIssue).mockResolvedValue({ ok: true, run });
    vi.mocked(publish.recordIssue).mockResolvedValue({
      ok: true,
      issue: { id: 'i1', revision: 'A', purpose: 'DA lodgement', date: '2026-11-01' } as unknown as Issue,
    });
    render(<PublishDialog setId="set" />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    });
    const rec = screen.getByRole('button', { name: /^Record issue/ });
    await act(async () => {
      fireEvent.click(rec);
    });
    const buttons = screen.getAllByRole('button', { name: 'Download' });
    expect(buttons).toHaveLength(2);
    expect(publish.downloadFile).not.toHaveBeenCalled();
    fireEvent.click(buttons[1]);
    expect(publish.downloadFile).toHaveBeenCalledTimes(1);
    expect(vi.mocked(publish.downloadFile).mock.calls[0][0]).toBe('DA-Plans-B.pdf');
  });
});

describe('5. the action palette closes with a Navigator tab change and the Publish dialog', () => {
  const openDrawingPalette = () =>
    useStore.setState({ palette: { target: { kind: 'drawing', sheetId: 's1', id: 'p1' }, x: 100, y: 100 } });

  it('closes when the Navigator tab changes', () => {
    useDisplayPrefs.getState().setNavTab('sheets');
    openDrawingPalette();
    expect(s().palette).not.toBeNull();
    useDisplayPrefs.getState().setNavTab('issues');
    expect(s().palette).toBeNull();
  });

  it("a model element's palette stays open on a Navigator tab change", () => {
    useDisplayPrefs.getState().setNavTab('sheets');
    useStore.setState({ palette: { target: { kind: 'wall', id: 'w1' }, x: 100, y: 100 } });
    useDisplayPrefs.getState().setNavTab('views');
    expect(s().palette).not.toBeNull();
  });

  it('closes when the Publish dialog opens', () => {
    publishFixture();
    openDrawingPalette();
    render(<PublishDialog setId="set" />);
    expect(s().palette).toBeNull();
  });
});
