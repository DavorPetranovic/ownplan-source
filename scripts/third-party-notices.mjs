#!/usr/bin/env node
/**
 * Writes THIRD-PARTY-NOTICES.md (repo root) and its deployed copy public/third-party-notices.txt from what the
 * production bundle really contains: a `vite build` into a temporary folder, a plugin that records every
 * node_modules package with rendered code (or an emitted asset such as manifold.wasm) in the bundle, and every
 * src/vendor/<name> folder. Each package gets its name, version, licence and the full licence text from its
 * installed folder; the texts a package does not ship (and what is compiled into manifold.wasm) come from
 * scripts/third-party-notices/.
 *
 *   node scripts/third-party-notices.mjs            write both files
 *   node scripts/third-party-notices.mjs --check    exit 1 when either file differs from a fresh run
 *
 * Run it after any change to the runtime dependencies (`npm run notices`; tests/thirdPartyNotices.test.ts and the CI step `npm run notices:check` fail until you do).
 * It never touches dist/; the app's own build is unchanged (public/ is copied as is).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXTRA = path.join(ROOT, 'scripts', 'third-party-notices');
const OUT_MD = path.join(ROOT, 'THIRD-PARTY-NOTICES.md');
const OUT_TXT = path.join(ROOT, 'public', 'third-party-notices.txt');
const check = process.argv.includes('--check');
const t0 = performance.now();
const say = (done, total, item) =>
  console.log(`[third-party-notices] ${done}/${total} ${Math.round((done / total) * 100)}% ${((performance.now() - t0) / 1000).toFixed(1)}s ${item}`);

const extra = (file) => fs.readFileSync(path.join(EXTRA, file), 'utf8').replace(/\r\n/g, '\n').trimEnd();

/** Licence texts a package does not ship in its npm tarball (fetched from the upstream tag; see the README there). */
const TEXT_OVERRIDES = { '@react-three/fiber': '@react-three__fiber-LICENSE.txt' };

/** Code compiled into a package's binary, listed under that package. */
const COMPILED_IN = {
  'manifold-3d': [
    {
      title: 'Clipper2 (compiled into manifold.wasm as the CrossSection backend)',
      meta: 'License: BSL-1.0 · Source: https://github.com/AngusJohnson/Clipper2 at 46f639177fe418f9689e8ddb74f08a870c71f5b4 (fetched by manifold v3.5.1 cmake/manifoldDeps.cmake)',
      text: extra('clipper2-LICENSE.txt'),
    },
    {
      title: 'linalg (compiled into manifold.wasm)',
      meta: 'License: Apache-2.0 (The Manifold Authors), based on a public-domain library · Source: https://github.com/elalish/manifold/blob/v3.5.1/include/manifold/linalg.h',
      text: extra('linalg-credit.txt'),
    },
    {
      title: 'Emscripten runtime (manifold.js glue, embind, musl libc)',
      meta: 'License: MIT or University of Illinois/NCSA Open Source License · Source: https://github.com/emscripten-core/emscripten',
      text: extra('emscripten-LICENSE.txt'),
    },
    {
      title: 'libc++ and libc++abi (compiled into manifold.wasm by Emscripten)',
      meta: 'License: Apache-2.0 WITH LLVM-exception · Source: https://github.com/emscripten-core/emscripten/tree/main/system/lib/libcxx',
      text: extra('llvm-libcxx-LICENSE.txt'),
    },
  ],
};

/** Vendored source folders under src/vendor/ (no package.json of their own). */
const VENDORED = {
  'three-edge-projection': {
    meta: 'License: MIT · Source: https://github.com/gkjohnson/three-edge-projection at 59a0a452c378a84f250c835804eecd14fee703f0, with the local modifications listed in src/vendor/three-edge-projection/README-VENDOR.md',
  },
};

const norm = (id) => id.replace(/\\/g, '/').replace(/^\0/, '').split('?')[0];
const pkgDirOf = (id) => {
  const clean = norm(id);
  const i = clean.lastIndexOf('/node_modules/');
  if (i < 0) return null;
  const rest = clean.slice(i + '/node_modules/'.length).split('/');
  const name = rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
  return { name, dir: clean.slice(0, i + '/node_modules/'.length) + name };
};

const collect = async () => {
  const { build } = await import('vite');
  const found = new Map(); // realpath dir -> name
  const vendored = new Set();
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cadd-notices-'));
  try {
    await build({
      root: ROOT,
      logLevel: 'error',
      build: { outDir, emptyOutDir: true, write: true, reportCompressedSize: false },
      plugins: [
        {
          name: 'cadd-third-party-notices',
          generateBundle(_opts, bundle) {
            const note = (id) => {
              const p = pkgDirOf(id);
              if (p) found.set(fs.realpathSync(p.dir).toLowerCase(), p);
              const v = /\/src\/vendor\/([^/]+)\//.exec(norm(id));
              if (v) vendored.add(v[1]);
            };
            for (const out of Object.values(bundle)) {
              if (out.type === 'chunk') for (const [id, m] of Object.entries(out.modules)) { if (m.renderedLength > 0) note(id); }
              else for (const src of out.originalFileNames ?? []) note(path.resolve(ROOT, src));
            }
          },
        },
      ],
    });
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
  return { packages: [...found.values()], vendored: [...vendored].sort() };
};

const licenceText = (name, dir) => {
  if (TEXT_OVERRIDES[name]) return { text: extra(TEXT_OVERRIDES[name]), from: `scripts/third-party-notices/${TEXT_OVERRIDES[name]}` };
  const files = fs.readdirSync(dir).filter((f) => /^(licen[cs]e|copying)/i.test(f)).sort();
  if (files.length) return { text: files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n').trimEnd()).join('\n\n'), from: files.join(', ') };
  const readme = fs.readdirSync(dir).find((f) => /^readme/i.test(f));
  if (readme) {
    const m = /^#{1,3}\s*licen[cs]e\s*\n([\s\S]*?)(?=\n#{1,3}\s|\s*(?![\s\S]))/im.exec(fs.readFileSync(path.join(dir, readme), 'utf8').replace(/\r\n/g, '\n'));
    if (m && /permission|licen[cs]e/i.test(m[1])) return { text: m[1].trim(), from: `${readme} (License section)` };
  }
  throw new Error(`[third-party-notices] ${name}: no licence text in ${dir}; add scripts/third-party-notices/<name>-LICENSE.txt and TEXT_OVERRIDES`);
};

const fence = (text) => {
  const ticks = text.includes('```') ? '~~~~' : '```';
  return `${ticks}text\n${text}\n${ticks}`;
};

const render = ({ packages, vendored }) => {
  const rows = packages
    .map((p) => {
      const pj = JSON.parse(fs.readFileSync(path.join(p.dir, 'package.json'), 'utf8'));
      const licence = typeof pj.license === 'string' ? pj.license : JSON.stringify(pj.license ?? pj.licenses ?? 'UNKNOWN');
      const repo = typeof pj.repository === 'string' ? pj.repository : pj.repository?.url ?? pj.homepage ?? '';
      return { name: p.name, version: pj.version, licence, repo: repo.replace(/^git\+/, '').replace(/\.git$/, ''), dir: p.dir };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version, undefined, { numeric: true }));
  const seen = new Set();
  const unique = rows.filter((r) => (seen.has(`${r.name}@${r.version}`) ? false : seen.add(`${r.name}@${r.version}`)));
  const total = unique.length + vendored.length;
  const parts = [
    '# Third-party notices',
    '',
    'The Ownplan web app ships the open-source software below in its production bundle. Each entry gives the package, its version, its licence and the full licence and copyright text. Generated from the production build by `node scripts/third-party-notices.mjs`; do not edit by hand.',
    '',
    '| Package | Version | Licence |',
    '|---|---|---|',
    ...unique.map((r) => `| ${r.name} | ${r.version} | ${r.licence} |`),
    ...vendored.map((v) => `| ${v} (vendored in src/vendor/${v}) | ${VENDORED[v]?.meta.match(/at ([0-9a-f]{7})/)?.[1] ?? 'snapshot'} | MIT |`),
  ];
  let done = 0;
  for (const r of unique) {
    const { text } = licenceText(r.name, r.dir);
    parts.push('', `## ${r.name} ${r.version}`, '', `License: ${r.licence}${r.repo ? ` · Source: ${r.repo}` : ''}`, '', fence(text));
    for (const c of COMPILED_IN[r.name] ?? []) parts.push('', `### ${c.title}`, '', c.meta, '', fence(c.text));
    say(++done, total, `${r.name}@${r.version}`);
  }
  for (const v of vendored) {
    const meta = VENDORED[v];
    if (!meta) throw new Error(`[third-party-notices] src/vendor/${v} is in the bundle: add it to VENDORED`);
    const text = fs.readFileSync(path.join(ROOT, 'src', 'vendor', v, 'LICENSE'), 'utf8').replace(/\r\n/g, '\n').trimEnd();
    parts.push('', `## ${v} (vendored)`, '', meta.meta, '', fence(text));
    say(++done, total, `src/vendor/${v}`);
  }
  return `${parts.join('\n')}\n`;
};

const main = async () => {
  console.log('[third-party-notices] building the production bundle into a temporary folder');
  const bundle = await collect();
  console.log(`[third-party-notices] bundle holds ${bundle.packages.length} package folder(s) and ${bundle.vendored.length} vendored folder(s)`);
  const text = render(bundle);
  if (check) {
    const stale = [OUT_MD, OUT_TXT].filter((f) => !fs.existsSync(f) || fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n') !== text);
    if (stale.length) {
      console.error(`[third-party-notices] out of date: ${stale.map((f) => path.relative(ROOT, f)).join(', ')}; run node scripts/third-party-notices.mjs`);
      process.exit(1);
    }
    console.log('[third-party-notices] up to date');
    return;
  }
  fs.writeFileSync(OUT_MD, text, 'utf8');
  fs.writeFileSync(OUT_TXT, text, 'utf8');
  console.log(`[third-party-notices] wrote ${path.relative(ROOT, OUT_MD)} and ${path.relative(ROOT, OUT_TXT)} (${text.length} chars) in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
};

await main();
