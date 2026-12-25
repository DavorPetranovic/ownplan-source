/**
 * Styled text in print (Dev Note c99c9f83): a note with runs prints span by
 * span in each run's face, size and colour, underlined spans with a stroke under
 * them, in the plan print set (PDF, SVG, DXF, the screen sheet) and on masters.
 * A plain note on several lines prints one span per line; a plain one-line note
 * prints as before.
 */
import { describe, expect, it } from 'vitest';
import {
  annotationPrintSet,
  emitMasterPdf,
  emitMasterSvg,
  emptyModel,
  layoutNote,
  makeId,
  sheetsToPdf,
  sheetToSvg,
  textNotePrintSet,
  textPaperHeight,
  viewToDxf,
  PDF_TEXT_FACES,
  LEVEL_0_ID,
  type Id,
  type SceneModel,
  type TextAnno,
  type TextStyle,
  type View,
} from '@core/index';

const planView = (): View => ({ id: 'v', name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 });

const style = (m: SceneModel, extra: Partial<TextStyle>): Id => {
  const id = makeId('ts');
  m.textStyles[id] = { id, name: 'Styled', height: 250, color: '#1e293b', ...extra };
  return id;
};

const note = (m: SceneModel, text: string, extra: Partial<TextAnno> = {}): Id => {
  const id = makeId('text');
  m.annotations[id] = { id, kind: 'text', position: [2_000, 2_000], text, levelId: LEVEL_0_ID, ...extra } as TextAnno;
  return id;
};

/** A note "Bold serif plain": the first word bold, the second in a serif style and underlined. */
const runNote = (m: SceneModel, extra: Partial<TextAnno> = {}): Id => {
  const serif = style(m, { font: 'serif', height: 350, color: '#aa0000' });
  return note(m, 'Bold serif plain', {
    runs: [{ text: 'Bold', bold: true }, { text: ' ' }, { text: 'serif', styleId: serif, underline: true }, { text: ' plain' }],
    ...extra,
  });
};

const planSheet = (m: SceneModel): Id => {
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = { id: sheetId, name: 'A-101', size: 'A1', viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 700, h: 500 } } } };
  return sheetId;
};

const resourceOf = (baseFont: string): string => `F${PDF_TEXT_FACES.indexOf(baseFont) + 1}`;

describe('the print set of a note with runs', () => {
  it('pushes one start-anchored text per span, each in its face, size and colour', () => {
    const m = emptyModel();
    const id = runNote(m);
    const out = textNotePrintSet(m, m.annotations[id] as TextAnno, 100);
    expect(out.texts.map((t) => t.text)).toEqual(['Bold', ' ', 'serif', ' plain']);
    for (const t of out.texts) expect(t.anchor).toBe('start');
    expect(out.texts[0].face).toEqual({ bold: true });
    expect(out.texts[2].face).toEqual({ font: 'serif' });
    // Regular Sans carries no face, as a one-style note.
    expect(out.texts[3]).not.toHaveProperty('face');
    expect(out.texts[2].height).toBeCloseTo(3.5);
    expect(out.texts[2].color).toBe('#aa0000');
    // The spans follow each other left to right on one baseline.
    expect(out.texts[1].at[0]).toBeGreaterThan(out.texts[0].at[0]);
    expect(out.texts[2].at[0]).toBeGreaterThan(out.texts[1].at[0]);
    expect(new Set(out.texts.map((t) => t.at[1].toFixed(6))).size).toBe(1);
  });

  it('places the spans as the layout does, scaled to model mm, centred on the note', () => {
    const m = emptyModel();
    const id = runNote(m);
    const anno = m.annotations[id] as TextAnno;
    const layout = layoutNote(m, anno, (h) => textPaperHeight(h, anno.space, 100));
    const out = textNotePrintSet(m, anno, 100);
    layout.spans.forEach((s, i) => {
      expect(out.texts[i].at[0]).toBeCloseTo(2_000 + s.x * 100);
      expect(out.texts[i].at[1]).toBeCloseTo(2_000 + s.y * 100);
    });
    // The line is centred on the note: its left end is half its width to the left.
    const width = layout.spans.reduce((a, s) => a + s.width, 0) * 100;
    expect(2_000 - out.texts[0].at[0]).toBeCloseTo(width / 2);
  });

  it('underlines an underlined span with a line as long as the span', () => {
    const m = emptyModel();
    const id = runNote(m);
    const out = textNotePrintSet(m, m.annotations[id] as TextAnno, 100);
    expect(out.lines).toHaveLength(1);
    const u = out.lines[0];
    expect(u.color).toBe('#aa0000');
    expect(u.weight).toBeCloseTo(3.5 * 0.06);
    expect(u.a[0]).toBeCloseTo(out.texts[2].at[0]);
    expect(u.b[0]).toBeGreaterThan(u.a[0]);
    expect(u.a[1]).toBeLessThan(out.texts[2].at[1]);
  });

  it('turns the spans with the note and carries its rotation', () => {
    const m = emptyModel();
    const id = runNote(m, { rotation: Math.PI / 2 });
    const out = textNotePrintSet(m, m.annotations[id] as TextAnno, 100);
    for (const t of out.texts) expect(t.rotation).toBeCloseTo(Math.PI / 2);
    // Along the turned baseline the spans climb, sharing one x.
    expect(out.texts[2].at[1]).toBeGreaterThan(out.texts[0].at[1]);
    expect(new Set(out.texts.map((t) => t.at[0].toFixed(6))).size).toBe(1);
  });

  it('boxes the background and starts the leaders at the laid-out block', () => {
    const m = emptyModel();
    const id = runNote(m, { background: true, backgroundPadding: 0, leaders: [{ points: [[9_000, 2_000]] }] });
    const anno = m.annotations[id] as TextAnno;
    const layout = layoutNote(m, anno, (h) => textPaperHeight(h, anno.space, 100));
    const out = textNotePrintSet(m, anno, 100);
    const bg = out.fills.filter((f) => f.paper);
    expect(bg).toHaveLength(1);
    const xs = bg[0].ring.map((p) => p[0]);
    expect(Math.max(...xs) - 2_000).toBeCloseTo(layout.half[0] * 100);
    const leader = out.lines.find((l) => l.b[0] === 9_000)!;
    expect(leader.a[0]).toBeCloseTo(2_000 + layout.half[0] * 100);
  });
});

describe('a plain note', () => {
  it('on one line prints as one middle-anchored text, as before', () => {
    const m = emptyModel();
    note(m, 'ONE LINE');
    const out = annotationPrintSet(m, planView(), LEVEL_0_ID);
    const t = out.texts.find((x) => x.text === 'ONE LINE')!;
    expect(t.anchor).toBe('middle');
    expect(t.at).toEqual([2_000, 2_000]);
    expect(t).not.toHaveProperty('face');
  });

  it('on two lines prints two texts, one under the other', () => {
    const m = emptyModel();
    note(m, 'FIRST\nSECOND');
    const out = annotationPrintSet(m, planView(), LEVEL_0_ID);
    const a = out.texts.find((x) => x.text === 'FIRST')!;
    const b = out.texts.find((x) => x.text === 'SECOND')!;
    expect(a && b).toBeTruthy();
    expect(b.at[1]).toBeLessThan(a.at[1]);
    expect(out.texts.some((x) => x.text.includes('\n'))).toBe(false);
  });
});

describe('PDF', () => {
  it('selects a font per face and strokes the underline', () => {
    const m = emptyModel();
    runNote(m);
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [planSheet(m)]));
    expect(pdf).toContain(`/${resourceOf('Helvetica-Bold')} `);
    expect(pdf).toContain(`/${resourceOf('Times-Roman')} `);
    expect(pdf).toContain('(Bold) Tj');
    expect(pdf).toContain('(serif) Tj');
    // The underline: 3.5 mm x 0.06 in points.
    expect(pdf).toContain(`${(3.5 * 0.06 * (72 / 25.4)).toFixed(3)} w`);
  });

  it('prints a plain note on two lines as two strings', () => {
    const m = emptyModel();
    note(m, 'FIRST\nSECOND');
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [planSheet(m)]));
    expect(pdf).toContain('(FIRST) Tj');
    expect(pdf).toContain('(SECOND) Tj');
  });
});

describe('SVG', () => {
  it('draws one text per span with its face', () => {
    const m = emptyModel();
    const sheetId = planSheet(m);
    runNote(m);
    const svg = sheetToSvg(m, sheetId);
    expect(svg).toMatch(/<text [^>]*font-weight="bold"[^>]*>Bold<\/text>/);
    expect(svg).toMatch(/<text [^>]*font-family="[^"]*serif[^"]*"[^>]*>serif<\/text>/);
  });
});

describe('DXF', () => {
  it('writes one TEXT per span, each naming its face style', () => {
    const m = emptyModel();
    runNote(m);
    const dxf = viewToDxf(m, planView());
    const raw = dxf.split('\n');
    const pairs: [string, string][] = [];
    for (let i = 0; i + 1 < raw.length; i += 2) pairs.push([raw[i].trim(), raw[i + 1].trim()]);
    /** The STYLE (group 7) of the TEXT entity whose string (group 1) is `value`. */
    const styleOf = (value: string): string | undefined => {
      const i = pairs.findIndex(([c, v]) => c === '1' && v === value);
      if (i < 0) return undefined;
      for (let k = i; k < pairs.length && pairs[k][0] !== '0'; k += 1) if (pairs[k][0] === '7') return pairs[k][1];
      return undefined;
    };
    expect(pairs.filter(([c, v]) => c === '0' && v === 'TEXT').length).toBeGreaterThanOrEqual(3);
    expect(styleOf('Bold')).toBeDefined();
    expect(styleOf('serif')).toBeDefined();
    expect(styleOf('Bold')).not.toBe('Standard');
    expect(styleOf('serif')).not.toBe(styleOf('Bold'));
    expect(styleOf('plain')).toBe('Standard');
  });
});

describe('a master note with runs', () => {
  const master = (): SceneModel => {
    const m = emptyModel();
    const serif = style(m, { font: 'serif', color: '#0000aa' });
    note(m, 'Job serif', { space: 'paper', runs: [{ text: 'Job ', bold: true }, { text: 'serif', styleId: serif, underline: true }] });
    return m;
  };

  it('prints each span in its own font with an underline stroke', () => {
    const out: string[] = [];
    emitMasterPdf(master(), (s) => s, out, (face) => (face.font === 'serif' ? '/F5' : face.bold ? '/F2' : '/F1'));
    const ops = out.join('\n');
    expect(ops).toMatch(/\/F2 [\d.]+ Tf/);
    expect(ops).toMatch(/\/F5 [\d.]+ Tf/);
    expect(ops).toContain('(Job ) Tj');
    expect(ops).toMatch(/ l S/);
  });

  it('draws one SVG text per span with its face, and an underline', () => {
    const chunks: string[] = [];
    emitMasterSvg(master(), 297, (s) => s, chunks);
    const svg = chunks.join('');
    expect(svg).toMatch(/<text [^>]*font-weight="bold"[^>]*>Job <\/text>/);
    expect(svg).toMatch(/<text [^>]*fill="#0000aa"[^>]*>serif<\/text>/);
    expect(svg).toMatch(/<line [^>]*stroke="#0000aa"/);
  });

  it('centres each line, as a plain master note', () => {
    const m = emptyModel();
    note(m, 'LONG FIRST\nX', { space: 'paper', runs: [{ text: 'LONG FIRST\n', bold: true }, { text: 'X' }] });
    const chunks: string[] = [];
    emitMasterSvg(m, 297, (s) => s, chunks);
    const xOf = (word: string): number => Number(chunks.join('').match(new RegExp(`<text x="([-\\d.]+)"[^>]*>${word}</text>`))![1]);
    // The short line starts right of the long one: it is centred, not left-aligned.
    expect(xOf('X')).toBeGreaterThan(xOf('LONG FIRST') + 1);
  });
});

describe('a laid-out plan note lines up with the canvas', () => {
  it('starts every line at the block left edge', () => {
    const m = emptyModel();
    const id = note(m, 'LONG FIRST\nX', { runs: [{ text: 'LONG FIRST\n', bold: true }, { text: 'X' }] });
    const out = textNotePrintSet(m, m.annotations[id] as TextAnno, 100);
    const a = out.texts.find((t) => t.text === 'LONG FIRST')!;
    const b = out.texts.find((t) => t.text === 'X')!;
    expect(b.at[0]).toBeCloseTo(a.at[0]);
    expect(b.at[1]).toBeLessThan(a.at[1]);
  });

  it('a plain note on two lines starts both lines at one x', () => {
    const m = emptyModel();
    note(m, 'FIRST LINE\nX');
    const out = annotationPrintSet(m, planView(), LEVEL_0_ID);
    expect(out.texts.find((t) => t.text === 'X')!.at[0]).toBeCloseTo(out.texts.find((t) => t.text === 'FIRST LINE')!.at[0]);
  });

  it('an underline carries the note id', () => {
    const m = emptyModel();
    const id = runNote(m);
    const out = textNotePrintSet(m, m.annotations[id] as TextAnno, 100);
    expect(out.lines[0].id).toBe(id);
  });
});
