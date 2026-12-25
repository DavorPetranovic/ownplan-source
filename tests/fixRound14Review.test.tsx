// @vitest-environment jsdom
/**
 * Round 14 review of the Publish dialog's kept Review inputs: only the
 * inputs the user edited are kept (untouched ones still follow the set and
 * the ledger), a sheet added to the set after Cancel starts ticked, and the
 * first-issue note never names a revision the field does not hold.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { emptyModel, newIssueDocument, type Issue, type SceneModel } from '../src/core/index';
import { useStore } from '@state/store';
import { PublishDialog, firstIssueNote, resetPublishDrafts } from '@ui/issues/PublishDialog';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  resetPublishDrafts();
});

const sheet = (id: string, n: number) => ({
  id, name: `Sheet ${n}`, number: `DA${n}`, size: 'A1' as const, groupId: 'da',
  viewports: { [`p${n}`]: { id: `p${n}`, viewId: 'v1', number: '1', sheetRect: { x: 20, y: 60, w: 100, h: 80 } } },
});
const host = (ids: string[]): SceneModel => {
  const m = emptyModel();
  m.views.v1 = { id: 'v1', name: 'Ground', kind: 'plan', levelId: 'level-0', scale: 100 };
  m.sheetGroups.da = { id: 'da', name: 'DA', order: 0, numberPrefix: 'DA' };
  ids.forEach((id, i) => (m.sheets[id] = sheet(id, i + 1)));
  m.sheetOrder = [...ids];
  m.issueSets.set = {
    id: 'set', name: 'DA', purposeDefault: 'DA lodgement',
    documents: [newIssueDocument('d1', 'Plans', [{ kind: 'group', groupId: 'da' }])],
  };
  return m;
};
const prior = (ids: string[]) =>
  ({ id: 'i1', seq: 1, date: '2026-10-01', purpose: 'DA', revision: 'A', sheets: ids.map((sheetId) => ({ sheetId, revision: 'A' })) }) as unknown as Issue;
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const ticks = () => screen.getAllByRole('checkbox') as HTMLInputElement[];

describe('kept Review inputs hold only what the user edited', () => {
  it('an untouched purpose still follows the set default after another field was edited', () => {
    useStore.setState({ model: host(['s1', 's2']), issueLedger: 'ready', issues: [] });
    const a = render(<PublishDialog setId="set" />);
    fireEvent.change(field('Revision'), { target: { value: 'P1' } });
    a.unmount();
    const m = structuredClone(useStore.getState().model);
    m.issueSets.set.purposeDefault = 'Tender';
    useStore.setState({ model: m });
    render(<PublishDialog setId="set" />);
    expect(field('Revision').value).toBe('P1');
    expect(field('Purpose').value).toBe('Tender');
  });

  it('a sheet added to the set after Cancel starts ticked', () => {
    useStore.setState({ model: host(['s1', 's2']), issueLedger: 'ready', issues: [prior(['s1', 's2', 's3'])] });
    const a = render(<PublishDialog setId="set" />);
    fireEvent.click(ticks()[1]);
    a.unmount();
    useStore.setState({ model: host(['s1', 's2', 's3']) });
    render(<PublishDialog setId="set" />);
    expect(ticks().map((c) => c.checked)).toEqual([true, false, true]);
  });
});

describe('first-issue note', () => {
  it('names no revision while the Revision field is empty', () => {
    expect(firstIssueNote('')).toBe('First issue: every sheet is issued.');
    expect(firstIssueNote('P1')).toBe('First issue: every sheet is issued at revision P1.');
  });
});
