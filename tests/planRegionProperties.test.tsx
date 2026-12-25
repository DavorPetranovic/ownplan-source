// @vitest-environment jsdom
/**
 * Plan region Properties (Dev Notes a56e7cd0): the cut height is required, so
 * emptying the field is refused and the field shows the stored value again
 * (it must not sit empty over a placeholder that is not the region's value);
 * a blur on an unchanged name writes nothing (no empty undo step).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { emptyModel, LEVEL_0_ID } from '../src/core/index';
import { PlanRegionProperties, PlanRegionNameInput } from '@ui/panels/PlanRegionProperties';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
beforeEach(() => {
  useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
});
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.getState().setPlanCut(false);
});

const drawRegion = (): string => {
  s().startDrawPlanRegion('polygon');
  s().closeDraw([[0, 0], [2000, 0], [2000, 2000], [0, 2000]]);
  return Object.keys(s().model.planRegions!)[0];
};

describe('PlanRegionProperties', () => {
  it('an emptied cut height is refused and the field shows the stored value again', () => {
    const id = drawRegion();
    s().updatePlanRegion(id, { cutHeight: 2600 });
    render(<PlanRegionProperties regionId={id} />);
    const cut = screen.getByTitle(/Cut height inside this region/) as HTMLInputElement;
    expect(cut.value).toBe('2600');
    fireEvent.change(cut, { target: { value: '' } });
    fireEvent.blur(cut);
    expect(s().model.planRegions![id].cutHeight).toBe(2600);
    expect((screen.getByTitle(/Cut height inside this region/) as HTMLInputElement).value).toBe('2600');
  });

  it('a blur on an unchanged name adds no undo step', () => {
    const id = drawRegion();
    const past = s().history.past.length;
    render(<PlanRegionNameInput regionId={id} />);
    const name = screen.getByDisplayValue(s().model.planRegions![id].name!) as HTMLInputElement;
    fireEvent.blur(name);
    expect(s().history.past.length).toBe(past);
  });
});
