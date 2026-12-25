// @vitest-environment jsdom
/**
 * Round 14, group b (Publish dialog): the Review inputs survive Cancel and
 * reopen for the same issue set within the session (a recorded issue clears
 * them); a first issue says inline why every Revised tick is locked on.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { emptyModel, newIssueDocument, type Issue, type IssueSet, type SceneModel } from '../src/core/index';
import { useStore } from '@state/store';
import { PublishDialog, firstIssueNote, resetPublishDrafts } from '@ui/issues/PublishDialog';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  resetPublishDrafts();
});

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
  const set: IssueSet = {
    id: 'set', name: 'DA', purposeDefault: 'DA lodgement',
    documents: [newIssueDocument('d1', 'Plans', [{ kind: 'group', groupId: 'da' }])],
  };
  m.issueSets.set = set;
  return m;
};
const load = (issues: Issue[] = []) =>
  useStore.setState({ model: host(), history: { past: [], future: [] }, issueLedger: 'ready', issues });

const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;

describe('1. Review inputs are kept per issue set after Cancel', () => {
  it('a typed purpose, date, revision and an unticked sheet come back on reopen', () => {
    const prior = { id: 'i1', seq: 1, date: '2026-10-01', purpose: 'DA', revision: 'A', sheets: [{ sheetId: 's1', revision: 'A' }, { sheetId: 's2', revision: 'A' }] } as unknown as Issue;
    load([prior]);
    const first = render(<PublishDialog setId="set" />);
    expect(field('Purpose').value).toBe('DA lodgement');
    fireEvent.change(field('Purpose'), { target: { value: 'Coordination with structure' } });
    fireEvent.change(field('Issue date'), { target: { value: '2026-11-03' } });
    fireEvent.change(field('Revision'), { target: { value: 'C' } });
    const ticks = () => screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(ticks().map((c) => c.checked)).toEqual([true, true]);
    fireEvent.click(ticks()[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    first.unmount();

    render(<PublishDialog setId="set" />);
    expect(field('Purpose').value).toBe('Coordination with structure');
    expect(field('Issue date').value).toBe('2026-11-03');
    expect(field('Revision').value).toBe('C');
    expect(ticks().map((c) => c.checked)).toEqual([true, false]);
  });

  it('another set starts from its own defaults', () => {
    load();
    const m = structuredClone(useStore.getState().model);
    m.issueSets.other = { ...m.issueSets.set, id: 'other', name: 'CC', purposeDefault: 'Construction' };
    useStore.setState({ model: m });
    const a = render(<PublishDialog setId="set" />);
    fireEvent.change(field('Purpose'), { target: { value: 'Typed for DA' } });
    a.unmount();
    render(<PublishDialog setId="other" />);
    expect(field('Purpose').value).toBe('Construction');
  });

  it('an untouched dialog keeps nothing: the set default still applies', () => {
    load();
    render(<PublishDialog setId="set" />).unmount();
    const m = structuredClone(useStore.getState().model);
    m.issueSets.set.purposeDefault = 'Tender';
    useStore.setState({ model: m });
    render(<PublishDialog setId="set" />);
    expect(field('Purpose').value).toBe('Tender');
  });
});

describe('2. A first issue says why the Revised ticks are locked', () => {
  it('shows the inline note when no sheet was issued before', () => {
    load();
    render(<PublishDialog setId="set" />);
    const ticks = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(ticks.every((c) => c.disabled && c.checked)).toBe(true);
    expect(screen.getByText(firstIssueNote('A'))).toBeInTheDocument();
    expect(firstIssueNote('A')).toBe('First issue: every sheet is issued at revision A.');
  });

  it('no note once a sheet has a revision', () => {
    const prior = { id: 'i1', seq: 1, date: '2026-10-01', purpose: 'DA', revision: 'A', sheets: [{ sheetId: 's1', revision: 'A' }] } as unknown as Issue;
    load([prior]);
    render(<PublishDialog setId="set" />);
    expect(screen.queryByText(/^First issue:/)).toBeNull();
  });
});
