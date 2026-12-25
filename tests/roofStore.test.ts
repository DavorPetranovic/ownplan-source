// @vitest-environment jsdom
/**
 * Roof store actions (v83, stage 2): create on the active storey through
 * `commit` (undoable), patch, delete, storey delete and a Levels-window apply
 * moving a roof to the nearest storey below, the `?demo=roof` inserter, and
 * the `roof.create` agent tool.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { LEVEL_0_ID, resolveRoof } from '../src/core/index';
import type { Vec2 } from '../src/core/geometry/vec2';
import { registerCoreAgentTools } from '../src/agent/coreTools';
import { executeToolCall } from '../src/agent/tools';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const RECT: Vec2[] = [
  [0, 0],
  [8_000, 0],
  [8_000, 5_000],
  [0, 5_000],
];
const s = () => useStore.getState();

describe('roof actions', () => {
  it('createRoof puts the roof on the active storey and undo removes it', () => {
    const upper = s().addLevel('Upper', 3_000);
    s().setActiveLevel(upper);
    const id = s().createRoof({ footprint: RECT, baseOffset: 2_700 });
    expect(s().model.roofs![id]).toMatchObject({ levelId: upper, baseOffset: 2_700 });
    s().undo();
    expect(s().model.roofs?.[id]).toBeUndefined();
  });

  it('a new roof takes the working renovation status', () => {
    useStore.setState({ workingRenovationStatus: 'proposed' });
    const id = s().createRoof({ footprint: RECT });
    expect(s().model.roofs![id].renovation).toBe('proposed');
  });

  it('updateRoof patches and deleteRoof deletes', () => {
    const id = s().createRoof({ footprint: RECT });
    s().updateRoof(id, { overhang: 600, edges: [{ gable: true }] });
    expect(s().model.roofs![id]).toMatchObject({ overhang: 600, edges: [{ gable: true }] });
    s().deleteRoof(id);
    expect(s().model.roofs?.[id]).toBeUndefined();
  });

  it('deleting its storey moves the roof to the storey below', () => {
    const upper = s().addLevel('Upper', 3_000);
    const id = s().createRoof({ footprint: RECT, levelId: upper });
    s().deleteLevel(upper);
    const r = s().model.roofs![id];
    expect(r.levelId).not.toBe(upper);
    expect(s().model.levels[r.levelId!]).toBeDefined();
    expect(s().model.levels[r.levelId!].elevation).toBeLessThanOrEqual(3_000);
  });

  it('a Levels-window apply that drops its storey moves the roof too', () => {
    const upper = s().addLevel('Upper', 3_000);
    const id = s().createRoof({ footprint: RECT, levelId: upper });
    s().applyLevels(Object.values(s().model.levels).filter((l) => l.id !== upper));
    const r = s().model.roofs![id];
    expect(r.levelId).not.toBe(upper);
    expect(s().model.levels[r.levelId ?? LEVEL_0_ID]).toBeDefined();
  });

  it('insertRoofDemo adds six walls and a solved roof in one step', () => {
    const walls = Object.keys(s().model.walls).length;
    const id = s().insertRoofDemo();
    expect(Object.keys(s().model.walls).length).toBe(walls + 6);
    expect(resolveRoof(s().model, s().model.roofs![id]).status).toBe('solved');
  });
});

describe('roof.create agent tool', () => {
  registerCoreAgentTools();
  const call = (input: Record<string, unknown>) => executeToolCall({ id: 't1', tool: 'roof.create', input }, s());

  it('creates a solved roof with gable ends and reports its heights', () => {
    const r = call({ points: RECT, pitchDeg: 45, plateHeight: 2_700, overhang: 0, gableEdges: [1, 3] });
    expect(r.ok).toBe(true);
    const out = JSON.parse(r.output) as { id: string; solved: boolean; eaveZ: number; ridgeZ: number; planes: number };
    expect(out.solved).toBe(true);
    expect(out.planes).toBe(2); // a gable roof
    const plate = (s().model.levels[s().activeLevelId]?.elevation ?? 0) + 2_700;
    expect(out.eaveZ).toBeCloseTo(plate, 6);
    expect(out.ridgeZ).toBeCloseTo(plate + 2_500, 6);
    expect(s().model.roofs![out.id].edges).toEqual([{}, { gable: true }, {}, { gable: true }]);
  });

  it('reports an unsolved roof and rejects bad input', () => {
    // A splayed edge solves through the skeleton (v90); a self-crossing outline stays unsolved.
    expect(JSON.parse(call({ points: [[0, 0], [5_000, 0], [6_000, 4_000], [0, 4_000]] }).output)).toMatchObject({ solved: true });
    const r = call({ points: [[0, 0], [6_000, 0], [6_000, 4_000], [2_000, 4_000], [2_000, -2_000], [0, -2_000]] });
    expect(r.ok).toBe(true);
    expect(JSON.parse(r.output)).toMatchObject({ solved: false, reason: 'invalid-input' });
    expect(call({ points: [[0, 0], [1, 1]] }).ok).toBe(false);
  });
});

describe('roof.update and roof.delete agent tools', () => {
  registerCoreAgentTools();
  const call = (tool: string, input: Record<string, unknown>) => executeToolCall({ id: 't1', tool, input }, s());
  const create = () => {
    const out = JSON.parse(call('roof.create', { points: RECT, pitchDeg: 30, plateHeight: 2_700, overhang: 0 }).output) as { id: string };
    return out.id;
  };

  it('roof.update changes pitch, gables, overhang and name, and undo restores the roof', () => {
    const id = create();
    const r = call('roof.update', { id, pitchDeg: 45, gableEdges: [1, 3], overhang: 300, name: 'Main roof' });
    expect(r.ok).toBe(true);
    const out = JSON.parse(r.output) as { solved: boolean; planes: number };
    expect(out).toMatchObject({ solved: true, planes: 2 });
    const roof = s().model.roofs![id];
    expect(roof.pitch).toBeCloseTo(Math.PI / 4, 12);
    expect(roof).toMatchObject({ overhang: 300, name: 'Main roof', edges: [{}, { gable: true }, {}, { gable: true }] });
    call('roof.update', { id, gableEdges: [] });
    expect(s().model.roofs![id].edges).toBeUndefined();
    s().undo();
    s().undo();
    expect(s().model.roofs![id].pitch).toBeCloseTo(Math.PI / 6, 12);
  });

  it('roof.update with gableEdges keeps each edge pitch', () => {
    const id = create();
    const forty = (40 * Math.PI) / 180;
    s().updateRoof(id, { edges: [{ pitch: forty }, { gable: true }, {}, { gable: true }] });
    expect(call('roof.update', { id, gableEdges: [1, 3] }).ok).toBe(true);
    expect(s().model.roofs![id].edges).toEqual([{ pitch: forty }, { gable: true }, {}, { gable: true }]);
    expect(call('roof.update', { id, gableEdges: [] }).ok).toBe(true);
    expect(s().model.roofs![id].edges).toEqual([{ pitch: forty }]);
  });

  it('roof.update rejects an unknown roof, storey or material', () => {
    const id = create();
    expect(call('roof.update', { id: 'nope', pitchDeg: 30 }).ok).toBe(false);
    expect(call('roof.update', { id, levelId: 'gone' }).ok).toBe(false);
    expect(call('roof.update', { id, materialId: 'gone' }).ok).toBe(false);
    expect(call('roof.update', { id, pitchDeg: 95 }).ok).toBe(false);
  });

  it('roof.delete removes the roof and undo brings it back', () => {
    const id = create();
    expect(call('roof.delete', { id }).ok).toBe(true);
    expect(s().model.roofs?.[id]).toBeUndefined();
    expect(call('roof.delete', { id }).ok).toBe(false);
    s().undo();
    expect(s().model.roofs![id]).toBeDefined();
  });
});
