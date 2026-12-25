// @vitest-environment jsdom
/**
 * Lamps as elements (v126): the Lamp tool, the pick under the cursor, move /
 * rotate / mirror / copy / paste / undo, the panel, the plan symbol, the
 * schedule, the load, and the light a lamp gives.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import {
  LEVEL_0_ID,
  emptyModel,
  lampAim,
  lampBody,
  lampCandela,
  lampColor,
  lampHit,
  lampSymbol,
  lampZ,
  normalizeLamps,
  pickCandidatesAt,
  transformSelection,
  type Lamp,
  type SceneModel,
} from '@core/index';
import { definitionTableData } from '@core/schedule/builder';
import { useStore } from '@state/store';
import { toolDefaultsFromSaved } from '@state/slices/toolDefaults';
import { ToolProperties, activeCreateTool } from '@ui/panels/ToolProperties';
import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { getCommand } from '@ui/commands';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const lamp = (p: Partial<Lamp> = {}): Lamp => ({ id: 'l1', kind: 'point', position: [1000, 2000], height: 2100, output: 800, temperature: 2700, levelId: LEVEL_0_ID, ...p });
const withLamps = (...list: Lamp[]): SceneModel => {
  const m = emptyModel();
  m.lamps = Object.fromEntries(list.map((l) => [l.id, l]));
  return m;
};
const load = (m: SceneModel, patch: object = {}) => useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, ...patch });
const select = (id: string) => useStore.setState({ selection: { kind: 'lamp', id } });
const lamps = () => Object.values(s().model.lamps ?? {});
const commitNum = (label: string, value: string) => {
  const el = screen.getByLabelText(label);
  fireEvent.change(el, { target: { value } });
  fireEvent.blur(el);
};
const moveBy = (dx: number, dy: number, copy = false) => {
  s().startSelectionMove(undefined, copy);
  s().setMoveBase([0, 0]);
  s().setMoveDelta('x', dx);
  s().setMoveDelta('y', dy);
  s().commitMove();
};

describe('the Lamp tool', () => {
  it('places one lamp per click with the tool values, and stays on', () => {
    load(emptyModel(), { workingRenovationStatus: 'proposed' });
    s().setToolDefaults('lamp', { kind: 'spot', height: 2500, output: 600, tilt: 0.3 });
    act(() => getCommand('model.lamp')!.run(s()));
    s().clickLampTool([100, 200]);
    s().clickLampTool([5000, 200]);
    expect(s().lampTool).not.toBeNull();
    expect(lamps()[0]).toMatchObject({ kind: 'spot', position: [100, 200], height: 2500, output: 600, tilt: 0.3, renovation: 'proposed', levelId: LEVEL_0_ID });
    expect(lamps()[0].length).toBeUndefined();
    s().undo();
    expect(lamps()).toHaveLength(1);
    act(() => getCommand('model.lamp')!.run(s()));
    expect(s().lampTool).toBeNull();
  });

  it('places a lamp on its storey or below it', () => {
    load(emptyModel());
    for (const height of [0, -400]) {
      s().setToolDefaults('lamp', { height });
      expect(s().toolDefaults.lamp.height).toBe(height);
    }
    s().setToolDefaults('lamp', { output: 0 });
    expect(s().toolDefaults.lamp.output).toBeGreaterThan(0);
    act(() => getCommand('model.lamp')!.run(s()));
    s().clickLampTool([100, 200]);
    expect(lamps()[0].height).toBe(-400);
  });

  it('gives way to another tool and ends the one before it', () => {
    load(emptyModel());
    act(() => getCommand('model.plant')!.run(s()));
    act(() => getCommand('model.lamp')!.run(s()));
    expect(s().plantTool).toBeNull();
    expect(activeCreateTool(s())).toBe('lamp');
    act(() => getCommand('model.column')!.run(s()));
    expect(s().lampTool).toBeNull();
  });

  it('its card shows only the rows its kind reads, Layer and Renovation last', () => {
    load(emptyModel());
    act(() => s().startLampTool());
    render(<ToolProperties />);
    expect(screen.queryByLabelText('Spot angle')).toBeNull();
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'line' } });
    commitNum('Length', '2400');
    expect(s().toolDefaults.lamp).toMatchObject({ kind: 'line', length: 2400 });
    const card = screen.getByLabelText('New lamp');
    const labels = [...card.querySelectorAll('.settings-field')].map((c) => c.firstElementChild?.textContent);
    expect(labels.slice(-2)).toEqual(['Layer', 'Renovation']);
  });

  it('a saved tool value that does not read is the default', () => {
    const read = toolDefaultsFromSaved({ lamp: { kind: 'laser', output: -4, temperature: 4000 } }, emptyModel());
    expect(read.lamp).toMatchObject({ kind: 'point', output: 800, temperature: 4000 });
  });
});

describe('a placed lamp', () => {
  it('picks anywhere on its symbol, a line along its length', () => {
    expect(lampHit(lamp(), [1100, 2000], 10)).toBe(0);
    expect(lampHit(lamp(), [1300, 2000], 10)).toBeNull();
    expect(lampHit(lamp({ kind: 'line', length: 2000, rotation: Math.PI / 2 }), [1000, 2900], 10)).toBe(0);
    expect(pickCandidatesAt(withLamps(lamp()), [1000, 2000], 20, null, null, LEVEL_0_ID)[0].candidate).toEqual({ kind: 'lamp', id: 'l1' });
  });

  it('moves, copies, pastes and deletes as its siblings do', () => {
    load(withLamps(lamp()));
    select('l1');
    moveBy(500, 0);
    expect(s().model.lamps!.l1).toEqual(lamp({ position: [1500, 2000] }));
    s().undo();
    select('l1');
    moveBy(3000, 0, true);
    expect(lamps().map((l) => l.position[0]).sort()).toEqual([1000, 4000]);
    s().clearSelection();
    select('l1');
    s().copySelection();
    s().pasteClipboard();
    expect(lamps()).toHaveLength(3);
    s().clearSelection();
    select('l1');
    s().deleteSelection();
    expect(s().model.lamps!.l1).toBeUndefined();
    expect(s().selection).toBeNull();
  });

  it('Rotate and Mirror turn the way a spot points and the run of a line', () => {
    const m = withLamps(lamp({ kind: 'spot', tilt: 0.5, rotation: Math.PI / 6, position: [1000, 0] }), lamp({ id: 'l2', position: [1000, 0] }));
    const refs = { ...s().currentSelectionRefs(), lampIds: ['l1', 'l2'] };
    transformSelection(m, refs, { kind: 'mirror', a: [0, 0], b: [0, 1000] });
    expect(m.lamps!.l1.position[0]).toBeCloseTo(-1000);
    expect(Math.cos(m.lamps!.l1.rotation!)).toBeCloseTo(Math.cos(Math.PI - Math.PI / 6));
    expect(Math.sin(m.lamps!.l1.rotation!)).toBeCloseTo(0.5);
    // A point lamp has no way to turn.
    expect(m.lamps!.l2.rotation).toBeUndefined();
  });

  it('a deleted storey hands it to the one below', () => {
    const m = withLamps(lamp({ levelId: 'up' }));
    m.levels.up = { id: 'up', name: 'First', elevation: 3000 };
    expect(lampZ(m, m.lamps!.l1)).toBe(5100);
    load(m);
    s().deleteLevel('up');
    expect(s().model.lamps!.l1.levelId).toBe(LEVEL_0_ID);
  });

  it('Properties switches it off and on and changes its kind', () => {
    load(withLamps(lamp()));
    select('l1');
    render(<SelectionSettingsPanel />);
    fireEvent.click(screen.getByLabelText('On'));
    expect(s().model.lamps!.l1.off).toBe(true);
    fireEvent.click(screen.getByLabelText('On'));
    expect(s().model.lamps!.l1).toEqual(lamp());
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'spot' } });
    commitNum('Spot angle', '40');
    commitNum('Output', '0');
    expect(s().model.lamps!.l1).toMatchObject({ kind: 'spot', output: 800 });
    expect(s().model.lamps!.l1.angle).toBeCloseTo((40 * Math.PI) / 180);
    const labels = [...screen.getByLabelText('Lamp').querySelectorAll('.settings-field')].map((c) => c.firstElementChild?.textContent);
    expect(labels.slice(-2)).toEqual(['Layer', 'Renovation']);
  });

  it('counts in a schedule', () => {
    const m = withLamps(lamp({ mark: 'L2' }), lamp({ id: 'l2', mark: 'L1', kind: 'line', length: 2000, output: 1500 }));
    const t = definitionTableData(m, { sources: ['lamp'], match: 'all', conditions: [], columns: ['mark', 'name', 'type', 'length', 'output', 'temperature'] }, 'Lamps');
    expect(t.rows).toEqual([
      ['L1', 'Line lamp', 'Line', '2000', '1500', '2700'],
      ['L2', 'Point lamp', 'Point', '', '800', '2700'],
    ]);
  });

  it('draws a symbol per kind, with a line the way a tilted spot aims', () => {
    expect(lampSymbol(lamp()).strokes).toHaveLength(3);
    expect(lampSymbol(lamp({ kind: 'spot' })).strokes).toHaveLength(2);
    const aim = lampSymbol(lamp({ kind: 'spot', tilt: 0.6, rotation: Math.PI / 2 })).strokes[2].points;
    expect(aim[1][0]).toBeCloseTo(1000);
    expect(aim[1][1]).toBeGreaterThan(aim[0][1]);
  });

  it('has a closed body with its faces outwards', () => {
    for (const kind of ['point', 'spot', 'line'] as const) {
      const { positions: p, indices } = lampBody(lamp({ kind, tilt: 0.7, rotation: 1 }), 2000);
      let volume = 0;
      const at = (i: number): [number, number, number] => [p[i * 3] - 1000, p[i * 3 + 1] - 2000, p[i * 3 + 2] - 2000];
      for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = [at(indices[i]), at(indices[i + 1]), at(indices[i + 2])];
        volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
      }
      expect(volume, kind).toBeGreaterThan(1e5);
    }
  });
});

describe('the load', () => {
  it('keeps a good lamp as it is, mends a bad value and drops a lamp with no place', () => {
    const levels = emptyModel().levels;
    const good = lamp({ kind: 'spot', angle: 1, tilt: 0.2, off: true });
    expect(normalizeLamps({ l1: good }, levels)).toEqual({ l1: good });
    const read = normalizeLamps({ a: { position: [1, 2], kind: 'x', output: -1, temperature: 'hot', length: 0, levelId: 'gone' }, b: { kind: 'point' }, c: null }, levels);
    expect(read).toEqual({ a: { id: 'a', position: [1, 2], kind: 'point', height: 2100, output: 800, temperature: 2700 } });
  });
});

describe('the light of a lamp', () => {
  it('is warmer at a lower temperature, at the same strength', () => {
    const warm = lampColor(2700);
    const cool = lampColor(6500);
    expect(warm[0] / warm[2]).toBeGreaterThan(1.8);
    expect(cool[2]).toBeGreaterThan(cool[0]);
    for (const c of [warm, cool]) expect(0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]).toBeCloseTo(1);
  });

  it('a spot gathers its output in its beam', () => {
    expect(lampCandela(lamp({ output: 4 * Math.PI }))).toBeCloseTo(1);
    const narrow = lampCandela(lamp({ kind: 'spot', angle: 0.5 }));
    expect(narrow).toBeGreaterThan(lampCandela(lamp({ kind: 'spot', angle: 1 })) * 3);
    expect(narrow).toBeGreaterThan(lampCandela(lamp()) * 20);
  });

  it('a spot aims down, across and up with its tilt', () => {
    expect(lampAim({})).toEqual([0, 0, -1]);
    expect(lampAim({ tilt: Math.PI / 2 })[0]).toBeCloseTo(1);
    expect(lampAim({ tilt: Math.PI })[2]).toBeCloseTo(1);
  });
});
