/**
 * Styled text in a note (Dev Note c99c9f83): runs, their layout and the edits
 * the note editor makes on them.
 */
import { describe, expect, it } from 'vitest';
import {
  emptyModel,
  layoutNote,
  lookAt,
  mergeRuns,
  runsStyled,
  runsText,
  snapRangeToFields,
  spliceRunsText,
  styleRange,
  textAdvance,
  BASELINE_DROP,
  LINE_PITCH,
  type TextAnno,
  type TextRun,
} from '@core/index';

const note = (extra: Partial<TextAnno>): TextAnno => ({ id: 'n', kind: 'text', position: [0, 0], text: '', ...extra });

describe('styleRange', () => {
  it('styles a middle word and leaves the rest', () => {
    const runs = styleRange([{ text: 'one two three' }], 4, 7, { bold: true });
    expect(runs).toEqual([{ text: 'one ' }, { text: 'two', bold: true }, { text: ' three' }]);
    expect(runsText(runs)).toBe('one two three');
  });

  it('clearing a flag merges the runs back into one', () => {
    const bold = styleRange([{ text: 'one two' }], 0, 3, { bold: true });
    expect(styleRange(bold, 0, 3, { bold: undefined })).toEqual([{ text: 'one two' }]);
  });

  it('spans several runs', () => {
    const runs: TextRun[] = [{ text: 'ab', italic: true }, { text: 'cd' }, { text: 'ef', color: '#ff0000' }];
    expect(styleRange(runs, 1, 5, { underline: true })).toEqual([
      { text: 'a', italic: true },
      { text: 'b', italic: true, underline: true },
      { text: 'cd', underline: true },
      { text: 'e', color: '#ff0000', underline: true },
      { text: 'f', color: '#ff0000' },
    ]);
  });
});

describe('spliceRunsText', () => {
  const runs: TextRun[] = [{ text: 'plain ' }, { text: 'bold', bold: true }, { text: ' end' }];

  it('typing inside a bold word stays bold', () => {
    const out = spliceRunsText(runs, 'plain bold end', 'plain boXld end');
    expect(out).toEqual([{ text: 'plain ' }, { text: 'boXld', bold: true }, { text: ' end' }]);
  });

  it('typing right after a bold word takes its look, as a word processor does', () => {
    const out = spliceRunsText(runs, 'plain bold end', 'plain bold! end');
    expect(out[1]).toEqual({ text: 'bold!', bold: true });
  });

  it('deleting across runs keeps both sides', () => {
    expect(spliceRunsText(runs, 'plain bold end', 'plaold end')).toEqual([{ text: 'pla' }, { text: 'old', bold: true }, { text: ' end' }]);
  });

  it('typing over a selected word keeps that word look', () => {
    expect(spliceRunsText(runs, 'plain bold end', 'plain X end')).toEqual([{ text: 'plain ' }, { text: 'X', bold: true }, { text: ' end' }]);
  });

  it('typing at the very start takes the first run look', () => {
    expect(spliceRunsText([{ text: 'x', italic: true }], 'x', 'Ax')).toEqual([{ text: 'Ax', italic: true }]);
  });

  it('keeps the text in step for any edit', () => {
    const edits: [string, string][] = [
      ['plain bold end', ''],
      ['plain bold end', 'new'],
      ['plain bold end', 'plain bold end and more'],
      ['plain bold end', 'Xplain bold end'],
    ];
    for (const [a, b] of edits) expect(runsText(spliceRunsText(runs, a, b))).toBe(b);
  });
});

describe('lookAt / mergeRuns', () => {
  it('reads the look of the character before the caret', () => {
    const runs: TextRun[] = [{ text: 'ab' }, { text: 'cd', bold: true }];
    expect(lookAt(runs, 2)).toEqual({});
    expect(lookAt(runs, 3)).toEqual({ bold: true });
  });

  it('drops empty runs and a false underline', () => {
    expect(mergeRuns([{ text: '' }, { text: 'a', underline: false }, { text: 'b' }])).toEqual([{ text: 'ab' }]);
  });

  it('keeps a false bold or italic: it turns off a bold or italic style', () => {
    expect(mergeRuns([{ text: 'a', bold: false }, { text: 'b' }])).toEqual([{ text: 'a', bold: false }, { text: 'b' }]);
    expect(mergeRuns([{ text: 'a', italic: false }, { text: 'b', italic: false }])).toEqual([{ text: 'ab', italic: false }]);
    expect(runsStyled([{ text: 'a', bold: false }])).toBe(true);
    expect(runsStyled([{ text: 'a', underline: false }])).toBe(false);
    expect(styleRange([{ text: 'ab' }], 0, 1, { bold: false })).toEqual([{ text: 'a', bold: false }, { text: 'b' }]);
  });

  it('a false bold draws regular over a bold style', () => {
    const m = emptyModel();
    m.textStyles.b = { id: 'b', name: 'B', height: 250, color: '#000000', bold: true, italic: true };
    const L = layoutNote(m, note({ text: 'ab', runs: [{ text: 'a', styleId: 'b', bold: false }, { text: 'b', styleId: 'b' }] }), (h) => h);
    expect(L.spans[0].face).toEqual({ italic: true });
    expect(L.spans[1].face).toEqual({ bold: true, italic: true });
  });
});

describe('snapRangeToFields', () => {
  const t = 'Job {{Project Name}} by {{Client}}';
  it('widens a range that cuts into a field to the whole field, at both ends', () => {
    expect(snapRangeToFields(t, 6, 10)).toEqual([4, 20]);
    expect(snapRangeToFields(t, 0, 6)).toEqual([0, 20]);
    expect(snapRangeToFields(t, 10, 30)).toEqual([4, t.length]);
  });

  it('leaves a range on field edges or outside fields alone, and orders a reversed one', () => {
    expect(snapRangeToFields(t, 4, 20)).toEqual([4, 20]);
    expect(snapRangeToFields(t, 0, 3)).toEqual([0, 3]);
    expect(snapRangeToFields(t, 3, 0)).toEqual([0, 3]);
    expect(snapRangeToFields('plain', 1, 2)).toEqual([1, 2]);
  });

  it('a caret inside a field widens to the field', () => {
    expect(snapRangeToFields(t, 8, 8)).toEqual([4, 20]);
  });
});

describe('layoutNote', () => {
  it('lays runs left to right on a line centred on the note, each in its face and size', () => {
    const m = emptyModel();
    m.textStyles.big = { id: 'big', name: 'Big', height: 500, color: '#000000', font: 'serif' };
    const a = note({ text: 'ab CD', runs: [{ text: 'ab ' }, { text: 'CD', styleId: 'big', bold: true }] });
    const L = layoutNote(m, a, (h) => h / 100);
    expect(L.spans).toHaveLength(2);
    const [s1, s2] = L.spans;
    expect(s1.height).toBeCloseTo(2.5);
    expect(s2.height).toBeCloseTo(5);
    expect(s2.face).toEqual({ font: 'serif', bold: true });
    expect(s2.x).toBeCloseTo(s1.x + textAdvance('ab ', {}, 2.5));
    const width = s1.width + s2.width;
    expect(s1.x).toBeCloseTo(-width / 2);
    // One line, as tall as its tallest glyph: both on one baseline under the centre.
    expect(s1.y).toBeCloseTo(-5 * BASELINE_DROP);
    expect(s2.y).toBe(s1.y);
    expect(L.half[1]).toBeCloseTo((5 * LINE_PITCH) / 2);
  });

  it('breaks lines at line breaks; lines start at the block left edge by default', () => {
    const m = emptyModel();
    const a = note({ text: 'long line\nx' });
    const L = layoutNote(m, a, () => 10);
    expect(L.lines).toHaveLength(2);
    const left = -textAdvance('long line', {}, 10) / 2;
    expect(L.spans[0].x).toBeCloseTo(left);
    expect(L.spans[1].x).toBeCloseTo(left);
    expect(L.spans[0].y - L.spans[1].y).toBeCloseTo(12);
    expect(L.half).toEqual([textAdvance('long line', {}, 10) / 2, 12]);
  });

  it("align 'center' centres each line; the block is the same both ways", () => {
    const m = emptyModel();
    const a = note({ text: 'long line\nx' });
    const L = layoutNote(m, a, () => 10, undefined, { align: 'center' });
    const left = layoutNote(m, a, () => 10);
    expect(L.spans[0].x).toBeCloseTo(-textAdvance('long line', {}, 10) / 2);
    expect(L.spans[1].x).toBeCloseTo(-textAdvance('x', {}, 10) / 2);
    expect(L.half).toEqual(left.half);
    expect(L.spans[1].y).toBe(left.spans[1].y);
  });

  it('a run with a deleted style draws with the note style', () => {
    const m = emptyModel();
    const L = layoutNote(m, note({ text: 'x', runs: [{ text: 'x', styleId: 'gone' }] }), (h) => h);
    expect(L.spans[0].height).toBe(m.textStyles['text-default'].height);
  });
});
