/**
 * Pure, Workers-runtime-free logic for the production save/load/notes endpoints
 * (worker/index.ts). Split out so it can be unit tested with plain Vitest —
 * no Durable Object / SQLite / `cloudflare:workers` runtime required (see
 * tests/workerLogic.test.ts). Everything here is a plain function over plain
 * values; the runtime-specific glue (Durable Object storage, request/response
 * plumbing) stays in worker/index.ts.
 *
 * Context: production save/load once used one hardcoded Durable Object
 * ("demo"), so every visitor shared and could overwrite the same project,
 * unauthenticated, with no rate limit. Real login (worker/authLogic.ts) has
 * replaced that: there's one canonical shared project, gated on an
 * authenticated Save instead of per-visitor buckets.
 */
import { signOffError, type SignableIssue } from '../src/core/review/signoff';
import { normalizeCorrection } from '../src/core/review/types';
import {
  assembleFrame,
  decodeEntries,
  gunzip,
  headError,
  headRefs,
  partHash,
  PARTS_MIME,
  readFrame,
  type FrameEntry,
  type SaveHead,
} from '../src/core/persistence/saveParts';

/** The one Durable Object instance backing the shared project, notes, and perf log. */
export const DEFAULT_PROJECT_DO_NAME = 'demo';

/**
 * Online save size ceiling (in UTF-16 chars ≈ bytes for JSON). Saves are split
 * across SQLite rows (see {@link splitSaveChunks}), so the old per-value 2 MB
 * DO limit no longer applies; this ceiling exists to stay comfortably under
 * the 32 MiB Durable Object RPC cap (the whole body crosses the Worker→DO RPC
 * boundary as one string) and to bound storage burn from the save history.
 */
export const MAX_SAVE_BYTES = 25_000_000;

/**
 * Max UTF-16 chars per stored chunk. The DO SQLite backend caps one value at
 * 2 MB of UTF-8 BYTES; 500K chars is safe even if every char encoded to the
 * 4-byte worst case.
 */
export const SAVE_CHUNK_CHARS = 500_000;

/** Newest save versions kept; older ones are pruned on each save so a full
 *  history of multi-MB saves can't creep toward the DO storage allowance. */
export const SAVE_KEEP = 100;

/**
 * Bodies up to this size are fully JSON.parsed as a malformed-payload guard.
 * Bigger ones get only a cheap structural check: parsing tens of MB of JSON
 * would eat the Worker's CPU budget, and writes are owner-authenticated
 * anyway — the parse is a tripwire, not a security boundary.
 */
export const FULL_PARSE_LIMIT = 4_000_000;

/**
 * Split a save body into storage-sized chunks, never splitting a surrogate
 * pair (a lone surrogate is not valid UTF-8, and the SQLite layer would mangle
 * it — corrupting the save on reassembly). Joining the chunks reproduces the
 * body exactly.
 */
export const splitSaveChunks = (body: string, chunkChars: number = SAVE_CHUNK_CHARS): string[] => {
  const chunks: string[] = [];
  let start = 0;
  while (start < body.length) {
    let end = Math.min(start + chunkChars, body.length);
    // A high surrogate at the boundary belongs with the low surrogate after it.
    if (end < body.length) {
      const c = body.charCodeAt(end - 1);
      if (c >= 0xd800 && c <= 0xdbff) end -= 1;
    }
    if (end <= start) end = Math.min(start + 2, body.length); // degenerate chunkChars guard
    chunks.push(body.slice(start, end));
    start = end;
  }
  return chunks;
};

/**
 * Validate a POSTed save payload. Returns an error message, or null when the
 * payload is acceptable. Small bodies are fully parsed; large ones only get a
 * structural check (see {@link FULL_PARSE_LIMIT}).
 */
export const validateSavePayload = (
  body: string,
  maxBytes: number = MAX_SAVE_BYTES,
  fullParseLimit: number = FULL_PARSE_LIMIT,
): string | null => {
  if (body.length > maxBytes) return `save is ${body.length} bytes; online limit is ${maxBytes}`;
  if (body.length <= fullParseLimit) {
    try {
      JSON.parse(body);
    } catch {
      return 'save payload is not valid JSON';
    }
    return null;
  }
  if (!(body.trimStart().startsWith('{') && body.trimEnd().endsWith('}'))) {
    return 'save payload does not look like a JSON object';
  }
  return null;
};

// --- parts saves (incremental scale, stage 14) --------------------------------
//
// A save posted as a parts frame (src/core/persistence/saveParts.ts): a
// gzip-compressed head plus the parts the client believes the project lacks.
// The store keeps each part once under its hash and a version as its head, so
// versions share unchanged parts. JSON saves (scripts, older tabs) still land
// as before; a load answers a parts frame only to a client that asks for one.

export { PARTS_MIME };

/** Bytes per SQLite row of a stored part (the backend caps one value at 2 MB). */
export const SAVE_PART_CHUNK_BYTES = 1_000_000;

/** A checked parts save: its head, every part the head names, and the frame entries to store. */
export type PartsSaveCheck =
  | { ok: true; headHash: string; refs: string[]; entries: FrameEntry[] }
  | { ok: false; error: string };

/**
 * Check a POSTed parts frame. The head is always decompressed, hash-checked
 * and parsed. Every part the frame carries must be one the head names, under
 * the kind the head names it as (json for a table chunk, bin for a lifted
 * payload), and must match its hash; JSON parts are also parsed while their
 * uncompressed total stays within `verifyLimit` (the Worker CPU budget, as for
 * JSON saves). The store keeps a part once for every version, so nothing
 * unverified may reach it (stage 14 review, round 2).
 */
export const checkPartsSave = async (
  bytes: Uint8Array,
  maxBytes: number = MAX_SAVE_BYTES,
  verifyLimit: number = FULL_PARSE_LIMIT,
): Promise<PartsSaveCheck> => {
  if (bytes.length > maxBytes) return { ok: false, error: `save is ${bytes.length} bytes; online limit is ${maxBytes}` };
  let entries: FrameEntry[];
  try {
    entries = readFrame(bytes);
  } catch (err) {
    return { ok: false, error: `save frame: ${(err as Error).message}` };
  }
  const first = entries[0];
  if (!first || first.kind !== 'head') return { ok: false, error: 'a parts save starts with its head' };
  if (entries.slice(1).some((e) => e.kind === 'head')) return { ok: false, error: 'a parts save carries one head' };
  let head: SaveHead;
  try {
    const raw = await gunzip(first.gz);
    if ((await partHash(raw)) !== first.hash) return { ok: false, error: 'the save head does not match its hash' };
    const parsed = JSON.parse(new TextDecoder().decode(raw)) as unknown;
    const why = headError(parsed);
    if (why) return { ok: false, error: why };
    head = parsed as SaveHead;
  } catch {
    return { ok: false, error: 'the save head is not readable' };
  }
  const refs = headRefs(head);
  // The kind the head gives each part: a chunk is JSON, a lifted payload binary.
  const jsonRefs = new Set(head.tables.flatMap((t) => t.p));
  const binRefs = new Set(head.bins);
  let parsed = 0;
  for (const e of entries.slice(1)) {
    const asJson = jsonRefs.has(e.hash);
    const asBin = binRefs.has(e.hash);
    if (!asJson && !asBin) return { ok: false, error: `part ${e.hash} is not named by the save head` };
    // A stored part is shared by every later version that names it, so one
    // stored under the wrong kind or the wrong bytes would break them all.
    if ((e.kind === 'json' && !asJson) || (e.kind === 'bin' && !asBin))
      return { ok: false, error: `part ${e.hash} is sent as ${e.kind}, but the save head names it as ${asJson ? 'json' : 'bin'}` };
    if (!(e.gz[0] === 0x1f && e.gz[1] === 0x8b)) return { ok: false, error: `part ${e.hash} is not gzip` };
    let raw: Uint8Array;
    try {
      raw = await gunzip(e.gz);
    } catch {
      return { ok: false, error: `part ${e.hash} is not readable` };
    }
    // Every part's hash is checked, whatever the frame weighs (native gunzip
    // and SHA-256; a delta carries few parts). Only the JSON parse, which
    // runs in JS, stops at `verifyLimit`, as for JSON saves.
    if ((await partHash(raw)) !== e.hash) return { ok: false, error: `part ${e.hash} does not match its hash` };
    if (e.kind === 'json' && parsed <= verifyLimit) {
      parsed += raw.length;
      try {
        JSON.parse(new TextDecoder().decode(raw));
      } catch {
        return { ok: false, error: `part ${e.hash} is not readable` };
      }
    }
  }
  return { ok: true, headHash: first.hash, refs, entries };
};

/** Whether a request's Accept header asks for a parts frame. */
export const acceptsParts = (accept: string | null | undefined): boolean =>
  (accept ?? '').split(',').some((a) => a.split(';')[0].trim().toLowerCase() === PARTS_MIME);

/** Whether a request body is a parts frame (by its Content-Type). */
export const isPartsBody = (contentType: string | null | undefined): boolean =>
  (contentType ?? '').split(';')[0].trim().toLowerCase() === PARTS_MIME;

/**
 * Bytes of the load frame of a save whose parts (its head among them, each
 * once) are `gzSizes` bytes compressed: what a load returns over the DO RPC.
 * A parts save is refused when this passes MAX_SAVE_BYTES, so the ceiling
 * bounds the whole save a version names, as it did for JSON saves, and a
 * project can never grow by deltas past what a load can carry.
 */
export const partsFrameBytes = (gzSizes: Iterable<number>): number => {
  let n = 4;
  for (const s of gzSizes) n += 21 + s;
  return n;
};

/** The error for a parts save whose whole frame passes the ceiling (answered as 413). */
export const partsSaveTooLarge = (bytes: number, maxBytes: number = MAX_SAVE_BYTES): string | null =>
  bytes > maxBytes ? `the save is ${bytes} bytes compressed; online limit is ${maxBytes}` : null;

/** A gzip member's uncompressed size, from its trailer (ISIZE, mod 2^32). */
export const gzipRawSize = (gz: Uint8Array): number =>
  gz.length < 18 ? 0 : (gz[gz.length - 4] | (gz[gz.length - 3] << 8) | (gz[gz.length - 2] << 16) | (gz[gz.length - 1] << 24)) >>> 0;

/**
 * About how many chars the JSON of a parts frame takes, from the gzip
 * trailers alone (nothing decompressed): JSON parts at their size, binary
 * parts as base64 (4/3).
 */
export const frameJsonEstimate = (entries: FrameEntry[]): number =>
  entries.reduce((n, e) => n + (e.kind === 'bin' ? Math.ceil(gzipRawSize(e.gz) / 3) * 4 : gzipRawSize(e.gz)), 0);

/**
 * The saved JSON a parts frame holds (compact), for a client that did not ask
 * for parts; null when it would pass `maxChars` (the JSON ceiling a JSON save
 * had), since building it would need several times that in Worker memory.
 */
export const jsonOfFrame = async (frame: Uint8Array, maxChars: number = MAX_SAVE_BYTES): Promise<string | null> => {
  const entries = readFrame(frame);
  if (frameJsonEstimate(entries) > maxChars) return null;
  return JSON.stringify(assembleFrame(await decodeEntries(entries)));
};

/** The 422 body when a parts save names parts the store does not have (the client resends them). */
export const missingPartsBody = (missing: string[]) => ({
  ok: false as const,
  missingParts: missing,
  error: `the save names ${missing.length} part(s) this project does not have; send them`,
});

// --- save base version (optimistic concurrency) -------------------------------
//
// The app sends the version it opened (or last saved) as `X-Base-Version`; the
// save lands only while that is still the newest save of the target project,
// else 409 with the current version, so a stale tab never overwrites newer
// work. 0 means "the project had no save when I opened it". A save with no
// header is unchecked: scripts and the headless kit keep working as before.

export const BASE_VERSION_HEADER = 'X-Base-Version';

/** The base version from the header: null when absent, 'bad' when malformed. */
export const parseBaseVersion = (value: string | null | undefined): number | null | 'bad' => {
  const v = value?.trim();
  if (!v) return null;
  return /^(0|[1-9][0-9]{0,14})$/.test(v) ? Number(v) : 'bad';
};

/** Whether a save made from `base` would overwrite a newer save (`current`, 0 = none). */
export const isStaleBase = (base: number | null, current: number): boolean => base !== null && base !== current;

/** The 409 body for a stale base. */
export const staleSaveBody = (base: number, current: number) => ({
  ok: false as const,
  conflict: true as const,
  baseVersion: base,
  currentVersion: current,
  error: `a newer save exists (v${current}); this copy was opened at v${base}`,
});

// --- project scoping (P1) ---------------------------------------
//
// Each project needs isolated storage, and the review flywheel needs projects as first-class server entities. A request may
// carry an `X-Project-Id` header: absent/empty keeps the legacy shared DO
// ("demo", unchanged production behaviour); a valid slug maps to its own
// Durable Object named `project:<slug>` (the prefix guarantees no collision
// with the legacy name). Auth endpoints deliberately DON'T scope — the users
// table lives only in the default DO, otherwise every fresh project DO would
// expose an open /api/auth/setup.

/** Lowercase slug, 3–64 chars, starts alphanumeric: `example-project`. */
const PROJECT_ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;

export const projectDoName = (
  header: string | null | undefined,
): { ok: true; name: string } | { ok: false; error: string } => {
  const id = header?.trim();
  if (!id) return { ok: true, name: DEFAULT_PROJECT_DO_NAME };
  if (!PROJECT_ID_RE.test(id)) {
    return { ok: false, error: 'X-Project-Id must be a lowercase slug (3-64 chars: a-z, 0-9, -)' };
  }
  return { ok: true, name: `project:${id}` };
};

/**
 * Where an unscoped (no `X-Project-Id`) save / load-latest goes (K-45 B): a
 * signed-in user's own private project (`user:<name>`, prefix distinct from
 * `project:` and the legacy "demo"), so testing job files never leaks to the
 * public demo; visitors use the shared demo. `target=demo` on a signed-in save
 * publishes to the shared demo deliberately.
 */
export const unscopedSaveDoName = (username: string | null, target: string | null): string =>
  username && target !== 'demo' ? `user:${username.trim().toLowerCase()}` : DEFAULT_PROJECT_DO_NAME;

/**
 * Where a signed-in account's unscoped save / load goes: its own private
 * project (the name stored on the account, set once when it is created), or
 * the shared demo when `target=demo` publishes deliberately. Signed out: the demo.
 */
export const privateSaveDoName = (projectDo: string | null, target: string | null): string =>
  projectDo && target !== 'demo' ? projectDo : DEFAULT_PROJECT_DO_NAME;

// --- projects (an account's own, listed on the Projects page) --------------------
//
// Each account owns any number of projects; each project's saves and issues
// live in their own Durable Object. A request picks one with the
// `X-Ownplan-Project: <id>` header; without it the account's first project
// (its private project from before projects existed) is used, as before.

export const PROJECT_HEADER = 'X-Ownplan-Project';
export const MAX_PROJECT_NAME = 80;
/** Projects one account keeps, archived ones included (a guard, not a plan limit). */
export const MAX_PROJECTS_PER_ACCOUNT = 200;

/** The Durable Object of a project created on the Projects page (prefix distinct from user:, member:, project:, demo). */
export const projectStoreName = (id: number): string => `p:${id}`;

/** A project id from the header: null when absent, 'bad' when malformed. */
export const parseProjectHeader = (value: string | null): number | null | 'bad' => {
  const v = value?.trim();
  if (!v) return null;
  return /^[1-9][0-9]{0,9}$/.test(v) ? Number(v) : 'bad';
};

/** A cleaned project name, or null when it is empty or too long. */
export const cleanProjectName = (name: unknown): string | null => {
  if (typeof name !== 'string') return null;
  const n = name.replace(/\s+/g, ' ').trim();
  return n.length >= 1 && n.length <= MAX_PROJECT_NAME ? n : null;
};

// --- permissions (one place) ---------------------------------------------------
//
// Step 1 of multi-user access: an owner and members. Every route asks `can`
// instead of checking roles itself, so shared projects (step 2) extend one
// table rather than many routes.

export type Permission =
  | 'saveOwnProject' // Save and load your private project, record issues in it
  | 'writeFeedback' // corrections, events, perf samples
  | 'publishDemo' // overwrite the public demo every visitor loads
  | 'writeScopedProject' // Save into a named project (X-Project-Id)
  | 'manageAccounts' // invite, disable, sign out other accounts
  | 'replaceFeedback' // rewrite Dev Notes freely, clear the perf log, post as any author
  | 'useAgentTransport' // /api/agent: spends the Anthropic key
  | 'readScopedProject' // Load a named project (X-Project-Id) and its issue ledger
  | 'readLedgers' // Read the /api/events and /api/corrections ledgers
  | 'library' // Add and delete models in the public model library
  | 'requests'; // Read and file Requests (the notes list and its images)

const ROLE_PERMISSIONS: Record<'owner' | 'member', readonly Permission[]> = {
  owner: [
    'saveOwnProject',
    'writeFeedback',
    'publishDemo',
    'writeScopedProject',
    'readScopedProject',
    'readLedgers',
    'manageAccounts',
    'replaceFeedback',
    'useAgentTransport',
    'library',
    'requests',
  ],
  member: ['saveOwnProject', 'writeFeedback'],
};

/**
 * What the owner may switch on for one member, on top of the role (stored on
 * the account as a comma list, `users.grants`). Everything else stays with the role.
 */
export const GRANTABLE: readonly Permission[] = ['requests'];

/** A grants list as stored: the grantable names in `wanted`, comma separated. */
export const cleanGrants = (wanted: readonly string[]): string => GRANTABLE.filter((g) => wanted.includes(g)).join(',');

// The add-only rule of a member's Requests write lives with the thread model.
export { memberNotesChangeError } from './notes';

/** Correction records a member may post: authored as themselves, never as the agent or evaluator. */
export const memberCorrectionsError = (records: unknown[], username: string): string | null => {
  for (const r of records) {
    const a = (r && typeof r === 'object' ? (r as { author?: { name?: unknown; role?: unknown } }).author : undefined) ?? {};
    if (a.role !== 'user' && a.role !== 'reviewer') return 'a member records corrections as a user or reviewer only';
    if (a.name !== username) return 'a correction carries its author: your own username';
  }
  return null;
};

/** Why a correction batch cannot be read back, or null: every record needs a string id and content. */
export const correctionsPayloadError = (records: unknown[]): string | null =>
  records.some((r) => normalizeCorrection(r) === null) ? 'a correction needs a string id and content' : null;

/** Whether an account with `role` may do `what`; no account may do nothing here. */
export const can = (role: string | null | undefined, what: Permission, grants = ''): boolean =>
  !!role &&
  ((ROLE_PERMISSIONS[role as 'owner' | 'member'] ?? []).includes(what) ||
    (role === 'member' && GRANTABLE.includes(what) && grants.split(',').includes(what)));

/** Accounts the app holds while anyone may register; past it a new person needs an invite. */
export const MAX_OPEN_ACCOUNTS = 500;

// --- login throttle --------------------------------------------------------------

export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_MAX_FAILURES = 10;

/**
 * The throttle keys for a sign-in attempt. The username key is paired with
 * the address, so failures from elsewhere can never lock the real person out
 * of their own address; the address key alone damps one source guessing many
 * names.
 */
export const loginKeys = (username: string, ip: string): string[] => [
  `user:${username.trim().toLowerCase()}|ip:${ip}`,
  `ip:${ip}`,
];

/**
 * Failed sign-ins per key (see loginKeys) in a sliding window.
 * Pure: the caller keeps `failures` on the Durable Object instance (it resets
 * on eviction, which is fine for brute-force damping). Returns whether any key
 * is over the limit, and the pruned map.
 */
export const loginBlocked = (
  failures: Record<string, number[]>,
  keys: string[],
  now: number,
  windowMs: number = LOGIN_WINDOW_MS,
  max: number = LOGIN_MAX_FAILURES,
): boolean =>
  keys.some((k) => (failures[k] ?? []).filter((t) => now - t < windowMs).length >= (k.startsWith('ip:') ? max * LOGIN_ADDRESS_FACTOR : max));

/** An address alone (an office behind one connection) may fail this many times more than one name from it. */
export const LOGIN_ADDRESS_FACTOR = 3;

/** Record one failed sign-in against each key, pruning old entries. */
export const noteLoginFailure = (
  failures: Record<string, number[]>,
  keys: string[],
  now: number,
  windowMs: number = LOGIN_WINDOW_MS,
): Record<string, number[]> => {
  const next = { ...failures };
  for (const k of keys) next[k] = [...(next[k] ?? []).filter((t) => now - t < windowMs), now];
  return next;
};

// --- append-only event/correction ledgers (P1) -------------------
//
// ActionEvents (one per store commit) and CorrectionRecords (review findings,
// evaluator deficiencies, human redlines) are the flywheel's raw data. Both
// ledgers are append-only by design — there is no update or delete endpoint;
// a correction's resolution is a later record referencing the original id.
// Retention: deliberately unpruned (unlike saves/perf) — this data is the
// point of the platform; revisit storage budgeting when volume demands it.

export const MAX_EVENTS_BYTES = 1_000_000; // one POSTed batch
export const MAX_CORRECTIONS_BYTES = 500_000; // one POSTed batch
export const LEDGER_PAGE = 500; // newest rows returned by the debug GETs

/**
 * Validate a POSTed JSON-array batch (notes replacement, perf samples, event
 * and correction appends all share this shape). Returns the parsed array, or
 * an error message.
 */
export const parseJsonArrayPayload = (
  body: string,
  maxBytes: number,
  label: string,
): { ok: true; items: unknown[] } | { ok: false; error: string } => {
  if (body.length > maxBytes) {
    return { ok: false, error: `${label} batch is ${body.length} bytes; limit is ${maxBytes}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { ok: false, error: `${label} payload is not valid JSON` };
  }
  if (!Array.isArray(parsed)) return { ok: false, error: `${label} payload must be a JSON array` };
  return { ok: true, items: parsed };
};

// --- issue ledger (S9; D8 B, DM-51 / DM-53, OQ-27 A) -------------------------
//
// The add-only record of every Issue, outside the project save: one ledger per
// project, in the same Durable Object as that project's saves. Same contract
// as the dev middleware (vite.config.ts): records POST in seq order, their
// files PUT first under their own sha256. Nothing edits or deletes.

/** One issued file (a PDF, a snapshot); bounded by the 32 MiB DO RPC cap. */
export const MAX_ISSUE_FILE_BYTES = 25_000_000;
/** Bytes per SQLite row of a stored file (the backend caps one value at 2 MB). */
export const ISSUE_FILE_CHUNK_BYTES = 1_000_000;
/** One POSTed issue record (its files travel separately). */
export const MAX_ISSUE_RECORD_BYTES = 1_000_000;

const SHA256_RE = /^[0-9a-f]{64}$/;

/** The sha256 a `/api/issues/files/<sha>` path names, or null. */
export const issueFilePath = (pathname: string): string | null => {
  const m = /^\/api\/issues\/files\/([0-9a-f]{64})$/.exec(pathname);
  return m ? m[1] : null;
};

/** Split file bytes into row-sized pieces (an empty file is one empty piece). */
export const splitIssueFile = (bytes: Uint8Array, chunk: number = ISSUE_FILE_CHUNK_BYTES): Uint8Array[] => {
  if (bytes.length === 0) return [bytes];
  const out: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += chunk) out.push(bytes.subarray(i, i + chunk));
  return out;
};

/** Lowercase hex of a digest. */
export const hexOf = (digest: ArrayBuffer): string =>
  [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');

// --- note images (Dev Note 2026-11-10: paste images into requests) -----------
//
// Images pasted into a Dev Notes message are stored beside the notes, in the
// same Durable Object, under their own sha256 (so a repeat paste is the same
// image) and chunked like issue files. A message lists them by hash in
// `images`. GET and PUT take the Requests permission, like /api/notes.
// An image no message references is pruned a day after upload, which leaves
// time for the notes PUT that follows the upload.

/** One pasted image (screenshots are well under this). */
export const MAX_NOTE_IMAGE_BYTES = 5_000_000;
/** Images one message may carry. */
export const MAX_NOTE_IMAGES_PER_MESSAGE = 8;
/** An unreferenced image older than this is pruned on the next notes PUT. */
export const NOTE_IMAGE_GRACE_MS = 24 * 60 * 60 * 1000;
/** All note images one store may hold; an upload past it is refused. */
export const MAX_NOTE_IMAGES_TOTAL_BYTES = 200_000_000;
/** Image types a note may carry (each renders in an <img>). */
export const NOTE_IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** The sha256 a note-image URL names, or null for any other path. */
export const noteImagePath = (pathname: string): string | null => {
  const m = /^\/api\/note-images\/([0-9a-f]{64})$/.exec(pathname);
  return m ? m[1] : null;
};

/** The image MIME type of an upload, or null when it is not an allowed image. */
export const noteImageType = (contentType: string | null): string | null => {
  const t = (contentType ?? '').split(';')[0].trim().toLowerCase();
  return NOTE_IMAGE_TYPES.includes(t) ? t : null;
};

/** Every image hash the notes' messages reference. */
export const noteImageRefs = (notes: unknown[]): Set<string> => {
  const out = new Set<string>();
  for (const n of notes) {
    const msgs = (n as { messages?: unknown })?.messages;
    if (!Array.isArray(msgs)) continue;
    for (const m of msgs) {
      const imgs = (m as { images?: unknown })?.images;
      if (Array.isArray(imgs)) for (const i of imgs) if (typeof i === 'string') out.add(i);
    }
  }
  return out;
};

/** Why a notes payload's `images` lists are malformed, or null when they are fine. */
export const noteImagesError = (notes: unknown[]): string | null => {
  for (const n of notes) {
    const msgs = (n as { messages?: unknown })?.messages;
    if (!Array.isArray(msgs)) continue;
    for (const m of msgs) {
      const imgs = (m as { images?: unknown })?.images;
      if (imgs === undefined) continue;
      if (!Array.isArray(imgs)) return 'a message images field must be a list';
      // The panel writes images only when there are some, and always a text
      // (maybe empty): anything else would read back changed and trip the
      // member check on the next save.
      if (imgs.length === 0) return 'leave images out when there are none';
      if (typeof (m as { text?: unknown }).text !== 'string') return 'a message with images needs a text field';
      if (imgs.length > MAX_NOTE_IMAGES_PER_MESSAGE)
        return `a message carries at most ${MAX_NOTE_IMAGES_PER_MESSAGE} images`;
      if (imgs.some((i) => typeof i !== 'string' || !/^[0-9a-f]{64}$/.test(i))) return 'an image reference must be a sha256';
    }
  }
  return null;
};

// --- model library ------------------------------------------------------------
//
// Free 3D models anyone can place from the app. Each entry is one zip (the
// model file plus its textures), stored in the default Durable Object and
// chunked across rows like issue files. Listing and download are public; only
// the owner or the agent token adds or deletes. The content never enters the
// repository: it exists only in Worker storage.

/** One library zip; bounded by the 32 MiB DO RPC cap, like a save. */
export const MAX_LIBRARY_ZIP_BYTES = 25_000_000;
export const MAX_LIBRARY_NAME = 80;
export const MAX_LIBRARY_CATEGORY = 40;

export interface LibraryItem {
  id: string;
  name: string;
  category: string;
  bytes: number;
  addedAt: string;
}

/** Whether the bytes open with a zip local-file header (PK\x03\x04). */
export const isZip = (bytes: Uint8Array): boolean =>
  bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

/** A name or category trimmed, with control characters dropped. */
export const cleanLibraryText = (v: string | null | undefined): string =>
  // eslint-disable-next-line no-control-regex
  (v ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();

/** Why a library upload's name and category are unusable, or null. */
export const libraryMetaError = (name: string, category: string): string | null => {
  if (name.length < 1 || name.length > MAX_LIBRARY_NAME) return `a name is 1-${MAX_LIBRARY_NAME} characters`;
  if (category.length < 1 || category.length > MAX_LIBRARY_CATEGORY)
    return `a category is 1-${MAX_LIBRARY_CATEGORY} characters`;
  return null;
};

/** Why a library upload's bytes are unusable, or null. */
export const libraryZipError = (bytes: Uint8Array): string | null => {
  if (bytes.length === 0) return 'the upload is empty';
  if (bytes.length > MAX_LIBRARY_ZIP_BYTES) return `a model is ${bytes.length} bytes; limit is ${MAX_LIBRARY_ZIP_BYTES}`;
  if (!isZip(bytes)) return 'a model must be uploaded as a zip';
  return null;
};

const LIBRARY_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * A library id: a slug of the name plus a random suffix (collision-safe: the
 * store retries on a taken id). `rand` yields 0..1 (Math.random in the Worker).
 */
export const libraryId = (name: string, rand: () => number = Math.random): string => {
  const slug =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/g, '') || 'model';
  let suffix = '';
  for (let i = 0; i < 6; i++) suffix += Math.floor(rand() * 36).toString(36);
  return `${slug}-${suffix}`;
};

/** The id a `/api/library/<id>` path names, or null. */
export const libraryItemPath = (pathname: string): string | null => {
  const m = /^\/api\/library\/([^/]+)$/.exec(pathname);
  return m && LIBRARY_ID_RE.test(m[1]) ? m[1] : null;
};

/** Library entries sorted by category, then name (case-insensitive), then id. */
export const sortLibrary = <T extends Pick<LibraryItem, 'id' | 'name' | 'category'>>(items: T[]): T[] => {
  const cmp = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' });
  return [...items].sort((a, b) => cmp(a.category, b.category) || cmp(a.name, b.name) || a.id.localeCompare(b.id));
};

export type IssueRecordCheck =
  | { ok: true; id: string; seq: number; blobs: string[] }
  | { ok: false; status: 400 | 409; error: string; expected?: number; missing?: unknown[] };

/**
 * Check one POSTed issue record against the ledger: it needs a string id and a
 * numeric seq, its id is new, its seq follows the last one, and every file it
 * names (its files and its snapshot) is already stored. The answers match the
 * dev middleware word for word.
 */
export const checkIssueRecord = (
  body: string,
  ledger: { hasId: (id: string) => boolean; lastSeq: number; hasFile: (sha: string) => boolean },
): IssueRecordCheck => {
  if (body.length > MAX_ISSUE_RECORD_BYTES) {
    return { ok: false, status: 400, error: `an issue record is ${body.length} bytes; limit is ${MAX_ISSUE_RECORD_BYTES}` };
  }
  let rec: { id?: unknown; seq?: unknown; files?: { blobId?: unknown }[]; snapshot?: { blobId?: unknown } };
  try {
    rec = JSON.parse(body);
  } catch {
    return { ok: false, status: 400, error: 'an issue record is not valid JSON' };
  }
  if (typeof rec?.id !== 'string' || typeof rec.seq !== 'number') {
    return { ok: false, status: 400, error: 'Error: an issue needs an id and a seq' };
  }
  if (ledger.hasId(rec.id)) return { ok: false, status: 409, error: `issue ${rec.id} is already recorded` };
  const expected = ledger.lastSeq + 1;
  if (rec.seq !== expected) return { ok: false, status: 409, error: `the next issue is number ${expected}`, expected };
  const named = [...(Array.isArray(rec.files) ? rec.files : []).map((f) => f?.blobId), rec.snapshot?.blobId];
  const missing = named.filter((b) => typeof b !== 'string' || !SHA256_RE.test(b) || !ledger.hasFile(b));
  if (missing.length) return { ok: false, status: 400, error: 'a file the issue names is not stored', missing };
  return { ok: true, id: rec.id, seq: rec.seq, blobs: named as string[] };
};

// --- issue sign-offs (G37) -----------------------------------------------------
//
// A reviewer's sign-off on an issue: append-only rows beside the issue ledger,
// in the same store. The record names the issue and the SHA-256 of every file
// it issued (src/core/review/signoff.ts); the check below holds it to the
// ledger, so a sign-off can only name bytes that were actually issued.

export const MAX_SIGN_OFF_BYTES = 50_000;

/** The sign-off ledger's path. */
export const SIGN_OFFS_PATH = '/api/issues/signoffs';

export type SignOffCheck = { ok: true; id: string } | { ok: false; status: 400 | 409; error: string };

/**
 * Check one POSTed sign-off: valid JSON within the size cap, a new id, and a
 * record `signOffError` accepts against the issue it names (`issueBody` reads
 * an issue's stored JSON by id).
 */
export const checkSignOffBody = (
  body: string,
  ledger: { issueBody: (id: string) => string | null; hasId: (id: string) => boolean },
  account: string | undefined,
): SignOffCheck => {
  if (body.length > MAX_SIGN_OFF_BYTES) return { ok: false, status: 400, error: `a sign-off is ${body.length} bytes; limit is ${MAX_SIGN_OFF_BYTES}` };
  let rec: unknown;
  try {
    rec = JSON.parse(body);
  } catch {
    return { ok: false, status: 400, error: 'a sign-off is not valid JSON' };
  }
  const issueById = (id: string): SignableIssue | null => {
    const b = ledger.issueBody(id);
    if (!b) return null;
    try {
      return JSON.parse(b) as SignableIssue;
    } catch {
      return null;
    }
  };
  const why = signOffError(rec, issueById, account);
  if (why) return { ok: false, status: 400, error: why };
  const id = (rec as { id: string }).id;
  if (ledger.hasId(id)) return { ok: false, status: 409, error: `sign-off ${id} is already recorded` };
  return { ok: true, id };
};

// --- project subdomains (concept demo, 2026-11-20) ---------------------------------
//
// A project can have its own address under the deployment's domain:
// `<slug>.<PROJECT_DOMAIN>` (the Worker's PROJECT_DOMAIN variable; unset means
// only local hosts) and `<slug>.localhost` on wrangler dev. The root of
// such a host shows the project's workspace page, a static file published at
// `/project/<slug>/` (public/project/<slug>/index.html). Every other path on the
// host behaves as on the main domain, so the app and the API stay reachable.

const PROJECT_HOST_RE = /^([a-z0-9][a-z0-9-]{1,62})\.(.+)$/;
/** Subdomains that are never a project. */
const RESERVED_PROJECT_HOSTS: ReadonlySet<string> = new Set(['www', 'app', 'api', 'design']);

/**
 * The project slug a hostname names, or null on the main domain and on reserved
 * names. `projectDomain` is the deployment's own domain (e.g. "example.com");
 * `<slug>.localhost` always counts.
 */
export const projectSlugFromHost = (hostname: string, projectDomain?: string): string | null => {
  const m = PROJECT_HOST_RE.exec(hostname.trim().toLowerCase());
  if (!m || RESERVED_PROJECT_HOSTS.has(m[1])) return null;
  const domain = projectDomain?.trim().toLowerCase();
  if (m[2] !== 'localhost' && (!domain || m[2] !== domain)) return null;
  return m[1];
};

/** Where a project's workspace page is published. */
export const projectPagePath = (slug: string): string => `/project/${slug}/`;

export const RATE_LIMIT_WINDOW_MS = 60_000;
export const RATE_LIMIT_MAX_WRITES = 30;

/**
 * Sliding-window rate check: drop timestamps outside the window, then check
 * whether one more write is still under the limit. Returns the pruned
 * timestamp list (the caller stores it back) and whether the write is allowed.
 * Pure — the in-memory timestamp array lives on the Durable Object instance
 * (reset on eviction, which is fine for basic abuse prevention, not a durable
 * audit log).
 */
export const checkRateLimit = (
  timestamps: number[],
  now: number,
  windowMs: number = RATE_LIMIT_WINDOW_MS,
  maxWrites: number = RATE_LIMIT_MAX_WRITES,
): { allowed: boolean; timestamps: number[] } => {
  const pruned = timestamps.filter((t) => now - t < windowMs);
  const allowed = pruned.length < maxWrites;
  return { allowed, timestamps: allowed ? [...pruned, now] : pruned };
};
