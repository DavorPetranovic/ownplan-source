// @vitest-environment jsdom
/**
 * Roof stage 7 in the palette: the folded Edge pitch rows (v98).
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useStore } from '@state/store';
import { emptyModel, LEVEL_0_ID, resolveRoof } from '@core/index';
import { RoofProperties } from '@ui/panels/RoofProperties';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const place = (): string => {
  useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
  s().startRoofTool();
  s().clickRoofTool([0, 0]);
  return s().clickRoofTool([8000, 5000])!;
};

describe('Edge pitch rows', () => {
  it('one row per pitched edge; a typed pitch is one undo step and solves with the skeleton', () => {
    const id = place();
    render(<RoofProperties roofId={id} />);
    expect(screen.getByText('Roof pitch')).toBeTruthy();
    const row = screen.getByLabelText('Edge 1') as HTMLInputElement;
    expect(row.value).toBe('');
    const before = s().history.past.length;
    fireEvent.change(row, { target: { value: '40' } });
    fireEvent.keyDown(row, { key: 'Enter' });
    fireEvent.blur(row);
    expect(s().history.past.length).toBe(before + 1);
    const r = s().model.roofs![id];
    expect(r.edges?.[0]?.pitch).toBeCloseTo((40 * Math.PI) / 180, 9);
    const solved = resolveRoof(s().model, r);
    expect(solved).toMatchObject({ status: 'solved', solver: 'roof-skeleton-2d@1' });
    expect(screen.getByText('1 set')).toBeTruthy();
  });

  it('clearing the field returns the edge to the roof pitch', () => {
    const id = place();
    s().updateRoof(id, { edges: [{ pitch: (40 * Math.PI) / 180 }] });
    render(<RoofProperties roofId={id} />);
    const row = screen.getByLabelText('Edge 1') as HTMLInputElement;
    fireEvent.change(row, { target: { value: '' } });
    fireEvent.keyDown(row, { key: 'Enter' });
    fireEvent.blur(row);
    expect(s().model.roofs![id].edges).toBeUndefined();
    expect(resolveRoof(s().model, s().model.roofs![id])).toMatchObject({ status: 'solved', solver: 'rect-envelope@1' });
  });

  it('a value out of range keeps the stored edge pitch and records no undo step', () => {
    const id = place();
    const forty = (40 * Math.PI) / 180;
    s().updateRoof(id, { edges: [{ pitch: forty }] });
    render(<RoofProperties roofId={id} />);
    for (const typed of ['85', '0', '-5']) {
      const row = screen.getByLabelText('Edge 1') as HTMLInputElement;
      const before = s().history.past.length;
      fireEvent.change(row, { target: { value: typed } });
      fireEvent.keyDown(row, { key: 'Enter' });
      fireEvent.blur(row);
      expect(s().history.past.length).toBe(before);
      expect(s().model.roofs![id].edges?.[0]?.pitch).toBeCloseTo(forty, 12);
    }
  });

  it('the main Pitch tooltip names the edge pitch override', () => {
    const id = place();
    render(<RoofProperties roofId={id} />);
    expect(screen.getByTitle('Slope of every pitched plane without its own edge pitch')).toBeTruthy();
  });

  it('gable edges have no row', () => {
    const id = place();
    s().updateRoof(id, { edges: [{}, { gable: true }, {}, { gable: true }] });
    render(<RoofProperties roofId={id} />);
    expect(screen.queryByLabelText('Edge 2')).toBeNull();
    expect(screen.getByLabelText('Edge 3')).toBeTruthy();
  });
});
