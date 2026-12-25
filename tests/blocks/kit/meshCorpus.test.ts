/**
 * Lint of the committed mesh-boolean-3d corpus (tests/fixtures/blocks/
 * mesh-boolean-3d/): budgets, the six robust categories, expect-ok operands
 * closed, invalid and float32-limit inputs may-fail, known caps, and every
 * knownDefect naming an adapter and its BUILD-LOG finding.
 */
import { describe, expect, it } from 'vitest';
import { readFixtures } from './load';
import { meshBoolean3DSpec } from './specs/meshBoolean3D';
import { toleranceFor } from './tolerance';
import { meshOrigin, toLocal, topology } from './geom/mesh';

describe('kit lint: the committed mesh-boolean-3d corpus', () => {
  const all = readFixtures('mesh-boolean-3d');
  const CAPS = new Set(['welds', 'requiresManifoldInput', 'manifoldOutput', 'provenance', 'deterministic', 'float64Internal']);

  it('exists, fits the strict budget and has every robust category', () => {
    expect(all.length).toBeGreaterThan(50);
    expect(all.filter((f) => f.tier === 's' || f.tier === 'm').length).toBeLessThanOrEqual(300);
    const cats = new Set(all.filter((f) => f.id.startsWith('robust/')).map((f) => f.id.split('/')[1]));
    for (const c of ['degenerate', 'collinear', 'coincident', 'near-zero', 'survey', 'crossing']) expect(cats.has(c), c).toBe(true);
    expect(all.some((f) => f.id.startsWith('real/'))).toBe(true);
    expect(all.some((f) => f.id.startsWith('harvest/'))).toBe(true);
  });

  it('expect-ok operands are closed; invalid and float32-limit inputs are may-fail; requires names real caps', () => {
    const bad: string[] = [];
    for (const f of all) {
      for (const r of f.requires) if (!CAPS.has(r.split('=')[0])) bad.push(`${f.id}: unknown cap ${r}`);
      if ((f.tags.includes('invalid-input') || f.tags.includes('float32-limit')) && f.expect !== 'may-fail') bad.push(`${f.id}: must be may-fail`);
      const v = (f.truths as { volume?: unknown }).volume;
      if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v >= 0)) bad.push(`${f.id}: truth volume ${String(v)}`);
      if (f.expect !== 'ok') continue;
      const input = meshBoolean3DSpec.decode(f);
      const tol = toleranceFor(f, {}, meshBoolean3DSpec.measure(input), true).lengthMm;
      const meshes = [input.target, ...input.ops.map((o) => o.mesh)];
      const o = meshOrigin(meshes);
      meshes.forEach((m, i) => {
        if (!topology(toLocal(m, o), tol).closed) bad.push(`${f.id}: operand ${i} is open in an expect-ok fixture`);
      });
    }
    expect(bad).toEqual([]);
  });

  it('every knownDefect names an adapter id and a reference', () => {
    for (const f of all) for (const [id, ref] of Object.entries(f.knownDefect)) expect(`${id} ${ref}`).toMatch(/^\S+@\S+ (BUILD-LOG|results Q\d+ )/);
  });
});
