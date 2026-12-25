/**
 * Auth primitives for the single-owner login that replaces the write-token
 * stopgap (see worker/index.ts and worker/logic.ts:checkWriteToken, removed
 * alongside this). Pure, runtime-free functions — testable without the
 * Workers runtime, since both Workers and Vitest/jsdom expose the same Web
 * Crypto API these rely on.
 *
 * Session is a stateless signed cookie (HMAC-SHA256 over a JSON payload
 * carrying the username + an expiry), not a server-side session store — one
 * secret (`AUTH_SECRET`, a Worker secret) verifies it on every request.
 */

const PBKDF2_ITERATIONS = 100_000;
const HASH_BITS = 256;
const SALT_BYTES = 16;

export const SESSION_COOKIE_NAME = 'session';
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const toHex = (buf: ArrayBuffer): string =>
  Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

const fromHex = (hex: string): Uint8Array => {
  const bytes = hex.match(/.{1,2}/g) ?? [];
  return new Uint8Array(bytes.map((b) => parseInt(b, 16)));
};

const base64UrlEncode = (bytes: Uint8Array): string => {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const base64UrlDecode = (b64url: string): Uint8Array => {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const withPad = padded.padEnd(padded.length + ((4 - (padded.length % 4)) % 4), '=');
  const binary = atob(withPad);
  return new Uint8Array([...binary].map((c) => c.charCodeAt(0)));
};

// --- password hashing (PBKDF2-SHA256) ---------------------------------------

export const generateSalt = (): string => toHex(crypto.getRandomValues(new Uint8Array(SALT_BYTES)).buffer);

export const hashPassword = async (password: string, salt: string): Promise<string> => {
  const keyMaterial = await crypto.subtle.importKey('raw', textEncoder.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: fromHex(salt) as BufferSource, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    keyMaterial,
    HASH_BITS,
  );
  return toHex(bits);
};

/** Constant-time-ish compare (avoids a trivial short-circuit timing tell on hash mismatch). */
export const timingSafeEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

// --- agent bearer token ------------------------------------------------------
//
// Headless writers (the Dev-Notes curl protocol, the reproduction-loop agents)
// can't hold a session cookie. They authenticate with `Authorization: Bearer
// <AGENT_TOKEN>` instead — a dedicated Worker secret, deliberately separate
// from AUTH_SECRET (which signs sessions and must never travel in a request).

/** Extract the token from an `Authorization: Bearer …` header, else null. */
export const bearerToken = (authorizationHeader: string | null | undefined): string | null => {
  const m = authorizationHeader?.match(/^Bearer\s+(\S+)$/i);
  return m ? m[1] : null;
};

/** True only when a bearer token is present AND matches the configured secret. */
export const agentTokenValid = (
  authorizationHeader: string | null | undefined,
  secret: string | null | undefined,
): boolean => {
  if (!secret) return false;
  const token = bearerToken(authorizationHeader);
  return token !== null && timingSafeEqual(token, secret);
};

export const verifyPassword = async (password: string, salt: string, expectedHash: string): Promise<boolean> =>
  timingSafeEqual(await hashPassword(password, salt), expectedHash);

// --- signed session cookie ---------------------------------------------------

export interface SessionPayload {
  username: string;
  exp: number; // epoch ms
  /** The account's stable id; absent on cookies signed before accounts had ids (legacy, still honoured). */
  uid?: number;
  /** The account's session version when signed; bumping it on the account signs every session out. */
  ver?: number;
}

// --- accounts and invites ------------------------------------------------------

export type Role = 'owner' | 'member';
export const ROLES: readonly Role[] = ['owner', 'member'];

/** 2 to 32 characters: letters, digits, dot, dash, underscore; starts with a letter or digit. */
const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,31}$/;
export const validUsername = (u: string): boolean => USERNAME_RE.test(u);
export const MIN_PASSWORD_LENGTH = 8;

/** Salt for the throwaway hash a sign-in with an unknown name computes (equal cost, no account list by timing). */
export const DUMMY_SALT = '00112233445566778899aabbccddeeff';

/** How long an invite link stays usable. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** A fresh invite token: 32 random bytes, URL-safe. Only its hash is stored. */
export const generateInviteToken = (): string => base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));

/** The SHA-256 (hex) of a token, which is what the server keeps. */
export const hashToken = async (token: string): Promise<string> =>
  toHex(await crypto.subtle.digest('SHA-256', textEncoder.encode(token)));

/**
 * The private project of a new account: `member:<id>` for invited accounts, so
 * renaming one never moves its project. Accounts made before ids existed keep
 * `user:<name>` (logic.ts unscopedSaveDoName), set on them once by the migration.
 */
export const memberProjectDo = (id: number): string => `member:${id}`;

const hmacKey = (secret: string): Promise<CryptoKey> =>
  crypto.subtle.importKey('raw', textEncoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);

export const signSession = async (payload: SessionPayload, secret: string): Promise<string> => {
  const payloadB64 = base64UrlEncode(textEncoder.encode(JSON.stringify(payload)));
  const key = await hmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, textEncoder.encode(payloadB64));
  return `${payloadB64}.${base64UrlEncode(new Uint8Array(sig))}`;
};

/** `now` is injected (epoch ms) so expiry is testable without a live clock. */
export const verifySession = async (
  token: string,
  secret: string,
  now: number,
): Promise<{ valid: boolean; payload?: SessionPayload }> => {
  const [payloadB64, sigB64] = token.split('.');
  if (!payloadB64 || !sigB64) return { valid: false };
  const key = await hmacKey(secret);
  let sigBytes: Uint8Array;
  try {
    sigBytes = base64UrlDecode(sigB64);
  } catch {
    return { valid: false };
  }
  const ok = await crypto.subtle.verify('HMAC', key, sigBytes as BufferSource, textEncoder.encode(payloadB64));
  if (!ok) return { valid: false };
  let payload: SessionPayload;
  try {
    payload = JSON.parse(textDecoder.decode(base64UrlDecode(payloadB64)));
  } catch {
    return { valid: false };
  }
  if (typeof payload.exp !== 'number' || typeof payload.username !== 'string' || payload.exp < now) {
    return { valid: false };
  }
  return { valid: true, payload };
};

// --- Cookie header helpers ---------------------------------------------------

export const parseCookie = (cookieHeader: string | null | undefined, name: string): string | null => {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
};

export const buildSessionCookie = (token: string, maxAgeSeconds = SESSION_MAX_AGE_SECONDS): string =>
  `${SESSION_COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;

export const buildClearSessionCookie = (): string =>
  `${SESSION_COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
