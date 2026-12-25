/**
 * Heads-up panel for the active text tool, laid out as a word processor's
 * window (2026-12-06): a toolbar on top (style, B / I / U, colour, clear
 * formatting, insert field), then the text box, which shows each word in the
 * font, weight, colour and relative size it draws with (`NoteEditor`).
 *
 * Type the note (supports `{{Field}}` autotext: a Project Information field, or
 * a sheet field in a sheet template), then click the plan to place it; the
 * tool re-arms so several notes can be dropped in a row. Enter drops the note
 * at the last cursor position (or applies an edit); Shift+Enter breaks the
 * line; Escape ends the tool. The HUD owns the keyboard while the text box has
 * the focus.
 *
 * The toolbar styles the selected words, or the whole note with nothing
 * selected, as Word does: the style list picks the note's style with nothing
 * selected and the selected words' style otherwise. Size in Model / Paper sits
 * with the actions below (model text is a constant size, paper text is sized by
 * the plan's drawing scale).
 */
import { useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from 'react';
import { useStore } from '@state/store';
import { lookAt, type TextRun } from '@core/index';
import { effectiveLook, textToolAnno, textToolRange } from '@state/slices/annotations';
import { dragNoteSize, loadNoteSize, NOTE_SIZE_DEFAULT, NoteEditor, saveNoteSize, type NoteEditorHandle, type NoteSize } from './NoteEditor';

/** The note text hint: what a `{{Field}}` token turns into. */
export const NOTE_FIELD_HINT = 'Note text, {{Field}}: project info or a sheet field';

type RunLook = Omit<TextRun, 'text'>;

type Flags = { bold: boolean; italic: boolean; underline: boolean };

/**
 * What the styled-text toggles show for the text over [from, to) (the whole text
 * when nothing is selected): B / I / U are on when every character in the range
 * looks so, by `effective` (a run's own flag over its style's; the run's own
 * flags without it); the colour and style are those of the range's first
 * character, a style that no longer exists read as the base style.
 */
export const rangeLook = (
  runs: readonly TextRun[],
  from: number,
  to: number,
  opts: { effective?: (run: TextRun) => Flags; hasStyle?: (id: string) => boolean } = {},
): Flags & { first: RunLook } => {
  const total = runs.reduce((n, r) => n + r.text.length, 0);
  const [a, b] = from === to ? [0, total] : [Math.min(from, to), Math.max(from, to)];
  const flags = opts.effective ?? ((r: TextRun) => ({ bold: !!r.bold, italic: !!r.italic, underline: !!r.underline }));
  const inRange: Flags[] = [];
  let at = 0;
  for (const r of runs) {
    const start = at;
    at += r.text.length;
    if (Math.max(start, a) < Math.min(at, b)) inRange.push(flags(r));
  }
  const all = (k: keyof Flags) => inRange.length > 0 && inRange.every((r) => r[k]);
  const { styleId, ...first } = lookAt(runs, a + 1);
  const known = styleId && (!opts.hasStyle || opts.hasStyle(styleId));
  return { bold: all('bold'), italic: all('italic'), underline: all('underline'), first: known ? { ...first, styleId } : first };
};

/** Every look key cleared: what Clear formatting applies. */
const CLEAR: RunLook = { styleId: undefined, bold: undefined, italic: undefined, underline: undefined, color: undefined };

export const TextControls = () => {
  const textTool = useStore((s) => s.textTool);
  const model = useStore((s) => s.model);
  const styles = model.textStyles;
  const projectInfo = useStore((s) => s.model.projectInfo);
  const setTextToolText = useStore((s) => s.setTextToolText);
  const setTextToolStyle = useStore((s) => s.setTextToolStyle);
  const setTextToolSpace = useStore((s) => s.setTextToolSpace);
  const placeText = useStore((s) => s.placeText);
  const commitTextEdit = useStore((s) => s.commitTextEdit);
  const cancelTextTool = useStore((s) => s.cancelTextTool);
  const toggleProjectInfo = useStore((s) => s.toggleProjectInfo);
  const styleTextToolRange = useStore((s) => s.styleTextToolRange);

  const editorRef = useRef<NoteEditorHandle>(null);
  const [refsOpen, setRefsOpen] = useState(false);
  // The editor's selection, kept so the toolbar applies to it and puts it back
  // after a control took the focus.
  const [sel, setSel] = useState<[number, number]>([0, 0]);
  // The editor window's size, set by the corner grip and remembered per user.
  const [size, setSize] = useState<NoteSize>(loadNoteSize);
  const drag = useRef<{ x: number; y: number; start: NoteSize; maxW: number } | null>(null);

  if (!textTool) return null;
  const editing = !!textTool.editingId; // editing an existing note vs placing new
  const styleList = Object.values(styles);
  const fields = Object.values(projectInfo);
  const runs = textTool.runs ?? [{ text: textTool.text }];
  const [selFrom, selTo] = [Math.min(sel[0], textTool.text.length), Math.min(sel[1], textTool.text.length)];
  const hasSelection = selFrom !== selTo;
  // The toggles show the look the words draw with: a run's own flag over its style's.
  const toolAnno = textToolAnno(model, textTool);
  const lookOpts = { effective: (r: TextRun) => effectiveLook(model, toolAnno, r), hasStyle: (id: string) => !!styles[id] };
  // A selection inside a `{{Field}}` token covers the whole token (the range the store styles).
  const lookRange = (from: number, to: number): [number, number] =>
    from === to ? [from, to] : textToolRange(textTool.text, from, to);
  const look = rangeLook(runs, ...lookRange(selFrom, selTo), lookOpts);
  const lookColor = look.first.color ?? styles[look.first.styleId ?? textTool.styleId]?.color ?? '#000000';
  const styled = runs.some((r) => r.styleId || r.bold !== undefined || r.italic !== undefined || r.underline || r.color);

  // Give the editor its focus and its selection back after a control took them.
  const restoreSel = (from: number, to: number) => editorRef.current?.select(from, to);
  // Apply a look to the selection (the whole text with none), then hand the
  // focus back (`refocus` false: a native colour picker is open on the swatch).
  const applyLook = (patch: RunLook, from = selFrom, to = selTo, refocus = true) => {
    styleTextToolRange(from, to, patch);
    if (!refocus) return;
    restoreSel(...lookRange(from, to));
  };
  // B / I / U toggle the effective look: on unless every selected word already has it.
  const toggle = (k: 'bold' | 'italic' | 'underline', from = selFrom, to = selTo) => {
    const on = rangeLook(runs, ...lookRange(from, to), lookOpts)[k];
    applyLook({ [k]: !on }, from, to);
  };
  // Buttons keep the editor's focus (and so its selection) when clicked.
  const keepFocus = (e: MouseEvent) => e.preventDefault();

  // The style list: the note's style with nothing selected, the selected words' otherwise.
  const styleValue = hasSelection ? (look.first.styleId ?? textTool.styleId) : textTool.styleId;
  const pickStyle = (id: string) => {
    if (!hasSelection) {
      setTextToolStyle(id);
      restoreSel(selFrom, selTo);
    } else applyLook({ styleId: id === textTool.styleId ? undefined : id });
  };

  // Insert a `{{Field}}` token at the caret (or replace the selection), keeping
  // the focus and the caret so the user can keep typing around it.
  const insertReference = (name: string) => {
    const token = `{{${name}}}`;
    const value = textTool.text;
    const [start, end] = editorRef.current?.selection() ?? [value.length, value.length];
    setTextToolText(value.slice(0, start) + token + value.slice(end));
    setRefsOpen(false);
    const caret = start + token.length;
    restoreSel(caret, caret);
  };

  // The grip at the top-right corner sizes the window (the HUD docks at its bottom edge, centred).
  const gripDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    // Start from the size on screen (the tile may cap the stored one) and stop at the tile's edges.
    const hud = e.currentTarget.parentElement!;
    const box = hud.querySelector<HTMLElement>('.note-editor');
    const tile = hud.parentElement;
    const start = { w: hud.offsetWidth, h: box?.offsetHeight ?? size.h };
    drag.current = { x: e.clientX, y: e.clientY, start, maxW: tile ? tile.clientWidth - 16 : Infinity };
  };
  const gripMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const next = dragNoteSize(d.start, e.clientX - d.x, e.clientY - d.y);
    setSize({ ...next, w: Math.min(next.w, Math.max(d.start.w, d.maxW)) });
  };
  const gripUp = () => {
    if (!drag.current) return;
    drag.current = null;
    saveNoteSize(size);
  };
  const hudStyle = { '--note-w': `${size.w}px`, '--note-h': `${size.h}px` } as CSSProperties;

  return (
    <div className="draw-hud note-hud" style={hudStyle}>
      <div
        className="note-grip"
        role="separator"
        aria-label="Resize the text editor"
        title="Drag to resize the editor; double-click for the default size"
        onPointerDown={gripDown}
        onPointerMove={gripMove}
        onPointerUp={gripUp}
        onPointerCancel={gripUp}
        onDoubleClick={() => {
          setSize(NOTE_SIZE_DEFAULT);
          saveNoteSize(null);
        }}
      />
      <div className="draw-hud-row">
        <strong>{editing ? 'Edit text' : 'Text'}</strong>
        {/* The footer already gives the click instruction; only editing needs a note. */}
        {editing && <span className="muted small">updates the selected note</span>}
      </div>

      <div className="note-toolbar" role="toolbar" aria-label="Text formatting">
        <select
          className="note-style"
          aria-label="Text style"
          title={hasSelection ? 'Text style of the selected words' : 'Text style of the note'}
          value={styleValue}
          onChange={(e) => pickStyle(e.target.value)}
        >
          {styleList.map((st) => (
            <option key={st.id} value={st.id}>
              {st.name}
            </option>
          ))}
        </select>
        <div className="seg">
          <button
            className={`seg-btn${look.bold ? ' active' : ''}`}
            onMouseDown={keepFocus}
            onClick={() => toggle('bold')}
            title="Bold (Ctrl+B)"
            aria-pressed={look.bold}
          >
            <b>B</b>
          </button>
          <button
            className={`seg-btn${look.italic ? ' active' : ''}`}
            onMouseDown={keepFocus}
            onClick={() => toggle('italic')}
            title="Italic (Ctrl+I)"
            aria-pressed={look.italic}
          >
            <i>I</i>
          </button>
          <button
            className={`seg-btn${look.underline ? ' active' : ''}`}
            onMouseDown={keepFocus}
            onClick={() => toggle('underline')}
            title="Underline (Ctrl+U)"
            aria-pressed={look.underline}
          >
            <u>U</u>
          </button>
        </div>
        {/* No refocus while the native picker is open (it can close it); the focus goes back on blur. */}
        <input
          type="color"
          className="note-color"
          aria-label="Colour"
          title={hasSelection ? 'Colour of the selected words' : 'Colour of the note'}
          value={lookColor}
          onChange={(e) => applyLook({ color: e.target.value }, selFrom, selTo, false)}
          onBlur={(e) => {
            // Leave a focus the user moved to another control alone.
            if (e.relatedTarget) return;
            restoreSel(...lookRange(selFrom, selTo));
          }}
        />
        <button
          className="subtle note-clear"
          onMouseDown={keepFocus}
          onClick={() => applyLook(CLEAR)}
          disabled={!styled}
          title={hasSelection ? 'Clear the formatting of the selected words' : 'Clear all formatting: the note takes its style'}
        >
          Clear
        </button>
        {/* Project-info reference popup: click a field to drop its autotext token. */}
        <div className="text-ref">
          <button
            className="subtle text-ref-toggle"
            onMouseDown={keepFocus}
            onClick={() => setRefsOpen((o) => !o)}
            title="Insert a Project Information reference ({{Field}}); in a sheet template any other {{Name}} becomes a sheet field"
          >
            {'{{ }}'} Field {refsOpen ? '▴' : '▾'}
          </button>
          {refsOpen && (
            <div className="text-ref-menu">
              {fields.length === 0 ? (
                <div className="text-ref-empty muted small">
                  No project info yet.{' '}
                  <button
                    className="linklike"
                    onClick={() => {
                      setRefsOpen(false);
                      toggleProjectInfo();
                    }}
                  >
                    Add fields…
                  </button>
                </div>
              ) : (
                fields.map((f) => (
                  <button
                    key={f.id}
                    className="text-ref-item"
                    onMouseDown={keepFocus}
                    onClick={() => insertReference(f.name)}
                    title={f.value || ''}
                  >
                    <span className="text-ref-name">{f.name}</span>
                    {f.value ? <span className="text-ref-value muted small">{f.value}</span> : null}
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      </div>

      <NoteEditor
        ref={editorRef}
        model={model}
        anno={toolAnno}
        text={textTool.text}
        runs={textTool.runs}
        placeholder={NOTE_FIELD_HINT}
        onText={setTextToolText}
        onSelection={(a, b) => setSel([a, b])}
        onKeyDown={(e, [a, b]) => {
          const k = e.key.toLowerCase();
          if ((e.ctrlKey || e.metaKey) && !e.altKey && (k === 'b' || k === 'i' || k === 'u')) {
            // Ctrl+B / I / U style the selection, as in a word processor.
            e.preventDefault();
            e.stopPropagation();
            toggle(k === 'b' ? 'bold' : k === 'i' ? 'italic' : 'underline', a, b);
          } else if (e.key === 'Escape') {
            // This Escape ends the text tool only: stop it before the window
            // handler, which would read the tool as gone and leave the open item.
            e.preventDefault();
            e.stopPropagation();
            cancelTextTool();
          } else if (e.key === 'Enter' && !e.shiftKey) {
            // Enter commits; Shift+Enter inserts a line break (the editor's own).
            e.preventDefault();
            if (editing) commitTextEdit();
            else if (textTool.cursor || textTool.boundary) placeText(textTool.cursor ?? [0, 0]);
          }
        }}
      />

      <div className="note-footer">
        <span className="muted small">
          {editing
            ? 'Enter applies · Shift+Enter new line · Esc cancels'
            : textTool.boundary
              ? 'Enter places the box · Shift+Enter new line'
              : 'Click to place · Enter drops · Shift+Enter new line'}
        </span>
        <div className="seg" title="Model: a constant size. Paper: sized by the plan's drawing scale (1:100, 1:50…)">
          <button className={`seg-btn${textTool.space === 'model' ? ' active' : ''}`} onClick={() => setTextToolSpace('model')}>
            Model
          </button>
          <button className={`seg-btn${textTool.space === 'paper' ? ' active' : ''}`} onClick={() => setTextToolSpace('paper')}>
            Paper
          </button>
        </div>
        <div className="draw-hud-actions">
          {editing ? (
            <>
              <button className="subtle" onClick={commitTextEdit}>
                Apply
              </button>
              <button className="subtle" onClick={cancelTextTool}>
                Cancel
              </button>
            </>
          ) : (
            <button className="subtle" onClick={cancelTextTool}>
              Done
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
