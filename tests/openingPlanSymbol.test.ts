/**
 * Doors and windows as object types (v81): the type's operation drives the
 * plan symbol. One helper (`openingPlanSymbol`) is the single source of the
 * thin symbology the screen, SVG and PDF draw:
 *  - each operation's geometry ('double' = two half leaves and two arcs
 *    closing at the centre, 'none' = jambs only);
 *  - SVG and PDF stroke exactly the helper's segments;
 *  - a file without the new styles prints byte for byte as before the helper
 *    (hashes captured from the emitters before the refactor);
 *  - the hover-pick and the snap follow both leaves of a double door.
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  doorStyleOf,
  doorSwings,
  doorSwingSymbol,
  openingJambSegments,
  openingPlanSymbol,
  openingSpanPoints,
  pickCandidatesAt,
  sheetToSvg,
  sheetsToPdf,
  pdfPageOf,
  type DoorStyle,
  type SceneModel,
  type WallOpening,
} from '../src/core/index';
import type { Vec2 } from '../src/core/geometry/vec2';
import { legacySymbolModel, symbolModel } from './helpers/openingSymbolFixture';
import { hosted } from './helpers/hostedOpening';

const MM2PT = 72 / 25.4;
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const pdfText = (m: SceneModel, sheetId: string): string => Buffer.from(sheetsToPdf(m, [sheetId])).toString('latin1');

/** One door on a 6 m wall along +X (200 thick), with the given style. */
const oneDoor = (style: DoorStyle | undefined, extra: Partial<WallOpening> = {}) => {
  const fx = symbolModel([{ kind: 'door', distance: 2000, width: 1600, ...(style ? { style } : {}) }]);
  const o = hosted(fx.m.openings![fx.ids[0]]);
  Object.assign(o, extra);
  return { m: fx.m, o };
};

describe('openingPlanSymbol per operation', () => {
  it('hinged: one leaf the width long, square to the wall, and a dashed quarter arc to the far jamb', () => {
    const { m, o } = oneDoor('hinged');
    const sym = openingPlanSymbol(m, o)!;
    const span = openingSpanPoints(m, o)!;
    expect(sym.solid).toHaveLength(1);
    expect(sym.dashed).toHaveLength(1);
    const [hinge, tip] = sym.solid[0];
    expect(hinge).toEqual(span.start);
    expect(dist(hinge, tip)).toBeCloseTo(1600, 6);
    expect(tip[0]).toBeCloseTo(span.start[0], 6); // square to the wall (+Y, the unflipped side)
    expect(tip[1]).toBeGreaterThan(0);
    const arc = sym.dashed[0];
    expect(arc).toHaveLength(13);
    expect(arc[0][0]).toBeCloseTo(tip[0], 6);
    expect(arc[12][0]).toBeCloseTo(span.end[0], 6);
    expect(arc[12][1]).toBeCloseTo(span.end[1], 6);
  });

  it('absent style draws as hinged; flipSwing turns the leaf to the other face', () => {
    const plain = oneDoor(undefined);
    const hinged = oneDoor('hinged');
    expect(openingPlanSymbol(plain.m, plain.o)).toEqual(openingPlanSymbol(hinged.m, hinged.o));
    const flipped = oneDoor('hinged', { flipSwing: true });
    expect(openingPlanSymbol(flipped.m, flipped.o)!.solid[0][1][1]).toBeLessThan(0);
  });

  it('double: two half-width leaves on the two jambs, their arcs closing at the centre', () => {
    const { m, o } = oneDoor('double');
    const sym = openingPlanSymbol(m, o)!;
    const span = openingSpanPoints(m, o)!;
    const mid: Vec2 = [(span.start[0] + span.end[0]) / 2, (span.start[1] + span.end[1]) / 2];
    expect(sym.solid).toHaveLength(2);
    expect(sym.dashed).toHaveLength(2);
    expect(sym.solid[0][0]).toEqual(span.start);
    expect(sym.solid[1][0]).toEqual(span.end);
    for (const [hinge, tip] of sym.solid) {
      expect(dist(hinge, tip)).toBeCloseTo(800, 6);
      expect(tip[1]).toBeGreaterThan(0); // both to the same face
    }
    for (const arc of sym.dashed) {
      expect(arc).toHaveLength(13);
      expect(dist(arc[12], mid)).toBeLessThan(1e-6);
    }
    // flipHinge does not matter for a pair; flipSwing turns both leaves.
    const flipped = oneDoor('double', { flipHinge: true, flipSwing: true });
    const fs = openingPlanSymbol(flipped.m, flipped.o)!;
    expect(fs.solid.every(([, tip]) => tip[1] < 0)).toBe(true);
    expect(fs.solid[0][0]).toEqual(span.start);
  });

  it('none: jambs only (no thin lines at all)', () => {
    const { m, o } = oneDoor('none');
    expect(openingPlanSymbol(m, o)).toEqual({ solid: [], dashed: [] });
    expect(doorSwings(m, o)).toEqual([]);
  });

  it('sliding: two overlapping leaf lines either side of the centre; sectional: one dashed panel line', () => {
    const sl = oneDoor('sliding');
    const s1 = openingPlanSymbol(sl.m, sl.o)!;
    expect(s1.dashed).toEqual([]);
    expect(s1.solid).toHaveLength(2);
    expect(s1.solid[0][0][1]).toBeCloseTo(60, 6);
    expect(s1.solid[1][0][1]).toBeCloseTo(-60, 6);
    const sc = oneDoor('sectional');
    const s2 = openingPlanSymbol(sc.m, sc.o)!;
    expect(s2.solid).toEqual([]);
    expect(s2.dashed).toHaveLength(1);
    expect(s2.dashed[0]).toHaveLength(2);
  });

  it('a window draws its glazing centre line and two face lines whatever its type says', () => {
    const fx = symbolModel([{ kind: 'window', distance: 1000, width: 1200 }]);
    const sym = openingPlanSymbol(fx.m, fx.m.openings![fx.ids[0]])!;
    expect(sym.solid).toHaveLength(3);
    expect(sym.dashed).toEqual([]);
  });

  it('an unknown stored style reads as hinged', () => {
    const { m, o } = oneDoor('hinged');
    const odd = { ...o, doorStyle: 'revolving' as unknown as DoorStyle };
    expect(doorStyleOf(odd)).toBe('hinged');
    expect(openingPlanSymbol(m, odd)).toEqual(openingPlanSymbol(m, o));
  });
});

describe('the emitters agree with the helper', () => {
  /** Every style on one wall, plus windows before and after the doors. */
  const everyStyle = () =>
    symbolModel([
      { kind: 'window', distance: 300, width: 900 },
      { kind: 'door', distance: 1500, width: 920 },
      { kind: 'door', distance: 3000, width: 1600, style: 'double' },
      { kind: 'door', distance: 5000, width: 2400, style: 'sliding' },
      { kind: 'door', distance: 8000, width: 2400, style: 'sectional' },
      { kind: 'door', distance: 11000, width: 900, style: 'none' },
      { kind: 'window', distance: 12500, width: 1200 },
    ]);
  /** Segments the helper says each pass strokes. */
  const expected = (m: SceneModel) => {
    let solid = 0;
    let dashed = 0;
    let runs = 0; // one move per dashed line, so that the dashes run on over the pieces of an arc
    for (const o of Object.values(m.openings ?? {})) {
      const sym = openingPlanSymbol(m, o)!;
      for (const pl of sym.solid) solid += pl.length - 1;
      for (const pl of sym.dashed) dashed += pl.length - 1;
      runs += sym.dashed.length;
    }
    return { solid, dashed, runs };
  };

  it('SVG strokes exactly the helper segments in its thin and dashed groups', () => {
    const { m, sheetId } = everyStyle();
    const svg = sheetToSvg(m, sheetId);
    const group = (attrs: string): string => svg.match(new RegExp(`<g stroke="[^"]*" ${attrs}><path d="([^"]*)"`))?.[1] ?? '';
    const thin = group('stroke-width="0.18" fill="none"');
    const dashed = group('stroke-width="0.18" fill="none" stroke-dasharray="2.2 1.4"');
    const want = expected(m);
    expect(want).toEqual({ solid: 3 + 1 + 2 + 2 + 0 + 0 + 3, dashed: 12 + 24 + 0 + 1 + 0 + 0 + 0, runs: 1 + 2 + 0 + 1 + 0 + 0 + 0 });
    expect(thin.match(/M/g)).toHaveLength(want.solid);
    expect(dashed.match(/M/g)).toHaveLength(want.runs);
    expect(dashed.match(/L/g)).toHaveLength(want.dashed);
  });

  it('PDF strokes exactly the helper segments in its thin and dashed passes', () => {
    const { m, sheetId } = everyStyle();
    const lines = pdfText(m, sheetId).split('\n');
    const thinAt = lines.indexOf(`${(0.18 * MM2PT).toFixed(3)} w`);
    const dashAt = lines.indexOf(`[${(2.2 * MM2PT).toFixed(2)} ${(1.4 * MM2PT).toFixed(2)}] 0 d`);
    expect(thinAt).toBeGreaterThan(0);
    expect(dashAt).toBeGreaterThan(thinAt);
    const movesBetween = (from: number): number => {
      let n = 0;
      for (let i = from + 1; i < lines.length && lines[i] !== 'S'; i++) if (lines[i].endsWith(' m')) n++;
      return n;
    };
    const want = expected(m);
    expect(movesBetween(thinAt)).toBe(want.solid);
    expect(movesBetween(dashAt)).toBe(want.runs);
  });

  it('a jambs-only door adds no thin lines to either export', () => {
    const plain = symbolModel([{ kind: 'door', distance: 2000, width: 900, style: 'none' }]);
    expect(sheetToSvg(plain.m, plain.sheetId)).not.toContain('stroke-width="0.18"');
    const lines = pdfText(plain.m, plain.sheetId).split('\n');
    const thinAt = lines.indexOf(`${(0.18 * MM2PT).toFixed(3)} w`);
    const dashAt = lines.indexOf(`[${(2.2 * MM2PT).toFixed(2)} ${(1.4 * MM2PT).toFixed(2)}] 0 d`);
    expect(thinAt).toBeGreaterThan(0);
    // The two passes set their pens and stroke nothing: the dash resets at once.
    expect(lines.slice(thinAt + 1, dashAt)).toEqual([]);
    expect(lines[dashAt + 1]).toBe('[] 0 d');
  });
});

describe('legacy files print exactly as before', () => {
  // sha256 of the SVG and PDF of `legacySymbolModel`, taken from the emitters
  // before they read openingPlanSymbol (hinged both handings, sliding,
  // sectional and windows before and after the doors on one wall).
  const SVG_BEFORE = '7d95c9d251c6459b2663b9ef560e0bd2289addd3d721c8d5415e3e4d7a2316d0';
  // v91 (G31) re-took the whole-file PDF hash: the font object gained
  // /Encoding /WinAnsiEncoding, the header a binary comment line and the outline
  // a nested drawing entry. The page content stream is pinned on its own with
  // the hash origin/main (82986c27) produced for it, so the drawing is unchanged.
  // The whole-file hash was taken again when a swing became one dashed run (one move instead of one per piece of its arc).
  const PDF_BEFORE = '03b6ed7f1ae26ee2fa5d7e9d51998c6672e582d1c42347c2591db7ef0c79b69a';
  const PDF_CONTENT_BEFORE = '21bcb720112bd7a9e9ac31c1afc2a356600b4ba08a0a69b26739ae3db5e55887';

  it('SVG', () => {
    const { m, sheetId } = legacySymbolModel();
    // The text fonts (Dev Note 951f72fb) name the sheet's default font on the root
    // <svg>; with that attribute taken out the file is the one hashed before.
    const svg = sheetToSvg(m, sheetId);
    expect(svg).toContain(' font-family="Arimo, Helvetica, Arial, sans-serif">');
    // A swing is one run since the drawing set round; taken apart into its pieces again, the file is the one hashed before.
    const pieces = svg.replace(/(stroke-dasharray="2\.2 1\.4"><path d=")([^"]+)/g, (_, head: string, d: string) =>
      head + d.split('M').slice(1).map((run) => run.split('L')).map((p) => p.slice(1).map((q, i) => `M${p[i]}L${q}`).join('')).join(''));
    expect(sha(pieces.replace(' font-family="Arimo, Helvetica, Arial, sans-serif">', '>'))).toBe(SVG_BEFORE);
  });

  it('PDF', () => {
    const { m, sheetId } = legacySymbolModel();
    expect(sha(pdfText(m, sheetId))).toBe(PDF_BEFORE);
  });

  it('PDF page content', () => {
    const { m, sheetId } = legacySymbolModel();
    // A swing taken apart into the pieces of its arc again, as in the SVG.
    const lines = pdfPageOf(m, m.sheets[sheetId]).content.split('\n');
    const pieces = lines.flatMap((l, i) => {
      if (/^\S+ \S+ m$/.test(l) && /^\S+ \S+ l$/.test(lines[i + 1] ?? '')) return [];
      const from = lines[i - 1]?.match(/^(\S+ \S+) [ml]$/);
      return /^\S+ \S+ l$/.test(l) && from ? [`${from[1]} m`, l] : [l];
    });
    expect(sha(pieces.join('\n'))).toBe(PDF_CONTENT_BEFORE);
  });
});

describe('pick and snap follow every leaf', () => {
  it('a double door picks on its second leaf arc; a jambs-only door does not pick off its rectangle', () => {
    const dbl = oneDoor('double');
    const arc = doorSwings(dbl.m, dbl.o)[1].arc;
    const onArc = arc[6];
    expect(pickCandidatesAt(dbl.m, onArc, 20, null, null, null).some((r) => r.candidate.kind === 'opening')).toBe(true);
    const none = oneDoor('none');
    expect(pickCandidatesAt(none.m, onArc, 20, null, null, null).some((r) => r.candidate.kind === 'opening')).toBe(false);
  });

  it('the snap takes both leaves of a double door; doorSwingSymbol stays the single hinged leaf', () => {
    const dbl = oneDoor('double');
    const segs = openingJambSegments(dbl.m, dbl.o.wallId);
    expect(segs).toHaveLength(4); // two jambs, two leaves
    expect(doorSwingSymbol(dbl.m, dbl.o)).toBeNull();
    const hinged = oneDoor('hinged');
    expect(doorSwingSymbol(hinged.m, hinged.o)).toEqual(doorSwings(hinged.m, hinged.o)[0]);
  });
});
