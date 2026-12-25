/**
 * Parts saves through the real Worker (worker/index.ts) and the real DemoStore
 * SQL on an in-memory SQLite (node:sqlite), as tests/workerSaveSafety.test.ts
 * does (incremental scale, stage 14):
 * - a parts save lands as a version; a delta save carries only new parts and
 *   loads back the same; a save naming parts the store lacks answers 422 and
 *   writes nothing; the base-version check still answers 409;
 * - a load that asks for parts gets the frame; any other load gets the JSON;
 * - JSON saves (old saves, scripts) keep loading beside parts saves;
 * - pruning old versions releases exactly the parts no kept version names;
 * - a part bigger than one SQLite row is split and read back whole;
 * - end to end: the app's Save (state/saveProject.ts) and open
 *   (state/projects.ts) over the Worker, with a delta on the second save.
 */
import './ui/indexedDBStub'; // must load before @state/store
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assembleFrame,
  base64Encode,
  frameOf,
  gzip,
  decodeEntries,
  encodeSaveFrame,
  PARTS_MIME,
  readFrame,
  splitSave,
  type SplitSave,
} from '@core/persistence/saveParts';
import {
  acceptsParts,
  checkPartsSave,
  frameJsonEstimate,
  isPartsBody,
  jsonOfFrame,
  MAX_SAVE_BYTES,
  SAVE_KEEP,
  SAVE_PART_CHUNK_BYTES,
} from '../worker/logic';
import { useStore } from '@state/store';
import { saveProject } from '@state/saveProject';
import { openProject } from '@state/projects';
import { knownParts, lastPartsSaveStats, rememberParts, resetPartsBase, splitCacheSize } from '@state/saveParts';
import { keyOf, setSaveBase } from '@state/saveBase';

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

/** Durable Object storage over one in-memory database; BLOBs bind as bytes, as the runtime takes ArrayBuffers. */
const fakeCtx = () => {
  const db = new DatabaseSync(':memory:');
  const exec = (sql: string, ...params: unknown[]) => {
    const rows = db.prepare(sql).all(...params.map((p) => (p instanceof ArrayBuffer ? new Uint8Array(p) : p)));
    return { toArray: () => rows, one: () => rows[0] };
  };
  return {
    db,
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
type Store = {
  saveParts: (...a: unknown[]) => { ok: boolean; version?: number; missing?: string[]; current?: number; stored?: number };
  latestSave: () => { version: number; frame?: Uint8Array; body?: string } | null;
  ctx: ReturnType<typeof fakeCtx>;
};
let worker: Handler;
let env: Record<string, unknown>;
let stores: Map<string, Store>;
const WORKER_MODULE: string = '../worker/index';

const makeEnv = async () => {
  const mod = (await import(/* @vite-ignore */ WORKER_MODULE)) as { default: Handler; DemoStore: new (ctx: unknown, env: unknown) => Store };
  worker = mod.default;
  stores = new Map();
  env = {
    AUTH_SECRET: 'test-secret-'.repeat(4),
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

const call = (p: string, init: RequestInit & { cookie?: string } = {}) => {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set('Cookie', init.cookie);
  return worker.fetch(new Request(`https://ownplan.test${p}`, { ...init, headers }), env);
};
const cookieOf = (res: Response) => (res.headers.get('Set-Cookie') ?? '').split(';')[0];
const postJson = (p: string, body: unknown, cookie?: string, headers: Record<string, string> = {}) =>
  call(p, { method: 'POST', cookie, headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const postFrame = (frame: Uint8Array, cookie: string, headers: Record<string, string> = {}) =>
  call('/api/save', { method: 'POST', cookie, headers: { 'Content-Type': PARTS_MIME, ...headers }, body: frame as Uint8Array<ArrayBuffer> });

const owner = async () => cookieOf(await postJson('/api/auth/setup', { username: 'owner', password: 'password-1' }));
const newProject = async (cookie: string, name = 'House') =>
  ((await (await postJson('/api/projects', { name }, cookie)).json()) as { project: { id: number } }).project;

/** A project save of `n` edges (enough for several chunks). */
const projectRoot = (n: number, tag = 'a'): Record<string, unknown> => {
  const edges: Record<string, unknown> = {};
  for (let i = 0; i < n; i++) edges[`edge_${i}`] = { id: `edge_${i}`, start: [i, 0], end: [i, 1], tag };
  return {
    format: 'cad-d-project',
    version: 105,
    activeSpaceId: 's1',
    spaceOrder: ['s1'],
    spaces: { s1: { id: 's1', name: 'Model', kind: '2d3d' } },
    models: { s1: { version: 105, edges } },
  };
};
const withEdge = (root: Record<string, unknown>, id: string, rec: unknown): Record<string, unknown> => {
  const m = (root.models as Record<string, Record<string, unknown>>).s1;
  return { ...root, models: { s1: { ...m, edges: { ...(m.edges as object), [id]: rec } } } };
};
/** `n` incompressible bytes (a fixed sequence per seed). */
const noise = (n: number, seed: number): Uint8Array => {
  const out = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) out[i] = (x = (Math.imul(x, 1103515245) + 12345) >>> 0) >>> 24;
  return out;
};
const assembled = async (res: Response) => {
  expect(res.headers.get('Content-Type')).toBe(PARTS_MIME);
  return assembleFrame(await decodeEntries(readFrame(new Uint8Array(await res.arrayBuffer()))));
};

describe('worker/logic parts helpers', () => {
  it('reads Accept and Content-Type', () => {
    expect(acceptsParts(`${PARTS_MIME}, application/json;q=0.9`)).toBe(true);
    expect(acceptsParts('application/json')).toBe(false);
    expect(acceptsParts(null)).toBe(false);
    expect(isPartsBody(`${PARTS_MIME}; charset=binary`)).toBe(true);
    expect(isPartsBody('application/json')).toBe(false);
  });

  it('checkPartsSave refuses a corrupt part, a part the head does not name, and an oversize frame', async () => {
    const split = await splitSave(projectRoot(400));
    const frame = await encodeSaveFrame(split);
    expect(await checkPartsSave(frame)).toMatchObject({ ok: true });
    expect(await checkPartsSave(frame, frame.length - 1)).toMatchObject({ ok: false });
    // Flip one byte inside the last part's gzip body.
    const bad = frame.slice();
    bad[bad.length - 12] ^= 0xff;
    expect((await checkPartsSave(bad)).ok).toBe(false);
    // A part from another save, not named by this head.
    const other = await splitSave(projectRoot(400, 'b'));
    const foreign = await encodeSaveFrame({ ...split, parts: [...split.parts, other.parts[0]] } as SplitSave);
    expect(await checkPartsSave(foreign)).toMatchObject({ ok: false, error: expect.stringContaining('not named') });
    expect(await checkPartsSave(new Uint8Array([1, 2, 3]))).toMatchObject({ ok: false });
  });

  it('checkPartsSave checks every hash past the parse limit, and each kind against the head (review fix)', async () => {
    const root = projectRoot(400);
    (root.models as Record<string, Record<string, unknown>>).s1.references = {
      r1: { id: 'r1', image: { data: base64Encode(new Uint8Array(3000).map((_, i) => (i * 7) & 255)) } },
    };
    const split = await splitSave(root);
    const entries = readFrame(await encodeSaveFrame(split));
    const last = entries.length - 1;
    // Different bytes under the last part's hash, with nothing left to parse (verifyLimit 0).
    const poison = await gzip(new TextEncoder().encode('[["poison",{"x":1}]]'));
    const tampered = frameOf(entries.map((e, i) => (i === last ? { ...e, gz: poison } : e)));
    expect(await checkPartsSave(tampered, MAX_SAVE_BYTES, 0)).toMatchObject({ ok: false, error: expect.stringContaining('does not match its hash') });
    expect(await checkPartsSave(frameOf(entries), MAX_SAVE_BYTES, 0)).toMatchObject({ ok: true });
    // Honest bytes under the wrong kind, both ways.
    const ji = entries.findIndex((e) => e.kind === 'json');
    const bi = entries.findIndex((e) => e.kind === 'bin');
    expect(bi).toBeGreaterThan(0);
    for (const [i, kind] of [[ji, 'bin'], [bi, 'json']] as const) {
      const r = await checkPartsSave(frameOf(entries.map((e, j) => (j === i ? { ...e, kind } : e))), MAX_SAVE_BYTES, Number.POSITIVE_INFINITY);
      expect(r).toMatchObject({ ok: false, error: expect.stringContaining('names it as') });
    }
  });

  it('a part stored under the wrong kind is replaced when it is sent again (review fix)', async () => {
    await makeEnv();
    const st = (env.DEMO_STORE as { get: (n: string) => Store }).get('kind-repair');
    const root = projectRoot(400);
    const c = await checkPartsSave(await encodeSaveFrame(await splitSave(root)));
    if (!c.ok) throw new Error(c.error);
    expect(st.saveParts(c.entries, c.headHash, c.refs, null)).toMatchObject({ ok: true });
    // A part written as bin before kinds were checked.
    const victim = c.entries.find((e) => e.kind === 'json')!.hash;
    st.ctx.db.prepare('UPDATE save_parts SET kind = 2 WHERE hash = ?').all(victim);
    await expect(loadOf(st)).rejects.toThrow(`part ${victim} is missing`);
    // An honest resend of the whole save repairs it.
    expect(st.saveParts(c.entries, c.headHash, c.refs, null)).toMatchObject({ ok: true });
    expect(Number(st.ctx.db.prepare('SELECT kind FROM save_parts WHERE hash = ?').all(victim)[0].kind)).toBe(1);
    expect(JSON.stringify(await loadOf(st))).toBe(JSON.stringify(root));
  });
});

/** The newest save of a store, assembled. */
const loadOf = async (st: Store) => assembleFrame(await decodeEntries(readFrame(st.latestSave()?.frame as Uint8Array), true));

describe('/api/save and /api/load-latest with parts', () => {
  beforeEach(async () => {
    await makeEnv();
  });

  it('a full save, a delta save, 422 for missing parts, 409 for a stale base; loads in both formats', async () => {
    const o = await owner();
    const project = await newProject(o);
    const P = { 'X-Ownplan-Project': String(project.id) };

    const v1 = projectRoot(1500);
    const s1 = await splitSave(v1);
    const r1 = await postFrame(await encodeSaveFrame(s1), o, { ...P, 'X-Base-Version': '0' });
    expect(await r1.json()).toMatchObject({ ok: true, version: 1 });

    // Edit one record: the delta carries the head and one chunk.
    const v2 = withEdge(v1, 'edge_7', { id: 'edge_7', moved: true });
    const s2 = await splitSave(v2);
    const had = new Set(s1.parts.map((p) => p.hash));
    const fresh = s2.parts.filter((p) => !had.has(p.hash));
    expect(fresh).toHaveLength(1);
    const delta = await encodeSaveFrame(s2, (h) => !had.has(h));
    const full = await encodeSaveFrame(s2);
    expect(delta.length).toBeLessThan(full.length / 5);
    expect(await (await postFrame(delta, o, { ...P, 'X-Base-Version': '1' })).json()).toMatchObject({ ok: true, version: 2 });

    // A delta against a base the store does not have: 422, nothing written.
    const v3 = projectRoot(1500, 'z');
    const s3 = await splitSave(v3);
    const lacking = await postFrame(await encodeSaveFrame(s3, () => false), o, { ...P, 'X-Base-Version': '2' });
    expect(lacking.status).toBe(422);
    const body = (await lacking.json()) as { missingParts: string[] };
    expect(body.missingParts.length).toBe(s3.parts.length);
    // Stale base: 409, as for JSON saves.
    expect((await postFrame(await encodeSaveFrame(s3), o, { ...P, 'X-Base-Version': '1' })).status).toBe(409);

    // Loads: the frame to a client that asks, JSON to anyone else.
    const asked = await call('/api/load-latest', { cookie: o, headers: { ...P, Accept: `${PARTS_MIME}, application/json;q=0.9` } });
    expect(asked.headers.get('X-Save-Version')).toBe('2');
    expect(JSON.stringify(await assembled(asked))).toBe(JSON.stringify(v2));
    const plain = await call('/api/load-latest', { cookie: o, headers: P });
    expect(plain.headers.get('Content-Type')).toBe('application/json');
    expect(await plain.text()).toBe(JSON.stringify(v2));
  });

  it('JSON saves still load beside parts saves, either order', async () => {
    const o = await owner();
    const P = { 'X-Ownplan-Project': String((await newProject(o)).id) };
    const legacy = fs.readFileSync(path.join('tests', 'fixtures', 'save-v81.json'), 'utf8');
    expect((await postJson('/api/save', legacy, o, P)).status).toBe(200);
    const accept = { ...P, Accept: PARTS_MIME };
    const first = await call('/api/load-latest', { cookie: o, headers: accept });
    expect(first.headers.get('Content-Type')).toBe('application/json');
    expect(await first.text()).toBe(legacy);
    const root = projectRoot(300);
    expect((await postFrame(await encodeSaveFrame(await splitSave(root)), o, P)).status).toBe(200);
    expect(JSON.stringify(await assembled(await call('/api/load-latest', { cookie: o, headers: accept })))).toBe(JSON.stringify(root));
    expect((await postJson('/api/save', legacy, o, P)).status).toBe(200);
    expect(await (await call('/api/load-latest', { cookie: o, headers: accept })).text()).toBe(legacy);
  });

  it('the unscoped save and the public demo take parts too', async () => {
    const o = await owner();
    const root = projectRoot(200);
    const frame = await encodeSaveFrame(await splitSave(root));
    expect(await (await call('/api/save?target=demo', { method: 'POST', cookie: o, headers: { 'Content-Type': PARTS_MIME }, body: frame as Uint8Array<ArrayBuffer> })).json()).toMatchObject({ ok: true, target: 'demo' });
    expect(await (await call('/api/load-latest')).text()).toBe(JSON.stringify(root));
    expect(await (await postFrame(frame, o)).json()).toMatchObject({ ok: true, target: 'private' });
  });

  it('pruning old versions releases exactly the parts no kept version names', async () => {
    const st = (env.DEMO_STORE as { get: (n: string) => Store }).get('prune-test');
    const save = async (root: Record<string, unknown>) => {
      const c = await checkPartsSave(await encodeSaveFrame(await splitSave(root)));
      if (!c.ok) throw new Error(c.error);
      return st.saveParts(c.entries, c.headHash, c.refs, null);
    };
    const base = projectRoot(600);
    const firstSplit = await splitSave(base);
    expect(await save(base)).toMatchObject({ ok: true, version: 1 });
    const count = () => Number(st.ctx.db.prepare('SELECT COUNT(DISTINCT hash) AS n FROM save_parts').all()[0].n);
    const afterFirst = count();
    // SAVE_KEEP more saves, each changing one record: version 1 is pruned.
    for (let i = 0; i < SAVE_KEEP; i++) await save(withEdge(base, 'edge_3', { id: 'edge_3', i }));
    const kept = st.ctx.db.prepare('SELECT COUNT(*) AS n FROM saves').all()[0].n;
    expect(Number(kept)).toBe(SAVE_KEEP);
    // Parts: the shared chunks, the edited chunk of each kept version, and each kept head.
    const hashes = new Set(st.ctx.db.prepare('SELECT DISTINCT hash FROM save_parts').all().map((r) => String(r.hash)));
    const named = new Set(st.ctx.db.prepare('SELECT DISTINCT hash FROM save_refs').all().map((r) => String(r.hash)));
    expect([...hashes].sort()).toEqual([...named].sort());
    expect(hashes.has(firstSplit.headHash)).toBe(false); // version 1's head went with it
    expect(count()).toBe(afterFirst - 2 + 2 * SAVE_KEEP); // minus v1's head and edited chunk, plus a head and a chunk per kept version
    const latest = st.latestSave();
    expect(latest?.version).toBe(SAVE_KEEP + 1);
  }, 120_000);

  it('the ceiling bounds the whole save a version names, not the delta posted (review fix)', async () => {
    const st = (env.DEMO_STORE as { get: (n: string) => Store }).get('ceiling');
    // Three saves, each adding one incompressible image-sized part: every
    // delta is small, the whole save grows.
    const roots = [1, 2, 3].map((k) => {
      const r = projectRoot(50);
      const defs: Record<string, unknown> = {};
      for (let d = 1; d <= k; d++) defs[`d${d}`] = { id: `d${d}`, parts: [{ mesh: { positions: base64Encode(noise(60_000, d)), indices: '' } }] };
      (r.models as Record<string, Record<string, unknown>>).s1.importedModelDefs = defs;
      return r;
    });
    const splits = await Promise.all(roots.map((r) => splitSave(r)));
    const wholeOf = async (i: number) => (await encodeSaveFrame(splits[i])).length;
    const cap = (await wholeOf(1)) + 1000; // v2 fits, v3 does not
    expect(await wholeOf(2)).toBeGreaterThan(cap);
    let had = new Set<string>();
    const deltaSave = async (i: number) => {
      const c = await checkPartsSave(await encodeSaveFrame(splits[i], (h) => !had.has(h)), cap);
      if (!c.ok) throw new Error(c.error);
      expect(c.entries.reduce((n, e) => n + e.gz.length, 0)).toBeLessThan(cap); // the delta alone passes the posted-frame check
      const r = st.saveParts(c.entries, c.headHash, c.refs, null, cap);
      if (r.ok) had = new Set([...had, ...splits[i].parts.map((p) => p.hash)]);
      return r;
    };
    expect(await deltaSave(0)).toMatchObject({ ok: true, version: 1 });
    expect(await deltaSave(1)).toMatchObject({ ok: true, version: 2 });
    const parts = () => Number(st.ctx.db.prepare('SELECT COUNT(DISTINCT hash) AS n FROM save_parts').all()[0].n);
    const before = parts();
    expect(await deltaSave(2)).toMatchObject({ ok: false, tooLarge: expect.stringContaining('online limit') });
    expect(parts()).toBe(before); // nothing written
    const latest = st.latestSave();
    expect(latest?.version).toBe(2);
    expect((latest?.frame as Uint8Array).length).toBe(await wholeOf(1));
    expect((latest?.frame as Uint8Array).length).toBeLessThanOrEqual(cap);
  });

  it('a delta that grows the save past MAX_SAVE_BYTES answers 413 over HTTP, and the store keeps the last save', async () => {
    const o = await owner();
    const P = { 'X-Ownplan-Project': String((await newProject(o)).id) };
    // 8.5 MB incompressible per save: 8.5, 17, then 25.5 MB in all (> 25 MB).
    const imgs = [1, 2, 3].map((d) => base64Encode(noise(8_500_000, d)));
    const rootOf = (k: number) => {
      const r = projectRoot(20);
      const defs: Record<string, unknown> = {};
      for (let d = 1; d <= k; d++) defs[`d${d}`] = { id: `d${d}`, parts: [{ mesh: { positions: imgs[d - 1], indices: '' } }] };
      (r.models as Record<string, Record<string, unknown>>).s1.importedModelDefs = defs;
      return r;
    };
    let had = new Set<string>();
    const statuses: number[] = [];
    for (let k = 1; k <= 3; k++) {
      const split = await splitSave(rootOf(k));
      const delta = await encodeSaveFrame(split, (h) => !had.has(h));
      expect(delta.length).toBeLessThan(MAX_SAVE_BYTES);
      const res = await postFrame(delta, o, P);
      statuses.push(res.status);
      if (res.ok) had = new Set([...had, ...split.parts.map((p) => p.hash)]);
      else expect(((await res.json()) as { error: string }).error).toContain('online limit');
    }
    expect(statuses).toEqual([200, 200, 413]);
    const loaded = await call('/api/load-latest', { cookie: o, headers: { ...P, Accept: PARTS_MIME } });
    expect(loaded.headers.get('X-Save-Version')).toBe('2');
    expect(new Uint8Array(await loaded.arrayBuffer()).length).toBeLessThanOrEqual(MAX_SAVE_BYTES);
  }, 120_000);

  it('a load without Accept parts answers 413 when the JSON would pass the ceiling (review fix)', async () => {
    const o = await owner();
    const P = { 'X-Ownplan-Project': String((await newProject(o)).id) };
    const root = projectRoot(20);
    // 20 MB of zeros: a tiny frame, about 26.7 M chars as JSON.
    (root.models as Record<string, Record<string, unknown>>).s1.importedModelDefs = {
      d1: { id: 'd1', parts: [{ mesh: { positions: base64Encode(new Uint8Array(20_000_000)), indices: '' } }] },
    };
    const frame = await encodeSaveFrame(await splitSave(root));
    expect(frame.length).toBeLessThan(1_000_000);
    expect(frameJsonEstimate(readFrame(frame))).toBeGreaterThan(MAX_SAVE_BYTES);
    expect(await jsonOfFrame(frame)).toBeNull();
    expect((await postFrame(frame, o, P)).status).toBe(200);
    const plain = await call('/api/load-latest', { cookie: o, headers: P });
    expect(plain.status).toBe(413);
    expect(plain.headers.get('X-Save-Version')).toBe('1');
    const asked = await call('/api/load-latest', { cookie: o, headers: { ...P, Accept: PARTS_MIME } });
    expect(asked.status).toBe(200);
    // Below the ceiling the JSON is served, and the estimate is close to its length.
    const small = await encodeSaveFrame(await splitSave(projectRoot(400)));
    const json = (await jsonOfFrame(small)) as string;
    expect(json).toBe(JSON.stringify(projectRoot(400)));
    expect(Math.abs(frameJsonEstimate(readFrame(small)) - json.length) / json.length).toBeLessThan(0.05);
  }, 120_000);

  it('a part larger than one SQLite row is stored in pieces and read back whole', async () => {
    const st = (env.DEMO_STORE as { get: (n: string) => Store }).get('big-part');
    const bytes = new Uint8Array(SAVE_PART_CHUNK_BYTES * 2 + 12345);
    let x = 1;
    for (let i = 0; i < bytes.length; i++) bytes[i] = (x = (Math.imul(x, 1103515245) + 12345) >>> 0) >>> 24; // incompressible
    const root = projectRoot(10);
    (root.models as Record<string, Record<string, unknown>>).s1.importedModelDefs = {
      d1: { id: 'd1', parts: [{ mesh: { positions: base64Encode(bytes), indices: '' } }] },
    };
    const c = await checkPartsSave(await encodeSaveFrame(await splitSave(root)));
    if (!c.ok) throw new Error(c.error);
    expect(st.saveParts(c.entries, c.headHash, c.refs, null)).toMatchObject({ ok: true });
    const rows = Number(st.ctx.db.prepare('SELECT MAX(idx) AS n FROM save_parts').all()[0].n);
    expect(rows).toBeGreaterThanOrEqual(2);
    const frame = st.latestSave()?.frame as Uint8Array;
    expect(JSON.stringify(assembleFrame(await decodeEntries(readFrame(frame), true)))).toBe(JSON.stringify(root));
  });
});

describe('end to end: the app saves and opens over the Worker', () => {
  beforeEach(async () => {
    await makeEnv();
    resetPartsBase();
  });

  it('Save sends everything once, then only what changed; open loads the parts frame', async () => {
    const o = await owner();
    const project = await newProject(o);
    const realFetch = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return call(url.replace(/^https?:\/\/[^/]+/, ''), { ...init, cookie: o });
    }) as typeof fetch;
    try {
      const s = useStore.getState();
      s.loadJson(fs.readFileSync(path.join('tests', 'fixtures', 'save-v81.json'), 'utf8'));
      const current = { kind: 'project' as const, id: project.id, name: 'House' };
      useStore.setState({ loggedIn: true, accountServer: true, currentProject: current });
      setSaveBase(current, 0);
      const first = await saveProject();
      expect(first).toMatchObject({ ok: true, version: 1 });
      const full = lastPartsSaveStats();
      expect(full?.sentParts).toBe(full?.parts);

      // One edge moved: the second save sends a single chunk.
      const m = useStore.getState().model;
      const eid = Object.keys(m.edges)[0];
      useStore.setState({ model: { ...m, edges: { ...m.edges, [eid]: { ...m.edges[eid], start: [123, 456] } } } });
      const second = await saveProject();
      expect(second).toMatchObject({ ok: true, version: 2 });
      expect(lastPartsSaveStats()).toMatchObject({ sentParts: 1, retried: false });
      expect(lastPartsSaveStats()!.bytes).toBeLessThan(full!.bytes);
      // What the store holds is exactly what the app sent (JSON load, no parts asked).
      const saved = JSON.stringify(useStore.getState().exportSaveObject());
      expect(await (await call('/api/load-latest', { cookie: o, headers: { 'X-Ownplan-Project': String(project.id) } })).text()).toBe(saved);

      // A wrong delta base (this tab believes the store holds parts it does
      // not) costs one retry, never data: here, a fresh project.
      const other = { kind: 'project' as const, id: (await newProject(o, 'Copy')).id, name: 'Copy' };
      rememberParts(keyOf(other), new Set(knownParts(keyOf(current))));
      useStore.setState({ currentProject: other });
      setSaveBase(other, 0);
      expect(await saveProject()).toMatchObject({ ok: true, version: 1 });
      expect(lastPartsSaveStats()).toMatchObject({ retried: true });
      expect(lastPartsSaveStats()!.sentParts).toBe(lastPartsSaveStats()!.parts);
      useStore.setState({ currentProject: current });
      setSaveBase(current, 2);
      useStore.setState({ model: { ...useStore.getState().model } });
      expect(await saveProject()).toMatchObject({ ok: true, version: 3 });

      // Open it again: the frame is assembled and loads the same workspace.
      // The open drops the split cache of the workspace saved before (review fix).
      expect(splitCacheSize()).toBeGreaterThan(0);
      useStore.getState().loadJson(fs.readFileSync(path.join('tests', 'fixtures', 'save-v70.json'), 'utf8'));
      await openProject({ id: project.id, name: 'House' });
      expect(splitCacheSize()).toBe(0);
      expect(useStore.getState().model.edges[eid].start).toEqual([123, 456]);
      // The open remembered the parts: a save right away sends no chunk.
      useStore.setState({ model: { ...useStore.getState().model } });
      expect(await saveProject()).toMatchObject({ ok: true, version: 4 });
      expect(lastPartsSaveStats()?.sentParts).toBe(0);

      // The store lost one part this tab believes it holds (review fix): the
      // retry adds just that part to the delta, not every part.
      const holder = [...stores.values()].find((st) => Number(st.ctx.db.prepare('SELECT COUNT(*) AS n FROM saves').all()[0].n) === 4);
      const lost = [...knownParts(keyOf(current))].find((h) => h !== [...knownParts(keyOf(current))][0] && holder!.ctx.db.prepare("SELECT 1 FROM save_parts WHERE hash = ? AND kind != 0").all(h).length);
      holder!.ctx.db.prepare('DELETE FROM save_parts WHERE hash = ?').all(lost);
      useStore.setState({ model: { ...useStore.getState().model } });
      expect(await saveProject()).toMatchObject({ ok: true, version: 5 });
      expect(lastPartsSaveStats()).toMatchObject({ retried: true, sentParts: 1, full: false });
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
