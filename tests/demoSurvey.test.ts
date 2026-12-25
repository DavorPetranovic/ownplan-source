/**
 * The bundled demo survey ships publicly in the app bundle. It is synthetic
 * (scripts/example-survey.mjs writes it from an invented site), so it must say
 * so and carry nothing that looks like a real site identifier: no deposited
 * plan number, no numbered lot or house, no authoring-software provenance.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { prepareDxf } from '../src/state/dxf/prepareDxf';

const dxf = readFileSync(join(__dirname, '..', 'src', 'state', 'dxf', 'example', 'SURVEY.dxf'), 'utf8');

describe('demo survey', () => {
  it('is labelled as synthetic', () => {
    expect(dxf).toContain('SYNTHETIC EXAMPLE DATA');
  });

  it('carries no plan number, lot or house numbers, or Archicad provenance', () => {
    expect(dxf).not.toMatch(/DP ?\d{3,}/);
    expect(dxf).not.toMatch(/LOT \d/);
    expect(dxf).not.toMatch(/NO\.\d/);
    expect(dxf).not.toMatch(/created in Archicad/i);
  });

  it('parses with every entity drawn: line work, labels, block inserts, points and the dimension', () => {
    const p = prepareDxf(dxf);
    expect(p.skipped).toEqual({});
    expect(p.renderedCount).toBe(p.entityCount);
    expect(p.textLabels.some((t) => t.text === 'TREE')).toBe(true); // text-only block INSERT
    expect(p.textLabels.some((t) => t.layer === 'BOUNDARY_BEARING' && /^\d+°\d\d'\d\d"$/.test(t.text))).toBe(true);
    expect(Object.keys(p.layers)).toEqual(expect.arrayContaining(['BOUNDARY', 'CONTOUR_MAJOR', 'CONTOUR_MINOR', 'SPOT_LEVEL']));
  });
});
