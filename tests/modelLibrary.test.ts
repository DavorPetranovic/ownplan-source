/**
 * Model library (worker/logic.ts "model library" + the /api/library routes in
 * worker/index.ts), through the real Worker fetch handler and the real
 * DemoStore SQL on an in-memory SQLite (node:sqlite), as
 * tests/workerSaveSafety.test.ts does:
 * - list and download are public; add and delete take the owner or the agent token;
 * - an upload must be a zip with a usable name and category;
 * - a zip larger than one SQLite row is chunked and read back whole.
 */
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import {
  can,
  cleanLibraryText,
  isZip,
  libraryId,
  libraryItemPath,
  libraryMetaError,
  libraryZipError,
  MAX_LIBRARY_ZIP_BYTES,
  sortLibrary,
} from '../worker/logic';

import { parseUploadArgs } from '../scripts/library/upload';

it('uploads only to local development servers or explicit HTTPS origins', () => {
  const args = ['--name', 'Example', '--category', 'Desk', 'desk.zip'];
  expect(parseUploadArgs(args)).toMatchObject({ host: 'http://localhost:8787' });
  expect(parseUploadArgs([...args, '--host', 'https://self.test/'])).toMatchObject({ host: 'https://self.test' });
  for (const value of ['http://self.test', 'file://localhost/', 'https://name@self.test', 'https://self.test/path']) {
    expect(typeof parseUploadArgs([...args, '--host', value])).toBe('string');
  }
});

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => {
    prepare(sql: string): { all(...params: unknown[]): Record<string, unknown>[] };
    exec(sql: string): void;
  };
};

/** Durable Object storage over one in-memory database; BLOBs bind as bytes. */
const fakeCtx = () => {
  const db = new DatabaseSync(':memory:');
  const exec = (sql: string, ...params: unknown[]) => {
    const rows = db.prepare(sql).all(...params.map((p) => (p instanceof ArrayBuffer ? new Uint8Array(p) : p)));
    return { toArray: () => rows, one: () => rows[0] };
  };
  return {
    storage: {
      sql: { exec },
      transactionSync: <T>(fn: () => T): T => {
        db.exec('BEGIN');
        try {
          const out = fn();
          db.exec('COMMIT');
          return out;
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      },
    },
  };
};

type Handler = { fetch(request: Request, env: unknown, ctx?: unknown): Promise<Response> };
type Store = { libraryMeta(id: string): unknown; libraryChunk(id: string, idx: number): unknown };
let worker: Handler;
let DemoStore: { prototype: Store };
/** Promises handed to ctx.waitUntil (the edge-cache writes). */
let pending: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
let env: Record<string, unknown>;
const AGENT = 'agent-token-0123456789abcdef';
const WORKER_MODULE: string = '../worker/index';

const makeEnv = async (agentToken?: string) => {
  const mod = (await import(/* @vite-ignore */ WORKER_MODULE)) as { default: Handler; DemoStore: new (ctx: unknown, env: unknown) => unknown };
  worker = mod.default;
  DemoStore = mod.DemoStore as unknown as { prototype: Store };
  pending = [];
  const stores = new Map<string, unknown>();
  env = {
    AUTH_SECRET: 'test-secret-'.repeat(4),
    ...(agentToken ? { AGENT_TOKEN: agentToken } : {}),
    ASSETS: { fetch: async () => new Response('asset') },
    DEMO_STORE: {
      idFromName: (n: string) => n,
      get: (n: string) => {
        if (!stores.has(n)) stores.set(n, new mod.DemoStore(fakeCtx(), env));
        return stores.get(n);
      },
    },
  };
};

const call = (path: string, init: RequestInit & { cookie?: string } = {}) => {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set('Cookie', init.cookie);
  return worker.fetch(new Request(`https://ownplan.test${path}`, { ...init, headers }), env, ctx);
};
const cookieOf = (res: Response) => (res.headers.get('Set-Cookie') ?? '').split(';')[0];
const postJson = (path: string, body: unknown, cookie?: string) =>
  call(path, { method: 'POST', cookie, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** The owner (setup) and one member (invite), signed in. */
const accounts = async () => {
  const owner = cookieOf(await postJson('/api/auth/setup', { username: 'owner', password: 'password-1' }));
  const invite = (await (await postJson('/api/auth/invites', {}, owner)).json()) as { link: string };
  const token = new URL(invite.link).searchParams.get('invite');
  const member = cookieOf(await postJson('/api/auth/accept-invite', { token, username: 'member', password: 'password-2' }));
  return { owner, member };
};

/** `n` bytes that open like a zip. */
const zipLike = (n: number, seed = 1): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) out[i] = (x = (Math.imul(x, 1103515245) + 12345) >>> 0) >>> 24;
  out.set([0x50, 0x4b, 0x03, 0x04]);
  return out;
};

const upload = (bytes: Uint8Array<ArrayBuffer>, query: string, auth: { cookie?: string; bearer?: string } = {}) =>
  call(`/api/library?${query}`, {
    method: 'POST',
    cookie: auth.cookie,
    headers: { 'Content-Type': 'application/zip', ...(auth.bearer ? { Authorization: `Bearer ${auth.bearer}` } : {}) },
    body: bytes,
  });

describe('model library logic', () => {
  it('recognises a zip by its magic', () => {
    expect(isZip(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0]))).toBe(true);
    expect(isZip(new Uint8Array([0x50, 0x4b, 0x05, 0x06]))).toBe(false);
    expect(isZip(new Uint8Array([0x50, 0x4b]))).toBe(false);
  });

  it('checks name, category and bytes', () => {
    expect(libraryMetaError('Sample Car', 'Vehicles')).toBeNull();
    expect(libraryMetaError('', 'Vehicles')).toMatch(/name/);
    expect(libraryMetaError('x'.repeat(81), 'Vehicles')).toMatch(/name/);
    expect(libraryMetaError('x'.repeat(80), 'y'.repeat(40))).toBeNull();
    expect(libraryMetaError('Sample Car', '')).toMatch(/category/);
    expect(libraryMetaError('Sample Car', 'y'.repeat(41))).toMatch(/category/);
    expect(cleanLibraryText('  Sample\u0007 Car \n')).toBe('Sample Car');
    expect(cleanLibraryText(null)).toBe('');
    expect(libraryZipError(new Uint8Array())).toMatch(/empty/);
    expect(libraryZipError(new Uint8Array([1, 2, 3, 4]))).toMatch(/zip/);
    expect(libraryZipError(zipLike(10))).toBeNull();
    expect(libraryZipError(zipLike(MAX_LIBRARY_ZIP_BYTES + 1))).toMatch(/limit/);
  });

  it('makes slug ids with a random suffix, and reads them back from a path', () => {
    let i = 0;
    const id = libraryId('Sample Car (1990)', () => (i++ % 36) / 36);
    expect(id).toBe('sample-car-1990-012345');
    expect(libraryId('***', () => 0)).toBe('model-000000');
    expect(libraryId('Sample Car')).toMatch(/^sample-car-[a-z0-9]{6}$/);
    expect(libraryItemPath(`/api/library/${id}`)).toBe(id);
    expect(libraryItemPath('/api/library')).toBeNull();
    expect(libraryItemPath('/api/library/Bad_Id')).toBeNull();
    expect(libraryItemPath('/api/library/a/b')).toBeNull();
  });

  it('sorts by category, then name', () => {
    const items = [
      { id: 'b', name: 'beta', category: 'Vehicles' },
      { id: 'a', name: 'Alpha', category: 'vehicles' },
      { id: 'c', name: 'Chair', category: 'Furniture' },
    ];
    expect(sortLibrary(items).map((x) => x.id)).toEqual(['c', 'a', 'b']);
  });

  it('only the owner role may change the library', () => {
    expect(can('owner', 'library')).toBe(true);
    expect(can('member', 'library')).toBe(false);
    expect(can(null, 'library')).toBe(false);
  });
});

describe('/api/library routes', { timeout: 30_000 }, () => {
  it('the owner adds a model; anyone lists and downloads it; the owner deletes it', async () => {
    await makeEnv();
    const { owner } = await accounts();
    expect(await (await call('/api/library')).json()).toEqual({ items: [] });

    const bytes = zipLike(2_500_123); // three SQLite rows
    const res = await upload(bytes, 'name=Sample%20Car&category=Vehicles', { cookie: owner });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    expect(id).toMatch(/^sample-car-[a-z0-9]{6}$/);
    await upload(zipLike(100, 2), 'name=Sample%20Chair&category=Furniture', { cookie: owner });

    const list = (await (await call('/api/library')).json()) as { items: { id: string; name: string; category: string; bytes: number; addedAt: string }[] };
    expect(list.items.map((x) => [x.name, x.category, x.bytes])).toEqual([
      ['Sample Chair', 'Furniture', 100],
      ['Sample Car', 'Vehicles', bytes.length],
    ]);
    expect(list.items[1].addedAt).toMatch(/^\d{4}-\d\d-\d\dT/);

    const got = await call(`/api/library/${id}`);
    expect(got.status).toBe(200);
    expect(got.headers.get('Content-Type')).toBe('application/zip');
    expect(got.headers.get('Cache-Control')).toBe('public, max-age=86400');
    const etag = got.headers.get('ETag')!;
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(bytes);
    expect((await call(`/api/library/${id}`, { headers: { 'If-None-Match': etag } })).status).toBe(304);

    expect((await call(`/api/library/${id}`, { method: 'DELETE', cookie: owner })).status).toBe(200);
    expect((await call(`/api/library/${id}`)).status).toBe(404);
    expect((await call(`/api/library/${id}`, { method: 'DELETE', cookie: owner })).status).toBe(404);
    expect(((await (await call('/api/library')).json()) as { items: unknown[] }).items).toHaveLength(1);
  });

  it('refuses a member and a signed-out caller; the agent token may add and delete', async () => {
    await makeEnv(AGENT);
    const { member } = await accounts();
    expect((await upload(zipLike(50), 'name=Sample%20Car&category=Vehicles')).status).toBe(401);
    expect((await upload(zipLike(50), 'name=Sample%20Car&category=Vehicles', { cookie: member })).status).toBe(403);
    expect((await upload(zipLike(50), 'name=Sample%20Car&category=Vehicles', { bearer: 'wrong' })).status).toBe(401);
    const res = await upload(zipLike(50), 'name=Sample%20Car&category=Vehicles', { bearer: AGENT });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    expect((await call(`/api/library/${id}`, { method: 'DELETE', cookie: member })).status).toBe(403);
    expect((await call(`/api/library/${id}`, { method: 'DELETE' })).status).toBe(401);
    expect((await call(`/api/library/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${AGENT}` } })).status).toBe(200);
  });

  it('answers a 304 from the metadata row alone and streams chunks one at a time', async () => {
    await makeEnv();
    const { owner } = await accounts();
    const bytes = zipLike(2_500_123, 3);
    const { id } = (await (await upload(bytes, 'name=Sample%20Car&category=Vehicles', { cookie: owner })).json()) as { id: string };
    const chunk = vi.spyOn(DemoStore.prototype, 'libraryChunk');
    try {
      const got = await call(`/api/library/${id}`);
      expect(new Uint8Array(await got.arrayBuffer())).toEqual(bytes);
      expect(chunk.mock.calls.map((c) => c[1])).toEqual([0, 1, 2]);
      chunk.mockClear();
      const again = await call(`/api/library/${id}`, { headers: { 'If-None-Match': got.headers.get('ETag')! } });
      expect(again.status).toBe(304);
      expect(again.headers.get('ETag')).toBe(got.headers.get('ETag'));
      expect(chunk).not.toHaveBeenCalled();
    } finally {
      chunk.mockRestore();
    }
  });

  it('serves repeat downloads from the edge cache; a delete evicts the entry', async () => {
    const cached = new Map<string, Response>();
    vi.stubGlobal('caches', {
      default: {
        match: async (key: Request) => cached.get(key.url)?.clone(),
        put: async (key: Request, res: Response) => void cached.set(key.url, new Response(await res.arrayBuffer(), res)),
        delete: async (key: Request) => cached.delete(key.url),
      },
    });
    const meta = vi.spyOn(DemoStore.prototype, 'libraryMeta');
    try {
      await makeEnv();
      const { owner } = await accounts();
      const bytes = zipLike(1_200_000, 4);
      const { id } = (await (await upload(bytes, 'name=Sample%20Car&category=Vehicles', { cookie: owner })).json()) as { id: string };
      const first = await call(`/api/library/${id}?v=1`);
      expect(new Uint8Array(await first.arrayBuffer())).toEqual(bytes);
      await Promise.all(pending);
      expect([...cached.keys()]).toEqual([`https://ownplan.test/api/library/${id}`]);
      expect(meta).toHaveBeenCalledTimes(1);

      const hit = await call(`/api/library/${id}`);
      expect(new Uint8Array(await hit.arrayBuffer())).toEqual(bytes);
      const etag = first.headers.get('ETag')!;
      expect((await call(`/api/library/${id}`, { headers: { 'If-None-Match': etag } })).status).toBe(304);
      expect(meta).toHaveBeenCalledTimes(1);

      expect((await call(`/api/library/${id}`, { method: 'DELETE', cookie: owner })).status).toBe(200);
      expect(cached.size).toBe(0);
      expect((await call(`/api/library/${id}`)).status).toBe(404);
    } finally {
      meta.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('always uses the default DO, whatever project the request names', async () => {
    await makeEnv();
    const { owner } = await accounts();
    const res = await call('/api/library?name=Sample%20Car&category=Vehicles', {
      method: 'POST',
      cookie: owner,
      headers: { 'Content-Type': 'application/zip', 'X-Project-Id': 'repro-001' },
      body: zipLike(100),
    });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    const ids = async (headers: Record<string, string>) =>
      ((await (await call('/api/library', { headers })).json()) as { items: { id: string }[] }).items.map((x) => x.id);
    expect(await ids({})).toEqual([id]);
    expect(await ids({ 'X-Project-Id': 'repro-001' })).toEqual([id]);
    expect(await ids({ 'X-Project-Id': 'other-002' })).toEqual([id]);
    expect((await call(`/api/library/${id}`, { headers: { 'X-Project-Id': 'other-002' } })).status).toBe(200);
  });

  it('refuses a body that is not a zip and a missing name or category', async () => {
    await makeEnv();
    const { owner } = await accounts();
    expect((await upload(new Uint8Array([1, 2, 3, 4, 5]), 'name=Sample%20Car&category=Vehicles', { cookie: owner })).status).toBe(400);
    expect((await upload(zipLike(50), 'category=Vehicles', { cookie: owner })).status).toBe(400);
    expect((await upload(zipLike(50), 'name=Sample%20Car', { cookie: owner })).status).toBe(400);
    expect((await call('/api/library/nope-000000')).status).toBe(404);
    expect((await call('/api/library', { method: 'PUT' })).status).toBe(405);
  });
});
