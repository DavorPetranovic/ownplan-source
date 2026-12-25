/**
 * G37 through the real Worker fetch handler (worker/index.ts) and the real
 * DemoStore SQL on an in-memory SQLite, as tests/workerSaveSafety.test.ts:
 * - a reviewer's correction and the agent's resolution round-trip through
 *   `/api/corrections` and read back as one resolved thread;
 * - a correction write needs a signed-in account or the agent token, even
 *   while AGENT_TOKEN is unprovisioned (no signed-out fallback);
 * - a sign-off lands beside the issue it names, holds the issued hashes, and
 *   is refused signed out, for another signer or for other bytes.
 */
import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../src/core/issue/sha256';
import { correctionThreads, newCorrection, newCorrectionReply } from '../src/core/review/corrections';
import { normalizeCorrection, type CorrectionRecord } from '../src/core/review/types';
import { buildSignOff, hashIssuedFiles, type SignableIssue, type SignOffRecord } from '../src/core/review/signoff';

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

const fakeCtx = () => {
  const db = new DatabaseSync(':memory:');
  const exec = (sql: string, ...params: unknown[]) => {
    // node:sqlite binds a BLOB from a Uint8Array only (the Workers runtime takes an ArrayBuffer).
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

type Handler = { fetch(request: Request, env: unknown): Promise<Response> };
let worker: Handler;
let env: Record<string, unknown>;
const AGENT = 'agent-token-0123456789abcdef';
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

const accounts = async () => {
  const owner = cookieOf(await post('/api/auth/setup', { username: 'owner', password: 'password-1' }));
  const invite = (await (await post('/api/auth/invites', {}, owner)).json()) as { link: string };
  const token = new URL(invite.link).searchParams.get('invite');
  const member = cookieOf(await post('/api/auth/accept-invite', { token, username: 'member', password: 'password-2' }));
  return { owner, member };
};

const correction = (author: string): CorrectionRecord =>
  newCorrection({
    author: { name: author, role: 'reviewer' },
    projectId: 'project:1',
    anchor: { sheetId: 'sh1', mark: { shape: 'cloud', pts: [[10, 10], [60, 40]] } },
    category: 'drafting',
    content: 'Dimension string missing on grid C',
  });

describe('Worker configuration on a fresh installation', () => {
  it('requires a session secret before creating an account and still serves static assets', async () => {
    await makeEnv();
    delete env.AUTH_SECRET;
    expect((await post('/api/auth/setup', { username: 'owner', password: 'password-1' })).status).toBe(503);
    expect((await call('/')).status).toBe(200);
    env.AUTH_SECRET = 'test-secret-'.repeat(4);
    expect((await call('/api/auth/me')).status).toBe(200);
    expect(await (await call('/api/auth/me')).json()).toMatchObject({ needsSetup: true });
  });

  it('keeps writes and agent calls private when no agent token is configured', async () => {
    await makeEnv();
    const { owner } = await accounts();
    for (const path of ['/api/perf', '/api/events']) {
      expect((await post(path, [])).status).toBe(401);
      expect((await post(path, [], owner)).status).toBe(200);
    }
    expect((await call('/api/perf', { method: 'DELETE' })).status).toBe(403);
    expect((await post('/api/agent', {})).status).toBe(403);
    expect((await post('/api/agent', {}, owner)).status).toBe(501);
  });
});

describe('/api/corrections: create and resolve', () => {
  it('a reviewer records a correction, the agent resolves it, the owner reads one resolved thread', async () => {
    await makeEnv(AGENT);
    const { owner, member } = await accounts();
    const c = correction('member');
    const created = await post('/api/corrections', [c], member);
    expect(created.status).toBe(200);
    expect(await created.json()).toMatchObject({ ok: true, stored: 1, total: 1 });

    const resolution = newCorrectionReply({ author: { name: 'claude', role: 'agent' }, projectId: 'project:1', to: c.id, action: 'resolve', content: 'Added the string (commit abc123)' });
    const resolved = await post('/api/corrections', [resolution], undefined, { Authorization: `Bearer ${AGENT}` });
    expect(resolved.status).toBe(200);

    const read = await call('/api/corrections', { cookie: owner });
    expect(read.status).toBe(200);
    const rows = ((await read.json()) as unknown[]).map(normalizeCorrection).filter((r): r is CorrectionRecord => !!r);
    expect(rows.map((r) => r.id).sort()).toEqual([c.id, resolution.id].sort());
    const [thread] = correctionThreads(rows);
    expect(thread.root.id).toBe(c.id);
    expect(thread.root.anchor.mark?.shape).toBe('cloud');
    expect(thread.status).toBe('resolved');
    expect(thread.replies[0].record.author.role).toBe('agent');
  });

  it('a signed-out write is refused even while AGENT_TOKEN is unprovisioned', async () => {
    await makeEnv();
    const { owner } = await accounts();
    expect((await post('/api/corrections', [correction('anyone')])).status).toBe(401);
    expect((await post('/api/corrections', [correction('owner')], owner)).status).toBe(200);
  });

  it('a member records as themselves only; a malformed record is refused', async () => {
    await makeEnv();
    const { member } = await accounts();
    expect((await post('/api/corrections', [correction('owner')], member)).status).toBe(403);
    expect((await post('/api/corrections', [{ id: 'x', author: { name: 'member', role: 'reviewer' } }], member)).status).toBe(400);
  });
});

describe('/api/issues/signoffs', () => {
  const PDF = new TextEncoder().encode('%PDF-1.7 the issued set');
  const SNAP = new TextEncoder().encode('{"recordVersion":1}');
  const sha = sha256Hex(PDF);
  const snap = sha256Hex(SNAP);
  const issue: SignableIssue & Record<string, unknown> = {
    id: 'iss-1',
    seq: 1,
    revision: 'A',
    files: [{ name: 'DA set.pdf', sha256: sha, bytes: PDF.length, blobId: sha }],
    snapshot: { blobId: snap, bytes: SNAP.length, sha256: snap },
  };

  /** The owner issues one PDF into their own project. */
  const issued = async (owner: string) => {
    for (const [h, b] of [
      [sha, PDF],
      [snap, SNAP],
    ] as const) {
      const put = await call(`/api/issues/files/${h}`, { method: 'PUT', cookie: owner, body: b });
      expect(put.status, await put.clone().text()).toBe(200);
    }
    expect((await post('/api/issues', issue, owner)).status).toBe(200);
  };
  const signed = (account: string): SignOffRecord => {
    const h = hashIssuedFiles(issue, (id) => (id === sha ? PDF : null));
    if (!h.ok) throw new Error(h.error);
    return buildSignOff({ issue, files: h.files, status: 'signed', account, name: 'Olive Owner', role: 'Director', date: '2026-11-21' });
  };

  beforeEach(async () => {
    await makeEnv();
  });

  it('records a sign-off against the issued hashes and lists it', async () => {
    const { owner } = await accounts();
    await issued(owner);
    const rec = signed('owner');
    const res = await post('/api/issues/signoffs', rec, owner);
    expect(await res.json()).toEqual({ ok: true, id: rec.id });
    const list = (await (await call('/api/issues/signoffs', { cookie: owner })).json()) as SignOffRecord[];
    expect(list).toHaveLength(1);
    expect(list[0].files[0].sha256).toBe(sha);
    expect(list[0].digest).toBe(rec.digest);
    // Append-only: the same record again is refused.
    expect((await post('/api/issues/signoffs', rec, owner)).status).toBe(409);
  });

  it('is refused signed out, for another signer, and for bytes that were not issued', async () => {
    const { owner } = await accounts();
    await issued(owner);
    expect((await post('/api/issues/signoffs', signed('owner'))).status).toBe(401);
    expect((await post('/api/issues/signoffs', signed('member'), owner)).status).toBe(400);
    const other = sha256Hex(new TextEncoder().encode('a re-rendered PDF'));
    const forged = { ...signed('owner'), files: [{ name: 'DA set.pdf', sha256: other, bytes: 17 }] };
    const res = await post('/api/issues/signoffs', forged, owner);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/not the files of this issue/);
    expect((await post('/api/issues/signoffs', { ...signed('owner'), issueId: 'missing' }, owner)).status).toBe(400);
  });
});
