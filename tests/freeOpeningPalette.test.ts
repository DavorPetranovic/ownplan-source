// @vitest-environment jsdom
/**
 * Free doors and windows (v118): the palette's shared transform pills reach a
 * selected free opening. Move, Move a copy, Move copies, Rotate, Rotate a copy
 * and Mirror run on the selection like any other placed element.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createOpening, emptyModel, isFreeOpening, LEVEL_0_ID, type FreeOpening, type Id } from '../src/core/index';
import { useStore } from '../src/state/store';

const INITIAL_STATE = useStore.getState();
const S = () => useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

let id: Id = '';
beforeEach(() => {
  const m = emptyModel();
  id = createOpening(m, {
    free: { at: [1000, 0], angle: 0, thickness: 100 },
    levelId: LEVEL_0_ID,
    width: 900,
    kind: 'window',
    sillHeight: 900,
    headHeight: 2100,
  })!;
  useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
  S().selectOpening(id);
});

const frees = (): FreeOpening[] => Object.values(S().model.openings ?? {}).filter(isFreeOpening);
const at = (o: FreeOpening) => o.free.at.map((v) => Math.round(v));

describe('the transform pills on a free opening', () => {
  it('Move moves it', () => {
    S().startSelectionMove(undefined, false);
    S().setMoveBase([1000, 0]);
    S().moveCursor([3000, 500]);
    S().commitMove();
    expect(frees()).toHaveLength(1);
    expect(at(frees()[0])).toEqual([3000, 500]);
  });

  it('Move a copy leaves the original and places a copy', () => {
    S().startSelectionMove(undefined, true);
    S().setMoveBase([1000, 0]);
    S().moveCursor([1000, 2000]);
    S().commitMove();
    const all = frees().map(at).sort((a, b) => a[1] - b[1]);
    expect(all).toEqual([
      [1000, 0],
      [1000, 2000],
    ]);
  });

  it('Move copies keeps stamping until Esc', () => {
    S().startSelectionMove(undefined, true, true);
    S().setMoveBase([1000, 0]);
    S().moveCursor([2000, 0]);
    S().commitMove();
    expect(frees().length).toBeGreaterThanOrEqual(2);
  });

  it('Rotate turns it about the pivot, and a copy leaves the original', () => {
    S().startSelectionRotate(undefined, false);
    S().addRotatePoint([0, 0]);
    S().setRotateAngle(90);
    S().commitRotate();
    const o = frees()[0];
    expect(at(o)).toEqual([0, 1000]);
    expect(o.free.angle).toBeCloseTo(Math.PI / 2, 6);
    S().startSelectionRotate(undefined, true);
    S().addRotatePoint([0, 0]);
    S().setRotateAngle(90);
    S().commitRotate();
    expect(frees()).toHaveLength(2);
  });

  it('Mirror reflects it', () => {
    S().startSelectionMirror(undefined, false);
    S().addMirrorPoint([0, 0]);
    S().addMirrorPoint([0, 1000]);
    expect(at(frees()[0])).toEqual([-1000, 0]);
  });
});
