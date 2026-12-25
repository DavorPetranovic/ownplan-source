// Read-only architecture health probe for Ownplan. Run from the repo root: node <this file> [section]
// Sections: layers | cycles | orphans | sizes | all (default) | metrics (JSON, for arch-ratchet.mjs).
// Reads tracked files only (git ls-files).
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const section = process.argv[2] ?? 'all';
const walkAll = (dirs) => { const out = []; const w = (d) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = d + '/' + e.name; if (e.isDirectory()) { if (!['node_modules', 'dist', '.cache', '.git'].includes(e.name)) w(p); } else out.push(p); } }; dirs.forEach(w); return out; };
// A tracked file deleted in the working tree (not yet committed) is left out.
const tracked = fs.existsSync('.git') ? execSync('git ls-files src worker tests scripts', { encoding: 'utf8' }).split('\n').filter((f) => f && fs.existsSync(f)) : walkAll(['src', 'worker', 'tests', 'scripts']);
const isCode = (f) => /\.(c|m)?(t|j)sx?$/.test(f) && !f.endsWith('.d.ts');
const SRC = tracked.filter((f) => (f.startsWith('src/') || f.startsWith('worker/')) && isCode(f));
const ALL = tracked.filter(isCode);

const stripComments = (src) => {
  let out = '', i = 0, quote = null;
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (quote) { out += c; if (c === '\\') { out += d ?? ''; i += 2; continue; } if (c === quote) quote = null; i++; continue; }
    if (c === '/' && d === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2); const stop = e < 0 ? src.length : e + 2; out += src.slice(i, stop).replace(/[^\n]/g, ' '); i = stop; continue; }
    if (c === '"' || c === "'" || c === '`') quote = c;
    out += c; i++;
  }
  return out;
};
const typeOnly = (clause) => {
  const c = clause.trim();
  if (/^type\s/.test(c)) return true;
  const b = /^\{([^}]*)\}$/s.exec(c);
  if (!b) return false;
  const names = b[1].split(',').map((s) => s.trim()).filter(Boolean);
  return names.length > 0 && names.every((n) => /^type\s/.test(n));
};
const importsOf = (file) => {
  const text = stripComments(fs.readFileSync(path.join(ROOT, file), 'utf8'));
  const out = [];
  for (const m of text.matchAll(/\b(?:import|export)\s+([^'";]*?)\s*\bfrom\s*['"]([^'"]+)['"]/g)) out.push({ spec: m[2], typeOnly: typeOnly(m[1]), dyn: false });
  for (const m of text.matchAll(/\bimport\s*['"]([^'"]+)['"]/g)) out.push({ spec: m[1], typeOnly: false, dyn: false });
  for (const m of text.matchAll(/\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push({ spec: m[1], typeOnly: false, dyn: true });
  return out;
};
const ALIAS = { '@core': 'src/core', '@state': 'src/state', '@render': 'src/render', '@ui': 'src/ui', '@kit': 'tests/blocks/kit' };
const fileSet = new Set(tracked);
const resolve = (from, spec) => {
  let base = null;
  if (spec.startsWith('.')) base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  else if (spec.startsWith('/src/')) base = spec.slice(1);
  else { const a = spec.split('/')[0]; if (ALIAS[a]) base = ALIAS[a] + spec.slice(a.length); }
  if (!base) return null; // bare package
  base = base.replace(/\?.*$/, '');
  for (const c of [base, base + '.ts', base + '.tsx', base + '.js', base + '.mjs', base + '/index.ts', base + '/index.tsx', base.replace(/\.js$/, '.ts')]) if (fileSet.has(c)) return c;
  return base; // unresolved internal (asset etc.)
};
const layerOf = (f) => {
  if (f.startsWith('worker/')) return 'worker';
  const m = /^src\/([^/]+)\//.exec(f);
  return m ? m[1] : f.startsWith('src/') ? 'app' : 'other';
};
const pkgOf = (spec) => (spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]);

const graph = new Map(); // file -> [{to, typeOnly, dyn}]
const pkgUse = []; // {file, pkg, typeOnly}
for (const f of ALL) {
  const edges = [];
  for (const r of importsOf(f)) {
    const to = resolve(f, r.spec);
    if (to) edges.push({ to, typeOnly: r.typeOnly, dyn: r.dyn });
    else pkgUse.push({ file: f, pkg: pkgOf(r.spec), typeOnly: r.typeOnly });
  }
  graph.set(f, edges);
}

// Rule: dependencies point downward only: ui -> render -> state -> core. core has no React/Three.
const RANK = { core: 0, state: 1, render: 2, ui: 3 };
const upward = [];
for (const f of SRC) for (const e of graph.get(f)) {
  const a = layerOf(f), b = layerOf(e.to);
  if (a in RANK && b in RANK && RANK[a] < RANK[b]) upward.push(`${f} -> ${e.to}${e.typeOnly ? ' (type)' : ''}`);
}
const FORBID_CORE = new Set(['react', 'react-dom', 'three', '@react-three/fiber', '@react-three/drei', 'zustand', 'three-mesh-bvh']);
const coreBad = pkgUse.filter((p) => p.file.startsWith('src/core/') && FORBID_CORE.has(p.pkg));
// Tarjan SCC over src+worker, value (non type-only, non dynamic) edges only, or including type-only.
const scc = (includeType) => {
  const idx = new Map(), low = new Map(), on = new Set(), st = [], out = [];
  let n = 0;
  const adj = (f) => (graph.get(f) ?? []).filter((e) => graph.has(e.to) && SRC.includes(e.to) && !e.dyn && (includeType || !e.typeOnly)).map((e) => e.to);
  for (const root of SRC) {
    if (idx.has(root)) continue;
    const work = [[root, 0, null]];
    while (work.length) {
      const fr = work[work.length - 1];
      const [v] = fr;
      if (fr[1] === 0 && !idx.has(v)) { idx.set(v, n); low.set(v, n); n++; st.push(v); on.add(v); fr[2] = adj(v); }
      const nb = fr[2];
      if (fr[1] < nb.length) {
        const w = nb[fr[1]++];
        if (!idx.has(w)) work.push([w, 0, null]);
        else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
      } else {
        if (low.get(v) === idx.get(v)) { const comp = []; let w; do { w = st.pop(); on.delete(w); comp.push(w); } while (w !== v); if (comp.length > 1) out.push(comp); }
        work.pop();
        if (work.length) { const p = work[work.length - 1][0]; low.set(p, Math.min(low.get(p), low.get(v))); }
      }
    }
  }
  return out.sort((a, b) => b.length - a.length);
};
const loc = (f) => fs.readFileSync(f, 'utf8').split('\n').length;

if (section === 'metrics') {
  console.log(JSON.stringify({
    upwardImports: upward,
    valueCycles: scc(false).map((c) => c.slice().sort().join(' <-> ')),
    valueCycleFiles: scc(false).reduce((s, c) => s + c.length, 0),
    corePurity: coreBad.map((p) => `${p.file} imports ${p.pkg}`),
    filesOver1000: SRC.filter((f) => !f.startsWith('src/vendor/')).map((f) => [f, loc(f)]).filter((r) => r[1] > 1000).sort((a, b) => a[1] - b[1]).map(([f, n]) => `${f} (${n} lines)`),
    storeLines: loc('src/state/store.ts'),
    workerLines: loc('worker/index.ts'),
  }));
}

if (section === 'all' || section === 'layers') {
  const matrix = {};
  for (const f of SRC) for (const e of graph.get(f)) {
    const a = layerOf(f), b = layerOf(e.to);
    if (a === b) continue;
    const k = `${a}->${b}`;
    matrix[k] = matrix[k] ?? { value: 0, type: 0 };
    matrix[k][e.typeOnly ? 'type' : 'value']++;
  }
  console.log('== LAYER MATRIX (cross-layer import statements; value / type-only)');
  for (const k of Object.keys(matrix).sort()) console.log(`  ${k.padEnd(18)} ${matrix[k].value} / ${matrix[k].type}`);
  const val = upward.filter((u) => !u.endsWith('(type)'));
  console.log(`== UPWARD IMPORTS (violations of "downward only"): ${upward.length} total, ${val.length} value, ${upward.length - val.length} type-only`);
  const byPair = {};
  for (const u of upward) { const [a, b] = u.replace(' (type)', '').split(' -> '); const k = `${layerOf(a)}->${layerOf(b)}`; byPair[k] = (byPair[k] ?? 0) + 1; }
  console.log('  by pair:', JSON.stringify(byPair));
  for (const u of upward) console.log('  ' + u);
  console.log(`== CORE PURITY (src/core importing react/three/zustand/r3f/three-mesh-bvh): ${coreBad.length} (value ${coreBad.filter((p) => !p.typeOnly).length})`);
  for (const p of coreBad) console.log(`  ${p.file} imports ${p.pkg}${p.typeOnly ? ' (type)' : ''}`);
  const domBad = [];
  for (const f of SRC.filter((x) => x.startsWith('src/core/'))) {
    const t = stripComments(fs.readFileSync(f, 'utf8'));
    const n = (t.match(/\b(document|window|localStorage|indexedDB|navigator)\s*\./g) ?? []).length;
    if (n) domBad.push(`${f}: ${n}`);
  }
  console.log(`== CORE DOM GLOBALS (document./window./localStorage./indexedDB./navigator. in src/core): ${domBad.length} files`);
  for (const d of domBad) console.log('  ' + d);
  const stateBad = pkgUse.filter((p) => p.file.startsWith('src/state/') && ['react', 'react-dom', 'three', '@react-three/fiber', '@react-three/drei'].includes(p.pkg));
  console.log(`== STATE importing react/three: ${stateBad.length} (value ${stateBad.filter((p) => !p.typeOnly).length})`);
  for (const p of stateBad) console.log(`  ${p.file} imports ${p.pkg}${p.typeOnly ? ' (type)' : ''}`);
  const workerSrc = [];
  for (const f of SRC) for (const e of graph.get(f)) {
    if (layerOf(f) === 'worker' && e.to.startsWith('src/')) workerSrc.push(`${f} -> ${e.to}${e.typeOnly ? ' (type)' : ''}`);
    if (layerOf(f) !== 'worker' && e.to.startsWith('worker/')) workerSrc.push(`${f} -> ${e.to}${e.typeOnly ? ' (type)' : ''}`);
  }
  console.log(`== WORKER <-> SRC imports: ${workerSrc.length}`);
  for (const w of workerSrc) console.log('  ' + w);
  const pk = {};
  for (const p of pkgUse.filter((x) => x.file.startsWith('src/') || x.file.startsWith('worker/'))) { const k = `${layerOf(p.file)}:${p.pkg}`; pk[k] = (pk[k] ?? 0) + 1; }
  console.log('== PACKAGE USE BY LAYER (import statements)');
  for (const k of Object.keys(pk).sort()) console.log(`  ${k.padEnd(40)} ${pk[k]}`);
}

if (section === 'all' || section === 'cycles') {
  for (const inc of [false, true]) {
    const c = scc(inc);
    console.log(`== IMPORT CYCLES (${inc ? 'value + type-only' : 'value imports only'}): ${c.length} strongly connected groups, ${c.reduce((s, x) => s + x.length, 0)} files, largest ${c[0]?.length ?? 0}`);
    for (const comp of c.slice(0, 12)) {
      const layers = {};
      for (const f of comp) layers[layerOf(f)] = (layers[layerOf(f)] ?? 0) + 1;
      console.log(`  [${comp.length}] ${JSON.stringify(layers)} e.g. ${comp.slice().sort().slice(0, 6).join(', ')}`);
    }
  }
}

if (section === 'all' || section === 'orphans') {
  const incoming = new Map();
  for (const [f, edges] of graph) for (const e of edges) { if (!incoming.has(e.to)) incoming.set(e.to, new Set()); incoming.get(e.to).add(f); }
  const html = fs.existsSync('index.html') ? fs.readFileSync('index.html', 'utf8') : '';
  const cfg = ['vite.config.ts', 'wrangler.jsonc', 'package.json'].filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const entry = (f) => html.includes('/' + f) || cfg.includes(f) || f === 'src/main.tsx' || f === 'worker/index.ts';
  const orphan = [], testOnly = [];
  for (const f of SRC) {
    if (entry(f)) continue;
    const inc = [...(incoming.get(f) ?? [])].filter((x) => x !== f);
    if (inc.length === 0) orphan.push(f);
    else if (inc.every((x) => x.startsWith('tests/') || x.startsWith('scripts/'))) testOnly.push(f);
  }
  console.log(`== ORPHAN FILES (tracked src/worker code imported by nothing): ${orphan.length}`);
  for (const f of orphan) console.log('  ' + f);
  console.log(`== TEST/SCRIPT-ONLY FILES (imported only from tests/ or scripts/): ${testOnly.length}`);
  for (const f of testOnly) console.log('  ' + f);
}

if (section === 'all' || section === 'sizes') {
  const rows = SRC.map((f) => [f, loc(f)]).sort((a, b) => b[1] - a[1]);
  const total = rows.reduce((s, r) => s + r[1], 0);
  const byLayer = {};
  for (const [f, n] of rows) { const l = layerOf(f); byLayer[l] = byLayer[l] ?? { files: 0, loc: 0 }; byLayer[l].files++; byLayer[l].loc += n; }
  console.log(`== SIZE: ${rows.length} code files, ${total} lines (src + worker, tracked)`);
  for (const l of Object.keys(byLayer).sort()) console.log(`  ${l.padEnd(8)} ${String(byLayer[l].files).padStart(4)} files ${String(byLayer[l].loc).padStart(7)} lines`);
  const nonVendor = rows.filter((r) => !r[0].startsWith('src/vendor/'));
  console.log(`  files > 1000 lines (excl. vendor): ${nonVendor.filter((r) => r[1] > 1000).length}; > 1500: ${nonVendor.filter((r) => r[1] > 1500).length}; > 2000: ${nonVendor.filter((r) => r[1] > 2000).length}`);
  console.log('== TOP 20 (excl. vendor)');
  for (const [f, n] of nonVendor.slice(0, 20)) console.log(`  ${String(n).padStart(6)}  ${f}`);
  const slices = rows.filter((r) => r[0].startsWith('src/state/slices/'));
  console.log(`== STORE: store.ts ${loc('src/state/store.ts')} lines; slices ${slices.length} files, ${slices.reduce((s, r) => s + r[1], 0)} lines; largest ${slices.slice(0, 5).map((r) => `${path.basename(r[0])}=${r[1]}`).join(', ')}`);
}
