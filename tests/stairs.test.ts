// @vitest-environment jsdom
/**
 * Stairs (v67, reproduction-loop #13 stage 1) + the ridge-RL helper (#14's
 * measurability gap). Covers: creation defaults, plan symbology geometry
 * (outline/treads/arrow counts + run length), persistence round-trip with
 * the absent-safe default, the labeled slice actions, and maxBuiltRLMm
 * across levels/base-offsets.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  createStair,
  createWall,
  deserializeModel,
  emptyModel,
  maxBuiltRLMm,
  serializeModel,
  stairPlanGeometry,
  stairRunLength,
} from '@core/index';
import { authorRegion, rect } from '../scripts/repro/kit';
import { _resetActionLogForTests, enableActionLog, pendingActionEvents } from '@state/actionLog';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  _resetActionLogForTests();
});

describe('stair core', () => {
  it('creates with sane defaults and derives plan geometry', () => {
    const m = emptyModel();
    const id = createStair(m, { position: [1_000, 2_000] });
    const s = m.stairs![id];
    expect(s).toMatchObject({ builder: 'basic', params: { width: 900, going: 250, risers: 17 } });
    expect(stairRunLength(s)).toBe(16 * 250); // top riser lands on the floor
    const g = stairPlanGeometry(s);
    expect(g.outline).toHaveLength(4);
    expect(g.treads).toHaveLength(15); // risers − 2 interior nosings
    expect(g.arrow).toHaveLength(3); // shaft + two head strokes
    // Rotation 0 climbs +X: outline spans x 1000..5000, width across y.
    const xs = g.outline.map((p) => p[0]);
    expect(Math.min(...xs)).toBeCloseTo(1_000, 6);
    expect(Math.max(...xs)).toBeCloseTo(5_000, 6);
  });

  it('round-trips through persistence; pre-v67 files default the collection', () => {
    const m = emptyModel();
    const id = createStair(m, { position: [0, 0], risers: 14 });
    const back = deserializeModel(serializeModel(m));
    expect(back.stairs![id]).toMatchObject({ params: { risers: 14 } });
    const legacy = JSON.parse(serializeModel(emptyModel())) as Record<string, unknown>;
    delete legacy.stairs;
    expect(deserializeModel(JSON.stringify(legacy)).stairs).toEqual({});
  });
});

describe('stairs slice', () => {
  it('add/update/delete commit with labels; invalid edits are no-ops', () => {
    const s = () => useStore.getState();
    enableActionLog();
    const id = s().addStair({ position: [0, 0] });
    expect(s().model.stairs![id]).toBeDefined();
    s().updateStairParams(id, { risers: 18 });
    expect(s().model.stairs![id].params.risers).toBe(18);
    s().updateStairParams(id, { risers: 1 }); // below minimum — no-op
    expect(s().model.stairs![id].params.risers).toBe(18);
    s().deleteStair(id);
    expect(s().model.stairs![id]).toBeUndefined();
    expect(pendingActionEvents().map((e) => e.label)).toEqual([
      'stair.add',
      'stair.update',
      'stair.update',
      'stair.delete',
    ]);
  });
});

describe('maxBuiltRLMm (ridge RL for the height check)', () => {
  it('takes the highest of extrusions and walls across levels', () => {
    const m = emptyModel();
    m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_000 };
    const gf = authorRegion(m, rect(0, 0, 5_000, 5_000), 'GF', { height: 2_700 });
    void gf;
    const ff = authorRegion(m, rect(0, 0, 5_000, 5_000), 'FF', { height: 2_400 });
    m.extrusions[ff].levelId = 'level-1';
    createWall(m, [[0, 0], [4_000, 0]], 'W');
    m.walls[Object.keys(m.walls)[0]].height = 2_700;
    expect(maxBuiltRLMm(m)).toBeCloseTo(3_000 + 2_400, 6); // FF top governs
    m.extrusions[ff].baseOffset = 500;
    expect(maxBuiltRLMm(m)).toBeCloseTo(3_000 + 500 + 2_400, 6);
  });
});
