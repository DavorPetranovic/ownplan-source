// @vitest-environment jsdom
/**
 * Fix round 10, draw group:
 * 1. A draw click places a point only when it is a fresh click away from the
 *    last point: the second click of a double-click (detail 2) and a click
 *    within a few screen pixels of the last point add nothing.
 * 2. The Unused lens says "No presets" / "No views" when there are none,
 *    instead of "Every preset is in use" / "Every view is on a sheet".
 * 3. The View settings card labels the Scale row "Scale (this canvas)" on a
 *    plain storey, where it shows the browser default, not the linked view's.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { ViewSettingsCard } from '@ui/tiles/ViewSettingsCard';
import { emptyModel, type SceneModel } from '@core/index';
import { drawClickPlacesPoint } from '../src/render/scene2d/DrawOverlay';
import { unusedLensNodes } from '../src/ui/navigator/treeLenses';

const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

describe('draw click: a double-click adds no extra point', () => {
  const zoom = 0.005; // 1 screen px = 200 mm
  it('ignores the second click of a double-click wherever it lands', () => {
    expect(drawClickPlacesPoint(2, [5000, 0], [0, 0], zoom)).toBe(false);
    expect(drawClickPlacesPoint(3, [5000, 0], [0, 0], zoom)).toBe(false);
  });
  it('treats a click a few px from the last point as that point', () => {
    // 685 mm = 3.4 px at this zoom (the tester's jitter case).
    expect(drawClickPlacesPoint(1, [1685, 0], [1000, 0], zoom)).toBe(false);
    expect(drawClickPlacesPoint(1, [1000, 0], [1000, 0], zoom)).toBe(false);
  });
  it('places an ordinary click, and the first point', () => {
    expect(drawClickPlacesPoint(1, [3000, 0], [1000, 0], zoom)).toBe(true);
    expect(drawClickPlacesPoint(1, [0, 0], null, zoom)).toBe(true);
    // Zoomed in, the same 685 mm is far on screen: a real point.
    expect(drawClickPlacesPoint(1, [1685, 0], [1000, 0], 1)).toBe(true);
  });
  it('places a typed short segment however close it is on screen', () => {
    // 50 mm typed in the HUD (axis locked) = 0.25 px at this zoom: still a real point.
    expect(drawClickPlacesPoint(1, [1050, 0], [1000, 0], zoom, true)).toBe(true);
    // The second click of a double-click is still ignored.
    expect(drawClickPlacesPoint(2, [1050, 0], [1000, 0], zoom, true)).toBe(false);
  });
});

describe('Unused lens empty text', () => {
  const emptyOf = (nodes: ReturnType<typeof unusedLensNodes>, key: string) => nodes.find((n) => n.key === key)?.empty;
  it('says there are none when the model has no views or presets', () => {
    const nodes = unusedLensNodes(emptyModel());
    expect(emptyOf(nodes, 'U:views')).toBe('No views');
    expect(emptyOf(nodes, 'U:presets')).toBe('No presets');
  });
  it('keeps "in use" wording when they exist and are all used', () => {
    const m = emptyModel();
    m.levels = { gf: { id: 'gf', name: 'GF', elevation: 0 } };
    m.views.v = { id: 'v', name: 'Plan', kind: 'plan', levelId: 'gf', scale: 100, viewPresetId: 'vp', settingsMode: 'preset' };
    m.viewPresets.vp = { id: 'vp', name: 'P', settings: {} };
    m.sheets.s1 = {
      id: 's1', name: 'Plans', size: 'A1', number: '1',
      viewports: { vp: { id: 'vp', viewId: 'v', number: '1', sheetRect: { x: 0, y: 0, w: 1, h: 1 } } },
    };
    const nodes = unusedLensNodes(m);
    expect(emptyOf(nodes, 'U:views')).toBe('Every view is on a sheet');
    expect(emptyOf(nodes, 'U:presets')).toBe('Every preset is in use');
  });
});

describe('View settings card: Scale on a plain storey', () => {
  const seed = () => {
    const m: SceneModel = structuredClone(s().model);
    m.views.vA = { id: 'vA', name: 'Plan A', kind: 'plan', levelId: s().activeLevelId, scale: 100 };
    useStore.setState({ model: m, history: { past: [], future: [] } });
  };
  // Unpositioned (visibility hidden) without a tile on screen, so query the DOM directly.
  const card = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="View settings"]')!;
  const openCard = () => {
    const tileId = Object.keys(s().tiles.tiles)[0];
    s().openViewSettingsCard(tileId);
    render(<ViewSettingsCard />);
  };

  it('shows plain "Scale" while the view is open', () => {
    seed();
    s().setViewportLayout('2d');
    s().openView('vA');
    openCard();
    expect(within(card()).getByText('Scale')).toBeInTheDocument();
    expect(within(card()).queryByText('Scale (this canvas)')).toBeNull();
  });

  it('labels the browser default once the storey is plain', () => {
    seed();
    s().setViewportLayout('2d');
    s().openView('vA');
    useDisplayPrefs.getState().setPlanScale(50);
    s().setActiveView(null); // a plain storey: workingScale null, still linked to Plan A
    openCard();
    const c = card();
    expect(within(c).getByText('Scale (this canvas)')).toBeInTheDocument();
    const btn = c.querySelector('button[aria-label="Scale (this canvas): 1:50"]');
    expect(btn?.getAttribute('title')).toMatch(/Plan A is 1:100/);
  });
});
