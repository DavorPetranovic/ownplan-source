// @vitest-environment jsdom
import './indexedDBStub'; // must load before @state/store
/**
 * G37 Corrections panel and marker tool: the filters, the resolution trail
 * as replies, a reply posted to the ledger, the marker tool's clicks opening
 * the new-correction form, and a sheet drawing its markers (paper y up,
 * page y down).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useStore } from '@state/store';
import { CorrectionsPanel, NewCorrectionForm } from '@ui/review/CorrectionsWindow';
import { SheetReviewMarks } from '@ui/review/SheetReviewMarks';
import type { CorrectionRecord } from '@core/review/types';

const INITIAL_STATE = useStore.getState();

const rec = (id: string, over: Partial<CorrectionRecord>): CorrectionRecord => ({
  id,
  at: '2026-11-21T01:00:00Z',
  author: { name: 'mira', role: 'reviewer' },
  projectId: '',
  anchor: {},
  kind: 'redline',
  content: id,
  ...over,
});

const LEDGER: CorrectionRecord[] = [
  rec('Door tag missing', { category: 'drafting', anchor: { sheetId: 'sh1', mark: { shape: 'point', pts: [[20, 30]] } } }),
  rec('Setback short', { category: 'compliance', at: '2026-11-21T02:00:00Z', anchor: { viewId: 'v1', mark: { shape: 'cloud', pts: [[0, 0], [10, 10]] } } }),
  rec('fix', {
    kind: 'text',
    at: '2026-11-21T03:00:00Z',
    author: { name: 'claude', role: 'agent' },
    resolves: ['Setback short'],
    content: 'Moved the wall 300 (commit 4f2a)',
  }),
  rec('Other project', { projectId: 'project:9', category: 'design' }),
];

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fetchMock);
  useStore.setState({ corrections: LEDGER, correctionsLedger: 'ready', username: 'mira', currentProject: null });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useStore.setState(INITIAL_STATE, true);
});

const rows = () => [...document.querySelectorAll('[data-testid^="correction-"]')].map((e) => e.getAttribute('data-testid')!.slice(11));

describe('Corrections panel', () => {
  it('lists this project open corrections by default and filters by status, category, where and text', () => {
    render(<CorrectionsPanel />);
    expect(rows()).toEqual(['Door tag missing']);
    expect(screen.getByRole('option', { name: 'Open (1)' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'resolved' } });
    expect(rows()).toEqual(['Setback short']);
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'all' } });
    expect(rows()).toEqual(['Setback short', 'Door tag missing']);
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'drafting' } });
    expect(rows()).toEqual(['Door tag missing']);
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'all' } });
    fireEvent.change(screen.getByLabelText('Where'), { target: { value: 'view' } });
    expect(rows()).toEqual(['Setback short']);
    fireEvent.change(screen.getByLabelText('Where'), { target: { value: 'all' } });
    fireEvent.change(screen.getByLabelText('Search corrections'), { target: { value: '4f2a' } });
    expect(rows()).toEqual(['Setback short']);
  });

  it('a row focuses its correction and shows the agent resolution as a reply', () => {
    render(<CorrectionsPanel />);
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'resolved' } });
    fireEvent.click(screen.getByTestId('correction-Setback short'));
    expect(useStore.getState().correctionFocus).toBe('Setback short');
    expect(screen.getByText('Resolved')).toBeTruthy();
    expect(screen.getByText('claude (agent)')).toBeTruthy();
    expect(screen.getByText('Moved the wall 300 (commit 4f2a)')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reopen' })).toBeTruthy();
  });

  it('Resolve appends a resolution record to the ledger and the thread moves to resolved', async () => {
    render(<CorrectionsPanel />);
    fireEvent.click(screen.getByTestId('correction-Door tag missing'));
    fireEvent.change(screen.getByLabelText('Reply'), { target: { value: 'Tag added' } });
    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
    await waitFor(() => expect(rows()).toEqual([]));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/corrections');
    const [posted] = JSON.parse(String(init.body)) as CorrectionRecord[];
    expect(posted).toMatchObject({ resolves: ['Door tag missing'], content: 'Tag added', author: { name: 'mira', role: 'reviewer' } });
  });
});

describe('marker tool', () => {
  it('an arrow takes two clicks on one surface, then the form records it', async () => {
    const st = useStore.getState();
    st.armReviewTool('arrow');
    st.reviewToolClick({ sheetId: 'sh1' }, [10, 10]);
    expect(useStore.getState().reviewDraft).toBeNull();
    // A click on another surface starts over there.
    st.reviewToolClick({ sheetId: 'sh2' }, [1, 1]);
    expect(useStore.getState().reviewTool?.surface).toEqual({ sheetId: 'sh2' });
    st.reviewToolClick({ sheetId: 'sh2' }, [5, 9]);
    expect(useStore.getState().reviewTool).toBeNull();
    expect(useStore.getState().reviewDraft?.anchor).toEqual({ sheetId: 'sh2', mark: { shape: 'arrow', pts: [[1, 1], [5, 9]] } });

    render(<NewCorrectionForm />);
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'coordination' } });
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'Clash with the duct' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    await waitFor(() => expect(useStore.getState().reviewDraft).toBeNull());
    const made = useStore.getState().corrections[0];
    expect(made).toMatchObject({ kind: 'redline', category: 'coordination', content: 'Clash with the duct', anchor: { sheetId: 'sh2' } });
    expect(useStore.getState().correctionFocus).toBe(made.id);
  });

  it('a refused write keeps the draft and says why', async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ ok: false, error: 'log in' }), { status: 401 }));
    useStore.setState({ reviewDraft: { anchor: { sheetId: 'sh1', mark: { shape: 'point', pts: [[0, 0]] } } } });
    expect(await useStore.getState().submitReviewDraft('design', 'x')).toBe(false);
    expect(useStore.getState().reviewDraft).not.toBeNull();
    expect(useStore.getState().notice).toMatch(/log in/);
  });

  it('a sheet draws its own markers, flipped to page y down', () => {
    render(
      <svg>
        <SheetReviewMarks sheetId="sh1" pageHeight={297} />
      </svg>,
    );
    const paths = document.querySelectorAll('path[data-correction="Door tag missing"]');
    expect(paths.length).toBeGreaterThan(0);
    // The point (20, 30) paper y up sits at y = 297 - 30 on the page.
    expect(paths[1].getAttribute('d')).toContain('267.00');
    expect(document.querySelector('path[data-correction="Setback short"]')).toBeNull();
  });
});
