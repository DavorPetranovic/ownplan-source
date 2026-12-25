// @vitest-environment jsdom
/**
 * Load and first-draw speed-ups on a large model: the single parse of a save
 * file, the stairwell test's group check, the area schedule's one-pass areas,
 * the lazy getter behind the plan's deferred snap candidates and schedule, the
 * canvas gate for a tile that left the layout, and the font preload key.
 * Each keeps the result it replaced.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  daScheduleRows,
  deserializeModel,
  deserializeProject,
  deserializeSaveFile,
  emptyModel,
  gfaScheduleRows,
  identityTransform,
  insertSlabDemo,
  serializeModel,
  serializeProject,
  stairwellRings,
  totalGfaM2,
  type SceneModel,
} from '../src/core/index';
import { lazyOnce } from '../src/render/lazyOnce';
import { tileIsAlive } from '../src/render/TileAlive';
import { DEFAULT_TEXT_FONT_KEY } from '../src/render/scene2d/SdfText';
import { useStore } from '../src/state/store';

const slabDemo = () => {
  const m = emptyModel();
  return { m, ...insertSlabDemo(m) };
};

describe('one parse of a save file', () => {
  it('a project file reads as deserializeProject reads it', () => {
    const { m } = slabDemo();
    const json = serializeProject({
      activeSpaceId: 's1',
      spaceOrder: ['s1'],
      spaces: { s1: { id: 's1', name: 'Model', kind: '2d3d' } },
      models: { s1: m },
    });
    const parsed = deserializeSaveFile(json);
    expect('project' in parsed).toBe(true);
    expect(parsed).toEqual({ project: deserializeProject(json) });
  });

  it('a legacy single-model file reads as deserializeModel reads it', () => {
    const { m } = slabDemo();
    const json = serializeModel(m);
    expect(deserializeProject(json)).toBeNull();
    expect(deserializeSaveFile(json)).toEqual({ model: deserializeModel(json) });
  });

  it('a malformed file still throws', () => {
    expect(() => deserializeSaveFile('{not json')).toThrow();
    expect(() => deserializeSaveFile('42')).toThrow(/Invalid project file/);
  });
});

describe('stairwell group check', () => {
  it('a group member gets no stairwell, and leaving the group gives it back', () => {
    const { m, floorId } = slabDemo();
    const ex = m.extrusions[floorId];
    expect(stairwellRings(m, ex, ex.height)).toHaveLength(1);
    m.componentDefs.d1 = { id: 'd1', name: 'D', memberIds: [floorId] };
    m.groups.g1 = { id: 'g1', name: 'G', transform: identityTransform(), defId: 'd1' };
    expect(stairwellRings(m, ex, ex.height)).toEqual([]);
    // Edited in place (as a commit's draft is): no stale answer survives.
    m.componentDefs.d1.memberIds = [];
    expect(stairwellRings(m, ex, ex.height)).toHaveLength(1);
  });

  it('a member of another group does not stop this solid', () => {
    const { m, floorId, groundId } = slabDemo();
    m.componentDefs.d1 = { id: 'd1', name: 'D', memberIds: [groundId] };
    m.groups.g1 = { id: 'g1', name: 'G', transform: identityTransform(), defId: 'd1' };
    const ex = m.extrusions[floorId];
    expect(stairwellRings(m, ex, ex.height)).toHaveLength(1);
  });
});

describe('area schedule computed in one pass', () => {
  const check = (m: SceneModel) => {
    const rows = daScheduleRows(m);
    const levels = gfaScheduleRows(m);
    // Bit-identical to the two separate passes it replaced.
    expect(rows.slice(0, levels.length)).toEqual(levels);
    expect(rows[levels.length]).toEqual({ label: 'Total GFA', areaM2: totalGfaM2(m) });
  };

  it('level rows and the total match the separate passes, stairwells included', () => {
    const { m } = slabDemo();
    check(m);
  });

  it('a solid on a missing level counts in the total only, as before', () => {
    const { m, groundId } = slabDemo();
    m.extrusions[groundId].levelId = 'gone';
    check(m);
    const rows = daScheduleRows(m);
    const levelSum = gfaScheduleRows(m).reduce((a, r) => a + r.areaM2, 0);
    expect(rows.find((r) => r.label === 'Total GFA')!.areaM2).toBeGreaterThan(levelSum);
  });

  it('a later edit is seen: nothing is kept between calls', () => {
    const { m, floorId } = slabDemo();
    const before = daScheduleRows(m).find((r) => r.label === 'Total GFA')!.areaM2;
    m.extrusions[floorId].areaClass = 'garage';
    const after = daScheduleRows(m).find((r) => r.label === 'Total GFA')!.areaM2;
    expect(after).toBeLessThan(before);
    check(m);
  });
});

describe('lazyOnce', () => {
  it('computes on the first call only and returns the same value after', () => {
    const compute = vi.fn(() => ({ n: 1 }));
    const get = lazyOnce(compute);
    expect(compute).not.toHaveBeenCalled();
    const a = get();
    const b = get();
    expect(a).toBe(b);
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it('keeps an undefined result without computing again', () => {
    const compute = vi.fn(() => undefined);
    const get = lazyOnce(compute);
    get();
    get();
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it('a new getter (new inputs) computes afresh', () => {
    let n = 0;
    const first = lazyOnce(() => ++n);
    const second = lazyOnce(() => ++n);
    expect(first()).toBe(1);
    expect(second()).toBe(2);
    expect(first()).toBe(1);
  });
});

describe('canvas gate for a tile that left the layout', () => {
  it('a canvas renders while its tile is in the layout, and not after', () => {
    const s = useStore.getState();
    const ids = Object.keys(s.tiles.tiles);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(tileIsAlive(s, id)).toBe(true);
    expect(tileIsAlive(s, 'tile_not_there')).toBe(false);
  });

  it('a canvas outside the tiles always renders', () => {
    expect(tileIsAlive(useStore.getState(), null)).toBe(true);
  });

  it('a load that replaces the tiles retires the old canvases', () => {
    const before = Object.keys(useStore.getState().tiles.tiles);
    const { m } = slabDemo();
    useStore.getState().loadJson(serializeModel(m));
    const s = useStore.getState();
    const after = Object.keys(s.tiles.tiles);
    for (const id of after) expect(tileIsAlive(s, id)).toBe(true);
    for (const id of before.filter((id) => !after.includes(id))) expect(tileIsAlive(s, id)).toBe(false);
  });
});

describe('default font preload', () => {
  it("preloads under the exact key drei's Text suspends on", () => {
    // If a drei upgrade changes its suspend key, the preload would silently
    // stop helping: this pins the two together.
    const require = createRequire(import.meta.url);
    const drei = dirname(require.resolve('@react-three/drei/package.json'));
    const src = readFileSync(join(drei, 'core', 'Text.js'), 'utf8');
    expect(src).toContain("['troika-text', font, characters]");
    expect(DEFAULT_TEXT_FONT_KEY).toEqual(['troika-text', undefined, undefined]);
  });
});
