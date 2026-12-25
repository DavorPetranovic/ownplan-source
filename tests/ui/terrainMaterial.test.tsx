// @vitest-environment jsdom
/** A terrain's material is set in Properties, not in its action palette (Requests 8cb27ac6). */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { emptyModel, type Terrain } from '@core/index';
import { useStore } from '@state/store';
import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { TerrainActions } from '@ui/palette/TerrainActions';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const withTerrain = () => {
  const m = emptyModel();
  m.materials.grass = { id: 'grass', name: 'Grass', color: '#7fa45a', roughness: 0.9, metalness: 0 };
  m.terrains.t1 = {
    id: 't1', name: 'Terrain 1', boundary: [[0, 0], [5000, 0], [5000, 5000], [0, 5000]], boundaryZ: [0, 0, 0, 0], contours: {}, points: {}, regions: {},
  } as unknown as Terrain;
  useStore.setState({ model: m });
  s().select('terrain', 't1');
};

describe('terrain material', () => {
  it('is set and cleared in Properties', () => {
    withTerrain();
    render(<SelectionSettingsPanel />);
    const pick = screen.getByRole('combobox', { name: 'Material' });
    fireEvent.change(pick, { target: { value: 'grass' } });
    expect(s().model.terrains.t1.materialId).toBe('grass');
    fireEvent.change(screen.getByRole('combobox', { name: 'Material' }), { target: { value: '' } });
    expect(s().model.terrains.t1.materialId).toBeUndefined();
  });

  it('is not in the action palette', () => {
    withTerrain();
    render(<TerrainActions palette={{ target: { kind: 'terrain', id: 't1' }, x: 0, y: 0 } as never} />);
    expect(screen.getByRole('button', { name: 'Delete terrain' })).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
  });
});
