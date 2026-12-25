// @vitest-environment jsdom
/**
 * The View settings card and the link badge (doc workspace S7; K-21 / K-23,
 * M9 B) against the real store: the badge names the linked view and opens
 * the one card; the card shows Scale only with a 2D tile and 3D style only
 * with a 3D tile; a layer preset picked in the card shows the Changed dot on
 * the badge, the card and the Navigator row; Update view clears it in one
 * undo step; Restore reapplies; a view on a view preset asks Update preset or
 * Make manual. The quick options row is gone: the status bar keeps the
 * storey being edited and the works status for new elements.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { DocNavigator } from '@ui/navigator/DocNavigator';
import { StatusBar } from '@ui/StatusBar';
import { TileChrome } from '@ui/tiles/TileChrome';
import { ViewSettingsCard } from '@ui/tiles/ViewSettingsCard';
import { resolveViewSettings, type SceneModel } from '@core/index';

const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
const s = () => useStore.getState();

beforeEach(() => {
  useDisplayPrefs.setState({ navTab: 'views', navStyle: 'tabs', navLens: 'doc', navOpen: {}, inheritanceMarks: 'both' });
});
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

/** Two plan views (one on a view preset) and a layer preset, added to the demo model. */
const seed = () => {
  const m: SceneModel = structuredClone(s().model);
  const level = s().activeLevelId;
  const layer = Object.keys(m.layers)[0];
  m.layerPresets.lpX = { id: 'lpX', name: 'Massing', states: { [layer]: 'hidden' }, otherLayers: 'visible' };
  m.views.vA = { id: 'vA', name: 'Plan A', kind: 'plan', levelId: level, scale: 100 };
  m.views.vB = { id: 'vB', name: 'Plan B', kind: 'plan', levelId: level, scale: 100, settingsMode: 'preset', viewPresetId: 'pX' };
  m.viewPresets.pX = { id: 'pX', name: 'DA plan', settings: {} };
  useStore.setState({ model: m, history: { past: [], future: [] } });
};

/** The chrome of every tile on screen, and the card. */
const Tiles = () => {
  const tiles = useStore((st) => st.tiles);
  return (
    <>
      {Object.values(tiles.tiles).map((t) => (
        <div key={t.id} data-tile={t.id}>
          <TileChrome tile={t} full={false} last={false} menuOpen={false} onMenu={() => {}} />
        </div>
      ))}
      <ViewSettingsCard />
    </>
  );
};

const card = () => screen.getByRole('dialog', { name: 'View settings' });

describe('link badge and View settings card', () => {
  it('the badge names the linked view and opens one card with the fields the tiles use', async () => {
    seed();
    s().setViewportLayout('split-h'); // a plan tile and a 3D tile
    s().openView('vA');
    render(<Tiles />);
    const badges = screen.getAllByRole('button', { name: /^View settings: (shared, )?Plan A/ });
    expect(badges.length).toBe(2); // every tile carries the badge
    await userEvent.click(badges[0]);
    const c = card();
    expect(within(c).getByText('both tiles')).toBeInTheDocument();
    expect(within(c).getByText('Scale')).toBeInTheDocument();
    expect(within(c).getByText('Layer preset')).toBeInTheDocument();
    expect(within(c).getByText('Works status')).toBeInTheDocument();
    expect(within(c).getByText('3D style')).toBeInTheDocument();
    // Plan only: no 3D style.
    s().closeViewSettingsCard();
    cleanup();
    s().setViewportLayout('2d');
    render(<Tiles />);
    await userEvent.click(screen.getByRole('button', { name: /^View settings: Plan A/ }));
    expect(within(card()).queryByText('3D style')).toBeNull();
    expect(within(card()).getByText('this tile')).toBeInTheDocument();
  });

  it('a layer preset picked in the card shows the dots; Update view clears them in one undo step', async () => {
    seed();
    s().setViewportLayout('2d');
    s().openView('vA');
    render(
      <>
        <Tiles />
        <DocNavigator />
      </>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'View settings: Plan A' }));
    await userEvent.click(within(card()).getByRole('button', { name: /Layer preset:/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Massing' }));
    expect(s().workingLayerPresetId).toBe('lpX');
    // The dot on the badge, in the card, and on the open view's row.
    expect(screen.getByRole('button', { name: 'View settings: Plan A, changed' })).toBeInTheDocument();
    expect(within(card()).getByRole('button', { name: /Changed/ })).toBeInTheDocument();
    expect(screen.getByTitle('Settings changed, not saved to the view')).toBeInTheDocument();
    // The differences, on request.
    await userEvent.click(within(card()).getByRole('button', { name: /Changed/ }));
    expect(within(card()).getByText('Own layers')).toBeInTheDocument(); // the stored value, struck through

    const past = s().history.past.length;
    await userEvent.click(within(card()).getByRole('button', { name: 'Update view' }));
    expect(s().history.past.length).toBe(past + 1);
    expect(resolveViewSettings(s().model.views.vA, s().model).layerPresetId).toBe('lpX');
    expect(within(card()).queryByRole('button', { name: /Changed/ })).toBeNull();
    expect(screen.queryByTitle('Settings changed, not saved to the view')).toBeNull();
  });

  it('Restore reapplies the stored settings; a view preset view asks Update preset or Make manual', async () => {
    seed();
    s().setViewportLayout('2d');
    s().openView('vB');
    render(<Tiles />);
    await userEvent.click(screen.getByRole('button', { name: /^View settings: Plan B/ }));
    expect(within(card()).getByText('DA plan')).toBeInTheDocument();
    await userEvent.click(within(card()).getByRole('button', { name: /Works status:/ }));
    const filter = Object.values(s().model.renovationFilters)[0];
    await userEvent.click(screen.getByRole('menuitem', { name: filter.name }));
    expect(s().activeRenovationFilterId).toBe(filter.id);

    await userEvent.click(within(card()).getByRole('button', { name: 'Restore' }));
    expect(s().activeRenovationFilterId).toBeNull();

    await userEvent.click(within(card()).getByRole('button', { name: /Works status:/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: filter.name }));
    await userEvent.click(within(card()).getByRole('button', { name: 'Update view' }));
    expect(within(card()).getByText(/follows the view preset/)).toBeInTheDocument();
    await userEvent.click(within(card()).getByRole('button', { name: 'Make manual' }));
    expect(s().model.views.vB.settingsMode).toBe('manual');
    expect(resolveViewSettings(s().model.views.vB, s().model).renovationFilterId).toBe(filter.id);
  });

  it('a sheet tile carries no badge', () => {
    seed();
    const sheet = s().addSheet('A3', 'Plans');
    s().openSheet(sheet);
    s().setViewportLayout('2d');
    s().routeOpen({ kind: 'sheet', refId: sheet });
    render(<Tiles />);
    const kinds = Object.values(s().tiles.tiles).map((t) => t.item.kind);
    expect(kinds).toContain('sheet');
    expect(screen.queryByRole('button', { name: /^View settings:/ })).toBeNull();
  });
});

describe('status bar after the quick options row', () => {
  it('keeps the storey being edited and the works status for new elements', async () => {
    render(<StatusBar />);
    const storey = screen.getByRole('combobox', { name: /Storey/ });
    const levels = Object.values(s().model.levels);
    if (levels.length > 1) {
      const other = levels.find((l) => l.id !== s().activeLevelId)!;
      await userEvent.selectOptions(storey, other.id);
      expect(s().activeLevelId).toBe(other.id);
    }
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /Renovation/ }), 'proposed');
    expect(s().workingRenovationStatus).toBe('proposed');
  });
});
