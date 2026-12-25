// @vitest-environment jsdom
/**
 * Browser-test round 31, group A:
 * 1. Stair goes off with a sheet tile focused (it places in the model).
 * 2. One Esc in the text tool's field ends the tool only: it does not also
 *    reach the window handler and leave the open sheet template.
 * 3. Document > Sheets lists sheets in book order, with its actions above the list.
 * 4. Focus entering a sheet tile drops the model selection, so Properties shows the sheet.
 * 5. The View settings card names the plain layer state 'Own layers', as its list does.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { hostModel, isHostActive, useStore } from '@state/store';
import { getCommand, isEnabled } from '@ui/commands';
import { PLAN_DRAW_REASON, PLAN_DRAW_TOOLS } from '@ui/commands/appCommands';
import { TextControls } from '@ui/TextControls';
import { handleGlobalKey } from '@ui/globalKeys';
import { SheetsWindow } from '@ui/panels/SheetsWindow';
import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { layersWord } from '@core/index';
import { tilesPatch } from '@state/slices/tiles';
import { focusTile as focusTilePure } from '@state/tileLayout';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

/** A plan tile and a sheet tile side by side, the sheet focused. */
const planAndSheet = () => {
  loadDemo();
  s().setViewportLayout('2d');
  const plan = Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;
  const b = s().splitTile(plan, 'right')!;
  const sheet = Object.keys(hostModel(s()).sheets)[0] ?? s().addSheet();
  s().showInTile(plan, { kind: 'plan', refId: null, levelId: s().activeLevelId });
  s().showInTile(b, { kind: 'sheet', refId: sheet });
  s().focusTile(plan);
  return { plan, b, sheet };
};

describe('1. Stair needs a focused model tile', () => {
  it('is gated with the other model-drawing tools', () => {
    expect(PLAN_DRAW_TOOLS).toContain('model.stair');
    const { plan, b } = planAndSheet();
    s().focusTile(b);
    const cmd = getCommand('model.stair')!;
    expect(isEnabled(cmd, s())).toBe(false);
    expect(cmd.disabledReason?.(s())).toBe(PLAN_DRAW_REASON);
    s().focusTile(plan);
    expect(isEnabled(cmd, s())).toBe(true);
  });
});

describe('2. Esc in the text field ends the text tool only', () => {
  it('the sheet template stays open after one Esc', () => {
    loadDemo();
    let tpl = '';
    act(() => {
      tpl = s().addMasterSpace('A1');
    });
    expect(s().activeSpaceId).toBe(tpl);
    act(() => s().startTextTool());
    expect(s().textTool).toBeTruthy();
    // In a browser React re-renders between the field's handler and the window
    // listener (the text box is gone by then), so the window must not see this Esc.
    let reachedWindow = false;
    const onKey = (e: KeyboardEvent) => {
      reachedWindow = true;
      handleGlobalKey(useStore.getState(), e);
    };
    window.addEventListener('keydown', onKey);
    try {
      const { container } = render(<TextControls />);
      const area = container.querySelector<HTMLElement>('.note-editor')!;
      area.focus();
      act(() => {
        fireEvent.keyDown(area, { key: 'Escape' });
      });
      expect(s().textTool).toBeNull();
      expect(reachedWindow).toBe(false);
      expect(s().activeSpaceId).toBe(tpl);
      expect(isHostActive(s())).toBe(false);
    } finally {
      window.removeEventListener('keydown', onKey);
    }
  });
});

describe('3. Document > Sheets: book order, actions first', () => {
  const setup = () => {
    loadDemo();
    const sh = (id: string, number: string) => ({ id, name: `Sheet ${number}`, number, size: 'A3' as const, viewports: {} });
    // A new model: the published one is frozen and never written.
    useStore.setState({
      model: { ...s().model, sheets: { s1: sh('s1', '1'), s2: sh('s2', '2'), s3: sh('s3', '3') }, sheetOrder: ['s1', 's3', 's2'] },
    });
  };

  it('rows follow sheetOrder, as the Navigator does', () => {
    setup();
    const { container } = render(<SheetsWindow onClose={() => {}} />);
    const numbers = [...container.querySelectorAll('.sheet-row .sheet-no')].map((n) => n.textContent);
    expect(numbers).toEqual(['1', '3', '2']);
  });

  it('the add and export buttons come before the sheet list', () => {
    setup();
    const { container, getByText } = render(<SheetsWindow onClose={() => {}} />);
    const firstRow = container.querySelector('.sheet-row')!;
    for (const label of ['+ Sheet', 'Export SVG', 'Export draft PDF']) {
      const btn = getByText(label);
      // DOCUMENT_POSITION_FOLLOWING: the row comes after the button.
      expect(btn.compareDocumentPosition(firstRow) & Node.DOCUMENT_POSITION_FOLLOWING, label).toBeTruthy();
    }
  });
});

describe('4. focus entering a sheet tile drops the model selection', () => {
  it('a selected section line clears and Properties shows the sheet', () => {
    const { plan, b, sheet } = planAndSheet();
    const line = 'secline_x';
    s().selectSectionLine(line);
    expect(s().selectedSectionLineId).toBe(line);
    act(() => s().focusTile(b));
    expect(s().activeSheetId).toBe(sheet);
    expect(s().selectedSectionLineId).toBeNull();
    const { container } = render(<SelectionSettingsPanel />);
    expect(container.querySelector('.settings-head')!.textContent).toContain('sheet');
    expect(container.querySelector('.settings-head')!.textContent).not.toContain('section line');
    cleanup();
    // Focus back on the plan: a new selection there is kept until focus enters the sheet again.
    act(() => s().focusTile(plan));
    s().selectSectionLine(line);
    act(() => s().focusTile(plan));
    expect(s().selectedSectionLineId).toBe(line);
  });

  it('a drawing selection on that sheet is kept', () => {
    const { b, sheet } = planAndSheet();
    const drawing = { sheetId: sheet, viewportId: 'vp' };
    const layout = focusTilePure(s().tiles, b);
    const patch = tilesPatch({ model: hostModel(s()), activeSheetId: null, selectedDrawing: drawing }, layout);
    expect(patch.activeSheetId).toBe(sheet);
    expect('selectedDrawing' in patch).toBe(false);
    expect('railItem' in patch).toBe(false);
    expect(patch.selectedSectionLineId).toBeNull();
  });
});

describe('5. one name for the plain layer state', () => {
  it("layersWord reads 'Own layers', or 'Own layers, N off'", () => {
    loadDemo();
    const m = hostModel(s());
    expect(layersWord(m, null, [])).toBe('Own layers');
    expect(layersWord(m, null, ['a', 'b'])).toBe('Own layers, 2 off');
  });
});
