/**
 * Styled text on the canvas (Dev Note c99c9f83): the pure mapping from core's
 * note layout to the span and underline props the plan draws.
 */
import { describe, expect, it } from 'vitest';
import { emptyModel, layoutNote, LINE_PITCH, UNDERLINE_WEIGHT, type TextAnno } from '@core/index';
import {
  liveNote,
  noteLeaderHalf,
  noteRunDrawProps,
  plainNoteLineHeight,
  runDrawProps,
  runUnderlineColor,
  toolRunDrawProps,
} from '../src/render/scene2d/richTextSpans';
import { screenFontUrl } from '../src/render/text/screenFonts';

const note = (extra: Partial<TextAnno>): TextAnno => ({ id: 'n', kind: 'text', position: [0, 0], text: '', ...extra });
const h = (mm: number) => mm * 2;

describe('runDrawProps', () => {
  it('draws one text per span at its baseline start, in its face', () => {
    const m = emptyModel();
    const anno = note({ text: 'plain bold', runs: [{ text: 'plain ' }, { text: 'bold', bold: true, color: '#ff0000' }] });
    const layout = layoutNote(m, anno, h);
    const d = runDrawProps(layout);
    expect(d.spans.map((s) => s.text)).toEqual(['plain ', 'bold']);
    expect(d.spans[1].font).toBe(screenFontUrl({ bold: true }));
    expect(d.spans[0].font).toBe(screenFontUrl({}));
    expect(d.spans[1].color).toBe('#ff0000');
    expect(d.spans[1].position).toEqual([layout.spans[1].x, layout.spans[1].y]);
    expect(d.spans[1].fontSize).toBe(layout.spans[1].height);
    expect(d.half).toEqual(layout.half);
    expect(d.underlines).toEqual([]);
  });

  it('underlines a span with a bar under its baseline, as long as the span', () => {
    const m = emptyModel();
    const layout = layoutNote(m, note({ text: 'ab', runs: [{ text: 'a', underline: true }, { text: 'b' }] }), h);
    const d = runDrawProps(layout);
    expect(d.underlines).toHaveLength(1);
    const s = layout.spans[0];
    const u = d.underlines[0];
    expect(u.width).toBeCloseTo(s.width);
    expect(u.centre[0]).toBeCloseTo(s.x + s.width / 2);
    expect(u.centre[1]).toBeLessThan(s.y);
    expect(u.thickness).toBeCloseTo(s.height * UNDERLINE_WEIGHT);
  });

  it('a renovation colour overrides every span and underline', () => {
    const m = emptyModel();
    const layout = layoutNote(m, note({ text: 'ab', runs: [{ text: 'a', color: '#00ff00', underline: true }, { text: 'b' }] }), h);
    const d = runDrawProps(layout, '#123456');
    expect(d.spans.every((s) => s.color === '#123456')).toBe(true);
    expect(d.underlines[0].color).toBe('#123456');
  });
});

describe('noteRunDrawProps', () => {
  it('is null for a one-style note, so it keeps its single text', () => {
    expect(noteRunDrawProps(emptyModel(), note({ text: 'plain' }), h)).toBeNull();
    expect(noteRunDrawProps(emptyModel(), note({ text: 'a\nb' }), h)).toBeNull();
  });
  it('lays out a note with runs', () => {
    const d = noteRunDrawProps(emptyModel(), note({ text: 'a\nb', runs: [{ text: 'a\n', italic: true }, { text: 'b' }] }), h);
    expect(d?.spans.map((s) => s.text)).toEqual(['a', 'b']);
    expect(d!.spans[0].position[1]).toBeGreaterThan(d!.spans[1].position[1]);
  });
});

describe('liveNote', () => {
  const stored = note({ text: 'ab', runs: [{ text: 'a', bold: true }, { text: 'b' }] });
  it('is the stored note when not editing', () => {
    expect(liveNote(stored, { text: null, styleId: null, space: null, runs: undefined })).toBe(stored);
  });
  it('takes the editor text and runs while editing', () => {
    const n = liveNote(stored, { text: 'abc', styleId: 's2', space: 'paper', runs: [{ text: 'abc', italic: true }] });
    expect(n.text).toBe('abc');
    expect(n.styleId).toBe('s2');
    expect(n.space).toBe('paper');
    expect(n.runs).toEqual([{ text: 'abc', italic: true }]);
  });
  it('drops the runs when the editor has none or they carry no styling', () => {
    expect(liveNote(stored, { text: 'ab', styleId: null, space: null, runs: undefined }).runs).toBeUndefined();
    expect(liveNote(stored, { text: 'ab', styleId: null, space: null, runs: [{ text: 'ab' }] }).runs).toBeUndefined();
  });
});

describe('screen matches print', () => {
  it('steps a multi-line one-style note by the print pitch; one line keeps the default', () => {
    expect(plainNoteLineHeight('one\ntwo')).toBe(LINE_PITCH);
    expect(plainNoteLineHeight('one\r\ntwo')).toBe(LINE_PITCH);
    expect(plainNoteLineHeight('one line')).toBeUndefined();
  });

  it('keeps every span where the layout puts it on a multi-line note (no re-centring)', () => {
    const m = emptyModel();
    const anno = note({ text: 'short\na much longer line', runs: [{ text: 'short\na much ' }, { text: 'longer line', bold: true }] });
    const layout = layoutNote(m, anno, h);
    const d = runDrawProps(layout);
    expect(d.spans.map((s) => s.position)).toEqual(layout.spans.map((s) => [s.x, s.y]));
  });

  it('starts the leaders of a note with runs at the layout block, with no margin', () => {
    const est = () => [99, 99] as [number, number];
    expect(noteLeaderHalf({ half: [10, 4] }, [24, 10], est)).toEqual([10, 4]);
    // A one-style note: the measured box, else the estimate.
    expect(noteLeaderHalf(null, [24, 10], est)).toEqual([12, 5]);
    expect(noteLeaderHalf(null, [0, 0], est)).toEqual([99, 99]);
  });

  it('draws the underlines of a selected note in the selection colour', () => {
    expect(runUnderlineColor({ color: '#ff0000' }, '#0088ff')).toBe('#0088ff');
    expect(runUnderlineColor({ color: '#ff0000' })).toBe('#ff0000');
  });
});

describe('toolRunDrawProps', () => {
  const tool = { text: 'ab', styleId: 'x', space: 'model' as const, cursor: null };
  it('is null without styled runs (the one-text ghost)', () => {
    expect(toolRunDrawProps(emptyModel(), tool, h)).toBeNull();
    expect(toolRunDrawProps(emptyModel(), { ...tool, runs: [{ text: 'ab' }] } as typeof tool, h)).toBeNull();
  });
  it('lays the in-progress runs out', () => {
    const d = toolRunDrawProps(emptyModel(), { ...tool, runs: [{ text: 'a', underline: true }, { text: 'b' }] } as typeof tool, h);
    expect(d?.spans).toHaveLength(2);
    expect(d?.underlines).toHaveLength(1);
  });
});
