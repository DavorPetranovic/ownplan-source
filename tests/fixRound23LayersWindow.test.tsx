// @vitest-environment jsdom
/**
 * Browser-test round 23, item 2: the Layers window counts the terrains that
 * sit on a layer (the demo puts its terrains on Site and Neighbour).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { useStore } from '@state/store';
import { LayersWindow } from '@ui/panels/LayersWindow';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('Layers window usage count', () => {
  it('counts the terrains on each layer', () => {
    useStore.getState().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
    const m = useStore.getState().model;
    const { container } = render(<LayersWindow onClose={() => {}} />);
    const countOf = (name: string): number => {
      const row = [...container.querySelectorAll('.layer-row')].find(
        (r) => (r.querySelector('.layer-name') as HTMLInputElement).value === name,
      )!;
      return Number(row.querySelector('.layer-count')!.textContent);
    };
    for (const name of ['Site', 'Neighbour']) {
      const id = Object.values(m.layers).find((l) => l.name === name)!.id;
      const terrains = Object.values(m.terrains).filter((t) => t.layerId === id).length;
      expect(terrains).toBeGreaterThan(0);
      expect(countOf(name)).toBeGreaterThanOrEqual(terrains);
    }
  });
});
