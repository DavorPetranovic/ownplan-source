// Read-only: list backticked path-like tokens in docs (at a git ref) that do not resolve to a tracked file/dir.
// usage: node doc-paths.mjs <ref> <doc> [<doc>...]   (run from the repo root)
import { execFileSync } from 'node:child_process';
const [ref, ...docs] = process.argv.slice(2);
const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 1 << 28 });
const files = git('ls-tree', '-r', '--name-only', '-z', ref).split('\0').filter(Boolean);
const fileSet = new Set(files);
const dirSet = new Set();
for (const f of files) { const p = f.split('/'); for (let i = 1; i < p.length; i++) dirSet.add(p.slice(0, i).join('/')); }
const noExt = new Set(files.map((f) => f.replace(/\.(tsx?|mjs|js|md|json)$/, '')));
const prefixes = ['', 'src/', 'src/core/', 'src/ui/', 'src/state/', 'src/render/', 'tests/', 'docs/'];
const exists = (t) => prefixes.some((p) => fileSet.has(p + t) || dirSet.has((p + t).replace(/\/$/, '')) || noExt.has(p + t));
const looksLikePath = (t) =>
  /^[\w@.~-]+(\/[\w@. \-+&—]+)+\/?$/.test(t) && !/^https?:/.test(t) && !t.startsWith('~') && !t.startsWith('@') &&
  !t.startsWith('/api') && !/^\d/.test(t) && !/^(stream|feature|origin|scratch)\//.test(t) &&
  (/\.(tsx?|mjs|js|md|json|jsonc|ps1|yml|yaml|css|html)$/.test(t) || /^(src|tests|scripts|worker|docs|public|core|state|render|ui|agent|\.github)\//.test(t));
let grand = 0, grandAll = 0;
for (const doc of docs) {
  const text = git('show', `${ref}:${doc}`);
  const seen = new Map();
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(/`([^`\n]+)`/g)) {
      let t = m[1].trim().replace(/[,;:]$/, '').replace(/#.*$/, '').replace(/:\d+(-\d+)?$/, '');
      if (t.includes('*') || t.includes('<') || t.includes('{') || t.includes('…')) continue;
      if (!looksLikePath(t)) continue;
      if (!seen.has(t)) seen.set(t, i + 1);
    }
  });
  const dead = [...seen].filter(([t]) => !exists(t));
  grand += dead.length; grandAll += seen.size;
  console.log(`${doc}: ${dead.length} dead of ${seen.size} path refs`);
  for (const [t, ln] of dead) console.log(`   L${ln}  ${t}`);
}
console.log(`TOTAL dead=${grand} of ${grandAll}`);
