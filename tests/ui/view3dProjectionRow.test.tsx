// @vitest-environment jsdom
/**
 * A 3D view's Navigator options (G22): it prints on sheets, so it shows a
 * Scale row and a Projection row (Perspective or Parallel) that sets how it
 * prints; a plan view has no Projection row.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { emptyModel, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import { ViewOptionsBlock, type PickOption } from '@ui/navigator/ViewOptionsBlock';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const setup = () => {
  const m: SceneModel = emptyModel();
  m.views.v1 = { id: 'v1', name: 'Ground', kind: 'plan', levelId: 'level-0', scale: 100 };
  m.views.v3 = { id: 'v3', name: 'Axo', kind: '3d', scale: 100 };
  useStore.setState({ model: m, history: { past: [], future: [] } });
};

const block = (viewId: string, openPicker = vi.fn()) =>
  render(<ViewOptionsBlock host={s().model} viewId={viewId} pad={0} marks={[]} openCell={null} openPicker={openPicker} />);

const labels = (c: HTMLElement) => [...c.querySelectorAll('.dn-sl')].map((l) => l.textContent);

const cellOf = (container: HTMLElement, label: string): HTMLElement => {
  const row = [...container.querySelectorAll('.dn-srow')].find((r) => r.querySelector('.dn-sl')?.textContent === label);
  return row!.querySelector('.dn-vc') as HTMLElement;
};

describe('3D view Projection row', () => {
  it('a 3D view shows Scale and Projection; a plan view no Projection', () => {
    setup();
    const { container } = block('v3');
    expect(labels(container)).toEqual(expect.arrayContaining(['Scale', 'Projection']));
    expect(cellOf(container, 'Projection').textContent).toContain('Perspective');
    cleanup();
    const plan = block('v1');
    expect(labels(plan.container)).not.toContain('Projection');
  });

  it('picking Parallel prints the view as an axonometric, Perspective clears it', () => {
    setup();
    let onPick: ((value: string) => void) | null = null;
    let options: PickOption[] = [];
    const openPicker = vi.fn((_el: Element, _key: string, opts: PickOption[], pick: (value: string) => void) => {
      options = opts;
      onPick = pick;
    });
    const { container } = block('v3', openPicker);
    fireEvent.click(cellOf(container, 'Projection'));
    expect(options.map((o) => o.label)).toEqual(['Perspective', 'Parallel']);
    onPick!('parallel');
    expect(s().model.views.v3.projection3d).toBe('parallel');
    onPick!('perspective');
    expect(s().model.views.v3.projection3d).toBeUndefined();
  });
});
