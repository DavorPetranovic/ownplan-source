/**
 * The note editor's text box (2026-12-06): an editable "page" that shows each
 * word as it draws, in its text style's font, weight, slant, colour and
 * relative size, with its underline, as a word processor does. The text is
 * plain (`contenteditable="plaintext-only"`): typing, deleting and pasting
 * edit the characters only, and the store carries the runs over each edit
 * (`spliceRunsText`); the looks come back from the runs on the next render.
 *
 * The DOM is built here, not by React, so the browser's own caret and undo
 * survive typing: a keystroke lands in the span before the caret, which is the
 * look the store gives it too, and then nothing is rebuilt. The DOM is rebuilt
 * only when it differs from the runs (a style was applied, a line break or a
 * field was inserted), with the selection put back by character offset.
 */
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { cssFontFamily, noteRuns, resolveTextStyle, runFace, runStyle, type SceneModel, type TextAnno, type TextRun } from '@core/index';

/** The editor's base font size, px (the note's own style shows at this size). */
export const EDITOR_FONT_PX = 16;
const MIN_PX = 11;
const MAX_PX = 32;

/** One drawn piece of the editor: a run's text and the CSS it shows with. */
export interface EditorPiece {
  text: string;
  css: { fontFamily: string; fontWeight: string; fontStyle: string; color: string; fontSize: string; textDecoration: string };
}

/**
 * The pieces the editor shows for a note's text and runs: a run's size is its
 * style's height relative to the note's style, so a heading word shows larger.
 */
export const editorPieces = (m: SceneModel, anno: TextAnno, text: string, runs: readonly TextRun[] | undefined): EditorPiece[] => {
  const base = resolveTextStyle(m, anno);
  return noteRuns({ text, runs: runs ? [...runs] : undefined })
    .filter((r) => r.text)
    .map((r) => {
      const st = runStyle(m, anno, r);
      const face = runFace(st, r);
      const px = Math.min(MAX_PX, Math.max(MIN_PX, (EDITOR_FONT_PX * st.height) / (base.height || st.height || 1)));
      return {
        text: r.text,
        css: {
          fontFamily: cssFontFamily(face),
          fontWeight: face.bold ? '700' : '400',
          fontStyle: face.italic ? 'italic' : 'normal',
          color: r.color ?? st.color,
          fontSize: `${Math.round(px * 10) / 10}px`,
          textDecoration: r.underline ? 'underline' : 'none',
        },
      };
    });
};

const pieceKey = (p: EditorPiece): string => JSON.stringify(p.css);

const isSentinel = (n: Node): boolean => n instanceof HTMLElement && n.dataset.end === '1';
const isBreak = (n: Node): boolean => n.nodeName === 'BR' && !isSentinel(n);

/** Characters a node stands for: its text, 1 for a line break element. */
const lengthOf = (n: Node): number => {
  if (n.nodeType === Node.TEXT_NODE) return (n as Text).data.length;
  if (isBreak(n)) return 1;
  if (isSentinel(n)) return 0;
  let s = 0;
  n.childNodes.forEach((c) => (s += lengthOf(c)));
  return s;
};

/** The plain text of the editor (a stray <br> the browser put in reads as a line break). */
export const readText = (root: Node): string => {
  let out = '';
  const visit = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) out += (n as Text).data;
    else if (isBreak(n)) out += '\n';
    else if (!isSentinel(n)) n.childNodes.forEach(visit);
  };
  root.childNodes.forEach(visit);
  return out;
};

/** The character offset of a DOM point inside `root`. */
export const offsetOf = (root: Node, node: Node, off: number): number => {
  let total = 0;
  let done = false;
  const visit = (n: Node) => {
    if (done) return;
    if (n === node) {
      if (n.nodeType === Node.TEXT_NODE) total += off;
      else for (let i = 0; i < off && i < n.childNodes.length; i++) total += lengthOf(n.childNodes[i]);
      done = true;
      return;
    }
    if (n.nodeType === Node.TEXT_NODE) total += (n as Text).data.length;
    else if (isBreak(n)) total += 1;
    else n.childNodes.forEach(visit);
  };
  visit(root);
  return total;
};

/** The DOM point at a character offset inside `root` (the end when past it). */
export const pointAt = (root: Node, pos: number): [Node, number] => {
  let left = pos;
  let found: [Node, number] | null = null;
  const visit = (n: Node) => {
    if (found) return;
    if (n.nodeType === Node.TEXT_NODE) {
      const len = (n as Text).data.length;
      if (left <= len) found = [n, left];
      else left -= len;
    } else if (isBreak(n)) {
      const parent = n.parentNode!;
      const i = Array.prototype.indexOf.call(parent.childNodes, n) as number;
      if (left === 0) found = [parent, i];
      else left -= 1;
    } else if (!isSentinel(n)) n.childNodes.forEach(visit);
  };
  root.childNodes.forEach(visit);
  if (found) return found;
  // Past the end: before the trailing sentinel, so the caret sits on the last line.
  const kids = root.childNodes;
  const end = kids.length && isSentinel(kids[kids.length - 1]) ? kids.length - 1 : kids.length;
  return [root, end];
};

/** What the editor's DOM shows now, as pieces (to skip a rebuild that would change nothing). */
const domPieces = (root: HTMLElement): { text: string; key: string }[] =>
  Array.from(root.childNodes)
    .filter((n): n is HTMLSpanElement => n instanceof HTMLSpanElement)
    .map((s) => ({ text: s.textContent ?? '', key: s.dataset.k ?? '' }));

const sameDom = (root: HTMLElement, pieces: EditorPiece[], text: string): boolean => {
  if (readText(root) !== text) return false;
  // Every child must be one of our spans (or the sentinel): a browser-made node means a rebuild.
  if (Array.from(root.childNodes).some((n) => !(n instanceof HTMLSpanElement) && !isSentinel(n))) return false;
  const now = domPieces(root).filter((p) => p.text);
  if (now.length !== pieces.length) return false;
  return now.every((p, i) => p.text === pieces[i].text && p.key === pieceKey(pieces[i]));
};

const build = (root: HTMLElement, pieces: EditorPiece[], text: string) => {
  root.textContent = '';
  for (const p of pieces) {
    const span = document.createElement('span');
    Object.assign(span.style, p.css);
    span.dataset.k = pieceKey(p);
    span.textContent = p.text;
    root.appendChild(span);
  }
  // A trailing line break shows its empty last line only with something after it.
  if (text.endsWith('\n')) {
    const br = document.createElement('br');
    br.dataset.end = '1';
    root.appendChild(br);
  }
};

/** The selection inside `root` as ordered character offsets, or null when it is elsewhere. */
const selectionIn = (root: HTMLElement): [number, number] | null => {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const r = sel.getRangeAt(0);
  if (!root.contains(r.startContainer) || !root.contains(r.endContainer)) return null;
  return [offsetOf(root, r.startContainer, r.startOffset), offsetOf(root, r.endContainer, r.endOffset)];
};

const select = (root: HTMLElement, from: number, to: number) => {
  const sel = window.getSelection();
  if (!sel) return;
  const [an, ao] = pointAt(root, from);
  const [bn, bo] = pointAt(root, to);
  const r = document.createRange();
  r.setStart(an, ao);
  r.setEnd(bn, bo);
  sel.removeAllRanges();
  sel.addRange(r);
};

/** The editor window's size: the HUD width and the text box height, px. */
export interface NoteSize {
  w: number;
  h: number;
}

export const NOTE_SIZE_DEFAULT: NoteSize = { w: 640, h: 160 };
const NOTE_SIZE_KEY = 'cadd.noteEditorSize';
const NOTE_MIN: NoteSize = { w: 360, h: 48 };
const NOTE_MAX: NoteSize = { w: 1600, h: 900 };

/** The size the user last left the editor at (the default when none or unreadable). */
export const loadNoteSize = (): NoteSize => {
  try {
    const v = JSON.parse(localStorage.getItem(NOTE_SIZE_KEY) ?? 'null') as Partial<NoteSize> | null;
    if (v && Number.isFinite(v.w) && Number.isFinite(v.h)) return clampNoteSize({ w: v.w!, h: v.h! });
  } catch {
    /* no storage: the default */
  }
  return NOTE_SIZE_DEFAULT;
};

export const saveNoteSize = (s: NoteSize | null) => {
  try {
    if (s) localStorage.setItem(NOTE_SIZE_KEY, JSON.stringify(s));
    else localStorage.removeItem(NOTE_SIZE_KEY);
  } catch {
    /* no storage: the size lasts the session */
  }
};

export const clampNoteSize = (s: NoteSize): NoteSize => ({
  w: Math.round(Math.min(NOTE_MAX.w, Math.max(NOTE_MIN.w, s.w))),
  h: Math.round(Math.min(NOTE_MAX.h, Math.max(NOTE_MIN.h, s.h))),
});

/**
 * The size after dragging the grip at the HUD's top-right corner by (dx, dy)
 * screen px: the HUD is centred and docked at its bottom edge, so it widens on
 * both sides (twice the drag) and grows upward (a drag up is negative dy).
 */
export const dragNoteSize = (start: NoteSize, dx: number, dy: number): NoteSize => clampNoteSize({ w: start.w + 2 * dx, h: start.h - dy });

export interface NoteEditorHandle {
  focus: () => void;
  /** Focus the editor and select [from, to) (after the next render, so a text change lands first). */
  select: (from: number, to: number) => void;
  /** The current selection, or the end of the text when the editor has none. */
  selection: () => [number, number];
}

interface Props {
  model: SceneModel;
  anno: TextAnno;
  text: string;
  runs: readonly TextRun[] | undefined;
  placeholder: string;
  onText: (text: string) => void;
  onSelection: (from: number, to: number) => void;
  onKeyDown: (e: KeyboardEvent<HTMLDivElement>, sel: [number, number]) => void;
}

export const NoteEditor = forwardRef<NoteEditorHandle, Props>(function NoteEditor(
  { model, anno, text, runs, placeholder, onText, onSelection, onKeyDown },
  ref,
) {
  const rootRef = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const lastSel = useRef<[number, number]>([text.length, text.length]);
  // A selection to put back after the next rebuild (an edit made here, not by the browser).
  const pending = useRef<[number, number] | null>(null);
  const onSelectionRef = useRef(onSelection);
  onSelectionRef.current = onSelection;
  const pieces = editorPieces(model, anno, text, runs);

  // Bring the DOM in line with the runs when it differs, keeping the selection.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || composing.current || sameDom(root, pieces, text)) return;
    const had = pending.current ?? (document.activeElement === root ? (selectionIn(root) ?? lastSel.current) : null);
    pending.current = null;
    build(root, pieces, text);
    if (had) select(root, Math.min(had[0], text.length), Math.min(had[1], text.length));
  });

  // Track the selection (the toolbar styles it and reads its look).
  useEffect(() => {
    const onChange = () => {
      const root = rootRef.current;
      if (!root) return;
      const s = selectionIn(root);
      if (!s) return;
      lastSel.current = s;
      onSelectionRef.current(s[0], s[1]);
    };
    document.addEventListener('selectionchange', onChange);
    return () => document.removeEventListener('selectionchange', onChange);
  }, []);

  // Open with the caret at the end of the text.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    root.focus();
    select(root, text.length, text.length);
    // Only on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useImperativeHandle(ref, () => ({
    focus: () => rootRef.current?.focus(),
    select: (from, to) =>
      requestAnimationFrame(() => {
        const root = rootRef.current;
        if (!root) return;
        root.focus();
        select(root, from, to);
        lastSel.current = [from, to];
      }),
    selection: () => {
      const root = rootRef.current;
      return (root && selectionIn(root)) ?? lastSel.current;
    },
  }));

  const push = () => {
    const root = rootRef.current;
    if (!root || composing.current) return;
    const s = selectionIn(root);
    if (s) lastSel.current = s;
    const next = readText(root);
    if (next !== text) onText(next);
  };

  return (
    <div
      ref={rootRef}
      className="note-editor"
      role="textbox"
      aria-multiline="true"
      aria-label="Note text"
      data-placeholder={placeholder}
      contentEditable="plaintext-only"
      suppressContentEditableWarning
      spellCheck
      onInput={push}
      onCompositionStart={() => (composing.current = true)}
      onCompositionEnd={() => {
        composing.current = false;
        push();
      }}
      onKeyDown={(e) => {
        const root = rootRef.current;
        const sel = (root && selectionIn(root)) ?? lastSel.current;
        // Typed keys belong to the editor, never to a tool shortcut on the window.
        if (!e.ctrlKey && !e.metaKey && !e.altKey) e.stopPropagation();
        if (e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.metaKey) {
          // A line break as a character (the browser would insert an element).
          e.preventDefault();
          const [a, b] = sel;
          lastSel.current = [a + 1, a + 1];
          pending.current = [a + 1, a + 1];
          onText(text.slice(0, a) + '\n' + text.slice(b));
          return;
        }
        onKeyDown(e, sel);
      }}
    />
  );
});
