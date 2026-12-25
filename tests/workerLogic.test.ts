import { describe, it, expect } from 'vitest';
import {
  checkRateLimit,
  RATE_LIMIT_WINDOW_MS,
  RATE_LIMIT_MAX_WRITES,
  splitSaveChunks,
  validateSavePayload,
  SAVE_CHUNK_CHARS,
  MAX_SAVE_BYTES,
  FULL_PARSE_LIMIT,
  DEFAULT_PROJECT_DO_NAME,
  unscopedSaveDoName,
  checkIssueRecord,
  hexOf,
  issueFilePath,
  ISSUE_FILE_CHUNK_BYTES,
  MAX_ISSUE_RECORD_BYTES,
  splitIssueFile,
} from '../worker/logic';

describe('unscopedSaveDoName (K-45 B: private save when signed in)', () => {
  it('visitors use the shared demo', () => {
    expect(unscopedSaveDoName(null, null)).toBe(DEFAULT_PROJECT_DO_NAME);
  });
  it('a signed-in user gets a private project, distinct from demo and project: slugs', () => {
    expect(unscopedSaveDoName('Alex', null)).toBe('user:alex');
    expect(unscopedSaveDoName(' alex ', 'private')).toBe('user:alex');
  });
  it('target=demo publishes a signed-in save to the shared demo', () => {
    expect(unscopedSaveDoName('Alex', 'demo')).toBe(DEFAULT_PROJECT_DO_NAME);
  });
});

describe('checkRateLimit', () => {
  it('allows writes under the limit and keeps recording timestamps', () => {
    let timestamps: number[] = [];
    const now = 1_000_000;
    for (let i = 0; i < RATE_LIMIT_MAX_WRITES; i++) {
      const result = checkRateLimit(timestamps, now + i);
      expect(result.allowed).toBe(true);
      timestamps = result.timestamps;
    }
    expect(timestamps).toHaveLength(RATE_LIMIT_MAX_WRITES);
  });

  it('refuses the write once the limit is hit within the window', () => {
    let timestamps: number[] = [];
    const now = 1_000_000;
    for (let i = 0; i < RATE_LIMIT_MAX_WRITES; i++) {
      timestamps = checkRateLimit(timestamps, now + i).timestamps;
    }
    const result = checkRateLimit(timestamps, now + RATE_LIMIT_MAX_WRITES);
    expect(result.allowed).toBe(false);
    // A refused write is not recorded, so the list doesn't grow unbounded.
    expect(result.timestamps).toHaveLength(RATE_LIMIT_MAX_WRITES);
  });

  it('lets writes through again once old timestamps age out of the window', () => {
    let timestamps: number[] = [];
    const now = 1_000_000;
    for (let i = 0; i < RATE_LIMIT_MAX_WRITES; i++) {
      timestamps = checkRateLimit(timestamps, now + i).timestamps;
    }
    // Past enough that even the last-recorded timestamp (now + MAX - 1) has aged out.
    const later = now + RATE_LIMIT_MAX_WRITES + RATE_LIMIT_WINDOW_MS + 1;
    const result = checkRateLimit(timestamps, later);
    expect(result.allowed).toBe(true);
    // Every prior timestamp aged out — only the new write remains.
    expect(result.timestamps).toEqual([later]);
  });
});

describe('splitSaveChunks: saves chunked under the DO 2 MB-per-value cap', () => {
  it('round-trips: joining the chunks reproduces the body exactly', () => {
    const body = 'x'.repeat(SAVE_CHUNK_CHARS * 2 + 123);
    const chunks = splitSaveChunks(body);
    expect(chunks).toHaveLength(3);
    expect(chunks[0]).toHaveLength(SAVE_CHUNK_CHARS);
    expect(chunks[2]).toHaveLength(123);
    expect(chunks.join('')).toBe(body);
  });

  it('an empty body yields no chunks; a small one yields itself', () => {
    expect(splitSaveChunks('')).toEqual([]);
    expect(splitSaveChunks('{"a":1}')).toEqual(['{"a":1}']);
  });

  it('never splits a surrogate pair at a chunk boundary', () => {
    // '😀' is a surrogate pair; place its high surrogate exactly on the boundary.
    const body = 'a'.repeat(9) + '😀' + 'b'.repeat(5);
    const chunks = splitSaveChunks(body, 10);
    for (const c of chunks) {
      const last = c.charCodeAt(c.length - 1);
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false); // no dangling high surrogate
    }
    expect(chunks.join('')).toBe(body);
  });

  it('a degenerate chunk size still terminates and round-trips', () => {
    const body = '😀😀';
    const chunks = splitSaveChunks(body, 1);
    expect(chunks.join('')).toBe(body);
  });
});

describe('validateSavePayload', () => {
  it('accepts valid JSON and rejects garbage (small bodies fully parsed)', () => {
    expect(validateSavePayload('{"version":63}')).toBeNull();
    expect(validateSavePayload('not json at all')).toMatch(/not valid JSON/);
  });

  it('rejects anything over the ceiling with a size message', () => {
    expect(validateSavePayload('x', 0)).toMatch(/online limit/);
    expect(MAX_SAVE_BYTES).toBeGreaterThan(20_000_000); // "reasonably large" saves fit
  });

  it('large bodies skip the full parse but must still look like a JSON object', () => {
    const bigValid = '{"k":"' + 'x'.repeat(20) + '"}';
    const bigGarbage = 'x'.repeat(30);
    // Force the "large" path with a tiny fullParseLimit.
    expect(validateSavePayload(bigValid, MAX_SAVE_BYTES, 10)).toBeNull();
    expect(validateSavePayload(bigGarbage, MAX_SAVE_BYTES, 10)).toMatch(/JSON object/);
    expect(FULL_PARSE_LIMIT).toBeLessThan(MAX_SAVE_BYTES);
  });
});

describe('issue ledger (S9): the dev contract, one ledger per project', () => {
  const sha = (c: string) => c.repeat(64);
  const ledger = (over: Partial<{ ids: string[]; lastSeq: number; files: string[] }> = {}) => ({
    hasId: (id: string) => (over.ids ?? []).includes(id),
    lastSeq: over.lastSeq ?? 0,
    hasFile: (f: string) => (over.files ?? []).includes(f),
  });
  const rec = (o: Record<string, unknown>) => JSON.stringify({ id: 'issue_a', seq: 1, files: [{ blobId: sha('a') }], snapshot: { blobId: sha('b') }, ...o });

  it('accepts the next record whose files are stored', () => {
    expect(checkIssueRecord(rec({}), ledger({ files: [sha('a'), sha('b')] }))).toEqual({
      ok: true, id: 'issue_a', seq: 1, blobs: [sha('a'), sha('b')],
    });
  });

  it('refuses a duplicate id and a seq gap with 409, naming the next number', () => {
    expect(checkIssueRecord(rec({}), ledger({ ids: ['issue_a'] }))).toMatchObject({ ok: false, status: 409 });
    expect(checkIssueRecord(rec({ seq: 3 }), ledger({ lastSeq: 1 }))).toMatchObject({
      ok: false, status: 409, error: 'the next issue is number 2', expected: 2,
    });
  });

  it('refuses a record naming a file not stored, or no snapshot', () => {
    const r = checkIssueRecord(rec({}), ledger({ files: [sha('a')] }));
    expect(r).toMatchObject({ ok: false, status: 400, missing: [sha('b')] });
    expect(checkIssueRecord(rec({ snapshot: undefined }), ledger({ files: [sha('a')] }))).toMatchObject({ ok: false, status: 400 });
  });

  it('refuses malformed bodies and records without id or seq', () => {
    expect(checkIssueRecord('{', ledger())).toMatchObject({ ok: false, status: 400 });
    expect(checkIssueRecord(JSON.stringify({ seq: 1 }), ledger())).toMatchObject({ ok: false, status: 400 });
    expect(checkIssueRecord('x'.repeat(MAX_ISSUE_RECORD_BYTES + 1), ledger())).toMatchObject({ ok: false, status: 400 });
  });

  it('reads a file path, splits bytes into row-sized chunks, and hashes to lowercase hex', () => {
    expect(issueFilePath(`/api/issues/files/${sha('c')}`)).toBe(sha('c'));
    expect(issueFilePath('/api/issues/files/XYZ')).toBeNull();
    expect(issueFilePath('/api/issues')).toBeNull();
    const parts = splitIssueFile(new Uint8Array(2500), 1000);
    expect(parts.map((p) => p.length)).toEqual([1000, 1000, 500]);
    expect(splitIssueFile(new Uint8Array(0))).toHaveLength(1);
    expect(ISSUE_FILE_CHUNK_BYTES).toBeLessThan(2_000_000);
    expect(hexOf(new Uint8Array([0, 15, 255]).buffer)).toBe('000fff');
  });
});
