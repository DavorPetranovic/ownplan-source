// @vitest-environment jsdom
/**
 * The UI half of the selection table (G35): each unit kind's Properties panel
 * and each palette kind's action palette is registered, a stale id draws
 * nothing, and a selection made through the record draws the same panel as
 * one made through the legacy field.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { KIND_PANELS, NAME_ORDER, PANEL_ORDER, SUMMARY_ORDER } from '@ui/selection/kindPanels';
import { PALETTES } from '@ui/selection/palettes';
import { SELECTION_TABLE, TARGET_ROUTES } from '@state/selectionTable';
import { useStore } from '@state/store';
import { clearedSelection } from '@state/slices/clearTransient';
import { emptyModel, sampleModel, createWall, type SceneModel } from '@core/index';

const INITIAL_STATE = useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const cardTitles = (container: HTMLElement) => [...container.querySelectorAll('.prop-card-title')].map((t) => t.textContent);
const ctx = { isRevolveSpace: false, isEditorSpace: false };

describe('kind panel registry', () => {
  it('every unit kind has a panel entry (or an explicit null) and a place in the panel order', () => {
    for (const e of SELECTION_TABLE) {
      expect(KIND_PANELS, e.kind).toHaveProperty(e.kind);
      expect(PANEL_ORDER, e.kind).toContain(e.kind);
    }
    for (const k of [...NAME_ORDER, ...SUMMARY_ORDER]) expect(KIND_PANELS[k], k).toBeTruthy();
  });

  it('every palette kind has an action palette', () => {
    const paletteKinds = Object.keys(TARGET_ROUTES).filter((k) => k in PALETTES);
    for (const e of SELECTION_TABLE) if (e.paletteKind) expect(PALETTES, e.kind).toHaveProperty(e.paletteKind);
    expect(paletteKinds.length).toBe(Object.keys(PALETTES).length);
  });

  it('a stale id fills no slot and adds no summary', () => {
    const m = emptyModel();
    for (const [kind, entry] of Object.entries(KIND_PANELS)) {
      if (!entry) continue;
      expect(entry.slots(m, 'gone', ctx), kind).toEqual([]);
      expect(entry.summary(m, 'gone'), kind).toBeNull();
    }
  });

  it('a stale selection reads as nothing selected', () => {
    useStore.setState({ model: emptyModel() });
    useStore.getState().select('revolve', 'gone');
    const { container } = render(<SelectionSettingsPanel />);
    expect(container.querySelector('.settings-head')).toHaveTextContent('nothing selected');
  });
});

describe('Properties through the record', () => {
  it('a wall selected with select() draws the same cards as one set through selectedWallId', () => {
    const model: SceneModel = sampleModel();
    const wallId = createWall(model, [[0, 0], [3000, 0]], 'Wall R', { wallId: 'kr1' });
    useStore.setState({ model, ...clearedSelection(), selectedWallId: wallId });
    const legacy = render(<SelectionSettingsPanel />);
    const legacyTitles = cardTitles(legacy.container);
    const legacyHead = legacy.container.querySelector('.settings-head')!.textContent;
    cleanup();

    useStore.getState().clearSelection();
    useStore.getState().select('wall', wallId);
    const { container } = render(<SelectionSettingsPanel />);
    expect(cardTitles(container)).toEqual(legacyTitles);
    expect(cardTitles(container)).toEqual(['Size', 'Position', 'Display']);
    const head = container.querySelector('.settings-head') as HTMLElement;
    expect(head.textContent).toBe(legacyHead);
    expect(within(head).getByRole('textbox', { name: 'Name' })).toHaveValue('Wall R');
  });

  it('a link draws its Link card and reads "1 link"', () => {
    const model = sampleModel();
    const linkId = Object.keys(model.links)[0];
    useStore.setState({ model });
    useStore.getState().select('link', linkId);
    const { container } = render(<SelectionSettingsPanel />);
    expect(cardTitles(container)).toContain('Link');
    expect(container.querySelector('.settings-head')).toHaveTextContent('1 link');
  });

  it('a solid picked by its face draws Shape, Slab, Position, Display and Area', () => {
    const model = sampleModel();
    const exId = Object.keys(model.extrusions)[0];
    useStore.setState({ model });
    useStore.getState().select('extrusion', exId);
    const { container } = render(<SelectionSettingsPanel />);
    expect(cardTitles(container)).toEqual(['Shape', 'Slab', 'Position', 'Display', 'Area']);
    expect(container.querySelector('.settings-head')).toHaveTextContent('1 solid');
  });
});
