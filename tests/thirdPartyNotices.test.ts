/**
 * THIRD-PARTY-NOTICES.md lists every runtime dependency the app ships, with the installed version (Q6 a of the
 * block-system increment-1 results, 2026-11-09). Regenerate both files with `npm run notices` after a dependency
 * change; this test fails until you do for a root dependency or a listed package whose locked version moved. A
 * transitive package newly entering the bundle needs the build: `npm run notices:check` (CI runs it).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const notices = read('THIRD-PARTY-NOTICES.md');
const headings = [...notices.matchAll(/^## (\S+) (\S+)$/gm)].filter((m) => m[2] !== '(vendored)').map((m) => `${m[1]}@${m[2]}`);
/** The text of one `## <name> <version>` entry, down to the next `## ` heading (its `###` subsections included). */
const section = (heading: string): string => {
  const start = notices.indexOf(`\n${heading}\n`);
  if (start < 0) return '';
  const next = notices.indexOf('\n## ', start + heading.length + 2);
  return notices.slice(start, next < 0 ? undefined : next);
};

describe('third-party notices', () => {
  it('keeps the Ownplan licence separate from third-party terms and ships the complete text', () => {
    expect(JSON.parse(read('package.json')).license).toBe('SEE LICENSE IN LICENSE');
    expect(JSON.parse(read('package-lock.json')).packages[''].license).toBe('SEE LICENSE IN LICENSE');
    expect(read('public/ownplan-licence.txt')).toBe(read('LICENSE'));
    expect(read('LICENSE')).toContain('Ownplan Source Available Licence');
    expect(read('LICENSE')).toContain('less than USD 10,000,000');
    expect(read('LICENSE')).toContain('fewer than 100 people');
  });

  it('every runtime dependency in package.json has an entry at its installed version', () => {
    const deps = Object.keys((JSON.parse(read('package.json')) as { dependencies: Record<string, string> }).dependencies);
    const missing = deps
      .map((name) => `${name}@${(JSON.parse(read(`node_modules/${name}/package.json`)) as { version: string }).version}`)
      .filter((id) => !headings.includes(id));
    expect(missing, 'run npm run notices').toEqual([]);
  });

  it('every listed package version is still in package-lock.json (a transitive bump makes it stale)', () => {
    const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { version?: string }> };
    const locked = new Set(
      Object.entries(lock.packages)
        .filter(([key]) => key.includes('node_modules/'))
        .map(([key, v]) => `${key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length)}@${v.version}`),
    );
    expect(headings.length).toBeGreaterThan(10);
    expect(headings.filter((id) => !locked.has(id)), 'run npm run notices').toEqual([]);
  });

  it('the manifold-3d entry carries the Apache-2.0 text and what manifold.wasm compiles in', () => {
    const manifold = (JSON.parse(read('node_modules/manifold-3d/package.json')) as { version: string }).version;
    const s = section(`## manifold-3d ${manifold}`);
    const own = s.slice(0, s.indexOf('\n### '));
    for (const t of ['Apache License', 'Version 2.0, January 2004', 'TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION']) expect(own).toContain(t);
    for (const t of ['### Clipper2', 'Boost Software License - Version 1.0', '### linalg', 'Sterling Orsten', '### Emscripten runtime', 'University of Illinois/NCSA']) expect(s).toContain(t);
  });

  it('carries the vendored HLR licence', () => {
    const s = section('## three-edge-projection (vendored)');
    expect(s).toContain('MIT License');
    expect(s).toContain('Copyright (c) 2023 Garrett Johnson');
  });

  it('the deployed copy in public/ is the same text', () => {
    expect(read('public/third-party-notices.txt')).toBe(notices);
  });
});
