// @vitest-environment jsdom
/**
 * Browser-test round 20, ui group:
 * 1. The Place view picker marks a 2D drawing already lined up with a plan
 *    drawing as on this sheet and disables it; placeItemDrawing refuses a
 *    second copy lined up with the same plan drawing.
 * 2. The status-bar Storey select lists storeys top first, like the Navigator.
 * 3. Menu wording: Storey commands and the plain New Sheet label.
 * 4. The Publish Purpose field selects its text on focus, so typing replaces it.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { emptyModel, newIssueDocument, docOps, type IssueSet, type SceneModel } from '../src/core/index';
import { useStore, projectItems } from '@state/store';
import { ON_THIS_SHEET, placeMenuLines } from '@ui/navigator/placeMenu';
import { StatusBar } from '@ui/StatusBar';
import '@ui/commands/appCommands'; // side-effect: registers the commands
import { allCommands, getCommand } from '@ui/commands/registry';
import { PublishDialog, resetPublishDrafts } from '@ui/issues/PublishDialog';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  resetPublishDrafts();
});

type Line = { label: string; disabled?: boolean; datum?: string; title?: string; onClick: () => void };

describe('1. a lined-up 2D drawing is placed once per plan drawing', () => {
  const setup = () => {
    loadDemo();
    const level = Object.keys(s().model.levels)[0];
    const plan = s().addView('plan', 'Plan A', { levelId: level });
    const sheetId = s().placeViewOnNewSheet(plan, null)!;
    const items = projectItems(s());
    expect(items.drawings2d.length).toBeGreaterThan(0);
    const item = items.drawings2d[0];
    const planVp = Object.values(s().model.sheets[sheetId].viewports).find((vp) => vp.viewId === plan)!;
    const lines = () =>
      placeMenuLines(s().model, s().model.sheets[sheetId], projectItems(s())).filter(
        (l): l is Line => 'label' in l,
      );
    const lined = () => lines().find((l) => l.label.startsWith(`${item.name}, lined up with`))!;
    return { sheetId, item, planVp, lined };
  };

  it('the picker disables the lined-up line once it is placed', () => {
    const { sheetId, lined } = setup();
    expect(lined().disabled).toBeFalsy();
    lined().onClick();
    const count = () => Object.keys(s().model.sheets[sheetId].viewports).length;
    const after = count();
    const line = lined();
    expect(line.disabled).toBe(true);
    expect(line.datum).toBe(ON_THIS_SHEET);
    line.onClick();
    expect(count()).toBe(after);
  });

  it('placeItemDrawing refuses a second copy lined up with the same plan drawing', () => {
    const { sheetId, item, planVp } = setup();
    expect(s().placeItemDrawing(sheetId, item.id, { alignWith: planVp.id })).toBeTruthy();
    expect(s().placeItemDrawing(sheetId, item.id, { alignWith: planVp.id })).toBeNull();
    const copies = Object.values(s().model.sheets[sheetId].viewports).filter(
      (vp) => vp.itemId === item.id && vp.alignWith === planVp.id,
    );
    expect(copies).toHaveLength(1);
    // Standing alone (no alignWith) is still allowed.
    expect(s().placeItemDrawing(sheetId, item.id)).toBeTruthy();
  });

  it('the core op refuses the duplicate', () => {
    const m: SceneModel = emptyModel();
    m.views.v1 = { id: 'v1', name: 'Ground', kind: 'plan', levelId: Object.keys(m.levels)[0], scale: 100 };
    m.sheets.s1 = {
      id: 's1', name: 'Plans', number: '1', size: 'A1',
      viewports: { p1: { id: 'p1', viewId: 'v1', number: '1', sheetRect: { x: 20, y: 60, w: 100, h: 80 } } },
    };
    const rect = { x: 0, y: 0, w: 10, h: 10 };
    expect(docOps.placeItemDrawing(m, 's1', 'a', 'item', rect, { alignWith: 'p1' })).toBe(true);
    expect(docOps.placeItemDrawing(m, 's1', 'b', 'item', rect, { alignWith: 'p1' })).toBe(false);
    expect(m.sheets.s1.viewports.b).toBeUndefined();
  });
});

describe('2. Storey select order', () => {
  it('lists storeys top first, the Navigator order', () => {
    loadDemo();
    expect(Object.keys(s().model.levels).length).toBeGreaterThan(1);
    render(<StatusBar />);
    const select = screen.getByText(/Storey/).querySelector('select')!;
    const shown = Array.from(select.options).map((o) => o.text);
    const byElevation = Object.values(s().model.levels)
      .sort((a, b) => b.elevation - a.elevation)
      .map((l) => l.name);
    expect(shown).toEqual(byElevation);
  });
});

describe('3. menu wording', () => {
  const label = (id: string) => getCommand(id)?.label;
  it('storey commands say Storey, the sheet command says New Sheet', () => {
    expect(label('model.addLevel')).toBe('Add Storey');
    expect(label('view.levelUp')).toBe('Storey Up');
    expect(label('view.levelDown')).toBe('Storey Down');
    expect(label('document.addSheet')).toBe('New Sheet');
    expect(getCommand('document.addSheet')?.description).toMatch(/A1/);
    for (const c of allCommands()) expect(`${c.label} ${c.description ?? ''}`).not.toMatch(/\bLevel (Up|Down)\b|Add Level|active level/);
  });
});

describe('4. Publish Purpose replaces on typing', () => {
  it('focusing the field selects the pre-filled purpose', () => {
    const m = emptyModel();
    m.views.v1 = { id: 'v1', name: 'Ground', kind: 'plan', levelId: Object.keys(m.levels)[0], scale: 100 };
    m.sheetGroups.da = { id: 'da', name: 'DA', order: 0, numberPrefix: 'DA' };
    m.sheets.s1 = {
      id: 's1', name: 'Site', number: 'DA1', size: 'A1', groupId: 'da',
      viewports: { p1: { id: 'p1', viewId: 'v1', number: '1', sheetRect: { x: 20, y: 60, w: 100, h: 80 } } },
    };
    m.sheetOrder = ['s1'];
    const set: IssueSet = {
      id: 'set', name: 'DA', purposeDefault: 'DA lodgement',
      documents: [newIssueDocument('d1', 'Plans', [{ kind: 'group', groupId: 'da' }])],
    };
    m.issueSets.set = set;
    useStore.setState({ model: m, history: { past: [], future: [] }, issueLedger: 'ready', issues: [] });
    render(<PublishDialog setId="set" />);
    const input = screen.getByLabelText('Purpose') as HTMLInputElement;
    expect(input.value).toBe('DA lodgement');
    fireEvent.focus(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
  });
});
