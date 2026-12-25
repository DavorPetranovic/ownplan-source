/**
 * Text fonts in print (Dev Note 951f72fb): a text style's font, weight and
 * slant reach the print set as a face, the PDF selects the base-14 font of
 * that face (registering only the faces a document uses, so a document in
 * regular Sans keeps its bytes), and styled text is placed and boxed by the
 * face's advance widths.
 */
import { describe, expect, it } from 'vitest';
import {
  annotationPrintSet,
  emptyModel,
  makeId,
  sheetsToPdf,
  textAdvance,
  textHalfExtents,
  textLineWidth,
  textStyleFace,
  PDF_TEXT_FACES,
  LEVEL_0_ID,
  type DimensionAnno,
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

const dim = (m: SceneModel, extra: Partial<DimensionAnno> = {}): Id => {
  const id = makeId('dim');
  m.annotations[id] = { id, kind: 'dimension', dimType: 'aligned', a: { point: [0, 0] }, b: { point: [4_000, 0] }, offset: 600, ...extra } as DimensionAnno;
  return id;
};

const planSheet = (m: SceneModel, name = 'A-101'): Id => {
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = { id: sheetId, name, size: 'A1', viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 700, h: 500 } } } };
  return sheetId;
};

const pdfText = (m: SceneModel, sheets: Id[]): string => new TextDecoder('latin1').decode(sheetsToPdf(m, sheets));

/** The resource name a face prints with: /F1../F12 in PDF_TEXT_FACES order. */
const resourceOf = (baseFont: string): string => `F${PDF_TEXT_FACES.indexOf(baseFont) + 1}`;

describe('the print set carries the text style face', () => {
  it('a note carries its style font, weight and slant; regular Sans carries none', () => {
    const m = emptyModel();
    note(m, 'SERIF', { styleId: style(m, { font: 'serif', bold: true }) });
    note(m, 'PLAIN');
    note(m, 'SANS', { styleId: style(m, { font: 'sans' }) });
    const out = annotationPrintSet(m, planView(), LEVEL_0_ID);
    expect(out.texts.find((t) => t.text === 'SERIF')!.face).toEqual({ font: 'serif', bold: true });
    expect(out.texts.find((t) => t.text === 'PLAIN')).not.toHaveProperty('face');
    expect(out.texts.find((t) => t.text === 'SANS')).not.toHaveProperty('face');
  });

  it('a dimension number takes its text style face; the built-in number has none', () => {
    const m = emptyModel();
    dim(m, { textStyleId: style(m, { font: 'mono', italic: true }) });
    dim(m, { b: { point: [3_000, 0] } });
    const out = annotationPrintSet(m, planView(), LEVEL_0_ID);
    const styled = out.texts.find((t) => t.text.includes('4'))!;
    const builtIn = out.texts.find((t) => t.text.includes('3'))!;
    expect(styled.face).toEqual({ font: 'mono', italic: true });
    expect(builtIn).not.toHaveProperty('face');
  });

  it('a styled background is as wide as the face measures the text', () => {
    const m = emptyModel();
    note(m, 'WWWW', { styleId: style(m, { font: 'mono' }), background: true });
    const out = annotationPrintSet(m, planView(), LEVEL_0_ID);
    const t = out.texts.find((x) => x.text === 'WWWW')!;
    const ring = out.fills[0].ring;
    const width = Math.max(...ring.map((p) => p[0])) - Math.min(...ring.map((p) => p[0]));
    const pad = 0.8 * 100 * 2;
    // Courier: 0.6 em a character.
    expect(width - pad).toBeCloseTo(4 * 0.6 * t.height * 100, 6);
  });
});

describe('text box estimates', () => {
  it('measure by the advance widths, regular Sans without a face', () => {
    const [w0, h0] = textHalfExtents('AB\nC', 10);
    expect(w0).toBeCloseTo(textAdvance('AB', {}, 10) / 2, 9);
    expect(h0).toBeCloseTo(12, 9);
    const face = { font: 'serif' as const, bold: true };
    const [hw, hh] = textHalfExtents('Wide\ni', 10, face);
    expect(hw).toBeCloseTo(textAdvance('Wide', face, 10) / 2, 9);
    expect(hh).toBeCloseTo(12, 9);
    expect(textLineWidth('abc', 4)).toBeCloseTo(textAdvance('abc', {}, 4), 9);
    expect(textLineWidth('abc', 4, face)).toBeCloseTo(textAdvance('abc', face, 4), 9);
    // An empty styled text keeps a box one letter wide.
    expect(textHalfExtents('', 10, face)[0]).toBeGreaterThan(0);
  });

  it('textStyleFace keeps only the keys a style sets, and none for regular Sans', () => {
    expect(textStyleFace({})).toBeUndefined();
    expect(textStyleFace({ font: 'sans', bold: false })).toBeUndefined();
    expect(textStyleFace({ font: 'sans', bold: false, italic: true })).toEqual({ italic: true });
    expect(textStyleFace({ font: 'mono' })).toEqual({ font: 'mono' });
  });
});

describe('PDF fonts', () => {
  it('a document in regular Sans names only /F1 Helvetica', () => {
    const m = emptyModel();
    note(m, 'PLAIN');
    note(m, 'BOLDSANS', { styleId: style(m, { font: 'sans' }) });
    const pdf = pdfText(m, [planSheet(m)]);
    expect(pdf).toContain('/Font << /F1 3 0 R >>');
    expect(pdf.match(/\/Type \/Font/g)).toHaveLength(1);
    expect(pdf).not.toMatch(/\/F([2-9]|1[0-2]) [\d.]+ Tf/);
  });

  it('a styled note selects its base-14 face, registered once with WinAnsi', () => {
    const m = emptyModel();
    const serifBold = style(m, { font: 'serif', bold: true });
    note(m, 'SERIF', { styleId: serifBold });
    note(m, 'PLAIN');
    const a = planSheet(m, 'A-101');
    const b = planSheet(m, 'A-102');
    const pdf = pdfText(m, [a, b]);
    const res = resourceOf('Times-Bold');
    expect(pdf).toMatch(new RegExp(`/${res} [\\d.]+ Tf [^\\n]*\\n[^\\n]*Tm\\n\\(SERIF\\) Tj`));
    expect(pdf).toMatch(/\/F1 [\d.]+ Tf [^\n]*\n[^\n]*Tm\n\(PLAIN\) Tj/);
    const objs = [...pdf.matchAll(/(\d+) 0 obj\n<< \/Type \/Font \/Subtype \/Type1 \/BaseFont \/Times-Bold \/Encoding \/WinAnsiEncoding >>/g)];
    expect(objs).toHaveLength(1);
    // Both pages name it, with the same object.
    const refs = pdf.match(new RegExp(`/Font << /F1 3 0 R /${res} ${objs[0][1]} 0 R >>`, 'g'));
    expect(refs).toHaveLength(2);
    // The xref still points at every object.
    const xref = pdf.slice(pdf.indexOf('xref\n'));
    const offset = Number(xref.split('\n')[2 + Number(objs[0][1])].slice(0, 10));
    expect(pdf.slice(offset, offset + 20)).toBe(`${objs[0][1]} 0 obj\n<< /Type /F`.slice(0, 20));
  });

  it('a styled note is centred by its face advance width', () => {
    const m = emptyModel();
    const mono = style(m, { font: 'mono' });
    note(m, 'MMMM', { styleId: mono });
    note(m, 'MMMM', { position: [2_000, 2_000] });
    const pdf = pdfText(m, [planSheet(m)]);
    const xs = [...pdf.matchAll(/1\.0000 0\.0000 -?0\.0000 1\.0000 ([\d.-]+) [\d.-]+ Tm\n\(MMMM\) Tj/g)].map((h) => Number(h[1]));
    expect(xs).toHaveLength(2);
    const out = annotationPrintSet(m, planView(), LEVEL_0_ID);
    const h = out.texts.find((t) => t.face?.font === 'mono')!.height;
    const plainH = out.texts.find((t) => t.text === 'MMMM' && !t.face?.font)!.height;
    const PT = 72 / 25.4;
    // Same anchor; the mono note starts half its Courier width left of it, the
    // plain one (regular Sans) half its Helvetica width.
    const anchorMono = xs[0] + ((4 * 0.6 * h) / 2) * PT;
    const anchorPlain = xs[1] + (textAdvance('MMMM', {}, plainH) / 2) * PT;
    expect(xs[0]).not.toBeCloseTo(xs[1], 1);
    expect(Math.abs(anchorMono - anchorPlain)).toBeLessThan(0.02);
  });
});

describe('sheet masters', () => {
  it('a master note prints in its style face, and the page registers that font', () => {
    const m = emptyModel();
    const sheetId = planSheet(m);
    m.sheets[sheetId] = { ...m.sheets[sheetId], masterId: 'mst' };
    const mm = emptyModel();
    mm.textStyles.mono = { id: 'mono', name: 'Mono', height: 5, color: '#111111', font: 'mono' };
    mm.annotations.mt = { id: 'mt', kind: 'text', position: [100, 50], text: 'TITLE', styleId: 'mono' } as TextAnno;
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId], { mst: { size: 'A1', model: mm } }));
    const res = resourceOf('Courier');
    expect(pdf).toContain(`/${res} `);
    expect(pdf).toContain('/BaseFont /Courier ');
    expect(pdf).toMatch(new RegExp(`/${res} \\d+ 0 R`));
  });
});
