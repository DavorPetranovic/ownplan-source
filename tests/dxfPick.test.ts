import { describe, it, expect } from 'vitest';
import { dxfSnapAt, dxfHoverAt } from '@state/dxf/dxfPick';
import type { PreparedDxf, Vec2 } from '@state/dxf/prepareDxf';
import { sameCandidate, type PickCandidate, type ReferencePlacement } from '@core/index';

/** Build a minimal PreparedDxf from polylines + their layer names. */
const makePrepared = (polylines: Vec2[][], layers: string[]): PreparedDxf => {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const pl of polylines)
    for (const [x, y] of pl) {
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    }
  return {
    polylines,
    polylineMeta: polylines.map((_, i) => ({ layer: layers[i] ?? '0', color: null })),
    textLabels: [],
    layers: {},
    bounds: polylines.length ? { min: [minX, minY], max: [maxX, maxY] } : null,
    entityCount: polylines.length,
    renderedCount: polylines.length,
    skipped: {},
  };
};

const PL = (o: Partial<ReferencePlacement> = {}): ReferencePlacement => ({ x: 0, y: 0, scale: 1, rotation: 0, ...o });
const NONE = new Set<string>();

describe('dxfSnapAt', () => {
  // One horizontal segment (0,0) → (10,0) on layer '0'.
  const prepared = makePrepared([[[0, 0], [10, 0]]], ['0']);

  it('snaps to an endpoint when the cursor is near a corner', () => {
    const snap = dxfSnapAt(prepared, PL(), [0.2, 0.1], 1, NONE);
    expect(snap).not.toBeNull();
    expect(snap!.kind).toBe('end');
    expect(snap!.world[0]).toBeCloseTo(0, 9);
    expect(snap!.world[1]).toBeCloseTo(0, 9);
  });

  it('snaps to the segment midpoint when nearest the centre', () => {
    const snap = dxfSnapAt(prepared, PL(), [5, 0.2], 1, NONE);
    expect(snap!.kind).toBe('mid');
    expect(snap!.world[0]).toBeCloseTo(5, 9);
    expect(snap!.world[1]).toBeCloseTo(0, 9);
  });

  it('snaps on-line (perpendicular foot) away from ends and midpoint', () => {
    const snap = dxfSnapAt(prepared, PL(), [2.5, 0.2], 1, NONE);
    expect(snap!.kind).toBe('line');
    expect(snap!.world[0]).toBeCloseTo(2.5, 9);
    expect(snap!.world[1]).toBeCloseTo(0, 9);
  });

  it('returns null when nothing is within the radius', () => {
    expect(dxfSnapAt(prepared, PL(), [5, 50], 1, NONE)).toBeNull();
  });

  it('honours placement scale + rotation, returning a world point', () => {
    // scale 2, rotated 90°, origin (100,200): local (0,0) → world (100,200).
    const placement = PL({ x: 100, y: 200, scale: 2, rotation: 90 });
    const snap = dxfSnapAt(prepared, placement, [100.1, 200.1], 1, NONE);
    expect(snap!.kind).toBe('end');
    expect(snap!.world[0]).toBeCloseTo(100, 6);
    expect(snap!.world[1]).toBeCloseTo(200, 6);
  });

  it('excludes hidden layers', () => {
    const hidden = makePrepared([[[0, 0], [10, 0]]], ['HID']);
    expect(dxfSnapAt(hidden, PL(), [0.2, 0.1], 1, new Set(['HID']))).toBeNull();
  });
});

describe('dxfHoverAt', () => {
  // Two parallel segments on different layers.
  const prepared = makePrepared(
    [[[0, 0], [10, 0]], [[0, 5], [10, 5]]],
    ['WALL', 'ROOF'],
  );

  it('returns the nearest polyline index + layer', () => {
    const near0 = dxfHoverAt(prepared, PL(), [4, 0.3], 1, NONE);
    expect(near0).toEqual({ index: 0, layer: 'WALL', dist: expect.closeTo(0.3, 9) });
    const near1 = dxfHoverAt(prepared, PL(), [4, 4.7], 1, NONE);
    expect(near1!.index).toBe(1);
    expect(near1!.layer).toBe('ROOF');
  });

  it('excludes hidden layers', () => {
    expect(dxfHoverAt(prepared, PL(), [4, 0.3], 1, new Set(['WALL']))).toBeNull();
  });

  it('with a crop, a line counts only where it shows (inside the crop, outside its holes)', () => {
    // The crop keeps x 0..6 of both lines, with a hole over x 1..3 of the lower one.
    const clip = {
      outer: [[0, -1], [6, -1], [6, 6], [0, 6]] as Vec2[],
      holes: [[[1, -0.5], [3, -0.5], [3, 0.5], [1, 0.5]] as Vec2[]],
    };
    expect(dxfHoverAt(prepared, PL(), [4, 0.3], 1, NONE, clip)!.index).toBe(0);
    expect(dxfHoverAt(prepared, PL(), [8, 0.3], 1, NONE, clip)).toBeNull(); // cropped away
    expect(dxfHoverAt(prepared, PL(), [2, 0.3], 1, NONE, clip)).toBeNull(); // in the hole
    // The upper line is cut by the crop's top edge only past x 6.
    expect(dxfHoverAt(prepared, PL(), [8, 4.8], 1, NONE, clip)).toBeNull();
    expect(dxfHoverAt(prepared, PL(), [5, 4.8], 1, NONE, clip)!.index).toBe(1);
  });
});

describe('sameCandidate for references', () => {
  const a: PickCandidate = { kind: 'reference', refId: 'r1', index: 3, layer: 'L' };
  it('matches same refId + index', () => {
    expect(sameCandidate(a, { kind: 'reference', refId: 'r1', index: 3, layer: 'OTHER' })).toBe(true);
  });
  it('differs on index or refId', () => {
    expect(sameCandidate(a, { kind: 'reference', refId: 'r1', index: 4, layer: 'L' })).toBe(false);
    expect(sameCandidate(a, { kind: 'reference', refId: 'r2', index: 3, layer: 'L' })).toBe(false);
  });
  it('a boundary part differs from the underlay and from another part', () => {
    const bare: PickCandidate = { kind: 'reference', refId: 'r1', index: -1, layer: '' };
    const edge: PickCandidate = { ...bare, ring: 0, edge: 2 };
    expect(sameCandidate(bare, edge)).toBe(false);
    expect(sameCandidate(edge, { ...bare, ring: 0, edge: 2 })).toBe(true);
    expect(sameCandidate(edge, { ...bare, ring: 1, edge: 2 })).toBe(false);
    expect(sameCandidate(edge, { ...bare, ring: 0, vertex: 2 })).toBe(false);
  });
});
