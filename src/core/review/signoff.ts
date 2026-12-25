/**
 * Reviewer sign-off on an issue (G37). A reviewer marks an Issue as reviewed
 * or signed, with their name, role and date, against the bytes that were
 * issued: each issued file's SHA-256, read back from the issue ledger and
 * hashed again here, and one digest over the whole set. The signed artifact
 * is those bytes; nothing is re-rendered to sign it.
 *
 * Sign-offs are append-only records in the issue ledger's own store
 * (`/api/issues/signoffs`), beside the issues they name. A later sign-off
 * never edits an earlier one; the register lists them all.
 *
 * Pure and dependency-free, so the app, the Worker and the dev middleware
 * check a record the same way.
 */
import { sha256Hex } from '../issue/sha256';
import { newReviewId } from './types';

export type SignOffStatus = 'reviewed' | 'signed';

export const SIGN_OFF_STATUSES: readonly SignOffStatus[] = ['reviewed', 'signed'];

/** One issued file as signed. */
export interface SignOffFile {
  name: string;
  sha256: string;
  bytes: number;
}

export interface SignOffRecord {
  id: string;
  recordVersion: 1;
  /** ISO timestamp of the record. */
  at: string;
  issueId: string;
  issueSeq: number;
  /** The revision the issue gave its revised sheets. */
  revision: string;
  status: SignOffStatus;
  /** `account` is the signed-in username; `name` and `role` are as the reviewer typed them. */
  signer: { account: string; name: string; role: string };
  /** The date the reviewer signs for (YYYY-MM-DD). */
  date: string;
  /** The issued files, in digest order. */
  files: SignOffFile[];
  /** SHA-256 over the files (`signOffDigest`). */
  digest: string;
  comment?: string;
}

/** The slice of an Issue a sign-off is checked against. */
export interface SignableIssue {
  id: string;
  seq: number;
  revision: string;
  files: { name: string; sha256: string; bytes: number; blobId: string }[];
}

const SHA_RE = /^[0-9a-f]{64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_SIGN_OFF_TEXT = 200;

/** The files in digest order: by hash, then name. */
export const sortSignOffFiles = (files: readonly SignOffFile[]): SignOffFile[] =>
  [...files]
    .map((f) => ({ name: f.name, sha256: f.sha256, bytes: f.bytes }))
    .sort((a, b) => (a.sha256 < b.sha256 ? -1 : a.sha256 > b.sha256 ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

/**
 * The digest a sign-off carries: SHA-256 over one line per file
 * (`<sha256> <bytes> <name>`), in digest order. The order the files are
 * listed in never changes it; any byte of any file does.
 */
export const signOffDigest = (files: readonly SignOffFile[]): string =>
  sha256Hex(sortSignOffFiles(files).map((f) => `${f.sha256} ${f.bytes} ${f.name}\n`).join(''));

/**
 * Hash the issued bytes again and compare them with the issue record. Every
 * file must be present and match its recorded SHA-256, else the sign-off is
 * refused (an error names the file).
 */
export const hashIssuedFiles = (
  issue: SignableIssue,
  bytesOf: (blobId: string) => Uint8Array | null,
): { ok: true; files: SignOffFile[] } | { ok: false; error: string } => {
  if (!issue.files.length) return { ok: false, error: 'this issue has no files to sign' };
  const files: SignOffFile[] = [];
  for (const f of issue.files) {
    const bytes = bytesOf(f.blobId);
    if (!bytes) return { ok: false, error: `${f.name} could not be read` };
    const sha = sha256Hex(bytes);
    if (sha !== f.sha256) return { ok: false, error: `${f.name} does not match its issued hash` };
    files.push({ name: f.name, sha256: sha, bytes: bytes.length });
  }
  return { ok: true, files: sortSignOffFiles(files) };
};

export const buildSignOff = (input: {
  issue: SignableIssue;
  files: SignOffFile[];
  status: SignOffStatus;
  account: string;
  name: string;
  role: string;
  date: string;
  comment?: string;
  at?: string;
}): SignOffRecord => {
  const files = sortSignOffFiles(input.files);
  const comment = input.comment?.trim();
  return {
    id: newReviewId('sgn'),
    recordVersion: 1,
    at: input.at ?? new Date().toISOString(),
    issueId: input.issue.id,
    issueSeq: input.issue.seq,
    revision: input.issue.revision,
    status: input.status,
    signer: { account: input.account, name: input.name.trim(), role: input.role.trim() },
    date: input.date,
    files,
    digest: signOffDigest(files),
    ...(comment ? { comment } : {}),
  };
};

const str = (v: unknown, max = MAX_SIGN_OFF_TEXT): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

/**
 * Why a POSTed sign-off cannot be recorded, or null. It must name an issue in
 * the ledger, list exactly that issue's files with their recorded hashes,
 * carry the digest of that list, and be signed by `account` (the session's
 * username; undefined skips the check, as the dev server has no accounts).
 */
export const signOffError = (
  raw: unknown,
  issueById: (id: string) => SignableIssue | null,
  account: string | undefined,
): string | null => {
  if (typeof raw !== 'object' || raw === null) return 'a sign-off must be an object';
  const r = raw as Partial<SignOffRecord> & Record<string, unknown>;
  if (!str(r.id, 80)) return 'a sign-off needs an id';
  if (r.recordVersion !== 1) return 'a sign-off is record version 1';
  if (!str(r.at, 40)) return 'a sign-off needs a time';
  if (!SIGN_OFF_STATUSES.includes(r.status as SignOffStatus)) return 'a sign-off is reviewed or signed';
  const s = r.signer as SignOffRecord['signer'] | undefined;
  if (!s || !str(s.account, 64) || !str(s.name) || !str(s.role)) return 'a sign-off needs a name and a role';
  if (account !== undefined && s.account !== account) return 'a sign-off carries its signer: your own username';
  if (typeof r.date !== 'string' || !DATE_RE.test(r.date)) return 'a sign-off date is YYYY-MM-DD';
  if (r.comment !== undefined && (typeof r.comment !== 'string' || r.comment.length > 2000)) return 'a sign-off comment is text';
  if (typeof r.issueId !== 'string') return 'a sign-off names an issue';
  const issue = issueById(r.issueId);
  if (!issue) return `issue ${r.issueId} is not in the record`;
  if (r.issueSeq !== issue.seq || r.revision !== issue.revision) return 'the sign-off does not match the issue';
  if (!Array.isArray(r.files) || r.files.some((f) => !f || typeof f.name !== 'string' || typeof f.sha256 !== 'string' || !SHA_RE.test(f.sha256) || typeof f.bytes !== 'number'))
    return 'a sign-off lists its files';
  const want = signOffDigest(issue.files);
  if (signOffDigest(r.files) !== want) return 'the signed files are not the files of this issue';
  if (r.digest !== want) return 'the sign-off digest does not match its files';
  return null;
};

/** Whether a ledger row looks like a sign-off this build can read. */
export const isSignOff = (x: unknown): x is SignOffRecord => {
  const r = x as Partial<SignOffRecord> | null;
  return (
    !!r &&
    typeof r.id === 'string' &&
    typeof r.issueId === 'string' &&
    typeof r.digest === 'string' &&
    !!r.signer &&
    Array.isArray(r.files) &&
    SIGN_OFF_STATUSES.includes(r.status as SignOffStatus)
  );
};
