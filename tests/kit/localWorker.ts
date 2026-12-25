/**
 * The real Worker (worker/index.ts) over an in-memory SQLite, for tests. The
 * test file itself mocks `cloudflare:workers` (vi.mock is per file).
 */
import { createRequire } from 'node:module';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => {
    prepare(sql: string): { all(...params: unknown[]): Record<string, unknown>[] };
    exec(sql: string): void;
  };
};

const fakeCtx = () => {
  const db = new DatabaseSync(':memory:');
  const exec = (sql: string, ...params: unknown[]) => {
    const rows = db.prepare(sql).all(...params.map((p) => (p instanceof ArrayBuffer ? new Uint8Array(p) : p)));
    return { toArray: () => rows, one: () => rows[0] };
  };
  const transactionSync = <T>(fn: () => T): T => {
    db.exec('BEGIN');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };
  return { storage: { sql: { exec }, transactionSync } };
};

export const AGENT = 'agent-token-for-tests';
const WORKER: string = '../../worker/index';

export type Call = (path: string, init?: RequestInit & { cookie?: string }) => Promise<Response>;

export const localWorker = async (): Promise<{ call: Call; send: typeof fetch; signUp: () => Promise<{ owner: string; member: string }> }> => {
  const mod = (await import(/* @vite-ignore */ WORKER)) as {
    default: { fetch(request: Request, env: unknown): Promise<Response> };
    DemoStore: new (ctx: unknown, env: unknown) => object;
  };
  const stores = new Map<string, object>();
  const env: Record<string, unknown> = {
    AUTH_SECRET: 'test-secret-'.repeat(4),
    AGENT_TOKEN: AGENT,
    ASSETS: { fetch: async () => new Response('asset') },
    DEMO_STORE: {
      idFromName: (n: string) => n,
      get: (n: string) => {
        if (!stores.has(n)) stores.set(n, new mod.DemoStore(fakeCtx(), env));
        return stores.get(n);
      },
    },
  };
  const call: Call = (p, init = {}) => {
    const { cookie, ...rest } = init;
    const headers = new Headers(rest.headers);
    if (cookie) headers.set('Cookie', cookie);
    return mod.default.fetch(new Request(`https://ownplan.test${p}`, { ...rest, headers }), env);
  };
  const post = (p: string, body: unknown, cookie?: string) =>
    call(p, { method: 'POST', cookie, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const cookieOf = (res: Response) => (res.headers.get('Set-Cookie') ?? '').split(';')[0];
  return {
    call,
    send: ((input: string, init?: RequestInit) => call(input.replace(/^https?:\/\/[^/]+/, ''), init)) as typeof fetch,
    signUp: async () => {
      const owner = cookieOf(await post('/api/auth/setup', { username: 'owner', password: 'password-1' }));
      const invite = (await (await post('/api/auth/invites', {}, owner)).json()) as { link: string };
      const token = new URL(invite.link).searchParams.get('invite');
      const member = cookieOf(await post('/api/auth/accept-invite', { token, username: 'sam', password: 'password-2' }));
      return { owner, member };
    },
  };
};
