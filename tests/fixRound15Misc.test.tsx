// @vitest-environment jsdom
/**
 * Browser-test round 15, misc group:
 * 1. Window layouts stored before the rename ("Viewspace 1..6") read as
 *    "Layout N" (renamed in storage on first read, ids kept), and the slice
 *    fallback name is "Layout N".
 * 2. Menu dropdowns stack above floating windows, so the Window menu opened
 *    while the Window layouts window is up is not covered by it.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { layoutDisplayName, loadViewspaces, type Viewspace } from '@state/slices/viewspaces';
import { ViewspacesPanel } from '@ui/panels/ViewspacesPanel';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const KEY = 'cadd.viewspaces';

afterEach(() => {
  cleanup();
  localStorage.removeItem(KEY);
  useStore.setState(INITIAL_STATE, true);
});

const legacy = (id: string, name: string): Viewspace => ({
  id,
  name,
  layout: '2d',
  splitFraction: { h: 0.5, v: 0.5 },
  showSettingsPanel: true,
  resourceWindows: {} as Viewspace['resourceWindows'],
});

describe('legacy saved layout names', () => {
  it('maps only the old default pattern', () => {
    expect(layoutDisplayName('Viewspace 3')).toBe('Layout 3');
    expect(layoutDisplayName('Viewspace 12')).toBe('Layout 12');
    expect(layoutDisplayName('Viewspace three')).toBe('Viewspace three');
    expect(layoutDisplayName('My Viewspace 3')).toBe('My Viewspace 3');
    expect(layoutDisplayName('Ground floor')).toBe('Ground floor');
  });

  it('renames stored legacy names on first read, keeping ids and order', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        viewspaces: { a: legacy('a', 'Viewspace 1'), b: legacy('b', 'Plans'), c: legacy('c', 'Viewspace 6') },
        order: ['c', 'a', 'b'],
      }),
    );
    const { viewspaces, order } = loadViewspaces();
    expect(order).toEqual(['c', 'a', 'b']);
    expect(viewspaces.a.name).toBe('Layout 1');
    expect(viewspaces.b.name).toBe('Plans');
    expect(viewspaces.c.name).toBe('Layout 6');
    expect(viewspaces.c.id).toBe('c');
    // Written back, so the rename is permanent.
    const stored = JSON.parse(localStorage.getItem(KEY)!);
    expect(stored.viewspaces.a.name).toBe('Layout 1');
    expect(stored.viewspaces.c.name).toBe('Layout 6');
    expect(stored.order).toEqual(['c', 'a', 'b']);
  });

  it('the Window layouts window lists a legacy name as Layout N', () => {
    useStore.setState({ viewspaces: { x: legacy('x', 'Viewspace 4') }, viewspaceOrder: ['x'] });
    render(<ViewspacesPanel onClose={() => {}} />);
    expect(screen.getByDisplayValue('Layout 4')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Viewspace 4')).toBeNull();
  });

  it('saving with no name falls back to Layout N', () => {
    useStore.setState({ viewspaces: {}, viewspaceOrder: [] });
    const id1 = s().saveViewspace();
    const id2 = s().saveViewspace('  ');
    expect(s().viewspaces[id1].name).toBe('Layout 1');
    expect(s().viewspaces[id2].name).toBe('Layout 2');
  });
});

describe('menu dropdowns stack above floating windows', () => {
  const zOf = (css: string, selector: string): number => {
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`(^|\\n)${esc}\\s*\\{([^}]*)\\}`).exec(css);
    expect(m, `rule ${selector}`).not.toBeNull();
    const z = /z-index:\s*(-?\d+)/.exec(m![2]);
    expect(z, `z-index of ${selector}`).not.toBeNull();
    return Number(z![1]);
  };
  const globalCss = readFileSync(join(ROOT, 'src', 'styles', 'global.css'), 'utf8');
  const navCss = readFileSync(join(ROOT, 'src', 'ui', 'navigator', 'navigator.css'), 'utf8');

  it('.menu-dropdown has a higher z-index than .float-palette and the navigator popups', () => {
    const menu = zOf(globalCss, '.menu-dropdown');
    expect(menu).toBeGreaterThan(zOf(globalCss, '.float-palette'));
    expect(menu).toBeGreaterThan(zOf(navCss, '.dn-pop'));
  });

  it('the menu bar creates no stacking context that would cap the dropdown', () => {
    const bar = /(^|\n)\.menu-bar\s*\{([^}]*)\}/.exec(globalCss)![2];
    const root = /(^|\n)\.menu-root\s*\{([^}]*)\}/.exec(globalCss)![2];
    for (const body of [bar, root]) {
      expect(body).not.toMatch(/z-index|transform|filter|isolation|opacity/);
    }
  });
});
