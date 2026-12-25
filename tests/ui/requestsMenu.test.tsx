// @vitest-environment jsdom
import './indexedDBStub'; // must load before @state/store
/**
 * Requests (Dev Note 8a02fcda): its own menu-bar item after Help, offered to a
 * signed-in account only, and each message signed with its author's username.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useStore } from '@state/store';
import { MenuBar } from '@ui/MenuBar';
import { commandsInMenu } from '@ui/commands';
import { addReply, messageByline, newThread, normalizeNote, requestsVisible, signedInVisible } from '@ui/panels/devNotesModel';
import { memberNotesChangeError } from '../../worker/logic';
import { DevNotesWindow } from '@ui/panels/DevNotesWindow';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('Requests on the menu bar', () => {
  it('is offered to a signed-in account only (and in a dev build with no account server)', () => {
    expect(requestsVisible({ loggedIn: false, canRequests: false, accountServer: true }, false)).toBe(false);
    expect(requestsVisible({ loggedIn: true, canRequests: true, accountServer: true }, false)).toBe(true);
    // Signed in, but the owner has not granted Requests to this person.
    expect(requestsVisible({ loggedIn: true, canRequests: false, accountServer: true }, false)).toBe(false);
    expect(requestsVisible({ loggedIn: false, canRequests: false, accountServer: false }, true)).toBe(true);
    expect(requestsVisible({ loggedIn: false, canRequests: false, accountServer: true }, true)).toBe(false);
    // Corrections and the AI Assistant stay with every signed-in account.
    expect(signedInVisible({ loggedIn: true, accountServer: true }, false)).toBe(true);
    expect(signedInVisible({ loggedIn: false, accountServer: true }, false)).toBe(false);
  });

  it('sits after Help, opens the window, and is gone when signed out', () => {
    useStore.setState({ loggedIn: true, canRequests: true, accountServer: true, username: 'alex' });
    render(<MenuBar />);
    const titles = [...document.querySelectorAll('.menu-title')].map((b) => b.textContent);
    expect(titles.slice(-2)).toEqual(['Help', 'Requests']);
    fireEvent.click(screen.getByText('Requests'));
    expect(useStore.getState().resourceWindows.devNotes).toBe(true);
    cleanup();

    useStore.setState({ loggedIn: false, accountServer: true, username: null });
    render(<MenuBar />);
    expect(screen.queryByText('Requests')).toBeNull();
  });

  it('is no longer an entry of the Window menu', () => {
    expect(commandsInMenu('window').some((c) => c.id === 'window.devNotes')).toBe(false);
  });
});

describe('message attribution', () => {
  it('a new thread and a reply carry the username; it survives a round trip', () => {
    const t = addReply(newThread('bug', 'wall wobbles', '2026-11-15T00:00:00Z', 'n1', [], 'alex'), 'user', 'still', '2026-11-15T01:00:00Z', [], 'mira');
    expect(t.messages.map((m) => m.by)).toEqual(['alex', 'mira']);
    const back = normalizeNote(JSON.parse(JSON.stringify(t)))!;
    expect(back.messages.map((m) => messageByline(m, 'mira'))).toEqual(['alex', 'you']);
    expect(back.messages.map((m) => messageByline(m, 'alex'))).toEqual(['you', 'mira']);
    expect(back.messages.map((m) => messageByline(m, null))).toEqual(['alex', 'mira']);
  });

  it('an unsigned message is "you" only where nobody signs in (a dev build)', () => {
    const t = addReply(newThread('note', 'old', '2026-11-01T00:00:00Z', 'n2'), 'agent', 'done', '2026-11-02T00:00:00Z');
    expect(t.messages[0]).not.toHaveProperty('by');
    expect(t.messages.map((m) => messageByline(m, null))).toEqual(['you', 'agent']);
    // Signed in, an older unsigned message is not the reader's.
    expect(t.messages.map((m) => messageByline(m, 'mira'))).toEqual(['user', 'agent']);
  });

  it('a member may only add messages signed with their own username', () => {
    const before = [newThread('bug', 'a', '2026-11-15T00:00:00Z', 'n1', [], 'alex')];
    const signed = [addReply(before[0], 'user', 'me too', '2026-11-15T02:00:00Z', [], 'mira')];
    expect(memberNotesChangeError(before, signed, 'mira')).toBeNull();
    expect(memberNotesChangeError(before, signed, 'someone')).toMatch(/your own username/);
    const unsigned = [addReply(before[0], 'user', 'me too', '2026-11-15T02:00:00Z')];
    expect(memberNotesChangeError(before, unsigned, 'mira')).toMatch(/your own username/);
    expect(memberNotesChangeError(before, [...before, newThread('note', 'x', '2026-11-15T03:00:00Z', 'n9', [], 'other')], 'mira')).toMatch(/your own username/);
    // Without a username (the pure rule, as before) nothing is checked.
    expect(memberNotesChangeError(before, unsigned)).toBeNull();
  });

  it('each message header in the window reads "name · time", a space on both sides of the dot', async () => {
    const thread = addReply(newThread('bug', 'wall wobbles', '2026-11-15T00:00:00Z', 'n1', [], 'alex'), 'user', 'still', '2026-11-15T01:00:00Z', [], 'mira');
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify([thread]), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
    try {
      useStore.setState({ loggedIn: true, accountServer: true, username: 'mira' });
      render(<DevNotesWindow onClose={() => {}} />);
      fireEvent.click(await screen.findByText('wall wobbles'));
      const metas = [...document.querySelectorAll('.devnote-msg-meta')].map((e) => e.textContent ?? '');
      expect(metas).toHaveLength(2);
      expect(metas[0]).toMatch(/^alex · \S/);
      expect(metas[1]).toMatch(/^you · \S/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
