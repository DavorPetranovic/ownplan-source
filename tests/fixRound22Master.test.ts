/**
 * Round 22 follow-up: a sheet template's own linework prints its line type in
 * the PDF, as the template's SVG already did. emitMasterPdf bucketed edges by
 * colour and weight only and wrote no dash operator.
 */
import { describe, it, expect } from 'vitest';
import { emptyModel, createPolygonProfile } from '../src/core/index';
import { emitMasterPdf } from '../src/core/layout/masterContent';

describe('sheet template PDF linework', () => {
  it('dashes a dash-dot edge and resets the dash afterwards', () => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, [[0, 0], [100, 0], [100, 50], [0, 50]], 'P');
    const edges = m.profiles[pid].edgeIds;
    m.edges[edges[0]].lineTypeId = 'line-center';
    const out: string[] = [];
    emitMasterPdf(m, (s) => s, out);
    const dashOps = out.filter((l) => / 0 d \d J$/.test(l));
    expect(dashOps.some((l) => /^\[[\d. ]+\] 0 d/.test(l))).toBe(true);
    expect(out[out.length - 1] === '[] 0 d 0 J' || out.includes('[] 0 d 0 J')).toBe(true);
    // The dashed bucket sets its pattern before its own stroke.
    const dashed = out.findIndex((l) => /^\[[\d. ]+\] 0 d/.test(l));
    expect(out.indexOf('S', dashed)).toBeGreaterThan(dashed);
  });

  it('writes no dash pattern for a template with only solid lines', () => {
    const m = emptyModel();
    createPolygonProfile(m, [[0, 0], [100, 0], [100, 50]], 'P');
    const out: string[] = [];
    emitMasterPdf(m, (s) => s, out);
    expect(out.some((l) => /^\[[\d. ]+\] 0 d/.test(l))).toBe(false);
  });
});
