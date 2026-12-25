// @vitest-environment jsdom
/**
 * The note editor as a word processor's window (2026-12-06): the text box shows
 * each word in its own look, maps DOM points to character offsets both ways,
 * and the toolbar sits above it.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { describe, expect, it, beforeEach } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import { emptyModel, type TextAnno } from '@core/index';
import { dragNoteSize, editorPieces, loadNoteSize, NOTE_SIZE_DEFAULT, offsetOf, pointAt, readText, saveNoteSize } from '@ui/NoteEditor';
import { TextControls } from '@ui/TextControls';
import { useStore } from '@state/store';

const s = () => useStore.getState();
const note = (extra: Partial<TextAnno> = {}): TextAnno => ({ id: 'n', kind: 'text', position: [0, 0], text: '', ...extra });

describe('editorPieces', () => {
  it('shows a run in its style font, weight, colour and size relative to the note style', () => {
    const m = emptyModel();
    const base = m.textStyles['text-default'];
    m.textStyles.big = { id: 'big', name: 'Big', height: base.height * 2, color: '#ff0000', font: 'serif' };
    const p = editorPieces(m, note(), 'ab CD', [{ text: 'ab ' }, { text: 'CD', styleId: 'big', italic: true, underline: true }]);
    expect(p).toHaveLength(2);
    expect(p[0].css.fontSize).toBe('16px');
    expect(p[1].css.fontSize).toBe('32px');
    expect(p[1].css.fontFamily).toMatch(/^Tinos/);
    expect(p[1].css.fontStyle).toBe('italic');
    expect(p[1].css.color).toBe('#ff0000');
    expect(p[1].css.textDecoration).toBe('underline');
  });

  it('plain text is one piece in the note style', () => {
    const m = emptyModel();
    const p = editorPieces(m, note(), 'hello', undefined);
    expect(p).toEqual([expect.objectContaining({ text: 'hello' })]);
    expect(p[0].css.fontWeight).toBe(m.textStyles['text-default'].bold ? '700' : '400');
  });
});

describe('editor size', () => {
  it('the top-right grip widens a centred HUD on both sides and grows it upward, within limits', () => {
    expect(dragNoteSize({ w: 640, h: 160 }, 50, -40)).toEqual({ w: 740, h: 200 });
    expect(dragNoteSize({ w: 640, h: 160 }, -1000, 1000)).toEqual({ w: 360, h: 48 });
  });

  it('remembers the size and falls back to the default', () => {
    saveNoteSize({ w: 800, h: 300 });
    expect(loadNoteSize()).toEqual({ w: 800, h: 300 });
    saveNoteSize(null);
    expect(loadNoteSize()).toEqual(NOTE_SIZE_DEFAULT);
  });

  it('the HUD carries the size as CSS variables', () => {
    saveNoteSize({ w: 900, h: 400 });
    act(() => s().startTextTool());
    const { container } = render(<TextControls />);
    const hud = container.querySelector<HTMLElement>('.note-hud')!;
    expect(hud.style.getPropertyValue('--note-w')).toBe('900px');
    expect(hud.style.getPropertyValue('--note-h')).toBe('400px');
    expect(container.querySelector('.note-grip')).not.toBeNull();
    saveNoteSize(null);
    act(() => s().cancelTextTool());
  });
});

describe('offsets', () => {
  const dom = () => {
    const root = document.createElement('div');
    root.innerHTML = '<span>ab</span><span>c\nd</span><br data-end="1">';
    root.querySelector('br')!.dataset.end = '1';
    return root;
  };

  it('reads the text, a sentinel break adding nothing and a stray one a line break', () => {
    const root = dom();
    expect(readText(root)).toBe('abc\nd');
    root.appendChild(document.createElement('br'));
    expect(readText(root)).toBe('abc\nd\n');
  });

  it('maps offsets to DOM points and back', () => {
    const root = dom();
    for (let i = 0; i <= 5; i++) {
      const [n, o] = pointAt(root, i);
      expect(offsetOf(root, n, o)).toBe(i);
    }
    // Past the end: before the sentinel.
    expect(pointAt(root, 99)).toEqual([root, 2]);
    expect(offsetOf(root, root, 2)).toBe(5);
  });
});

describe('the text HUD', () => {
  beforeEach(() => {
    act(() => s().cancelTextTool());
  });

  it('puts the toolbar above the text box', () => {
    act(() => s().startTextTool());
    const { container } = render(<TextControls />);
    const bar = container.querySelector('.note-toolbar')!;
    const box = container.querySelector('.note-editor')!;
    expect(bar.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bar.querySelector('select[aria-label="Text style"]')).not.toBeNull();
    expect(bar.textContent).toMatch(/B/);
  });

  it('typing into the box sets the tool text; B with nothing selected bolds the note and the box shows it', () => {
    act(() => s().startTextTool());
    const { container } = render(<TextControls />);
    const box = container.querySelector<HTMLElement>('.note-editor')!;
    act(() => {
      box.textContent = 'Hello';
      fireEvent.input(box);
    });
    expect(s().textTool!.text).toBe('Hello');
    const bold = container.querySelector<HTMLButtonElement>('button[title="Bold (Ctrl+B)"]')!;
    act(() => {
      fireEvent.click(bold);
    });
    expect(s().textTool!.runs).toEqual([{ text: 'Hello', bold: true }]);
    const span = box.querySelector('span')!;
    expect(span.style.fontWeight).toBe('700');
    expect(readText(box)).toBe('Hello');
  });
});
