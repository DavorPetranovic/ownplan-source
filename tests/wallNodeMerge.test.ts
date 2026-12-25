// @vitest-environment jsdom
/**
 * "Delete node" and "Insert node" keep the world: a door's hinge and swing, the
 * side a typed opening faces, the outside face of a typed wall and the place of
 * a wall-mounted object do not depend on which way a wall was drawn, and every
 * record that names a wall follows it through a split and a merge
 * (core/wall/rehost.ts).
 */
import './ui/indexedDBStub'; // must load before @state/store
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  anchorPos,
  createGlue,
  createOpening,
  createWall,
  deleteWallNode,
  emptyModel,
  openingSpanPoints,
  profileRing,
  splitWallAt,
  syncFootings,
  wallMeshes,
  type Id,
  type SceneModel,
  type WallOpening,
} from '@core/index';
import { doorSwings, openingPlanSymbol } from '@core/wall/openings';
import { wallHostTransform } from '@core/objectTypes/wallHost';
import { openingHostFrame, hostFramePoint } from '@core/openingObjects/hostFrame';
import { WALL_DEPENDENTS } from '@core/wall/rehost';
import type { Vec2 } from '@core/geometry/vec2';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const round = (x: number): number => Math.round(x * 1000) / 1000 + 0;
const pt = (p: readonly number[]): number[] => p.map(round);

/** A wall A [0..3000] and a wall B [3000..6000] drawn back toward it. */
const pair = (opts: { just?: 'left' | 'right' | 'center'; newer?: 'reversed' | 'same' } = {}) => {
  const m = emptyModel();
  const just = opts.just ?? 'left';
  const flip = { left: 'right', right: 'left', center: 'center' } as const;
  const a = createWall(m, [[0, 0], [3000, 0]], 'A', { justification: just, thickness: 200 });
  const b = opts.newer === 'same'
    ? createWall(m, [[3000, 0], [6000, 0]], 'B', { justification: just, thickness: 200 })
    : createWall(m, [[6000, 0], [3000, 0]], 'B', { justification: flip[just], thickness: 200 });
  return { m, a, b };
};

const FLAGS = [
  {},
  { flipHinge: true },
  { flipSwing: true },
  { flipHinge: true, flipSwing: true },
] as const;

/** Plan look of an opening in world terms: its leaves, its symbol points (order aside) and its 3D frame corners. */
const look = (m: SceneModel, o: WallOpening) => {
  const f = openingHostFrame(m, o)!;
  const sym = openingPlanSymbol(m, o)!;
  const sortPts = (xs: Vec2[][]) => xs.map((l) => l.map((p) => pt(p).join(',')).sort().join(' ')).sort();
  return {
    leaves: doorSwings(m, o).map((x) => x.leaf.map(pt)).sort(),
    solid: sortPts(sym.solid),
    origin: pt(hostFramePoint(f, 0, 0, 0)),
    xy: pt(hostFramePoint(f, 100, 50, 10)),
  };
};

describe('Delete node between walls drawn in opposite directions', () => {
  for (const just of ['left', 'right', 'center'] as const)
    for (const flags of FLAGS)
      it(`keeps hinge, swing and facing of a door on the newer wall (${just}, ${JSON.stringify(flags)})`, () => {
        const { m, a, b } = pair({ just });
        const id = createOpening(m, { wallId: b, segIndex: 0, distance: 500, width: 900, kind: 'door' })!;
        Object.assign(m.openings![id], flags);
        const before = look(m, m.openings![id]);
        useStore.setState({ model: m });
        s().deleteWallVertex(a, 1);
        expect(s().model.walls[a].baseline).toEqual([[0, 0], [6000, 0]]);
        expect(Object.keys(s().model.walls)).toEqual([a]);
        expect(look(s().model, s().model.openings![id])).toEqual(before);
        s().undo();
        expect(Object.keys(s().model.walls)).toHaveLength(2);
        expect(look(s().model, s().model.openings![id])).toEqual(before);
      });

  it('keeps every opening when the kept wall is the one whose start is the node', () => {
    const m = emptyModel();
    const a = createWall(m, [[3000, 0], [6000, 0]], 'A'); // older: starts on the node
    const b = createWall(m, [[3000, 0], [0, 0]], 'B'); // newer: runs away from it
    const ids = [a, b].map((wallId) => createOpening(m, { wallId, segIndex: 0, distance: 1500, width: 900, kind: 'door' })!);
    const before = ids.map((id) => look(m, m.openings![id]));
    useStore.setState({ model: m });
    s().deleteWallVertex(b, 0);
    expect(s().model.walls[a].baseline).toEqual([[0, 0], [6000, 0]]);
    expect(ids.map((id) => look(s().model, s().model.openings![id]))).toEqual(before);
  });

  it('keeps an opening that ends exactly on the far end of an odd-length wall', () => {
    const m = emptyModel();
    const u: Vec2 = [Math.cos(0.3), Math.sin(0.3)];
    const at = (t: number): Vec2 => [u[0] * t, u[1] * t];
    const a = createWall(m, [at(0), at(1000)], 'A');
    const b = createWall(m, [at(1000), at(3333.333)], 'B');
    const len = Math.hypot(m.walls[b].baseline[1][0] - m.walls[b].baseline[0][0], m.walls[b].baseline[1][1] - m.walls[b].baseline[0][1]);
    const id = createOpening(m, { wallId: b, segIndex: 0, distance: len - 900, width: 900, kind: 'window' })!;
    useStore.setState({ model: m });
    s().deleteWallVertex(a, 1);
    expect(Object.keys(s().model.walls)).toEqual([a]);
    expect(s().model.openings![id]).toMatchObject({ wallId: a, width: 900 });
  });

  it('keeps an opening against the far end of a wall 0.6 mm out of line', () => {
    const m = emptyModel();
    const a = createWall(m, [[0, 0], [3000, 0.6]], 'A');
    const b = createWall(m, [[6000, 0], [3000, 0.6]], 'B');
    const ids = [a, b].map((wallId, i) => createOpening(m, { wallId, segIndex: 0, distance: i ? 0 : 100, width: 900, kind: 'window' })!);
    useStore.setState({ model: m });
    s().deleteWallVertex(a, 1);
    expect(Object.keys(s().model.walls)).toEqual([a]);
    expect(ids.map((id) => Math.round(s().model.openings![id].distance ?? NaN))).toEqual([100, 5100]);
  });

  it('merges typed walls whose skins face the same way, and keeps the outside face', () => {
    const { m, a, b } = pair();
    m.wallTypes = {
      wt: { id: 'wt', name: 'Brick veneer', mark: 'WT1', core: [1, 1], skins: [
        { name: 'Brick', thickness: 110, function: 'finish' },
        { name: 'Stud', thickness: 90, function: 'structure' },
      ] },
    };
    Object.assign(m.walls[a], { wallTypeId: 'wt' });
    Object.assign(m.walls[b], { wallTypeId: 'wt', typeFlipped: true });
    expect(deleteWallNode(m, a, 1)).toBe(a);
    expect(m.walls[a].typeFlipped).toBeUndefined();
    expect(m.walls[a].baseline).toEqual([[0, 0], [6000, 0]]);
    // Skins facing opposite ways: not the same wall, so no merge.
    const p2 = pair();
    p2.m.wallTypes = m.wallTypes;
    Object.assign(p2.m.walls[p2.a], { wallTypeId: 'wt' });
    Object.assign(p2.m.walls[p2.b], { wallTypeId: 'wt' });
    expect(deleteWallNode(p2.m, p2.a, 1)).toBeNull();
  });

  it('keeps a wall-mounted object on its face and spot', () => {
    for (const side of ['left', 'right'] as const) {
      const { m, a, b } = pair();
      m.componentDefs.d = { id: 'd', name: 'Basin', memberIds: [] };
      const host = { wallId: b, side, along: 1000, gap: 20 };
      const transform = wallHostTransform(m, host)!;
      m.groups.g = { id: 'g', name: 'Basin', defId: 'd', transform, wallMount: true, wallHost: host };
      useStore.setState({ model: m });
      s().deleteWallVertex(a, 1);
      const g = s().model.groups.g;
      expect(g.wallHost).toMatchObject({ wallId: a, along: 5000, gap: 20, side: side === 'left' ? 'right' : 'left' });
      expect(pt(g.transform.position)).toEqual(pt(transform.position));
      expect(round(Math.cos(g.transform.rotation - transform.rotation))).toBe(1);
    }
  });
});

describe('Delete node refuses what it cannot merge in place', () => {
  const refused = (m: SceneModel, wallId: Id, index: number) => {
    const snapshot = structuredClone(m);
    expect(deleteWallNode(structuredClone(m), wallId, index)).toBe(wallId);
    const core = structuredClone(m);
    deleteWallNode(core, wallId, index);
    expect(core).toEqual(snapshot);
    useStore.setState({ model: m });
    const past = s().history.past.length;
    s().deleteWallVertex(wallId, index);
    expect(s().model).toEqual(snapshot);
    expect(s().history.past.length).toBe(past);
    expect(s().notice).toMatch(/^Delete node refused/);
  };

  it('an L corner keeps both walls and their openings', () => {
    const m = emptyModel();
    const a = createWall(m, [[0, 0], [4000, 0]], 'A');
    const b = createWall(m, [[4000, 0], [4000, 3000]], 'B');
    createOpening(m, { wallId: a, segIndex: 0, distance: 1000, width: 900, kind: 'door' });
    createOpening(m, { wallId: b, segIndex: 0, distance: 1000, width: 900, kind: 'window' });
    refused(m, a, 1);
  });

  it('a kink past 1 mm, a wall folded back, and curved walls', () => {
    const kink = emptyModel();
    const k = createWall(kink, [[0, 0], [3000, 5]], 'A');
    createWall(kink, [[3000, 5], [6000, 0]], 'B');
    refused(kink, k, 1);
    const fold = emptyModel();
    const f = createWall(fold, [[0, 0], [3000, 0]], 'A');
    createWall(fold, [[3000, 0], [1000, 0]], 'B');
    refused(fold, f, 1);
    const curve = emptyModel();
    const c = createWall(curve, [[0, 0], [2000, 0]], 'A', { sweeps: [Math.PI / 2] });
    splitWallAt(curve, c, 0);
    refused(curve, c, 1);
  });

  it('a kink within 1 mm still merges', () => {
    const m = emptyModel();
    const a = createWall(m, [[0, 0], [3000, 0.6]], 'A');
    createWall(m, [[3000, 0.6], [6000, 0]], 'B');
    expect(deleteWallNode(m, a, 1)).toBe(a);
    expect(m.walls[a].baseline).toEqual([[0, 0], [6000, 0]]);
  });
});

/** One of every record that names a wall, on both walls of a reversed pair. */
const loaded = () => {
  const { m, a, b } = pair();
  const wallIds = [a, b];
  wallIds.forEach((wallId, i) => {
    createOpening(m, { wallId, segIndex: 0, distance: 500, width: 600, kind: 'window', sillHeight: 900 });
    m.componentDefs[`d${i}`] = { id: `d${i}`, name: 'Basin', memberIds: [] };
    const host = { wallId, side: 'left' as const, along: 2500 };
    m.groups[`g${i}`] = { id: `g${i}`, name: 'Basin', defId: `d${i}`, wallMount: true, wallHost: host, transform: wallHostTransform(m, host)! };
    const cutter = createWall(m, [[500 + 3000 * i, -2000], [500 + 3000 * i, -1500]], `Cutter ${i}`);
    m.solidOps[`t${i}`] = { id: `t${i}`, operation: 'subtract', targetId: wallId, operatorIds: [cutter] };
    m.solidOps[`o${i}`] = { id: `o${i}`, operation: 'subtract', targetId: cutter, operatorIds: [wallId] };
    const rail = createWall(m, [[3000 * i, 5000], [3000 * i + 2000, 5000]], `Glued ${i}`);
    createGlue(m, { kind: 'wall', wallId, segIndex: 0 }, { kind: 'wall', wallId: rail, segIndex: 0 }, `line${i}`);
    createGlue(m, { kind: 'wallVertex', wallId, index: 0 }, { kind: 'wallVertex', wallId: rail, index: 0 }, `far${i}`);
    createGlue(m, { kind: 'wallVertex', wallId, index: 1 }, { kind: 'wallVertex', wallId: rail, index: 1 }, `node${i}`);
    m.annotations[`tag${i}`] = { id: `tag${i}`, kind: 'elementTag', position: [1500 + 3000 * i, 800], target: { kind: 'wall', id: wallId } } as never;
  });
  // Strip footings under the two walls only.
  const r = syncFootings(m, null);
  for (const id of r.created) if (!wallIds.includes(m.extrusions[id].footing!.hostId)) delete m.extrusions[id];
  return { m, a, b };
};

/** Every place a value sits in the model, as `path: value` (chain tags are hints, not references). */
const whereIs = (m: SceneModel, id: Id): string[] => {
  const out: string[] = [];
  const walk = (x: unknown, at: string): void => {
    if (x === id) out.push(at);
    else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) if (k !== 'chainId') walk(v, `${at}.${k}`);
  };
  walk(m, '');
  if (m.walls[id]) out.push('.walls');
  return out;
};

describe('everything that names a wall follows it', () => {
  it('a merge leaves nothing naming the absorbed wall and loses nothing but the node', () => {
    const { m, a, b } = loaded();
    const openings = Object.values(m.openings!).map((o) => [o.id, look(m, o)] as const);
    const groups = Object.values(m.groups).map((g) => [g.id, pt(g.transform.position)] as const);
    useStore.setState({ model: m });
    s().deleteWallVertex(a, 1);
    const n = s().model;
    expect(n.walls[b]).toBeUndefined();
    expect(whereIs(n, b)).toEqual([]);
    for (const [id, was] of openings) expect(look(n, n.openings![id])).toEqual(was);
    for (const [id, was] of groups) {
      expect(n.groups[id].wallHost?.wallId).toBe(a);
      expect(pt(n.groups[id].transform.position)).toEqual(was);
    }
    expect(n.annotations.tag1).toMatchObject({ target: { kind: 'wall', id: a } });
    expect(Object.values(n.solidOps).filter((op) => op.targetId === a)).toHaveLength(2);
    expect(Object.values(n.solidOps).filter((op) => op.operatorIds.includes(a))).toHaveLength(2);
    // One strip footing, as long as the merged wall plus half its width each end.
    const strips = Object.values(n.extrusions).filter((ex) => ex.part === 'footing');
    expect(strips.map((ex) => ex.footing!.hostId)).toEqual([a]);
    const xs = profileRing(n, strips[0].outerProfileId).map((p) => p[0]);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([-225, 6225]);
    // Glue at the node is gone; the rest holds its place.
    expect(Object.keys(n.glues).sort()).toEqual(['far0', 'far1', 'line0', 'line1']);
    expect(anchorPos(n, n.glues.far1.a)).toEqual([6000, 0]);
    expect(anchorPos(n, n.glues.far0.a)).toEqual([0, 0]);
    // The walls glued to it did not move.
    for (const w of Object.values(m.walls)) if (w.name.startsWith('Glued')) expect(n.walls[w.id].baseline).toEqual(w.baseline);
    // A later move of the merged wall still carries the glued walls along on their side.
    const side = Object.values(n.walls).find((w) => w.name === 'Glued 1')!;
    useStore.getState().startSelectionMove({ edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [a], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [] } as never);
    s().setMoveBase([0, 0]);
    s().setMoveDelta('y', -300);
    s().commitMove();
    expect(s().model.walls[side.id].baseline.map((p) => p[1])).toEqual([4700, 4700]);
  });

  it('a split and a merge of the same node give back what was there', () => {
    const { m, a } = loaded();
    const first = structuredClone(m);
    const nid = splitWallAt(m, a, 0)!;
    // Both halves keep a footing, and the tag, object and opening sit on the half they stand on.
    const strips = Object.values(m.extrusions).filter((ex) => ex.footing && [a, nid].includes(ex.footing.hostId));
    expect(strips.map((ex) => ex.footing!.hostId).sort()).toEqual([a, nid].sort());
    const span = (ex: (typeof strips)[number]) => {
      const xs = profileRing(m, ex.outerProfileId).map((p) => p[0]);
      return [Math.min(...xs), Math.max(...xs)];
    };
    expect(span(strips.find((ex) => ex.footing!.hostId === a)!)).toEqual([-225, 1725]);
    expect(span(strips.find((ex) => ex.footing!.hostId === nid)!)).toEqual([1275, 3225]);
    expect(m.groups.g0.wallHost).toMatchObject({ wallId: nid, along: 1000 });
    expect(m.glues.node0.a).toEqual({ kind: 'wallVertex', wallId: nid, index: 1 });

    expect(deleteWallNode(m, nid, 0)).toBe(a);
    expect(whereIs(m, nid)).toEqual([]);
    expect(m.walls[a].baseline).toEqual(first.walls[a].baseline);
    expect(m.openings).toEqual(first.openings);
    expect(m.groups).toEqual(first.groups);
    expect(m.glues).toEqual(first.glues);
    expect(m.solidOps).toEqual(first.solidOps);
    expect(m.annotations).toEqual(first.annotations);
    expect(Object.values(m.extrusions).filter((ex) => ex.part === 'footing')).toHaveLength(2);
    expect(wallMeshes(m).length).toBe(wallMeshes(first).length);
  });

  it('a split puts a tag on the half it stands over', () => {
    const { m, a } = pair();
    m.annotations.t1 = { id: 't1', kind: 'elementTag', position: [2600, 800], target: { kind: 'wall', id: a } } as never;
    m.annotations.t2 = { id: 't2', kind: 'elementTag', position: [2600, 800], leaders: [{ points: [[2600, 700], [400, 0]] }], target: { kind: 'wall', id: a } } as never;
    const nid = splitWallAt(m, a, 0)!;
    expect(m.annotations.t1).toMatchObject({ target: { id: nid } });
    expect(m.annotations.t2).toMatchObject({ target: { id: a } });
  });

  it('splits an opening span exactly (a door past the node keeps its place)', () => {
    const { m, a } = pair();
    const id = createOpening(m, { wallId: a, segIndex: 0, distance: 1800, width: 900, kind: 'door' })!;
    const was = openingSpanPoints(m, m.openings![id]);
    splitWallAt(m, a, 0);
    expect(openingSpanPoints(m, m.openings![id])).toEqual(was);
  });

  /**
   * The guard: every field of a src/core types.ts that names a wall (by its
   * name, a 'wall' kind, or a host, support or bearing id) is listed by an
   * entry of WALL_DEPENDENTS or set aside below with its reason. A new record
   * kind with a wall id fails here until core/wall/rehost.ts handles it (and
   * `loaded` above holds one).
   */
  const wallRefs = (text: string): Set<string> => {
    const src = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const found = new Set<string>();
    let owner = '';
    for (const line of src.split('\n')) {
      const decl = /^export (?:interface|type) (\w+)/.exec(line);
      if (decl) owner = decl[1];
      // Any property whose name says wall: wall, walls, wallId, hostWall, wallRef ...
      for (const p of line.matchAll(/\b(\w*[wW]all\w*)\??:/g)) found.add(`${owner}.${p[1]}`);
      // A discriminated reference: the literal 'wall' (a footing's host, a tag's target kind, a glue anchor).
      if (/'wall'/.test(line)) found.add(`${owner}:'wall'`);
      // A solid operand, or an id that hosts, supports or bears the record.
      for (const p of line.matchAll(/\b(targetId|operatorIds|elementIds?|(?:host|support|bearing)\w*)\??:\s*(?:readonly\s+)?(?:Id|string)\b/g))
        found.add(`${owner}.${p[1]}`);
    }
    return found;
  };

  it('the guard sees a wall named in the usual ways', () => {
    const sample = [
      'export interface Probe {',
      '  wall: Id;',
      '  hostWall?: Id;',
      '  walls: Id[];',
      '  readonly wallRef: string;',
      '  supportedBy: Id; // a wall id',
      '  bearingOn?: Id[];',
      '}',
    ].join('\n');
    expect([...wallRefs(sample)].sort()).toEqual(['Probe.bearingOn', 'Probe.hostWall', 'Probe.supportedBy', 'Probe.wall', 'Probe.wallRef', 'Probe.walls']);
  });

  it('every wall-naming field in the core types files has an entry in WALL_DEPENDENTS', () => {
    const core = path.resolve(__dirname, '../src/core');
    const files = fs.readdirSync(core, { recursive: true, encoding: 'utf8' }).filter((f) => path.basename(f) === 'types.ts');
    expect(files.length).toBeGreaterThan(1);
    const found = new Set<string>();
    for (const f of files) for (const r of wallRefs(fs.readFileSync(path.join(core, f), 'utf8'))) found.add(r);
    // Fields the scan finds that name no wall, each with the reason.
    const notWallRefs: Record<string, string> = {
      'SceneModel.walls': 'the wall table itself',
      'SceneModel.wallTypes': 'the wall type table',
      'Wall.wallTypeId': 'a wall type',
      'Group.wallHost': 'an ObjectWallHost, listed by its wallId',
      'Group.wallMount': 'a flag',
      'SpaceObject.wallMount': 'a flag',
      'RoomFinishes.walls': 'finish text',
      'AngleDimAnno.hostViewId': 'a view',
      'DimensionAnno.hostViewId': 'a view',
      'Keynote.hostViewId': 'a view',
      'LevelDimAnno.hostViewId': 'a view',
      'LevelMarkerAnno.hostViewId': 'a view',
      'TextAnno.hostViewId': 'a view',
      'CorrectionAnchor.elementIds': 'review records live outside the model and are never edited',
      'SpaceProfile.hostSpaceId': 'a Space',
      'FreeOpening.wallId': 'always undefined: a free opening names no wall',
      "ScheduleSource:'wall'": 'a kind a schedule lists (v114), no wall id',
    };
    for (const k of Object.keys(notWallRefs)) expect(found, `stale entry ${k}`).toContain(k);
    const listed = WALL_DEPENDENTS.flatMap((d) => d.fields);
    expect([...found].filter((k) => !(k in notWallRefs)).sort()).toEqual([...listed].sort());
    expect(new Set(listed).size).toBe(listed.length);
  });
});
