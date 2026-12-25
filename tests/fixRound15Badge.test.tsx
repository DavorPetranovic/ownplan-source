// @vitest-environment jsdom
/**
 * Browser-test round 15, group badge:
 * 1. The link badge names the settings view only on the tile whose item is
 *    that view; every other tile (3D, another storey) carries the icon only,
 *    its tooltip saying the settings are shared and whose they are.
 * 2. Leaving a view through the storey choice (status bar, Level Up / Down)
 *    unlinks the view settings when no tile shows that view any more; the
 *    working settings stay as they are on screen.
 * 3. The Storeys window's active-storey button goes through the same storey
 *    choice, so the plan tile never stays on another storey's saved view.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { chooseEditStorey } from '@state/slices/levels';
import { getCommand } from '@ui/commands';
import { TileChrome, linkBadgeTitle } from '@ui/tiles/TileChrome';
import { ViewSettingsCard } from '@ui/tiles/ViewSettingsCard';
import { LevelSettingsPanel } from '@ui/panels/LevelSettingsPanel';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
const ordered = () => Object.values(s().model.levels).sort((a, b) => a.elevation - b.elevation || a.id.localeCompare(b.id));
const tileOf = (kind: string) => Object.values(s().tiles.tiles).find((t) => t.item.kind === kind)!;

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const Tiles = () => {
  const tiles = useStore((st) => st.tiles);
  return (
    <>
      {Object.values(tiles.tiles).map((t) => (
        <div key={t.id} data-tile={t.id} data-testid={`tile-${t.id}`}>
          <TileChrome tile={t} full={false} last={false} menuOpen={false} onMenu={() => {}} />
        </div>
      ))}
      <ViewSettingsCard />
    </>
  );
};
const badgeOf = (tileId: string) => within(screen.getByTestId(`tile-${tileId}`)).getByRole('button', { name: /^View settings/ });

describe('1. the link badge names the settings view only on its own tile', () => {
  it('a plan tile on view A shows A; the 3D tile and another storey tile show the icon only', () => {
    loadDemo();
    const [ground, upper] = ordered();
    chooseEditStorey(s(), ground.id);
    s().setViewportLayout('split-h'); // a plan tile and a 3D tile
    const viewId = s().addView('plan', 'Plan A', { levelId: ground.id });
    s().setActiveView(viewId);
    const plan = tileOf('plan');
    const other = s().splitTile(plan.id, 'down')!;
    s().showInTile(other, { kind: 'plan', refId: null, levelId: upper.id });
    expect(s().settingsViewId).toBe(viewId);
    expect(s().tiles.tiles[plan.id].item.refId).toBe(viewId);
    expect(s().tiles.tiles[other].item.levelId).toBe(upper.id);
    render(<Tiles />);

    const own = badgeOf(plan.id);
    expect(own).toHaveTextContent('Plan A');
    expect(own).toHaveAttribute('title', 'Drawn with the settings of Plan A, shared by all 3 view tiles');

    for (const id of [tileOf('3d').id, other]) {
      const b = badgeOf(id);
      expect(b).not.toHaveTextContent('Plan A');
      expect(b.querySelector('.v')).toBeNull();
      expect(b).toHaveAttribute('title', 'View settings (shared by all 3 view tiles): Plan A');
    }
  });

  it('with no view open every badge is the icon only', () => {
    loadDemo();
    s().setViewportLayout('split-h');
    expect(s().settingsViewId).toBeNull();
    render(<Tiles />);
    for (const t of Object.values(s().tiles.tiles)) {
      const b = badgeOf(t.id);
      expect(b.querySelector('.v')).toBeNull();
      expect(b).toHaveAttribute('title', 'View settings (shared): no view open');
    }
  });

  it('the card header keeps naming the settings view, opened from an icon-only badge', async () => {
    loadDemo();
    const [ground] = ordered();
    chooseEditStorey(s(), ground.id);
    s().setViewportLayout('split-h');
    const viewId = s().addView('plan', 'Plan A', { levelId: ground.id });
    s().setActiveView(viewId);
    render(<Tiles />);
    await userEvent.click(badgeOf(tileOf('3d').id));
    expect(within(screen.getByRole('dialog', { name: 'View settings' })).getAllByText('Plan A').length).toBeGreaterThan(0);
  });

  it('tooltip wording', () => {
    expect(linkBadgeTitle('A', true, 1)).toBe('Drawn with the settings of A');
    expect(linkBadgeTitle('A', false, 2)).toBe('View settings (shared by both tiles): A');
    expect(linkBadgeTitle('A', false, 1)).toBe('View settings (shared): A');
    expect(linkBadgeTitle(null, false, 4)).toBe('View settings (shared): no view open');
  });
});

describe('2. leaving a view through the storey choice unlinks its settings', () => {
  const setup = () => {
    loadDemo();
    s().setViewportLayout('2d');
    const [ground, upper] = ordered();
    chooseEditStorey(s(), ground.id);
    const viewId = s().addView('plan', 'Plan A', { levelId: ground.id });
    s().setActiveView(viewId);
    expect(s().settingsViewId).toBe(viewId);
    return { ground, upper, viewId };
  };

  it('status bar storey change: settings unlinked, working settings back to the plain-storey defaults', () => {
    // Round 28 (D9 A, OQ-22 A): a plain storey draws with the plain-storey
    // defaults; the left view's settings are dropped with the link.
    const { upper } = setup();
    const lp = Object.keys(s().model.layerPresets)[0] ?? null;
    if (lp) useStore.setState({ workingLayerPresetId: lp });
    chooseEditStorey(s(), upper.id);
    expect(s().activeViewId).toBeNull();
    expect(s().settingsViewId).toBeNull();
    expect(s().workingLayerPresetId).toBeNull();
  });

  it('Level Up: settings unlinked', () => {
    setup();
    getCommand('view.levelUp')!.run(s(), {});
    expect(s().activeViewId).toBeNull();
    expect(s().settingsViewId).toBeNull();
  });

  it('another tile still showing the view keeps the link', () => {
    const { upper, viewId } = setup();
    const plan = tileOf('plan');
    const other = s().splitTile(plan.id, 'right')!;
    s().showInTile(other, { kind: 'plan', refId: viewId, levelId: s().model.views[viewId].levelId });
    s().focusTile(plan.id);
    expect(s().tiles.tiles[other].item.refId).toBe(viewId);
    chooseEditStorey(s(), upper.id);
    expect(s().tiles.tiles[plan.id].item.refId ?? null).toBeNull();
    expect(s().tiles.tiles[other].item.refId).toBe(viewId);
    expect(s().settingsViewId).toBe(viewId);
  });
});

describe("3. the Storeys window's active-storey button leaves another storey's view", () => {
  it('the plan tile follows the chosen storey and the settings unlink', async () => {
    loadDemo();
    s().setViewportLayout('2d');
    const [ground, upper] = ordered();
    chooseEditStorey(s(), ground.id);
    const viewId = s().addView('plan', 'Plan A', { levelId: ground.id });
    s().setActiveView(viewId);
    render(<LevelSettingsPanel onClose={() => {}} />);
    const rows = screen.getAllByTitle('Make this the active level (plan filter)');
    // Rows run top-first; pick the one for `upper` by its name input.
    const row = rows.find((b) => (b.parentElement!.querySelector('input.space-name') as HTMLInputElement).value === upper.name)!;
    await userEvent.click(row);
    expect(s().activeLevelId).toBe(upper.id);
    expect(s().activeViewId).toBeNull();
    const t = tileOf('plan');
    expect(t.item.refId ?? null).toBeNull();
    expect(t.item.levelId).toBe(upper.id);
    expect(s().settingsViewId).toBeNull();
  });
});
