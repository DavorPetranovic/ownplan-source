/**
 * Styled words in a note (Dev Note c99c9f83, 2026-12-06): the text HUD edits a
 * note's runs (B / I / U, colour, a text style per run), carries them over typing,
 * trims them with the text, writes them on Apply as one undo step, and the runs
 * save and load with the project.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { runsText, type TextAnno } from '@core/index';
import { trimNoteText, savedRuns, textToolAnno, effectiveLook, textToolRange } from '@state/slices/annotations';
import { rangeLook } from '@ui/TextControls';
import { oneLine } from '@ui/panels/kinds/AnnotationPanel';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const note = (id: string) => s().model.annotations[id] as TextAnno;

describe('text HUD with styled words', () => {
  it('bolds a word, carries it over typing, commits one undo step', () => {
    const id = s().addText([0, 0], 'Hello world');
    expect(note(id).runs).toBeUndefined();
    s().startEditText(id);
    expect(s().textTool?.runs).toBeUndefined();
    s().setTextToolStyled(true);
    expect(s().textTool?.runs).toEqual([{ text: 'Hello world' }]);
    s().styleTextToolRange(6, 11, { bold: true });
    expect(s().textTool?.runs).toEqual([{ text: 'Hello ' }, { text: 'world', bold: true }]);
    // Typing after the bold word takes its look; typing at the start takes the first word's.
    s().setTextToolText('Hello world!');
    s().setTextToolText('Oh Hello world!');
    expect(s().textTool?.runs).toEqual([{ text: 'Oh Hello ' }, { text: 'world!', bold: true }]);
    s().commitTextEdit();
    expect(s().textTool).toBeNull();
    expect(note(id).text).toBe('Oh Hello world!');
    expect(note(id).runs).toEqual([{ text: 'Oh Hello ' }, { text: 'world!', bold: true }]);
    s().undo();
    expect(note(id).text).toBe('Hello world');
    expect(note(id).runs).toBeUndefined();
  });

  it('with no selection a look applies to the whole text', () => {
    const id = s().addText([0, 0], 'abc');
    s().startEditText(id);
    s().styleTextToolRange(1, 1, { italic: true, color: '#ff0000' });
    expect(s().textTool?.runs).toEqual([{ text: 'abc', italic: true, color: '#ff0000' }]);
  });

  it('editing a styled note copies its runs; One style drops them on Apply', () => {
    const id = s().addText([0, 0], 'ignored', undefined, undefined, null, undefined, [{ text: 'A ' }, { text: 'B', underline: true }]);
    expect(note(id).text).toBe('A B');
    s().startEditText(id);
    expect(s().textTool?.runs).toEqual([{ text: 'A ' }, { text: 'B', underline: true }]);
    s().setTextToolStyled(false);
    expect(s().textTool?.runs).toBeUndefined();
    s().commitTextEdit();
    expect(note(id).runs).toBeUndefined();
    expect(note(id).text).toBe('A B');
  });

  it('runs that carry no styling are not saved', () => {
    const id = s().addText([0, 0], 'x');
    s().startEditText(id);
    s().setTextToolStyled(true);
    s().setTextToolText('plain');
    s().commitTextEdit();
    expect(note(id).runs).toBeUndefined();
    expect(note(id).text).toBe('plain');
  });

  it('placing a note writes its runs and re-arms in styled mode', () => {
    s().startTextTool();
    s().setTextToolStyled(true);
    s().setTextToolText('  Big word  ');
    s().styleTextToolRange(2, 5, { bold: true });
    s().placeText([1, 2]);
    const placed = Object.values(s().model.annotations).find((a) => a.kind === 'text' && a.text === 'Big word') as TextAnno;
    expect(placed.runs).toEqual([{ text: 'Big', bold: true }, { text: ' word' }]);
    expect(s().textTool?.runs).toEqual([]);
    expect(s().textTool?.text).toBe('');
  });

  it('a Properties text edit keeps the runs in step', () => {
    const id = s().addText([0, 0], '', undefined, undefined, null, undefined, [{ text: 'Red', color: '#ff0000' }, { text: ' sign' }]);
    s().updateText(id, 'Red signs');
    expect(note(id).runs).toEqual([{ text: 'Red', color: '#ff0000' }, { text: ' signs' }]);
    expect(runsText(note(id).runs!)).toBe(note(id).text);
  });

  it('runs save and load with the project', () => {
    const id = s().addText([0, 0], '', undefined, undefined, null, undefined, [{ text: 'One ', italic: true }, { text: 'two', styleId: 'missing-ok', underline: true }]);
    const json = s().exportJson();
    s().loadJson(json);
    expect(note(id).runs).toEqual([{ text: 'One ', italic: true }, { text: 'two', styleId: 'missing-ok', underline: true }]);
    expect(note(id).text).toBe('One two');
  });
});

describe('helpers', () => {
  it('trims runs with the text', () => {
    const r = trimNoteText('  ab cd \n', [{ text: '  ' }, { text: 'ab', bold: true }, { text: ' cd \n' }]);
    expect(r.text).toBe('ab cd');
    expect(r.runs).toEqual([{ text: 'ab', bold: true }, { text: ' cd' }]);
    expect(trimNoteText(' x ', undefined)).toEqual({ text: 'x' });
  });

  it('savedRuns keeps styled runs only', () => {
    expect(savedRuns([{ text: 'a' }, { text: 'b' }])).toBeUndefined();
    expect(savedRuns([])).toBeUndefined();
    expect(savedRuns([{ text: 'a', underline: false }, { text: 'b', bold: true }])).toEqual([{ text: 'a' }, { text: 'b', bold: true }]);
    // An explicit false bold turns a bold style off: it is styling.
    expect(savedRuns([{ text: 'a', bold: false }])).toEqual([{ text: 'a', bold: false }]);
  });

  it('toggles show a look only when the whole range has it', () => {
    const runs = [{ text: 'ab', bold: true }, { text: 'cd' }];
    expect(rangeLook(runs, 0, 2).bold).toBe(true);
    expect(rangeLook(runs, 1, 3).bold).toBe(false);
    expect(rangeLook(runs, 0, 0).bold).toBe(false); // no selection = whole text
    expect(rangeLook(runs, 2, 4).first).toEqual({});
  });

  it('a word style that was deleted reads as the base style', () => {
    const runs = [{ text: 'ab', styleId: 'gone', color: '#00ff00' }, { text: 'cd', styleId: 'kept' }];
    const hasStyle = (id: string) => id === 'kept';
    expect(rangeLook(runs, 0, 2, { hasStyle }).first).toEqual({ color: '#00ff00' });
    expect(rangeLook(runs, 2, 4, { hasStyle }).first).toEqual({ styleId: 'kept' });
  });

  it('the Properties text field ignores the line breaks it cannot show', () => {
    expect(oneLine('Line one\nLine two\r\n')).toBe('Line oneLine two');
  });
});

describe('effective bold / italic / underline', () => {
  const boldStyle = () => {
    const sid = s().addTextStyle('Bold');
    s().updateTextStyle(sid, { bold: true });
    return sid;
  };
  const toolLook = (from: number, to: number) => {
    const t = s().textTool!;
    const m = s().model;
    const anno = textToolAnno(m, t);
    return rangeLook(t.runs!, from, to, { effective: (r) => effectiveLook(m, anno, r) });
  };

  it('a word in a bold base style shows B on; B turns it off with an explicit false', () => {
    const sid = boldStyle();
    const id = s().addText([0, 0], 'Hello world', sid);
    s().startEditText(id);
    s().setTextToolStyled(true);
    expect(toolLook(6, 11).bold).toBe(true);
    // The HUD's toggle: on unless every selected word already looks bold.
    s().styleTextToolRange(6, 11, { bold: !toolLook(6, 11).bold });
    expect(s().textTool?.runs).toEqual([{ text: 'Hello ' }, { text: 'world', bold: false }]);
    expect(toolLook(6, 11).bold).toBe(false);
    // Back on: the style is bold, so the word stores nothing.
    s().styleTextToolRange(6, 11, { bold: !toolLook(6, 11).bold });
    expect(s().textTool?.runs).toEqual([{ text: 'Hello world' }]);
  });

  it('a word in a bold run style shows B on and a plain run stores no flags', () => {
    const sid = boldStyle();
    const id = s().addText([0, 0], 'ab cd');
    s().startEditText(id);
    s().setTextToolStyled(true);
    s().styleTextToolRange(0, 2, { styleId: sid });
    expect(toolLook(0, 2).bold).toBe(true);
    expect(toolLook(0, 5).bold).toBe(false); // mixed: not every word is bold
    // Bold over the mix: the bold-style word keeps no flag, the plain words get bold.
    s().styleTextToolRange(0, 5, { bold: !toolLook(0, 5).bold });
    expect(s().textTool?.runs).toEqual([{ text: 'ab', styleId: sid }, { text: ' cd', bold: true }]);
    expect(toolLook(0, 5).bold).toBe(true);
    // Off over the mix: false on the bold-style word, nothing on the plain ones.
    s().styleTextToolRange(0, 5, { bold: !toolLook(0, 5).bold });
    expect(s().textTool?.runs).toEqual([{ text: 'ab', styleId: sid, bold: false }, { text: ' cd' }]);
    s().styleTextToolRange(0, 5, { underline: true });
    s().styleTextToolRange(0, 5, { underline: false });
    expect(s().textTool?.runs).toEqual([{ text: 'ab', styleId: sid, bold: false }, { text: ' cd' }]);
  });

  it('the tool styles with the HUD base style while placing', () => {
    const sid = boldStyle();
    s().startTextTool();
    s().setTextToolStyle(sid);
    s().setTextToolStyled(true);
    s().setTextToolText('Note');
    expect(toolLook(0, 4).bold).toBe(true);
    s().styleTextToolRange(0, 4, { italic: true });
    expect(s().textTool?.runs).toEqual([{ text: 'Note', italic: true }]);
  });

  it('styling a selection inside a field reference covers the whole field', () => {
    const id = s().addText([0, 0], 'By {{Author}} now');
    s().startEditText(id);
    s().setTextToolStyled(true);
    s().styleTextToolRange(5, 8, { underline: true });
    expect(s().textTool?.runs).toEqual([{ text: 'By ' }, { text: '{{Author}}', underline: true }, { text: ' now' }]);
    expect(textToolRange('By {{Author}} now', 1, 5)).toEqual([1, 13]);
    expect(textToolRange('By {{Author}} now', 2, 2)).toEqual([0, 17]);
  });
});
