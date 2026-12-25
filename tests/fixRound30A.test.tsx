// @vitest-environment jsdom
/**
 * Browser-test round 30, group a:
 * 1. Shortcuts (Ctrl+Z) run while a checkbox, radio, range, button or select
 *    has focus; only text-entry fields keep the keystroke.
 * 2. Document > Sheets lists a placed drawing by its drawing title.
 * 3. New sheets take the first free 'Sheet n' name, never a repeat.
 * 4. Loading another file clears the toolbar's 'Saved vN' status.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

vi.mock('@state/saveProject', () => ({
  saveProject: vi.fn(async () => ({ ok: true, version: 7 })),
}));

import { useStore } from '@state/store';
import { newSheetName } from '@state/slices/sheets';
import { isTextEntry, useCommandShortcuts } from '@ui/commands/useCommandShortcuts';
import { SheetsWindow } from '@ui/panels/SheetsWindow';
import { Toolbar } from '@ui/Toolbar';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
const planViewId = () => {
  const v = Object.values(s().model.views).find((x) => x.kind === 'plan' && !x.itemId);
  return v ? v.id : s().addView('plan', 'GROUND FLOOR');
};

beforeEach(() => loadDemo());
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const Shortcuts = () => {
  useCommandShortcuts();
  return (
    <div>
      <input type="checkbox" aria-label="box" />
      <input type="radio" aria-label="radio" />
      <input type="range" aria-label="range" />
      <select aria-label="pick"><option>a</option></select>
      <button>btn</button>
      <input type="text" aria-label="text" />
      <input aria-label="untyped" />
      <input type="number" aria-label="num" />
      <textarea aria-label="area" />
    </div>
  );
};

const placedDrawing = () => {
  const sheetId = s().addSheet('A1');
  const vpId = s().addViewport(sheetId, planViewId());
  if (!vpId) throw new Error('no drawing placed');
  return { sheetId, vpId };
};

describe('1. shortcuts pass through non-text inputs', () => {
  it('isTextEntry: text-like inputs, textarea and editable elements only', () => {
    const mk = (html: string) => {
      const d = document.createElement('div');
      d.innerHTML = html;
      return d.firstElementChild;
    };
    for (const t of ['text', 'search', 'number', 'email', 'url', 'password']) expect(isTextEntry(mk(`<input type="${t}">`))).toBe(true);
    expect(isTextEntry(mk('<input>'))).toBe(true);
    expect(isTextEntry(mk('<textarea></textarea>'))).toBe(true);
    expect(isTextEntry(mk('<div contenteditable="true"></div>'))).toBe(true);
    for (const t of ['checkbox', 'radio', 'range', 'button', 'color', 'submit'])
      expect(isTextEntry(mk(`<input type="${t}">`))).toBe(false);
    expect(isTextEntry(mk('<select></select>'))).toBe(false);
    expect(isTextEntry(mk('<button></button>'))).toBe(false);
    expect(isTextEntry(null)).toBe(false);
  });

  it('Ctrl+Z undoes with a checkbox, radio, range, select or button focused', () => {
    render(<Shortcuts />);
    const { sheetId, vpId } = placedDrawing();
    for (const name of ['box', 'radio', 'range', 'pick', 'btn']) {
      act(() => s().setDrawingTitleHidden(sheetId, vpId, true));
      expect(s().model.sheets[sheetId].viewports[vpId].titleHidden).toBe(true);
      const el = name === 'btn' ? screen.getByText('btn') : screen.getByLabelText(name);
      el.focus();
      expect(document.activeElement).toBe(el);
      act(() => {
        fireEvent.keyDown(el, { key: 'z', code: 'KeyZ', ctrlKey: true });
      });
      expect(s().model.sheets[sheetId].viewports[vpId].titleHidden, name).toBeFalsy();
    }
  });

  it('a focused select keeps its plain keys (type-ahead, arrows); modified shortcuts still run', () => {
    render(<Shortcuts />);
    const sel = screen.getByLabelText('pick');
    sel.focus();
    act(() => {
      fireEvent.keyDown(sel, { key: 'l', code: 'KeyL' });
    });
    expect(s().draw).toBeFalsy();
    const ev = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    act(() => {
      sel.dispatchEvent(ev);
    });
    expect(ev.defaultPrevented).toBe(false);
    // The same plain key from a checkbox reaches its command.
    const box = screen.getByLabelText('box');
    box.focus();
    act(() => {
      fireEvent.keyDown(box, { key: 'l', code: 'KeyL' });
    });
    expect(s().draw?.mode).toBe('polyline');
    act(() => s().cancelDraw());
  });

  it('a text field keeps Ctrl+Z for itself', () => {
    render(<Shortcuts />);
    const { sheetId, vpId } = placedDrawing();
    for (const name of ['text', 'untyped', 'num', 'area']) {
      act(() => s().setDrawingTitleHidden(sheetId, vpId, true));
      const el = screen.getByLabelText(name);
      el.focus();
      act(() => {
        fireEvent.keyDown(el, { key: 'z', code: 'KeyZ', ctrlKey: true });
      });
      expect(s().model.sheets[sheetId].viewports[vpId].titleHidden, name).toBe(true);
      act(() => s().setDrawingTitleHidden(sheetId, vpId, false));
    }
  });
});

describe('2. Sheets window names a drawing by its title', () => {
  it('lists the custom drawing title, else the view name', () => {
    const { sheetId, vpId } = placedDrawing();
    act(() => s().setActiveSheet(sheetId));
    const viewName = s().model.views[planViewId()].name;
    const { rerender } = render(<SheetsWindow onClose={() => {}} />);
    expect(document.querySelector('.pen-row .space-name.small')).toHaveTextContent(viewName);
    act(() => s().setDrawingTitle(sheetId, vpId, 'Ground floor plan'));
    rerender(<SheetsWindow onClose={() => {}} />);
    const row = document.querySelector('.pen-row .space-name.small');
    expect(row).toHaveTextContent('Ground floor plan');
    expect(row).not.toHaveTextContent(viewName);
    expect(document.querySelector('.pen-row .param-del')).toHaveAttribute('title', 'Remove drawing');
  });
});

describe('3. new sheet names never repeat', () => {
  it('newSheetName takes the first free number', () => {
    expect(newSheetName({})).toBe('Sheet 1');
    expect(newSheetName({ a: { name: 'Site plan' }, b: { name: 'Site plan 2' }, c: { name: 'Sheet 2' } })).toBe('Sheet 1');
    expect(newSheetName({ a: { name: 'Sheet 1' }, b: { name: 'Sheet 2' } })).toBe('Sheet 3');
  });

  it('New > Sheet after a delete gives a fresh name', () => {
    for (const id of Object.keys(s().model.sheets)) s().deleteSheet(id);
    const a = s().addSheet('A1', 'Site plan');
    s().addSheet('A1', 'Site plan 2');
    s().addSheet('A1', 'Sheet 3');
    const d = s().addSheet('A1');
    s().deleteSheet(a);
    const e = s().addSheet('A1');
    const names = Object.values(s().model.sheets).map((x) => x.name);
    expect(s().model.sheets[d].name).toBe('Sheet 1');
    expect(s().model.sheets[e].name).toBe('Sheet 2');
    expect(new Set(names).size).toBe(names.length);
  });

  it('placing a view on a new sheet takes a free name too', () => {
    for (const id of Object.keys(s().model.sheets)) s().deleteSheet(id);
    s().addSheet('A1', 'Sheet 1');
    s().addSheet('A1', 'Other');
    const id = s().placeViewOnNewSheet(planViewId(), null);
    expect(id).toBeTruthy();
    expect(s().model.sheets[id!].name).toBe('Sheet 2');
    const names = Object.values(s().model.sheets).map((x) => x.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('4. loading another file clears the save status', () => {
  it("'Saved vN' disappears after a load", async () => {
    render(<Toolbar />);
    await act(async () => {
      fireEvent.click(screen.getByText('Save'));
    });
    expect(await screen.findByText('Saved v7')).toBeInTheDocument();
    act(() => loadDemo());
    expect(screen.queryByText('Saved v7')).not.toBeInTheDocument();
  });

  it('an edit to the open model keeps the status', async () => {
    render(<Toolbar />);
    await act(async () => {
      fireEvent.click(screen.getByText('Save'));
    });
    expect(await screen.findByText('Saved v7')).toBeInTheDocument();
    act(() => {
      s().addSheet('A1');
    });
    expect(screen.getByText('Saved v7')).toBeInTheDocument();
  });
});
