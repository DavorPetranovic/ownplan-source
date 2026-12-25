// @vitest-environment jsdom
/**
 * Account window (multi-user step 1): an invite link opens the join form; a
 * member sees Change password only; the owner also sees People with invite,
 * sign out and disable; owner-only commands follow the role.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { LoginWindow } from '@ui/panels/LoginWindow';
import { getCommand } from '@ui/commands';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useStore.setState(INITIAL_STATE, true);
});

const reply = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

describe('the Account window', () => {
  it('opens the join form for an invite link and posts the token with the chosen name', async () => {
    const fetchMock = vi.fn((url: string) =>
      url === '/api/auth/accept-invite' ? reply({ ok: true, username: 'kim', role: 'member' }) : reply({}, 404),
    );
    vi.stubGlobal('fetch', fetchMock);
    useStore.setState({ inviteToken: 'tok-123', loggedIn: false, needsSetup: false });
    render(<LoginWindow onClose={() => {}} />);
    expect(screen.getByText('Join Ownplan')).toBeInTheDocument();
    const [name, pass, confirm] = Array.from(document.querySelectorAll('input')) as HTMLInputElement[];
    fireEvent.change(name, { target: { value: 'kim' } });
    fireEvent.change(pass, { target: { value: 'kim-pass-1234' } });
    fireEvent.change(confirm, { target: { value: 'kim-pass-1234' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    });
    const call = fetchMock.mock.calls.find(([u]) => u === '/api/auth/accept-invite')!;
    expect(JSON.parse((call as unknown as [string, RequestInit])[1].body as string)).toEqual({
      token: 'tok-123',
      username: 'kim',
      password: 'kim-pass-1234',
    });
    const s = useStore.getState();
    expect([s.loggedIn, s.username, s.role, s.inviteToken]).toEqual([true, 'kim', 'member', null]);
  });

  it('offers Create an account while registration is open, and posts to register', async () => {
    const fetchMock = vi.fn((url: string) =>
      url === '/api/auth/register' ? reply({ ok: true, username: 'tom', role: 'member', requests: false }) : reply({}, 404),
    );
    vi.stubGlobal('fetch', fetchMock);
    useStore.setState({ loggedIn: false, needsSetup: false, openRegistration: true });
    render(<LoginWindow onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create an account' }));
    const [name, pass, confirm] = Array.from(document.querySelectorAll('input')) as HTMLInputElement[];
    fireEvent.change(name, { target: { value: 'tom' } });
    fireEvent.change(pass, { target: { value: 'tom-pass-1234' } });
    fireEvent.change(confirm, { target: { value: 'tom-pass-1234' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    });
    expect(fetchMock.mock.calls.some(([u]) => u === '/api/auth/register')).toBe(true);
    const s = useStore.getState();
    expect([s.loggedIn, s.username, s.role, s.canRequests]).toEqual([true, 'tom', 'member', false]);
  });

  it('shows no Create an account while registration is closed', () => {
    useStore.setState({ loggedIn: false, needsSetup: false, openRegistration: false });
    render(<LoginWindow onClose={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Create an account' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Log in' })).toBeInTheDocument();
  });

  it('refuses mismatched passwords before sending anything', async () => {
    const fetchMock = vi.fn(() => reply({}));
    vi.stubGlobal('fetch', fetchMock);
    useStore.setState({ inviteToken: 'tok-123', loggedIn: false, needsSetup: false });
    render(<LoginWindow onClose={() => {}} />);
    const [name, pass, confirm] = Array.from(document.querySelectorAll('input')) as HTMLInputElement[];
    fireEvent.change(name, { target: { value: 'kim' } });
    fireEvent.change(pass, { target: { value: 'kim-pass-1234' } });
    fireEvent.change(confirm, { target: { value: 'different-1' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    });
    expect(screen.getByText('Passwords do not match')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows a member Change password and no People list', () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({})));
    useStore.setState({ loggedIn: true, username: 'kim', role: 'member' });
    render(<LoginWindow onClose={() => {}} />);
    expect(document.querySelector('.account-section > summary')?.textContent).toBe('Change password');
    expect(screen.getByRole('button', { name: 'Sign out everywhere' })).toBeInTheDocument();
    expect(screen.queryByText('People')).toBeNull();
    expect(screen.queryByText('Invite someone')).toBeNull();
  });

  it('Change password holds its own username, and no password field is on the page until it opens', async () => {
    // A browser that fills a saved password puts the username in the nearest text field otherwise (request d7b17ad6).
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) => reply({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    useStore.setState({ loggedIn: true, username: 'kim', role: 'member' });
    render(<LoginWindow onClose={() => {}} />);
    expect(document.querySelector('input[type="password"]')).toBeNull();
    const details = document.querySelector<HTMLDetailsElement>('details.account-section')!;
    await act(async () => {
      details.open = true;
      fireEvent(details, new Event('toggle'));
    });
    const [current, next] = Array.from(details.querySelectorAll<HTMLInputElement>('input[type="password"]'));
    const name = details.querySelector<HTMLInputElement>('input[autocomplete="username"]')!;
    expect(name.value).toBe('kim');
    expect(name.hidden).toBe(true);
    expect(current.form).toBe(name.form);
    const sent = () => fetchMock.mock.calls.filter(([u]) => u === '/api/auth/password');
    fireEvent.change(current, { target: { value: 'old-pass-1' } });
    fireEvent.change(next, { target: { value: 'short' } });
    fireEvent.submit(current.form!);
    expect(sent()).toHaveLength(0);
    fireEvent.change(next, { target: { value: 'new-pass-1234' } });
    await act(async () => {
      fireEvent.submit(current.form!);
    });
    expect(JSON.parse(String(sent()[0][1]!.body))).toEqual({ current: 'old-pass-1', next: 'new-pass-1234' });
  });

  it('logging out drops a left-over invite token, so Log in never turns into Join', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({ ok: true })));
    useStore.setState({ loggedIn: true, username: 'alex', role: 'owner', inviteToken: 'stale' });
    render(<LoginWindow onClose={() => {}} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Log out' }));
    });
    expect(useStore.getState().inviteToken).toBeNull();
    expect(useStore.getState().loggedIn).toBe(false);
  });

  it('shows the owner People with actions on members only, and makes an invite link', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url === '/api/auth/people') {
        return reply({
          ok: true,
          users: [
            { id: 1, username: 'alex', role: 'owner', disabled: false },
            { id: 2, username: 'sam', role: 'member', disabled: false },
          ],
          invites: [],
        });
      }
      if (url === '/api/auth/invites') return reply({ ok: true, link: 'https://x.test/?invite=abc', expiresAt: Date.UTC(2026, 10, 15) });
      return reply({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
    useStore.setState({ loggedIn: true, username: 'alex', role: 'owner' });
    render(<LoginWindow onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('sam')).toBeInTheDocument());
    // One Disable and one Sign out: for the member, none for the owner.
    expect(screen.getAllByRole('button', { name: 'Disable' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Sign out' })).toHaveLength(1);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Invite someone' }));
    });
    await waitFor(() => expect((screen.getByLabelText('Invite link') as HTMLInputElement).value).toBe('https://x.test/?invite=abc'));
  });
});

describe('owner-only commands follow the role', () => {
  it('Publish as Public Demo is enabled for the owner only', () => {
    const cmd = getCommand('file.publishDemo')!;
    expect(cmd.enabled?.({ ...useStore.getState(), loggedIn: true, role: 'owner' })).toBe(true);
    expect(cmd.enabled?.({ ...useStore.getState(), loggedIn: true, role: 'member' })).toBe(false);
    expect(cmd.enabled?.({ ...useStore.getState(), loggedIn: false, role: null })).toBe(false);
  });

  it('signing out clears the role', () => {
    useStore.getState().setAuth({ loggedIn: true, username: 'alex', role: 'owner', needsSetup: false });
    useStore.getState().setAuth({ loggedIn: false, username: null, needsSetup: false });
    expect(useStore.getState().role).toBeNull();
  });
});
