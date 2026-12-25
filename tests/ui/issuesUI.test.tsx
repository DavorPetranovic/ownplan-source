// @vitest-environment jsdom
/**
 * Issues against the real store and UI (doc workspace S9): `+ Issue set` in
 * the Issues tab makes a set and opens its editor in a tile; the editor
 * previews the file names live with their length; Publish walks Review >
 * Render > Check > Record, records the issue with the save version and
 * hands over the files; History lists it and opens it in the viewer, which
 * draws the sheet from the frozen snapshot.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { DocNavigator } from '@ui/navigator/DocNavigator';
import { IssueSetEditor } from '@ui/issues/IssueSetEditor';
import { IssueViewer } from '@ui/issues/IssueViewer';
import { PublishDialog } from '@ui/issues/PublishDialog';
import type { Issue } from '@core/index';

const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
const s = () => useStore.getState();

/** An in-memory ledger and save endpoint behind `fetch`. */
const fakeServer = () => {
  const ledger: Issue[] = [];
  const blobs = new Map<string, Uint8Array>();
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (url === '/api/save') return json({ ok: true, version: 7 });
    if (url.startsWith('/api/issues/files/')) {
      const id = url.slice('/api/issues/files/'.length);
      if (method === 'PUT') {
        blobs.set(id, new Uint8Array(init!.body as Uint8Array));
        return json({ ok: true });
      }
      const b = blobs.get(id);
      return b ? new Response(b as unknown as BodyInit, { status: 200 }) : json({ ok: false }, 404);
    }
    if (url === '/api/issues' && method === 'GET') return json(ledger);
    if (url === '/api/issues' && method === 'POST') {
      ledger.push(JSON.parse(String(init!.body)) as Issue);
      return json({ ok: true });
    }
    return json({ ok: false }, 404);
  });
  return { ledger, blobs };
};

beforeEach(() => {
  useDisplayPrefs.setState({ navTab: 'issues', navOpen: {} });
  // jsdom has no object URLs; the viewer and the downloads only need a string.
  URL.createObjectURL = vi.fn(() => 'blob:fake');
  URL.revokeObjectURL = vi.fn();
  HTMLAnchorElement.prototype.click = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

/** A sheet group with one numbered sheet. */
const seed = () => {
  const g = s().addSheetGroup('DA', { numberPrefix: 'DA-' })!;
  const sheet = s().addSheet('A3', 'Site plan', { groupId: g });
  s().setSheetNumber(sheet, 'DA-101');
  return { g, sheet };
};

describe('Issues', () => {
  it('+ Issue set creates a set listing the sheet group and opens its editor in a tile', async () => {
    const { g } = seed();
    render(<DocNavigator />);
    await userEvent.click(screen.getByTitle('New issue set'));
    const id = Object.keys(s().model.issueSets)[0];
    expect(s().model.issueSets[id].documents[0].entries).toContainEqual({ kind: 'group', groupId: g });
    const f = s().tiles.tiles[s().tiles.focusedTileId];
    expect(f.item).toEqual({ kind: 'issueSet', refId: id });
  });

  it('the editor previews each file name with its length', () => {
    seed();
    const id = s().addIssueSet('DA')!;
    render(<IssueSetEditor setId={id} />);
    expect(screen.getByText('DA - Drawings - Rev A.pdf')).toBeInTheDocument();
    expect(screen.getByText('25 / 150')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Format'), { target: { value: 'svg' } });
    expect(s().model.issueSets[id].documents[0].format).toBe('svg');
    expect(screen.getByText('DA - Drawings - Rev A.svg')).toBeInTheDocument();
  });

  it('Publish records the issue with its save version; History opens it as issued', async () => {
    const server = fakeServer();
    // The app reads the ledger at startup; Publish needs it.
    await s().loadIssues();
    const { sheet } = seed();
    const id = s().addIssueSet('DA')!;
    s().openPublish(id);
    render(<PublishDialog setId={id} />);
    await userEvent.click(screen.getByRole('button', { name: 'Publish' }));
    const record = await screen.findByRole('button', { name: 'Record issue A: cannot be edited after' });
    await userEvent.click(record);
    await screen.findByRole('button', { name: 'Open issue' });
    expect(server.ledger).toHaveLength(1);
    const issue = server.ledger[0];
    expect(issue).toMatchObject({ seq: 1, revision: 'A', saveVersion: 7, purpose: 'DA lodgement' });
    expect(issue.sheets.map((e) => [e.sheetId, e.revision])).toEqual([[sheet, 'A']]);
    expect(server.blobs.has(issue.snapshot.blobId)).toBe(true);
    expect(s().issues.map((i) => i.id)).toEqual([issue.id]);
    // Nothing about the issue is on the undo stack: the last step is still the set.
    const past = s().history.past.length;
    await userEvent.click(screen.getByRole('button', { name: 'Open issue' }));
    expect(s().history.past.length).toBe(past);
    expect(s().publishSetId).toBeNull();
    expect(s().tiles.tiles[s().tiles.focusedTileId].item).toEqual({ kind: 'issue', refId: issue.id });

    cleanup();
    render(<IssueViewer issueId={issue.id} />);
    expect(screen.getByText('DA lodgement')).toBeInTheDocument();
    expect(screen.getByText('Rev A')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByAltText('DA-101 Site plan, as issued')).toBeInTheDocument());
  });

  it('Publish stays off while a check fails, and says why', async () => {
    seed();
    const id = s().addIssueSet('DA')!;
    s().updateIssueDocument(id, s().model.issueSets[id].documents[0].id, { fileNameTemplate: '{{Nope}}' });
    render(<PublishDialog setId={id} />);
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
    expect(screen.getByText(/\{\{Nope\}\} in the file name has no value/)).toBeInTheDocument();
  });

  it('Publish stays off where the server keeps no issue ledger, before anything is saved', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    });
    await s().loadIssues();
    expect(s().issueLedger).toBe('unavailable');
    seed();
    const id = s().addIssueSet('DA')!;
    render(<PublishDialog setId={id} />);
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
    expect(screen.getByText('Issues cannot be recorded on this server.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Publish' }));
    expect(calls).not.toContain('/api/save');
  });
});
