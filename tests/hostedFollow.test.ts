// @vitest-environment jsdom
/**
 * What hangs off a host follows it in the same commit and the same undo step:
 * a footing follows its wall or column and goes with it; a slab-edge railing
 * goes with its slab, whichever way the slab is deleted.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  createGlue,
  createPolygonProfile,
  createWall,
  emptyModel,
  LEVEL_0_ID,
  makeId,
  profileRing,
  type Id,
  type SceneModel,
} from '@core/index';
import { createStructuralMember } from '@core/structural';
import { runCommitPasses } from '@core/commitPipeline';
import type { WriteOp } from '@core/modelWriter';
import type { Vec2 } from '@core/geometry/vec2';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const refs = (patch: Record<string, Id[]>) =>
  ({ edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [], ...patch }) as never;

const moveBy = (patch: Record<string, Id[]>, dx: number, dy: number): void => {
  s().startSelectionMove(refs(patch));
  s().setMoveBase([0, 0]);
  s().setMoveDelta('x', dx);
  s().setMoveDelta('y', dy);
  s().commitMove();
};

const footings = (m: SceneModel = s().model) => Object.values(m.extrusions).filter((ex) => ex.part === 'footing');
const footingOf = (hostId: Id) => footings().find((ex) => ex.footing!.hostId === hostId);
const box = (profileId: Id): number[] => {
  const ring = profileRing(s().model, profileId);
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map((v) => Math.round(v * 1000) / 1000 + 0);
};

const house = () => {
  const m = emptyModel();
  const a = createWall(m, [[0, 0], [6000, 0]], 'A');
  const b = createWall(m, [[6000, 0], [6000, 4000]], 'B');
  const c = createStructuralMember(m, { kind: 'column', position: [3000, 2000], name: 'C1' });
  useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
  s().generateFootings({ allStoreys: true });
  expect(footings()).toHaveLength(3);
  return { a, b, c };
};

describe('footings follow their host', () => {
  it('a moved wall carries its footing, in one undo step, with the same outline edges', () => {
    const { a } = house();
    const was = s().model;
    const f = footingOf(a)!;
    const edges = [...was.profiles[f.outerProfileId].edgeIds];
    const past = s().history.past.length;
    moveBy({ wallIds: [a] }, 0, -1000);
    expect(s().history.past.length).toBe(past + 1);
    expect(box(footingOf(a)!.outerProfileId)).toEqual([-225, -1225, 6225, -775]);
    expect(s().model.profiles[f.outerProfileId].edgeIds).toEqual(edges);
    // The other footings kept their records.
    for (const ex of footings(was)) if (ex.id !== f.id) {
      expect(s().model.extrusions[ex.id]).toBe(ex);
      for (const e of was.profiles[ex.outerProfileId].edgeIds) expect(s().model.edges[e]).toBe(was.edges[e]);
    }
    s().undo();
    expect(box(f.outerProfileId)).toEqual([-225, -225, 6225, 225]);
  });

  it('a wall and its footing moved together land together, once', () => {
    const { a } = house();
    const f = footingOf(a)!;
    moveBy({ wallIds: [a], extrusionIds: [f.id] }, 500, -1000);
    expect(box(f.outerProfileId)).toEqual([275, -1225, 6725, -775]);
  });

  it('a node drag, a thickness edit on a left wall, a base offset and a storey change follow too', () => {
    const { a, b } = house();
    useStore.setState({ move: { target: { kind: 'wallVertex', wallId: a, index: 1 }, base: [6000, 0], dx: 1000, dy: 0, keyboard: true } });
    s().commitMove();
    expect(box(footingOf(a)!.outerProfileId)).toEqual([-225, -225, 7225, 225]);
    expect(box(footingOf(b)!.outerProfileId)[2]).toBeGreaterThan(7000);
    s().setWallJustification(a, 'left');
    const mid = (box(footingOf(a)!.outerProfileId)[1] + box(footingOf(a)!.outerProfileId)[3]) / 2;
    expect(mid).not.toBe(0);
    const t0 = mid;
    s().setWallThickness([a], 400);
    expect((box(footingOf(a)!.outerProfileId)[1] + box(footingOf(a)!.outerProfileId)[3]) / 2).toBe(Math.sign(t0) * 200);
    const up = s().addLevel?.() as unknown;
    const level = typeof up === 'string' ? up : Object.keys(s().model.levels).find((id) => id !== LEVEL_0_ID)!;
    s().assignWallLevel(a, level);
    expect(footingOf(a)!.levelId).toBe(level);
  });

  it('a deleted wall takes its footing: Delete wall, Delete of the selection, and one undo brings both back', () => {
    const { a, b } = house();
    const f = footingOf(a)!;
    const edges = s().model.profiles[f.outerProfileId].edgeIds;
    const past = s().history.past.length;
    s().deleteWall(a);
    expect(footingOf(a)).toBeUndefined();
    expect(s().model.profiles[f.outerProfileId]).toBeUndefined();
    for (const e of edges) expect(s().model.edges[e]).toBeUndefined();
    expect(footings()).toHaveLength(2);
    expect(s().history.past.length).toBe(past + 1);
    s().undo();
    expect(footings()).toHaveLength(3);
    s().selectWall(b);
    s().deleteSelection();
    expect(footingOf(b)).toBeUndefined();
    s().undo();
    expect(footings()).toHaveLength(3);
  });

  it('a column moved or deleted does the same', () => {
    const { c } = house();
    const f = footingOf(c)!;
    s().updateStructural(c, { position: [4000, 2500] } as never);
    expect(box(f.outerProfileId)).toEqual([3550, 2050, 4450, 2950]);
    s().deleteStructural(c);
    expect(footingOf(c)).toBeUndefined();
  });

  it('cuts, links and group membership on a removed footing go with it', () => {
    const { a, b } = house();
    const f = footingOf(a)!;
    const m = structuredClone(s().model);
    const [e1, e2] = m.profiles[f.outerProfileId].edgeIds;
    m.links.l = { id: 'l', type: 'parallelOffset', referenceEdgeId: e1, dependentEdgeId: e2, distance: 1, side: 'left' };
    m.solidOps.op = { id: 'op', operation: 'subtract', targetId: f.id, operatorIds: [b] };
    m.solidOps.op2 = { id: 'op2', operation: 'subtract', targetId: b, operatorIds: [f.id] };
    delete m.walls[a];
    const before = structuredClone(s().model);
    Object.assign(before, { links: m.links, solidOps: m.solidOps });
    const { next } = runCommitPasses(before, m);
    expect(next.extrusions[f.id]).toBeUndefined();
    expect(next.links).toEqual({});
    expect(next.solidOps).toEqual({});
  });

  it('a commit that moves no host writes nothing, and a hand-placed footing stays put', () => {
    const { a } = house();
    const f = footingOf(a)!;
    const ops: WriteOp[] = [];
    runCommitPasses(s().model, s().model, { trace: (op) => ops.push(op) });
    expect(ops).toEqual([]);
    moveBy({ extrusionIds: [f.id] }, 0, 70);
    const moved = box(f.outerProfileId);
    s().renameLevel?.(LEVEL_0_ID, 'Ground floor');
    expect(box(f.outerProfileId)).toEqual(moved);
  });

  it('a wall carried by glue carries its footing', () => {
    const m = emptyModel();
    const a = createWall(m, [[0, 0], [6000, 0]], 'A');
    const b = createWall(m, [[0, 1000], [6000, 1000]], 'B');
    m.glues.g = { id: 'g', type: 'line', a: { kind: 'wall', wallId: a, segIndex: 0 }, b: { kind: 'wall', wallId: b, segIndex: 0 }, gap: 1000, sideA: 'left', sideB: 'right' };
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    s().generateFootings();
    moveBy({ wallIds: [a] }, 0, 500);
    expect(box(footingOf(b)!.outerProfileId)).toEqual([-225, 1275, 6225, 1725]);
  });

  it('an edge glued to a footing follows it when the wall moves, in the same commit', () => {
    const m = emptyModel();
    const a = createWall(m, [[0, 0], [6000, 0]], 'A');
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    s().generateFootings();
    const g = structuredClone(s().model);
    const f = footingOf(a)!;
    const top = g.profiles[f.outerProfileId].edgeIds.find((e) => g.edges[e].start[1] === 225 && g.edges[e].end[1] === 225)!;
    const slabProfile = createPolygonProfile(g, [[0, 225], [4000, 225], [4000, 2225], [0, 2225]], 'Slab');
    const bottom = g.profiles[slabProfile].edgeIds[0];
    expect(createGlue(g, { kind: 'edge', edgeId: top }, { kind: 'edge', edgeId: bottom })).not.toBeNull();
    useStore.setState({ model: g });
    moveBy({ wallIds: [a] }, 0, 500);
    expect(box(f.outerProfileId)).toEqual([-225, 275, 6225, 725]);
    // A glue moves the glued edge; the slab stretches to it.
    expect(box(slabProfile)).toEqual([0, 725, 4000, 2225]);
  });
});

describe('a slab takes its edge railing with it', () => {
  const deck = (x = 0) => {
    const m = structuredClone(s().model);
    const ring: Vec2[] = [[x, 0], [x + 4000, 0], [x + 4000, 3000], [x, 3000]];
    const id = makeId('extrusion');
    m.extrusions[id] = { id, name: 'Deck', type: 'extrudeRegion', outerProfileId: createPolygonProfile(m, ring, 'Deck'), holeProfileIds: [], height: 200, levelId: LEVEL_0_ID };
    useStore.setState({ model: m });
    return id;
  };
  const start = () => {
    useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
    const slab = deck();
    s().addRailingOnSlab(slab);
    expect(rails()).toHaveLength(1);
    return slab;
  };
  const rails = () => Object.values(s().model.railings ?? {});

  it('Delete slab (palette and face), one undo step', () => {
    const slab = start();
    const past = s().history.past.length;
    s().deleteExtrusion(slab);
    expect(rails()).toEqual([]);
    expect(s().history.past.length).toBe(past + 1);
    s().undo();
    expect(rails()).toHaveLength(1);
    expect(s().model.extrusions[slab]).toBeDefined();
  });

  it('Delete of a selection (one slab, and several things)', () => {
    const slab = start();
    s().selectEntities({ edgeIds: [], groupIds: [], wallIds: [], extrusionIds: [slab], terrainIds: [], annotationIds: [] }, false);
    s().deleteSelection();
    expect(rails()).toEqual([]);
    s().undo();
    const other = deck(6000);
    s().addRailingOnSlab(other);
    s().selectEntities({ edgeIds: [], groupIds: [], wallIds: [], extrusionIds: [slab], terrainIds: [], annotationIds: [] }, false);
    s().deleteSelection();
    expect(rails().map((r) => r.host)).toEqual([{ kind: 'slab', extrusionId: other }]);
  });

  it('a slab in a deleted group, and a free railing stays', () => {
    const slab = start();
    const m = structuredClone(s().model);
    m.componentDefs.d = { id: 'd', name: 'G', memberIds: [slab] };
    m.groups.g = { id: 'g', name: 'G', defId: 'd', transform: { position: [0, 0], rotation: 0 } };
    const free = { ...structuredClone(rails()[0]), id: 'free' };
    delete free.host;
    m.railings!.free = free;
    useStore.setState({ model: m });
    s().selectEntities({ edgeIds: [], groupIds: ['g'], wallIds: [], extrusionIds: [], terrainIds: [], annotationIds: [] }, false);
    s().deleteSelection();
    expect(s().model.extrusions[slab]).toBeUndefined();
    expect(rails().map((r) => r.id)).toEqual(['free']);
  });

  it('a slab consumed by a union', () => {
    const slab = start();
    const other = deck(3000);
    s().addRailingOnSlab(other);
    const ok = runCommitPasses(s().model, (() => { const d = structuredClone(s().model); delete d.extrusions[other]; return d; })());
    expect(Object.values(ok.next.railings!).map((r) => r.host)).toEqual([{ kind: 'slab', extrusionId: slab }]);
  });

  it('a railing whose slab was already gone before the edit is left for the user', () => {
    const slab = start();
    const m = structuredClone(s().model);
    delete m.extrusions[slab];
    useStore.setState({ model: m });
    const ops: WriteOp[] = [];
    runCommitPasses(m, m, { trace: (op) => ops.push(op) });
    expect(ops).toEqual([]);
    expect(rails()).toHaveLength(1);
  });
});
