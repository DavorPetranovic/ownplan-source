// @vitest-environment jsdom
/**
 * M1/M2 starter agent tools (P4.17) — the first concrete tools in the M0
 * registry. Reads serialize live state; writes drive the REAL draw command
 * (startDrawRegion → addDrawPoint → closeDraw) and the v65 setters, so agent
 * edits are ordinary undoable commits. Covers: registration, summary/list/
 * get, the createRegion round-trip (with height + areaClass), schedule
 * visibility of the result, setAreaClass, and error paths echoed as
 * ok:false results.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { emptyModel, insertSlabDemo } from '@core/index';
import { registerCoreAgentTools } from '../src/agent/coreTools';
import { allAgentTools, executeToolCall } from '../src/agent/tools';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

registerCoreAgentTools();

const call = (tool: string, input: Record<string, unknown> = {}) =>
  executeToolCall({ id: 't1', tool, input }, useStore.getState());

describe('registration', () => {
  it('registers the starter toolset', () => {
    const names = allAgentTools().map((t) => t.name);
    for (const expected of [
      'model.summary',
      'model.list',
      'model.get',
      'schedule.area',
      'solid.createRegion',
      'solid.setAreaClass',
      'solid.setHeight',
    ]) {
      expect(names).toContain(expected);
    }
  });
});

describe('M1 reads', () => {
  it('model.summary reports table counts and the active space', () => {
    const r = call('model.summary');
    expect(r.ok).toBe(true);
    const out = JSON.parse(r.output) as { counts: Record<string, number>; spaces: string[] };
    // The store seeds a sample model — counts are whatever it ships, not 0.
    expect(out.counts.extrusions).toBe(Object.keys(useStore.getState().model.extrusions).length);
    expect(out.spaces.length).toBeGreaterThan(0);
  });

  it('model.list and model.get read railings and rooms', () => {
    const id = useStore.getState().addRailing({ path: [[0, 0], [3000, 0]], name: 'Deck rail' });
    const list = call('model.list', { table: 'railings' });
    expect(list.ok).toBe(true);
    expect(list.output).toContain('Deck rail');
    const got = call('model.get', { table: 'railings', id });
    expect(got.ok).toBe(true);
    expect(got.output).toContain(id);
    expect(call('model.list', { table: 'rooms' }).ok).toBe(true);
    const counts = (JSON.parse(call('model.summary').output) as { counts: Record<string, number> }).counts;
    expect(counts.railings).toBe(Object.keys(useStore.getState().model.railings ?? {}).length);
  });

  it('model.list rejects unknown tables as ok:false', () => {
    const r = call('model.list', { table: 'nonsense' });
    expect(r.ok).toBe(false);
    expect(r.output).toContain('unknown table');
  });
});

describe('M2 writes', () => {
  it('createRegion draws through the real command and applies height + class', () => {
    // Seeded sample content exists — assert DELTAS, not absolutes.
    const before = JSON.parse(call('schedule.area').output) as {
      byClass: Record<string, number>;
      rows: { label: string; areaM2: number }[];
    };
    const gfaBefore = before.rows.find((row) => row.label === 'Total GFA')?.areaM2 ?? 0;

    const r = call('solid.createRegion', {
      points: [
        [50_000, 50_000],
        [60_000, 50_000],
        [60_000, 60_000],
        [50_000, 60_000],
      ],
      height: 3_000,
      areaClass: 'garage',
    });
    expect(r.ok).toBe(true);
    const { id } = JSON.parse(r.output) as { id: string };
    const ex = useStore.getState().model.extrusions[id];
    expect(ex).toBeDefined();
    expect(ex.height).toBe(3_000);
    expect(ex.areaClass).toBe('garage');

    // Visible to the schedule read: in the garage breakdown, NOT in GFA.
    const after = JSON.parse(call('schedule.area').output) as typeof before;
    expect((after.byClass.garage ?? 0) - (before.byClass.garage ?? 0)).toBeCloseTo(100, 6);
    expect(after.rows.find((row) => row.label === 'Total GFA')?.areaM2).toBeCloseTo(gfaBefore, 6);
  });

  it('setAreaClass flips a class; bad points echo as ok:false', () => {
    const created = JSON.parse(
      call('solid.createRegion', { points: [[0, 0], [5_000, 0], [5_000, 5_000], [0, 5_000]] }).output,
    ) as { id: string };
    const flip = call('solid.setAreaClass', { id: created.id, areaClass: 'outdoor' });
    expect(flip.ok).toBe(true);
    expect(useStore.getState().model.extrusions[created.id].areaClass).toBe('outdoor');

    const bad = call('solid.createRegion', { points: [[0, 0], [1, 1]] });
    expect(bad.ok).toBe(false);
  });
});

describe('typed slabs', () => {
  it('solid.setHeight on a typed slab is refused as ok:false and leaves the build-up thickness', () => {
    const m = emptyModel();
    const { floorId } = insertSlabDemo(m);
    useStore.setState({ model: m });
    const before = useStore.getState().model.extrusions[floorId].height;
    const r = call('solid.setHeight', { id: floorId, height: 999 });
    expect(r.ok).toBe(false);
    expect(r.output).toContain('slab build-up');
    expect(useStore.getState().model.extrusions[floorId].height).toBe(before);
  });
});
