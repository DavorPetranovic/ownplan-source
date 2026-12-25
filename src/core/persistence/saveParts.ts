/**
 * Chunked, compressed, content-addressed saves (incremental scale, stage 14).
 *
 * A save is split into PARTS so that neither the app nor the server ever
 * builds one model-sized string, and so a save after a small edit sends only
 * the parts that changed:
 *
 * - every record table of every model (a plain-object value at a model's top
 *   level with at least {@link MIN_TABLE_ENTRIES} entries) is cut into chunks
 *   of entries, each chunk one JSON part `[[key, value], ...]`. Chunk
 *   boundaries are content-defined (after an entry whose key hashes to 0 mod
 *   {@link CHUNK_TARGET}), so inserting or deleting a record changes only the
 *   chunk it sits in, and table key order is kept exactly;
 * - long base64 strings inside imported model definitions and image
 *   references are lifted out as BINARY parts (the decoded bytes), and put
 *   back as the same base64 string on load, so the in-memory model is
 *   unchanged;
 * - everything else (Space metadata, the session, small tables and scalar
 *   model fields) stays in the HEAD, a small JSON document that lists the
 *   parts of every table by hash.
 *
 * Every part is addressed by the first 128 bits of the SHA-256 of its
 * uncompressed bytes, and travels gzip-compressed inside a binary FRAME
 * (head first). The server stores parts once per project and a version as its
 * head, so unchanged parts are shared by every version that names them.
 *
 * The oracle: assembling the parts of a save gives an object whose compact
 * JSON is byte-identical to `JSON.stringify` of what was saved, key order
 * included (tests/saveParts.test.ts).
 *
 * Pure and runtime-neutral: it uses only TextEncoder/TextDecoder,
 * CompressionStream/DecompressionStream and crypto.subtle, which browsers,
 * Node 18+ and Cloudflare Workers all provide. Shared by the app
 * (state/saveParts.ts), the Worker (worker/index.ts) and the dev server.
 */

/** The head's format tag. */
export const PARTS_FORMAT = 'cad-d-parts';
/**
 * The head's format version (the container's own, independent of SCHEMA_VERSION).
 * v2: inside a chunk that carries lifted strings, a saved string that starts
 * with NUL is escaped with one more NUL (v1 left it as it was, so a saved
 * string starting with {@link BIN_MARK} read back as a missing binary part).
 */
export const PARTS_VERSION = 2;
/** The MIME type of a frame on the wire. */
export const PARTS_MIME = 'application/x-ownplan-parts';
/** Average entries per chunk (a power of two: boundary when the key hash has this many low zero bits). */
export const CHUNK_TARGET = 64;
/** A chunk is closed once its JSON reaches this many UTF-16 chars, whatever its keys. */
export const CHUNK_MAX_CHARS = 256_000;
/** Tables with fewer entries than this stay inline in the head. */
export const MIN_TABLE_ENTRIES = 8;
/** Base64 strings at least this long in a binary table are lifted out as binary parts. */
export const BIN_MIN_CHARS = 1024;
/** Tables whose records carry base64 payloads (imported meshes and textures, image underlays, material textures, sheet pictures). */
export const BIN_TABLES: readonly string[] = ['importedModelDefs', 'references', 'textures', 'pictures'];
/**
 * The marker a lifted string is replaced with inside a chunk. A saved string
 * of a binary table that itself starts with NUL is written with one more NUL
 * in front (ESC), and its chunk is restored like one with lifted strings, so
 * no saved string is ever read as a marker.
 */
export const BIN_MARK = '\u0000bin:';
const ESC = '\u0000';

export type PartKind = 'head' | 'json' | 'bin';
const KIND_CODE: Record<PartKind, number> = { head: 0, json: 1, bin: 2 };
const CODE_KIND: PartKind[] = ['head', 'json', 'bin'];

/** One uncompressed part. */
export interface SavePart {
  hash: string;
  kind: 'json' | 'bin';
  raw: Uint8Array;
}

/** A table of one model, cut into parts. `s` is the Space id, null for a bare model save. */
export interface HeadTable {
  s: string | null;
  k: string;
  /** The table's chunks in order, by hash. */
  p: string[];
  /** Indices into `p` of the chunks that carry lifted binary strings or escaped NUL-led strings. */
  b?: number[];
}

/** The head document. */
export interface SaveHead {
  format: typeof PARTS_FORMAT;
  v: number;
  /** What was saved, with every chunked table's value replaced by null (its key keeps its place). */
  root: Record<string, unknown>;
  tables: HeadTable[];
  /** Every binary part the chunks name. */
  bins: string[];
}

/** A save cut into parts: the head and every distinct part it names, in first-use order. */
export interface SplitSave {
  head: SaveHead;
  headRaw: Uint8Array;
  headHash: string;
  parts: SavePart[];
}

// --- small helpers -------------------------------------------------------------

const enc = new TextEncoder();
const dec = new TextDecoder();

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** A well-mixed 32-bit hash of a key (FNV-1a, then murmur3's finaliser). */
export const keyHash = (key: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
};

const HEX = '0123456789abcdef';
const hexOf = (bytes: Uint8Array, n: number): string => {
  let s = '';
  for (let i = 0; i < n; i++) s += HEX[bytes[i] >> 4] + HEX[bytes[i] & 15];
  return s;
};

/** The part address: the first 128 bits of SHA-256, as 32 lowercase hex chars. */
export const partHash = async (bytes: Uint8Array): Promise<string> =>
  hexOf(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)), 16);

const HASH_RE = /^[0-9a-f]{32}$/;
/** Whether `h` is a well-formed part address. */
export const isPartHash = (h: unknown): h is string => typeof h === 'string' && HASH_RE.test(h);

const pipeBytes = async (bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> => {
  // Written straight into the stream (no Blob.stream(), which jsdom lacks). The
  // write is not awaited before reading, or a large input would stall on
  // backpressure; its errors surface on the readable side.
  const writer = stream.writable.getWriter();
  writer.write(bytes as Uint8Array<ArrayBuffer>).catch(() => undefined);
  writer.close().catch(() => undefined);
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
};
/** gzip. */
export const gzip = (bytes: Uint8Array): Promise<Uint8Array> => pipeBytes(bytes, new CompressionStream('gzip'));
/** gunzip. Rejects on corrupt input. */
export const gunzip = (bytes: Uint8Array): Promise<Uint8Array> => pipeBytes(bytes, new DecompressionStream('gzip'));

// --- base64 (portable: no Buffer, no btoa on megabyte strings) --------------------

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INV = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < 64; i++) t[B64.charCodeAt(i)] = i;
  return t;
})();

/** Standard padded base64 of `bytes`. */
export const base64Encode = (bytes: Uint8Array): string => {
  const parts: string[] = [];
  const STEP = 3 * 8192;
  for (let o = 0; o < bytes.length; o += STEP) {
    const end = Math.min(o + STEP, bytes.length);
    const codes: number[] = [];
    let i = o;
    for (; i + 2 < end; i += 3) {
      const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      codes.push(B64.charCodeAt(n >> 18), B64.charCodeAt((n >> 12) & 63), B64.charCodeAt((n >> 6) & 63), B64.charCodeAt(n & 63));
    }
    if (i < end) {
      const rest = end - i;
      const n = (bytes[i] << 16) | (rest > 1 ? bytes[i + 1] << 8 : 0);
      codes.push(B64.charCodeAt(n >> 18), B64.charCodeAt((n >> 12) & 63), rest > 1 ? B64.charCodeAt((n >> 6) & 63) : 61, 61);
    }
    parts.push(String.fromCharCode(...codes));
  }
  return parts.join('');
};

/**
 * The bytes of a canonical padded base64 string, or null when `s` is not one
 * (wrong length, a foreign character, misplaced padding, or non-zero spare
 * bits: anything whose re-encoding would not give `s` back).
 */
export const base64Decode = (s: string): Uint8Array | null => {
  if (s.length % 4 !== 0) return null;
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((s.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const last = i + 4 === s.length;
    const c0 = s.charCodeAt(i), c1 = s.charCodeAt(i + 1), c2 = s.charCodeAt(i + 2), c3 = s.charCodeAt(i + 3);
    const a = c0 < 128 ? B64_INV[c0] : -1;
    const b = c1 < 128 ? B64_INV[c1] : -1;
    const c = last && pad === 2 && c2 === 61 ? 0 : c2 < 128 ? B64_INV[c2] : -1;
    const d = last && pad >= 1 && c3 === 61 ? 0 : c3 < 128 ? B64_INV[c3] : -1;
    if (a < 0 || b < 0 || c < 0 || d < 0) return null;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    out[o++] = n >> 16;
    if (!(last && pad === 2)) out[o++] = (n >> 8) & 255;
    else if (((n >> 8) & 255) !== 0) return null; // spare bits must be zero
    if (!(last && pad >= 1)) out[o++] = n & 255;
    else if ((n & 255) !== 0) return null;
  }
  return out;
};

// --- split -----------------------------------------------------------------------

/** The models of what is being saved: a project's per-Space models, or a bare model save itself (Space null). */
const modelsOf = (root: Record<string, unknown>): { s: string | null; model: Record<string, unknown> }[] => {
  if (root.format === 'cad-d-project' && isPlainObject(root.models)) {
    return Object.keys(root.models)
      .filter((sid) => isPlainObject((root.models as Record<string, unknown>)[sid]))
      .map((sid) => ({ s: sid, model: (root.models as Record<string, Record<string, unknown>>)[sid] }));
  }
  return [{ s: null, model: root }];
};

/** Whether JSON.stringify keeps a property with this value (it drops undefined, functions and symbols). */
const jsonKeeps = (v: unknown): boolean => v !== undefined && typeof v !== 'function' && typeof v !== 'symbol';

type BinLift = { strings: Map<string, string | null> };

/**
 * Replace long canonical base64 strings in `value` by markers, and escape
 * strings that start with NUL. The hashes come from `lift.strings` (filled
 * beforehand from {@link collectLongStrings}); a string the map knows as not
 * base64 (null) is kept. `lifted` is true when the value needs restoreBins on
 * load (a marker or an escape).
 */
const withBinsLifted = (value: unknown, lift: BinLift): { value: unknown; lifted: boolean } => {
  let lifted = false;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      if (v.startsWith(ESC)) {
        lifted = true;
        return ESC + v;
      }
      if (v.length < BIN_MIN_CHARS) return v;
      const h = lift.strings.get(v);
      if (!h) return v;
      lifted = true;
      return BIN_MARK + h;
    }
    if (Array.isArray(v)) {
      let out: unknown[] | null = null;
      for (let i = 0; i < v.length; i++) {
        const w = walk(v[i]);
        if (w !== v[i] && !out) out = v.slice();
        if (out) out[i] = w;
      }
      return out ?? v;
    }
    if (isPlainObject(v)) {
      let out: Record<string, unknown> | null = null;
      for (const k of Object.keys(v)) {
        const w = walk(v[k]);
        if (w !== v[k] && !out) out = { ...v };
        if (out) out[k] = w;
      }
      return out ?? v;
    }
    return v;
  };
  const out = walk(value);
  return { value: out, lifted };
};

/** Every long string in `value` (candidates for lifting). */
const collectLongStrings = (value: unknown, out: Set<string>): void => {
  if (typeof value === 'string') {
    if (value.length >= BIN_MIN_CHARS) out.add(value);
  } else if (Array.isArray(value)) {
    for (const x of value) collectLongStrings(x, out);
  } else if (isPlainObject(value)) {
    for (const k of Object.keys(value)) collectLongStrings(value[k], out);
  }
};

/** Optional caches a client keeps between saves, so unchanged parts are not hashed again. */
export interface SplitCache {
  /** Chunk JSON text -> its hash, from the previous save. */
  text: Map<string, string>;
  /** Lifted base64 string -> its hash (null: not canonical base64), from the previous save. */
  bins: Map<string, string | null>;
}
export const emptySplitCache = (): SplitCache => ({ text: new Map(), bins: new Map() });

/** Progress of a long split: parts done of total. */
export type SplitProgress = (done: number, total: number) => void;

/**
 * Cut `root` (what `JSON.parse(serializeProject(...))` would give, or the
 * object serializeProject is called on) into a head and parts. `cache`, when
 * given, is read for hashes and replaced by this save's entries.
 */
export const splitSave = async (root: Record<string, unknown>, cache?: SplitCache, onProgress?: SplitProgress): Promise<SplitSave> => {
  const nextText = new Map<string, string>();
  const nextBins = new Map<string, string | null>();
  const parts: SavePart[] = [];
  const seen = new Set<string>();
  const add = (hash: string, kind: 'json' | 'bin', raw: Uint8Array) => {
    if (seen.has(hash)) return;
    seen.add(hash);
    parts.push({ hash, kind, raw });
  };

  // 1. Binary strings of the binary tables: decode, hash, keep.
  const models = modelsOf(root);
  const longStrings = new Set<string>();
  for (const { model } of models) {
    for (const t of BIN_TABLES) if (isPlainObject(model[t])) collectLongStrings(model[t], longStrings);
  }
  const binHashes: string[] = [];
  for (const s of longStrings) {
    const known = cache?.bins.get(s);
    if (known === null) {
      nextBins.set(s, null);
      continue;
    }
    const bytes = base64Decode(s);
    if (!bytes) {
      nextBins.set(s, null);
      continue;
    }
    const h = known ?? (await partHash(bytes));
    nextBins.set(s, h);
    add(h, 'bin', bytes);
    binHashes.push(h);
  }
  const lift: BinLift = { strings: nextBins };

  // 2. Chunk the tables; the head keeps a null in each table's place.
  const headRoot: Record<string, unknown> = { ...root };
  const rootModels = models[0]?.s !== null && isPlainObject(root.models) ? { ...root.models } : null;
  if (rootModels) headRoot.models = rootModels;
  const tables: HeadTable[] = [];
  type Pending = { table: HeadTable; texts: string[]; bins: number[] };
  const pending: Pending[] = [];
  let total = 0;
  for (const { s, model } of models) {
    const shell: Record<string, unknown> = s === null ? headRoot : { ...model };
    if (rootModels && s !== null) rootModels[s] = shell;
    for (const k of Object.keys(model)) {
      const table = model[k];
      if (!isPlainObject(table)) continue;
      const keys = Object.keys(table);
      const binTable = BIN_TABLES.includes(k);
      // A binary table is always cut (its lifted strings live in parts); others only when large.
      if (keys.length === 0 || (keys.length < MIN_TABLE_ENTRIES && !binTable)) continue;
      const texts: string[] = [];
      const bins: number[] = [];
      let buf: string[] = [];
      let chars = 0;
      let chunkHasBins = false;
      const close = () => {
        if (!buf.length) return;
        if (chunkHasBins) bins.push(texts.length);
        texts.push(`[${buf.join(',')}]`);
        buf = [];
        chars = 0;
        chunkHasBins = false;
      };
      for (const key of keys) {
        let v = table[key];
        if (!jsonKeeps(v)) continue;
        if (binTable) {
          const l = withBinsLifted(v, lift);
          v = l.value;
          if (l.lifted) chunkHasBins = true;
        }
        const entry = `[${JSON.stringify(key)},${JSON.stringify(v)}]`;
        buf.push(entry);
        chars += entry.length;
        if ((keyHash(key) & (CHUNK_TARGET - 1)) === 0 || chars >= CHUNK_MAX_CHARS) close();
      }
      close();
      shell[k] = null;
      const t: HeadTable = { s, k, p: [] };
      tables.push(t);
      pending.push({ table: t, texts, bins });
      total += texts.length;
    }
  }

  // 3. Hash the chunks (cached text skips the digest).
  let done = 0;
  for (const { table, texts, bins } of pending) {
    for (const text of texts) {
      const raw = enc.encode(text);
      const h = cache?.text.get(text) ?? (await partHash(raw));
      nextText.set(text, h);
      table.p.push(h);
      add(h, 'json', raw);
      done++;
      if (onProgress && done % 100 === 0) onProgress(done, total);
    }
    if (bins.length) table.b = bins;
  }

  const head: SaveHead = { format: PARTS_FORMAT, v: PARTS_VERSION, root: headRoot, tables, bins: [...new Set(binHashes)] };
  const headRaw = enc.encode(JSON.stringify(head));
  if (cache) {
    cache.text = nextText;
    cache.bins = nextBins;
  }
  return { head, headRaw, headHash: await partHash(headRaw), parts };
};

/** Every part a head names (chunks and binary parts), without repeats. */
export const headRefs = (head: SaveHead): string[] => {
  const out = new Set<string>();
  for (const t of head.tables) for (const h of t.p) out.add(h);
  for (const h of head.bins) out.add(h);
  return [...out];
};

/** Why a parsed head is not one this build reads, or null. */
export const headError = (head: unknown): string | null => {
  const h = head as Partial<SaveHead> | null;
  if (!h || typeof h !== 'object' || h.format !== PARTS_FORMAT) return 'not a parts save head';
  if (typeof h.v !== 'number' || h.v > PARTS_VERSION) return `parts format v${String(h.v)} is newer than this build reads (v${PARTS_VERSION})`;
  if (!isPlainObject(h.root)) return 'a parts head needs a root object';
  if (!Array.isArray(h.tables) || !Array.isArray(h.bins)) return 'a parts head needs tables and bins';
  for (const t of h.tables) {
    if (!t || typeof t.k !== 'string' || !(t.s === null || typeof t.s === 'string') || !Array.isArray(t.p) || !t.p.every(isPartHash))
      return 'a parts head table is malformed';
    if (t.b !== undefined && !(Array.isArray(t.b) && t.b.every((i) => Number.isInteger(i) && i >= 0 && i < t.p.length)))
      return 'a parts head table names a chunk it does not have';
  }
  if (!h.bins.every(isPartHash)) return 'a parts head names a malformed binary part';
  return null;
};

// --- assemble ----------------------------------------------------------------------

/** Where assembly reads a part: a chunk's JSON text, or a binary part's bytes. */
export interface PartSource {
  json(hash: string): string | undefined;
  bin(hash: string): Uint8Array | undefined;
}

/** Put lifted strings back and drop escapes (`escaped`: the head is v2 or later, see PARTS_VERSION). */
const restoreBins = (v: unknown, b64: (hash: string) => string, escaped: boolean): unknown => {
  if (typeof v === 'string') {
    if (escaped && v.startsWith(ESC + ESC)) return v.slice(ESC.length);
    if (v.startsWith(BIN_MARK)) return b64(v.slice(BIN_MARK.length));
    return v;
  }
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) v[i] = restoreBins(v[i], b64, escaped);
    return v;
  }
  if (isPlainObject(v)) {
    for (const k of Object.keys(v)) v[k] = restoreBins(v[k], b64, escaped);
    return v;
  }
  return v;
};

/**
 * Rebuild what was saved from its head and parts. The result is a fresh
 * object (the head's root is not reused). Throws when a part is missing or
 * malformed.
 */
export const assembleSave = (head: SaveHead, source: PartSource): Record<string, unknown> => {
  const why = headError(head);
  if (why) throw new Error(`Invalid save: ${why}`);
  const root = JSON.parse(JSON.stringify(head.root)) as Record<string, unknown>;
  const b64Cache = new Map<string, string>();
  const b64 = (h: string): string => {
    let s = b64Cache.get(h);
    if (s === undefined) {
      const bytes = source.bin(h);
      if (!bytes) throw new Error(`Invalid save: binary part ${h} is missing`);
      s = base64Encode(bytes);
      b64Cache.set(h, s);
    }
    return s;
  };
  for (const t of head.tables) {
    const model = (t.s === null ? root : (root.models as Record<string, unknown> | undefined)?.[t.s]) as Record<string, unknown> | undefined;
    if (!isPlainObject(model) || !(t.k in model)) throw new Error(`Invalid save: table ${t.k} has no place in the head`);
    const table: Record<string, unknown> = {};
    const withBins = new Set(t.b ?? []);
    t.p.forEach((h, i) => {
      const text = source.json(h);
      if (text === undefined) throw new Error(`Invalid save: part ${h} is missing`);
      const entries = JSON.parse(text) as unknown;
      if (!Array.isArray(entries)) throw new Error(`Invalid save: part ${h} is not a chunk`);
      for (const e of entries) {
        if (!Array.isArray(e) || e.length !== 2 || typeof e[0] !== 'string') throw new Error(`Invalid save: part ${h} has a malformed entry`);
        const value = withBins.has(i) ? restoreBins(e[1], b64, head.v >= 2) : e[1];
        // JSON.parse makes "__proto__" an own key; so must this.
        if (e[0] === '__proto__') Object.defineProperty(table, e[0], { value, enumerable: true, writable: true, configurable: true });
        else table[e[0]] = value;
      }
    });
    model[t.k] = table;
  }
  return root;
};

// --- frames -------------------------------------------------------------------------
//
//   'PRM1'  then entries:  kind u8 | hash 16 bytes | length u32 LE | gzip bytes
//
// The head comes first. A save frame carries the head and the parts the server
// may lack; a load frame carries the head and every part it names.

const MAGIC = [0x50, 0x52, 0x4d, 0x31];
const ENTRY_HEADER = 1 + 16 + 4;

/** One compressed frame entry. */
export interface FrameEntry {
  kind: PartKind;
  hash: string;
  gz: Uint8Array;
}

const hashBytes = (hash: string): Uint8Array => {
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(hash.slice(i * 2, i * 2 + 2), 16);
  return out;
};

/** Concatenate compressed entries into one frame. */
export const frameOf = (entries: FrameEntry[]): Uint8Array => {
  let size = MAGIC.length;
  for (const e of entries) size += ENTRY_HEADER + e.gz.length;
  const out = new Uint8Array(size);
  out.set(MAGIC, 0);
  let at = MAGIC.length;
  const view = new DataView(out.buffer);
  for (const e of entries) {
    out[at] = KIND_CODE[e.kind];
    out.set(hashBytes(e.hash), at + 1);
    view.setUint32(at + 17, e.gz.length, true);
    out.set(e.gz, at + ENTRY_HEADER);
    at += ENTRY_HEADER + e.gz.length;
  }
  return out;
};

/** Whether `bytes` starts like a frame. */
export const isFrame = (bytes: Uint8Array): boolean => bytes.length >= 4 && MAGIC.every((b, i) => bytes[i] === b);

/**
 * Incremental frame reader: push bytes as they arrive, take whole entries
 * out. Throws on a malformed frame. The entries share no memory with what was
 * pushed. Pushed chunks are queued by reference until their bytes are taken
 * (a caller must not change a chunk after pushing it), and each byte is
 * copied once, into its entry, so a part of any size streams in linear time.
 */
export class FrameReader {
  /** Pushed chunks not yet consumed; the first `head` bytes of queue[0] are already taken. */
  private queue: Uint8Array[] = [];
  private head = 0;
  private pending = 0;
  private magicSeen = false;
  /** Copy the next `n` queued bytes out, consuming them when `consume`. */
  private take(n: number, consume: boolean): Uint8Array {
    const out = new Uint8Array(n);
    let got = 0;
    let qi = 0;
    let off = this.head;
    while (got < n) {
      const c = this.queue[qi];
      const k = Math.min(n - got, c.length - off);
      out.set(c.subarray(off, off + k), got);
      got += k;
      off += k;
      if (off === c.length) {
        qi++;
        off = 0;
      }
    }
    if (consume) {
      this.queue.splice(0, qi);
      this.head = off;
      this.pending -= n;
    }
    return out;
  }
  push(chunk: Uint8Array): FrameEntry[] {
    if (chunk.length) {
      this.queue.push(chunk);
      this.pending += chunk.length;
    }
    if (!this.magicSeen) {
      if (this.pending < 4) return [];
      if (!isFrame(this.take(4, false))) throw new Error('not a parts frame');
      this.take(4, true);
      this.magicSeen = true;
    }
    const out: FrameEntry[] = [];
    while (this.pending >= ENTRY_HEADER) {
      const header = this.take(ENTRY_HEADER, false);
      const kind = CODE_KIND[header[0]];
      if (!kind) throw new Error('a parts frame entry has an unknown kind');
      const len = new DataView(header.buffer).getUint32(17, true);
      if (this.pending - ENTRY_HEADER < len) break;
      this.take(ENTRY_HEADER, true);
      out.push({ kind, hash: hexOf(header.subarray(1, 17), 16), gz: this.take(len, true) });
    }
    return out;
  }
  /** Throws when the frame ended part-way through an entry (or before its magic). */
  end(): void {
    if (!this.magicSeen || this.pending) throw new Error('the parts frame is truncated');
  }
}

/** Every entry of a whole frame. */
export const readFrame = (bytes: Uint8Array): FrameEntry[] => {
  const r = new FrameReader();
  const out = r.push(bytes);
  r.end();
  return out;
};

/** Compress a split save into a frame: the head, then every part `include` accepts (all by default). */
export const encodeSaveFrame = async (split: SplitSave, include: (hash: string) => boolean = () => true): Promise<Uint8Array> => {
  const sent = split.parts.filter((p) => include(p.hash));
  // All compressions run at once (the runtime spreads them over its threads).
  const [headGz, ...gz] = await Promise.all([gzip(split.headRaw), ...sent.map((p) => gzip(p.raw))]);
  return frameOf([{ kind: 'head', hash: split.headHash, gz: headGz }, ...sent.map((p, i) => ({ kind: p.kind, hash: p.hash, gz: gz[i] }))]);
};

/** A decoded frame: its head and its parts, uncompressed. */
export interface DecodedFrame {
  head: SaveHead;
  headHash: string;
  json: Map<string, string>;
  bin: Map<string, Uint8Array>;
}

/**
 * Decode frame entries. `verify` checks each part's hash against its bytes
 * (the app's load verifies; the servers decode only what they checked or stored).
 */
export const decodeEntries = async (entries: FrameEntry[], verify = false): Promise<DecodedFrame> =>
  decodeRaw(entries, entries.map((e) => gunzip(e.gz)), verify);

/** Decode entries whose decompressions are already under way (`raws[i]` is entry i's). */
const decodeRaw = async (entries: FrameEntry[], raws: Promise<Uint8Array>[], verify: boolean): Promise<DecodedFrame> => {
  // Settle every decompression first, so a failed one never leaves the others unobserved.
  const settled = await Promise.allSettled(raws);
  const first = entries[0];
  if (!first || first.kind !== 'head') throw new Error('a parts frame starts with its head');
  const json = new Map<string, string>();
  const bin = new Map<string, Uint8Array>();
  let head: SaveHead | null = null;
  settled.forEach((r, i) => {
    if (r.status === 'rejected') throw new Error(`part ${entries[i].hash} is not readable`);
  });
  const plain = settled.map((r) => (r as PromiseFulfilledResult<Uint8Array>).value);
  // All digests at once (the runtime spreads them over its threads).
  const hashes = verify ? await Promise.all(plain.map((raw) => partHash(raw))) : null;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const raw = plain[i];
    if (hashes && hashes[i] !== e.hash) throw new Error(`part ${e.hash} does not match its hash`);
    if (e.kind === 'head') {
      if (head) throw new Error('a parts frame carries one head');
      const parsed = JSON.parse(dec.decode(raw)) as unknown;
      const why = headError(parsed);
      if (why) throw new Error(why);
      head = parsed as SaveHead;
    } else if (e.kind === 'json') json.set(e.hash, dec.decode(raw));
    else bin.set(e.hash, raw);
  }
  return { head: head as SaveHead, headHash: first.hash, json, bin };
};

/** What a frame holds, as the saved object. Throws when a named part is absent. */
export const assembleFrame = (f: DecodedFrame): Record<string, unknown> =>
  assembleSave(f.head, { json: (h) => f.json.get(h), bin: (h) => f.bin.get(h) });

/**
 * Read a frame from a stream (a fetch body), decompressing each entry as it
 * arrives, and assemble it. Returns the saved object and every part hash the
 * frame carried (the client's delta base). `here` is waited for once every
 * byte has come, before the parts are put together in one go.
 */
export const loadFrameStream = async (
  stream: ReadableStream<Uint8Array>,
  onProgress?: (entries: number, bytes: number) => void,
  here?: () => Promise<void>,
): Promise<{ root: Record<string, unknown>; head: SaveHead; parts: Set<string> }> => {
  const reader = stream.getReader();
  const fr = new FrameReader();
  const entries: FrameEntry[] = [];
  // Each entry starts decompressing the moment it has arrived, while the rest streams in.
  const raws: Promise<Uint8Array>[] = [];
  let bytes = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.length;
    for (const e of fr.push(value)) {
      if (!entries.length && e.kind !== 'head') throw new Error('a parts frame starts with its head');
      entries.push(e);
      raws.push(gunzip(e.gz));
    }
    onProgress?.(entries.length, bytes);
  }
  fr.end();
  // Verified: a part that does not match its hash is reported as such, not as a broken model.
  const decoded = decodeRaw(entries, raws, true);
  // Its failure is told below, also when it comes first.
  decoded.catch(() => undefined);
  await here?.();
  const f = await decoded;
  const root = assembleFrame(f);
  return { root, head: f.head, parts: new Set([...f.json.keys(), ...f.bin.keys()]) };
};
