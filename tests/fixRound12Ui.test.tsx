// @vitest-environment jsdom
/**
 * Round 12, UI: a click on a menu title the pointer just switched to keeps it
 * open; the Navigator's Place view works while a sheet shows in an unfocused
 * tile; a declared but unset template field prints blank (typos stay
 * verbatim); History rows carry the issue number and the publish time.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { MenuBar } from '@ui/MenuBar';
import { DocNavigator } from '@ui/navigator/DocNavigator';
import { placeTargetTileId } from '@ui/navigator/SheetsTab';
import { issueNavData } from '@ui/navigator/IssuesTab';
import { issuesNodes, issueStamp } from '@ui/navigator/navModel';
import { emptyModel, sheetTextResolver, sheetTextTokens, type Issue, type SceneModel } from '@core/index';

const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

describe('1. Menu bar: hovering then clicking another title switches menus', () => {
  const title = (name: string) => screen.getAllByRole('button').find((b) => b.classList.contains('menu-title') && b.textContent === name)!;
  const openTitle = () => document.querySelector('.menu-title.open')?.textContent ?? null;

  it('pointer enters View while Edit is open, then clicks it: View stays open', () => {
    render(<MenuBar />);
    fireEvent.click(title('Edit'));
    expect(openTitle()).toBe('Edit');
    fireEvent.pointerEnter(title('View'));
    expect(openTitle()).toBe('View');
    fireEvent.click(title('View'));
    expect(openTitle()).toBe('View');
  });

  it('a click on the menu that was already open closes it', () => {
    render(<MenuBar />);
    fireEvent.pointerEnter(title('Edit'));
    fireEvent.click(title('Edit'));
    expect(openTitle()).toBe('Edit');
    fireEvent.click(title('Edit'));
    expect(openTitle()).toBeNull();
  });

  it('after leaving and coming back, a click on the open title closes it', () => {
    render(<MenuBar />);
    fireEvent.click(title('Edit'));
    fireEvent.pointerEnter(title('View'));
    fireEvent.pointerLeave(title('View'));
    fireEvent.pointerEnter(title('View'));
    fireEvent.click(title('View'));
    expect(openTitle()).toBeNull();
  });
});

describe('2. Place view targets a sheet shown in an unfocused tile', () => {
  const setup = () => {
    const level = s().activeLevelId;
    s().addView('plan', 'Plan A', { levelId: level });
    const sheetId = s().addSheet('A1', 'Site');
    s().openSheet(sheetId);
    const sheetTile = s().tiles.focusedTileId;
    expect(s().tiles.tiles[sheetTile].item).toMatchObject({ kind: 'sheet', refId: sheetId });
    const other = s().splitTile(sheetTile, 'down')!;
    s().showInTile(other, { kind: 'plan', refId: null });
    s().focusTile(other);
    expect(s().activeSheetId).toBeNull();
    return { sheetId, sheetTile, other };
  };

  it('placeTargetTileId finds the sheet tile when another tile has focus', () => {
    const { sheetTile } = setup();
    expect(placeTargetTileId(s())).toBe(sheetTile);
  });

  it('the button is enabled and focuses the sheet tile, arming that sheet', () => {
    const { sheetId, sheetTile } = setup();
    useDisplayPrefs.setState({ navTab: 'sheets', navStyle: 'tabs' });
    render(<DocNavigator />);
    const btn = screen.getByRole('button', { name: 'Place view' });
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(s().tiles.focusedTileId).toBe(sheetTile);
    expect(s().activeSheetId).toBe(sheetId);
    fireEvent.click(screen.getByRole('menuitem', { name: /Plan A/ }));
    expect(s().sheetPlaceArm).toMatchObject({ kind: 'view' });
  });

  it('with no sheet in any tile it stays disabled', () => {
    useDisplayPrefs.setState({ navTab: 'sheets', navStyle: 'tabs' });
    render(<DocNavigator />);
    expect(placeTargetTileId(s())).toBeNull();
    expect(screen.getByRole('button', { name: 'Place view' })).toBeDisabled();
  });
});

describe('3. Declared template fields print blank until filled', () => {
  const setup = () => {
    const host = emptyModel();
    host.projectInfo = { p1: { id: 'p1', name: 'Project Name', value: 'Example St' } } as SceneModel['projectInfo'];
    const template = emptyModel();
    template.annotations = {
      t1: { id: 't1', kind: 'text', text: '{{Status}} {{Stage}} {{Project Name}}' },
    } as unknown as SceneModel['annotations'];
    const sheet = { id: 's1', name: 'Site', size: 'A1', viewports: {}, fields: { Status: 'DA' } } as unknown as SceneModel['sheets'][string];
    host.sheets = { s1: sheet };
    return { host, template, sheet };
  };

  it('an unset declared field resolves to blank; a filled one prints; project info still wins', () => {
    const { host, template, sheet } = setup();
    const r = sheetTextResolver(host, sheet, 'A1', { template });
    expect(r('{{Status}}|{{Stage}}|{{Project Name}}')).toBe('DA||Example St');
    expect(sheetTextTokens(host, sheet, 'A1', { template }).Stage).toBe('');
  });

  it('a token the template does not declare (a typo) stays verbatim', () => {
    const { host, template, sheet } = setup();
    expect(sheetTextResolver(host, sheet, 'A1', { template })('{{Stgae}}')).toBe('{{Stgae}}');
  });

  it('a sheet field filled in another case still wins over the blank', () => {
    const { host, template, sheet } = setup();
    const lower = { ...sheet, fields: { stage: 'CC' } };
    expect(sheetTextResolver(host, lower, 'A1', { template })('{{Stage}}')).toBe('CC');
  });
});

describe('4. History rows carry the issue number and the publish time', () => {
  it('issue number in the number column, the date as the datum, date and time in the tooltip (round 32)', () => {
    const issues = [
      { id: 'i1', seq: 2, revision: 'A', purpose: 'DA lodgement', date: '2026-10-31', publishedAt: '2026-10-31T09:05:00Z', issueSet: { name: 'Issue set 1' }, sheets: [], files: [] },
      { id: 'i2', seq: 3, revision: 'A', purpose: 'DA lodgement', date: '2026-10-31', publishedAt: '2026-10-31T14:30:00Z', issueSet: { name: 'Issue set 1' }, sheets: [], files: [] },
    ] as unknown as Issue[];
    const host = emptyModel();
    const input = {
      host,
      items: { drawings2d: [], sheetTemplates: [], definitions: [], otherModels: [] },
      itemModel: () => null,
      templateSizes: {},
      ...issueNavData(issues),
    };
    const [, history] = issuesNodes(input as never);
    const rows = history.children!.map((n) => [n.no, n.label, n.datum]);
    expect(rows).toEqual([
      ['#3 A', 'Issue set 1: DA lodgement', '2026-10-31'],
      ['#2 A', 'Issue set 1: DA lodgement', '2026-10-31'],
    ]);
    const titles = history.children!.map((n) => n.title);
    expect(titles[0]).toContain(issueStamp('2026-10-31', '2026-10-31T14:30:00Z'));
    expect(titles[1]).toContain(issueStamp('2026-10-31', '2026-10-31T09:05:00Z'));
    expect(titles[0]).toMatch(/2026-10-31 \d\d:\d\d$/);
    expect(titles[0]).not.toBe(titles[1]);
  });

  it('issueStamp falls back to the date without a valid time', () => {
    expect(issueStamp('2026-10-31')).toBe('2026-10-31');
    expect(issueStamp('2026-10-31', 'nonsense')).toBe('2026-10-31');
  });
});
