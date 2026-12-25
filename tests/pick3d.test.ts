// @vitest-environment jsdom
/**
 * Decision 6 of the incremental-scale design: 3D clicks select walls,
 * extrusions and openings with the plan's selection rules (core pick3d.ts).
 * Where the plan pick can reach the same element in the same context, the
 * test checks the plan gives the same kind. The editing contexts the plan
 * filters in the store (terrain, member focus, locked layers) are checked
 * against the store's own hover filter (`updateHoverAt`), with the 3D context
 * read from the same store state (`pick3dContextOf`).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  booleanTarget3d,
  createGroup,
  createOpening,
  createPolygonProfile,
  createRailing,
  createRevolve,
  createRoof,
  createStair,
  createStructuralMember,
  createWall,
  emptyModel,
  makeId,
  pickCandidate3d,
  pickCandidatesAt,
  resolveStair,
  revolveFootprint,
  LEVEL_0_ID,
  type Id,
  type Pick3dContext,
  type PickCandidate,
  type SceneModel,
  type Solid3dTarget,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { useStore } from '@state/store';
import { pick3dContextOf } from '../src/render/scene3d/usePick3d';
import { squareTerrain } from './terrainSolid.helpers';

const TOP: Pick3dContext = { activeGroupId: null, activeTerrainId: null, focusMemberId: null, lockedLayerIds: {} };

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const solid = (m: SceneModel, pts: Vec2[]): Id => {
  const profileId = createPolygonProfile(m, pts, 'P');
  const id = makeId('extrusion');
  m.extrusions[id] = { id, name: 'S', type: 'extrudeRegion', outerProfileId: profileId, holeProfileIds: [], height: 3000 };
  return id;
};

const build = () => {
  const m: SceneModel = emptyModel();
  const wall = createWall(
    m,
    [
      [0, 0],
      [5000, 0],
    ],
    'W',
  );
  const slab = solid(m, [
    [0, 1000],
    [2000, 1000],
    [2000, 3000],
    [0, 3000],
  ]);
  const member = solid(m, [
    [3000, 1000],
    [4000, 1000],
    [4000, 2000],
    [3000, 2000],
  ]);
  const group = createGroup(m, [member], 'G');
  return { m, wall, slab, member, group };
};

describe('pickCandidate3d', () => {
  it('at top level: wall, ungrouped extrusion as face, grouped as its group', () => {
    const { m, wall, slab, member, group } = build();
    expect(pickCandidate3d(m, { kind: 'wall', id: wall }, TOP)).toEqual({ kind: 'wall', id: wall });
    expect(pickCandidate3d(m, { kind: 'extrusion', id: slab, groupId: null }, TOP)).toEqual({ kind: 'face', id: slab });
    expect(pickCandidate3d(m, { kind: 'extrusion', id: member, groupId: group }, TOP)).toEqual({ kind: 'group', id: group });
    // The plan gives the same kinds at the same places.
    const plan = (p: Vec2) => pickCandidatesAt(m, p, 10, null).map((r) => r.candidate.kind);
    expect(plan([1000, 2000])).toContain('face');
    expect(plan([3500, 1500])).toContain('group');
    expect(plan([3500, 1500])).not.toContain('face');
    expect(plan([2500, 0])).toContain('wall');
  });

  it('inside an open group only that instance picks, as face; walls and other solids select nothing', () => {
    const { m, wall, slab, member, group } = build();
    const ctx = { ...TOP, activeGroupId: group };
    expect(pickCandidate3d(m, { kind: 'extrusion', id: member, groupId: group }, ctx)).toEqual({ kind: 'face', id: member });
    expect(pickCandidate3d(m, { kind: 'extrusion', id: member, groupId: 'another-instance' }, ctx)).toBeNull();
    expect(pickCandidate3d(m, { kind: 'extrusion', id: slab, groupId: null }, ctx)).toBeNull();
    expect(pickCandidate3d(m, { kind: 'wall', id: wall }, ctx)).toBeNull();
    // The plan inside the group offers no wall either.
    expect(pickCandidatesAt(m, [2500, 0], 10, group).map((r) => r.candidate.kind)).not.toContain('wall');
  });

  it('a terrain context, a member focus and locked layers: the store hover filter and the 3D rule agree', () => {
    const { m, wall, slab, member, group } = build();
    // Each probe: a plan point over the element and its 3D target. The plan
    // candidates that would select that element are the ones the 3D rule may
    // answer with.
    const probes: { at: Vec2; target: Solid3dTarget; planIds: Id[] }[] = [
      { at: [2500, 0], target: { kind: 'wall', id: wall }, planIds: [wall] },
      { at: [1000, 2000], target: { kind: 'extrusion', id: slab, groupId: null }, planIds: [slab] },
      { at: [3500, 1500], target: { kind: 'extrusion', id: member, groupId: group }, planIds: [member, group] },
    ];
    const SELECTING = new Set(['wall', 'face', 'group', 'opening']);
    const check = (label: string): { picked: number } => {
      const s = useStore.getState();
      const ctx = pick3dContextOf(s);
      let picked = 0;
      for (const p of probes) {
        s.updateHoverAt(p.at, 10, [0, 0]);
        const plan: PickCandidate[] = (useStore.getState().hover?.candidates ?? []).filter(
          (c) => SELECTING.has(c.kind) && 'id' in c && p.planIds.includes(c.id),
        );
        const three = pickCandidate3d(useStore.getState().model, p.target, ctx);
        if (three) {
          picked++;
          expect(plan, `${label}: plan keeps the 3D pick of ${p.target.kind}`).toContainEqual(three);
        } else {
          expect(plan, `${label}: plan drops ${p.target.kind} as 3D does`).toEqual([]);
        }
      }
      return { picked };
    };

    useStore.setState({ model: m, activeGroupId: null, activeTerrainId: null, objectMemberFocus: null, workingLayerPresetId: null, hiddenLayerIds: {} });
    expect(check('top level').picked).toBe(3);

    useStore.setState({ activeTerrainId: 't1' });
    expect(check('terrain context').picked).toBe(0);
    useStore.setState({ activeTerrainId: null });

    useStore.setState({ objectMemberFocus: { memberId: slab, kind: 'extrusion' } });
    expect(check('member focus').picked).toBe(1);
    useStore.setState({ objectMemberFocus: null });

    // A layer's own lock: the wall's layer, then the group's layer.
    const locked = structuredClone(m);
    locked.layers.L1 = { id: 'L1', name: 'L1', locked: true };
    locked.walls[wall].layerId = 'L1';
    locked.groups[group].layerId = 'L1';
    useStore.setState({ model: locked });
    expect(check('layer lock').picked).toBe(1);

    // A working preset's lock (no lock on the layer itself).
    const preset = structuredClone(m);
    preset.layers.L2 = { id: 'L2', name: 'L2' };
    preset.extrusions[slab].layerId = 'L2';
    preset.layerPresets.P = { id: 'P', name: 'P', states: {}, otherLayers: 'visible', locked: ['L2'] };
    useStore.setState({ model: preset, workingLayerPresetId: 'P' });
    expect(check('preset lock').picked).toBe(2);
    useStore.setState({ workingLayerPresetId: null });
    expect(check('preset off').picked).toBe(3);
  });

  it('an opening picks as opening at top level and follows its wall layer', () => {
    const { m, wall, group } = build();
    const o = createOpening(m, { wallId: wall, segIndex: 0, distance: 2000, width: 900, kind: 'door' })!;
    expect(o).toBeTruthy();
    expect(pickCandidate3d(m, { kind: 'opening', id: o }, TOP)).toEqual({ kind: 'opening', id: o });
    expect(pickCandidate3d(m, { kind: 'opening', id: o }, { ...TOP, activeGroupId: group })).toBeNull();
    m.walls[wall].layerId = 'L1';
    expect(pickCandidate3d(m, { kind: 'opening', id: o }, { ...TOP, lockedLayerIds: { L1: true } })).toBeNull();
    expect(pickCandidate3d(m, { kind: 'opening', id: 'missing' }, TOP)).toBeNull();
  });

  it('a revolve in a mixed group picks as its group, as the plan does from its footprint', () => {
    const m = emptyModel();
    // The group mixes an extrusion and a revolve (the plan reaches a group only
    // through its members' edges, and a revolve member contributes none).
    const box = solid(m, [
      [3000, 3000],
      [4000, 3000],
      [4000, 4000],
      [3000, 4000],
    ]);
    const pid = createPolygonProfile(
      m,
      [
        [600, 600],
        [800, 600],
        [800, 800],
        [600, 800],
      ],
      'sec',
    );
    const rev = createRevolve(m, [{ profileId: pid }], { axisOrigin: [500, 500], axisDir: [0, 1], upright: true });
    const loose = createRevolve(m, [{ profileId: createPolygonProfile(m, [[5000, 600], [5200, 600], [5200, 800]], 's2') }]);
    // A point inside the footprint, taken before grouping (grouping keeps it in world).
    const ring = revolveFootprint(m, m.revolves[rev]);
    const inside: Vec2 = [ring.reduce((a, p) => a + p[0], 0) / ring.length, ring.reduce((a, p) => a + p[1], 0) / ring.length];
    const group = createGroup(m, [box, rev], 'G');
    expect(pickCandidate3d(m, { kind: 'revolve', id: rev, groupId: group }, TOP)).toEqual({ kind: 'group', id: group });
    // The plan offers the group over the revolve member's footprint.
    expect(pickCandidatesAt(m, inside, 10, null).map((r) => r.candidate)).toContainEqual({ kind: 'group', id: group });
    // Inside the open group, under a member focus or on a locked group layer:
    // no 3D rule picks it.
    expect(pickCandidate3d(m, { kind: 'revolve', id: rev, groupId: group }, { ...TOP, activeGroupId: group })).toBeNull();
    expect(pickCandidate3d(m, { kind: 'revolve', id: rev, groupId: group }, { ...TOP, focusMemberId: rev })).toBeNull();
    m.groups[group].layerId = 'L1';
    expect(pickCandidate3d(m, { kind: 'revolve', id: rev, groupId: group }, { ...TOP, lockedLayerIds: { L1: true } })).toBeNull();
    // An ungrouped revolve picks as itself, as the plan does from its footprint.
    expect(pickCandidate3d(m, { kind: 'revolve', id: loose, groupId: null }, TOP)).toEqual({ kind: 'revolve', id: loose });
    const looseRing = revolveFootprint(m, m.revolves[loose]);
    const looseIn: Vec2 = [
      looseRing.reduce((a, p) => a + p[0], 0) / looseRing.length,
      looseRing.reduce((a, p) => a + p[1], 0) / looseRing.length,
    ];
    expect(pickCandidatesAt(m, looseIn, 10, null).map((r) => r.candidate)).toContainEqual({ kind: 'revolve', id: loose });
    expect(pickCandidate3d(m, { kind: 'revolve', id: loose, groupId: null }, { ...TOP, activeGroupId: group })).toBeNull();
    m.revolves[loose].layerId = 'L2';
    expect(pickCandidate3d(m, { kind: 'revolve', id: loose, groupId: null }, { ...TOP, lockedLayerIds: { L2: true } })).toBeNull();
  });
});

describe('pickCandidate3d: stairs, roofs, beams and columns, railings, imported models, free forms, terrain', () => {
  const site = () => {
    const m = emptyModel();
    m.sectionProfiles.sq = { id: 'sq', name: 'SHS 100', shape: 'rect', dims: { d: 100, b: 100 } } as never;
    const stair = createStair(m, { position: [1000, 1000], rotation: 0, levelId: LEVEL_0_ID });
    const column = createStructuralMember(m, { kind: 'column', position: [8000, 8000], rotation: 0, sectionProfileId: 'sq', levelId: LEVEL_0_ID } as never);
    const roof = createRoof(m, { footprint: [[20000, 0], [26000, 0], [26000, 5000], [20000, 5000]], levelId: LEVEL_0_ID });
    const railing = createRailing(m, { path: [[12000, 12000], [14000, 12000]], levelId: LEVEL_0_ID });
    m.terrains.t = squareTerrain('t', 40000, () => -500, {}, [-10000, -10000]);
    m.importedModels.im = { id: 'im', name: 'Chair', defId: 'none', position: [0, 0], rotation: 0 } as never;
    m.freeforms = { ff: { id: 'ff', vertices: [[30000, 0, 0], [31000, 0, 0], [31000, 1000, 0], [30000, 1000, 0]], faces: [{ loop: [0, 1, 2, 3] }] } };
    m.plants = { pl: { id: 'pl', speciesId: 'generic-tree', form: 'tree', position: [32000, 8000], height: 8000, spread: 6000, seed: 1 } };
    m.lamps = { la: { id: 'la', kind: 'point', position: [15000, -3000], height: 2100, output: 800, temperature: 2700 } };
    const ids = { lamp: 'la', stair, structural: column, roof, railing, importedModel: 'im', freeform: 'ff', plant: 'pl', terrain: 't' };
    return { m, ids };
  };
  const KINDS = ['stair', 'structural', 'roof', 'railing', 'importedModel', 'freeform', 'plant', 'lamp', 'terrain'] as const;

  it('each picks as itself at top level', () => {
    const { m, ids } = site();
    for (const kind of KINDS)
      expect(pickCandidate3d(m, { kind, id: ids[kind] }, TOP), kind).toEqual({ kind, id: ids[kind] });
  });

  it('the plan picks the same kinds over the same elements', () => {
    const { m, ids } = site();
    const plan = (p: Vec2) => pickCandidatesAt(m, p, 50, null, null, LEVEL_0_ID).map((r) => r.candidate);
    const stairIn = resolveStair(m, m.stairs![ids.stair]).plan.footprint[0];
    const centre = (r: Vec2[]): Vec2 => [r.reduce((a, p) => a + p[0], 0) / r.length, r.reduce((a, p) => a + p[1], 0) / r.length];
    expect(plan(centre(stairIn as Vec2[]))).toContainEqual({ kind: 'stair', id: ids.stair });
    expect(plan([8000, 8000])).toContainEqual({ kind: 'structural', id: ids.structural });
    expect(plan([23000, 2500])).toContainEqual({ kind: 'roof', id: ids.roof });
    expect(plan([13000, 12000])).toContainEqual({ kind: 'railing', id: ids.railing });
    expect(plan([30500, 500])).toContainEqual({ kind: 'freeform', id: ids.freeform });
    expect(plan([33000, 8000])).toContainEqual({ kind: 'plant', id: ids.plant });
    expect(plan([15050, -3000])).toContainEqual({ kind: 'lamp', id: ids.lamp });
    expect(plan([25000, 25000])).toContainEqual({ kind: 'terrain', id: ids.terrain });
  });

  it('inside an open group, a terrain context or a member focus none of them picks', () => {
    const { m, ids } = site();
    for (const ctx of [
      { ...TOP, activeGroupId: 'g' },
      { ...TOP, activeTerrainId: 't' },
      { ...TOP, focusMemberId: 'member' },
    ])
      for (const kind of KINDS) expect(pickCandidate3d(m, { kind, id: ids[kind] }, ctx), kind).toBeNull();
  });

  it('a locked layer or a missing record selects nothing', () => {
    const { m, ids } = site();
    m.stairs![ids.stair].layerId = 'L';
    m.structuralMembers![ids.structural].layerId = 'L';
    m.roofs![ids.roof].layerId = 'L';
    m.railings![ids.railing].layerId = 'L';
    m.importedModels.im.layerId = 'L';
    m.freeforms!.ff.layerId = 'L';
    m.plants!.pl.layerId = 'L';
    m.lamps!.la.layerId = 'L';
    m.terrains.t.layerId = 'L';
    const locked = { ...TOP, lockedLayerIds: { L: true } };
    for (const kind of KINDS) {
      expect(pickCandidate3d(m, { kind, id: ids[kind] }, locked), kind).toBeNull();
      expect(pickCandidate3d(m, { kind, id: 'missing' }, TOP), kind).toBeNull();
    }
  });
});

describe('pickCandidate3d: a free form open for editing in place', () => {
  const site = () => {
    const m = emptyModel();
    const quad = (x: number) => ({ vertices: [[x, 0, 0], [x + 1000, 0, 0], [x + 1000, 1000, 0], [x, 1000, 0]] as [number, number, number][], faces: [{ loop: [0, 1, 2, 3] }] });
    m.freeforms = { a: { id: 'a', ...quad(0) }, b: { id: 'b', ...quad(5000) } };
    const wall = createWall(m, [[0, 5000], [4000, 5000]], 'W');
    const stair = createStair(m, { position: [10000, 1000], rotation: 0, levelId: LEVEL_0_ID });
    return { m, wall, stair };
  };
  const EDIT: Pick3dContext = { ...TOP, freeformEditId: 'a' };

  it('outside edit mode a free form picks as a unit, with or without a face on the target', () => {
    const { m } = site();
    expect(pickCandidate3d(m, { kind: 'freeform', id: 'a' }, TOP)).toEqual({ kind: 'freeform', id: 'a' });
    expect(pickCandidate3d(m, { kind: 'freeform', id: 'a', face: 0 }, TOP)).toEqual({ kind: 'freeform', id: 'a' });
    expect(pickCandidate3d(m, { kind: 'freeform', id: 'a', face: 0 }, { ...TOP, freeformEditId: null })).toEqual({ kind: 'freeform', id: 'a' });
  });

  it('in edit mode the free form picks as the face under the cursor', () => {
    const { m } = site();
    expect(pickCandidate3d(m, { kind: 'freeform', id: 'a', face: 0 }, EDIT)).toEqual({ kind: 'freeformFace', id: 'a', face: 0 });
  });

  it('in edit mode an edge on the target wins over the face, with or without one, its indices in order', () => {
    const { m } = site();
    expect(pickCandidate3d(m, { kind: 'freeform', id: 'a', face: 0, edge: [2, 1] }, EDIT)).toEqual({ kind: 'freeformEdge', id: 'a', a: 1, b: 2 });
    expect(pickCandidate3d(m, { kind: 'freeform', id: 'a', edge: [0, 3] }, EDIT)).toEqual({ kind: 'freeformEdge', id: 'a', a: 0, b: 3 });
    // Outside edit mode the free form is one unit, and another free form's edge picks nothing in it.
    expect(pickCandidate3d(m, { kind: 'freeform', id: 'a', edge: [0, 1] }, TOP)).toEqual({ kind: 'freeform', id: 'a' });
    expect(pickCandidate3d(m, { kind: 'freeform', id: 'b', edge: [0, 1] }, EDIT)).toBeNull();
  });

  it('in edit mode nothing else picks: another free form, a target with no face, a wall, a stair, a missing record', () => {
    const { m, wall, stair } = site();
    const others: Solid3dTarget[] = [
      { kind: 'freeform', id: 'b', face: 0 },
      { kind: 'freeform', id: 'b' },
      { kind: 'freeform', id: 'a' },
      { kind: 'wall', id: wall },
      { kind: 'stair', id: stair },
    ];
    for (const t of others) expect(pickCandidate3d(m, t, EDIT), JSON.stringify(t)).toBeNull();
    expect(pickCandidate3d(m, { kind: 'freeform', id: 'gone', face: 0 }, { ...TOP, freeformEditId: 'gone' })).toBeNull();
  });

  it('the store context carries freeformEditId (absent reads as none)', () => {
    const { m } = site();
    useStore.setState({ model: m });
    expect(pick3dContextOf(useStore.getState()).freeformEditId).toBeNull();
    expect(pick3dContextOf({ ...useStore.getState(), freeformEditId: 'a' }).freeformEditId).toBe('a');
  });
});

describe('booleanTarget3d: beams and columns', () => {
  it('a member is its own structural target; an unknown id or a model without members gives null', () => {
    const m: SceneModel = emptyModel();
    const column = createStructuralMember(m, { kind: 'column', position: [0, 0] });
    const beam = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [3000, 0] });
    expect(booleanTarget3d(m, column)).toEqual({ kind: 'structural', id: column });
    expect(booleanTarget3d(m, beam)).toEqual({ kind: 'structural', id: beam });
    expect(pickCandidate3d(m, booleanTarget3d(m, beam)!, TOP)).toEqual({ kind: 'structural', id: beam });
    expect(booleanTarget3d(m, 'missing')).toBeNull();
    const bare: SceneModel = emptyModel();
    delete bare.structuralMembers;
    expect(() => booleanTarget3d(bare, column)).not.toThrow();
    expect(booleanTarget3d(bare, column)).toBeNull();
  });
});
