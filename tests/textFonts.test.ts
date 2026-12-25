/**
 * Text fonts (Dev Note 951f72fb, 2026-12-06): a text style picks Sans, Serif or
 * Mono, printed as the PDF base-14 Helvetica, Times and Courier and measured with
 * their AFM widths. The style's font saves and loads with the project.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  DEFAULT_TEXT_STYLE_ID,
  PDF_TEXT_FACES,
  TEXT_FONTS,
  cssFontFamily,
  dxfFontFile,
  dxfStyleName,
  fontOf,
  pdfFontName,
  textAdvance,
  type TextFont,
} from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const FACES: [TextFont, boolean, boolean, string][] = [
  ['sans', false, false, 'Helvetica'],
  ['sans', true, false, 'Helvetica-Bold'],
  ['sans', false, true, 'Helvetica-Oblique'],
  ['sans', true, true, 'Helvetica-BoldOblique'],
  ['serif', false, false, 'Times-Roman'],
  ['serif', true, false, 'Times-Bold'],
  ['serif', false, true, 'Times-Italic'],
  ['serif', true, true, 'Times-BoldItalic'],
  ['mono', false, false, 'Courier'],
  ['mono', true, false, 'Courier-Bold'],
  ['mono', false, true, 'Courier-Oblique'],
  ['mono', true, true, 'Courier-BoldOblique'],
];

describe('font names', () => {
  it('offers Sans, Serif and Mono; a face without a font is Sans', () => {
    expect(TEXT_FONTS.map((f) => f.label)).toEqual(['Sans', 'Serif', 'Mono']);
    expect(fontOf(undefined)).toBe('sans');
    expect(fontOf({ bold: true })).toBe('sans');
    expect(pdfFontName({})).toBe('Helvetica');
  });

  it.each(FACES)('%s bold=%s italic=%s prints as %s', (font, bold, italic, name) => {
    expect(pdfFontName({ font, bold, italic })).toBe(name);
  });

  it('registers all twelve base-14 faces once', () => {
    expect([...PDF_TEXT_FACES].sort()).toEqual(FACES.map((f) => f[3]).sort());
  });

  it('names the DXF style and its TrueType file', () => {
    expect(dxfStyleName({})).toBe('Sans');
    expect(dxfStyleName({ font: 'serif', bold: true, italic: true })).toBe('Serif Bold Italic');
    expect(dxfStyleName({ font: 'mono', italic: true })).toBe('Mono Italic');
    expect(dxfFontFile({})).toBe('arial.ttf');
    expect(dxfFontFile({ bold: true })).toBe('arialbd.ttf');
    expect(dxfFontFile({ font: 'serif', italic: true })).toBe('timesi.ttf');
    expect(dxfFontFile({ font: 'mono', bold: true, italic: true })).toBe('courbi.ttf');
  });

  it('puts the bundled face first in the CSS family', () => {
    expect(cssFontFamily(undefined)).toMatch(/^Arimo,/);
    expect(cssFontFamily({ font: 'serif' })).toMatch(/^Tinos,/);
    expect(cssFontFamily({ font: 'mono' })).toMatch(/^Cousine,/);
  });
});

describe('textAdvance', () => {
  it('sums the Helvetica AFM widths: Hello at 10 is 2.278 em', () => {
    // H 722, e 556, l 222, l 222, o 556 = 2278 units
    expect(textAdvance('Hello', {}, 10)).toBeCloseTo(22.78, 6);
  });

  it('gives Courier 0.6 of the height per character, any weight', () => {
    expect(textAdvance('Hello', { font: 'mono' }, 10)).toBeCloseTo(30, 6);
    expect(textAdvance('iiWW', { font: 'mono', bold: true }, 5)).toBeCloseTo(12, 6);
  });

  it('sets Times narrower than Helvetica for lower case', () => {
    const t = 'the quick brown fox';
    expect(textAdvance(t, { font: 'serif' }, 10)).toBeLessThan(textAdvance(t, {}, 10));
  });

  it('measures bold wider than regular', () => {
    expect(textAdvance('Hello', { bold: true }, 10)).toBeGreaterThan(textAdvance('Hello', {}, 10));
  });

  it('counts a character the PDF spells out as the glyphs it prints', () => {
    // ≤ prints as "<="
    expect(textAdvance('≤', {}, 10)).toBeCloseTo(textAdvance('<=', {}, 10), 6);
    expect(textAdvance('≤', { font: 'mono' }, 10)).toBeCloseTo(12, 6);
  });

  it('scales with the height', () => {
    expect(textAdvance('Hello', {}, 250)).toBeCloseTo(textAdvance('Hello', {}, 10) * 25, 6);
  });
});

describe('a style font in the project', () => {
  it('saves and loads', () => {
    s().updateTextStyle(DEFAULT_TEXT_STYLE_ID, { font: 'serif', bold: true });
    const id = s().addTextStyle('Code');
    s().updateTextStyle(id, { font: 'mono' });
    const json = s().exportJson();
    useStore.setState(INITIAL_STATE, true);
    expect(s().model.textStyles[DEFAULT_TEXT_STYLE_ID].font).toBeUndefined();
    s().loadJson(json);
    expect(s().model.textStyles[DEFAULT_TEXT_STYLE_ID]).toMatchObject({ font: 'serif', bold: true });
    expect(s().model.textStyles[id].font).toBe('mono');
  });
});
