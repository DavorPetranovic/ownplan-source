/**
 * Plant packs online: the Worker's side of what the dev server answers from a
 * folder (scripts/vegetation/packsPlugin.ts).
 *
 *   GET    /api/plant-packs               { species: { speciesId: [pack id] }, bundled: true }
 *   GET    /api/plant-packs/<id>/<file>   one of the two files of a pack (core/planting/packBundle.ts)
 *   GET    /api/plant-packs?stored=1      { packs: [{ id, bytes, files }] }   owner
 *   PUT    /api/plant-packs/<id>/<file>   store a file                        owner
 *   PUT    /api/plant-packs               set the species list                owner
 *   DELETE /api/plant-packs/<id>          remove a pack                       owner
 *
 * "Owner" is the owner's session or the AGENT_TOKEN (npm run plants:upload).
 * Everyone else reads the packs of the species the published demo draws, and
 * no others; for any other pack the answer is the same as for one that does
 * not exist. Packs are licensed files: no list carries a product name, only
 * hashes and botanical species.
 *
 * They are kept in a Durable Object of their own ({@link PLANTS_STORE}), in
 * rows of 1.9 MB as the model library is. A pack's id is the hash of its
 * contents, so a file never changes: browsers keep it for a year, and
 * Cloudflare's edge cache keeps a copy, read only after the check above.
 */
import { FIRST_BUNDLE, FULL_BUNDLE } from '../src/core/planting/packBundle';
import { packSpeciesFor } from '../src/core/planting/packsFor';
import type { PlantForm } from '../src/core/types';
import { agentTokenValid } from './authLogic';
import { can, hexOf, splitIssueFile } from './logic';
import type { DemoRecord, StoreStub } from './demo';

export const PLANTS_PATH = '/api/plant-packs';
/** The Durable Object instance that holds the packs (no prefix of another kind of store starts so). */
export const PLANTS_STORE = 'plants';
/** Names what a PUT body is coded with ('br' or nothing); the stored bytes are sent as they are. */
export const CODING_HEADER = 'X-Pack-Coding';
export const SHA_HEADER = 'X-Pack-Sha256';
export const MAX_PACK_FILE_BYTES = 20_000_000;
const CHUNK_BYTES = 1_900_000;
const MAX_LIST_BYTES = 200_000;
const FILES: readonly string[] = [FIRST_BUNDLE, FULL_BUNDLE];

const PACK_ID = /^[0-9a-f]{32}$/;

export type SpeciesList = Record<string, string[]>;
interface StoredFile {
  coding: string;
  sha: string;
  /** Null when the asker has it already. */
  body: ArrayBuffer | null;
}

/** The pack and file a path names; `file` is null for the pack alone. Null when it names neither. */
export const plantPath = (pathname: string): { id: string; file: string | null } | null => {
  if (!pathname.startsWith(`${PLANTS_PATH}/`)) return null;
  const parts = pathname.slice(PLANTS_PATH.length + 1).split('/');
  if (!PACK_ID.test(parts[0]) || parts.length > 2) return null;
  if (parts.length === 1) return { id: parts[0], file: null };
  return FILES.includes(parts[1]) ? { id: parts[0], file: parts[1] } : null;
};

/** A species list as sent, or why it is not one. */
export const readSpeciesList = (v: unknown): SpeciesList | string => {
  const raw = (v as { species?: unknown } | null)?.species;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'the list needs species';
  const out: SpeciesList = {};
  for (const [id, packs] of Object.entries(raw)) {
    if (!/^[a-z0-9][a-z0-9_./-]{0,79}$/i.test(id)) return 'a species id is malformed';
    if (!Array.isArray(packs) || !packs.every((p) => typeof p === 'string' && PACK_ID.test(p))) return `the packs of ${id} are malformed`;
    if (packs.length) out[id] = packs as string[];
  }
  return out;
};

// --- inside the Durable Object --------------------------------------------------

const ready = new WeakSet<object>();
const sqlOf = (storage: DurableObjectStorage): SqlStorage => {
  const { sql } = storage;
  if (!ready.has(storage)) {
    sql.exec(`CREATE TABLE IF NOT EXISTS plant_files (
      pack TEXT NOT NULL, name TEXT NOT NULL, coding TEXT NOT NULL, sha TEXT NOT NULL, bytes INTEGER NOT NULL, chunks INTEGER NOT NULL,
      PRIMARY KEY (pack, name)) WITHOUT ROWID`);
    sql.exec(`CREATE TABLE IF NOT EXISTS plant_chunks (pack TEXT NOT NULL, name TEXT NOT NULL, idx INTEGER NOT NULL, body BLOB NOT NULL, PRIMARY KEY (pack, name, idx))`);
    ready.add(storage);
  }
  return sql;
};

export const plantsPut = async (storage: DurableObjectStorage, pack: string, name: string, coding: string, sha: string, bytes: ArrayBuffer): Promise<string | null> => {
  if (hexOf(await crypto.subtle.digest('SHA-256', bytes)) !== sha) return 'the bytes do not match their hash';
  const sql = sqlOf(storage);
  storage.transactionSync(() => {
    sql.exec(`DELETE FROM plant_chunks WHERE pack = ? AND name = ?`, pack, name);
    const parts = splitIssueFile(new Uint8Array(bytes), CHUNK_BYTES);
    parts.forEach((c, idx) => sql.exec(`INSERT INTO plant_chunks (pack, name, idx, body) VALUES (?, ?, ?, ?)`, pack, name, idx, new Uint8Array(c).buffer));
    sql.exec(
      `INSERT OR REPLACE INTO plant_files (pack, name, coding, sha, bytes, chunks) VALUES (?, ?, ?, ?, ?, ?)`,
      pack, name, coding, sha, bytes.byteLength, parts.length,
    );
  });
  return null;
};

export const plantsStored = (storage: DurableObjectStorage): { id: string; bytes: number; files: string[] }[] => {
  const out = new Map<string, { id: string; bytes: number; files: string[] }>();
  for (const r of sqlOf(storage).exec(`SELECT pack, name, bytes FROM plant_files ORDER BY pack, name`).toArray()) {
    const id = String(r.pack);
    const p = out.get(id) ?? { id, bytes: 0, files: [] };
    p.bytes += Number(r.bytes);
    p.files.push(String(r.name));
    out.set(id, p);
  }
  return [...out.values()];
};

export const plantsList = (storage: DurableObjectStorage): SpeciesList => {
  const rows = sqlOf(storage).exec(`SELECT value FROM settings WHERE key = 'plants'`).toArray();
  return rows.length ? (JSON.parse(String(rows[0].value)) as SpeciesList) : {};
};

/** Set the species list; every pack it names must be there whole. */
export const plantsSetList = (storage: DurableObjectStorage, list: SpeciesList): string | null => {
  const sql = sqlOf(storage);
  const there = new Set(sql.exec(`SELECT pack FROM plant_files WHERE name = ?`, FIRST_BUNDLE).toArray().map((r) => String(r.pack)));
  const lacking = new Set(Object.values(list).flat().filter((id) => !there.has(id)));
  if (lacking.size) return `${lacking.size} packs of the list are not stored`;
  sql.exec(`INSERT OR REPLACE INTO settings (key, value) VALUES ('plants', ?)`, JSON.stringify(list));
  return null;
};

export const plantsDelete = (storage: DurableObjectStorage, pack: string): string | null => {
  const sql = sqlOf(storage);
  if (Object.values(plantsList(storage)).some((l) => l.includes(pack))) return 'the species list still names this pack';
  storage.transactionSync(() => {
    sql.exec(`DELETE FROM plant_chunks WHERE pack = ?`, pack);
    sql.exec(`DELETE FROM plant_files WHERE pack = ?`, pack);
  });
  return null;
};

/** A file with its bytes, in one answer; without them when `have` is its hash. */
export const plantsFile = (storage: DurableObjectStorage, pack: string, name: string, have: string | null = null): StoredFile | null => {
  const sql = sqlOf(storage);
  const r = sql.exec(`SELECT coding, sha, bytes FROM plant_files WHERE pack = ? AND name = ?`, pack, name).toArray()[0];
  if (!r) return null;
  const meta = { coding: String(r.coding), sha: String(r.sha) };
  if (meta.sha === have) return { ...meta, body: null };
  const body = new Uint8Array(Number(r.bytes));
  let at = 0;
  for (const c of sql.exec(`SELECT body FROM plant_chunks WHERE pack = ? AND name = ? ORDER BY idx`, pack, name).toArray()) {
    const part = new Uint8Array(c.body as ArrayBuffer);
    body.set(part, at);
    at += part.length;
  }
  return { ...meta, body: body.buffer };
};

// --- in the Worker --------------------------------------------------------------

export interface PlantsCall {
  request: Request;
  url: URL;
  env: { AGENT_TOKEN?: string; DEMO_STORE: object };
  ctx?: { waitUntil(p: Promise<unknown>): void };
  session: () => Promise<{ role: string } | null>;
  storeNamed: (name: string) => StoreStub;
  demo: () => StoreStub;
}

type EdgeCache = { match(key: Request): Promise<Response | undefined>; put(key: Request, res: Response): Promise<void> };

/** What visitors may read, kept for a while by this copy of the Worker so a file takes no trip to the stores. */
interface Open {
  at: number;
  species: SpeciesList;
  ids: Set<string>;
}
const kept = new WeakMap<object, Promise<Open>>();
const KEEP_MS = 60_000;
/** An id that is not in the kept answer may be of a demo published just now. */
const ASK_AGAIN_MS = 2_000;

const openPacks = async (c: PlantsCall, olderThan: number): Promise<Open> => {
  const was = await kept.get(c.env.DEMO_STORE)?.catch(() => undefined);
  if (was && Date.now() - was.at < olderThan) return was;
  const now = (async (): Promise<Open> => {
    const [record, list] = await Promise.all([
      c.demo().extra('demoRecord') as Promise<DemoRecord>,
      c.storeNamed(PLANTS_STORE).extra('plantsList') as Promise<SpeciesList>,
    ]);
    // As the app picks them, so what it asks for is what is open: the species, or the nearest that has packs.
    const drawn = record.species.flatMap((s) => {
      const [id, form] = s.split('|');
      return packSpeciesFor(list, id, form as PlantForm) ?? [];
    });
    const species = Object.fromEntries(drawn.map((id) => [id, list[id]]));
    return { at: Date.now(), species, ids: new Set(Object.values(species).flat()) };
  })();
  kept.set(c.env.DEMO_STORE, now);
  return now;
};

const fail = (status: number, error: string) => Response.json({ ok: false, error }, { status, headers: { 'Cache-Control': 'no-store' } });

/** A stored file as it goes to the browser. Private: a shared cache on the way must not hand it on. */
const sent = (body: BodyInit | null, coding: string, sha: string, status = 200): Response =>
  new Response(body, {
    status,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'private, max-age=31536000, immutable',
      ETag: `"${sha}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
      ...(coding ? { 'Content-Encoding': coding } : {}),
    },
    // Already coded: the runtime passes the bytes on as they are.
    ...(coding ? { encodeBody: 'manual' } : {}),
  } as ResponseInit);

const readFile = async (c: PlantsCall, id: string, file: string): Promise<Response> => {
  const have = c.request.headers.get('If-None-Match')?.replace(/^(?:W\/)?"(.*)"$/, '$1') ?? null;
  const edge = (globalThis as { caches?: { default?: EdgeCache } }).caches?.default ?? null;
  const key = new Request(`${c.url.origin}${PLANTS_PATH}/${id}/${file}`);
  const hit = await edge?.match(key);
  if (hit) {
    const [coding, sha] = [hit.headers.get(CODING_HEADER) ?? '', hit.headers.get(SHA_HEADER) ?? ''];
    return have === sha ? sent(null, '', sha, 304) : sent(hit.body, coding, sha);
  }
  const stored = (await c.storeNamed(PLANTS_STORE).extra('plantsFile', id, file, have)) as StoredFile | null;
  if (!stored) return fail(404, 'no such plant pack');
  const { coding, sha, body } = stored;
  if (!body) return sent(null, '', sha, 304);
  if (edge && c.ctx) {
    // The edge copy names its coding in a header of ours, so nothing unpacks it on the way in or out.
    const held = new Response(body, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'public, max-age=31536000, immutable',
        [CODING_HEADER]: coding,
        [SHA_HEADER]: sha,
      },
    });
    c.ctx.waitUntil(edge.put(key, held).catch(() => undefined));
  }
  return sent(body, coding, sha);
};

/** Answers a plant pack request; null when the address is another. */
export const plantRoutes = async (c: PlantsCall): Promise<Response | null> => {
  const { request, url, env } = c;
  if (url.pathname !== PLANTS_PATH && !url.pathname.startsWith(`${PLANTS_PATH}/`)) return null;
  const at = plantPath(url.pathname);
  if (url.pathname !== PLANTS_PATH && !at) return fail(404, 'no such plant pack');
  const isOwner = async (): Promise<boolean> => {
    if (env.AGENT_TOKEN && agentTokenValid(request.headers.get('Authorization'), env.AGENT_TOKEN)) return true;
    if (!request.headers.get('Cookie')) return false;
    const s = await c.session();
    return !!s && can(s.role, 'library');
  };
  const store = c.storeNamed(PLANTS_STORE);

  if (request.method === 'GET' && at?.file) {
    // The kept answer first: it costs nothing, and most who ask are visitors.
    const open = (await openPacks(c, KEEP_MS)).ids.has(at.id) || (await isOwner()) || (await openPacks(c, ASK_AGAIN_MS)).ids.has(at.id);
    return open ? readFile(c, at.id, at.file) : fail(404, 'no such plant pack');
  }
  if (request.method === 'GET' && !at) {
    const owner = await isOwner();
    if (url.searchParams.has('stored')) return owner ? Response.json({ packs: await store.extra('plantsStored') }, { headers: { 'Cache-Control': 'private, no-store' } }) : fail(403, 'only the owner lists the stored packs');
    const species = owner ? await store.extra('plantsList') : (await openPacks(c, ASK_AGAIN_MS)).species;
    return Response.json({ species, bundled: true }, { headers: { 'Cache-Control': 'private, no-store' } });
  }

  if (!(await isOwner())) return fail(403, 'only the owner changes the plant packs');
  if (request.method === 'PUT' && at?.file) {
    const coding = request.headers.get(CODING_HEADER) ?? '';
    const sha = request.headers.get(SHA_HEADER) ?? '';
    if (coding !== '' && coding !== 'br') return fail(400, 'a file is plain or br');
    const bytes = await request.arrayBuffer();
    if (!bytes.byteLength || bytes.byteLength > MAX_PACK_FILE_BYTES) return fail(413, `a file is 1 to ${MAX_PACK_FILE_BYTES} bytes`);
    const why = (await store.extra('plantsPut', at.id, at.file, coding, sha, bytes)) as string | null;
    return why ? fail(400, why) : Response.json({ ok: true });
  }
  if (request.method === 'PUT' && !at) {
    const text = await request.text();
    let list: SpeciesList | string = 'the list is too long';
    if (text.length <= MAX_LIST_BYTES) {
      try {
        list = readSpeciesList(JSON.parse(text));
      } catch {
        list = 'the list is not JSON';
      }
    }
    const why = typeof list === 'string' ? list : ((await store.extra('plantsSetList', list)) as string | null);
    kept.delete(env.DEMO_STORE);
    return why ? fail(400, why) : Response.json({ ok: true });
  }
  if (request.method === 'DELETE' && at && !at.file) {
    const why = (await store.extra('plantsDelete', at.id)) as string | null;
    return why ? fail(409, why) : Response.json({ ok: true });
  }
  return fail(405, 'method not allowed');
};
