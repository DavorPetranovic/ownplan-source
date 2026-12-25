// @vitest-environment jsdom
import './indexedDBStub'; // must load before @state/store
/**
 * The Requests window with other writers: a save names the list's version;
 * when someone saved first the window reads again and re-applies its change;
 * a save refused for good gives the typed text back and says why; a member is
 * not offered Delete or Edit.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useStore } from '@state/store';
import { DevNotesWindow } from '@ui/panels/DevNotesWindow';
import { newThread } from '@ui/panels/devNotesModel';
import { notesPut, NOTES_VERSION_HEADER, type DevNote } from '../../worker/notes';

const INITIAL_STATE = useStore.getState();
const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  globalThis.fetch = realFetch;
});

const T = '2026-12-11T00:00:00.000Z';
const json = (body: unknown, status: number, version: string) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', [NOTES_VERSION_HEADER]: version } });

/** A notes server run by the real write rule; `refuse` answers every PUT with that error instead. */
const server = (initial: DevNote[], opts: { member?: string; refuse?: { status: number; error: string } } = {}) => {
  const state = { body: JSON.stringify(initial), version: 1, puts: [] as { base: string | null; status: number }[] };
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    if (!init || init.method !== 'PUT') return json(JSON.parse(state.body), 200, String(state.version));
    const base = new Headers(init.headers).get('X-Base-Version');
    if (opts.refuse) {
      state.puts.push({ base, status: opts.refuse.status });
      return json({ ok: false, error: opts.refuse.error }, opts.refuse.status, String(state.version));
    }
    const res = notesPut(state.body, String(state.version), base, JSON.parse(String(init.body)) as unknown[], opts.member);
    state.puts.push({ base, status: res.ok ? 200 : res.status });
    if (!res.ok) return json({ ok: false, error: res.error }, res.status, String(state.version));
    state.body = res.body;
    state.version += 1;
    return json({ ok: true, version: String(state.version) }, 200, String(state.version));
  }) as typeof fetch;
  /** Another person saves behind the window's back. */
  const elsewhere = (note: DevNote) => {
    state.body = JSON.stringify([note, ...(JSON.parse(state.body) as DevNote[])]);
    state.version += 1;
  };
  return { state, elsewhere, ids: () => (JSON.parse(state.body) as DevNote[]).map((n) => n.id) };
};

const typeRequest = (text: string) => {
  const input = screen.getByPlaceholderText(/Ask the agent/);
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter' });
  return input as HTMLInputElement;
};

describe('saving a request beside other writers', () => {
  it('when someone filed first, the window reads again, re-applies and keeps both', async () => {
    const s = server([newThread('bug', 'first', T, 'a1', [], 'davor')], { member: 'mira' });
    useStore.setState({ loggedIn: true, canRequests: true, accountServer: true, username: 'mira', role: 'member' });
    render(<DevNotesWindow onClose={() => {}} />);
    await screen.findByText('first');

    s.elsewhere(newThread('feature', 'from someone else', T, 'b1', [], 'tom'));
    typeRequest('my request');

    await waitFor(() => expect(s.ids()).toHaveLength(3));
    expect(s.state.puts.map((p) => p.status)).toEqual([409, 200]);
    expect(s.ids().slice(1)).toEqual(['b1', 'a1']);
    // The list on screen is the server's: all three, nothing lost.
    expect(await screen.findByText('from someone else')).toBeTruthy();
    expect(screen.getByText('my request')).toBeTruthy();
    expect(document.querySelector('.devnote-status')?.textContent).not.toMatch(/Not saved/);
  });

  it('a save refused for good puts the text back in the field and shows the reason', async () => {
    const s = server([], { refuse: { status: 400, error: 'notes batch is 500001 bytes; limit is 500000' } });
    useStore.setState({ loggedIn: true, canRequests: true, accountServer: true, username: 'mira', role: 'member' });
    render(<DevNotesWindow onClose={() => {}} />);
    await waitFor(() => expect(screen.getByPlaceholderText(/Ask the agent/)).toHaveProperty('disabled', false));

    const input = typeRequest('a long request I do not want to retype');
    await waitFor(() => expect(document.querySelector('.devnote-status')?.textContent).toMatch(/Not saved: notes batch is 500001 bytes/));
    expect(input.value).toBe('a long request I do not want to retype');
    expect(s.state.puts).toHaveLength(1);
    expect(document.querySelectorAll('.devnote-thread')).toHaveLength(0);
  });

  it('a member is not offered Delete or Edit; the owner is', async () => {
    server([newThread('bug', 'first', T, 'a1', [], 'mira')]);
    useStore.setState({ loggedIn: true, canRequests: true, accountServer: true, username: 'mira', role: 'member' });
    render(<DevNotesWindow onClose={() => {}} />);
    fireEvent.click(await screen.findByText('first'));
    expect(document.querySelector('.devnote-del')).toBeNull();
    expect(document.querySelector('.devnote-msg-text')?.getAttribute('title')).toBeNull();
    cleanup();

    useStore.setState({ role: 'owner', username: 'davor' });
    render(<DevNotesWindow onClose={() => {}} />);
    fireEvent.click(await screen.findByText('first'));
    expect(document.querySelector('.devnote-del')).not.toBeNull();
    expect(document.querySelector('.devnote-msg-text')?.getAttribute('title')).toBe('Double-click to edit');
  });
});
