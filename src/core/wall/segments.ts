/**
 * Walls as individual segments (Phase 2, decided 2026-11-13): one `Wall` per straight
 * or curved run. A chain is a drawing method (one commit, one undo step) and a
 * selection ("Select connected"); in the model every corner is a node between
 * two walls, found by end coincidence within {@link NODE_TOL}.
 *
 * This module holds the pure helpers behind that model:
 *  - {@link splitWallRuns}: one multi-run wall into run walls (the wall tool
 *    and the v77 load migration);
 *  - {@link splitMultiRunWalls}: the v77 migration over a whole model,
 *    remapping everything that names a wall run (openings, glue anchors, solid
 *    operations);
 *  - {@link wallNodeEnds} / {@link moveWallNode}: a node drag moves every wall
 *    end within the tolerance (a detached drag moves only the one end);
 *  - {@link connectedWallIds}: the walls joined end to end with a wall;
 *  - {@link splitWallAt}: the insert-node verb (one wall becomes two);
 *  - {@link deleteWallNode}: the delete-node verb (two walls become one).
 *
 * Split and merge carry what hangs off the walls through one list
 * ({@link rehostWallDependents}, wall/rehost.ts).
 */

import { cloneData } from '../cloneData';
import { LEVEL_0_ID, isFreeOpening, type Anchor, type Id, type SceneModel, type Wall, type WallBaselineArc, type WallOpening } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { isArc, arcMidpoint } from '../geometry/arc';
import { NODE_TOL } from './junctions';
import { rehostWallDependents, type WallPiece } from './rehost';

const near = (a: Vec2, b: Vec2, tol = NODE_TOL): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) <= tol;

/** Baseline run indices of `w` with a real length (a repeated point makes none). */
const realRuns = (w: Wall): number[] => {
  const out: number[] = [];
  for (let i = 0; i + 1 < w.baseline.length; i++) {
    const a = w.baseline[i];
    const b = w.baseline[i + 1];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-9) out.push(i);
  }
  return out;
};

/** Whether `w` has more than one baseline run (a chain stored as one wall, pre v77). */
export const isMultiRunWall = (w: Wall): boolean => w.baseline.length > 2;

/**
 * The id of the wall that run `i` of a split wall becomes: run 0 keeps the
 * wall's own id (anything that still names the wall stays valid), later runs
 * get a stable derived id, so loading the same file twice gives the same ids.
 */
export const runWallId = (wallId: Id, i: number, taken?: (id: Id) => boolean): Id => {
  if (i === 0) return wallId;
  let id = `${wallId}.${i + 1}`;
  for (let k = 2; taken?.(id); k++) id = `${wallId}.${i + 1}.${k}`;
  return id;
};

export interface WallRunSplit {
  /** The run walls, in drawing order (run 0 first, keeping the wall's id). */
  walls: Wall[];
  /** Baseline run index of the source wall -> the id of the wall that now holds it. */
  runWall: Map<number, Id>;
}

/**
 * Split a wall into one wall per baseline run. Every property is copied; the
 * baseline becomes the run's two points and a curved run keeps its sweep (as
 * segment 0). A wall of one run comes back unchanged. Names: "Wall 3" becomes
 * "Wall 3.1", "Wall 3.2", ... (`names` overrides, for the wall tool). A
 * zero-length run (a repeated point) is dropped and maps to its neighbour.
 * The runs share a `chainId` (the wall's own, else its id).
 */
export const splitWallRuns = (
  w: Wall,
  opts: { taken?: (id: Id) => boolean; names?: (i: number) => string; ids?: (i: number) => Id } = {},
): WallRunSplit => {
  const runs = realRuns(w);
  const runWall = new Map<number, Id>();
  if (w.baseline.length <= 2 || runs.length <= 1) {
    const i = runs[0] ?? 0;
    for (let k = 0; k + 1 < Math.max(2, w.baseline.length); k++) runWall.set(k, w.id);
    if (w.baseline.length <= 2) return { walls: [w], runWall };
    // One real run among repeated points: keep just that run.
    const one = runFrom(w, i, w.id, w.name);
    return { walls: [one], runWall };
  }
  const walls: Wall[] = [];
  runs.forEach((seg, k) => {
    const id = opts.ids ? opts.ids(k) : runWallId(w.id, k, opts.taken);
    const name = opts.names ? opts.names(k) : `${w.name}.${k + 1}`;
    const run = runFrom(w, seg, id, name);
    // The runs stay one chain for the junction resolver (see Wall.chainId).
    run.chainId = w.chainId ?? w.id;
    walls.push(run);
    runWall.set(seg, id);
  });
  // A dropped zero-length run maps to the run before it (or the first run).
  for (let i = 0; i + 1 < w.baseline.length; i++) {
    if (runWall.has(i)) continue;
    let j = i - 1;
    while (j >= 0 && !runWall.has(j)) j--;
    runWall.set(i, j >= 0 ? runWall.get(j)! : walls[0].id);
  }
  return { walls, runWall };
};

const runFrom = (w: Wall, seg: number, id: Id, name: string): Wall => {
  const { baselineArcs, ...rest } = w;
  const arc = baselineArcs?.find((a: WallBaselineArc) => a.segment === seg);
  const a = w.baseline[seg];
  const b = w.baseline[seg + 1];
  const out: Wall = {
    ...cloneData(rest),
    id,
    name,
    baseline: [
      [a[0], a[1]],
      [b[0], b[1]],
    ],
  };
  if (arc) out.baselineArcs = [{ segment: 0, sweep: arc.sweep }];
  return out;
};

/**
 * v76 -> v77: store every wall as individual segments. Each multi-run wall is
 * split in place (its runs take its position in `model.walls`, so creation
 * order, which decides X crossings, is kept) and every reference to a run is
 * remapped:
 *  - openings: to the run's wall, `segIndex` 0, same distance;
 *  - glue `wall` anchors: to the run's wall, `segIndex` 0;
 *  - glue `wallVertex` anchors: to the matching end of the run that starts at
 *    the vertex (the last vertex, or one after a dropped zero-length run: the
 *    end of the run before it);
 *  - solid operations: a chain target becomes one operation per run, a chain
 *    operator becomes all its runs.
 * Idempotent: a model of single-run walls is left as it is. Returns the source
 * wall id -> its run wall ids, for callers and tests.
 */
export const splitMultiRunWalls = (m: SceneModel): Map<Id, Id[]> => {
  const splits = new Map<Id, WallRunSplit>();
  /** Each split wall's runs with a real length (a repeated point makes none). */
  const real = new Map<Id, number[]>();
  const ids = new Set(Object.keys(m.walls));
  for (const w of Object.values(m.walls)) {
    if (!isMultiRunWall(w)) continue;
    real.set(w.id, realRuns(w));
    const s = splitWallRuns(w, {
      taken: (id) => ids.has(id),
    });
    for (const nw of s.walls) ids.add(nw.id);
    splits.set(w.id, s);
  }
  const out = new Map<Id, Id[]>();
  if (splits.size === 0) return out;

  // Rebuild the record in order, each split wall replaced by its runs.
  const walls: Record<Id, Wall> = {};
  for (const [id, w] of Object.entries(m.walls)) {
    const s = splits.get(id);
    if (!s) walls[id] = w;
    else for (const nw of s.walls) walls[nw.id] = nw;
  }
  m.walls = walls;
  for (const [id, s] of splits) out.set(id, s.walls.map((w) => w.id));

  const runOf = (wallId: Id, seg: number): Id => {
    const s = splits.get(wallId);
    if (!s) return wallId;
    return s.runWall.get(seg) ?? s.walls[s.walls.length - 1].id;
  };

  // Openings: distance runs from the run's start vertex, which is the run wall's baseline[0].
  for (const o of Object.values(m.openings ?? {})) {
    if (isFreeOpening(o) || !splits.has(o.wallId)) continue;
    o.wallId = runOf(o.wallId, o.segIndex);
    o.segIndex = 0;
  }

  // Glue anchors.
  const remap = (a: Anchor): Anchor => {
    if (a.kind === 'wall' && splits.has(a.wallId)) return { kind: 'wall', wallId: runOf(a.wallId, a.segIndex), segIndex: 0 };
    if (a.kind === 'wallVertex' && splits.has(a.wallId)) {
      // The start of the real run that starts at the vertex; else the end of
      // the last real run before it (zero-length runs between them sit on the
      // same point); else the start of the first real run after it.
      const runs = real.get(a.wallId) ?? [];
      if (runs.includes(a.index)) return { kind: 'wallVertex', wallId: runOf(a.wallId, a.index), index: 0 };
      const before = runs.filter((r) => r < a.index).pop();
      if (before !== undefined) return { kind: 'wallVertex', wallId: runOf(a.wallId, before), index: 1 };
      const after = runs.find((r) => r > a.index);
      return { kind: 'wallVertex', wallId: runOf(a.wallId, after ?? 0), index: 0 };
    }
    return a;
  };
  for (const g of Object.values(m.glues)) {
    g.a = remap(g.a);
    g.b = remap(g.b);
  }

  // Solid operations: a chain operator becomes all its runs; a chain target, one op per run.
  const opIds = new Set(Object.keys(m.solidOps));
  const ops: SceneModel['solidOps'] = {};
  for (const [id, op] of Object.entries(m.solidOps)) {
    const operatorIds = [...new Set(op.operatorIds.flatMap((o) => out.get(o) ?? [o]))];
    const targets = out.get(op.targetId) ?? [op.targetId];
    targets.forEach((t, i) => {
      let nid = i === 0 ? id : `${id}.${i + 1}`;
      for (let k = 2; i > 0 && opIds.has(nid); k++) nid = `${id}.${i + 1}.${k}`;
      opIds.add(nid);
      ops[nid] = { ...cloneData(op), id: nid, targetId: t, operatorIds: [...operatorIds] };
    });
  }
  m.solidOps = ops;
  return out;
};

/** One wall end: `index` 0 (start) or `baseline.length - 1` (end). */
export interface WallEndRef {
  wallId: Id;
  index: number;
}

/**
 * Every wall end at `p` (within {@link NODE_TOL}) on storey `levelId`:
 * the node a drag of one of them moves together. Only free ends count (a
 * chain's interior vertex, possible in a pre-v77 file, is not a node).
 */
export const wallNodeEnds = (m: SceneModel, p: Vec2, levelId: Id): WallEndRef[] => {
  const out: WallEndRef[] = [];
  for (const w of Object.values(m.walls)) {
    if ((w.levelId ?? LEVEL_0_ID) !== levelId || w.baseline.length < 2) continue;
    const last = w.baseline.length - 1;
    if (near(w.baseline[0], p)) out.push({ wallId: w.id, index: 0 });
    if (last > 0 && near(w.baseline[last], p)) out.push({ wallId: w.id, index: last });
  }
  return out;
};

/**
 * The wall ends a drag of `wallId`'s baseline vertex `index` moves (itself
 * first). `only` limits the coincident ends to those walls (the walls selected
 * when the node was picked, so a node shared by three walls can move just the
 * selected ones); empty or absent, every wall end on the node moves.
 */
export const wallNodeDragSet = (
  m: SceneModel,
  wallId: Id,
  index: number,
  detach = false,
  only?: readonly Id[],
): WallEndRef[] => {
  const w = m.walls[wallId];
  const p = w?.baseline[index];
  if (!w || !p) return [];
  const self = { wallId, index };
  const isEnd = index === 0 || index === w.baseline.length - 1;
  if (detach || !isEnd) return [self];
  const scope = only && only.length > 0 ? new Set(only) : null;
  const others = wallNodeEnds(m, [p[0], p[1]], w.levelId ?? LEVEL_0_ID).filter(
    (e) => !(e.wallId === wallId && e.index === index) && (!scope || scope.has(e.wallId)),
  );
  return [self, ...others];
};

/**
 * The walls a pick of wall `wallId`'s node `index` moves, given the walls
 * selected when the node was picked: the selected walls with an end on the
 * node, or, when none of them touches it (or nothing is selected), every wall
 * with an end on it. When the picked wall is outside that set, the result leads
 * with an end of a wall inside it (`wallId` / `index`).
 */
export const wallNodeScope = (
  m: SceneModel,
  wallId: Id,
  index: number,
  selectedWallIds: readonly Id[],
): { wallId: Id; index: number; wallIds: Id[] } | null => {
  const w = m.walls[wallId];
  const p = w?.baseline[index];
  if (!w || !p) return null;
  const isEnd = index === 0 || index === w.baseline.length - 1;
  if (!isEnd) return { wallId, index, wallIds: [wallId] };
  const ends = wallNodeEnds(m, [p[0], p[1]], w.levelId ?? LEVEL_0_ID);
  const selected = new Set(selectedWallIds);
  const inScope = ends.filter((e) => selected.has(e.wallId));
  const use = inScope.length > 0 ? inScope : ends;
  const lead = use.find((e) => e.wallId === wallId && e.index === index) ?? use[0] ?? { wallId, index };
  const wallIds = [lead.wallId, ...new Set(use.map((e) => e.wallId).filter((id) => id !== lead.wallId))];
  return { wallId: lead.wallId, index: lead.index, wallIds };
};

/**
 * Move a wall node by (dx, dy): the vertex and every other wall end that sits
 * on it (within the tolerance), so joined walls stay joined; `only` limits them
 * to those walls (see {@link wallNodeDragSet}). `detach` moves only this wall's
 * vertex (the modifier drag). Every moved end lands on the same point. Mutates `m`.
 */
export const moveWallNode = (
  m: SceneModel,
  wallId: Id,
  index: number,
  dx: number,
  dy: number,
  detach = false,
  only?: readonly Id[],
): void => {
  const p = m.walls[wallId]?.baseline[index];
  if (!p) return;
  const to: Vec2 = [p[0] + dx, p[1] + dy];
  for (const e of wallNodeDragSet(m, wallId, index, detach, only)) {
    const w = m.walls[e.wallId];
    if (w) w.baseline[e.index] = [to[0], to[1]];
  }
};

/**
 * Set the node at wall `wallId` vertex `index` to `to`, carrying every
 * coincident wall end along (the glue solver's point anchor writer).
 */
export const setWallNode = (m: SceneModel, wallId: Id, index: number, to: Vec2): void => {
  const p = m.walls[wallId]?.baseline[index];
  if (!p) return;
  moveWallNode(m, wallId, index, to[0] - p[0], to[1] - p[1]);
};

/**
 * The walls joined end to end with `wallId` (itself included), following
 * shared nodes on the same storey: the chain or room a single drawing made, or
 * that was joined up later. A wall ending on another's side (a T) does not
 * join it into the set.
 */
export const connectedWallIds = (m: SceneModel, wallId: Id): Id[] => {
  const start = m.walls[wallId];
  if (!start) return [];
  const level = start.levelId ?? LEVEL_0_ID;
  const ends = (w: Wall): Vec2[] =>
    w.baseline.length < 2 ? [] : [w.baseline[0], w.baseline[w.baseline.length - 1]].map((p) => [p[0], p[1]] as Vec2);
  // A grid index over every wall end on the storey, in cells of the node
  // tolerance: an end only meets the ends in its own and the adjacent cells,
  // so the walk stays linear in the walls (it rescanned the storey per wall).
  const cell = (v: number) => Math.floor(v / NODE_TOL);
  const key = (i: number, j: number) => `${i},${j}`;
  const grid = new Map<string, { id: Id; p: Vec2 }[]>();
  for (const w of Object.values(m.walls)) {
    if ((w.levelId ?? LEVEL_0_ID) !== level) continue;
    for (const p of ends(w)) {
      const k = key(cell(p[0]), cell(p[1]));
      const list = grid.get(k);
      if (list) list.push({ id: w.id, p });
      else grid.set(k, [{ id: w.id, p }]);
    }
  }
  const seen = new Set<Id>([wallId]);
  const order: Id[] = [wallId];
  for (let head = 0; head < order.length; head++) {
    for (const p of ends(m.walls[order[head]])) {
      const i = cell(p[0]);
      const j = cell(p[1]);
      for (let di = -1; di <= 1; di++)
        for (let dj = -1; dj <= 1; dj++)
          for (const e of grid.get(key(i + di, j + dj)) ?? []) {
            if (seen.has(e.id) || !near(p, e.p)) continue;
            seen.add(e.id);
            order.push(e.id);
          }
    }
  }
  return order;
};

/** Where {@link splitWallAt} puts the new node: `at`, else the run's midpoint (on the arc). */
const splitNode = (w: Wall, segIndex: number, at?: Vec2): Vec2 => {
  const a = w.baseline[segIndex];
  const b = w.baseline[segIndex + 1];
  const arc = w.baselineArcs?.find((x) => x.segment === segIndex && isArc(x.sweep));
  return at ?? (arc ? arcMidpoint(a, b, arc.sweep) : [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
};

/**
 * The opening a split of run `segIndex` at `at` (default: its midpoint) would
 * cut through, or null. {@link splitWallAt} refuses such a split: the opening
 * fits on neither half (it would land on the second half with a negative
 * distance, or stay on the first half past its end).
 */
export const openingAcrossSplit = (m: SceneModel, wallId: Id, segIndex: number, at?: Vec2): WallOpening | null => {
  const w = m.walls[wallId];
  if (!w || segIndex < 0 || segIndex + 1 >= w.baseline.length) return null;
  const a = w.baseline[segIndex];
  const node = splitNode(w, segIndex, at);
  const firstLen = Math.hypot(node[0] - a[0], node[1] - a[1]);
  const EPS = 1e-6;
  for (const o of Object.values(m.openings ?? {})) {
    if (o.wallId !== wallId || o.segIndex !== segIndex) continue;
    if (o.distance < firstLen - EPS && o.distance + o.width > firstLen + EPS) return o;
  }
  return null;
};

/**
 * Split a wall in two at a new node on run `segIndex` (the "insert node" verb
 * since v77: a wall is a run, so a node between runs is a node between walls).
 * `at` defaults to the run's midpoint (on the arc, for a curved run, whose
 * sweep is shared out so both halves follow the same circle). The wall keeps
 * `baseline[0..segIndex]` + the node; a new wall (same properties, same chain)
 * takes the node + the rest. Everything on the second half moves with it
 * ({@link rehostWallDependents}). Returns the new wall's id, or null when the
 * run does not exist or an opening spans the node ({@link openingAcrossSplit}).
 * Mutates `m`.
 */
export const splitWallAt = (m: SceneModel, wallId: Id, segIndex: number, at?: Vec2): Id | null => {
  const w = m.walls[wallId];
  if (!w || segIndex < 0 || segIndex + 1 >= w.baseline.length) return null;
  const a = w.baseline[segIndex];
  const arc = w.baselineArcs?.find((x) => x.segment === segIndex && isArc(x.sweep));
  const node = splitNode(w, segIndex, at);
  const firstLen = Math.hypot(node[0] - a[0], node[1] - a[1]);
  // An opening across the node would end up on neither half whole: refuse.
  if (openingAcrossSplit(m, wallId, segIndex, at)) return null;

  const runs = w.baseline.slice(1).map((b, i) => Math.hypot(b[0] - w.baseline[i][0], b[1] - w.baseline[i][1]));
  const ids = new Set(Object.keys(m.walls));
  let nid = `${wallId}.s`;
  for (let k = 2; ids.has(nid); k++) nid = `${wallId}.s${k}`;
  const { baselineArcs, ...rest } = w;
  const nw: Wall = {
    ...cloneData(rest),
    id: nid,
    name: nextWallName(m, w.name),
    baseline: [[node[0], node[1]], ...w.baseline.slice(segIndex + 1).map((p) => [p[0], p[1]] as Vec2)],
    chainId: w.chainId ?? w.id,
  };
  // Arcs: the split run's sweep is shared by its two halves (a midpoint split
  // keeps the circle; an off-centre point straightens both); later runs shift.
  const half = arc && !at ? arc.sweep / 2 : undefined;
  const firstArcs: WallBaselineArc[] = [];
  const secondArcs: WallBaselineArc[] = [];
  for (const x of baselineArcs ?? []) {
    if (x.segment < segIndex) firstArcs.push({ ...x });
    else if (x.segment > segIndex) secondArcs.push({ segment: x.segment - segIndex, sweep: x.sweep });
  }
  if (half !== undefined) {
    firstArcs.push({ segment: segIndex, sweep: half });
    secondArcs.unshift({ segment: 0, sweep: half });
  }
  if (secondArcs.length) nw.baselineArcs = secondArcs;
  w.baseline = [...w.baseline.slice(0, segIndex + 1), [node[0], node[1]]];
  if (firstArcs.length) w.baselineArcs = firstArcs.sort((p, q) => p.segment - q.segment);
  else delete w.baselineArcs;
  w.chainId ??= w.id;

  // Insert the new wall right after the old one (creation order decides X crossings).
  const walls: Record<Id, Wall> = {};
  for (const [id, x] of Object.entries(m.walls)) {
    walls[id] = x;
    if (id === wallId) walls[nid] = nw;
  }
  m.walls = walls;

  const pieces: WallPiece[] = [];
  runs.forEach((len, seg) => {
    const whole = { from: wallId, seg, t0: 0, t1: len, s0: 0, reversed: false };
    if (seg < segIndex) pieces.push({ ...whole, to: wallId, toSeg: seg });
    else if (seg > segIndex) pieces.push({ ...whole, to: nid, toSeg: seg - segIndex });
    else {
      pieces.push({ ...whole, to: wallId, toSeg: seg, t1: firstLen });
      pieces.push({ ...whole, to: nid, toSeg: 0, t0: firstLen });
    }
  });
  rehostWallDependents(m, {
    pieces,
    vertex: (id, index) => (index > segIndex ? { wallId: nid, index: index - segIndex } : { wallId: id, index }),
  });
  return nid;
};

/** The new half of a split "Wall 3" is "Wall 3.2" (the next free "<name>.n"). */
const nextWallName = (m: SceneModel, name: string): string => {
  const names = new Set(Object.values(m.walls).map((w) => w.name));
  for (let k = 2; ; k++) {
    const n = `${name}.${k}`;
    if (!names.has(n)) return n;
  }
};

/** Wall fields that are identity or geometry, not properties a merge could lose. */
const NOT_PROPS = new Set(['id', 'name', 'baseline', 'baselineArcs', 'chainId', 'justification', 'typeFlipped']);

/**
 * Whether two walls meeting end to end at `node` carry the same properties
 * (thickness, height, material, pen, layer, ...), so merging them loses
 * nothing. Justification and the side a type's skins start from are compared
 * along the merged direction: a wall drawn the other way round has its left
 * and right swapped.
 */
const sameWallProps = (a: Wall, b: Wall, node: Vec2): boolean => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)].filter((k) => !NOT_PROPS.has(k)));
  for (const k of keys) {
    if (JSON.stringify(a[k as keyof Wall]) !== JSON.stringify(b[k as keyof Wall])) return false;
  }
  // Same direction when the node ends one wall and starts the other.
  const sameDir = near(a.baseline[0], node) !== near(b.baseline[0], node);
  const flip = (j: Wall['justification']) => (j === 'left' ? 'right' : j === 'right' ? 'left' : j);
  const flipped = (w: Wall): boolean => !!w.wallTypeId && !!w.typeFlipped;
  if (a.wallTypeId && flipped(a) !== (sameDir ? flipped(b) : !flipped(b))) return false;
  return a.justification === (sameDir ? b.justification : flip(b.justification));
};

/** The one other wall a deleted node would merge `w` with: it alone ends there, and carries the same properties. */
const mergePartner = (m: SceneModel, w: Wall, p: Vec2): Wall | null => {
  const others = wallNodeEnds(m, [p[0], p[1]], w.levelId ?? LEVEL_0_ID).filter((e) => e.wallId !== w.id);
  const other = others.length === 1 ? m.walls[others[0].wallId] : undefined;
  return other && w.baseline.length === 2 && other.baseline.length === 2 && sameWallProps(w, other, p) ? other : null;
};

/** The wall's other end from the node at `p`. */
const farEnd = (w: Wall, p: Vec2): Vec2 => {
  const q = w.baseline[near(w.baseline[0], p) ? 1 : 0];
  return [q[0], q[1]];
};

/** Both walls straight, and `p` on the line between their far ends (within {@link NODE_TOL}). */
const inOneLine = (a: Wall, b: Wall, p: Vec2): boolean => {
  if ([a, b].some((w) => w.baselineArcs?.some((x) => isArc(x.sweep)))) return false;
  const s = farEnd(a, p);
  const e = farEnd(b, p);
  const len = Math.hypot(e[0] - s[0], e[1] - s[1]);
  if (len <= NODE_TOL) return false;
  const d: Vec2 = [(e[0] - s[0]) / len, (e[1] - s[1]) / len];
  const t = (p[0] - s[0]) * d[0] + (p[1] - s[1]) * d[1];
  return t > 0 && t < len && Math.abs((p[0] - s[0]) * d[1] - (p[1] - s[1]) * d[0]) <= NODE_TOL;
};

/**
 * The wall that deleting the node at wall `wallId` vertex `index` would have to
 * bend to merge with (an L corner, a fold, a curved wall), or null.
 * {@link deleteWallNode} keeps such a node: one straight wall would move both
 * walls and everything on them.
 */
export const wallNodeMergeBend = (m: SceneModel, wallId: Id, index: number): Wall | null => {
  const w = m.walls[wallId];
  const p = w?.baseline[index];
  if (!w || !p || (index !== 0 && index !== w.baseline.length - 1)) return null;
  const other = mergePartner(m, w, p);
  return other && !inOneLine(w, other, p) ? other : null;
};

/**
 * Delete the node at wall `wallId` vertex `index` (the inverse of
 * {@link splitWallAt}). Where exactly one other wall ends on that node, in line
 * with this one, and it carries the same properties (thickness, height,
 * material, pen, ...: nothing would be lost), the two walls merge into one
 * straight wall between their far ends: the older wall (creation order) keeps
 * its id, direction and properties, the other is removed and everything that
 * names it moves onto the kept wall, in place ({@link rehostWallDependents}).
 * A node whose two walls are not in line stays ({@link wallNodeMergeBend}). A
 * node no other wall ends on, one shared by several, or one with a different
 * wall on it removes this wall only (it has nothing left to span), as before
 * v77. Returns the id of the wall that stands, or null when the wall was
 * removed. Mutates `m`; the caller prunes solid ops and openings.
 */
export const deleteWallNode = (m: SceneModel, wallId: Id, index: number): Id | null => {
  const w = m.walls[wallId];
  const p = w?.baseline[index];
  if (!w || !p) return null;
  const last = w.baseline.length - 1;
  if (index !== 0 && index !== last) {
    // A pre-v77 chain vertex: drop it, the two runs either side become one straight run.
    w.baseline.splice(index, 1);
    const arcs = (w.baselineArcs ?? [])
      .filter((x) => x.segment !== index - 1 && x.segment !== index)
      .map((x) => (x.segment > index ? { segment: x.segment - 1, sweep: x.sweep } : x));
    if (arcs.length) w.baselineArcs = arcs;
    else delete w.baselineArcs;
    return wallId;
  }
  const o = mergePartner(m, w, p);
  if (!o) {
    delete m.walls[wallId];
    return null;
  }
  if (!inOneLine(w, o, p)) return wallId;
  const order = Object.keys(m.walls);
  const [keep, drop] = order.indexOf(w.id) <= order.indexOf(o.id) ? [w, o] : [o, w];
  const node: Vec2 = [p[0], p[1]];
  // The merged run keeps the kept wall's direction.
  const keepFarIsStart = !near(keep.baseline[0], node);
  const dropFarIsStart = !near(drop.baseline[0], node);
  const kFar = farEnd(keep, node);
  const dFar = farEnd(drop, node);
  const [s, e] = keepFarIsStart ? [kFar, dFar] : [dFar, kFar];
  const len = Math.hypot(e[0] - s[0], e[1] - s[1]);
  const along = (q: Vec2) => ((q[0] - s[0]) * (e[0] - s[0]) + (q[1] - s[1]) * (e[1] - s[1])) / len;
  const piece = (x: Wall): WallPiece => {
    const [a, b] = x.baseline;
    const s0 = along(a);
    return { from: x.id, seg: 0, t0: 0, t1: Math.hypot(b[0] - a[0], b[1] - a[1]), to: keep.id, toSeg: 0, s0, reversed: along(b) < s0 };
  };
  const pieces = [piece(keep), piece(drop)];
  keep.baseline = [s, e];
  delete keep.baselineArcs;
  const keepFarIndex = keepFarIsStart ? 0 : 1;
  rehostWallDependents(m, {
    pieces,
    vertex: (id, i) => {
      if (id === keep.id) return i === keepFarIndex ? { wallId: keep.id, index: i } : null;
      return i === (dropFarIsStart ? 0 : 1) ? { wallId: keep.id, index: 1 - keepFarIndex } : null;
    },
  });
  delete m.walls[drop.id];
  return keep.id;
};
