// @vitest-environment jsdom
/**
 * G34 palettes: the sweep palette's Edit path / Edit profile / Delete, the
 * Offset controls (Enter applies, Escape cancels) and the region combine
 * buttons arming the pick.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useStore } from '@state/store';
import { createFilledRegion, createOpenPathProfile, createSweep, emptyModel } from '@core/index';
import { renderPalette } from '@ui/selection/palettes';
import { handleGlobalKey } from '@ui/globalKeys';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

const Palette = () => {
  const palette = useStore((st) => st.palette);
  return <>{palette ? renderPalette(palette) : null}</>;
};

const setup = () => {
  const m = emptyModel();
  const fr = createFilledRegion(m, [[5000, 5000], [5300, 5000], [5300, 5300], [5000, 5300]], 'Section');
  const rail = createOpenPathProfile(m, [[0, 0], [1000, 0], [1000, 1000]], 'Rail');
  const id = createSweep(m, m.filledRegions[fr].outerProfileId, rail);
  useStore.setState({ model: m });
  return { id, fr, rail };
};

describe('sweep palette', () => {
  it('Edit path opens the rail, Edit profile the section owner, Delete removes the sweep', () => {
    const { id, fr, rail } = setup();
    act(() => s().openPalette({ kind: 'sweep', id }, 10, 10));
    render(<Palette />);
    fireEvent.click(screen.getByLabelText('Edit path'));
    expect(s().palette?.target).toEqual({ kind: 'openPath', id: rail });
    act(() => s().openPalette({ kind: 'sweep', id }, 10, 10));
    fireEvent.click(screen.getByLabelText('Edit profile'));
    expect(s().palette?.target).toEqual({ kind: 'filledRegion', id: fr });
    act(() => s().openPalette({ kind: 'sweep', id }, 10, 10));
    fireEvent.click(screen.getByLabelText('Delete sweep'));
    expect(s().model.sweeps[id]).toBeUndefined();
  });

  it('Move carries the rail edges', () => {
    const { id, rail } = setup();
    act(() => s().openPalette({ kind: 'sweep', id }, 10, 10));
    render(<Palette />);
    fireEvent.click(screen.getByLabelText('Move'));
    const t = s().move?.target;
    expect(t?.kind).toBe('selection');
    if (t?.kind === 'selection') expect(t.refs.edgeIds).toEqual(s().model.profiles[rail].edgeIds);
  });
});

describe('Offset controls', () => {
  it('typed distance + Enter applies; Escape cancels', () => {
    const { rail } = setup();
    act(() => s().openPalette({ kind: 'openPath', id: rail }, 10, 10));
    render(<Palette />);
    fireEvent.click(screen.getByLabelText('Offset'));
    expect(s().offset?.target).toEqual({ kind: 'openPath', id: rail });
    const field = screen.getByLabelText('Offset distance');
    fireEvent.change(field, { target: { value: '300' } });
    const before = Object.keys(s().model.profiles).length;
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(s().offset).toBeNull();
    expect(s().lastOffsetDistance).toBe(300);
    expect(Object.keys(s().model.profiles).length).toBe(before + 1);

    act(() => s().startOffset({ kind: 'openPath', id: rail }));
    act(() => handleGlobalKey(s(), new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(s().offset).toBeNull();
  });

  it('the preview follows the typed distance before Enter', () => {
    const { rail } = setup();
    act(() => s().openPalette({ kind: 'openPath', id: rail }, 10, 10));
    render(<Palette />);
    fireEvent.click(screen.getByLabelText('Offset'));
    const before = Object.keys(s().model.profiles).length;
    fireEvent.change(screen.getByLabelText('Offset distance'), { target: { value: '500' } });
    expect(s().offset?.distance).toBe(500);
    expect(Object.keys(s().model.profiles).length).toBe(before);
    fireEvent.change(screen.getByLabelText('Offset distance'), { target: { value: '' } });
    expect(s().offset?.distance).toBe(500);
  });

  it('a fill palette arms Union with the fill as the kept region', () => {
    const { fr } = setup();
    act(() => s().openPalette({ kind: 'filledRegion', id: fr }, 10, 10));
    render(<Palette />);
    fireEvent.click(screen.getByLabelText('Union'));
    expect(s().regionCombine).toEqual({ op: 'union', kind: 'filledRegion', firstId: fr });
    expect(s().palette).toBeNull();
  });
});
