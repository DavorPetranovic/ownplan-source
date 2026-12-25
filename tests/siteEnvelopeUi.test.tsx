// @vitest-environment jsdom
/**
 * The Site card (v93, gap G27): Ground, Max height (m) and per-edge setbacks
 * commit once on Enter and land in the terrain's envelope in millimetres.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useStore } from '@state/store';
import { emptyModel, serializeModel, type Terrain } from '@core/index';
import { SiteEnvelopeProperties } from '@ui/panels/SiteEnvelopeProperties';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const lot = (): Terrain => ({
  id: 'lot',
  name: 'Site',
  boundary: [
    [0, 0, 0],
    [20000, 0, 0],
    [20000, 30000, 0],
    [0, 30000, 0],
  ],
  points: {},
  contours: {},
  regions: {},
});

const mount = () => {
  const m = emptyModel();
  m.terrains.lot = lot();
  useStore.getState().loadJson(serializeModel(m));
  const Card = () => {
    const t = useStore((s) => s.model.terrains.lot);
    return <SiteEnvelopeProperties terrain={t} />;
  };
  render(<Card />);
};

const commit = (label: string, value: string) => {
  const input = screen.getByLabelText(label) as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: 'Enter' });
};

describe('the Site card', () => {
  it('sets the ground kind, the maximum height in metres and an edge setback', () => {
    mount();
    fireEvent.change(screen.getByLabelText('Ground'), { target: { value: 'finished' } });
    expect(useStore.getState().model.terrains.lot.ground).toBe('finished');

    commit('Max height', '8.5');
    expect(useStore.getState().model.terrains.lot.envelope?.maxHeight).toBeCloseTo(8500, 6);

    fireEvent.change(screen.getByLabelText('Edge 1 role'), { target: { value: 'front' } });
    commit('Edge 1 setback', '6');
    expect(useStore.getState().model.terrains.lot.envelope?.edges?.[0]).toEqual({ role: 'front', distance: 6000 });
    expect((screen.getByLabelText('Edge 1 setback') as HTMLInputElement).value).toBe('6');
    // Four boundary edges, four rows.
    expect(screen.getByLabelText('Edge 4 role')).toBeTruthy();
  });
});
