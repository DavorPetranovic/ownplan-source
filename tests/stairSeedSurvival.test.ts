// @vitest-environment jsdom
/**
 * The owner's requirement: a stair stays EDITABLE. Its seed (`builder` +
 * `params`) and a cured blob beside it survive every edit path in the store,
 * and the common-field edit (`updateStair`) cannot reach the seed at all.
 * That includes the Stair tool (it holds a seed and places it whole), Move and
 * the stair's own selection slot.
 *
 * The stair under test is builder 'basic' with a planted `cured` envelope (v78
 * reserves it, nothing reads or writes it) and an extra params key a newer
 * build might have written (`note`).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  createStair,
  emptyModel,
  resolveStair,
  setStairParams,
  type Stair,
  type StairBuilder,
  type StairCured,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { _registerStairBuilderForTests } from '../src/core/stairs/registry';
import { renameTarget } from '@ui/navigator/navActions';
import { BASIC_KEYS, freshBasic, fullBasic } from './helpers/basicParams';

/** A second builder for the tool-seed test: a square of side `radius`. */
const twinBuilder: StairBuilder<{ radius: number }> = {
  id: 'test-twin',
  label: 'Test twin',
  rev: 1,
  defaults: () => ({ radius: 900 }),
  parse(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const radius = (raw as { radius?: unknown }).radius;
    if (radius === undefined) return { radius: 900 };
    return typeof radius === 'number' ? { radius } : null;
  },
  valid: (p) => p.radius > 0,
  summary: (p) => `twin ${p.radius}`,
  resolve(p) {
    const ring: Vec2[] = [[0, 0], [p.radius, 0], [p.radius, p.radius], [0, p.radius]];
    return {
      plan: { outlines: [ring], treads: [], arrow: [], footprint: [ring] },
      body: () => [],
      breakAt: () => null,
      metrics: { risers: 0, rise: 0, riserHeight: 0, runLength: p.radius },
    };
  },
};

const CURED: StairCured = { format: 1, origin: 'edited', seedRev: 'abc123', geometry: { rings: [[[0, 0], [1, 0], [1, 1]]], note: null } };
const LAYER = 'layer-stairs';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
let id = '';

beforeEach(() => {
  const model = structuredClone(s().model);
  model.layers[LAYER] = { id: LAYER, name: 'Stairs' };
  id = createStair(model, { position: [1_000, 2_000], rotation: 0.25, risers: 14 });
  const rec = model.stairs![id];
  rec.params.note = 'x';
  rec.cured = structuredClone(CURED);
  rec.layerId = LAYER;
  useStore.setState({ model });
});
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
});

const stair = (): Stair => s().model.stairs![id];

/** The seed is whole: builder, the expected trio (part keys at their defaults) plus the foreign key, and the cured blob. */
const expectSeed = (trio: { width: number; going: number; risers: number } = { width: 900, going: 250, risers: 14 }) => {
  const st = stair();
  expect(st.builder).toBe('basic');
  expect(st.params).toEqual(fullBasic({ ...trio, note: 'x' }));
  expect(st.cured).toEqual(CURED);
};

describe('the seed survives every edit path', () => {
  it('starts whole', () => {
    expectSeed();
    expect(resolveStair(s().model, stair()).source).toBe('seed'); // v78 draws from the seed, cured or not
  });

  it('updateStair: rotation, name and position', () => {
    s().updateStair(id, { rotation: 1.5 });
    expect(stair().rotation).toBe(1.5);
    expectSeed();
    s().updateStair(id, { name: 'Main stair' });
    expect(stair().name).toBe('Main stair');
    expectSeed();
    const to: [number, number] = [4_000, -500];
    s().updateStair(id, { position: to });
    expect(stair().position).toEqual([4_000, -500]);
    expect(stair().position).not.toBe(to); // a fresh pair, not the caller's array
    expectSeed();
    expect(stair().layerId).toBe(LAYER);
  });

  it('updateStair ignores values of the wrong shape', () => {
    const before = structuredClone(stair());
    s().updateStair(id, { rotation: NaN });
    s().updateStair(id, { rotation: '90' as never });
    s().updateStair(id, { name: 5 as never });
    s().updateStair(id, { position: [1, NaN] });
    s().updateStair(id, { position: [1, 2, 3] as never });
    s().updateStair(id, { position: 'here' as never });
    s().updateStair(id, null as never);
    expect(stair()).toEqual(before);
    s().updateStair('no-such-stair', { name: 'x' });
    expect(stair()).toEqual(before);
  });

  it('layer and renovation status are common fields: set and cleared with the seed untouched', () => {
    const before = structuredClone(stair());
    s().updateStair(id, { layerId: 'layer_x', renovation: 'proposed' });
    expect(stair()).toEqual({ ...before, layerId: 'layer_x', renovation: 'proposed' });
    expectSeed();
    s().updateStair(id, { renovation: 'no-such-status' as never });
    expect(stair().renovation).toBe('proposed');
    // Absent is the default for both: no layer, and 'existing'.
    s().updateStair(id, { layerId: undefined, renovation: 'existing' });
    const { layerId: _layer, ...bare } = before;
    expect(stair()).toEqual(bare);
    expectSeed();
  });

  it('a new direction turns the stair about its anchor; the seed stays', () => {
    const model = structuredClone(s().model);
    model.stairs![id].anchor = [1_000, 0];
    useStore.setState({ model });
    const before = structuredClone(stair());
    s().updateStair(id, { rotation: before.rotation + Math.PI });
    const after = stair();
    expect(after.position[0]).toBeCloseTo(before.position[0] + 2_000 * Math.cos(before.rotation));
    expect(after.position[1]).toBeCloseTo(before.position[1] + 2_000 * Math.sin(before.rotation));
    expect(after.anchor).toEqual([1_000, 0]);
    expectSeed();
  });

  it('updateStair cannot touch the seed, whatever the patch carries at runtime', () => {
    const before = structuredClone(stair());
    s().updateStair(id, { params: {} } as never);
    expect(stair().params).toEqual(before.params);
    // @ts-expect-error the seed is not part of StairPatch: params go through updateStairParams
    s().updateStair(id, { params: {} });
    expect(stair().params).toEqual(before.params);
    s().updateStair(id, { builder: 'spiral', cured: undefined, width: 1, going: 1, risers: 1, id: 'other', anchor: [1, 1] } as never);
    expect(stair()).toEqual(before);
    // A mixed patch applies its common fields and drops the rest.
    s().updateStair(id, { name: 'Renamed', params: { risers: 2 }, builder: 'spiral' } as never);
    expect(stair()).toEqual({ ...before, name: 'Renamed' });
    expectSeed();
  });

  it('the navigator rename path', () => {
    renameTarget({ t: 'element', ref: { kind: 'stair', id } }, 'Stair A');
    expect(stair().name).toBe('Stair A');
    expectSeed();
  });

  it('updateStairParams: a valid edit merges, an invalid one is a no-op', () => {
    s().updateStairParams(id, { width: 1_100 });
    expectSeed({ width: 1_100, going: 250, risers: 14 });
    s().updateStairParams(id, { going: 240, risers: 16 });
    expectSeed({ width: 1_100, going: 240, risers: 16 });

    const before = structuredClone(stair());
    s().updateStairParams(id, { risers: 1 }); // below the builder's minimum
    s().updateStairParams(id, { width: 0 });
    s().updateStairParams(id, { going: -5 });
    s().updateStairParams(id, { width: 'wide' }); // wrong type
    s().updateStairParams(id, { risers: NaN });
    s().updateStairParams(id, { risers: 12.5 }); // risers are a count: not rounded, refused
    s().updateStairParams(id, { width: 1_300, risers: 1 }); // one bad key refuses the whole edit
    s().updateStairParams('no-such-stair', { risers: 12 });
    expect(stair()).toEqual(before);
    expectSeed({ width: 1_100, going: 240, risers: 16 });
    expect(stair().rotation).toBe(0.25);
    expect(stair().layerId).toBe(LAYER);
  });

  it('a fractional riser count already stored draws as stored, and a whole count mends it', () => {
    const model = structuredClone(s().model);
    model.stairs![id].params.risers = 12.5; // a file or script wrote it; no edit path can
    useStore.setState({ model });
    const drawn = resolveStair(s().model, stair());
    expect(drawn.source).toBe('seed');
    expect(drawn.metrics.runLength).toBe(11.5 * 250); // read as it is, never rounded on the way in
    // The gate judges the whole seed, as for a stored risers = 1: the count comes first.
    s().updateStairParams(id, { width: 1_000 });
    expectSeed({ width: 900, going: 250, risers: 12.5 });
    s().updateStairParams(id, { risers: 13 });
    expectSeed({ width: 900, going: 250, risers: 13 });
    s().updateStairParams(id, { width: 1_000 });
    expectSeed({ width: 1_000, going: 250, risers: 13 });
  });

  it('updateStairParams: an undefined patch value means "no change", never "reset to the default"', () => {
    s().updateStairParams(id, { width: 1_200, going: 300 }); // away from the defaults 900 / 250
    expectSeed({ width: 1_200, going: 300, risers: 14 });
    s().updateStairParams(id, { width: undefined, going: 280 });
    expectSeed({ width: 1_200, going: 280, risers: 14 }); // the stored width is kept, the defined key lands
    s().updateStairParams(id, { width: undefined, going: undefined, risers: undefined, note: undefined });
    expectSeed({ width: 1_200, going: 280, risers: 14 });
    expect(Object.keys(stair().params).sort()).toEqual([...BASIC_KEYS, 'note'].sort());

    const m = structuredClone(s().model);
    expect(setStairParams(m, id, { risers: undefined, width: 1_000 })).toBe(true);
    expect(m.stairs![id].params).toStrictEqual(fullBasic({ width: 1_000, going: 280, risers: 14, note: 'x' }));
  });

  it('setStairParams (the core path under it) reports what it did', () => {
    const m = emptyModel();
    const sid = createStair(m, { position: [0, 0] });
    m.stairs![sid].params.note = 'x';
    expect(setStairParams(m, sid, { risers: 12 })).toBe(true);
    expect(m.stairs![sid].params).toEqual(fullBasic({ risers: 12, note: 'x' }));
    expect(setStairParams(m, sid, { risers: 1 })).toBe(false);
    expect(setStairParams(m, 'nope', { risers: 12 })).toBe(false);
    expect(m.stairs![sid].params).toEqual(fullBasic({ risers: 12, note: 'x' }));
  });

  it('deleteLayer on the stair layer', () => {
    s().deleteLayer(LAYER);
    expect(stair().layerId).toBeUndefined();
    expectSeed();
  });

  it('undo and redo', () => {
    s().updateStairParams(id, { risers: 16 });
    s().updateStair(id, { rotation: 2 });
    s().undo();
    expect(stair().rotation).toBe(0.25);
    expectSeed({ width: 900, going: 250, risers: 16 });
    s().undo();
    expectSeed();
    s().redo();
    expectSeed({ width: 900, going: 250, risers: 16 });
    s().redo();
    expect(stair().rotation).toBe(2);
    expectSeed({ width: 900, going: 250, risers: 16 });
  });

  it('project serialize / deserialize', () => {
    const before = structuredClone(stair());
    s().loadJson(s().exportJson());
    expect(stair()).toEqual(before);
    expectSeed();
  });

  it('delete, then undo', () => {
    const before = structuredClone(stair());
    s().deleteStair(id);
    expect(s().model.stairs![id]).toBeUndefined();
    s().undo();
    expect(stair()).toEqual(before);
    expectSeed();
  });
});

/**
 * The paths of PR #47 (tool values in Properties, the two-click Stair tool, Move,
 * the stair selection slot), which arrived written against the flat v77 record.
 */
describe('the seed survives the Stair tool, Move and selection', () => {
  it('Move by the cursor: only the position changes, and it agrees with the updateStair position patch', () => {
    const before = structuredClone(stair());
    s().startMoveStair(id);
    expect(s().move?.target).toEqual({ kind: 'stair', id });
    expect(s().move?.base).toBeNull(); // Move asks for a base point first
    s().setMoveBase([1_000, 2_000]);
    s().moveCursor([4_000, -500], false, 0, []);
    expect(stair()).toEqual(before); // the running preview writes nothing
    s().commitMove();
    expect(stair()).toEqual({ ...before, position: [4_000, -500] });
    expectSeed();
    const moved = structuredClone(stair());

    s().undo();
    expect(stair()).toEqual(before);
    expectSeed();
    s().updateStair(id, { position: [4_000, -500] }); // the scripted way to the same place
    expect(stair()).toEqual(moved);
    expectSeed();
  });

  it('Move by typed distances, then undo and redo', () => {
    const before = structuredClone(stair());
    s().startMoveStair(id);
    s().setMoveBase([1_000, 2_000]);
    s().setMoveDelta('x', 500);
    s().setMoveDelta('y', -250);
    s().commitMove();
    expect(stair()).toEqual({ ...before, position: [1_500, 1_750] });
    expectSeed();
    s().undo();
    expect(stair()).toEqual(before);
    s().redo();
    expect(stair()).toEqual({ ...before, position: [1_500, 1_750] });
    expectSeed();
  });

  it('a Move that is cancelled, or of a stair that is gone, changes nothing', () => {
    const before = structuredClone(stair());
    s().startMoveStair(id);
    s().moveCursor([9_000, 9_000], false, 0, []);
    s().cancelMove();
    expect(stair()).toEqual(before);
    s().startMoveStair('no-such-stair');
    expect(s().move).toBeNull();
    expect(stair()).toEqual(before);
  });

  it('selecting it (palette pick, selectStair) reads the record and writes nothing', () => {
    const before = stair();
    s().openPalette({ kind: 'stair', id }, 10, 10);
    expect(s().selectedStairId).toBe(id);
    s().closePalette();
    s().selectStair(null);
    s().selectStair(id);
    expect(s().selectedStairId).toBe(id);
    expect(stair()).toBe(before); // the very same record
    expectSeed();
  });

  it('Delete on the selected stair, then undo', () => {
    const before = structuredClone(stair());
    s().selectStair(id);
    s().deleteSelection();
    expect(s().model.stairs![id]).toBeUndefined();
    expect(s().selectedStairId).toBeNull();
    s().undo();
    expect(stair()).toEqual(before);
    expectSeed();
  });

  it('the tool holds a seed: its edits take the builder gate and keep a key the builder does not know', () => {
    expect(s().toolDefaults.stair).toEqual({ builder: 'basic', params: freshBasic() });
    // A params key a newer build wrote into the tool's seed.
    useStore.setState({ toolDefaults: { ...s().toolDefaults, stair: { builder: 'basic', params: { width: 900, going: 250, risers: 17, note: 'x' } } } });
    s().setToolDefaults('stair', { params: { width: 1_000, risers: 12 } });
    expect(s().toolDefaults.stair).toEqual({ builder: 'basic', params: fullBasic({ width: 1_000, risers: 12, note: 'x' }) });

    const held = structuredClone(s().toolDefaults.stair);
    s().setToolDefaults('stair', { params: { risers: 1 } }); // below the builder's minimum
    s().setToolDefaults('stair', { params: { width: 0 } });
    s().setToolDefaults('stair', { params: { going: 'far' } }); // wrong type
    s().setToolDefaults('stair', { params: { risers: 12.5 } }); // a fractional count: refused, not rounded
    s().setToolDefaults('stair', { params: { width: 1_300, risers: 1 } }); // one bad key refuses the whole edit
    s().setToolDefaults('stair', { params: { width: undefined, going: undefined } }); // "not given"
    s().setToolDefaults('stair', { builder: 'spiral' }); // a builder this build does not have is never armed
    s().setToolDefaults('stair', { builder: 'spiral', params: { width: 1_200 } });
    s().setToolDefaults('stair', {});
    expect(s().toolDefaults.stair).toEqual(held);
    // The other tools' values are untouched by a stair edit.
    expect(s().toolDefaults.wall).toEqual(INITIAL_STATE.toolDefaults.wall);
    expectSeed(); // and so is the placed stair
  });

  it('two clicks place the whole seed of the tool, and the placed stair is editable from it', () => {
    const first = structuredClone(stair());
    useStore.setState({ toolDefaults: { ...s().toolDefaults, stair: { builder: 'basic', params: { width: 900, going: 250, risers: 17, note: 'x' } } } });
    s().startStairTool();
    s().setToolDefaults('stair', { params: { width: 1_100, risers: 12 } });
    expect(s().clickStairTool([6_000, 0])).toBeNull(); // the base point
    const placed = s().clickStairTool([6_000, 3_000])!; // the climb direction
    const rec = s().model.stairs![placed];
    expect(rec.position).toEqual([6_000, 0]);
    expect(rec.rotation).toBeCloseTo(Math.PI / 2, 9);
    expect(rec.builder).toBe('basic');
    expect(rec.params).toEqual(fullBasic({ width: 1_100, risers: 12, note: 'x' })); // a full seed, the foreign key included
    expect(rec).not.toHaveProperty('width');
    expect(rec).not.toHaveProperty('going');
    expect(rec).not.toHaveProperty('risers');
    expect(resolveStair(s().model, rec).source).toBe('seed');
    expect(resolveStair(s().model, rec).metrics.runLength).toBe(11 * 250);
    expect(s().stairTool).toEqual({ base: null, cursor: null }); // armed for the next stair

    // The record owns its params: editing one side leaves the other alone.
    expect(rec.params).not.toBe(s().toolDefaults.stair.params);
    s().updateStairParams(placed, { going: 240 });
    expect(s().model.stairs![placed].params).toEqual(fullBasic({ width: 1_100, going: 240, risers: 12, note: 'x' }));
    expect(s().toolDefaults.stair.params).toEqual(fullBasic({ width: 1_100, risers: 12, note: 'x' }));
    s().setToolDefaults('stair', { params: { width: 800 } });
    expect(s().model.stairs![placed].params).toEqual(fullBasic({ width: 1_100, going: 240, risers: 12, note: 'x' }));

    // Placing a stair leaves the one already there whole, cured blob included.
    expect(stair()).toEqual(first);
    expectSeed();

    // Undo takes the edit, then the placement; redo brings the full seed back.
    s().undo();
    s().undo();
    expect(s().model.stairs![placed]).toBeUndefined();
    expectSeed();
    s().redo();
    expect(s().model.stairs![placed]).toMatchObject({ builder: 'basic', params: { width: 1_100, going: 250, risers: 12, note: 'x' } });
  });

  it('the tool cannot place a fractional riser count, and the placed record shares nothing nested with the tool seed', () => {
    // A params key holding an object and an array, as a later builder's flights or landings would.
    useStore.setState({
      toolDefaults: { ...s().toolDefaults, stair: { builder: 'basic', params: { width: 900, going: 250, risers: 17, nested: { a: [1] } } } },
    });
    s().setToolDefaults('stair', { params: { risers: 12.5 } }); // refused by the builder's gate
    s().setToolDefaults('stair', { params: { going: 262.5 } }); // a fractional length is fine
    const seed = s().toolDefaults.stair;
    expect(seed.params).toEqual(fullBasic({ going: 262.5, nested: { a: [1] } }));

    s().startStairTool();
    s().clickStairTool([0, 0]);
    const placed = s().clickStairTool([1_000, 0])!;
    const rec = s().model.stairs![placed];
    expect(rec.params).toEqual(seed.params);
    expect(Number.isInteger(rec.params.risers)).toBe(true);
    // Straight after placement, before any other model edit: no object is shared, at any depth.
    const own = rec.params.nested as { a: number[] };
    const held = s().toolDefaults.stair.params.nested as { a: number[] };
    expect(rec.params).not.toBe(s().toolDefaults.stair.params);
    expect(own).not.toBe(held);
    expect(own.a).not.toBe(held.a);
    // Outline and body agree on a whole count: 16 goings of run, 16 tread plates of 8 corners.
    const drawn = resolveStair(s().model, rec);
    expect(drawn.metrics.runLength).toBe(16 * 262.5);
    expect(drawn.plan.treads).toHaveLength(15);
    expect(drawn.parts().find((p) => p.part === 'tread')!.mesh.positions).toHaveLength(16 * 8 * 3);
    expectSeed(); // the stair already there is untouched
  });

  it('the tool holds another builder the same way (no second shape needed)', () => {
    const forget = _registerStairBuilderForTests(twinBuilder);
    try {
      s().setToolDefaults('stair', { builder: 'test-twin' });
      expect(s().toolDefaults.stair).toEqual({ builder: 'test-twin', params: { radius: 900 } }); // that builder's defaults
      s().setToolDefaults('stair', { params: { radius: 1_200 } });
      s().setToolDefaults('stair', { params: { radius: -1 } }); // refused by that builder's gate
      expect(s().toolDefaults.stair).toEqual({ builder: 'test-twin', params: { radius: 1_200 } });

      s().startStairTool();
      s().clickStairTool([0, 0]);
      const placed = s().clickStairTool([1_000, 0])!;
      expect(s().model.stairs![placed]).toMatchObject({ builder: 'test-twin', params: { radius: 1_200 } });
      expect(resolveStair(s().model, s().model.stairs![placed]).metrics.runLength).toBe(1_200);
      s().updateStairParams(placed, { radius: 1_500 });
      expect(s().model.stairs![placed].params).toEqual({ radius: 1_500 });

      // Back to the default builder: its own defaults, nothing left over from the other one.
      s().setToolDefaults('stair', { builder: 'basic', params: { risers: 14 } });
      expect(s().toolDefaults.stair).toEqual({ builder: 'basic', params: fullBasic({ risers: 14 }) });
    } finally {
      forget();
    }
    expectSeed();
  });
});

describe('a stair this build cannot read survives Move and Delete / undo', () => {
  const FUTURE_ID = 'stair_future_1';
  const futureRecord = (): Record<string, unknown> => ({
    id: FUTURE_ID,
    name: 'Spiral stair',
    position: [5_000, 3_000],
    rotation: 0.5,
    builder: 'spiral',
    params: { radius: 900, nested: { a: [1] } },
    cured: { format: 9, origin: 'edited', seedRev: 'x', geometry: { k: 1 } },
    parked: { basic: { width: 1 } },
    futureKey: 1,
  });
  const future = () => s().model.stairs![FUTURE_ID] as unknown as Record<string, unknown>;

  beforeEach(() => {
    const model = structuredClone(s().model);
    model.stairs![FUTURE_ID] = futureRecord() as unknown as Stair;
    useStore.setState({ model });
  });

  it('Move keeps builder, params, cured and every unknown key', () => {
    s().startMoveStair(FUTURE_ID);
    s().setMoveBase([5_000, 3_000]);
    s().moveCursor([5_400, 2_900], false, 0, []);
    s().commitMove();
    expect(future()).toEqual({ ...futureRecord(), position: [5_400, 2_900] });
    s().undo();
    expect(future()).toEqual(futureRecord());
  });

  it('Delete on the selection, then undo, brings it back verbatim', () => {
    s().openPalette({ kind: 'stair', id: FUTURE_ID }, 10, 10);
    s().deleteSelection();
    expect(s().model.stairs![FUTURE_ID]).toBeUndefined();
    s().undo();
    expect(future()).toEqual(futureRecord());
    expectSeed(); // the basic stair beside it was never touched
  });
});
