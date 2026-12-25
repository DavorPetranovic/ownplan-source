// @vitest-environment jsdom
/**
 * Walls stored as individual segments (v77, Phase 2): the load migration that
 * splits pre-v77 chains and remaps everything naming a run, the node drag rule,
 * "Select connected", node insert / delete as split / merge, and the wall tool
 * emitting one wall per run in one commit.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  emptyModel,
  createWall,
  createOpening,
  serializeModel,
  deserializeModel,
  resolveWallBands,
  splitMultiRunWalls,
  splitWallAt,
  openingAcrossSplit,
  anchorPos,
  deleteWallNode,
  reprojectOpenings,
  moveWallNode,
  connectedWallIds,
  writeAnchorPoint,
  SCHEMA_VERSION,
  type SceneModel,
} from '@core/index';
import { polyBool } from '../src/core/blocks/polygon-boolean-2d';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

type Vec2 = [number, number];
type Poly = { outer: Vec2[]; holes: Vec2[][] };

const ringArea = (r: Vec2[]): number => {
  let a = 0;
  for (let i = 0; i < r.length; i++) a += r[i][0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * r[i][1];
  return Math.abs(a / 2);
};
const polyArea = (ps: Poly[]): number => ps.reduce((t, p) => t + ringArea(p.outer) - p.holes.reduce((h, r) => h + ringArea(r), 0), 0);
const unionArea = (m: SceneModel): number => {
  const ps = [...resolveWallBands(m).values()].flatMap((b) => b.polys as Poly[]);
  let acc: Poly[] = [];
  for (const p of ps) {
    const r = polyBool('union', acc.length ? acc : [p], [p]);
    if (!r.ok) throw new Error('union failed');
    acc = r.value as Poly[];
  }
  return polyArea(acc);
};
const sumArea = (m: SceneModel): number => polyArea([...resolveWallBands(m).values()].flatMap((b) => b.polys as Poly[]));

/**
 * A pre-v77 plan: an L chain whose second run is an arc, a closed room chain,
 * a lone wall; openings on several runs, a line glue and a point glue on chain
 * runs, a solid op cutting the room chain and one where the room is the cutter.
 */
const fixture = () => {
  const m = emptyModel();
  const L = createWall(m, [[0, 0], [5000, 0], [5000, 4000], [9000, 4000]], 'Wall 1', { thickness: 200, sweeps: [0, 0.6, 0] });
  const room = createWall(m, [[20000, 0], [24000, 0], [24000, 3000], [20000, 3000], [20000, 0]], 'Wall 2', {
    thickness: 300,
    justification: 'left',
  });
  const lone = createWall(m, [[30000, 0], [30000, 5000]], 'Wall 3', { thickness: 100 });
  m.walls[room].materialId = 'mat-brick';
  const d1 = createOpening(m, { wallId: L, segIndex: 0, distance: 1000, width: 900, kind: 'door' })!;
  const w1 = createOpening(m, { wallId: L, segIndex: 2, distance: 500, width: 1200, kind: 'window' })!;
  const d2 = createOpening(m, { wallId: room, segIndex: 3, distance: 1000, width: 900, kind: 'door' })!;
  const d3 = createOpening(m, { wallId: lone, segIndex: 0, distance: 2000, width: 900, kind: 'door' })!;
  m.glues.g1 = {
    id: 'g1',
    type: 'line',
    a: { kind: 'wall', wallId: room, segIndex: 2 },
    b: { kind: 'wall', wallId: lone, segIndex: 0 },
    gap: 0,
    sideA: 'left',
    sideB: 'right',
  } as never;
  m.glues.g2 = {
    id: 'g2',
    type: 'point',
    a: { kind: 'wallVertex', wallId: L, index: 1 },
    b: { kind: 'wallVertex', wallId: L, index: 3 },
    offset: [4000, 4000],
  } as never;
  m.solidOps.op1 = { id: 'op1', operation: 'subtract', targetId: room, operatorIds: [lone] };
  m.solidOps.op2 = { id: 'op2', operation: 'subtract', targetId: lone, operatorIds: [room] };
  return { m, L, room, lone, d1, w1, d2, d3 };
};

/** The fixture saved as a v76 file (chains), then loaded by this build. */
const loadAsV76 = (m: SceneModel): SceneModel => {
  const raw = JSON.parse(serializeModel(m));
  raw.version = 76;
  return deserializeModel(JSON.stringify(raw));
};

describe('v77 migration: chains load as one wall per run', () => {
  it('splits every multi-run wall in place, keeping order, properties and arcs', () => {
    const { m, L, room, lone } = fixture();
    const back = loadAsV76(m);
    expect(back.version).toBe(SCHEMA_VERSION);
    const ids = Object.keys(back.walls);
    expect(ids).toEqual([L, `${L}.2`, `${L}.3`, room, `${room}.2`, `${room}.3`, `${room}.4`, lone]);
    for (const w of Object.values(back.walls)) expect(w.baseline).toHaveLength(2);
    // Names: "Wall 1" -> "Wall 1.1", "Wall 1.2", ...; a lone wall keeps its name.
    expect(ids.map((id) => back.walls[id].name)).toEqual([
      'Wall 1.1', 'Wall 1.2', 'Wall 1.3', 'Wall 2.1', 'Wall 2.2', 'Wall 2.3', 'Wall 2.4', 'Wall 3',
    ]);
    // Runs of one chain share a chain tag; the lone wall has none.
    expect(new Set([L, `${L}.2`, `${L}.3`].map((id) => back.walls[id].chainId))).toEqual(new Set([L]));
    expect(back.walls[`${room}.4`].chainId).toBe(room);
    expect(back.walls[lone].chainId).toBeUndefined();
    // Properties copy to every run; the arc run keeps its sweep as segment 0.
    expect(back.walls[`${room}.3`]).toMatchObject({ thickness: 300, justification: 'left', materialId: 'mat-brick' });
    expect(back.walls[`${L}.2`].baselineArcs).toEqual([{ segment: 0, sweep: 0.6 }]);
    expect(back.walls[L].baselineArcs).toBeUndefined();
    expect(back.walls[`${L}.2`].baseline).toEqual([[5000, 0], [5000, 4000]]);
    // The room's last run closes it back to the first corner.
    expect(back.walls[`${room}.4`].baseline).toEqual([[20000, 3000], [20000, 0]]);
  });

  it('remaps openings to the run’s wall at segIndex 0, same distance', () => {
    const { m, L, room, lone, d1, w1, d2, d3 } = fixture();
    const back = loadAsV76(m);
    expect(back.openings![d1]).toMatchObject({ wallId: L, segIndex: 0, distance: 1000 });
    expect(back.openings![w1]).toMatchObject({ wallId: `${L}.3`, segIndex: 0, distance: 500 });
    expect(back.openings![d2]).toMatchObject({ wallId: `${room}.4`, segIndex: 0, distance: 1000 });
    expect(back.openings![d3]).toMatchObject({ wallId: lone, segIndex: 0, distance: 2000 });
  });

  it('remaps glue anchors: a wall run to its wall, a vertex to the matching end', () => {
    const { m, L, room, lone } = fixture();
    const back = loadAsV76(m);
    expect(back.glues.g1.a).toEqual({ kind: 'wall', wallId: `${room}.3`, segIndex: 0 });
    expect(back.glues.g1.b).toEqual({ kind: 'wall', wallId: lone, segIndex: 0 });
    // Vertex 1 starts run 1; vertex 3 is the chain's last vertex, the end of run 2.
    expect(back.glues.g2.a).toEqual({ kind: 'wallVertex', wallId: `${L}.2`, index: 0 });
    expect(back.glues.g2.b).toEqual({ kind: 'wallVertex', wallId: `${L}.3`, index: 1 });
  });

  it('remaps solid ops: a chain target becomes one op per run, a chain cutter all its runs', () => {
    const { m, room, lone } = fixture();
    const back = loadAsV76(m);
    const runs = [room, `${room}.2`, `${room}.3`, `${room}.4`];
    const cutsOnRoom = Object.values(back.solidOps).filter((o) => runs.includes(o.targetId));
    expect(cutsOnRoom.map((o) => o.targetId).sort()).toEqual([...runs].sort());
    for (const o of cutsOnRoom) expect(o.operatorIds).toEqual([lone]);
    expect(back.solidOps.op1.targetId).toBe(room); // the first run keeps the op's id
    expect(back.solidOps.op2).toMatchObject({ targetId: lone, operatorIds: runs });
  });

  it('round-trips: a v77 save loads unchanged (the migration is idempotent)', () => {
    const { m } = fixture();
    const once = loadAsV76(m);
    const twice = deserializeModel(serializeModel(once));
    expect(twice.walls).toEqual(once.walls);
    expect(twice.openings).toEqual(once.openings);
    expect(twice.glues).toEqual(once.glues);
    expect(twice.solidOps).toEqual(once.solidOps);
    expect(splitMultiRunWalls(twice).size).toBe(0);
  });

  it('the plan resolves to the same body: no overlap, same area as the chains', () => {
    const { m } = fixture();
    const back = loadAsV76(m);
    expect(sumArea(back) - unionArea(back)).toBeLessThan(1); // no double volume at the new corners
    expect(unionArea(back)).toBeCloseTo(unionArea(m), 0);
  });
});

describe('node drag: a wall end carries every end on its node', () => {
  const roomPlan = () => {
    const m = emptyModel();
    createWall(m, [[0, 0], [4000, 0], [4000, 3000], [0, 3000], [0, 0]], 'R', { thickness: 200 });
    createWall(m, [[4000, 0], [8000, 0]], 'X', { thickness: 200 });
    const ids = Object.keys(m.walls);
    splitMultiRunWalls(m);
    return { m, room: Object.keys(m.walls).filter((id) => id !== ids[1]), extra: ids[1] };
  };

  it('moves the joined ends together (within 1 mm)', () => {
    const { m, room, extra } = roomPlan();
    m.walls[extra].baseline[0] = [4000.6, 0]; // 0.6 mm off: still on the node
    moveWallNode(m, room[0], 1, 500, 200);
    expect(m.walls[room[0]].baseline[1]).toEqual([4500, 200]);
    expect(m.walls[room[1]].baseline[0]).toEqual([4500, 200]);
    expect(m.walls[extra].baseline[0]).toEqual([4500, 200]);
  });

  it('detach moves only the dragged end', () => {
    const { m, room } = roomPlan();
    moveWallNode(m, room[0], 1, 500, 200, true);
    expect(m.walls[room[0]].baseline[1]).toEqual([4500, 200]);
    expect(m.walls[room[1]].baseline[0]).toEqual([4000, 0]);
  });

  it('through the store: Alt on the commit detaches, a plain commit carries', () => {
    const { m, room } = roomPlan();
    useStore.setState({ model: m });
    useStore.setState({ move: { target: { kind: 'wallVertex', wallId: room[0], index: 1 }, base: [4000, 0], dx: 100, dy: 0, keyboard: true } });
    s().commitMove();
    expect(s().model.walls[room[1]].baseline[0]).toEqual([4100, 0]);
    useStore.setState({ move: { target: { kind: 'wallVertex', wallId: room[0], index: 1 }, base: [4100, 0], dx: 100, dy: 0, keyboard: true } });
    s().commitMove({ detach: true });
    expect(s().model.walls[room[0]].baseline[1]).toEqual([4200, 0]);
    expect(s().model.walls[room[1]].baseline[0]).toEqual([4100, 0]);
  });

  it('a glued wall end (point glue writer) carries the joined ends', () => {
    const { m, room } = roomPlan();
    writeAnchorPoint(m, { kind: 'wallVertex', wallId: room[1], index: 0 }, [4000, -300]);
    expect(m.walls[room[0]].baseline[1]).toEqual([4000, -300]);
  });
});

describe('select connected', () => {
  it('follows end-to-end joins on the storey, not a wall ending on another’s side', () => {
    const m = emptyModel();
    createWall(m, [[0, 0], [4000, 0], [4000, 3000], [0, 3000], [0, 0]], 'R', { thickness: 200 });
    const t = createWall(m, [[2000, 0], [2000, -2000]], 'T', { thickness: 200 }); // a T onto the room's side
    const far = createWall(m, [[9000, 0], [9000, 1000]], 'F', { thickness: 200 });
    const roomId = Object.keys(m.walls)[0];
    splitMultiRunWalls(m);
    const runs = Object.keys(m.walls).filter((id) => id !== t && id !== far);
    expect(runs).toHaveLength(4);
    expect(connectedWallIds(m, roomId).sort()).toEqual([...runs].sort());
    expect(connectedWallIds(m, t)).toEqual([t]);

    useStore.setState({ model: m });
    s().selectConnectedWalls(runs[2]);
    expect(s().multiSelection.map((r) => r.id).sort()).toEqual([...runs].sort());
  });
});

describe('node insert and delete: split and merge', () => {
  it('a curved wall splits at its arc midpoint into two arcs of half the sweep', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [2000, 0]], 'A', { sweeps: [Math.PI / 2] });
    const nid = splitWallAt(m, id, 0)!;
    expect(m.walls[id].baselineArcs).toEqual([{ segment: 0, sweep: Math.PI / 4 }]);
    expect(m.walls[nid].baselineArcs).toEqual([{ segment: 0, sweep: Math.PI / 4 }]);
    expect(m.walls[nid].baseline[0]).toEqual(m.walls[id].baseline[1]);
    // The node lies on the old arc (radius 1000 sqrt 2 about (1000, 1000)).
    const [x, y] = m.walls[id].baseline[1];
    expect(Math.hypot(x - 1000, y - 1000)).toBeCloseTo(1000 * Math.SQRT2, 6);
    expect(m.walls[nid].name).toBe('A.2');
    expect(m.walls[nid].chainId).toBe(id);
  });

  it('a split carries glue, openings and solid ops onto the second half', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [4000, 0]], 'A');
    const cutter = createWall(m, [[1000, -500], [1000, 500]], 'C');
    const door = createOpening(m, { wallId: id, segIndex: 0, distance: 3000, width: 800, kind: 'door' })!;
    m.glues.g = { id: 'g', type: 'point', a: { kind: 'wallVertex', wallId: id, index: 1 }, b: { kind: 'wallVertex', wallId: cutter, index: 1 }, offset: [0, 0] };
    m.solidOps.op = { id: 'op', operation: 'subtract', targetId: id, operatorIds: [cutter] };
    const nid = splitWallAt(m, id, 0)!;
    expect(m.openings![door]).toMatchObject({ wallId: nid, segIndex: 0, distance: 1000 });
    expect(m.glues.g.a).toEqual({ kind: 'wallVertex', wallId: nid, index: 1 });
    expect(Object.values(m.solidOps).map((o) => o.targetId).sort()).toEqual([id, nid].sort());
  });
});

describe('review findings on Phase 2 (2026-11-13)', () => {
  it('a split refuses a node through an opening (it would fit on neither half)', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [4000, 0]], 'A');
    // Centre 2050: was moved onto the second half with distance -350.
    const door = createOpening(m, { wallId: id, segIndex: 0, distance: 1650, width: 800, kind: 'door' })!;
    expect(openingAcrossSplit(m, id, 0)?.id).toBe(door);
    const before = structuredClone(m);
    expect(splitWallAt(m, id, 0)).toBeNull();
    expect(m).toEqual(before);
    // A door centred exactly on the midpoint is refused the same way.
    m.openings![door].distance = 1600;
    expect(splitWallAt(m, id, 0)).toBeNull();
    // A door that ends on the node is clear of it.
    m.openings![door].distance = 1200;
    expect(openingAcrossSplit(m, id, 0)).toBeNull();
  });

  it('insert node through an opening: refused with a notice, nothing changes', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [4000, 0]], 'A');
    createOpening(m, { wallId: id, segIndex: 0, distance: 1650, width: 800, kind: 'door' });
    useStore.setState({ model: m });
    const past = s().history.past.length;
    s().insertWallSegmentNode(id, 0);
    expect(Object.keys(s().model.walls)).toEqual([id]);
    expect(s().history.past.length).toBe(past);
    expect(s().notice).toMatch(/Insert node refused: door .* spans the new node/);
  });

  it('the migration keeps a vertex glue on its point when a repeated point (zero-length run) comes before it', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [1000, 0], [1000, 0], [1000, 1000], [1000, 1000]], 'W');
    const other = createWall(m, [[5000, 0], [6000, 0]], 'O');
    const anchors = [0, 1, 2, 3, 4].map((index) => ({ kind: 'wallVertex' as const, wallId: id, index }));
    anchors.forEach((a, i) => {
      m.glues[`g${i}`] = { id: `g${i}`, type: 'point', a, b: { kind: 'wallVertex', wallId: other, index: 0 }, offset: [0, 0] };
    });
    const before = anchors.map((a) => anchorPos(m, a));
    splitMultiRunWalls(m);
    const after = anchors.map((_, i) => anchorPos(m, m.glues[`g${i}`].a));
    expect(after).toEqual(before);
  });

  it('select connected stays fast on a large room grid (linear, not quadratic)', { retry: 3 }, () => {
    const m = emptyModel();
    const N = 64; // 64 x 64 rooms of 3 m: 8320 walls, all joined end to end
    for (let i = 0; i <= N; i++)
      for (let j = 0; j < N; j++) {
        createWall(m, [[j * 3000, i * 3000], [(j + 1) * 3000, i * 3000]], `H${i}.${j}`);
        createWall(m, [[i * 3000, j * 3000], [i * 3000, (j + 1) * 3000]], `V${i}.${j}`);
      }
    const first = Object.keys(m.walls)[0];
    const t0 = performance.now();
    const ids = connectedWallIds(m, first);
    const ms = performance.now() - t0;
    expect(ids).toHaveLength(2 * N * (N + 1));
    expect(ms).toBeLessThan(1000); // the storey rescan per wall took seconds here
  });

  it('deleting a node between two different walls removes only that wall (no silent merge)', () => {
    const m = emptyModel();
    const k = createWall(m, [[0, 0], [3000, 0]], 'K', { thickness: 200 });
    const d = createWall(m, [[3000, 0], [3000, 2000]], 'D', { thickness: 400 });
    expect(deleteWallNode(m, k, 1)).toBeNull();
    expect(Object.keys(m.walls)).toEqual([d]);
    expect(m.walls[d]).toMatchObject({ thickness: 400, baseline: [[3000, 0], [3000, 2000]] });
    // A different material or pen counts too.
    const m2 = emptyModel();
    const a = createWall(m2, [[0, 0], [3000, 0]], 'A');
    const b = createWall(m2, [[3000, 0], [6000, 0]], 'B');
    m2.walls[b].materialId = 'mat-brick';
    expect(deleteWallNode(m2, a, 1)).toBeNull();
    expect(Object.keys(m2.walls)).toEqual([b]);
  });

  it('deleting a node between two walls of the same properties merges them', () => {
    const m = emptyModel();
    const a = createWall(m, [[0, 0], [3000, 0]], 'A', { justification: 'left' });
    // Drawn the other way round: its right is A's left, so it matches.
    createWall(m, [[6000, 0], [3000, 0]], 'B', { justification: 'right' });
    expect(deleteWallNode(m, a, 1)).toBe(a);
    expect(Object.keys(m.walls)).toEqual([a]);
    expect(m.walls[a].baseline).toEqual([[0, 0], [6000, 0]]);
    // Same justification on opposite directions puts the bands on opposite sides: no merge.
    const m2 = emptyModel();
    const c = createWall(m2, [[0, 0], [3000, 0]], 'C', { justification: 'left' });
    createWall(m2, [[6000, 0], [3000, 0]], 'D', { justification: 'left' });
    expect(deleteWallNode(m2, c, 1)).toBeNull();
  });

  it('a commit that moves an opening onto another wall checks that it fits there', () => {
    const m = emptyModel();
    const a = createWall(m, [[0, 0], [4000, 0]], 'A');
    const b = createWall(m, [[0, 1000], [1000, 1000]], 'B');
    const door = createOpening(m, { wallId: a, segIndex: 0, distance: 1650, width: 800, kind: 'door' })!;
    const after = structuredClone(m);
    after.openings![door].wallId = b; // 1650 + 800 does not fit on the 1000 mm wall B
    expect(reprojectOpenings(m, after)).toMatch(/Edit refused: door .* would no longer fit/);
  });
});

describe('the wall tool draws one wall per run, in one commit', () => {
  it('a three-point chain makes two walls of one chain, one undo step', () => {
    s().startDrawWall();
    s().addDrawPoint([0, 0]);
    s().addDrawPoint([3000, 0]);
    s().addDrawPoint([3000, 2000]);
    const before = s().history.past.length;
    s().closeDraw();
    const walls = Object.values(s().model.walls);
    expect(walls).toHaveLength(2);
    expect(walls[0].baseline).toEqual([[0, 0], [3000, 0]]);
    expect(walls[1].baseline).toEqual([[3000, 0], [3000, 2000]]);
    expect(walls[0].chainId).toBe(walls[0].id);
    expect(walls[1].chainId).toBe(walls[0].id);
    expect(s().history.past.length).toBe(before + 1);
    s().undo();
    expect(Object.keys(s().model.walls)).toHaveLength(0);
  });
});
