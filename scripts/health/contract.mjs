// Weekly contract check: API routes on the Worker, the dev middleware and the
// client, read from a git ref (default origin/main). Read-only.
// usage: node contract.mjs [ref]     (run from the repo root)
import { execFileSync } from 'node:child_process';

const ref = process.argv[2] ?? 'origin/main';
const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 256e6 });
const show = (p) => git('show', `${ref}:${p}`);
const ls = (dir) => git('ls-tree', '-r', '--name-only', ref, dir).split('\n').filter(Boolean);

// A route = /api/<seg>[/<seg>] ; hashes and ids after that are dropped.
const routes = (text) => {
  const out = new Set();
  const plain = text.replace(/\\\//g, '/');
  for (const m of plain.matchAll(/\/api\/([a-z][a-z-]*)(?:\/([a-z][a-z-]*))?/g)) {
    out.add(`/api/${m[1]}${m[2] ? `/${m[2]}` : ''}`);
  }
  return out;
};
const union = (files) => {
  const all = new Set();
  for (const f of files) for (const r of routes(show(f))) all.add(r);
  return all;
};

const worker = union(ls('worker').filter((f) => f.endsWith('.ts')));
const dev = union(['vite.config.ts']);
const client = union(ls('src').filter((f) => /\.(ts|tsx)$/.test(f)));
const minus = (a, b) => [...a].filter((x) => !b.has(x)).sort();
const top = (set) => new Set([...set].map((r) => r.split('/').slice(0, 3).join('/')));

console.log(`ref ${ref} @ ${git('rev-parse', '--short', ref).trim()}`);
console.log(`worker routes (${worker.size}): ${[...worker].sort().join(' ')}`);
console.log(`dev routes    (${dev.size}): ${[...dev].sort().join(' ')}`);
console.log(`client routes (${client.size}): ${[...client].sort().join(' ')}`);
console.log(`A client calls, Worker lacks  (must be 0): ${JSON.stringify(minus(client, worker))}`);
console.log(`B client calls, dev lacks (top segment)  : ${JSON.stringify(minus(top(client), top(dev)))}`);
console.log(`C Worker serves, no client caller        : ${JSON.stringify(minus(worker, client))}`);
console.log(`D dev serves, Worker lacks    (must be 0): ${JSON.stringify(minus(top(dev), top(worker)))}`);

// run_worker_first must cover every Worker-handled prefix.
const wr = show('wrangler.jsonc');
const first = JSON.parse(/"run_worker_first"\s*:\s*(\[[^\]]*\])/.exec(wr)[1]);
const covered = (p) => first.some((g) => (g.endsWith('/*') ? p.startsWith(g.slice(0, -1)) || p === g.slice(0, -2) : p === g));
const widx = show('worker/index.ts');
const nonApi = new Set();
for (const m of widx.matchAll(/pathname\s*===\s*'(\/[^']*)'|pathname\.startsWith\('(\/[^']*)'\)/g)) nonApi.add(m[1] ?? m[2]);
const uncovered = [...nonApi, ...worker].filter((p) => !covered(p));
console.log(`run_worker_first ${JSON.stringify(first)}; Worker paths outside it (must be 0): ${JSON.stringify(uncovered)}`);

// Limits: the Worker's named constants, and the numeric literals the dev
// middleware repeats instead of importing them.
const logic = show('worker/logic.ts');
const limits = {};
for (const m of logic.matchAll(/^export const ((?:MAX|SAVE|FULL|LEDGER|RATE|ISSUE|NOTE)_[A-Z_]+)\s*=\s*([0-9_ *]+)/gm)) {
  limits[m[1]] = Function(`return ${m[2].replace(/_/g, '')}`)();
}
console.log(`limits ${JSON.stringify(limits)}`);
const vite = show('vite.config.ts');
console.log(`dev imports worker/logic: ${/from '\.\/worker\//.test(vite)}`);
const lits = [...vite.matchAll(/\b(\d{1,3}(?:_\d{3})+|\d{3,})\b/g)].map((m) => Number(m[1].replace(/_/g, '')));
const vals = new Set(Object.values(limits));
console.log(`dev numeric literals ${JSON.stringify([...new Set(lits)].sort((a, b) => a - b))}`);
console.log(`Worker limits with no matching literal in dev: ${JSON.stringify(Object.entries(limits).filter(([, v]) => !lits.includes(v)).map(([k]) => k))}`);
console.log(`dev empty-load status: ${/statusCode = 204/.test(vite) ? 204 : '?'}; Worker empty-load status: ${/no online save yet', \{ status: 404/.test(widx) ? 404 : '?'}; client handles 204: ${/status === 204/.test(show('src/App.tsx'))}`);
void vals;
