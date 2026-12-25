import './ui/indexedDBStub'; // must load before @state/store
/**
 * Dev Note 9527f046 (2026-11-16): "Note should have layer and reno status.
 * Stair should have reno as well." A new note goes on the tools' layer and a
 * new stair takes the working renovation status; both are editable after.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { emptyModel, LEVEL_0_ID, type SceneModel, type TextAnno } from '@core/index';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const withLayer = (): SceneModel => {
  const m = emptyModel();
  m.layers.L1 = { ...Object.values(m.layers)[0], id: 'L1', name: 'Notes' };
  return m;
};
const placeNote = (text: string) => {
  s().startTextTool();
  s().setTextToolText(text);
  s().placeText([0, 0]);
  return (Object.values(s().model.annotations) as TextAnno[]).find((a) => a.text === text)!;
};

describe('a note sits on a layer and carries a renovation status', () => {
  it('a new note takes the layer and the status set on the tool card', () => {
    useStore.setState({ model: withLayer(), activeLevelId: LEVEL_0_ID });
    s().setToolDefaults('common', { layerId: 'L1' });
    s().setWorkingRenovationStatus('demolition');
    expect(placeNote('A')).toMatchObject({ layerId: 'L1', renovation: 'demolition' });
  });

  it('with no layer set a note stores none', () => {
    useStore.setState({ model: withLayer(), activeLevelId: LEVEL_0_ID });
    expect('layerId' in placeNote('A')).toBe(false);
  });

  it('its layer changes afterwards, and clears', () => {
    useStore.setState({ model: withLayer(), activeLevelId: LEVEL_0_ID });
    const id = placeNote('A').id;
    s().setDimensionLayer(id, 'L1');
    expect((s().model.annotations[id] as TextAnno).layerId).toBe('L1');
    s().setDimensionLayer(id, null);
    expect('layerId' in s().model.annotations[id]).toBe(false);
  });
});

describe('a stair carries a renovation status', () => {
  it('a new stair takes the working status; existing stores nothing', () => {
    useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
    const a = s().addStair({ position: [0, 0] });
    expect('renovation' in s().model.stairs![a]).toBe(false);
    s().setWorkingRenovationStatus('proposed');
    s().startStairTool();
    s().clickStairTool([0, 3000]);
    const b = s().clickStairTool([1000, 3000])!;
    expect(s().model.stairs![b].renovation).toBe('proposed');
  });

  it('its status and layer change afterwards', () => {
    useStore.setState({ model: withLayer(), activeLevelId: LEVEL_0_ID });
    const id = s().addStair({ position: [0, 0] });
    s().updateStair(id, { renovation: 'demolition', layerId: 'L1' });
    expect(s().model.stairs![id]).toMatchObject({ renovation: 'demolition', layerId: 'L1' });
    s().updateStair(id, { renovation: 'existing', layerId: undefined });
    expect('renovation' in s().model.stairs![id]).toBe(false);
    expect('layerId' in s().model.stairs![id]).toBe(false);
  });
});
