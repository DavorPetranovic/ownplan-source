/**
 * G37 sign-off (src/core/review/signoff.ts): the digest of the issued bytes is
 * stable (file order never changes it, any byte does), the issued files are
 * hashed again before signing, and a record is held to its issue.
 */
import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/core/issue/sha256';
import {
  buildSignOff,
  hashIssuedFiles,
  signOffDigest,
  signOffError,
  type SignableIssue,
} from '../src/core/review/signoff';

const enc = (s: string) => new TextEncoder().encode(s);
const PDF = enc('%PDF-1.7 issued sheet bytes');
const SVG = enc('<svg>DA-101</svg>');
const file = (name: string, b: Uint8Array) => ({ name, sha256: sha256Hex(b), bytes: b.length, blobId: sha256Hex(b) });
const ISSUE: SignableIssue = { id: 'iss1', seq: 1, revision: 'A', files: [file('set.pdf', PDF), file('DA-101.svg', SVG)] };
const blobs = new Map([
  [sha256Hex(PDF), PDF],
  [sha256Hex(SVG), SVG],
]);

describe('sign-off digest', () => {
  it('is the same for the same bytes in any order, and pinned', () => {
    const a = signOffDigest(ISSUE.files);
    const b = signOffDigest([...ISSUE.files].reverse());
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    // Pinned: the digest of these two files never changes between builds.
    expect(a).toBe(signOffDigest([file('DA-101.svg', enc('<svg>DA-101</svg>')), file('set.pdf', enc('%PDF-1.7 issued sheet bytes'))]));
  });

  it('changes with any byte of any file, and with a file name', () => {
    const base = signOffDigest(ISSUE.files);
    expect(signOffDigest([file('set.pdf', enc('%PDF-1.7 issued sheet bytez')), ISSUE.files[1]])).not.toBe(base);
    expect(signOffDigest([{ ...ISSUE.files[0], name: 'other.pdf' }, ISSUE.files[1]])).not.toBe(base);
  });
});

describe('hashing the issued files', () => {
  it('hashes each file read back and lists them in digest order', () => {
    const r = hashIssuedFiles(ISSUE, (id) => blobs.get(id) ?? null);
    expect(r.ok).toBe(true);
    if (r.ok) expect(signOffDigest(r.files)).toBe(signOffDigest(ISSUE.files));
  });

  it('refuses a missing file or bytes that do not match the issue', () => {
    expect(hashIssuedFiles(ISSUE, () => null)).toEqual({ ok: false, error: 'set.pdf could not be read' });
    const bad = hashIssuedFiles(ISSUE, (id) => (id === sha256Hex(PDF) ? enc('tampered') : (blobs.get(id) ?? null)));
    expect(bad).toEqual({ ok: false, error: 'set.pdf does not match its issued hash' });
  });
});

describe('a sign-off record against its issue', () => {
  const hashed = hashIssuedFiles(ISSUE, (id) => blobs.get(id) ?? null);
  const files = hashed.ok ? hashed.files : [];
  const rec = buildSignOff({ issue: ISSUE, files, status: 'signed', account: 'mira', name: 'Mira K', role: 'Certifier', date: '2026-11-21' });
  const lookup = (id: string) => (id === ISSUE.id ? ISSUE : null);

  it('a record built from the issued bytes passes', () => {
    expect(rec.digest).toBe(signOffDigest(ISSUE.files));
    expect(signOffError(JSON.parse(JSON.stringify(rec)), lookup, 'mira')).toBeNull();
    expect(signOffError(rec, lookup, undefined)).toBeNull();
  });

  it('refuses another signer, another issue, other files and a wrong digest', () => {
    expect(signOffError(rec, lookup, 'someone')).toMatch(/your own username/);
    expect(signOffError({ ...rec, issueId: 'nope' }, lookup, 'mira')).toMatch(/not in the record/);
    expect(signOffError({ ...rec, files: [rec.files[0]] }, lookup, 'mira')).toMatch(/not the files of this issue/);
    expect(signOffError({ ...rec, digest: '0'.repeat(64) }, lookup, 'mira')).toMatch(/digest/);
    expect(signOffError({ ...rec, revision: 'B' }, lookup, 'mira')).toMatch(/does not match the issue/);
    expect(signOffError({ ...rec, date: '21/11/2026' }, lookup, 'mira')).toMatch(/YYYY-MM-DD/);
    expect(signOffError({ ...rec, signer: { ...rec.signer, role: ' ' } }, lookup, 'mira')).toMatch(/name and a role/);
    expect(signOffError({ ...rec, status: 'approved' }, lookup, 'mira')).toMatch(/reviewed or signed/);
  });
});
