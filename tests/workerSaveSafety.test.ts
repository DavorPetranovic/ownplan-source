/**
 * G36 save safety and read auth, through the real Worker fetch handler
 * (worker/index.ts) and the real DemoStore SQL, on an in-memory SQLite
 * (node:sqlite) standing in for the Durable Object storage:
 * - a save carrying X-Base-Version lands only while that version is still the
 *   newest, else 409 with the current version; a save without it is unchecked;
 * - a named project (X-Project-Id), the events and the corrections ledgers are
 *   read by the owner or the agent token only; the public demo stays open.
 */
import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isStaleBase, parseBaseVersion, staleSaveBody } from '../worker/logic';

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

// node:sqlite is loaded at run time: Vite's resolver does not list it as a builtin.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => {
    prepare(sql: string): { all(...params: unknown[]): Record<string, unknown>[] };
    exec(sql: string): void;
  };
};

/** The slice of Durable Object storage DemoStore uses, over one in-memory database. */
const fakeCtx = () => {
  const db = new DatabaseSync(':memory:');
  const exec = (sql: string, ...params: unknown[]) => {
    const rows = db.prepare(sql).all(...params);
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

type Handler = { fetch(request: Request, env: unknown): Promise<Response> };
let worker: Handler;
let env: Record<string, unknown>;
const AGENT = 'agent-token-0123456789abcdef';

// Imported through a variable so tsc does not type-check worker/index.ts (it is
// outside tsconfig: the Workers runtime types exist only under wrangler).
const WORKER_MODULE: string = '../worker/index';

const makeEnv = async (agentToken?: string) => {
  const mod = (await import(/* @vite-ignore */ WORKER_MODULE)) as { default: Handler; DemoStore: new (ctx: unknown, env: unknown) => unknown };
  worker = mod.default;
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
  return worker.fetch(new Request(`https://ownplan.test${path}`, { ...init, headers }), env);
};
const cookieOf = (res: Response) => (res.headers.get('Set-Cookie') ?? '').split(';')[0];
const post = (path: string, body: unknown, cookie?: string, headers: Record<string, string> = {}) =>
  call(path, {
    method: 'POST',
    cookie,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

/** The owner (setup) and one member (invite), signed in. */
const accounts = async () => {
  const owner = cookieOf(await post('/api/auth/setup', { username: 'owner', password: 'password-1' }));
  const invite = (await (await post('/api/auth/invites', {}, owner)).json()) as { link: string };
  const token = new URL(invite.link).searchParams.get('invite');
  const member = cookieOf(await post('/api/auth/accept-invite', { token, username: 'member', password: 'password-2' }));
  return { owner, member };
};

const MODEL = (n: number) => JSON.stringify({ format: 'cad-d-project', version: 81, n });

describe('base version helpers', () => {
  it('parses the header: absent is unchecked, digits are a version, anything else is bad', () => {
    expect(parseBaseVersion(null)).toBeNull();
    expect(parseBaseVersion('  ')).toBeNull();
    expect(parseBaseVersion('0')).toBe(0);
    expect(parseBaseVersion(' 42 ')).toBe(42);
    for (const bad of ['-1', '01', '1.5', 'abc', '1e3']) expect(parseBaseVersion(bad), bad).toBe('bad');
  });

  it('a base is stale when another save landed after it; no base is never stale', () => {
    expect(isStaleBase(null, 7)).toBe(false);
    expect(isStaleBase(7, 7)).toBe(false);
    expect(isStaleBase(0, 0)).toBe(false);
    expect(isStaleBase(6, 7)).toBe(true);
    expect(isStaleBase(0, 1)).toBe(true);
    expect(staleSaveBody(6, 7)).toMatchObject({ ok: false, conflict: true, baseVersion: 6, currentVersion: 7 });
  });
});

describe('/api/save: optimistic concurrency', () => {
  beforeEach(async () => {
    await makeEnv();
  });

  it('a project save from a stale base answers 409 with the current version and writes nothing', async () => {
    const { owner } = await accounts();
    const project = ((await (await post('/api/projects', { name: 'House' }, owner)).json()) as { project: { id: number } }).project;
    const P = { 'X-Ownplan-Project': String(project.id) };

    const first = await post('/api/save', MODEL(1), owner, { ...P, 'X-Base-Version': '0' });
    expect(await first.json()).toMatchObject({ ok: true, version: 1 });

    // Tab B opened the empty project too: its save would overwrite v1.
    const stale = await post('/api/save', MODEL(2), owner, { ...P, 'X-Base-Version': '0' });
    expect(stale.status).toBe(409);
    expect(stale.headers.get('X-Save-Version')).toBe('1');
    expect(await stale.json()).toMatchObject({ ok: false, conflict: true, baseVersion: 0, currentVersion: 1 });

    const loaded = await call('/api/load-latest', { cookie: owner, headers: P });
    expect(loaded.headers.get('X-Save-Version')).toBe('1');
    expect(JSON.parse(await loaded.text()).n).toBe(1);

    const next = await post('/api/save', MODEL(3), owner, { ...P, 'X-Base-Version': '1' });
    expect(await next.json()).toMatchObject({ ok: true, version: 2 });
  });

  it('two tabs saving from the same base: the first lands, the second is refused', async () => {
    const { member } = await accounts();
    const project = ((await (await post('/api/projects', { name: 'Two tabs' }, member)).json()) as { project: { id: number } }).project;
    const P = { 'X-Ownplan-Project': String(project.id) };
    expect((await post('/api/save', MODEL(1), member, P)).status).toBe(200);
    const [a, b] = [
      await post('/api/save', MODEL(2), member, { ...P, 'X-Base-Version': '1' }),
      await post('/api/save', MODEL(3), member, { ...P, 'X-Base-Version': '1' }),
    ];
    expect(a.status).toBe(200);
    expect(b.status).toBe(409);
    const latest = await call('/api/load-latest', { cookie: member, headers: P });
    expect(JSON.parse(await latest.text()).n).toBe(2);
  });

  it('a save without the header is unchecked (scripts), and a malformed header is refused', async () => {
    const { owner } = await accounts();
    expect(await (await post('/api/save', MODEL(1), owner)).json()).toMatchObject({ ok: true, version: 1 });
    expect(await (await post('/api/save', MODEL(2), owner)).json()).toMatchObject({ ok: true, version: 2 });
    const bad = await post('/api/save', MODEL(3), owner, { 'X-Base-Version': 'latest' });
    expect(bad.status).toBe(400);
    // The account's first project and a named project check the base too.
    expect((await post('/api/save', MODEL(4), owner, { 'X-Base-Version': '1' })).status).toBe(409);
    expect((await post('/api/save', MODEL(5), owner, { 'X-Project-Id': 'repro-001', 'X-Base-Version': '3' })).status).toBe(409);
    expect((await post('/api/save', MODEL(6), owner, { 'X-Project-Id': 'repro-001', 'X-Base-Version': '0' })).status).toBe(200);
  });
});

describe('read auth: named projects, events, corrections', () => {
  it('signed out: the public demo loads; a named project, events and corrections do not', async () => {
    await makeEnv();
    const { owner } = await accounts();
    expect((await post('/api/save?target=demo', MODEL(1), owner)).status).toBe(200);
    expect((await post('/api/save', MODEL(2), owner, { 'X-Project-Id': 'repro-001' })).status).toBe(200);

    const demo = await call('/api/load-latest');
    expect(demo.status).toBe(200);
    expect(JSON.parse(await demo.text()).n).toBe(1);
    expect((await call('/api/load-latest?source=demo')).status).toBe(200);

    expect((await call('/api/load-latest', { headers: { 'X-Project-Id': 'repro-001' } })).status).toBe(401);
    expect((await call('/api/issues', { headers: { 'X-Project-Id': 'repro-001' } })).status).toBe(401);
    expect((await call('/api/events')).status).toBe(401);
    expect((await call('/api/corrections')).status).toBe(401);
    // The demo's own issue ledger stays readable, as before.
    expect((await call('/api/issues')).status).toBe(200);
  });

  it('a member is refused; the owner reads all of them', async () => {
    await makeEnv();
    const { owner, member } = await accounts();
    expect((await post('/api/save', MODEL(2), owner, { 'X-Project-Id': 'repro-001' })).status).toBe(200);
    for (const [path, headers] of [
      ['/api/load-latest', { 'X-Project-Id': 'repro-001' }],
      ['/api/events', {}],
      ['/api/corrections', {}],
    ] as const) {
      expect((await call(path, { cookie: member, headers })).status, path).toBe(403);
      expect((await call(path, { cookie: owner, headers })).status, path).toBe(200);
    }
    const named = await call('/api/load-latest', { cookie: owner, headers: { 'X-Project-Id': 'repro-001' } });
    expect(JSON.parse(await named.text()).n).toBe(2);
  });

  it('the agent token reads them signed out', async () => {
    await makeEnv(AGENT);
    const { owner } = await accounts();
    expect((await post('/api/save', MODEL(2), owner, { 'X-Project-Id': 'repro-001' })).status).toBe(200);
    const bearer = { Authorization: `Bearer ${AGENT}` };
    expect((await call('/api/load-latest', { headers: { ...bearer, 'X-Project-Id': 'repro-001' } })).status).toBe(200);
    expect((await call('/api/events', { headers: bearer })).status).toBe(200);
    expect((await call('/api/corrections', { headers: bearer })).status).toBe(200);
    expect((await call('/api/corrections', { headers: { Authorization: 'Bearer wrong' } })).status).toBe(401);
  });
});
