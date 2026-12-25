// @vitest-environment jsdom
/**
 * Plan region outline tools (Dev Notes 8f8b36ca): picked by an edge the
 * palette offers Push/pull and Add node, picked by a corner Move and Delete
 * node, the set the other outline editors offer.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { emptyModel, LEVEL_0_ID, pickCandidatesAt } from '@core/index';
import { pushedOutlineEdge } from '@state/slices/planRegions';
import { PlanRegionActions } from '@ui/palette/PlanRegionActions';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const outline = () => s().model.planRegions!.r1.outline.map((p) => [Math.round(p[0]), Math.round(p[1])]);

beforeEach(() => {
  const model = emptyModel();
  model.planRegions = {
    r1: { id: 'r1', levelId: LEVEL_0_ID, outline: [[0, 0], [2000, 0], [2000, 2000], [0, 2000]], cutHeight: 2100, name: 'Mezzanine' },
  };
  useStore.setState({ model, activeLevelId: LEVEL_0_ID, selectedPlanRegionId: 'r1' });
});
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('terrain boundary vertex', () => {
  it('deletes one vertex in one undo step and keeps a triangle', () => {
    const model = emptyModel();
    model.terrains.t = { id: 't', name: 'Site', boundary: [[0, 0, 0], [9000, 0, 0], [9000, 6000, 0], [0, 6000, 0]], points: {}, contours: {}, regions: {} };
    useStore.setState({ model });
    const past = s().history.past.length;
    expect(s().deleteBoundaryVertex('t', 1)).toBe(true);
    expect(s().model.terrains.t.boundary.map((p) => [p[0], p[1]])).toEqual([[0, 0], [9000, 6000], [0, 6000]]);
    expect(s().history.past.length).toBe(past + 1);
    expect(s().deleteBoundaryVertex('t', 0)).toBe(false);
    expect(s().model.terrains.t.boundary.length).toBe(3);
  });
});

describe('plan region outline tools', () => {
  it('pushedOutlineEdge slides the edge corners along their neighbours', () => {
    // Edge 0 runs along +X; its left normal is +Y.
    expect(pushedOutlineEdge([[0, 0], [2000, 0], [2000, 2000], [0, 2000]], 0, 500)).toEqual([
      [0, 500],
      [2000, 500],
      [2000, 2000],
      [0, 2000],
    ]);
    expect(pushedOutlineEdge([[0, 0], [2000, 0], [2000, 2000]], 5, 100)).toBeNull();
  });

  it('a pick on the outline names the edge, and the corner when on one', () => {
    const at = (p: [number, number]) =>
      pickCandidatesAt(s().model, p, 50, null, null, LEVEL_0_ID).find((c) => c.candidate.kind === 'planRegion')
        ?.candidate;
    expect(at([1000, 10])).toMatchObject({ kind: 'planRegion', id: 'r1', edge: 0 });
    expect(at([1000, 10])).not.toHaveProperty('vertex');
    expect(at([2010, 10])).toMatchObject({ kind: 'planRegion', id: 'r1', vertex: 1 });
  });

  it('an edge offers Push/pull and Add node', () => {
    render(<PlanRegionActions regionId="r1" edge={0} />);
    expect(screen.queryByRole('button', { name: 'Move' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add node' }));
    expect(outline()).toEqual([[0, 0], [1000, 0], [2000, 0], [2000, 2000], [0, 2000]]);

    fireEvent.click(screen.getByRole('button', { name: 'Push/pull' }));
    expect(s().pushpull?.target).toEqual({ kind: 'planRegion', id: 'r1', segIndex: 0 });
    s().setPushPullDistance(300);
    const past = s().history.past.length;
    s().commitPushPull();
    expect(s().pushpull).toBeNull();
    expect(outline()).toEqual([[0, 300], [1000, 300], [2000, 0], [2000, 2000], [0, 2000]]);
    expect(s().history.past.length).toBe(past + 1);
  });

  it('a corner offers Move and Delete node; a triangle keeps its corners', () => {
    const { unmount } = render(<PlanRegionActions regionId="r1" vertex={2} />);
    expect(screen.queryByRole('button', { name: 'Push/pull' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    expect(s().move?.target).toEqual({ kind: 'planRegionVertex', id: 'r1', index: 2 });
    s().setMoveBase([2000, 2000]);
    s().setMoveDelta('x', 500);
    s().setMoveDelta('y', 250);
    s().commitMove();
    expect(outline()[2]).toEqual([2500, 2250]);
    unmount();

    render(<PlanRegionActions regionId="r1" vertex={2} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete node' }));
    expect(outline()).toEqual([[0, 0], [2000, 0], [0, 2000]]);
    cleanup();
    render(<PlanRegionActions regionId="r1" vertex={0} />);
    expect(screen.getByRole('button', { name: 'Delete node' })).toBeDisabled();
  });
});
