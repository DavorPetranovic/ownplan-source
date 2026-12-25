import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');
const engine = path.join(root, 'src/render/vegetation/engine');

function sources(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sources(p);
    return /\.(ts|tsx|js|jsx|mjs)$/.test(e.name) ? [p] : [];
  });
}

/** Module names in static imports, re-exports, side-effect imports and import(). */
function imports(file: string): string[] {
  const text = fs.readFileSync(file, 'utf8');
  return [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm)].map((m) => m[1]);
}

const short = (file: string) => path.relative(root, file).split(path.sep).join('/');

describe('vegetation boundaries', () => {
  it('keeps the engine on three and its own files', () => {
    const files = sources(engine);
    expect(files.length).toBeGreaterThan(10);
    const outside = files.flatMap((f) =>
      imports(f)
        .filter((m) => m !== 'three' && !(m.startsWith('.') && path.resolve(path.dirname(f), m).startsWith(engine + path.sep)))
        .map((m) => `${short(f)} imports ${m}`),
    );
    expect(outside).toEqual([]);
  });

  it('loads the engine on demand only', () => {
    const src = path.join(root, 'src');
    const target = (f: string, m: string) => path.resolve(m.startsWith('@') ? src : path.dirname(f), m);
    const all = sources(src).filter((f) => !f.startsWith(engine + path.sep));
    // Type imports leave nothing in a bundle.
    const statics = (f: string) =>
      [...fs.readFileSync(f, 'utf8').matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\bfrom\s*)?['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    const importers = (goal: string): string[] => all.filter((f) => statics(f).some((m) => target(f, m) === goal || target(f, m).startsWith(goal + path.sep))).map(short);
    const inside = ['src/render/vegetation/instances.ts', 'src/render/vegetation/packSource.ts', 'src/render/vegetation/plantingScene.ts'];
    expect(importers(engine).sort()).toEqual(inside);
    for (const f of ['instances', 'packSource', 'plantingScene']) {
      expect(importers(path.join(src, 'render/vegetation', f)).filter((i) => !inside.includes(i) && i !== 'src/render/scene3d/Vegetation3D.tsx')).toEqual([]);
    }
    expect(importers(path.join(src, 'render/scene3d/Vegetation3D'))).toEqual([]);
    expect(fs.readFileSync(path.join(src, 'render/scene3d/Planting3D.tsx'), 'utf8')).toContain("import('./Vegetation3D')");
  });

  it('keeps the engine out of the core and the worker', () => {
    const reach = [...sources(path.join(root, 'src/core')), ...sources(path.join(root, 'worker'))].flatMap((f) =>
      imports(f)
        .filter((m) => /vegetation/.test(m))
        .map((m) => `${short(f)} imports ${m}`),
    );
    expect(reach).toEqual([]);
  });
});
