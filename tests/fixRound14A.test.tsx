// @vitest-environment jsdom
/**
 * Browser-test round 14, group a:
 * 1. View > Level Up / Level Down leave a saved plan view of another storey,
 *    like the status bar storey picker, so the plan tile shows the new storey.
 * 2. An open sheet template adds no settings panel above the Navigator (the
 *    Properties template rail holds name, page size and default).
 * 3. Narrow tiles hide the split buttons with display: none (out of the click
 *    path and the accessibility tree), not as hidden boxes stacked on Close.
 * 4. The Window menu and its window speak of saved layouts.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { chooseEditStorey } from '@state/slices/levels';
import { commandsInMenu, getCommand } from '@ui/commands';
import { defaultLayoutName } from '@ui/commands/appCommands';
import { tileTitle } from '@ui/tiles/tileModel';
import { SidePanel } from '@ui/SidePanel';
import { TemplateRail } from '@ui/panels/DocRail';
import { ViewspacesPanel } from '@ui/panels/ViewspacesPanel';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
const ordered = () => Object.values(s().model.levels).sort((a, b) => a.elevation - b.elevation || a.id.localeCompare(b.id));
const run = (id: string) => getCommand(id)!.run(s(), {});
const planTile = () => {
  const t = Object.values(s().tiles.tiles).find((x) => x.item.kind === 'plan');
  if (!t) throw new Error('no plan tile');
  return t;
};

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('1. Level Up / Level Down leave a saved plan view of another storey', () => {
  it.each([
    ['view.levelUp', 0, 1],
    ['view.levelDown', 1, 0],
  ] as const)('%s', (cmd, from, to) => {
    loadDemo();
    const levels = ordered();
    expect(levels.length).toBeGreaterThan(1);
    chooseEditStorey(s(), levels[from].id);
    const viewId = s().saveCurrentView(null);
    expect(s().activeViewId).toBe(viewId);
    expect(planTile().item.refId).toBe(viewId);

    run(cmd);

    expect(s().activeLevelId).toBe(levels[to].id);
    expect(s().activeViewId).toBeNull();
    const tile = planTile();
    expect(tile.item.refId ?? null).toBeNull();
    expect(tile.item.levelId).toBe(levels[to].id);
    expect(tileTitle(s(), tile).name).toBe(levels[to].name);
  });
});

describe('2. an open sheet template adds no panel above the Navigator', () => {
  it('the Navigator is the first section of the side panel', () => {
    const id = s().addMasterSpace('A3');
    expect(s().activeSpaceId).toBe(id);
    expect(s().spaces[id].master).toBeTruthy();
    const { container } = render(<SidePanel />);
    const aside = container.querySelector('aside.side-panel')!;
    // The Navigator sits in its resizable pane, the first thing in the column (2026-11-01).
    expect(aside.firstElementChild).toHaveClass('side-nav-pane');
    expect(aside.firstElementChild?.firstElementChild).toHaveClass('doc-nav');
    expect(screen.queryByTitle('Rename this sheet template')).toBeNull();
  });

  it('the template rail still edits name, page size and default', () => {
    const id = s().addMasterSpace('A3');
    render(<TemplateRail templateId={id} />);
    expect(screen.getByText('Name')).toBeInTheDocument();
    expect(screen.getByText('Page size')).toBeInTheDocument();
    expect(screen.getByText('Default for new sheets')).toBeInTheDocument();
  });
});

describe('3. narrow tiles take hidden split buttons out of the layout', () => {
  it('display: none, no hidden box positioned over Close', () => {
    const css = readFileSync(join(ROOT, 'src', 'ui', 'tiles', 'tiles.css'), 'utf8').replace(/\r\n/g, '\n');
    const rule = css.slice(css.indexOf('@container vt (max-width: 300px)'));
    const body = rule.slice(0, rule.indexOf('}\n}') + 3);
    expect(body).toMatch(/:not\(:focus-within\) \.vt-split,\s*\.vt-tov:not\(:hover\):not\(:focus-within\) \.vt-sep \{ display: none; \}/);
    expect(body).not.toMatch(/visibility: hidden/);
    expect(body).not.toMatch(/position: absolute/);
  });
});

describe('4. Window menu speaks of saved layouts', () => {
  it('labels, group and descriptions', () => {
    const save = getCommand('window.saveViewspace')!;
    const manage = getCommand('window.manageViewspaces')!;
    expect(save.label).toBe('Save Current Window Layout');
    expect(manage.label).toBe('Window layouts…');
    expect(save.group).toBe('Window layouts');
    expect(manage.group).toBe('Window layouts');
    for (const c of commandsInMenu('window')) {
      expect(`${c.label} ${c.group ?? ''} ${c.description ?? ''}`).not.toMatch(/viewspace/i);
    }
  });

  it('a layout saved from the menu is named Layout n', () => {
    run('window.saveViewspace');
    const id = s().viewspaceOrder[s().viewspaceOrder.length - 1];
    expect(s().viewspaces[id].name).toBe(defaultLayoutName(s().viewspaceOrder.length - 1));
    expect(s().viewspaces[id].name).toMatch(/^Layout \d+$/);
  });

  it('the window shows no viewspace wording', () => {
    s().saveViewspace('Mine');
    const { container } = render(<ViewspacesPanel onClose={() => {}} />);
    expect(screen.getByText('Window layouts')).toBeInTheDocument();
    expect(screen.getByTitle('Delete layout')).toBeInTheDocument();
    const words = [...container.querySelectorAll('*')].map((e) => `${e.getAttribute('title') ?? ''} ${e.textContent ?? ''}`).join(' ');
    expect(words).not.toMatch(/viewspace/i);
  });
});
