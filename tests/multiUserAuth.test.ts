/**
 * Multi-user step 1 (2026-11-08): sessions carry the account id and session
 * version, invites are one-time tokens stored as hashes, one permission table
 * decides what a role may do, sign-ins are throttled, and every account keeps
 * the private project named on it.
 */
import { describe, expect, it } from 'vitest';
import {
  generateInviteToken,
  hashToken,
  INVITE_TTL_MS,
  memberProjectDo,
  signSession,
  validUsername,
  verifySession,
} from '../worker/authLogic';
import {
  can,
  DEFAULT_PROJECT_DO_NAME,
  LOGIN_ADDRESS_FACTOR,
  LOGIN_MAX_FAILURES,
  loginKeys,
  memberCorrectionsError,
  memberNotesChangeError,
  LOGIN_WINDOW_MS,
  loginBlocked,
  noteLoginFailure,
  privateSaveDoName,
  unscopedSaveDoName,
} from '../worker/logic';

const SECRET = 'test-secret-0123456789';

describe('sessions', () => {
  it('carry the account id and session version, and still accept a cookie without them', async () => {
    const t = await signSession({ uid: 7, username: 'sam', ver: 3, exp: 2_000 }, SECRET);
    expect(await verifySession(t, SECRET, 1_000)).toEqual({ valid: true, payload: { uid: 7, username: 'sam', ver: 3, exp: 2_000 } });
    const legacy = await signSession({ username: 'alex', exp: 2_000 }, SECRET);
    const v = await verifySession(legacy, SECRET, 1_000);
    expect(v.valid).toBe(true);
    expect(v.payload?.uid).toBeUndefined();
    expect((await verifySession(t, 'other-secret', 1_000)).valid).toBe(false);
    expect((await verifySession(t, SECRET, 3_000)).valid).toBe(false);
  });
});

describe('invites', () => {
  it('are long random URL-safe tokens, kept only as a SHA-256 hash', async () => {
    const a = generateInviteToken();
    const b = generateInviteToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const h = await hashToken(a);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashToken(a)).toBe(h);
    expect(h).not.toContain(a);
    expect(INVITE_TTL_MS).toBe(7 * 24 * 3600 * 1000);
  });
});

describe('usernames and private projects', () => {
  it('accepts plain names and refuses spaces, symbols and odd lengths', () => {
    for (const ok of ['alex', 'Sam.Lee', 'a1', 'j_smith-2']) expect(validUsername(ok), ok).toBe(true);
    for (const bad of ['', 'a', ' sam', 'sam lee', 'sam@x', '.sam', 'x'.repeat(33), 'sam/../x']) expect(validUsername(bad), bad).toBe(false);
  });

  it('keeps the owner on its legacy project and gives members an id-based one', () => {
    expect(unscopedSaveDoName('Alex', null)).toBe('user:alex');
    expect(memberProjectDo(12)).toBe('member:12');
    expect(privateSaveDoName('member:12', null)).toBe('member:12');
    expect(privateSaveDoName('user:alex', 'demo')).toBe(DEFAULT_PROJECT_DO_NAME);
    expect(privateSaveDoName(null, null)).toBe(DEFAULT_PROJECT_DO_NAME);
  });
});

describe('permissions: one table', () => {
  it('lets members save privately and leave feedback, and nothing more', () => {
    expect(can('member', 'saveOwnProject')).toBe(true);
    expect(can('member', 'writeFeedback')).toBe(true);
    for (const p of ['publishDemo', 'writeScopedProject', 'manageAccounts', 'readScopedProject', 'readLedgers'] as const) {
      expect(can('member', p), p).toBe(false);
    }
  });

  it('lets the owner do everything, and nobody signed out do anything', () => {
    for (const p of ['saveOwnProject', 'writeFeedback', 'publishDemo', 'writeScopedProject', 'manageAccounts', 'replaceFeedback', 'useAgentTransport', 'readScopedProject', 'readLedgers'] as const) {
      expect(can('owner', p), p).toBe(true);
      expect(can(null, p), p).toBe(false);
      expect(can('admin', p), p).toBe(false);
    }
  });
});

describe('sign-in throttle', () => {
  it('blocks one name from one address after the limit, and frees it after the window', () => {
    let f: Record<string, number[]> = {};
    const keys = loginKeys('Sam', '1.2.3.4');
    for (let i = 0; i < LOGIN_MAX_FAILURES - 1; i++) f = noteLoginFailure(f, keys, 1_000 + i);
    expect(loginBlocked(f, keys, 2_000)).toBe(false);
    f = noteLoginFailure(f, keys, 2_000);
    expect(loginBlocked(f, keys, 2_001)).toBe(true);
    expect(loginBlocked(f, keys, 2_000 + LOGIN_WINDOW_MS)).toBe(false);
  });

  it('never lets failures from another address lock the real person out', () => {
    let f: Record<string, number[]> = {};
    for (let i = 0; i < 50; i++) f = noteLoginFailure(f, loginKeys('alex', `6.6.6.${i % 5}`), 1_000 + i);
    expect(loginBlocked(f, loginKeys('alex', '1.2.3.4'), 2_000)).toBe(false);
  });

  it('gives a shared address more room than one name, then blocks it', () => {
    let f: Record<string, number[]> = {};
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) f = noteLoginFailure(f, loginKeys(`name${i}`, '5.5.5.5'), 1_000 + i);
    expect(loginBlocked(f, loginKeys('fresh', '5.5.5.5'), 2_000)).toBe(false);
    for (let i = 0; i < LOGIN_MAX_FAILURES * LOGIN_ADDRESS_FACTOR; i++) f = noteLoginFailure(f, loginKeys(`x${i}`, '5.5.5.5'), 1_100 + i);
    expect(loginBlocked(f, loginKeys('fresh', '5.5.5.5'), 2_000)).toBe(true);
  });
});

describe('members add feedback, they do not rewrite it', () => {
  const thread = (id: string, msgs: [string, string][]) => ({
    id,
    kind: 'bug',
    status: 'open',
    createdAt: 't0',
    messages: msgs.map(([author, text], i) => ({ author, text, at: `t${i}` })),
  });
  const before = [thread('a', [['user', 'wall wobbles'], ['agent', 'fixed in 123']])];

  it('allows a reply, a new thread and a status change', () => {
    const after = [
      { ...thread('a', [['user', 'wall wobbles'], ['agent', 'fixed in 123'], ['user', 'still there']]), status: 'done' },
      thread('b', [['user', 'new idea']]),
    ];
    expect(memberNotesChangeError(before, after)).toBeNull();
  });

  it('refuses deleting a thread, editing an earlier message, or writing as the agent', () => {
    expect(memberNotesChangeError(before, [])).toMatch(/remove/);
    expect(memberNotesChangeError(before, [thread('a', [['user', 'edited'], ['agent', 'fixed in 123']])])).toMatch(/earlier/);
    expect(memberNotesChangeError(before, [thread('a', [['user', 'wall wobbles'], ['agent', 'fixed in 123'], ['agent', 'all good']])])).toMatch(/user only/);
    expect(memberNotesChangeError(before, [...before, thread('c', [['agent', 'fake']])])).toMatch(/user only/);
  });

  it('accepts a legacy flat note carried over as a thread', () => {
    expect(memberNotesChangeError([{ text: 'old note', done: false }], [thread('n1', [['user', 'old note']])])).toBeNull();
  });

  it('lets a member record corrections as themselves only', () => {
    expect(memberCorrectionsError([{ author: { name: 'sam', role: 'user' } }], 'sam')).toBeNull();
    expect(memberCorrectionsError([{ author: { name: 'sam', role: 'agent' } }], 'sam')).toMatch(/user or reviewer/);
    expect(memberCorrectionsError([{ author: { name: 'alex', role: 'user' } }], 'sam')).toMatch(/your own/);
  });

  it('keeps rewriting and the agent transport with the owner', () => {
    expect(can('member', 'replaceFeedback')).toBe(false);
    expect(can('member', 'useAgentTransport')).toBe(false);
    expect(can('owner', 'replaceFeedback')).toBe(true);
  });
});
