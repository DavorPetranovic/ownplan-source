/**
 * Layer, renovation and storey assignment over the kinds a box selection now
 * holds (2026-12-02 review of the box selection package): lathe solids,
 * imported models, stairs, beams and columns, rooms, roofs and railings in the
 * multi-selection take the layer, renovation status and storey the selection
 * is given (they were skipped silently). Copy and paste: tests/pasteKinds.test.ts.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  createPolygonProfile,
  createRailing,
  createRevolve,
  createRoof,
  createRoom,
  createStair,
  createStructuralMember,
  createWall,
  emptyModel,
  entitiesInRect,
  LEVEL_0_ID,
  type Id,
  type SceneModel,
} from '@core/index';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const revolveAt = (m: SceneModel, x: number): Id => {
  const pid = createPolygonProfile(m, [[x + 100, -200], [x + 400, -200], [x + 400, 200], [x + 100, 200]], 'section');
  return createRevolve(m, [{ profileId: pid }], { axisOrigin: [x, 0], axisDir: [0, 1], levelId: LEVEL_0_ID });
};

interface Placed {
  m: SceneModel;
  wall: Id;
  stair: Id;
  column: Id;
  beam: Id;
  room: Id;
  roof: Id;
  rail: Id;
  revolve: Id;
  imported: Id;
}

const placed = (): Placed => {
  const m = emptyModel();
  m.layers.L = { id: 'L', name: 'L' };
  const wall = createWall(m, [[0, 0], [6000, 0]], 'South', { levelId: LEVEL_0_ID });
  const stair = createStair(m, { position: [1000, 1000], rotation: 0, levelId: LEVEL_0_ID });
  const column = createStructuralMember(m, { kind: 'column', position: [5000, 3000], levelId: LEVEL_0_ID });
  const beam = createStructuralMember(m, { kind: 'beam', start: [4000, 4000], end: [5500, 4500], startZ: 2400, endZ: 2600, levelId: LEVEL_0_ID });
  const room = createRoom(m, { boundary: [[100, 100], [3000, 100], [3000, 2500], [100, 2500]], levelId: LEVEL_0_ID });
  const roof = createRoof(m, { footprint: [[0, 0], [6000, 0], [6000, 5000], [0, 5000]], levelId: LEVEL_0_ID });
  const rail = createRailing(m, { path: [[3500, 1000], [4500, 1000], [4500, 2000]], levelId: LEVEL_0_ID });
  const revolve = revolveAt(m, 8000);
  m.importedModelDefs.def = { id: 'def', fileName: 'box.glb', format: 'glb', parts: [], textures: [], rev: 'r1' };
  m.importedModels.im = { id: 'im', name: 'Box', defId: 'def', position: [9000, 3000], rotation: 0, levelId: LEVEL_0_ID };
  return { m, wall, stair, column, beam, room, roof, rail, revolve, imported: 'im' };
};

/** Every placed record of a `Placed`, by label. */
const records = (m: SceneModel, p: Placed) => ({
  stair: m.stairs![p.stair],
  column: m.structuralMembers![p.column],
  beam: m.structuralMembers![p.beam],
  room: m.rooms![p.room],
  roof: m.roofs![p.roof],
  rail: m.railings![p.rail],
  revolve: m.revolves[p.revolve],
  imported: m.importedModels[p.imported],
  wall: m.walls[p.wall],
});

/** The house held as a marquee multi-selection (every kind as a multi ref). */
const holdAll = (p: Placed) => {
  useStore.setState({
    model: p.m,
    activeLevelId: LEVEL_0_ID,
    hiddenLayerIds: {},
    multiSelection: [
      { kind: 'wall', id: p.wall },
      { kind: 'stair', id: p.stair },
      { kind: 'structural', id: p.column },
      { kind: 'structural', id: p.beam },
      { kind: 'room', id: p.room },
      { kind: 'roof', id: p.roof },
      { kind: 'railing', id: p.rail },
      { kind: 'revolve', id: p.revolve },
      { kind: 'importedModel', id: p.imported },
    ],
  });
};

describe('layer, renovation and storey reach every kind in the multi-selection', () => {
  it('two lathe solids picked with Shift take the layer and the renovation status', () => {
    const m = emptyModel();
    m.layers.L = { id: 'L', name: 'L' };
    const a = revolveAt(m, 0);
    const b = revolveAt(m, 3000);
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    s().selectRevolve(a);
    s().toggleInSelection({ kind: 'revolve', id: b });
    expect(s().multiSelection.map((r) => r.id).sort()).toEqual([a, b].sort());
    s().assignLayerToSelection('L');
    s().assignSelectionRenovation('demolition');
    for (const id of [a, b]) {
      expect(s().model.revolves[id].layerId, id).toBe('L');
      expect(s().model.revolves[id].renovation, id).toBe('demolition');
    }
    s().setSelectionAllLevels(true);
    for (const id of [a, b]) expect(s().model.revolves[id].allLevels, id).toBe(true);
  });

  it('a box over a stair and a wall changes both', () => {
    const m = emptyModel();
    m.layers.L = { id: 'L', name: 'L' };
    const wall = createWall(m, [[0, 0], [6000, 0]], 'South', { levelId: LEVEL_0_ID });
    const stair = createStair(m, { position: [1000, 1000], rotation: 0, levelId: LEVEL_0_ID });
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
    s().selectEntities(entitiesInRect(m, [-10_000, -10_000], [20_000, 20_000], 'window', null, LEVEL_0_ID), false);
    expect(s().multiSelection.map((r) => r.kind).sort()).toEqual(['stair', 'wall']);
    s().assignLayerToSelection('L');
    s().assignSelectionRenovation('demolition');
    expect(s().model.walls[wall].layerId).toBe('L');
    expect(s().model.stairs![stair].layerId).toBe('L');
    expect(s().model.walls[wall].renovation).toBe('demolition');
    expect(s().model.stairs![stair].renovation).toBe('demolition');
  });

  it('stairs, beams, columns, rooms, roofs, railings, lathe solids and imported models take layer, status and storey', () => {
    const p = placed();
    holdAll(p);
    s().assignLayerToSelection('L');
    s().assignSelectionRenovation('proposed');
    const up = s().addLevel('First', 3000);
    s().assignSelectionLevel(up);
    for (const [label, r] of Object.entries(records(s().model, p))) {
      expect(r.layerId, `${label} layer`).toBe('L');
      expect(r.renovation, `${label} status`).toBe('proposed');
      expect(r.levelId, `${label} storey`).toBe(up);
    }
    // A layer cleared from the selection clears every one.
    s().assignLayerToSelection(null);
    for (const [label, r] of Object.entries(records(s().model, p))) expect(r.layerId, label).toBeUndefined();
  });

  it('the per-kind storey and layer fields reach only that kind', () => {
    const p = placed();
    holdAll(p);
    const up = s().addLevel('First', 3000);
    s().assignSelectionLevel(up, 'stair');
    s().assignSelectionLayer('L', 'roof');
    const r = records(s().model, p);
    expect(r.stair.levelId).toBe(up);
    expect(r.wall.levelId).toBe(LEVEL_0_ID);
    expect(r.roof.layerId).toBe('L');
    expect(r.stair.layerId).toBeUndefined();
  });

  it('storey reach (span, all storeys) leaves the kinds that carry no reach alone', () => {
    const p = placed();
    holdAll(p);
    s().setSelectionAllLevels(true);
    const r = records(s().model, p);
    expect(r.wall.allLevels).toBe(true);
    expect(r.revolve.allLevels).toBe(true);
    expect(r.imported.allLevels).toBe(true);
    for (const k of ['stair', 'column', 'beam', 'room', 'roof', 'rail'] as const)
      expect((r[k] as { allLevels?: boolean }).allLevels, k).toBeUndefined();
  });
});
