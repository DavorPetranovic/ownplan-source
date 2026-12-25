// @vitest-environment jsdom
/**
 * Stage 17: the 3D view reads each railing's layout through a memo on what
 * the layout read (railingLayoutEntry, RecordedMemo). Oracle: the entry
 * equals railingLayout computed directly, after every one of 80 seeded store
 * edits that move the railings' hosts (stairs, slabs, storeys, walls) and
 * undo and redo them; most lookups after an unrelated edit are hits.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { railingLayout, railingLayoutEntry, railingLayoutStats, railingsOf, serializeModel, type Id, type SceneModel } from '@core/index';
import { generateStressProject } from '@state/stress/catalog';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const m = (): SceneModel => s().model;

const sel = (patch: Partial<Record<string, Id[]>>) =>
  ({ edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [], ...patch }) as never;
const moveSel = (refs: never, dx: number, dy: number) => {
  s().startSelectionMove(refs);
  s().setMoveBase([0, 0]);
  s().setMoveDelta('x', dx);
  s().setMoveDelta('y', dy);
  s().commitMove();
};

const expectAllEqual = () => {
  for (const r of railingsOf(m())) {
    const direct = railingLayout(m(), r);
    const e = railingLayoutEntry(m(), r.id);
    if (!direct) expect(e).toBeNull();
    else {
      // The data (JSON drops the path's footAt function), then footAt sampled along the path.
      expect(JSON.stringify(e!.layout)).toBe(JSON.stringify(direct));
      expect(!!e!.layout.path.footAt).toBe(!!direct.path.footAt);
      if (direct.path.footAt) for (let d = 0; d <= 6000; d += 250) expect(e!.layout.path.footAt!(d)).toBe(direct.path.footAt(d));
      expect(e!.key).toBe(JSON.stringify([direct.type, direct.height, direct.spacing, direct.path, direct.posts.length]));
    }
  }
};

describe('railing layouts memoised on their reads', () => {
  it('equal the direct layout along 80 seeded edits, and hit after unrelated ones', () => {
    s().loadJson(serializeModel(generateStressProject('medium', 1)));
    expect(railingsOf(m()).length).toBeGreaterThan(0);
    expectAllEqual();
    let seed = 515;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
    const hosts = () => {
      const st = new Set<Id>();
      const sl = new Set<Id>();
      for (const r of railingsOf(m())) {
        if (r.host?.kind === 'stair') st.add(r.host.stairId);
        if (r.host?.kind === 'slab') sl.add(r.host.extrusionId);
      }
      return { stairs: [...st], slabs: [...sl] };
    };
    const edits: Array<() => void> = [
      () => {
        const h = hosts().slabs;
        if (h.length) moveSel(sel({ extrusionIds: [pick(h)] }), Math.round(rnd() * 600 - 300), Math.round(rnd() * 600 - 300));
      },
      () => {
        const p = pick(Object.values(m().parameters).filter((x) => !x.expr));
        s().setParameterValue(p.id, p.value + Math.round(rnd() * 60 - 30));
      },
      () => moveSel(sel({ wallIds: [pick(Object.keys(m().walls))] }), Math.round(rnd() * 400 - 200), 0),
      () => {
        const ids = Object.keys(m().edges);
        moveSel(sel({ edgeIds: [pick(ids)] }), Math.round(rnd() * 200 - 100), 0);
      },
      () => s().undo(),
      () => s().redo(),
    ];
    for (let i = 0; i < 80; i++) {
      pick(edits)();
      expectAllEqual();
    }
    // A wall move does not touch a railing's inputs: every lookup after it hits.
    expectAllEqual();
    moveSel(sel({ wallIds: [Object.keys(m().walls)[0]] }), 10, 0);
    const before = { ...railingLayoutStats };
    for (const r of railingsOf(m())) railingLayoutEntry(m(), r.id);
    expect(railingLayoutStats.misses - before.misses).toBe(0);
    expect(railingLayoutStats.hits - before.hits).toBe(railingsOf(m()).length);
  });
});
