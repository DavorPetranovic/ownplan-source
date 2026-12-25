// Read-only: duplicate exported helpers, unreferenced exports, doc coverage, slice test coverage.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const walkAll = (dirs) => { const out = []; const w = (d) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = d + '/' + e.name; if (e.isDirectory()) { if (!['node_modules', 'dist', '.cache', '.git'].includes(e.name)) w(p); } else out.push(p); } }; dirs.forEach(w); return out; };
const ls = (p) => (fs.existsSync('.git') ? execSync(`git ls-files ${p}`, { encoding: 'utf8' }).split('\n').filter((f) => f && fs.existsSync(f)) : walkAll(p.split(' ')));
const isCode = (f) => /\.(c|m)?(t|j)sx?$/.test(f) && !f.endsWith('.d.ts');
const SRC = ls('src worker').filter(isCode).filter((f) => !f.startsWith('src/vendor/'));
const OTHER = [...ls('tests scripts').filter(isCode), 'vite.config.ts'];
const text = new Map();
for (const f of [...SRC, ...OTHER]) text.set(f, fs.readFileSync(f, 'utf8'));

// exported function/const names per file
const exportsOf = (f) => {
  const out = [];
  for (const m of text.get(f).matchAll(/^export\s+(?:async\s+)?(function\*?|const|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm)) out.push({ kind: m[1], name: m[2] });
  return out;
};
const byName = new Map();
const all = [];
for (const f of SRC) for (const e of exportsOf(f)) { all.push({ ...e, file: f }); if (e.kind === 'function' || e.kind === 'const') { if (!byName.has(e.name)) byName.set(e.name, []); byName.get(e.name).push(f); } }
const dups = [...byName].filter(([, fs2]) => new Set(fs2).size > 1).sort((a, b) => b[1].length - a[1].length);
console.log(`== EXPORTED VALUE NAMES DEFINED IN >1 FILE: ${dups.length} (of ${byName.size} distinct)`);
for (const [n, fl] of dups.slice(0, 40)) console.log(`  ${n}: ${fl.join(', ')}`);

// local (non-exported) top-level helper names defined in >=3 files
const local = new Map();
for (const f of SRC) for (const m of text.get(f).matchAll(/^(?:const|function)\s+([a-z][\w$]*)\s*(?:=\s*(?:async\s*)?\(|\()/gm)) { if (!local.has(m[1])) local.set(m[1], new Set()); local.get(m[1]).add(f); }
const ldups = [...local].filter(([, s]) => s.size >= 3).sort((a, b) => b[1].size - a[1].size);
console.log(`== PRIVATE TOP-LEVEL HELPER NAMES REDEFINED IN >=3 FILES: ${ldups.length}`);
for (const [n, s] of ldups.slice(0, 25)) console.log(`  ${n} x${s.size}: ${[...s].slice(0, 4).join(', ')}${s.size > 4 ? ', ...' : ''}`);

// unreferenced exports: name appears as a word in no OTHER file (src, tests, scripts, lab) and only once in own file
const wordCount = (t, n) => (t.match(new RegExp(`(?<![\\w$])${n.replace(/\$/g, '\\$')}(?![\\w$])`, 'g')) ?? []).length;
const dead = [], internalOnly = [], testOnly = [];
for (const e of all) {
  let src = 0, other = 0;
  for (const [f, t] of text) { if (f === e.file || !t.includes(e.name)) continue; if (wordCount(t, e.name) > 0) { if (SRC.includes(f)) src++; else other++; } }
  if (src > 0) continue;
  const own = wordCount(text.get(e.file), e.name);
  if (other > 0) testOnly.push(e); else if (own <= 1) dead.push(e); else internalOnly.push(e);
}
console.log(`== EXPORTS: ${all.length} total; never referenced anywhere (dead): ${dead.length}; referenced only by tests/scripts: ${testOnly.length}; used only inside own file (needless export): ${internalOnly.length}`);
const perFile = {};
for (const e of dead) perFile[e.file] = (perFile[e.file] ?? 0) + 1;
console.log('  dead by kind:', JSON.stringify(dead.reduce((a, e) => ((a[e.kind] = (a[e.kind] ?? 0) + 1), a), {})));
for (const e of dead.filter((x) => x.kind === 'function' || x.kind === 'const' || x.kind === 'class').slice(0, 60)) console.log(`  dead ${e.kind} ${e.name}  (${e.file})`);

// ARCHITECTURE.md coverage (skipped while the repo has no docs/ARCHITECTURE.md)
const arch = fs.existsSync('docs/ARCHITECTURE.md') ? fs.readFileSync('docs/ARCHITECTURE.md', 'utf8') : null;
const slices = SRC.filter((f) => f.startsWith('src/state/slices/'));
if (arch !== null) {
const missing = SRC.filter((f) => !arch.includes(path.basename(f)) );
const byDir = {};
for (const f of missing) { const d = f.split('/').slice(0, 3).join('/'); byDir[d] = (byDir[d] ?? 0) + 1; }
console.log(`== ARCHITECTURE.md: ${SRC.length - missing.length}/${SRC.length} non-vendor code files mentioned by basename; ${missing.length} unmentioned`);
console.log('  unmentioned by dir:', JSON.stringify(Object.fromEntries(Object.entries(byDir).sort((a, b) => b[1] - a[1]).slice(0, 15))));
const sm = slices.filter((f) => !arch.includes(path.basename(f)) && !arch.includes('`' + path.basename(f, '.ts') + '`'));
console.log(`  slices unmentioned in ARCHITECTURE.md: ${sm.length}/${slices.length}: ${sm.map((f) => path.basename(f)).join(', ')}`);
}

// slice test coverage: slice file imported by any test
const tests = [...text].filter(([f]) => f.startsWith('tests/'));
const untested = slices.filter((f) => { const b = 'slices/' + path.basename(f, '.ts'); return !tests.some(([, t]) => t.includes(b + "'") || t.includes(b + '"')); });
console.log(`== SLICES NOT IMPORTED DIRECTLY BY ANY TEST: ${untested.length}/${slices.length}: ${untested.map((f) => path.basename(f)).join(', ')}`);
// ui/render files with a test importing them
const uiRender = SRC.filter((f) => f.startsWith('src/ui/') || f.startsWith('src/render/'));
const touched = uiRender.filter((f) => { const b = path.basename(f).replace(/\.tsx?$/, ''); return tests.some(([, t]) => new RegExp(`from ['"][^'"]*/${b}['"]`).test(t)); });
console.log(`== UI/RENDER FILES IMPORTED DIRECTLY BY A TEST: ${touched.length}/${uiRender.length}; test files: ${tests.length}`);
