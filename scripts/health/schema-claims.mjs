// Weekly schema-version ledger: which unmerged branch or dirty worktree claims
// which SCHEMA_VERSION, against origin/main. Read-only (run `git fetch` first).
// usage: node schema-claims.mjs      (run from the repo root)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const FILE = 'src/core/types.ts';
const git = (...a) => {
  try {
    return execFileSync('git', a, { encoding: 'utf8', maxBuffer: 256e6, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return '';
  }
};
const ver = (text) => Number(/SCHEMA_VERSION = (\d+)/.exec(text)?.[1] ?? NaN);
const at = (ref) => ver(git('show', `${ref}:${FILE}`));
const MAIN = 'origin/main';
const mainV = at(MAIN);
const text = git('show', `${MAIN}:${FILE}`);

// 1. The changelog comment above the constant names every version once.
const noted = new Set([...text.matchAll(/^\/\/ v(\d+)(?:\s*→\s*v?(\d+))?[:\s]/gm)].flatMap((m) => [Number(m[1]), ...(m[2] ? [Number(m[2])] : [])]));
const unnoted = [];
for (let v = 2; v <= mainV; v++) if (!noted.has(v)) unnoted.push(v);
console.log(`${MAIN} SCHEMA_VERSION = ${mainV}; versions with no "// vN:" changelog line in ${FILE}: ${JSON.stringify(unnoted)}`);

// 2. Bumps on main in the last 7 / 30 days.
for (const d of [7, 30]) {
  const old = git('rev-list', '-1', `--before=${d} days ago`, MAIN).trim();
  console.log(`bumps on main, last ${d} days: ${old ? mainV - at(old) : '?'} (was v${old ? at(old) : '?'})`);
}

// 3. Branches with unmerged commits.
const refs = git('for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes/origin')
  .split('\n').filter((r) => r && r !== 'origin' && !r.endsWith('/HEAD') && r !== MAIN);
const seen = new Map();
const rows = [];
let merged = 0;
for (const r of refs) {
  const sha = git('rev-parse', r).trim();
  if (seen.has(sha)) continue;
  seen.set(sha, r);
  const ahead = Number(git('rev-list', '--count', `${MAIN}..${r}`).trim());
  if (!ahead) { merged++; continue; }
  const base = git('merge-base', MAIN, r).trim();
  const v = at(r), bv = at(base);
  const behind = Number(git('rev-list', '--count', `${r}..${MAIN}`).trim());
  rows.push({ where: r, ahead, behind, base: bv, carries: v, bumps: v > bv, date: git('log', '-1', '--format=%cs', r).trim() });
}
// 4. Worktrees with an uncommitted bump.
const wts = git('worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9));
for (const w of wts) {
  const f = path.join(w, FILE);
  if (!fs.existsSync(f)) continue;
  const v = ver(fs.readFileSync(f, 'utf8'));
  const hv = ver(git('-C', w, 'show', `HEAD:${FILE}`));
  if (v !== hv) rows.push({ where: `${w} (uncommitted)`, ahead: 0, behind: Number(git('-C', w, 'rev-list', '--count', `HEAD..${MAIN}`).trim()), base: hv, carries: v, bumps: v > hv, date: 'working tree' });
}
console.log(`refs: ${refs.length} (${seen.size} distinct tips), fully merged into ${MAIN}: ${merged}, unmerged: ${rows.filter((r) => !r.where.includes('uncommitted')).length}`);
for (const r of rows) {
  const verdict = !r.bumps ? 'no bump' : r.carries <= mainV ? `STALE CLAIM: v${r.carries} is already taken on main (now v${mainV})` : `claims v${r.carries}`;
  console.log(`  ${r.where} | ahead ${r.ahead} behind ${r.behind} | base v${r.base} -> carries v${r.carries} | ${r.date} | ${verdict}`);
}
const claims = rows.filter((r) => r.bumps && r.carries > mainV);
const byV = {};
for (const c of claims) (byV[c.carries] ??= []).push(c.where);
const collisions = Object.entries(byV).filter(([, w]) => w.length > 1);
console.log(`live claims above main: ${claims.length}; collisions (same number on 2+ streams): ${collisions.length} ${JSON.stringify(collisions)}`);
console.log(`stale claims (bumped to a number main already used): ${rows.filter((r) => r.bumps && r.carries <= mainV).length}`);
