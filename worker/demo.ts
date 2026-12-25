/**
 * The look-only demo: what the server knows of the published demo beside its
 * model, and what it refuses because of it.
 *
 * The owner may publish the demo as look only (`/api/save?target=demo&look=only`).
 * The flag, and the species whose plant packs the demo draws (plants.ts), are
 * kept per version with the demo's saves, never in the project file, and are
 * written in the same step as the version, so the model is never out without
 * its flag. A version without a record is an open demo, as all were before.
 *
 * While the newest version is look only:
 * - it is sent as the app's parts frame alone, marked with
 *   {@link LOOK_ONLY_HEADER}; JSON goes to the owner and the agent token only;
 * - a save by anyone else that brings chunks of its records is refused: the
 *   same records under the same ids come from nowhere else. Someone who takes
 *   the model apart by hand can get past this. What a browser draws, it has.
 */
import { gunzip, type SaveHead } from '../src/core/persistence/saveParts';
import { DEMO_SPECIES_HEADER, LOOK_ONLY_HEADER } from './demoHeaders';
import { acceptsParts, can, checkPartsSave, isPartsBody } from './logic';
import { saveAnswer, type LatestSave } from './saves';

export const LOOK_ONLY_REFUSAL = 'This demo is to look at only: it cannot be saved as a project or downloaded.';

/** Tables of records people make, whose chunks tell one model from every other. Tables a new project starts with are not here. */
const TELLING: readonly string[] = [
  'plants', 'plantingAreas', 'walls', 'slabs', 'freeforms', 'importedModels', 'importedModelDefs',
  'terrains', 'roofs', 'annotations', 'sheets', 'views',
];
const MAX_SPECIES = 500;
const SPECIES = /^[a-z0-9][a-z0-9_./-]{0,79}\|[a-z]{1,20}$/i;

export interface DemoRecord {
  lookOnly: boolean;
  /** `id|form`. */
  species: string[];
  /** Chunks of a look-only version that no open version holds. */
  telling: string[];
}
const OPEN: DemoRecord = { lookOnly: false, species: [], telling: [] };

export type SaveAnswer = { ok: boolean; version?: number; current?: number; missing?: string[]; tooLarge?: string; error?: string };
/** What this file uses of a DemoStore from inside it. */
export interface DemoHost {
  latestVersion(): number;
  latestSave(): LatestSave | null;
  saveParts(entries: unknown[], headHash: string, refs: string[], base: number | null): SaveAnswer;
  saveFromBase(body: string, base: number | null): SaveAnswer;
}
/** A DemoStore from the Worker's side. */
export interface StoreStub {
  extra(op: string, ...args: unknown[]): Promise<unknown>;
}

// --- inside the Durable Object --------------------------------------------------

const KEY = 'demo:';

const recordOf = (sql: SqlStorage, version: number): DemoRecord => {
  const rows = sql.exec(`SELECT value FROM settings WHERE key = ?`, `${KEY}${version}`).toArray();
  return rows.length ? { ...OPEN, ...(JSON.parse(String(rows[0].value)) as Partial<DemoRecord>) } : OPEN;
};

/** What is known of the newest version. */
export const demoRecord = (host: DemoHost, storage: DurableObjectStorage): DemoRecord => recordOf(storage.sql, host.latestVersion());

/** What a load of the demo needs, read in one step so the model never goes out under another version's flag. */
interface DemoNow {
  lookOnly: boolean;
  /** Names the version, what it holds and how it was published; null for one saved as JSON. */
  tag: string | null;
  /** Null when the asker has it already. */
  save: LatestSave | null;
}

export const demoNow = (host: DemoHost, storage: DurableObjectStorage, have: string | null): DemoNow | null => {
  const version = host.latestVersion();
  if (!version) return null;
  const { lookOnly } = recordOf(storage.sql, version);
  const [head] = storage.sql.exec(`SELECT head_hash FROM save_heads WHERE save_id = ?`, version).toArray();
  const tag = head ? `"demo-${version}-${String(head.head_hash)}-${lookOnly ? 'look' : 'open'}"` : null;
  return { lookOnly, tag, save: tag && tag === have ? null : host.latestSave() };
};

/** Save a version of the demo together with its record. A look-only one notes the chunks that tell it from other models. */
export const demoPublish = async (
  host: DemoHost,
  storage: DurableObjectStorage,
  how: 'saveFrame' | 'saveFromBase',
  what: ArrayBuffer | string,
  base: number | null,
  published: Omit<DemoRecord, 'telling'>,
): Promise<SaveAnswer> => {
  const { sql } = storage;
  const record: DemoRecord = { ...published, telling: [] };
  let keep = (): SaveAnswer => host.saveFromBase(what as string, base);
  if (how === 'saveFrame') {
    const check = await checkPartsSave(new Uint8Array(what as ArrayBuffer));
    if (!check.ok) return { ok: false, error: check.error };
    if (record.lookOnly) {
      const head = JSON.parse(new TextDecoder().decode(await gunzip(check.entries[0].gz))) as SaveHead;
      record.telling = [...new Set(head.tables.filter((t) => TELLING.includes(t.k)).flatMap((t) => t.p))];
    }
    keep = () => host.saveParts(check.entries, check.headHash, check.refs, base);
  }
  // From here on nothing waits: the version and its record are written as one.
  const r = keep();
  if (!r.ok) return r;
  // An open version's parts may be in anyone's project already: they tell nothing.
  const open = new Set<string>();
  if (record.telling.length) {
    const shut = new Set(sql.exec(`SELECT key, value FROM settings WHERE key LIKE 'demo:%'`).toArray()
      .filter((x) => (JSON.parse(String(x.value)) as DemoRecord).lookOnly)
      .map((x) => Number(String(x.key).slice(KEY.length))));
    for (const s of sql.exec(`SELECT id FROM saves`).toArray()) {
      const id = Number(s.id);
      if (id === r.version || shut.has(id)) continue;
      for (const x of sql.exec(`SELECT hash FROM save_refs WHERE save_id = ?`, id).toArray()) open.add(String(x.hash));
    }
  }
  const kept = { ...record, telling: record.telling.filter((h) => !open.has(h)) };
  sql.exec(`INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`, `${KEY}${r.version}`, JSON.stringify(kept));
  // Records of versions the history has let go.
  sql.exec(`DELETE FROM settings WHERE key LIKE 'demo:%' AND CAST(substr(key, ${KEY.length + 1}) AS INTEGER) NOT IN (SELECT id FROM saves)`);
  return r;
};

/** Whether any of `hashes` is a chunk of the look-only demo. */
export const demoHolds = (host: DemoHost, storage: DurableObjectStorage, hashes: string[]): boolean => {
  const { lookOnly, telling } = demoRecord(host, storage);
  if (!lookOnly) return false;
  const t = new Set(telling);
  return hashes.some((h) => t.has(h));
};

// --- in the Worker --------------------------------------------------------------

interface Who {
  role: string;
}
const refuse = (status: number, error: string) => Response.json({ ok: false, error }, { status, headers: { 'Cache-Control': 'private, no-store' } });

/** The species a publish names (`id|form`), each once; what is no species is left out. */
export const speciesOfHeader = (v: string | null): string[] =>
  [...new Set((v ?? '').split(',').map((s) => s.trim()).filter((s) => SPECIES.test(s)))].slice(0, MAX_SPECIES);

/** The demo's store as a save writes to it: each version goes in with its record. A Response when the publish cannot be look only. */
export const demoTarget = (store: StoreStub, request: Request, url: URL) => {
  const lookOnly = url.searchParams.get('look') === 'only';
  if (lookOnly && !isPartsBody(request.headers.get('Content-Type'))) return refuse(415, 'a look-only demo is published from a current browser');
  const published = { lookOnly, species: speciesOfHeader(request.headers.get(DEMO_SPECIES_HEADER)) };
  const put = (how: string, what: unknown, base: unknown) => store.extra('demoPublish', how, what, base, published) as Promise<SaveAnswer>;
  return { extra: put, saveFromBase: (body: string, base: number | null) => put('saveFromBase', body, base) };
};

/** Why a save by `who` may not be kept, or null: it brings records of the look-only demo. */
export const fromLookOnlyDemo = async (demo: StoreStub, who: Who, entries: readonly { kind: string; hash: string }[]): Promise<string | null> => {
  if (can(who.role, 'publishDemo')) return null;
  const chunks = entries.filter((e) => e.kind === 'json').map((e) => e.hash);
  return chunks.length && (await demo.extra('demoHolds', chunks)) ? LOOK_ONLY_REFUSAL : null;
};

/** A cache on the way may have weakened the tag it passes on. */
const strong = (tag: string | null): string | null => tag?.replace(/^W\//, '') ?? null;

/**
 * The published demo for whoever asks. `trusted`: the owner or the agent token
 * asks. The app's frame carries a tag, so a browser keeps it and asks each time
 * whether it is still the one: a return visit loads no model again.
 */
export const demoLoad = async (demo: StoreStub, request: Request, trusted: () => Promise<boolean>): Promise<Response> => {
  const asFrame = acceptsParts(request.headers.get('Accept'));
  const now = (await demo.extra('demoNow', asFrame ? strong(request.headers.get('If-None-Match')) : null)) as DemoNow | null;
  if (!now) return new Response('no online save yet', { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  if (now.lookOnly && !asFrame && !(await trusted())) return refuse(403, LOOK_ONLY_REFUSAL);
  const headers: Record<string, string> = {
    ...(now.lookOnly ? { [LOOK_ONLY_HEADER]: '1' } : {}),
    ...(asFrame && now.tag ? { ETag: now.tag, 'Cache-Control': 'private, no-cache' } : {}),
  };
  return now.save ? saveAnswer(now.save, request, 'demo', headers) : new Response(null, { status: 304, headers: { ...headers, Vary: 'Accept' } });
};
