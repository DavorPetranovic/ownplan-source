/**
 * Block-system guard. Root deps only; runs in CI.
 *
 * - Import ownership: each wrapped engine has one owner file (its adapter).
 *   Every other current importer is listed in PENDING with an expiry; a
 *   routing commit removes its entries (a stale entry fails, so the list
 *   can only shrink).
 * - Lab isolation: nothing under src/ imports lab/; no *.test / *.spec file
 *   under lab/ (the root default include would pick it up); no npm
 *   workspaces; every lab dependency is exact.
 * - Fixture budgets for tests/fixtures/blocks/.
 * - Version pins: each production adapter's version constant equals the
 *   installed package (entries arrive with the adapters).
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..', '..');
const rel = (abs: string): string => path.relative(ROOT, abs).split(path.sep).join('/');

const walk = (dir: string, keep: (name: string) => boolean, skipDir: (name: string) => boolean = () => false): string[] => {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!skipDir(e.name)) out.push(...walk(abs, keep, skipDir));
    } else if (keep(e.name)) out.push(abs);
  }
  return out;
};

/** Source text with comments blanked out (strings, template literals and regex-free code kept). */
const stripComments = (src: string): string => {
  let out = '';
  let i = 0;
  let quote: string | null = null;
  while (i < src.length) {
    const c = src[i];
    const d = src[i + 1];
    if (quote) {
      out += c;
      if (c === '\\') {
        out += d ?? '';
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i++;
      continue;
    }
    if (c === '/' && d === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && d === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    out += c;
    i++;
  }
  return out;
};

interface ImportRef {
  file: string; // repo-relative importer
  spec: string;
  typeOnly: boolean;
}

const isTypeOnlyClause = (clause: string): boolean => {
  const c = clause.trim();
  if (/^type\s/.test(c)) return true;
  const braces = /^\{([^}]*)\}$/.exec(c);
  if (!braces) return false;
  const names = braces[1].split(',').map((s) => s.trim()).filter(Boolean);
  return names.length > 0 && names.every((n) => /^type\s/.test(n));
};

const importsOf = (abs: string): ImportRef[] => {
  const text = stripComments(fs.readFileSync(abs, 'utf8'));
  const file = rel(abs);
  const out: ImportRef[] = [];
  const fromRe = /\b(?:import|export)\s+([^'";]*?)\s*\bfrom\s*['"]([^'"]+)['"]/g;
  for (const m of text.matchAll(fromRe)) out.push({ file, spec: m[2], typeOnly: isTypeOnlyClause(m[1]) });
  const bareRe = /\bimport\s*['"]([^'"]+)['"]/g;
  for (const m of text.matchAll(bareRe)) out.push({ file, spec: m[1], typeOnly: false });
  const dynRe = /\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const m of text.matchAll(dynRe)) out.push({ file, spec: m[1], typeOnly: false });
  return out;
};

const SRC_FILES = walk(path.join(ROOT, 'src'), (n) => /\.(c|m)?(t|j)sx?$/.test(n), (n) => n === 'node_modules');
const ALL_IMPORTS = SRC_FILES.flatMap(importsOf);

const VENDOR_HLR = 'src/vendor/three-edge-projection/';

/** The wrapped engine a specifier reaches, if any. */
const libraryOf = (ref: ImportRef): string | null => {
  const s = ref.spec;
  for (const pkg of ['polygon-clipping', 'earcut', 'cdt2d', 'manifold-3d']) if (s === pkg || s.startsWith(`${pkg}/`)) return pkg;
  if (s.startsWith('.')) {
    const target = rel(path.resolve(ROOT, path.dirname(ref.file), s));
    if (`${target}/`.startsWith(VENDOR_HLR) || target.startsWith(VENDOR_HLR)) {
      return ref.file.startsWith(VENDOR_HLR) ? null : 'three-edge-projection (vendored)';
    }
  }
  return null;
};

/** Owner files after migration (design section 9). A trailing '/' is a directory prefix. */
const OWNERS: Record<string, { value: string[]; typeOnly?: string[] }> = {
  'polygon-clipping': { value: ['src/core/blocks/polygon-boolean-2d/polygonClipping.ts'] },
  earcut: { value: ['src/core/blocks/polygon-triangulation-2d/earcut.ts'] },
  cdt2d: { value: ['src/core/blocks/terrain-tin-cdt/cdt2d.ts'] },
  'manifold-3d': {
    value: ['src/render/blocks/install.ts'],
    typeOnly: ['src/core/blocks/mesh-boolean-3d/', 'src/core/boolean/engine.ts'],
  },
  'three-edge-projection (vendored)': { value: ['src/render/blocks/hidden-line-projection/threeEdgeProjection.ts'] },
};

/** Current importers awaiting their routing commit. Remove an entry in the commit that routes it. */
const PENDING_EXPIRES = '2027-02-28';
const PENDING: { lib: string; file: string; commit: number }[] = [
];

const owns = (prefixes: string[] | undefined, file: string): boolean =>
  (prefixes ?? []).some((p) => (p.endsWith('/') ? file.startsWith(p) : file === p));

describe('blocks guard: import ownership', () => {
  const tracked = ALL_IMPORTS.map((r) => ({ ...r, lib: libraryOf(r) })).filter((r): r is ImportRef & { lib: string } => r.lib !== null);

  it('finds the wrapped engines (scanner sanity)', () => {
    expect(SRC_FILES.length).toBeGreaterThan(100);
    expect(tracked.length).toBeGreaterThan(0);
  });

  it('every import of a wrapped engine comes from its owner or a PENDING entry', () => {
    const bad = tracked
      .filter((r) => {
        const o = OWNERS[r.lib];
        if (owns(o.value, r.file)) return false;
        if (r.typeOnly && owns(o.typeOnly, r.file)) return false;
        return !PENDING.some((p) => p.lib === r.lib && p.file === r.file);
      })
      .map((r) => `${r.file} imports ${r.spec}${r.typeOnly ? ' (type)' : ''}: route it through the ${r.lib} block`);
    expect(bad).toEqual([]);
  });

  it('every PENDING entry still imports its engine (remove entries as call sites are routed)', () => {
    const stale = PENDING.filter((p) => !tracked.some((r) => r.lib === p.lib && r.file === p.file)).map(
      (p) => `${p.file} no longer imports ${p.lib}: delete its PENDING entry`,
    );
    expect(stale).toEqual([]);
  });

  it(`PENDING has not expired (${PENDING_EXPIRES})`, () => {
    const today = new Date().toISOString().slice(0, 10);
    expect(PENDING.length === 0 || today <= PENDING_EXPIRES, `PENDING expired on ${PENDING_EXPIRES} with ${PENDING.length} entries`).toBe(true);
  });
});

describe('blocks guard: lab isolation', () => {
  it('nothing under src/ imports lab/', () => {
    const bad = ALL_IMPORTS.filter((r) => {
      // '/lab/...' is a Vite root-relative id (the overlay's own boot path); src must never use it.
      if (r.spec.startsWith('@lab/') || r.spec.startsWith('/lab/') || r.spec.includes('lab/node_modules')) return true;
      if (!r.spec.startsWith('.')) return false;
      const target = rel(path.resolve(ROOT, path.dirname(r.file), r.spec));
      return target === 'lab' || target.startsWith('lab/');
    }).map((r) => `${r.file} -> ${r.spec}`);
    expect(bad).toEqual([]);
  });

  it('no *.test / *.spec file under lab/ (lab specs are *.lab.ts)', () => {
    // lab/.cache is gitignored scratch (lab:new --git fetches upstream repos there) and Vitest's default exclude
    // already skips every .cache folder; anything else under lab/ would be collected by the root default include.
    const bad = walk(path.join(ROOT, 'lab'), (n) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(n), (n) => n === 'node_modules' || n === '.cache').map(rel);
    expect(bad).toEqual([]);
  });

  it('the root package has no npm workspaces and the root tsconfig does not include lab/', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.workspaces).toBeUndefined();
    const ts = JSON.parse(fs.readFileSync(path.join(ROOT, 'tsconfig.json'), 'utf8'));
    expect((ts.include as string[]).some((p) => p === 'lab' || p.startsWith('lab/'))).toBe(false);
  });

  it('every lab dependency is pinned exactly (npm aliases included)', () => {
    const file = path.join(ROOT, 'lab', 'package.json');
    if (!fs.existsSync(file)) return;
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
    const deps: Record<string, string> = { ...pkg.dependencies, ...pkg.devDependencies };
    const exact = /^(npm:(@[^/]+\/)?[^@]+@)?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
    const bad = Object.entries(deps).filter(([, v]) => !exact.test(v)).map(([k, v]) => `${k}: ${v}`);
    expect(bad).toEqual([]);
  });
});

describe('blocks guard: fixture budgets', () => {
  const FIXTURES = path.join(ROOT, 'tests', 'fixtures', 'blocks');
  const blocks = fs.existsSync(FIXTURES) ? fs.readdirSync(FIXTURES, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [];

  it('each committed fixture is at most 256 KB, each block at most 8 MB and 300 strict fixtures', () => {
    const bad: string[] = [];
    for (const block of blocks) {
      // heldout/ is gitignored until the user approves committing it (tests/blocks/kit/load.ts HELDOUT_DIR).
      const files = walk(path.join(FIXTURES, block), (n) => n.endsWith('.json') && n !== 'heavy.lock.json', (n) => n === 'heldout');
      let total = 0;
      let strict = 0;
      for (const f of files) {
        const size = fs.statSync(f).size;
        total += size;
        if (size > 256 * 1024) bad.push(`${rel(f)}: ${size} B > 256 KB`);
        const tier = (JSON.parse(fs.readFileSync(f, 'utf8')) as { tier?: string }).tier;
        if (tier === 's' || tier === 'm') strict++;
      }
      if (total > 8 * 1024 * 1024) bad.push(`${block}: ${total} B > 8 MB`);
      if (strict > 300) bad.push(`${block}: ${strict} strict fixtures > 300`);
    }
    expect(bad).toEqual([]);
  });
});

/**
 * Production adapter version constants (design section 8, D24). Each block's
 * first commit adds its entry; `exactSpec` checks that the root package.json
 * spec is exactly the installed version (commit 11, Q2 b: every wrapped npm
 * engine is pinned exactly since 2026-11-09).
 */
const VERSION_PINS: { pkg: string; file: string; constant: string; exactSpec: boolean }[] = [
  { pkg: 'polygon-clipping', file: 'src/core/blocks/polygon-boolean-2d/polygonClipping.ts', constant: 'POLYGON_CLIPPING_VERSION', exactSpec: true },
  { pkg: 'earcut', file: 'src/core/blocks/polygon-triangulation-2d/earcut.ts', constant: 'EARCUT_VERSION', exactSpec: true },
  { pkg: 'cdt2d', file: 'src/core/blocks/terrain-tin-cdt/cdt2d.ts', constant: 'CDT2D_VERSION', exactSpec: true },
  { pkg: 'manifold-3d', file: 'src/core/blocks/mesh-boolean-3d/manifold.ts', constant: 'MANIFOLD_VERSION', exactSpec: true },
];

/** Production adapter file per npm engine (design section 2 layout). Once a file exists, its pin entry is required. */
const ENGINE_ADAPTERS: Record<string, string> = {
  'polygon-clipping': 'src/core/blocks/polygon-boolean-2d/polygonClipping.ts',
  earcut: 'src/core/blocks/polygon-triangulation-2d/earcut.ts',
  cdt2d: 'src/core/blocks/terrain-tin-cdt/cdt2d.ts',
  'manifold-3d': 'src/core/blocks/mesh-boolean-3d/manifold.ts',
};

describe('blocks guard: version pins', () => {
  it('every production adapter that exists has a VERSION_PINS entry (the list cannot stay empty by accident)', () => {
    const missing = Object.entries(ENGINE_ADAPTERS)
      .filter(([pkg, file]) => fs.existsSync(path.join(ROOT, file)) && !VERSION_PINS.some((p) => p.pkg === pkg))
      .map(([pkg, file]) => `${file} exists: add its ${pkg} version constant to VERSION_PINS`);
    expect(missing).toEqual([]);
  });

  it('each adapter version constant equals the installed package', () => {
    const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const bad: string[] = [];
    for (const pin of VERSION_PINS) {
      const src = fs.readFileSync(path.join(ROOT, pin.file), 'utf8');
      const m = new RegExp(`export const ${pin.constant} = '([^']+)'`).exec(src);
      const installed = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', pin.pkg, 'package.json'), 'utf8')).version;
      if (!m) bad.push(`${pin.file}: no ${pin.constant}`);
      else if (m[1] !== installed) bad.push(`${pin.constant} = ${m[1]}, installed ${pin.pkg} is ${installed}`);
      const spec = rootPkg.dependencies?.[pin.pkg];
      if (pin.exactSpec && spec !== installed) bad.push(`root spec ${pin.pkg}@${spec} is not exactly ${installed}`);
    }
    expect(bad).toEqual([]);
  });

  it('the vendored HLR adapter id names the commit in its README-VENDOR.md (design section 8)', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/render/blocks/hidden-line-projection/threeEdgeProjection.ts'), 'utf8');
    const sha = /export const THREE_EDGE_PROJECTION_SHA = '([0-9a-f]{7})'/.exec(src)?.[1];
    const readme = fs.readFileSync(path.join(ROOT, 'src/vendor/three-edge-projection/README-VENDOR.md'), 'utf8');
    const commit = /\*\*Commit:\*\*\s*`([0-9a-f]{40})`/.exec(readme)?.[1];
    expect(sha, 'THREE_EDGE_PROJECTION_SHA').toBeDefined();
    expect(commit?.startsWith(sha as string), `README-VENDOR commit ${commit} vs adapter ${sha}`).toBe(true);
    expect(src).toContain('id: `three-edge-projection@${THREE_EDGE_PROJECTION_SHA}`');
  });
});
