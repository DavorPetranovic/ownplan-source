import { describe, it, expect } from 'vitest';
import {
  generateSalt,
  hashPassword,
  verifyPassword,
  signSession,
  verifySession,
  parseCookie,
  buildSessionCookie,
  buildClearSessionCookie,
  SESSION_COOKIE_NAME,
} from '../worker/authLogic';

describe('password hashing', () => {
  it('verifies a password against its own hash', async () => {
    const salt = generateSalt();
    const hash = await hashPassword('correct horse battery staple', salt);
    expect(await verifyPassword('correct horse battery staple', salt, hash)).toBe(true);
  });

  it('rejects a wrong password', async () => {
    const salt = generateSalt();
    const hash = await hashPassword('correct horse battery staple', salt);
    expect(await verifyPassword('wrong password', salt, hash)).toBe(false);
  });

  it('the same password hashes differently under different salts', async () => {
    const a = await hashPassword('same-password', generateSalt());
    const b = await hashPassword('same-password', generateSalt());
    expect(a).not.toBe(b);
  });

  it('generateSalt never repeats trivially', () => {
    expect(generateSalt()).not.toBe(generateSalt());
  });
});

describe('signSession / verifySession', () => {
  const secret = 'test-secret';

  it('verifies a freshly signed, unexpired session', async () => {
    const now = 1_000_000;
    const token = await signSession({ username: 'alex', exp: now + 1000 }, secret);
    const result = await verifySession(token, secret, now);
    expect(result.valid).toBe(true);
    expect(result.payload?.username).toBe('alex');
  });

  it('rejects an expired session', async () => {
    const now = 1_000_000;
    const token = await signSession({ username: 'alex', exp: now - 1 }, secret);
    expect((await verifySession(token, secret, now)).valid).toBe(false);
  });

  it('rejects a token signed with a different secret', async () => {
    const now = 1_000_000;
    const token = await signSession({ username: 'alex', exp: now + 1000 }, 'other-secret');
    expect((await verifySession(token, secret, now)).valid).toBe(false);
  });

  it('rejects a tampered payload (signature no longer matches)', async () => {
    const now = 1_000_000;
    const token = await signSession({ username: 'alex', exp: now + 1000 }, secret);
    const [payloadB64, sigB64] = token.split('.');
    const tampered = `${payloadB64}extra.${sigB64}`;
    expect((await verifySession(tampered, secret, now)).valid).toBe(false);
  });

  it('rejects garbage input', async () => {
    expect((await verifySession('not-a-real-token', secret, 0)).valid).toBe(false);
    expect((await verifySession('', secret, 0)).valid).toBe(false);
  });
});

describe('parseCookie', () => {
  it('reads a named cookie out of a Cookie header', () => {
    expect(parseCookie('a=1; session=tok123; b=2', 'session')).toBe('tok123');
  });

  it('returns null when the cookie is absent or the header is missing', () => {
    expect(parseCookie('a=1; b=2', 'session')).toBeNull();
    expect(parseCookie(null, 'session')).toBeNull();
    expect(parseCookie(undefined, 'session')).toBeNull();
  });
});

describe('buildSessionCookie / buildClearSessionCookie', () => {
  it('sets HttpOnly/Secure/SameSite with the given token', () => {
    const cookie = buildSessionCookie('tok123', 60);
    expect(cookie).toContain(`${SESSION_COOKIE_NAME}=tok123`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('Max-Age=60');
  });

  it('clears the cookie with Max-Age=0', () => {
    expect(buildClearSessionCookie()).toContain('Max-Age=0');
  });
});
