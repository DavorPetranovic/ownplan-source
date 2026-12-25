/**
 * The dev server's side of parts saves (incremental scale, stage 14), the
 * same contract as the Worker (worker/index.ts DemoStore.saveParts): a parts
 * frame is checked (worker/logic.ts checkPartsSave), every part the head names
 * must be stored already or come with the frame (else the missing hashes come
 * back, 422), and new parts are kept once under their hash in
 * `dev-saves/parts/`.
 *
 * Each version is still written as `dev-saves/save-NNNN.json` (the assembled
 * project, pretty-printed as before), so the scripts that read dev saves
 * (scripts/repro/kit.ts) keep working; a
 * `save-NNNN.head` beside it names the version's head part, so a load that
 * asks for parts gets the frame. The .head also holds the SHA-256 of the JSON
 * it was written with, and a load serves the frame only while the JSON on disk
 * still matches: a JSON written later under that number (a git checkout, a
 * script's save, an agent's edit) wins, since it is the record. Dev keeps
 * every part (no pruning) and, like dev JSON saves, has no size ceiling
 * unless `maxBytes` is given (the Worker's 413 check, worker/logic.ts).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assembleFrame, decodeEntries, frameOf, headRefs, type FrameEntry, type PartKind } from '../src/core/persistence/saveParts';
import { checkPartsSave, isStaleBase, partsFrameBytes, partsSaveTooLarge } from '../worker/logic';

const partFile = (dir: string, hash: string, kind: PartKind): string => path.join(dir, 'parts', `${hash}.${kind}.gz`);

const findPart = (dir: string, hash: string): { kind: PartKind; file: string } | null => {
  for (const kind of ['json', 'bin', 'head'] as PartKind[]) {
    const file = partFile(dir, hash, kind);
    if (fs.existsSync(file)) return { kind, file };
  }
  return null;
};

export type DevPartsSaveResult =
  | { status: 200; version: number; file: string }
  | { status: 400; error: string }
  | { status: 409; current: number }
  | { status: 413; error: string }
  | { status: 422; missing: string[] };

/**
 * Save a parts frame as the next dev version (`current` gives the newest one,
 * 0 for none; `base` the client's X-Base-Version, null unchecked). `current`
 * is read again after the last await, just before the version is written, so
 * two saves that overlap (two tabs, a tab and a script) can never both pass the
 * base check or both write the same number (stage 14 review, round 2).
 */
export const devSaveParts = async (
  dir: string,
  frame: Uint8Array,
  current: number | (() => number),
  base: number | null,
  maxBytes: number = Number.POSITIVE_INFINITY,
): Promise<DevPartsSaveResult> => {
  const currentOf = typeof current === 'function' ? current : () => current;
  const check = await checkPartsSave(frame, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
  if (!check.ok) return { status: 400, error: check.error };
  const before = currentOf();
  if (isStaleBase(base, before)) return { status: 409, current: before };
  const carried = new Map(check.entries.map((e) => [e.hash, e]));
  const missing = check.refs.filter((h) => !carried.has(h) && !findPart(dir, h));
  if (missing.length) return { status: 422, missing };
  const sizes = [...new Set([check.headHash, ...check.refs])].map(
    (h) => carried.get(h)?.gz.length ?? fs.statSync((findPart(dir, h) as { file: string }).file).size,
  );
  const tooLarge = partsSaveTooLarge(partsFrameBytes(sizes), maxBytes);
  if (tooLarge) return { status: 413, error: tooLarge };
  fs.mkdirSync(path.join(dir, 'parts'), { recursive: true });
  for (const e of check.entries) if (!findPart(dir, e.hash)) fs.writeFileSync(partFile(dir, e.hash, e.kind), e.gz);
  // The assembled project, for the scripts that read dev saves as JSON.
  const entries = frameEntries(dir, check.headHash, check.refs);
  if (!entries) return { status: 400, error: 'a part vanished while saving' };
  const root = assembleFrame(await decodeEntries(entries));
  // No await from here to the writes: the base check and the number hold.
  const now = currentOf();
  if (isStaleBase(base, now)) return { status: 409, current: now };
  const version = now + 1;
  const name = `save-${String(version).padStart(4, '0')}`;
  const json = JSON.stringify(root, null, 2);
  fs.writeFileSync(path.join(dir, `${name}.json`), json, 'utf8');
  fs.writeFileSync(path.join(dir, `${name}.head`), `${check.headHash}\n${sha256(json)}\n`, 'utf8');
  return { status: 200, version, file: `${name}.json` };
};

const frameEntries = (dir: string, headHash: string, refs: string[]): FrameEntry[] | null => {
  const out: FrameEntry[] = [];
  for (const h of [headHash, ...refs]) {
    const p = findPart(dir, h);
    if (!p) return null;
    out.push({ kind: p.kind, hash: h, gz: new Uint8Array(fs.readFileSync(p.file)) });
  }
  return out;
};

const sha256 = (data: string | Buffer): string => crypto.createHash('sha256').update(data).digest('hex');

/** Drop the .head of dev version `version` (a JSON save written under that number replaces it). */
export const devForgetFrame = (dir: string, version: number): void => {
  fs.rmSync(path.join(dir, `save-${String(version).padStart(4, '0')}.head`), { force: true });
};

/**
 * The frame of dev version `version`, or null when it was saved as JSON, its
 * JSON was replaced since (the .head no longer matches it), or a part is gone.
 */
export const devLoadFrame = async (dir: string, version: number): Promise<Uint8Array | null> => {
  const name = `save-${String(version).padStart(4, '0')}`;
  const headFile = path.join(dir, `${name}.head`);
  const jsonFile = path.join(dir, `${name}.json`);
  if (!fs.existsSync(headFile) || !fs.existsSync(jsonFile)) return null;
  const [headHash, jsonHash] = fs.readFileSync(headFile, 'utf8').split(/\s+/);
  if (!jsonHash || jsonHash !== sha256(fs.readFileSync(jsonFile))) return null;
  const head = findPart(dir, headHash);
  if (!head) return null;
  const decoded = await decodeEntries([{ kind: 'head', hash: headHash, gz: new Uint8Array(fs.readFileSync(head.file)) }]);
  const entries = frameEntries(dir, headHash, headRefs(decoded.head));
  return entries ? frameOf(entries) : null;
};
