import { describe, it, expect } from 'vitest';
import { prepareDxf } from '@state/dxf/prepareDxf';

/** Minimal DXF: an ENTITIES section wrapping the given entity blocks. */
const dxf = (entities: string): string =>
  ['0', 'SECTION', '2', 'ENTITIES', entities, '0', 'ENDSEC', '0', 'EOF'].join('\n');

const LINE = ['0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '10', '21', '5'].join('\n');

// A closed (group code 70 = 1) 3-vertex lightweight polyline forming a triangle.
const TRIANGLE = [
  '0', 'LWPOLYLINE', '8', '0', '90', '3', '70', '1',
  '10', '0', '20', '0',
  '10', '10', '20', '0',
  '10', '0', '20', '10',
].join('\n');

const CIRCLE = ['0', 'CIRCLE', '8', '0', '10', '5', '20', '5', '40', '2'].join('\n');

const TEXT = ['0', 'TEXT', '8', '0', '10', '0', '20', '0', '40', '1', '1', 'hi'].join('\n');

describe('prepareDxf', () => {
  it('turns a LINE into a single two-point polyline', () => {
    const out = prepareDxf(dxf(LINE));
    expect(out.entityCount).toBe(1);
    expect(out.renderedCount).toBe(1);
    expect(out.polylines).toEqual([[[0, 0], [10, 5]]]);
  });

  it('closes a closed LWPOLYLINE by repeating its first point', () => {
    const out = prepareDxf(dxf(TRIANGLE));
    const pl = out.polylines[0];
    expect(pl.length).toBe(4); // 3 vertices + closing point
    expect(pl[0]).toEqual(pl[pl.length - 1]);
  });

  it('tessellates a CIRCLE into a closed loop and reports bounds', () => {
    const out = prepareDxf(dxf(CIRCLE));
    expect(out.renderedCount).toBe(1);
    const pl = out.polylines[0];
    expect(pl.length).toBeGreaterThan(8);
    const last = pl[pl.length - 1];
    expect(last[0]).toBeCloseTo(pl[0][0], 9); // closed (back to the start, modulo FP)
    expect(last[1]).toBeCloseTo(pl[0][1], 9);
    expect(out.bounds).not.toBeNull();
    // radius 2 about (5,5) → bounds roughly [3,3]..[7,7]
    expect(out.bounds!.min[0]).toBeCloseTo(3, 5);
    expect(out.bounds!.max[1]).toBeCloseTo(7, 5);
  });

  it('renders TEXT as a text label (not skipped)', () => {
    const out = prepareDxf(dxf([LINE, TEXT].join('\n')));
    expect(out.entityCount).toBe(2);
    expect(out.renderedCount).toBe(2); // both LINE and TEXT are now drawn
    expect(out.skipped.TEXT).toBeUndefined();
    expect(out.textLabels).toHaveLength(1);
    expect(out.textLabels[0].text).toBe('hi');
    expect(out.textLabels[0].height).toBe(1);
    expect(out.textLabels[0].x).toBe(0);
    expect(out.textLabels[0].y).toBe(0);
  });

  it('returns polylineMeta parallel to polylines with layer and color', () => {
    const out = prepareDxf(dxf(LINE));
    expect(out.polylines).toHaveLength(1);
    expect(out.polylineMeta).toHaveLength(1);
    expect(out.polylineMeta[0].layer).toBe('0');
    expect(out.polylineMeta[0].color).toBeNull(); // ByLayer — no explicit color
  });

  it('returns empty layers when no TABLES section is present', () => {
    const out = prepareDxf(dxf(LINE));
    expect(out.layers).toEqual({});
  });

  it('expands a block INSERT with its position transform', () => {
    // A block "BOX" holding a 0,0→100,0 line, inserted at (1000, 2000).
    const src = [
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '8', '0', '2', 'BOX', '70', '0', '10', '0', '20', '0', '30', '0', '3', 'BOX',
      '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '100', '21', '0',
      '0', 'ENDBLK', '8', '0',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', '0', '2', 'BOX', '10', '1000', '20', '2000', '41', '1', '42', '1', '50', '0',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const out = prepareDxf(src);
    expect(out.entityCount).toBe(1); // one top-level INSERT
    expect(out.renderedCount).toBe(1);
    expect(out.polylines).toEqual([[[1000, 2000], [1100, 2000]]]);
  });

  it('tessellates an ELLIPSE honouring centre, axes and ratio', () => {
    const ELLIPSE = [
      '0', 'ELLIPSE', '8', '0', '10', '0', '20', '0', '11', '10', '21', '0',
      '40', '0.5', '41', '0', '42', String(Math.PI * 2),
    ].join('\n');
    const out = prepareDxf(dxf(ELLIPSE));
    expect(out.renderedCount).toBe(1);
    expect(out.bounds).not.toBeNull();
    expect(out.bounds!.max[0]).toBeCloseTo(10, 1); // major axis 10
    expect(out.bounds!.max[1]).toBeCloseTo(5, 1); // minor axis 10 * 0.5
  });

  it('expands a polyline bulge into an arc', () => {
    // 2-vertex open LWPOLYLINE, bulge 1 on the first vertex = a 180° arc (radius 5).
    // A positive bulge is CCW (per the DXF spec); for this west→east chord that
    // sweeps the arc to the -y side.
    const BULGE = ['0', 'LWPOLYLINE', '8', '0', '90', '2', '70', '0', '10', '0', '20', '0', '42', '1', '10', '10', '20', '0'].join('\n');
    const out = prepareDxf(dxf(BULGE));
    const pl = out.polylines[0];
    expect(pl.length).toBeGreaterThan(2); // tessellated, not a straight chord
    const minY = Math.min(...pl.map((p) => p[1]));
    expect(minY).toBeCloseTo(-5, 1); // arc reaches the radius on the CCW side
  });

  it('draws a POINT as a "+" marker centred on the point (not skipped)', () => {
    const POINT = ['0', 'POINT', '8', '0', '10', '5', '20', '5'].join('\n');
    // Pair it with a LINE so the drawing has a non-zero diagonal to size the marker.
    const out = prepareDxf(dxf([LINE, POINT].join('\n')));
    expect(out.skipped.POINT).toBeUndefined();
    expect(out.renderedCount).toBe(2);
    expect(out.polylines).toHaveLength(3); // LINE (1) + cross (2 segments)
    const cross = out.polylines.slice(1);
    // Each segment is a 2-point span whose midpoint is the point (5, 5).
    for (const seg of cross) {
      expect(seg).toHaveLength(2);
      expect((seg[0][0] + seg[1][0]) / 2).toBeCloseTo(5, 9);
      expect((seg[0][1] + seg[1][1]) / 2).toBeCloseTo(5, 9);
    }
  });

  it('extracts TEXT inside an INSERTed block as a positioned label', () => {
    // Block "TAG" holds a TEXT "A1" at local (0,0); inserted at (100, 200).
    const src = [
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '8', '0', '2', 'TAG', '70', '0', '10', '0', '20', '0', '30', '0', '3', 'TAG',
      '0', 'TEXT', '8', '0', '10', '0', '20', '0', '40', '2', '1', 'A1',
      '0', 'ENDBLK', '8', '0',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', '0', '2', 'TAG', '10', '100', '20', '200', '41', '1', '42', '1', '50', '0',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const out = prepareDxf(src);
    expect(out.entityCount).toBe(1); // one top-level INSERT
    expect(out.renderedCount).toBe(1); // it now draws via its block text
    expect(out.skipped.INSERT).toBeUndefined();
    expect(out.textLabels).toHaveLength(1);
    expect(out.textLabels[0].text).toBe('A1');
    expect(out.textLabels[0].x).toBeCloseTo(100, 9);
    expect(out.textLabels[0].y).toBeCloseTo(200, 9);
    expect(out.textLabels[0].height).toBe(2);
  });

  it('applies the INSERT scale + rotation to block text height and angle', () => {
    // TAG block TEXT at local (1,0); inserted at origin, scale 2, rotated 90°.
    const src = [
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '8', '0', '2', 'TAG', '70', '0', '10', '0', '20', '0', '30', '0', '3', 'TAG',
      '0', 'TEXT', '8', '0', '10', '1', '20', '0', '40', '2', '1', 'A1',
      '0', 'ENDBLK', '8', '0',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', '0', '2', 'TAG', '10', '0', '20', '0', '41', '2', '42', '2', '50', '90',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const out = prepareDxf(src);
    expect(out.textLabels).toHaveLength(1);
    const t = out.textLabels[0];
    expect(t.x).toBeCloseTo(0, 9); // (1,0) rotated 90° · scale 2 → (0, 2)
    expect(t.y).toBeCloseTo(2, 9);
    expect(t.height).toBeCloseTo(4, 9); // 2 · scale 2
    expect(t.rotation).toBeCloseTo(90, 9);
  });
});
