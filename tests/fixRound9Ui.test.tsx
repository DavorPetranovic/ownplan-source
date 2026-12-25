// @vitest-environment jsdom
/**
 * Round 9, UI: the Purge confirm is an inline bar in the Unused lens toolbar
 * row (it covers neither the Navigator header nor the Unused rows) that its
 * button toggles; the draw HUD docks at the bottom of the focused tile and
 * lets clicks on its backdrop through to the drawing.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { DocNavigator } from '@ui/navigator/DocNavigator';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
const s = () => useStore.getState();

beforeEach(() => {
  useDisplayPrefs.setState({ navStyle: 'tree', navLens: 'unused', navOpen: {} });
});
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

describe('1. Purge confirm: inline in the Unused toolbar row, toggled by its button', () => {
  const setup = () => {
    const level = s().activeLevelId;
    s().addView('plan', 'Spare plan', { levelId: level });
    s().addLayerPreset('Spare layers', []);
    const { container } = render(<DocNavigator />);
    return { container, button: screen.getByRole('button', { name: 'Purge…' }) };
  };
  const bar = () => screen.queryByRole('group', { name: 'Purge' });

  it('opens in the toolbar row, no floating popover', async () => {
    const { container, button } = setup();
    await userEvent.click(button);
    expect(bar()).toBeInTheDocument();
    expect(button).toHaveAttribute('aria-expanded', 'true');
    // Same row as the Purge button, after the header; nothing floats.
    expect(bar()!.closest('.dn-act')).toBe(button.closest('.dn-act'));
    expect(container.querySelector('.dn-pop')).toBeNull();
    expect(screen.queryByRole('menu', { name: 'Purge' })).toBeNull();
  });

  it('a second press on the button closes it; Escape closes it too', async () => {
    const { button } = setup();
    await userEvent.click(button);
    expect(bar()).toBeInTheDocument();
    await userEvent.click(button);
    expect(bar()).toBeNull();
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(button);
    expect(bar()).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(bar()).toBeNull();
  });

  it('stays open on a tick and its count follows the ticks', async () => {
    const { button } = setup();
    await userEvent.click(button);
    expect(within(bar()!).getByText('Remove 1 view and 1 preset')).toBeInTheDocument();
    await userEvent.click(within(screen.getByTitle('Spare layers')).getByRole('checkbox'));
    expect(bar()).toBeInTheDocument();
    expect(within(bar()!).getByText('Remove 1 view')).toBeInTheDocument();
  });

  it('its Purge button removes the ticked items in one undo step and closes the bar', async () => {
    const { button } = setup();
    const viewsBefore = Object.keys(s().model.views).length;
    const presetsBefore = Object.keys(s().model.layerPresets ?? {}).length;
    await userEvent.click(button);
    await userEvent.click(within(bar()!).getByRole('button', { name: 'Purge' }));
    expect(bar()).toBeNull();
    expect(Object.keys(s().model.views).length).toBe(viewsBefore - 1);
    expect(Object.keys(s().model.layerPresets ?? {}).length).toBe(presetsBefore - 1);
    s().undo();
    expect(Object.keys(s().model.views).length).toBe(viewsBefore);
    expect(Object.keys(s().model.layerPresets ?? {}).length).toBe(presetsBefore);
  });
});

describe('2. draw HUD never takes a click meant for the drawing', () => {
  const tiles = readFileSync(join(ROOT, 'src', 'ui', 'tiles', 'tiles.css'), 'utf8');
  const global = readFileSync(join(ROOT, 'src', 'styles', 'global.css'), 'utf8');

  it('docks at the bottom of a tile of any size (outside the narrow container query)', () => {
    const outside = tiles.slice(0, tiles.indexOf('@container vt (max-width: 360px)'));
    const rule = outside.match(/\.vt-tile \.draw-hud \{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule![1]).toMatch(/top:\s*auto/);
    expect(rule![1]).toMatch(/bottom:\s*8px/);
    // The shared top offset of the tile HUDs no longer names the draw HUD.
    expect(outside).not.toMatch(/\.vt-tile \.draw-hud,/);
  });

  it('its backdrop lets clicks through; fields and buttons take them', () => {
    const base = global.match(/\n\.draw-hud \{([^}]*)\}/);
    expect(base![1]).toMatch(/pointer-events:\s*none/);
    expect(global).toMatch(/\.draw-hud :is\([^)]*input[^)]*button[^)]*\) \{ pointer-events: auto; \}/);
  });
});
