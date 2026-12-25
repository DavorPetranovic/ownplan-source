/**
 * Account window (Log in in the toolbar). Gates the online Save
 * (worker/index.ts): anyone can load/edit the shared scene, only a logged-in
 * Save is accepted server-side. States: no account yet (`needsSetup`, the
 * one-time owner form), an invite link opened (`inviteToken`, the join form),
 * logged out (login form), logged in (who you are, Log out, Change password,
 * and for the owner the People list: invite someone, sign out or disable a
 * member, revoke an unused invite). The session lives in a signed HttpOnly
 * cookie the server sets; the client keeps only the mirrored flags in the
 * auth slice.
 */
import { useCallback, useEffect, useState } from 'react';
import { useStore } from '@state/store';
import { FloatingPalette } from '../FloatingPalette';
import { openDemoOrSay } from '@state/demoUnread';
import { PHONE } from '@state/phone';
import { confirmLeave } from '@state/projects';
import { resetPartsBase } from '@state/saveParts';

/**
 * After a login the canvas still holds what was open while logged out (the
 * demo, maybe edited). Nothing is replaced: the Projects page opens to pick a
 * project, and Save on the demo makes it a new project of your own, so work
 * done before signing in is never lost or written over a project.
 */
const afterSignIn = (): void => {
  const s = useStore.getState();
  if (!s.currentProject) s.setCurrentProject({ kind: 'demo' });
  s.toggleProjects(true);
};

type Role = 'owner' | 'member';
type AuthReply = { ok: boolean; username?: string; role?: Role; requests?: boolean; error?: string };

/** POST JSON to an auth route; throws the server's reason on failure. */
const postJson = async <T extends { ok: boolean; error?: string }>(url: string, body: unknown): Promise<T> => {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let data: T;
  try {
    data = (await res.json()) as T;
  } catch {
    throw new Error(`HTTP ${res.status}`);
  }
  if (!res.ok || !data.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
};

const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', member: 'Member' };
const shortDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

const ErrorLine = ({ text }: { text: string }) =>
  text ? <p className="muted small" style={{ color: '#ff5a5a' }}>{text}</p> : null;

/**
 * Your own password; the server ends every other session of the account.
 * The fields are a form with the account's username in it: a browser that fills
 * a saved password puts the username in the nearest text field otherwise, which
 * was the Navigator's filter. They are in the page only while the section is open.
 */
const ChangePassword = ({ username }: { username: string }) => {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = !busy && !!current && next.length >= 8;
  const submit = async () => {
    setBusy(true);
    setError('');
    setMsg('');
    try {
      await postJson('/api/auth/password', { current, next });
      setCurrent('');
      setNext('');
      setMsg('Password changed. Other devices are signed out.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="account-section" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Change password</summary>
      {open && (
        <form
          className="account-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) void submit();
          }}
        >
          <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
          <label className="settings-field">
            <span>Current</span>
            <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          </label>
          <label className="settings-field">
            <span>New</span>
            <input
              type="password"
              autoComplete="new-password"
              value={next}
              onChange={(e) => setNext(e.target.value)}
            />
          </label>
          <ErrorLine text={error} />
          {msg && <p className="muted small">{msg}</p>}
          <button type="submit" className="tool-btn" disabled={!ready}>
            Change password
          </button>
        </form>
      )}
    </details>
  );
};

type Person = { id: number; username: string; role: Role; disabled: boolean; requests: boolean };
type PendingInvite = { id: number; expiresAt: number; requests: boolean };

/** The owner's People list: members, unused invites, and a new invite link. */
const People = ({ me }: { me: string }) => {
  const [users, setUsers] = useState<Person[]>([]);
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const [link, setLink] = useState<{ url: string; expiresAt: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Whether the next invite lets its member read and file Requests.
  const [inviteRequests, setInviteRequests] = useState(false);
  // Whether anyone may register without an invite.
  const [open, setOpen] = useState(true);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/people');
      const data = (await res.json()) as { ok: boolean; users?: Person[]; invites?: PendingInvite[]; registration?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setOpen(data.registration !== false);
      setUsers(data.users ?? []);
      setInvites(data.invites ?? []);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (run: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await run();
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const invite = () =>
    act(async () => {
      const data = await postJson<{ ok: boolean; link: string; expiresAt: number; error?: string }>('/api/auth/invites', { requests: inviteRequests });
      setLink({ url: data.link, expiresAt: data.expiresAt });
      setCopied(false);
    });
  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <details className="account-section" open>
      <summary>People</summary>
      {/* One row per person: name and role, the Requests tick, then the actions. */}
      <ul className="account-people">
        <li className="account-cols muted small" aria-hidden="true">
          <span />
          <span>Requests</span>
          <span />
        </li>
        {users.map((u) => {
          const fixed = u.role === 'owner' || u.username === me;
          return (
            <li key={u.id} className={u.disabled ? 'disabled' : undefined}>
              <span className="account-name">
                {u.username}
                <span className="account-role">{u.disabled ? 'Disabled' : ROLE_LABEL[u.role] ?? u.role}</span>
              </span>
              <input
                type="checkbox"
                aria-label={`Requests for ${u.username}`}
                title={fixed ? 'The owner always has Requests' : 'May read and file Requests'}
                checked={u.requests}
                disabled={busy || fixed}
                onChange={() => act(() => postJson('/api/auth/accounts', { id: u.id, action: 'grants', requests: !u.requests }))}
              />
              <span className="account-actions">
                {!fixed && !u.disabled && (
                  <button className="tool-btn" disabled={busy} title="End every session of this account"
                    onClick={() => act(() => postJson('/api/auth/accounts', { id: u.id, action: 'signout' }))}>
                    Sign out
                  </button>
                )}
                {!fixed && (
                  <button className="tool-btn" disabled={busy}
                    onClick={() => act(() => postJson('/api/auth/accounts', { id: u.id, action: u.disabled ? 'enable' : 'disable' }))}>
                    {u.disabled ? 'Enable' : 'Disable'}
                  </button>
                )}
              </span>
            </li>
          );
        })}
        {invites.map((i) => (
          <li key={`i${i.id}`}>
            <span className="account-name muted">Invite, expires {shortDate(i.expiresAt)}</span>
            <input type="checkbox" aria-label="Invite carries Requests" title="This invite carries Requests" checked={i.requests} disabled readOnly />
            <span className="account-actions">
              <button className="tool-btn" disabled={busy}
                onClick={() => act(() => postJson('/api/auth/invites/revoke', { id: i.id }))}>
                Revoke
              </button>
            </span>
          </li>
        ))}
      </ul>
      <div className="account-new">
        <label className="account-grant" title="Anyone can create an account. Requests stays off until you tick it for a person.">
          <input
            type="checkbox"
            checked={open}
            disabled={busy}
            onChange={() => act(() => postJson('/api/auth/registration', { open: !open }))}
          />
          Anyone can register
        </label>
        {link ? (
          <div className="account-invite">
            <input readOnly value={link.url} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} />
            <button className="tool-btn" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
            <p className="muted small">One use, expires {shortDate(link.expiresAt)}. They choose their own name and password.</p>
          </div>
        ) : (
          <div className="account-invite-new">
            <button className="tool-btn" onClick={invite} disabled={busy}>Invite someone</button>
            <label className="account-grant" title="The new member may read and file Requests">
              <input type="checkbox" checked={inviteRequests} onChange={(e) => setInviteRequests(e.target.checked)} />
              with Requests
            </label>
          </div>
        )}
      </div>
      <ErrorLine text={error} />
    </details>
  );
};

export const LoginWindow = ({ onClose }: { onClose: () => void }) => {
  const loggedIn = useStore((s) => s.loggedIn);
  const username = useStore((s) => s.username);
  const role = useStore((s) => s.role);
  const needsSetup = useStore((s) => s.needsSetup);
  const inviteToken = useStore((s) => s.inviteToken);
  const setAuth = useStore((s) => s.setAuth);
  const openRegistration = useStore((s) => s.openRegistration);
  // Signed out with registration open: the form creates an account instead of logging in.
  const [wantsAccount, setWantsAccount] = useState(false);

  const [user, setUser] = useState('');
  const [pass, setPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const joining = !loggedIn && !!inviteToken && !needsSetup;
  const canRegister = !loggedIn && !needsSetup && !joining && openRegistration;
  const registering = canRegister && wantsAccount;
  const creating = needsSetup || joining || registering; // forms that set a new password

  const submit = async () => {
    if (creating && pass !== confirmPass) {
      setError('Passwords do not match');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const data = joining
        ? await postJson<AuthReply>('/api/auth/accept-invite', { token: inviteToken, username: user, password: pass })
        : await postJson<AuthReply>(needsSetup ? '/api/auth/setup' : registering ? '/api/auth/register' : '/api/auth/login', { username: user, password: pass });
      setAuth({ loggedIn: true, username: data.username ?? user, role: data.role ?? null, requests: data.requests, needsSetup: false, inviteToken: null });
      onClose();
      afterSignIn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Log out here only, or end every session of the account (other devices too).
  const logout = async (everywhere = false) => {
    if (everywhere && !window.confirm('Sign out on every device, this one included?')) return;
    // Signing out returns the canvas to the demo: ask before dropping unsaved work.
    // Nothing is changed on a phone.
    if (!PHONE && !confirmLeave('Log out')) return;
    setBusy(true);
    try {
      await fetch(everywhere ? '/api/auth/signout-everywhere' : '/api/auth/logout', { method: 'POST' });
    } finally {
      setAuth({ loggedIn: false, username: null, needsSetup: false, inviteToken: null });
      resetPartsBase();
      setBusy(false);
      onClose();
      // Signed out, the canvas shows the demo again, not the account's project.
      void openDemoOrSay();
    }
  };

  const title = loggedIn ? 'Account' : needsSetup ? 'Create owner account' : joining ? 'Join Ownplan' : registering ? 'Create account' : 'Log in';
  const height = loggedIn ? (role === 'owner' ? 420 : 200) : creating ? 300 : 240;

  return (
    <FloatingPalette
      title={title}
      storageKey="cadd.loginWindow.rect"
      defaultRect={{ x: 360, y: 140, w: loggedIn && role === 'owner' ? 380 : 300, h: height }}
      minW={300}
      onClose={onClose}
    >
      {loggedIn ? (
        <>
          <div className="account-head">
            <strong className="account-name">
              {username}
              {role && <span className="account-role">{ROLE_LABEL[role]}</span>}
            </strong>
            <span className="account-actions">
              <button className="tool-btn" onClick={() => logout()} disabled={busy}>
                Log out
              </button>
              <button className="tool-btn" onClick={() => logout(true)} disabled={busy} title="End every session of this account">
                Sign out everywhere
              </button>
            </span>
          </div>
          <ChangePassword username={username ?? ''} />
          {role === 'owner' && username && <People me={username} />}
        </>
      ) : (
        <>
          {needsSetup && (
            <p className="muted small">
              No owner account exists yet — this one-time form creates the account that can Save online. Anyone can
              still load and edit the scene without logging in.
            </p>
          )}
          {registering && <p className="muted small">Your saves go to your own private project.</p>}
          {joining && (
            <p className="muted small">
              You were invited to Ownplan. Choose a username and password; your saves go to your own private
              project.
            </p>
          )}
          <label className="settings-field">
            <span>Username</span>
            <input
              type="text"
              autoComplete="username"
              value={user}
              onChange={(e) => setUser(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && submit()}
            />
          </label>
          <label className="settings-field">
            <span>Password</span>
            <input
              type="password"
              autoComplete={creating ? 'new-password' : 'current-password'}
              value={pass}
              onChange={(e) => setPass(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !creating && submit()}
            />
          </label>
          {creating && (
            <label className="settings-field">
              <span>Confirm password</span>
              <input
                type="password"
                autoComplete="new-password"
                value={confirmPass}
                onChange={(e) => setConfirmPass(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && submit()}
              />
            </label>
          )}
          <ErrorLine text={error} />
          <button className="tool-btn" onClick={submit} disabled={busy || !user || !pass}>
            {needsSetup || registering ? 'Create account' : joining ? 'Join' : 'Log in'}
          </button>
          {canRegister && (
            <button className="tool-btn" onClick={() => { setWantsAccount(!wantsAccount); setError(''); }}>
              {wantsAccount ? 'I already have an account' : 'Create an account'}
            </button>
          )}
          {joining && (
            <button className="tool-btn" onClick={() => setAuth({ loggedIn: false, username: null, needsSetup: false, inviteToken: null })}>
              I already have an account
            </button>
          )}
        </>
      )}
    </FloatingPalette>
  );
};
