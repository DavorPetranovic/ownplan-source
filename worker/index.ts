/**
 * Production Worker: serves the static app and provides the same
 * `/api/save` + `/api/load-latest` endpoints the Vite dev middleware gives us
 * locally (see vite.config.ts), so the deployed app can persist the shared
 * scene online.
 *
 * Storage is one SQLite-backed Durable Object (`worker/logic.ts:
 * DEFAULT_PROJECT_DO_NAME`, "demo") — free plan, created automatically by
 * `wrangler deploy` via the config migration, no dashboard provisioning.
 * Every save is a new row (full history, matching dev's incrementing
 * save-NNNN.json files); load-latest returns the newest. There is exactly one
 * canonical project: anyone can load and edit it client-side, but only the
 * authenticated owner can persist a Save (see auth below). This replaced an
 * earlier per-visitor-project + claim-on-first-write-token stopgap once real
 * login existed to gate writes properly instead.
 *
 * Parts saves (incremental scale stage 14, src/core/persistence/saveParts.ts):
 * the app posts a compressed frame of only the parts the store lacks
 * (Content-Type application/x-ownplan-parts); a version is stored as its
 * head plus references to parts kept once per store, and a load that asks
 * for parts gets the frame back. JSON saves and loads work as before.
 *
 * Semantics vs dev (deliberate difference):
 * - dev returns 204 when no save exists ("deliberately empty start");
 * - here we return **404** instead, which App.tsx treats as "endpoint absent"
 *   and falls through to a bundled demo.json. None ships (the example project
 *   lives in examples/demo.json for tests), so a fresh deployment opens empty
 *   until someone saves or the owner publishes a demo.
 *
 * Auth (worker/authLogic.ts, multi-user step 1 2026-11-08): accounts live in
 * the default Durable Object (`users`): one owner, made by the one-time
 * `/api/auth/setup` while the table is empty, and members, who register themselves
 * (`/api/auth/register`, while the owner leaves registration open) or join through a
 * one-time invite link the owner creates (`/api/auth/invites`,
 * `/api/auth/accept-invite`; only the token's hash is stored). Login sets a
 * signed, HttpOnly session cookie (`AUTH_SECRET`, a Worker secret) carrying
 * the account id and its session version; every request checks the account,
 * so disabling it, a password change or sign-out-everywhere takes effect at
 * once. What a role may do is one table (logic.ts `can`): members save their
 * own private project and leave feedback (Requests only when the owner grants it to that person; worker/notes.ts holds its write rules); publishing the demo, named-project
 * saves and managing people are the owner's. Sign-ins are throttled
 * per username and per address. `/api/load-latest` stays public/read-only so
 * anyone can view + locally edit the shared scene; a signed-in account's
 * unscoped Save and startup load use its own private project (the name stored
 * on the account: `user:<name>` from before ids, `member:<id>` after), and
 * `?target=demo` publishes to the shared demo deliberately. A basic
 * sliding-window rate limit still applies to writes (`logic.ts:checkRateLimit`).
 *
 * Save safety and read auth (G36, 2026-11-21): a save carrying
 * `X-Base-Version` (the version the tab opened) lands only while that is still
 * the newest save, else 409 with the current version; a save without it is
 * unchecked, so scripts keep working. A named project (`X-Project-Id`: its
 * load-latest and issue ledger) and the events and corrections ledgers are
 * read by the owner or the AGENT_TOKEN bearer only; the public demo's
 * load-latest stays open.
 *
 * NOTE: wrangler bundles this file; `npm run typecheck` checks it with its own
 * config (tsconfig.worker.json), against the slice of the Workers runtime types
 * declared in worker/cloudflare-workers.d.ts. `worker/logic.ts` and
 * `worker/authLogic.ts` hold the runtime-free logic and ARE unit tested
 * (tests/workerLogic.test.ts, tests/workerAuthLogic.test.ts).
 */

import { DurableObject } from 'cloudflare:workers';
import {
  checkIssueRecord,
  checkSignOffBody,
  type SignOffCheck,
  SIGN_OFFS_PATH,
  checkRateLimit,
  DEFAULT_PROJECT_DO_NAME,
  hexOf,
  noteImagePath,
  noteImageType,
  noteImageRefs,
  noteImagesError,
  MAX_NOTE_IMAGE_BYTES,
  MAX_NOTE_IMAGES_TOTAL_BYTES,
  NOTE_IMAGE_GRACE_MS,
  NOTE_IMAGE_TYPES,
  issueFilePath,
  type IssueRecordCheck,
  MAX_ISSUE_FILE_BYTES,
  splitIssueFile,
  cleanLibraryText,
  libraryId,
  libraryItemPath,
  libraryMetaError,
  libraryZipError,
  sortLibrary,
  MAX_LIBRARY_ZIP_BYTES,
  type LibraryItem,
  LEDGER_PAGE,
  MAX_CORRECTIONS_BYTES,
  MAX_EVENTS_BYTES,
  parseJsonArrayPayload,
  projectDoName,
  projectPagePath,
  projectSlugFromHost,
  SAVE_KEEP,
  splitSaveChunks,
  unscopedSaveDoName,
  validateSavePayload,
  can,
  cleanGrants,
  MAX_OPEN_ACCOUNTS,
  type Permission,
  loginBlocked,
  loginKeys,
  memberCorrectionsError,
  correctionsPayloadError,
  noteLoginFailure,
  privateSaveDoName,
  cleanProjectName,
  parseProjectHeader,
  PROJECT_HEADER,
  projectStoreName,
  MAX_PROJECT_NAME,
  MAX_PROJECTS_PER_ACCOUNT,
  BASE_VERSION_HEADER,
  isStaleBase,
  parseBaseVersion,
  staleSaveBody,
  SAVE_PART_CHUNK_BYTES,
  isPartsBody,
  partsFrameBytes,
  partsSaveTooLarge,
  MAX_SAVE_BYTES,
  missingPartsBody,
} from './logic';
import { notesPut, type NotesPut, NOTES_BASE_HEADER, NOTES_OWNERS_HEADER, NOTES_VERSION_HEADER } from './notes';
import { frameOf, type FrameEntry } from '../src/core/persistence/saveParts';
import { demoLoad, demoTarget, fromLookOnlyDemo, type StoreStub } from './demo';
import { postFrame, saveAnswer } from './saves';
import { runExtra } from './extra';
import { plantRoutes } from './plants';
import {
  agentTokenValid,
  generateSalt,
  hashPassword,
  verifyPassword,
  signSession,
  verifySession,
  parseCookie,
  buildSessionCookie,
  buildClearSessionCookie,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
  DUMMY_SALT,
  generateInviteToken,
  hashToken,
  INVITE_TTL_MS,
  memberProjectDo,
  MIN_PASSWORD_LENGTH,
  validUsername,
} from './authLogic';

/** The signed-in account a request acts as (resolved per request, see currentSession). */
interface Session {
  uid: number;
  username: string;
  role: string;
  grants: string;
  projectDo: string;
}

// Save size / chunking / history constants live in worker/logic.ts (pure +
// unit tested): saves are CHUNKED across SQLite rows, so the DO backend's
// 2 MB-per-value cap no longer bounds a save — MAX_SAVE_BYTES (25 MB) does.
const MAX_NOTES_BYTES = 500_000;
const MAX_PERF_BYTES = 500_000; // one POSTed batch of captured slow-frame samples
const PERF_KEEP = 200; // newest samples retained server-side for review

export class DemoStore extends DurableObject {
  // In-memory sliding-window write log — reset on DO eviction, which is fine
  // for basic abuse prevention (not a durable audit log).
  private writeTimestamps: number[] = [];
  // Failed sign-ins per key (logic.ts loginBlocked); in memory, like the write log.
  private loginFailures: Record<string, number[]> = {};

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS saves (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         body TEXT NOT NULL,
         created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       )`,
    );
    // Save bodies, chunked (SQLite caps one value at 2 MB of UTF-8). New saves
    // write `saves.body = ''` plus N ordered rows here; rows written before
    // chunking existed keep their whole body in `saves.body` (see latest()).
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS save_chunks (
         save_id INTEGER NOT NULL,
         idx INTEGER NOT NULL,
         body TEXT NOT NULL,
         PRIMARY KEY (save_id, idx)
       )`,
    );
    // Parts saves (incremental scale stage 14, worker/logic.ts checkPartsSave):
    // a version written as parts has `saves.body = ''`, no save_chunks rows,
    // and a save_heads row naming its head part. Every part (the head too) is
    // stored once per project under its hash, gzip-compressed, split into
    // rows under the 2 MB value cap; save_refs lists the parts each version
    // names, so a pruned version releases the parts no kept version names.
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS save_heads (
         save_id INTEGER PRIMARY KEY,
         head_hash TEXT NOT NULL
       )`,
    );
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS save_refs (
         save_id INTEGER NOT NULL,
         hash TEXT NOT NULL,
         PRIMARY KEY (save_id, hash)
       )`,
    );
    this.ctx.storage.sql.exec(`CREATE INDEX IF NOT EXISTS save_refs_hash ON save_refs (hash)`);
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS save_parts (
         hash TEXT NOT NULL,
         idx INTEGER NOT NULL,
         kind INTEGER NOT NULL,
         body BLOB NOT NULL,
         PRIMARY KEY (hash, idx)
       )`,
    );
    // Dev/bug/feature notes (DevNotesPanel): one JSON-array document, replaced
    // wholesale on each edit — independent of the model saves above.
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS notes (
         id INTEGER PRIMARY KEY CHECK (id = 1),
         body TEXT NOT NULL
       )`,
    );
    // Performance captures (PerfRecorder): one row per slow-frame sample, append
    // -only and capped to the newest PERF_KEEP, for periodic scripted review.
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS perf (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         body TEXT NOT NULL,
         created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       )`,
    );
    // Accounts: the owner (made by /api/auth/setup while the table is empty)
    // and members (made by accepting an owner's invite). Lives ONLY in the
    // default DO; auth routes never project-scope.
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS users (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         username TEXT NOT NULL UNIQUE,
         password_hash TEXT NOT NULL,
         salt TEXT NOT NULL
       )`,
    );
    // Multi-user step 1 (2026-11-08): role, session version (bumped to sign
    // every session out), disabled flag, and the account's private project
    // name, fixed at creation so a rename never moves it. Added in place on
    // existing tables; the first account becomes the owner and keeps the
    // project it already had (user:<name>).
    const cols = new Set(
      this.ctx.storage.sql.exec(`PRAGMA table_info(users)`).toArray().map((r) => String(r.name)),
    );
    if (!cols.has('role')) this.ctx.storage.sql.exec(`ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member'`);
    if (!cols.has('session_ver')) this.ctx.storage.sql.exec(`ALTER TABLE users ADD COLUMN session_ver INTEGER NOT NULL DEFAULT 0`);
    if (!cols.has('disabled')) this.ctx.storage.sql.exec(`ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0`);
    if (!cols.has('project_do')) this.ctx.storage.sql.exec(`ALTER TABLE users ADD COLUMN project_do TEXT`);
    if (!cols.has('created_at')) this.ctx.storage.sql.exec(`ALTER TABLE users ADD COLUMN created_at TEXT`);
    // Per-person permissions (logic.ts GRANTABLE). Members from before keep Requests; a new one gets what the invite says.
    if (!cols.has('grants')) this.ctx.storage.sql.exec(`ALTER TABLE users ADD COLUMN grants TEXT NOT NULL DEFAULT 'requests'`);
    const hasCol = (table: string, col: string) => this.ctx.storage.sql.exec(`PRAGMA table_info(${table})`).toArray().some((r) => r.name === col);
    if (!hasCol('notes', 'version')) this.ctx.storage.sql.exec(`ALTER TABLE notes ADD COLUMN version INTEGER NOT NULL DEFAULT 0`);
    this.ctx.storage.sql.exec(
      `UPDATE users SET role = 'owner'
         WHERE id = (SELECT MIN(id) FROM users)
           AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'owner')`,
    );
    // In JS, not SQL: SQLite lower() folds ASCII only, while the old code named
    // the project with JS toLowerCase(); a name with a non-ASCII letter (é, Š) must keep its data.
    for (const r of this.ctx.storage.sql.exec(`SELECT id, username FROM users WHERE project_do IS NULL`).toArray()) {
      this.ctx.storage.sql.exec(`UPDATE users SET project_do = ? WHERE id = ?`, unscopedSaveDoName(String(r.username), null), Number(r.id));
    }
    // Invites: one-time links an owner hands out; only the token's hash is kept.
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS invites (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         token_hash TEXT NOT NULL UNIQUE,
         role TEXT NOT NULL,
         created_by INTEGER NOT NULL,
         created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
         expires_at INTEGER NOT NULL,
         used_by INTEGER,
         used_at TEXT,
         revoked INTEGER NOT NULL DEFAULT 0
       )`,
    );
    if (!hasCol('invites', 'grants')) this.ctx.storage.sql.exec(`ALTER TABLE invites ADD COLUMN grants TEXT NOT NULL DEFAULT ''`);
    // Owner switches (default DO only): `registration` = 'open' (anyone may register; the default) or 'invite'.
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    // Projects (the Projects page): each account owns any number; each lives in
    // its own Durable Object (`store_name`). An account's first project is its
    // private project from before projects existed, registered on first list.
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS projects (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         owner_uid INTEGER NOT NULL,
         name TEXT NOT NULL,
         store_name TEXT UNIQUE,
         created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
         saved_at TEXT,
         archived INTEGER NOT NULL DEFAULT 0
       )`,
    );
    // P1 flywheel ledgers (append-only; no update/delete path exists — a
    // correction's resolution is a later record referencing the original id;
    // deliberately unpruned, unlike saves/perf: this data is the point).
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS events (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         body TEXT NOT NULL,
         created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       )`,
    );
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS corrections (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         body TEXT NOT NULL,
         created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       )`,
    );
    // Issue ledger (S9): one row per Issue in seq order, and the issued files
    // under their own sha256, chunked under the 2 MB-per-value cap. Add-only:
    // no update or delete path exists (a correction is a new issue).
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS issues (
         seq INTEGER PRIMARY KEY,
         id TEXT NOT NULL UNIQUE,
         body TEXT NOT NULL,
         created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       )`,
    );
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS issue_files (
         sha TEXT PRIMARY KEY,
         bytes INTEGER NOT NULL
       )`,
    );
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS issue_file_chunks (
         sha TEXT NOT NULL,
         idx INTEGER NOT NULL,
         body BLOB NOT NULL,
         PRIMARY KEY (sha, idx)
       )`,
    );
    // Reviewer sign-offs on issues (G37): append-only, one row per record,
    // checked against the issue they name (logic.ts checkSignOffBody).
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS signoffs (
         seq INTEGER PRIMARY KEY AUTOINCREMENT,
         id TEXT NOT NULL UNIQUE,
         body TEXT NOT NULL,
         created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       )`,
    );
    // Images pasted into Dev Notes messages (logic.ts "note images"): stored
    // under their sha256, chunked like issue files; pruned when no message
    // references them a day after upload.
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS note_images (
         sha TEXT PRIMARY KEY,
         mime TEXT NOT NULL,
         bytes INTEGER NOT NULL,
         uploaded_ms INTEGER NOT NULL
       )`,
    );
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS note_image_chunks (
         sha TEXT NOT NULL,
         idx INTEGER NOT NULL,
         body BLOB NOT NULL,
         PRIMARY KEY (sha, idx)
       )`,
    );
    // The public model library (logic.ts "model library"): one zip per entry,
    // chunked like issue files. Kept in the default DO only.
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS library_items (
         id TEXT PRIMARY KEY,
         name TEXT NOT NULL,
         category TEXT NOT NULL,
         bytes INTEGER NOT NULL,
         sha TEXT NOT NULL,
         added_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       )`,
    );
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS library_chunks (
         id TEXT NOT NULL,
         idx INTEGER NOT NULL,
         body BLOB NOT NULL,
         PRIMARY KEY (id, idx)
       )`,
    );
  }

  /** Every library entry, sorted by category then name. */
  libraryList(): LibraryItem[] {
    const rows = this.ctx.storage.sql.exec(`SELECT id, name, category, bytes, added_at FROM library_items`).toArray();
    return sortLibrary(
      rows.map((r: Record<string, unknown>) => ({
        id: String(r.id),
        name: String(r.name),
        category: String(r.category),
        bytes: Number(r.bytes),
        addedAt: String(r.added_at),
      })),
    );
  }

  /** Store a library zip under a fresh id (retrying on a taken one); returns the id. */
  libraryPut(name: string, category: string, sha: string, bytes: ArrayBuffer): string {
    return this.ctx.storage.transactionSync(() => {
      let id = libraryId(name);
      for (let i = 0; this.ctx.storage.sql.exec(`SELECT 1 FROM library_items WHERE id = ?`, id).toArray().length; i++) {
        if (i > 20) throw new Error('could not find a free library id');
        id = libraryId(name);
      }
      splitIssueFile(new Uint8Array(bytes)).forEach((c, idx) => {
        this.ctx.storage.sql.exec(
          `INSERT INTO library_chunks (id, idx, body) VALUES (?, ?, ?)`,
          id,
          idx,
          new Uint8Array(c).buffer,
        );
      });
      this.ctx.storage.sql.exec(
        `INSERT INTO library_items (id, name, category, bytes, sha) VALUES (?, ?, ?, ?, ?)`,
        id,
        name,
        category,
        bytes.byteLength,
        sha,
      );
      return id;
    });
  }

  /**
   * A library entry's size, content hash and chunk count, or null: what the
   * download route needs to answer a 304 or start a stream without reading
   * any chunk row.
   */
  libraryMeta(id: string): { sha: string; bytes: number; chunks: number } | null {
    const meta = this.ctx.storage.sql.exec(`SELECT bytes, sha FROM library_items WHERE id = ?`, id).toArray();
    if (!meta.length) return null;
    const count = this.ctx.storage.sql.exec(`SELECT COUNT(*) AS n FROM library_chunks WHERE id = ?`, id).toArray();
    return { sha: String(meta[0].sha), bytes: Number(meta[0].bytes), chunks: Number(count[0]?.n ?? 0) };
  }

  /**
   * One chunk row of a library entry, or null. The download streams these one
   * RPC at a time, so the default DO holds one row (about 1 MB) per request
   * instead of the whole zip.
   */
  libraryChunk(id: string, idx: number): ArrayBuffer | null {
    const rows = this.ctx.storage.sql
      .exec(`SELECT body FROM library_chunks WHERE id = ? AND idx = ?`, id, idx)
      .toArray();
    if (!rows.length) return null;
    return new Uint8Array(rows[0].body as ArrayBuffer).buffer;
  }

  /** Remove a library entry; false when there was none. */
  libraryDelete(id: string): boolean {
    return this.ctx.storage.transactionSync(() => {
      if (!this.ctx.storage.sql.exec(`SELECT 1 FROM library_items WHERE id = ?`, id).toArray().length) return false;
      this.ctx.storage.sql.exec(`DELETE FROM library_chunks WHERE id = ?`, id);
      this.ctx.storage.sql.exec(`DELETE FROM library_items WHERE id = ?`, id);
      return true;
    });
  }

  /** Store a pasted image under its (already verified) hash; a repeat paste refreshes its upload time. */
  putNoteImage(sha: string, mime: string, bytes: ArrayBuffer, now: number): void {
    this.ctx.storage.transactionSync(() => {
      if (this.ctx.storage.sql.exec(`SELECT 1 FROM note_images WHERE sha = ?`, sha).toArray().length) {
        this.ctx.storage.sql.exec(`UPDATE note_images SET uploaded_ms = ? WHERE sha = ?`, now, sha);
        return;
      }
      splitIssueFile(new Uint8Array(bytes)).forEach((c, idx) => {
        this.ctx.storage.sql.exec(
          `INSERT INTO note_image_chunks (sha, idx, body) VALUES (?, ?, ?)`,
          sha,
          idx,
          new Uint8Array(c).buffer,
        );
      });
      this.ctx.storage.sql.exec(
        `INSERT INTO note_images (sha, mime, bytes, uploaded_ms) VALUES (?, ?, ?, ?)`,
        sha,
        mime,
        bytes.byteLength,
        now,
      );
    });
  }

  /** A pasted image's type and bytes, or null. */
  noteImage(sha: string): { mime: string; bytes: ArrayBuffer } | null {
    const meta = this.ctx.storage.sql.exec(`SELECT mime, bytes FROM note_images WHERE sha = ?`, sha).toArray();
    if (!meta.length) return null;
    const out = new Uint8Array(Number(meta[0].bytes));
    let at = 0;
    for (const r of this.ctx.storage.sql
      .exec(`SELECT body FROM note_image_chunks WHERE sha = ? ORDER BY idx`, sha)
      .toArray()) {
      const part = new Uint8Array(r.body as ArrayBuffer);
      out.set(part, at);
      at += part.length;
    }
    return { mime: String(meta[0].mime), bytes: out.buffer };
  }

  /** Bytes of every stored note image. */
  noteImageBytes(): number {
    return Number(this.ctx.storage.sql.exec(`SELECT COALESCE(SUM(bytes), 0) AS n FROM note_images`).one().n);
  }

  /**
   * Replace the notes when `base` is still their version (notes.ts notesPut) and
   * prune unreferenced images, in one transaction: the check, the member rule
   * and the write cannot interleave with another writer's.
   */
  putNotes(items: unknown[], base: string | null, member: string | undefined, pruneBefore: number): NotesPut & { version: string } {
    return this.ctx.storage.transactionSync(() => {
      const cur = this.notesRow();
      const res = notesPut(cur.body, cur.version, base, items, member);
      if (!res.ok) return { ...res, version: cur.version };
      this.ctx.storage.sql.exec(
        `INSERT INTO notes (id, body, version) VALUES (1, ?, 1)
         ON CONFLICT (id) DO UPDATE SET body = excluded.body, version = version + 1`,
        res.body,
      );
      this.pruneNoteImages([...noteImageRefs(JSON.parse(res.body))], pruneBefore);
      return { ...res, version: this.notesRow().version };
    });
  }

  /** Drop images no message references that were uploaded before `before` (ms); inside putNotes' transaction. Returns how many. */
  private pruneNoteImages(referenced: string[], before: number): number {
    const keep = new Set(referenced);
    const stale = this.ctx.storage.sql
      .exec(`SELECT sha FROM note_images WHERE uploaded_ms < ?`, before)
      .toArray()
      .map((r) => String(r.sha))
      .filter((sha: string) => !keep.has(sha));
    for (const sha of stale) {
      this.ctx.storage.sql.exec(`DELETE FROM note_image_chunks WHERE sha = ?`, sha);
      this.ctx.storage.sql.exec(`DELETE FROM note_images WHERE sha = ?`, sha);
    }
    return stale.length;
  }

  /** Every issue record, oldest first, as one JSON array. */
  issueLedger(): string {
    const rows = this.ctx.storage.sql.exec(`SELECT body FROM issues ORDER BY seq`).toArray();
    return `[${rows.map((r) => String(r.body)).join(',')}]`;
  }

  /** Append one record if `checkIssueRecord` passes; check and insert are one transaction. */
  addIssue(body: string): IssueRecordCheck {
    return this.ctx.storage.transactionSync(() => {
      const last = this.ctx.storage.sql.exec(`SELECT COALESCE(MAX(seq), 0) AS n FROM issues`).one();
      const check = checkIssueRecord(body, {
        lastSeq: Number(last.n),
        hasId: (id) => this.ctx.storage.sql.exec(`SELECT 1 FROM issues WHERE id = ?`, id).toArray().length > 0,
        hasFile: (sha) => this.ctx.storage.sql.exec(`SELECT 1 FROM issue_files WHERE sha = ?`, sha).toArray().length > 0,
      });
      if (check.ok) this.ctx.storage.sql.exec(`INSERT INTO issues (seq, id, body) VALUES (?, ?, ?)`, check.seq, check.id, body);
      return check;
    });
  }

  /** Every sign-off, oldest first, as one JSON array. */
  signOffLedger(): string {
    const rows = this.ctx.storage.sql.exec(`SELECT body FROM signoffs ORDER BY seq`).toArray();
    return `[${rows.map((r) => String(r.body)).join(',')}]`;
  }

  /** Append one sign-off if `checkSignOffBody` passes; check and insert are one transaction. */
  addSignOff(body: string, account: string): SignOffCheck {
    return this.ctx.storage.transactionSync(() => {
      const check = checkSignOffBody(
        body,
        {
          issueBody: (id) => {
            const rows = this.ctx.storage.sql.exec(`SELECT body FROM issues WHERE id = ?`, id).toArray();
            return rows.length ? String(rows[0].body) : null;
          },
          hasId: (id) => this.ctx.storage.sql.exec(`SELECT 1 FROM signoffs WHERE id = ?`, id).toArray().length > 0,
        },
        account,
      );
      if (check.ok) this.ctx.storage.sql.exec(`INSERT INTO signoffs (id, body) VALUES (?, ?)`, check.id, body);
      return check;
    });
  }

  /** Store a file under its (already verified) hash; an existing one stays as it is. */
  putIssueFile(sha: string, bytes: ArrayBuffer): void {
    this.ctx.storage.transactionSync(() => {
      if (this.ctx.storage.sql.exec(`SELECT 1 FROM issue_files WHERE sha = ?`, sha).toArray().length) return;
      splitIssueFile(new Uint8Array(bytes)).forEach((c, idx) => {
        this.ctx.storage.sql.exec(
          `INSERT INTO issue_file_chunks (sha, idx, body) VALUES (?, ?, ?)`,
          sha,
          idx,
          new Uint8Array(c).buffer,
        );
      });
      this.ctx.storage.sql.exec(`INSERT INTO issue_files (sha, bytes) VALUES (?, ?)`, sha, bytes.byteLength);
    });
  }

  /** A stored file's bytes, or null. */
  issueFile(sha: string): ArrayBuffer | null {
    const meta = this.ctx.storage.sql.exec(`SELECT bytes FROM issue_files WHERE sha = ?`, sha).toArray();
    if (!meta.length) return null;
    const out = new Uint8Array(Number(meta[0].bytes));
    let at = 0;
    for (const r of this.ctx.storage.sql
      .exec(`SELECT body FROM issue_file_chunks WHERE sha = ? ORDER BY idx`, sha)
      .toArray()) {
      const part = new Uint8Array(r.body as ArrayBuffer);
      out.set(part, at);
      at += part.length;
    }
    return out.buffer;
  }

  save(body: string): number {
    return this.ctx.storage.transactionSync(() => this.insertSave(body));
  }

  /**
   * Save only while `base` is still the newest version (0 = no save yet);
   * null skips the check (scripts). The check and the insert are one
   * transaction, so two tabs saving from the same base cannot both land.
   */
  saveFromBase(body: string, base: number | null): { ok: true; version: number } | { ok: false; current: number } {
    return this.ctx.storage.transactionSync(() => {
      const current = this.latestVersion();
      if (isStaleBase(base, current)) return { ok: false as const, current };
      return { ok: true as const, version: this.insertSave(body) };
    });
  }

  /** The look-only demo and the plant packs (extra.ts). */
  extra(op: string, ...args: unknown[]): unknown { return runExtra(this, this.ctx.storage, op, args); }

  /** The newest save's version, 0 when there is none (cheap, no body). */
  latestVersion(): number {
    return Number(this.ctx.storage.sql.exec(`SELECT COALESCE(MAX(id), 0) AS n FROM saves`).one().n);
  }

  private insertSave(body: string): number {
    // One atomic unit (inside the caller's transaction): the version row, its
    // chunks, and the history prune. The version stays the AUTOINCREMENT id, so
    // pruning old rows never reuses or reorders version numbers.
    {
      const row = this.ctx.storage.sql
        .exec(`INSERT INTO saves (body) VALUES ('') RETURNING id`)
        .one();
      const id = Number(row.id);
      splitSaveChunks(body).forEach((chunk, idx) => {
        this.ctx.storage.sql.exec(
          `INSERT INTO save_chunks (save_id, idx, body) VALUES (?, ?, ?)`,
          id,
          idx,
          chunk,
        );
      });
      this.pruneSaves();
      return id;
    }
  }

  /** Keep the newest SAVE_KEEP versions; drop the rest, and every part no kept version names. */
  private pruneSaves(): void {
    const sql = this.ctx.storage.sql;
    sql.exec(`DELETE FROM save_chunks WHERE save_id NOT IN (SELECT id FROM saves ORDER BY id DESC LIMIT ?)`, SAVE_KEEP);
    sql.exec(`DELETE FROM saves WHERE id NOT IN (SELECT id FROM saves ORDER BY id DESC LIMIT ?)`, SAVE_KEEP);
    sql.exec(`DELETE FROM save_heads WHERE save_id NOT IN (SELECT id FROM saves)`);
    sql.exec(`DELETE FROM save_refs WHERE save_id NOT IN (SELECT id FROM saves)`);
    sql.exec(`DELETE FROM save_parts WHERE hash NOT IN (SELECT hash FROM save_refs)`);
  }

  /**
   * Save a checked parts frame (worker/logic.ts checkPartsSave) while `base`
   * is still the newest version (null: unchecked). Every part the head names
   * must be stored already or come with the frame, else nothing is written
   * and the missing hashes come back (the client resends them). One
   * transaction: the check, the new parts, the version and the prune.
   */
  saveParts(
    entries: { kind: 'head' | 'json' | 'bin'; hash: string; gz: Uint8Array }[],
    headHash: string,
    refs: string[],
    base: number | null,
    maxBytes: number = MAX_SAVE_BYTES,
  ):
    | { ok: true; version: number; stored: number }
    | { ok: false; current: number }
    | { ok: false; missing: string[] }
    | { ok: false; tooLarge: string } {
    const sql = this.ctx.storage.sql;
    return this.ctx.storage.transactionSync(() => {
      const current = this.latestVersion();
      if (isStaleBase(base, current)) return { ok: false as const, current };
      const carried = new Map(entries.map((e) => [e.hash, e.gz.length]));
      // A part's stored size (its compressed bytes over every row), null when absent.
      const storedSize = (h: string): number | null => {
        const r = sql.exec(`SELECT COUNT(*) AS c, COALESCE(SUM(LENGTH(body)), 0) AS n FROM save_parts WHERE hash = ?`, h).one();
        return Number(r.c) ? Number(r.n) : null;
      };
      // A stored part's kind code, null when absent.
      const storedKind = (h: string): number | null => {
        const r = sql.exec(`SELECT kind FROM save_parts WHERE hash = ? LIMIT 1`, h).toArray();
        return r.length ? Number(r[0].kind) : null;
      };
      const sizes: number[] = [];
      const missing: string[] = [];
      for (const h of new Set([headHash, ...refs])) {
        const size = carried.get(h) ?? storedSize(h);
        if (size === null) missing.push(h);
        else sizes.push(size);
      }
      if (missing.length) return { ok: false as const, missing };
      // The ceiling bounds the whole save this version names (what a load
      // returns), so deltas can never grow a project past what loads.
      const tooLarge = partsSaveTooLarge(partsFrameBytes(sizes), maxBytes);
      if (tooLarge) return { ok: false as const, tooLarge };
      let stored = 0;
      for (const e of entries) {
        const kind = e.kind === 'head' ? 0 : e.kind === 'json' ? 1 : 2;
        const was = storedKind(e.hash);
        if (was === kind) continue;
        // A part stored under another kind (written before checkPartsSave
        // checked kinds) is replaced by the checked one, so a resend repairs it.
        if (was !== null) sql.exec(`DELETE FROM save_parts WHERE hash = ?`, e.hash);
        splitIssueFile(e.gz, SAVE_PART_CHUNK_BYTES).forEach((c, idx) => {
          sql.exec(`INSERT INTO save_parts (hash, idx, kind, body) VALUES (?, ?, ?, ?)`, e.hash, idx, kind, new Uint8Array(c).buffer);
        });
        stored++;
      }
      const id = Number(sql.exec(`INSERT INTO saves (body) VALUES ('') RETURNING id`).one().id);
      sql.exec(`INSERT INTO save_heads (save_id, head_hash) VALUES (?, ?)`, id, headHash);
      for (const h of new Set([headHash, ...refs])) sql.exec(`INSERT INTO save_refs (save_id, hash) VALUES (?, ?)`, id, h);
      this.pruneSaves();
      return { ok: true as const, version: id, stored };
    });
  }

  /** One stored part, compressed, with its kind; null when absent. */
  private storedPart(hash: string): { kind: number; gz: Uint8Array } | null {
    const rows = this.ctx.storage.sql.exec(`SELECT kind, body FROM save_parts WHERE hash = ? ORDER BY idx`, hash).toArray();
    if (!rows.length) return null;
    const pieces = rows.map((r) => new Uint8Array(r.body as ArrayBuffer));
    const gz = new Uint8Array(pieces.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of pieces) {
      gz.set(p, at);
      at += p.length;
    }
    return { kind: Number(rows[0].kind), gz };
  }

  /**
   * The newest save for a load: a JSON body (saves written as JSON), or the
   * parts frame of a parts save (its head first, then every part it names).
   */
  latestSave(): { version: number; body: string } | { version: number; frame: Uint8Array } | null {
    const rows = this.ctx.storage.sql.exec(`SELECT id, body FROM saves ORDER BY id DESC LIMIT 1`).toArray();
    if (rows.length === 0) return null;
    const version = Number(rows[0].id);
    const head = this.ctx.storage.sql.exec(`SELECT head_hash FROM save_heads WHERE save_id = ?`, version).toArray();
    if (!head.length) return this.latest();
    const headHash = String(head[0].head_hash);
    const refs = this.ctx.storage.sql
      .exec(`SELECT hash FROM save_refs WHERE save_id = ? AND hash != ?`, version, headHash)
      .toArray()
      .map((r) => String(r.hash));
    const entries: FrameEntry[] = [];
    for (const h of [headHash, ...refs]) {
      const p = this.storedPart(h);
      if (!p) throw new Error(`save v${version} names part ${h}, which is not stored`);
      entries.push({ kind: p.kind === 0 ? 'head' : p.kind === 1 ? 'json' : 'bin', hash: h, gz: p.gz });
    }
    return { version, frame: frameOf(entries) };
  }

  latest(): { version: number; body: string } | null {
    const rows = this.ctx.storage.sql
      .exec(`SELECT id, body FROM saves ORDER BY id DESC LIMIT 1`)
      .toArray();
    if (rows.length === 0) return null;
    const version = Number(rows[0].id);
    const legacy = String(rows[0].body);
    // Pre-chunking rows carried the whole body inline; new rows reassemble.
    if (legacy !== '') return { version, body: legacy };
    const chunks = this.ctx.storage.sql
      .exec(`SELECT body FROM save_chunks WHERE save_id = ? ORDER BY idx`, version)
      .toArray();
    return { version, body: chunks.map((c) => String(c.body)).join('') };
  }

  /** The notes list and its version ('0' before the first write). */
  notesRow(): { body: string; version: string } {
    const rows = this.ctx.storage.sql.exec(`SELECT body, version FROM notes WHERE id = 1`).toArray();
    return rows.length ? { body: String(rows[0].body), version: String(rows[0].version) } : { body: '[]', version: '0' };
  }

  /** Owner usernames: whose Requests messages the agent may take as instructions. */
  ownerNames(): string[] {
    return this.ctx.storage.sql.exec(`SELECT username FROM users WHERE role = 'owner' ORDER BY id`).toArray().map((r) => String(r.username));
  }

  /** Sliding-window write-rate check — see `checkRateLimit`. */
  allowWrite(now: number): boolean {
    const result = checkRateLimit(this.writeTimestamps, now);
    this.writeTimestamps = result.timestamps;
    return result.allowed;
  }

  /** Append captured samples (each a JSON string) and trim to the newest PERF_KEEP. */
  addPerf(rows: string[]): void {
    for (const r of rows) this.ctx.storage.sql.exec(`INSERT INTO perf (body) VALUES (?)`, r);
    this.ctx.storage.sql.exec(
      `DELETE FROM perf WHERE id NOT IN (SELECT id FROM perf ORDER BY id DESC LIMIT ?)`,
      PERF_KEEP,
    );
  }

  /** Newest-first JSON array of captured samples. */
  perf(): string {
    const rows = this.ctx.storage.sql
      .exec(`SELECT body FROM perf ORDER BY id DESC LIMIT ?`, PERF_KEEP)
      .toArray();
    return `[${rows.map((r) => String(r.body)).join(',')}]`;
  }

  clearPerf(): void {
    this.ctx.storage.sql.exec(`DELETE FROM perf`);
  }

  /** Append a batch of ActionEvent rows (each already a JSON string). */
  addEvents(rows: string[]): number {
    for (const r of rows) this.ctx.storage.sql.exec(`INSERT INTO events (body) VALUES (?)`, r);
    const row = this.ctx.storage.sql.exec(`SELECT COUNT(*) AS n FROM events`).one();
    return Number(row.n);
  }

  /** Newest-first JSON array of the most recent event rows (debug/analysis). */
  listEvents(limit: number): string {
    const rows = this.ctx.storage.sql
      .exec(`SELECT body FROM events ORDER BY id DESC LIMIT ?`, limit)
      .toArray();
    return `[${rows.map((r) => String(r.body)).join(',')}]`;
  }

  /** Append a batch of CorrectionRecord rows (each already a JSON string). */
  addCorrections(rows: string[]): number {
    for (const r of rows) this.ctx.storage.sql.exec(`INSERT INTO corrections (body) VALUES (?)`, r);
    const row = this.ctx.storage.sql.exec(`SELECT COUNT(*) AS n FROM corrections`).one();
    return Number(row.n);
  }

  /** Newest-first JSON array of the most recent correction rows. */
  listCorrections(limit: number): string {
    const rows = this.ctx.storage.sql
      .exec(`SELECT body FROM corrections ORDER BY id DESC LIMIT ?`, limit)
      .toArray();
    return `[${rows.map((r) => String(r.body)).join(',')}]`;
  }

  userCount(): number {
    const row = this.ctx.storage.sql.exec(`SELECT COUNT(*) AS n FROM users`).one();
    return Number(row.n);
  }

  /** One account by id, or by username (case-insensitive) when `id` is null. */
  account(id: number | null, username: string | null): Account | null {
    const rows =
      id !== null
        ? this.ctx.storage.sql.exec(`SELECT * FROM users WHERE id = ?`, id).toArray()
        : this.ctx.storage.sql.exec(`SELECT * FROM users WHERE lower(username) = lower(?)`, username ?? '').toArray();
    return rows.length ? toAccount(rows[0]) : null;
  }

  /** Every account and the invites still usable, for the owner's People list. */
  people(now: number): { users: PublicAccount[]; invites: { id: number; role: string; requests: boolean; createdAt: string; expiresAt: number }[] } {
    const users = this.ctx.storage.sql
      .exec(`SELECT * FROM users ORDER BY id`)
      .toArray()
      .map((r: Record<string, unknown>) => publicAccount(toAccount(r)));
    const invites = this.ctx.storage.sql
      .exec(`SELECT id, role, grants, created_at, expires_at FROM invites WHERE used_by IS NULL AND revoked = 0 AND expires_at > ? ORDER BY id`, now)
      .toArray()
      .map((r: Record<string, unknown>) => ({ id: Number(r.id), role: String(r.role), requests: can(String(r.role), 'requests', String(r.grants)), createdAt: String(r.created_at), expiresAt: Number(r.expires_at) }));
    return { users, invites };
  }

  /** The first account: the owner, with the legacy private project name. */
  createOwner(username: string, passwordHash: string, salt: string): Account | null {
    return this.ctx.storage.transactionSync(() => {
      if (Number(this.ctx.storage.sql.exec(`SELECT COUNT(*) AS n FROM users`).one().n) > 0) return null;
      const row = this.ctx.storage.sql
        .exec(
          `INSERT INTO users (username, password_hash, salt, role, project_do, created_at)
           VALUES (?, ?, ?, 'owner', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) RETURNING id`,
          username,
          passwordHash,
          salt,
          unscopedSaveDoName(username, null),
        )
        .one();
      return this.account(Number(row.id), null);
    });
  }

  createInvite(tokenHash: string, role: string, createdBy: number, expiresAt: number, grants: string): number {
    const row = this.ctx.storage.sql
      .exec(`INSERT INTO invites (token_hash, role, created_by, expires_at, grants) VALUES (?, ?, ?, ?, ?) RETURNING id`, tokenHash, role, createdBy, expiresAt, grants)
      .one();
    return Number(row.id);
  }

  revokeInvite(id: number): boolean {
    this.ctx.storage.sql.exec(`UPDATE invites SET revoked = 1 WHERE id = ? AND used_by IS NULL`, id);
    return true;
  }

  /**
   * Turn a usable invite into a member account, in one transaction: the invite
   * must exist, be unused, unrevoked and unexpired, and the name must be free
   * (case-insensitive). Returns the new account or why not.
   */
  acceptInvite(tokenHash: string, username: string, passwordHash: string, salt: string, now: number): Account | { error: string; status: number } {
    return this.ctx.storage.transactionSync(() => {
      const inv = this.ctx.storage.sql.exec(`SELECT * FROM invites WHERE token_hash = ?`, tokenHash).toArray()[0];
      if (!inv || Number(inv.revoked) || inv.used_by !== null || Number(inv.expires_at) <= now) {
        return { error: 'this invite link is no longer valid; ask for a new one', status: 410 };
      }
      const made = this.insertMember(username, passwordHash, salt, String(inv.role), String(inv.grants ?? ''));
      if (!made) return { error: 'that username is taken', status: 409 };
      this.ctx.storage.sql.exec(`UPDATE invites SET used_by = ?, used_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`, made.id, Number(inv.id));
      return made;
    });
  }

  /** A new account with its own private project, or null when the name is taken (case-insensitive). Inside a transaction. */
  private insertMember(username: string, passwordHash: string, salt: string, role: string, grants: string): Account | null {
    if (this.ctx.storage.sql.exec(`SELECT 1 FROM users WHERE lower(username) = lower(?)`, username).toArray().length) return null;
    const row = this.ctx.storage.sql
      .exec(
        `INSERT INTO users (username, password_hash, salt, role, grants, created_at)
         VALUES (?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) RETURNING id`,
        username, passwordHash, salt, role, grants,
      )
      .one();
    this.ctx.storage.sql.exec(`UPDATE users SET project_do = ? WHERE id = ?`, memberProjectDo(Number(row.id)), Number(row.id));
    return this.account(Number(row.id), null);
  }

  /** Whether anyone may register (the owner's switch; open until the owner closes it). */
  openRegistration(): boolean {
    return this.ctx.storage.sql.exec(`SELECT 1 FROM settings WHERE key = 'registration' AND value = 'invite'`).toArray().length === 0;
  }

  setOpenRegistration(open: boolean): void {
    this.ctx.storage.sql.exec(`INSERT INTO settings (key, value) VALUES ('registration', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, open ? 'open' : 'invite');
  }

  /** Open registration: a member with no grants, once an owner exists, while the switch is on and under `max` accounts. */
  register(username: string, passwordHash: string, salt: string, max: number): Account | { error: string; status: number } {
    return this.ctx.storage.transactionSync(() => {
      const n = this.userCount();
      if (n === 0 || !this.openRegistration()) return { error: 'registration is closed; ask the owner for an invite', status: 403 };
      if (n >= max) return { error: 'registration is full; ask the owner for an invite', status: 403 };
      return this.insertMember(username, passwordHash, salt, 'member', '') ?? { error: 'that username is taken', status: 409 };
    });
  }

  /** Change an account's password; bumps its session version (every other session ends). */
  setPassword(id: number, passwordHash: string, salt: string): Account | null {
    this.ctx.storage.sql.exec(
      `UPDATE users SET password_hash = ?, salt = ?, session_ver = session_ver + 1 WHERE id = ?`,
      passwordHash,
      salt,
      id,
    );
    return this.account(id, null);
  }

  /** Owner actions on another account: disable, enable, end every session, or set what it is granted. */
  updateAccount(id: number, action: 'disable' | 'enable' | 'signout' | 'grants', grants = ''): Account | null {
    if (action === 'grants') this.ctx.storage.sql.exec(`UPDATE users SET grants = ? WHERE id = ?`, grants, id);
    else if (action === 'disable') this.ctx.storage.sql.exec(`UPDATE users SET disabled = 1, session_ver = session_ver + 1 WHERE id = ?`, id);
    else if (action === 'enable') this.ctx.storage.sql.exec(`UPDATE users SET disabled = 0 WHERE id = ?`, id);
    else this.ctx.storage.sql.exec(`UPDATE users SET session_ver = session_ver + 1 WHERE id = ?`, id);
    return this.account(id, null);
  }

  /** Whether sign-ins for these keys are throttled now. */
  loginThrottled(keys: string[], now: number): boolean {
    return loginBlocked(this.loginFailures, keys, now);
  }

  /** Count a failed sign-in against these keys. */
  loginFailed(keys: string[], now: number): void {
    this.loginFailures = noteLoginFailure(this.loginFailures, keys, now);
  }

  /**
   * An account's projects, newest save first (archived ones flagged). The
   * account's private project from before projects existed is registered
   * here the first time, as "My project", so its saves carry over.
   */
  listProjects(uid: number, privateStore: string): ProjectRow[] {
    return this.ctx.storage.transactionSync(() => {
      const has = this.ctx.storage.sql.exec(`SELECT 1 FROM projects WHERE store_name = ?`, privateStore).toArray().length;
      if (!has) {
        this.ctx.storage.sql.exec(`INSERT INTO projects (owner_uid, name, store_name) VALUES (?, 'My project', ?)`, uid, privateStore);
      }
      return this.ctx.storage.sql
        .exec(
          `SELECT * FROM projects WHERE owner_uid = ?
           ORDER BY archived, COALESCE(saved_at, created_at) DESC, id DESC`,
          uid,
        )
        .toArray()
        .map(toProject);
    });
  }

  /** One of the account's projects, or null (another account's id reads as missing). */
  project(uid: number, id: number): ProjectRow | null {
    const rows = this.ctx.storage.sql.exec(`SELECT * FROM projects WHERE id = ? AND owner_uid = ?`, id, uid).toArray();
    return rows.length ? toProject(rows[0]) : null;
  }

  createProject(uid: number, name: string): ProjectRow {
    return this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec(`INSERT INTO projects (owner_uid, name) VALUES (?, ?) RETURNING id`, uid, name).one();
      const id = Number(row.id);
      this.ctx.storage.sql.exec(`UPDATE projects SET store_name = ? WHERE id = ?`, projectStoreName(id), id);
      return this.project(uid, id)!;
    });
  }

  /** Rename, archive or restore one of the account's projects. */
  updateProject(uid: number, id: number, patch: { name?: string; archived?: boolean }): ProjectRow | null {
    if (!this.project(uid, id)) return null;
    if (patch.name !== undefined) this.ctx.storage.sql.exec(`UPDATE projects SET name = ? WHERE id = ?`, patch.name, id);
    if (patch.archived !== undefined) this.ctx.storage.sql.exec(`UPDATE projects SET archived = ? WHERE id = ?`, patch.archived ? 1 : 0, id);
    return this.project(uid, id);
  }

  /** Whether the project kept in this store is archived. */
  isArchivedStore(storeName: string): boolean {
    return this.ctx.storage.sql.exec(`SELECT 1 FROM projects WHERE store_name = ? AND archived = 1`, storeName).toArray().length > 0;
  }

  /** When this store was last saved (its newest version), or null; cheap, no body. */
  latestSavedAt(): string | null {
    const rows = this.ctx.storage.sql.exec(`SELECT created_at FROM saves ORDER BY id DESC LIMIT 1`).toArray();
    return rows.length ? String(rows[0].created_at) : null;
  }

  /** Record a project's last save time once (projects whose saves predate the list). */
  setSavedAtIfUnknown(storeName: string, at: string): void {
    this.ctx.storage.sql.exec(`UPDATE projects SET saved_at = ? WHERE store_name = ? AND saved_at IS NULL`, at, storeName);
  }

  /** Note a save into a project (the Projects page sorts and dates by it). */
  touchProject(storeName: string): void {
    this.ctx.storage.sql.exec(
      `UPDATE projects SET saved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE store_name = ?`,
      storeName,
    );
  }
}

/** A project row as the Worker and the Projects page use it. */
interface ProjectRow {
  id: number;
  name: string;
  storeName: string;
  createdAt: string;
  savedAt: string | null;
  archived: boolean;
}
const toProject = (r: Record<string, unknown>): ProjectRow => ({
  id: Number(r.id),
  name: String(r.name),
  storeName: String(r.store_name),
  createdAt: String(r.created_at),
  savedAt: r.saved_at == null ? null : String(r.saved_at),
  archived: Number(r.archived) === 1,
});
const publicProject = (p: ProjectRow) => ({ id: p.id, name: p.name, createdAt: p.createdAt, savedAt: p.savedAt, archived: p.archived });

/** An account row as the Worker uses it. */
interface Account {
  id: number;
  username: string;
  passwordHash: string;
  salt: string;
  role: string;
  sessionVer: number;
  disabled: boolean;
  grants: string;
  projectDo: string;
  createdAt: string | null;
}
type PublicAccount = Pick<Account, 'id' | 'username' | 'role' | 'disabled' | 'createdAt'> & { requests: boolean };

const toAccount = (r: Record<string, unknown>): Account => ({
  id: Number(r.id),
  username: String(r.username),
  passwordHash: String(r.password_hash),
  salt: String(r.salt),
  role: String(r.role ?? 'member'),
  sessionVer: Number(r.session_ver ?? 0),
  disabled: Number(r.disabled ?? 0) === 1,
  grants: String(r.grants ?? ''),
  projectDo: String(r.project_do ?? unscopedSaveDoName(String(r.username), null)),
  createdAt: r.created_at == null ? null : String(r.created_at),
});
/** What a sign-in answer and /api/auth/me say about the account. */
const whoIs = (a: { username: string; role: string; grants: string }) => ({ username: a.username, role: a.role, requests: can(a.role, 'requests', a.grants) });
const publicAccount = (a: Account): PublicAccount => ({ id: a.id, ...whoIs(a), disabled: a.disabled, createdAt: a.createdAt });

/** Response headers of a library download (and its 304). */
const libraryHeaders = (etag: string): Record<string, string> => ({
  'Content-Type': 'application/zip',
  'Cache-Control': 'public, max-age=86400',
  ETag: etag,
  'X-Content-Type-Options': 'nosniff',
});

/** The minimal Cache API the library download uses. */
type EdgeCache = {
  match(key: Request): Promise<Response | undefined>;
  put(key: Request, res: Response): Promise<void>;
  delete(key: Request): Promise<boolean>;
};

/** Cloudflare's edge cache (`caches.default`), or null where there is none (tests, plain Node). */
const libraryEdgeCache = (): EdgeCache | null => {
  const c = (globalThis as { caches?: { default?: EdgeCache } }).caches;
  return c?.default ?? null;
};

export default {
  async fetch(request: Request, env: any, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/') && !env.AUTH_SECRET) {
      return Response.json({ ok: false, error: 'Set AUTH_SECRET before using the Worker API.' }, { status: 503 });
    }
    // Legacy default: one shared project + notes/perf + the users table in the
    // "demo" DO. A request carrying `X-Project-Id: <slug>` scopes save/load,
    // notes, perf, and the P1 ledgers to that project's own DO instead
    // (`project:<slug>` — see logic.ts:projectDoName). Auth routes ALWAYS use
    // the default DO: users exist once, not per project.
    const defaultStore = () => env.DEMO_STORE.get(env.DEMO_STORE.idFromName(DEFAULT_PROJECT_DO_NAME));
    const scoped = projectDoName(request.headers.get('X-Project-Id'));
    if (!scoped.ok && url.pathname.startsWith('/api/')) {
      return Response.json({ ok: false, error: scoped.error }, { status: 400 });
    }
    const store = () =>
      env.DEMO_STORE.get(env.DEMO_STORE.idFromName(scoped.ok ? scoped.name : DEFAULT_PROJECT_DO_NAME));
    const scopedHeader = !!request.headers.get('X-Project-Id')?.trim();
    const projectHeader = parseProjectHeader(request.headers.get(PROJECT_HEADER));
    const storeNamed = (name: string) => env.DEMO_STORE.get(env.DEMO_STORE.idFromName(name));
    /**
     * The project a save, load or issue request names with X-Ownplan-Project:
     * one of the signed-in account's own, unarchived projects (another
     * account's id reads as missing). null when the header is absent (the
     * account's first project, as before); a Response when refused.
     */
    const chosenProject = async (): Promise<ProjectRow | null | Response> => {
      if (projectHeader === null) return null;
      if (projectHeader === 'bad') return deny(400, `${PROJECT_HEADER} must be a project id`);
      if (scopedHeader) return deny(400, `send ${PROJECT_HEADER} or X-Project-Id, not both`);
      const session = await currentSession();
      if (!session) return deny(401, 'log in to open your projects');
      const p: ProjectRow | null = await defaultStore().project(session.uid, projectHeader);
      if (!p || p.archived) return deny(404, 'no such project');
      return p;
    };

    /**
     * The signed-in account behind the session cookie, checked against the
     * account on every request: a disabled account, or a session version the
     * account has moved past (password change, sign-out-everywhere), is
     * signed out at once. A cookie signed before accounts had ids carries a
     * username only; it is honoured until that account's sessions are first
     * ended. Resolved once per request.
     */
    let sessionPromise: Promise<Session | null> | null = null;
    const currentSession = (): Promise<Session | null> =>
      (sessionPromise ??= (async () => {
        const token = parseCookie(request.headers.get('Cookie'), SESSION_COOKIE_NAME);
        if (!token) return null;
        const result = await verifySession(token, env.AUTH_SECRET, Date.now());
        if (!result.valid) return null;
        const p = result.payload!;
        const acct: Account | null = await defaultStore().account(p.uid ?? null, p.uid == null ? p.username : null);
        if (!acct || acct.disabled || (p.ver ?? 0) !== acct.sessionVer) return null;
        return { uid: acct.id, username: acct.username, role: acct.role, grants: acct.grants, projectDo: acct.projectDo };
      })());

    /** A session cookie for an account, at its current session version. */
    const sessionCookie = async (a: Account): Promise<string> =>
      buildSessionCookie(
        await signSession(
          { uid: a.id, username: a.username, ver: a.sessionVer, exp: Date.now() + SESSION_MAX_AGE_SECONDS * 1000 },
          env.AUTH_SECRET,
        ),
      );
    const clientIp = request.headers.get('CF-Connecting-IP') ?? 'local';
    const deny = (status: number, error: string) => Response.json({ ok: false, error }, { status });

    /**
     * Who may write feedback here (`/api/save` is stricter: a session only):
     * the agent token (`AGENT_TOKEN`, a Worker secret); an account whose role has
     * `perm` (and, for a named project, writeScopedProject). Leaving the
     * token unset disables headless access, including the agent proxy.
     */
    type Writer = { kind: 'agent' } | { kind: 'account'; session: Session };
    const feedbackWriter = async (perm: Permission): Promise<Writer | null> => {
      if (env.AGENT_TOKEN && agentTokenValid(request.headers.get('Authorization'), env.AGENT_TOKEN)) return { kind: 'agent' };
      const session = await currentSession();
      if (session) {
        if (!can(session.role, perm, session.grants)) return null;
        if (scopedHeader && !can(session.role, 'writeScopedProject')) return null;
        return { kind: 'account', session };
      }
      return null;
    };
    const writeAllowed = async (perm: Permission = 'writeFeedback'): Promise<boolean> => (await feedbackWriter(perm)) !== null;
    /** May this writer change things beyond adding (rewrite notes, post as any author)? */
    const freeWriter = (w: Writer) => w.kind !== 'account' || can(w.session.role, 'replaceFeedback');
    /**
     * Read gate for named projects (X-Project-Id) and the P1 ledgers: the
     * agent token, or a signed-in account whose role has `perm`.
     * Returns null when allowed, else the refusal.
     */
    const readRefusal = async (perm: Permission, what: string): Promise<Response | null> => {
      if (env.AGENT_TOKEN && agentTokenValid(request.headers.get('Authorization'), env.AGENT_TOKEN)) return null;
      const session = await currentSession();
      if (session && can(session.role, perm)) return null;
      return session ? deny(403, `this account cannot read ${what}`) : deny(401, `log in or send the agent token to read ${what}`);
    };

    // --- accounts (multi-user step 1) ------------------------------------------
    // The first account is made by setup while there are none and becomes the
    // owner. Members join through a one-time invite link the owner creates.
    // Sign-ins are throttled per username and per address (logic.ts).

    if (url.pathname === '/api/auth/setup' && request.method === 'POST') {
      try {
        const s = defaultStore();
        if ((await s.userCount()) > 0) return deny(409, 'an account already exists');
        const { username, password } = (await request.json()) as { username?: string; password?: string };
        const name = username?.trim() ?? '';
        if (!validUsername(name)) throw new Error('a username is 2-32 letters, digits, dots, dashes or underscores');
        if (!password || password.length < MIN_PASSWORD_LENGTH) throw new Error(`a password needs ${MIN_PASSWORD_LENGTH}+ characters`);
        const salt = generateSalt();
        const acct: Account | null = await s.createOwner(name, await hashPassword(password, salt), salt);
        if (!acct) return deny(409, 'an account already exists');
        return Response.json(
          { ok: true, ...whoIs(acct) },
          { headers: { 'Set-Cookie': await sessionCookie(acct) } },
        );
      } catch (err) {
        return deny(400, String((err as Error).message ?? err));
      }
    }

    if (url.pathname === '/api/auth/login' && request.method === 'POST') {
      try {
        const { username, password } = (await request.json()) as { username?: string; password?: string };
        const name = username?.trim() ?? '';
        const s = defaultStore();
        const keys = loginKeys(name, clientIp);
        if (await s.loginThrottled(keys, Date.now())) {
          return deny(429, 'too many failed sign-ins; try again in 15 minutes');
        }
        const acct: Account | null = name ? await s.account(null, name) : null;
        // An unknown name costs the same hash as a known one, so timing does not list accounts.
        const ok = acct
          ? await verifyPassword(password ?? '', acct.salt, acct.passwordHash)
          : (await hashPassword(password ?? '', DUMMY_SALT), false);
        if (!acct || !ok) {
          await s.loginFailed(keys, Date.now());
          return deny(401, 'invalid username or password');
        }
        if (acct.disabled) return deny(403, 'this account is disabled; ask the owner');
        return Response.json(
          { ok: true, ...whoIs(acct) },
          { headers: { 'Set-Cookie': await sessionCookie(acct) } },
        );
      } catch (err) {
        return deny(400, String((err as Error).message ?? err));
      }
    }

    if (url.pathname === '/api/auth/logout' && request.method === 'POST') {
      return Response.json({ ok: true }, { headers: { 'Set-Cookie': buildClearSessionCookie() } });
    }

    // --- projects (the Projects page) -------------------------------------------
    // An account lists, creates, renames, archives and restores its own
    // projects. Archive hides a project from the list and keeps its saves.
    if (url.pathname === '/api/projects' || url.pathname === '/api/projects/update') {
      const session = await currentSession();
      if (!session) return deny(401, 'log in to see your projects');
      if (!can(session.role, 'saveOwnProject')) return deny(403, 'this account cannot keep projects');
      const s = defaultStore();
      try {
        if (url.pathname === '/api/projects' && request.method === 'GET') {
          const rows: ProjectRow[] = await s.listProjects(session.uid, session.projectDo);
          // A project whose saves predate the list (the account's first project)
          // has no save time yet: ask its own store once and record it.
          for (const r of rows) {
            if (r.savedAt) continue;
            const at: string | null = await storeNamed(r.storeName).latestSavedAt();
            if (!at) continue;
            r.savedAt = at;
            await s.setSavedAtIfUnknown(r.storeName, at);
          }
          rows.sort((a, b) => Number(a.archived) - Number(b.archived) || (b.savedAt ?? b.createdAt).localeCompare(a.savedAt ?? a.createdAt) || b.id - a.id);
          return Response.json({ ok: true, projects: rows.map(publicProject) }, { headers: { 'Cache-Control': 'private, no-store' } });
        }
        if (url.pathname === '/api/projects' && request.method === 'POST') {
          const { name } = (await request.json()) as { name?: unknown };
          const clean = cleanProjectName(name);
          if (!clean) return deny(400, `a project name is 1-${MAX_PROJECT_NAME} characters`);
          const rows: ProjectRow[] = await s.listProjects(session.uid, session.projectDo);
          if (rows.length >= MAX_PROJECTS_PER_ACCOUNT) return deny(409, `an account keeps at most ${MAX_PROJECTS_PER_ACCOUNT} projects`);
          if (!(await s.allowWrite(Date.now()))) return deny(429, 'too many changes — slow down');
          const created: ProjectRow = await s.createProject(session.uid, clean);
          return Response.json({ ok: true, project: publicProject(created) });
        }
        if (url.pathname === '/api/projects/update' && request.method === 'POST') {
          const { id, name, archived } = (await request.json()) as { id?: unknown; name?: unknown; archived?: unknown };
          if (typeof id !== 'number') return deny(400, 'which project?');
          const patch: { name?: string; archived?: boolean } = {};
          if (name !== undefined) {
            const clean = cleanProjectName(name);
            if (!clean) return deny(400, `a project name is 1-${MAX_PROJECT_NAME} characters`);
            patch.name = clean;
          }
          if (archived !== undefined) {
            if (typeof archived !== 'boolean') return deny(400, 'archived is true or false');
            patch.archived = archived;
          }
          const updated: ProjectRow | null = await s.updateProject(session.uid, id, patch);
          if (!updated) return deny(404, 'no such project');
          return Response.json({ ok: true, project: publicProject(updated) });
        }
      } catch (err) {
        return deny(400, String((err as Error).message ?? err));
      }
    }

    // End every session of your own account, this one included.
    if (url.pathname === '/api/auth/signout-everywhere' && request.method === 'POST') {
      const session = await currentSession();
      if (session) await defaultStore().updateAccount(session.uid, 'signout');
      return Response.json({ ok: true }, { headers: { 'Set-Cookie': buildClearSessionCookie() } });
    }

    if (url.pathname === '/api/auth/me' && request.method === 'GET') {
      const session = await currentSession();
      if (session) return Response.json({ loggedIn: true, ...whoIs(session), needsSetup: false });
      const needsSetup = (await defaultStore().userCount()) === 0;
      return Response.json({ loggedIn: false, needsSetup, registration: !needsSetup && (await defaultStore().openRegistration()) });
    }

    // Register without an invite, while the owner leaves registration open: a member with no grants.
    // Every attempt counts against the address, so one source cannot mass-create accounts.
    if (url.pathname === '/api/auth/register' && request.method === 'POST') {
      try {
        const s = defaultStore();
        const keys = [`register-ip:${clientIp}`];
        if (await s.loginThrottled(keys, Date.now())) return deny(429, 'too many new accounts from this address; try again in 15 minutes');
        const { username, password } = (await request.json()) as { username?: string; password?: string };
        const name = username?.trim() ?? '';
        if (!validUsername(name)) return deny(400, 'a username is 2-32 letters, digits, dots, dashes or underscores');
        if (!password || password.length < MIN_PASSWORD_LENGTH) return deny(400, `a password needs ${MIN_PASSWORD_LENGTH}+ characters`);
        await s.loginFailed(keys, Date.now());
        const salt = generateSalt();
        const res: Account | { error: string; status: number } = await s.register(name, await hashPassword(password, salt), salt, MAX_OPEN_ACCOUNTS);
        if ('error' in res) return deny(res.status, res.error);
        return Response.json({ ok: true, ...whoIs(res) }, { headers: { 'Set-Cookie': await sessionCookie(res) } });
      } catch (err) {
        return deny(400, String((err as Error).message ?? err));
      }
    }

    // Accept an invite: the new member picks their own name and password.
    if (url.pathname === '/api/auth/accept-invite' && request.method === 'POST') {
      try {
        const s = defaultStore();
        const keys = [`invite-ip:${clientIp}`];
        if (await s.loginThrottled(keys, Date.now())) return deny(429, 'too many attempts; try again in 15 minutes');
        const { token, username, password } = (await request.json()) as { token?: string; username?: string; password?: string };
        const name = username?.trim() ?? '';
        if (!token) return deny(400, 'the invite link is incomplete');
        if (!validUsername(name)) return deny(400, 'a username is 2-32 letters, digits, dots, dashes or underscores');
        if (!password || password.length < MIN_PASSWORD_LENGTH) return deny(400, `a password needs ${MIN_PASSWORD_LENGTH}+ characters`);
        const salt = generateSalt();
        const res: Account | { error: string; status: number } = await s.acceptInvite(
          await hashToken(token),
          name,
          await hashPassword(password, salt),
          salt,
          Date.now(),
        );
        if ('error' in res) {
          if (res.status === 410 || res.status === 409) await s.loginFailed(keys, Date.now());
          return deny(res.status, res.error);
        }
        return Response.json(
          { ok: true, ...whoIs(res) },
          { headers: { 'Set-Cookie': await sessionCookie(res) } },
        );
      } catch (err) {
        return deny(400, String((err as Error).message ?? err));
      }
    }

    // Change your own password: every other session of the account ends.
    if (url.pathname === '/api/auth/password' && request.method === 'POST') {
      try {
        const session = await currentSession();
        if (!session) return deny(401, 'log in first');
        const s = defaultStore();
        const keys = loginKeys(session.username, clientIp);
        if (await s.loginThrottled(keys, Date.now())) return deny(429, 'too many failed attempts; try again in 15 minutes');
        const { current, next } = (await request.json()) as { current?: string; next?: string };
        const acct: Account | null = await s.account(session.uid, null);
        if (!acct || !(await verifyPassword(current ?? '', acct.salt, acct.passwordHash))) {
          await s.loginFailed(keys, Date.now());
          return deny(403, 'the current password is wrong');
        }
        if (!next || next.length < MIN_PASSWORD_LENGTH) return deny(400, `a password needs ${MIN_PASSWORD_LENGTH}+ characters`);
        const salt = generateSalt();
        const updated: Account | null = await s.setPassword(acct.id, await hashPassword(next, salt), salt);
        if (!updated) return deny(404, 'account not found');
        return Response.json({ ok: true }, { headers: { 'Set-Cookie': await sessionCookie(updated) } });
      } catch (err) {
        return deny(400, String((err as Error).message ?? err));
      }
    }

    // Owner: the People list, invites, and actions on other accounts.
    if (url.pathname.startsWith('/api/auth/people') || url.pathname.startsWith('/api/auth/invites') || url.pathname === '/api/auth/accounts' || url.pathname === '/api/auth/registration') {
      const session = await currentSession();
      if (!session) return deny(401, 'log in first');
      if (!can(session.role, 'manageAccounts')) return deny(403, 'only the owner can manage people');
      const s = defaultStore();
      try {
        if (url.pathname === '/api/auth/people' && request.method === 'GET') {
          return Response.json({ ok: true, registration: await s.openRegistration(), ...(await s.people(Date.now())) }, { headers: { 'Cache-Control': 'private, no-store' } });
        }
        if (url.pathname === '/api/auth/registration' && request.method === 'POST') {
          await s.setOpenRegistration(((await request.json()) as { open?: boolean }).open === true);
          return Response.json({ ok: true });
        }
        if (url.pathname === '/api/auth/invites' && request.method === 'POST') {
          const token = generateInviteToken();
          const expiresAt = Date.now() + INVITE_TTL_MS;
          const wants = (await request.json().catch(() => ({}))) as { requests?: boolean };
          await s.createInvite(await hashToken(token), 'member', session.uid, expiresAt, cleanGrants(wants.requests ? ['requests'] : []));
          return Response.json(
            { ok: true, link: `${url.origin}/?invite=${token}`, expiresAt },
            { headers: { 'Cache-Control': 'private, no-store' } },
          );
        }
        if (url.pathname === '/api/auth/invites/revoke' && request.method === 'POST') {
          const { id } = (await request.json()) as { id?: number };
          if (typeof id !== 'number') return deny(400, 'which invite?');
          await s.revokeInvite(id);
          return Response.json({ ok: true });
        }
        if (url.pathname === '/api/auth/accounts' && request.method === 'POST') {
          const { id, action, requests } = (await request.json()) as { id?: number; action?: string; requests?: boolean };
          if (typeof id !== 'number' || (action !== 'disable' && action !== 'enable' && action !== 'signout' && action !== 'grants')) {
            return deny(400, 'which account, and disable, enable, signout or grants?');
          }
          if (id === session.uid) return deny(400, 'use Change password to end your own other sessions');
          const target: Account | null = await s.account(id, null);
          if (!target) return deny(404, 'account not found');
          if (target.role === 'owner') return deny(403, 'an owner account cannot be changed here');
          const updated: Account | null = await s.updateAccount(id, action, cleanGrants(requests ? ['requests'] : []));
          return Response.json({ ok: true, account: updated && publicAccount(updated) });
        }
      } catch (err) {
        return deny(400, String((err as Error).message ?? err));
      }
    }

    if (url.pathname === '/api/save' && request.method === 'POST') {
      try {
        const session = await currentSession();
        if (!session) {
          return Response.json({ ok: false, error: 'log in to save' }, { status: 401 });
        }
        // A chosen project (Projects page) takes the save; otherwise unscoped
        // saves go to the account's first project unless `?target=demo`
        // publishes to the shared demo (K-45 B); a scoped request is unchanged.
        // Optimistic concurrency: X-Base-Version is the version the client
        // opened; a newer save in the target answers 409 (no overwrite). No
        // header: unchecked, for scripts (worker/logic.ts parseBaseVersion).
        const base = parseBaseVersion(request.headers.get(BASE_VERSION_HEADER));
        if (base === 'bad') return deny(400, `${BASE_VERSION_HEADER} must be a save version (0 or more)`);
        const conflict = (current: number) =>
          Response.json(staleSaveBody(base as number, current), {
            status: 409,
            headers: { 'X-Save-Version': String(current) },
          });
        // The body: a parts frame (stage 14: chunked, compressed, only the
        // parts the store lacks) or a JSON save (scripts, older tabs).
        // Answers the new version, or the Response to send instead.
        const writeSave = async (s: {
          extra: StoreStub['extra'];
          saveFromBase: (body: string, base: number | null) => Promise<{ ok: boolean; version?: number; current?: number }>;
        }): Promise<number | Response> => {
          if (isPartsBody(request.headers.get('Content-Type'))) {
            const r = await postFrame(request, s, base, (parts) => fromLookOnlyDemo(defaultStore(), session, parts));
            if (r.forbidden) return deny(403, r.forbidden);
            if (r.error) throw new Error(r.error);
            if (r.missing) return Response.json(missingPartsBody(r.missing), { status: 422 });
            if (r.tooLarge) return Response.json({ ok: false, error: r.tooLarge }, { status: 413 });
            if (!r.ok) return conflict(r.current as number);
            return r.version as number;
          }
          const body = await request.text();
          // Size ceiling + malformed-payload guard (full JSON.parse only for
          // small bodies — parsing tens of MB would eat the Worker CPU budget).
          const invalid = validateSavePayload(body);
          if (invalid) throw new Error(invalid);
          const r = await s.saveFromBase(body, base);
          if (!r.ok) return conflict(r.current as number);
          return r.version as number;
        };
        const chosen = await chosenProject();
        if (chosen instanceof Response) return chosen;
        if (chosen) {
          if (url.searchParams.get('target')) return deny(400, 'a project save has no target');
          const ps = storeNamed(chosen.storeName);
          if (!(await ps.allowWrite(Date.now()))) return deny(429, 'too many saves — slow down');
          const pres = await writeSave(ps);
          if (pres instanceof Response) return pres;
          await defaultStore().touchProject(chosen.storeName);
          return Response.json({ ok: true, version: pres, target: 'private', projectId: chosen.id });
        }
        const unscoped = !request.headers.get('X-Project-Id')?.trim();
        const target = url.searchParams.get('target');
        if (unscoped && target === 'demo' && !can(session.role, 'publishDemo')) {
          return deny(403, 'only the owner can publish the public demo');
        }
        if (!unscoped && !can(session.role, 'writeScopedProject')) {
          return deny(403, 'only the owner can save into a named project');
        }
        const doName = unscoped ? privateSaveDoName(session.projectDo, target) : null;
        if (doName && doName === session.projectDo && (await defaultStore().isArchivedStore(doName))) {
          return deny(409, 'this project is archived; restore it on the Projects page');
        }
        const s = doName ? env.DEMO_STORE.get(env.DEMO_STORE.idFromName(doName)) : store();
        if (!(await s.allowWrite(Date.now()))) {
          return Response.json({ ok: false, error: 'too many saves — slow down' }, { status: 429 });
        }
        const into = doName === DEFAULT_PROJECT_DO_NAME ? demoTarget(s, request, url) : s;
        if (into instanceof Response) return into;
        const version = await writeSave(into);
        if (version instanceof Response) return version;
        if (doName && doName !== DEFAULT_PROJECT_DO_NAME) await defaultStore().touchProject(doName);
        const savedTo = doName && doName !== DEFAULT_PROJECT_DO_NAME ? 'private' : 'demo';
        return Response.json({ ok: true, version, target: doName ? savedTo : 'project' });
      } catch (err) {
        return Response.json({ ok: false, error: String(err) }, { status: 400 });
      }
    }

    if (url.pathname === '/api/load-latest' && request.method === 'GET') {
      // A named project (X-Project-Id) is read by the owner or the agent token
      // only; the public demo (no header, or ?source=demo) stays open to all.
      if (scopedHeader) {
        const refused = await readRefusal('readScopedProject', 'a named project');
        if (refused) return refused;
      }
      // Signed in + unscoped: the private project first, else the shared demo as
      // a starting point (a first Save then writes it privately). K-45 B.
      let latest = null;
      let source = 'demo';
      // A chosen project opens exactly that project (404 while it has no save);
      // `?source=demo` opens the shared demo whoever asks (Projects page, Demo).
      const chosen = await chosenProject();
      if (chosen instanceof Response) return chosen;
      if (chosen) {
        latest = await storeNamed(chosen.storeName).latestSave();
        if (!latest) {
          return new Response('this project has no save yet', {
            status: 404,
            headers: { 'Cache-Control': 'private, no-store', 'X-Project-Empty': '1' },
          });
        }
        source = 'project';
      }
      const wantDemo = url.searchParams.get('source') === 'demo';
      const session = chosen || wantDemo || request.headers.get('X-Project-Id')?.trim() ? null : await currentSession();
      if (session) {
        const own = env.DEMO_STORE.get(env.DEMO_STORE.idFromName(privateSaveDoName(session.projectDo, null)));
        latest = await own.latestSave();
        if (latest) source = 'private';
      }
      if (!latest && !scopedHeader) return demoLoad(defaultStore(), request, async () => !(await readRefusal('publishDemo', 'the demo')));
      if (!latest) latest = await store().latestSave();
      return latest ? saveAnswer(latest, request, source) : new Response('no online save yet', { status: 404 });
    }

    if (url.pathname === '/api/notes' && request.method === 'GET') {
      // The answer names the list's version. Only the agent receives the owner list.
      const w = await feedbackWriter('requests');
      if (!w) return deny(401, 'log in to read requests');
      const row: { body: string; version: string } = await store().notesRow();
      const headers: Record<string, string> = { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store', [NOTES_VERSION_HEADER]: row.version };
      if (w.kind === 'agent') headers[NOTES_OWNERS_HEADER] = (await defaultStore().ownerNames()).join(',');
      return new Response(row.body, { headers });
    }

    if (url.pathname === '/api/notes' && request.method === 'PUT') {
      try {
        const w = await feedbackWriter('requests');
        if (!w) return deny(401, 'log in or send the agent token to edit notes');
        const s = store();
        if (!(await s.allowWrite(Date.now()))) {
          return Response.json({ ok: false, error: 'too many note edits — slow down' }, { status: 429 });
        }
        const parsed = parseJsonArrayPayload(await request.text(), MAX_NOTES_BYTES, 'notes');
        if (!parsed.ok) throw new Error(parsed.error);
        const badImages = noteImagesError(parsed.items);
        if (badImages) throw new Error(badImages);
        // An account without replaceFeedback only adds, under its own name (notes.ts).
        const member = w.kind === 'account' && !freeWriter(w) ? w.session.username : undefined;
        const res: NotesPut & { version: string } = await s.putNotes(parsed.items, request.headers.get(NOTES_BASE_HEADER), member, Date.now() - NOTE_IMAGE_GRACE_MS);
        return Response.json(
          res.ok ? { ok: true, version: res.version } : { ok: false, error: res.error, version: res.version },
          { status: res.ok ? 200 : res.status, headers: { [NOTES_VERSION_HEADER]: res.version } },
        );
      } catch (err) {
        return Response.json({ ok: false, error: String(err) }, { status: 400 });
      }
    }

    const plants = await plantRoutes({ request, url, env, ctx, session: currentSession, storeNamed, demo: defaultStore });
    if (plants) return plants;

    // Model library (logic.ts "model library"): list and download are public;
    // add and delete take the owner session or the agent token. Always the
    // default DO, whatever project the request names.
    const libraryItemId = libraryItemPath(url.pathname);
    if (url.pathname === '/api/library' || libraryItemId) {
      /** null when the owner or the agent token asks, else the refusal. */
      const libraryRefusal = async (what: string): Promise<Response | null> => {
        if (env.AGENT_TOKEN && agentTokenValid(request.headers.get('Authorization'), env.AGENT_TOKEN)) return null;
        const session = await currentSession();
        if (session && can(session.role, 'library')) return null;
        return session ? deny(403, `only the owner ${what}`) : deny(401, 'log in as the owner (or send the agent token) to change the library');
      };
      if (url.pathname === '/api/library' && request.method === 'GET') {
        return Response.json({ items: await defaultStore().libraryList() }, { headers: { 'Cache-Control': 'no-store' } });
      }
      // Downloads go through the edge cache first: ids are never reused (a
      // re-add gets a new random id), so a cached entry stays correct until a
      // delete evicts it. A miss reads the metadata row alone (enough for a
      // 304), then streams the chunk rows one RPC at a time so the default DO
      // never holds the whole zip.
      const edge = libraryEdgeCache();
      const cacheKey = libraryItemId ? new Request(`${url.origin}/api/library/${libraryItemId}`) : null;
      if (libraryItemId && cacheKey && request.method === 'GET') {
        const ifNoneMatch = request.headers.get('If-None-Match');
        const hit = edge ? await edge.match(cacheKey) : undefined;
        if (hit) {
          const etag = hit.headers.get('ETag');
          if (ifNoneMatch && etag && ifNoneMatch === etag) return new Response(null, { status: 304, headers: libraryHeaders(etag) });
          return hit;
        }
        const s = defaultStore();
        const meta = (await s.libraryMeta(libraryItemId)) as { sha: string; bytes: number; chunks: number } | null;
        if (!meta) return deny(404, 'no such model');
        const etag = `"${meta.sha}"`;
        if (ifNoneMatch === etag) return new Response(null, { status: 304, headers: libraryHeaders(etag) });
        const id = libraryItemId;
        let idx = 0;
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            if (idx >= meta.chunks) return controller.close();
            const part = (await s.libraryChunk(id, idx++)) as ArrayBuffer | null;
            if (!part) return controller.error(new Error('the model was deleted during the download'));
            controller.enqueue(new Uint8Array(part));
          },
        });
        const res = new Response(body, { headers: libraryHeaders(etag) });
        if (!edge || !ctx) return res;
        ctx.waitUntil(edge.put(cacheKey, res.clone()).catch(() => undefined));
        return res;
      }
      if (url.pathname === '/api/library' && request.method === 'POST') {
        const refused = await libraryRefusal('adds models');
        if (refused) return refused;
        const name = cleanLibraryText(url.searchParams.get('name'));
        const category = cleanLibraryText(url.searchParams.get('category'));
        const metaError = libraryMetaError(name, category);
        if (metaError) return deny(400, metaError);
        const declared = Number(request.headers.get('Content-Length') ?? '0');
        if (declared > MAX_LIBRARY_ZIP_BYTES) return deny(413, `a model is ${declared} bytes; limit is ${MAX_LIBRARY_ZIP_BYTES}`);
        const bytes = await request.arrayBuffer();
        const zipError = libraryZipError(new Uint8Array(bytes));
        if (zipError) return deny(bytes.byteLength > MAX_LIBRARY_ZIP_BYTES ? 413 : 400, zipError);
        const sha = hexOf(await crypto.subtle.digest('SHA-256', bytes));
        const id = await defaultStore().libraryPut(name, category, sha, bytes);
        return Response.json({ ok: true, id });
      }
      if (libraryItemId && request.method === 'DELETE') {
        const refused = await libraryRefusal('deletes models');
        if (refused) return refused;
        if (!(await defaultStore().libraryDelete(libraryItemId))) return deny(404, 'no such model');
        // Evicts this colo's copy; other colos expire theirs within max-age,
        // and the id is never handed out again.
        if (edge && cacheKey) await edge.delete(cacheKey).catch(() => false);
        return Response.json({ ok: true });
      }
      return deny(405, 'method not allowed');
    }

    // Images pasted into Dev Notes (logic.ts "note images"): GET by hash, as
    // open as GET /api/notes; PUT under the notes write gate, the bytes checked
    // against their hash. Immutable by construction, so cacheable for good.
    const noteImageSha = noteImagePath(url.pathname);
    if (noteImageSha && request.method === 'GET') {
      if (!(await feedbackWriter('requests'))) return deny(401, 'log in to read requests');
      const img = await store().noteImage(noteImageSha);
      if (!img) return Response.json({ ok: false, error: 'no such image' }, { status: 404 });
      return new Response(img.bytes, {
        headers: {
          'Content-Type': img.mime,
          'Cache-Control': 'private, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    if (noteImageSha && request.method === 'PUT') {
      try {
        // An account granted Requests, or the agent token.
        const w = await feedbackWriter('requests');
        if (!w) return deny(401, 'log in to add images');
        const declared = Number(request.headers.get('Content-Length') ?? '0');
        if (declared > MAX_NOTE_IMAGE_BYTES) {
          return deny(413, `an image is ${declared} bytes; limit is ${MAX_NOTE_IMAGE_BYTES}`);
        }
        const mime = noteImageType(request.headers.get('Content-Type'));
        if (!mime) return deny(415, `an image must be one of ${NOTE_IMAGE_TYPES.join(', ')}`);
        const s = store();
        if (!(await s.allowWrite(Date.now()))) {
          return Response.json({ ok: false, error: 'too many note edits — slow down' }, { status: 429 });
        }
        const bytes = await request.arrayBuffer();
        if (bytes.byteLength === 0) throw new Error('an image is empty');
        if (bytes.byteLength > MAX_NOTE_IMAGE_BYTES) {
          throw new Error(`an image is ${bytes.byteLength} bytes; limit is ${MAX_NOTE_IMAGE_BYTES}`);
        }
        if (hexOf(await crypto.subtle.digest('SHA-256', bytes)) !== noteImageSha) {
          return Response.json({ ok: false, error: 'the bytes do not match their hash' }, { status: 400 });
        }
        if ((await s.noteImageBytes()) + bytes.byteLength > MAX_NOTE_IMAGES_TOTAL_BYTES) {
          return deny(507, 'image storage is full: delete old threads with images first');
        }
        await s.putNoteImage(noteImageSha, mime, bytes, Date.now());
        return Response.json({ ok: true, sha: noteImageSha, bytes: bytes.byteLength });
      } catch (err) {
        return Response.json({ ok: false, error: String(err) }, { status: 400 });
      }
    }

    // Performance captures (PerfRecorder): POST appends a batch, GET returns the
    // retained log for scripted review, DELETE resets between test sessions.
    if (url.pathname === '/api/perf' && request.method === 'GET') {
      return new Response(await store().perf(), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.pathname === '/api/perf' && request.method === 'POST') {
      try {
        if (!(await writeAllowed())) {
          return deny((await currentSession()) ? 403 : 401, 'log in or send the agent token to record perf');
        }
        const s = store();
        if (!(await s.allowWrite(Date.now()))) {
          return Response.json({ ok: false, error: 'too many perf batches — slow down' }, { status: 429 });
        }
        const body = await request.text();
        const parsed = parseJsonArrayPayload(body, MAX_PERF_BYTES, 'perf');
        if (!parsed.ok) throw new Error(parsed.error);
        await s.addPerf(parsed.items.map((x: unknown) => JSON.stringify(x)));
        return Response.json({ ok: true, stored: parsed.items.length });
      } catch (err) {
        return Response.json({ ok: false, error: String(err) }, { status: 400 });
      }
    }

    if (url.pathname === '/api/perf' && request.method === 'DELETE') {
      if (!(await writeAllowed('replaceFeedback'))) {
        return deny(403, 'only the owner or the agent token can clear perf');
      }
      await store().clearPerf();
      return Response.json({ ok: true });
    }

    // P1 flywheel ledgers — append-only. POST appends a JSON-array batch; GET
    // returns the newest rows for scripted analysis. No update/delete routes
    // exist by design (resolutions are later records referencing earlier ids).
    if (url.pathname === '/api/events' && request.method === 'POST') {
      try {
        if (!(await writeAllowed())) {
          return deny((await currentSession()) ? 403 : 401, 'log in or send the agent token to record events');
        }
        const s = store();
        if (!(await s.allowWrite(Date.now()))) {
          return Response.json({ ok: false, error: 'too many event batches — slow down' }, { status: 429 });
        }
        const parsed = parseJsonArrayPayload(await request.text(), MAX_EVENTS_BYTES, 'events');
        if (!parsed.ok) throw new Error(parsed.error);
        const total = await s.addEvents(parsed.items.map((x: unknown) => JSON.stringify(x)));
        return Response.json({ ok: true, stored: parsed.items.length, total });
      } catch (err) {
        return Response.json({ ok: false, error: String(err) }, { status: 400 });
      }
    }

    if (url.pathname === '/api/events' && request.method === 'GET') {
      const refused = await readRefusal('readLedgers', 'events');
      if (refused) return refused;
      return new Response(await store().listEvents(LEDGER_PAGE), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.pathname === '/api/corrections' && request.method === 'POST') {
      try {
        // A correction needs a signed-in reviewer or the agent token.
        const w = await feedbackWriter('writeFeedback');
        if (!w) return deny(401, 'log in or send the agent token to record corrections');
        const s = store();
        if (!(await s.allowWrite(Date.now()))) {
          return Response.json({ ok: false, error: 'too many correction batches — slow down' }, { status: 429 });
        }
        const parsed = parseJsonArrayPayload(await request.text(), MAX_CORRECTIONS_BYTES, 'corrections');
        if (!parsed.ok) throw new Error(parsed.error);
        const malformed = correctionsPayloadError(parsed.items);
        if (malformed) throw new Error(malformed);
        if (w.kind === 'account' && !freeWriter(w)) {
          const why = memberCorrectionsError(parsed.items, w.session.username);
          if (why) return deny(403, why);
        }
        const total = await s.addCorrections(parsed.items.map((x: unknown) => JSON.stringify(x)));
        return Response.json({ ok: true, stored: parsed.items.length, total });
      } catch (err) {
        return Response.json({ ok: false, error: String(err) }, { status: 400 });
      }
    }

    // Issue ledger (S9), the dev middleware's contract (vite.config.ts). The
    // ledger sits with its project: a scoped request's project, else the
    // signed-in user's private project, else the shared demo (the load-latest
    // rule, K-45 B). Writes need a signed-in session, as a Save does: an issue
    // is a formal record of who sent what.
    if (url.pathname === '/api/issues' || url.pathname.startsWith('/api/issues/')) {
      const session = await currentSession();
      const scopedReq = !!request.headers.get('X-Project-Id')?.trim();
      const chosen = await chosenProject();
      if (chosen instanceof Response) return chosen;
      const s = chosen
        ? storeNamed(chosen.storeName)
        : scopedReq
          ? store()
          : env.DEMO_STORE.get(env.DEMO_STORE.idFromName(privateSaveDoName(session?.projectDo ?? null, null)));
      const sha = issueFilePath(url.pathname);
      // A named project's ledger and files are read as its save is (load-latest).
      if (scopedReq && request.method === 'GET') {
        const refused = await readRefusal('readScopedProject', 'a named project');
        if (refused) return refused;
      }
      try {
        // Sign-offs (G37) sit beside the issues they name: read as the ledger
        // is, written by a signed-in reviewer as themselves.
        if (url.pathname === SIGN_OFFS_PATH && request.method === 'GET') {
          return new Response(await s.signOffLedger(), {
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
          });
        }
        if (url.pathname === SIGN_OFFS_PATH && request.method === 'POST') {
          if (!session) return deny(401, 'log in to sign off');
          if (scopedReq && !can(session.role, 'writeScopedProject')) return deny(403, 'only the owner can sign off in a named project');
          if (!(await s.allowWrite(Date.now()))) {
            return Response.json({ ok: false, error: 'too many sign-offs, slow down' }, { status: 429 });
          }
          const check: SignOffCheck = await s.addSignOff(await request.text(), session.username);
          if (!check.ok) return Response.json({ ok: false, error: check.error }, { status: check.status });
          return Response.json({ ok: true, id: check.id });
        }
        if (url.pathname === '/api/issues' && request.method === 'GET') {
          return new Response(await s.issueLedger(), {
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
          });
        }
        if (sha && request.method === 'GET') {
          const bytes = await s.issueFile(sha);
          if (!bytes) return Response.json({ ok: false, error: 'no such file' }, { status: 404 });
          return new Response(bytes, {
            headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, no-store' },
          });
        }
        const write =
          (url.pathname === '/api/issues' && request.method === 'POST') || (sha && request.method === 'PUT');
        if (write && !session) {
          return Response.json({ ok: false, error: 'log in to issue' }, { status: 401 });
        }
        if (write && scopedReq && !can(session!.role, 'writeScopedProject')) {
          return deny(403, 'only the owner can issue into a named project');
        }
        if (sha && request.method === 'PUT') {
          const bytes = await request.arrayBuffer();
          if (bytes.byteLength > MAX_ISSUE_FILE_BYTES) {
            throw new Error(`a file is ${bytes.byteLength} bytes; limit is ${MAX_ISSUE_FILE_BYTES}`);
          }
          if (hexOf(await crypto.subtle.digest('SHA-256', bytes)) !== sha) {
            return Response.json({ ok: false, error: 'the bytes do not match their hash' }, { status: 400 });
          }
          await s.putIssueFile(sha, bytes);
          return Response.json({ ok: true, blobId: sha, bytes: bytes.byteLength });
        }
        if (url.pathname === '/api/issues' && request.method === 'POST') {
          if (!(await s.allowWrite(Date.now()))) {
            return Response.json({ ok: false, error: 'too many issues — slow down' }, { status: 429 });
          }
          const check: IssueRecordCheck = await s.addIssue(await request.text());
          if (!check.ok) {
            const { ok, status, ...rest } = check;
            return Response.json({ ok, ...rest }, { status });
          }
          return Response.json({ ok: true, seq: check.seq });
        }
      } catch (err) {
        return Response.json({ ok: false, error: String(err) }, { status: 400 });
      }
    }

    if (url.pathname === '/api/corrections' && request.method === 'GET') {
      const refused = await readRefusal('readLedgers', 'corrections');
      if (refused) return refused;
      return new Response(await store().listCorrections(LEDGER_PAGE), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // M-API agent transport (P4.17): a minimal non-streaming proxy to the
    // Anthropic Messages API, so ApiTransport can slot in behind the same
    // AgentTransport interface as the manual copy/paste flow. The key is a
    // Worker secret (`wrangler secret put ANTHROPIC_API_KEY`) — 501 until
    // provisioned. Same write gate as the ledgers (session or agent token).
    if (url.pathname === '/api/agent' && request.method === 'POST') {
      try {
        if (!(await writeAllowed('useAgentTransport'))) {
          return deny(403, 'only the owner or the agent token can use the agent transport');
        }
        if (!env.ANTHROPIC_API_KEY) {
          return Response.json(
            { ok: false, error: 'agent transport not provisioned (set the ANTHROPIC_API_KEY secret)' },
            { status: 501 },
          );
        }
        const body = (await request.json()) as Record<string, unknown>;
        const upstream = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': env.ANTHROPIC_API_KEY,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: body.model ?? 'claude-sonnet-5',
            max_tokens: body.max_tokens ?? 4096,
            ...(body.system ? { system: body.system } : {}),
            messages: body.messages ?? [],
          }),
        });
        return new Response(await upstream.text(), {
          status: upstream.status,
          headers: { 'Content-Type': 'application/json' },
        });
      } catch (err) {
        return Response.json({ ok: false, error: String(err) }, { status: 400 });
      }
    }

    // A project subdomain (pool.<PROJECT_DOMAIN>, pool.localhost) shows that project's workspace
    // page at its root. wrangler.jsonc routes "/" here first (run_worker_first).
    // An unknown slug has no page, so it falls through to the app as before.
    if (url.pathname === '/' && request.method === 'GET') {
      const slug = projectSlugFromHost(url.hostname, typeof env.PROJECT_DOMAIN === 'string' ? env.PROJECT_DOMAIN : undefined);
      if (slug) {
        const page = await env.ASSETS.fetch(new Request(new URL(projectPagePath(slug), url), request));
        const type = page.headers.get('Content-Type') ?? '';
        // The single-page fallback answers a missing page with the app's index.html:
        // tell the two apart by the marker every project page carries.
        if (page.ok && type.includes('text/html')) {
          const html = await page.text();
          if (html.includes('data-project-page')) {
            return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' } });
          }
        }
      }
    }

    // Everything else (including unknown paths -> SPA fallback) is an asset.
    return env.ASSETS.fetch(request);
  },
};
