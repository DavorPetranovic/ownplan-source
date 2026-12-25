/**
 * What hangs off a wall, and how it moves when a verb replaces walls by other
 * walls on the same lines (split a wall at a new node, merge two at a deleted
 * one). {@link WALL_DEPENDENTS} is the one list of record kinds that name a
 * wall: a verb states where each run of the old walls went ({@link WallRehost})
 * and {@link rehostWallDependents} carries every dependent over, keeping its
 * place, its handing and its side in the world. A new kind of record that names
 * a wall gets an entry here (tests/wallNodeMerge.test.ts fails until it does).
 *
 * Not listed, because they name no wall: rooms (found from a seed point),
 * railings (stairs and slabs), roofs (their own footprint). `Wall.chainId` is
 * a tag shared by the runs of one chain, so it may outlive the wall it was
 * made from. Review corrections (`CorrectionAnchor.elementIds`) live outside
 * the model and are never edited.
 *
 * The v77 load migration (`splitMultiRunWalls`) keeps its own remap: it runs
 * on files that predate most of these kinds.
 */
import { cloneData } from '../cloneData';
import { isFreeOpening, type Anchor, type Extrusion, type Id, type SceneModel, type Wall } from '../types';
import { distance, type Vec2 } from '../geometry/vec2';
import { createPartExtrusion } from '../parts/common';
import { footingOfHost, removeFooting, updateFooting } from '../parts/footing';
import { profileRing } from '../model';
import { NODE_TOL } from './junctions';

/** Where a stretch of an old run lies on a new wall. */
export interface WallPiece {
  from: Id;
  seg: number;
  /** The stretch, as distances along the old run. */
  t0: number;
  t1: number;
  to: Id;
  toSeg: number;
  /** The distance along the new run of the old run's `t0`. */
  s0: number;
  /** The new run goes the other way: left is right, near is far. */
  reversed: boolean;
}

/** A verb's account of where the old walls went. */
export interface WallRehost {
  /** Every stretch of every old wall, in order along it. An old wall's first target keeps what cannot be shared. */
  pieces: WallPiece[];
  /** Where an old baseline vertex went; null = the vertex is gone. */
  vertex: (wallId: Id, index: number) => { wallId: Id; index: number } | null;
}

/** A kind of record that names a wall. */
export interface WallDependent {
  /** The fields of types.ts that hold the wall id, as `Type.field` or `Type:'wall'` for a `{ kind: 'wall', ... }` reference. */
  fields: string[];
  /** Carry every such record over (mutates `m`, whose walls are already the new ones). */
  rehost: (m: SceneModel, r: WallRehost) => void;
}

/** Without the float tail (3000 rather than 2999.9999999999995). */
const trim = (x: number, digits: number): number => Number(x.toFixed(digits));

const namedWalls = (r: WallRehost): Set<Id> => new Set(r.pieces.map((p) => p.from));
/** The walls that took over from `id`, its first target first. */
const targetsOf = (r: WallRehost, id: Id): Id[] => [...new Set(r.pieces.filter((p) => p.from === id).map((p) => p.to))];

/** The piece of run `seg` of wall `from` that holds the distance `t` (a distance on a node belongs to the piece before it). */
const pieceAt = (r: WallRehost, from: Id, seg: number, t: number): WallPiece | null => {
  const ps = r.pieces.filter((p) => p.from === from && p.seg === seg);
  return ps.find((p) => t <= p.t1) ?? ps[ps.length - 1] ?? null;
};
const onto = (p: WallPiece, t: number): number => p.s0 + (p.reversed ? p.t0 - t : t - p.t0);
/** The piece leaves distances as they are. */
const unmoved = (p: WallPiece): boolean => !p.reversed && p.s0 === p.t0;

const toggle = <K extends 'flipHinge' | 'flipSwing'>(o: Partial<Record<K, boolean>>, k: K): void => {
  if (o[k]) delete o[k];
  else o[k] = true;
};

/** Doors and windows: by their centre. Turned round, hinge and swing flip to stay on their jamb and side. */
const rehostOpenings = (m: SceneModel, r: WallRehost): void => {
  const named = namedWalls(r);
  for (const o of Object.values(m.openings ?? {})) {
    if (isFreeOpening(o) || !named.has(o.wallId)) continue;
    const p = pieceAt(r, o.wallId, o.segIndex, o.distance + o.width / 2);
    if (!p) continue;
    o.wallId = p.to;
    o.segIndex = p.toSeg;
    if (!unmoved(p)) {
      o.distance = trim(onto(p, p.reversed ? o.distance + o.width : o.distance), 9);
      // Walls a hair out of line lose that hair in length: an opening against the end stays on it.
      const [a, b] = m.walls[p.to].baseline.slice(p.toSeg, p.toSeg + 2);
      const last = distance(a, b) - o.width;
      if (o.distance > last && o.distance - last < NODE_TOL) o.distance = last;
      else if (o.distance < 0 && o.distance > -NODE_TOL) o.distance = 0;
    }
    if (p.reversed) {
      toggle(o, 'flipHinge');
      toggle(o, 'flipSwing');
    }
  }
};

/** Wall-mounted objects (v90): by the spot they stand on; turned round, the other side of the new direction is the same face. */
const rehostObjects = (m: SceneModel, r: WallRehost): void => {
  const named = namedWalls(r);
  for (const g of Object.values(m.groups)) {
    const h = g.wallHost;
    if (!h || !named.has(h.wallId)) continue;
    // Only a one-run straight wall hosts. An object past the wall's end stands on the end.
    const run = r.pieces.filter((p) => p.from === h.wallId && p.seg === 0);
    if (run.length === 0) continue;
    const t = Math.min(Math.max(h.along, 0), run[run.length - 1].t1);
    const p = pieceAt(r, h.wallId, 0, t)!;
    g.wallHost = {
      ...h,
      wallId: p.to,
      along: unmoved(p) ? h.along : trim(onto(p, t), 3),
      side: p.reversed ? (h.side === 'left' ? 'right' : 'left') : h.side,
    };
  }
};

/** Glue: a run anchor goes to the first piece of its run, a vertex anchor with its vertex. Glue at a vertex that is gone, or left between a wall and itself, is dropped. */
const rehostGlue = (m: SceneModel, r: WallRehost): void => {
  const named = namedWalls(r);
  const remap = (a: Anchor): { a: Anchor; reversed: boolean } | null => {
    if (a.kind === 'wall' && named.has(a.wallId)) {
      const p = pieceAt(r, a.wallId, a.segIndex, 0);
      return p ? { a: { kind: 'wall', wallId: p.to, segIndex: p.toSeg }, reversed: p.reversed } : null;
    }
    if (a.kind === 'wallVertex' && named.has(a.wallId)) {
      const v = r.vertex(a.wallId, a.index);
      return v ? { a: { kind: 'wallVertex', wallId: v.wallId, index: v.index }, reversed: false } : null;
    }
    return { a, reversed: false };
  };
  const wallOf = (a: Anchor): Id | null => (a.kind === 'wall' || a.kind === 'wallVertex' ? a.wallId : null);
  const other = { left: 'right', right: 'left' } as const;
  for (const g of Object.values(m.glues)) {
    const wa = wallOf(g.a);
    const wb = wallOf(g.b);
    if (!((wa !== null && named.has(wa)) || (wb !== null && named.has(wb)))) continue;
    const a = remap(g.a);
    const b = remap(g.b);
    if (!a || !b || (wa !== wb && wallOf(a.a) !== null && wallOf(a.a) === wallOf(b.a))) {
      delete m.glues[g.id];
      continue;
    }
    g.a = a.a;
    g.b = b.a;
    if (g.type !== 'line') continue;
    // `sideA` is the side of `b` as seen along `a`, `sideB` the other way round.
    if (a.reversed) g.sideA = other[g.sideA];
    if (b.reversed) g.sideB = other[g.sideB];
  }
};

/** Solid operations: an operator becomes every wall that took over; a target, one operation per wall. An operation left a copy of another is dropped. */
const rehostSolidOps = (m: SceneModel, r: WallRehost): void => {
  const named = namedWalls(r);
  const ids = new Set(Object.keys(m.solidOps));
  for (const op of Object.values(m.solidOps)) {
    if (!op.operatorIds.some((o) => named.has(o))) continue;
    const first = op.operatorIds.map((o) => targetsOf(r, o)[0] ?? o);
    const rest = op.operatorIds.flatMap((o) => targetsOf(r, o).slice(1));
    op.operatorIds = [...new Set([...first, ...rest])];
  }
  for (const op of Object.values(m.solidOps)) {
    const targets = targetsOf(r, op.targetId);
    if (targets.length === 0) continue;
    op.targetId = targets[0];
    for (const t of targets.slice(1)) {
      let id = `${op.id}.s`;
      for (let k = 2; ids.has(id); k++) id = `${op.id}.s${k}`;
      ids.add(id);
      m.solidOps[id] = { ...cloneData(op), id, targetId: t };
    }
  }
  const seen = new Set<string>();
  const touched = new Set(r.pieces.map((p) => p.to));
  for (const op of Object.values(m.solidOps)) {
    if (!touched.has(op.targetId)) continue;
    // Two walls that cut one another and became one: the wall does not cut itself.
    if (op.operatorIds.includes(op.targetId)) op.operatorIds = op.operatorIds.filter((o) => o !== op.targetId);
    const key = JSON.stringify([op.targetId, op.operation, op.extrude ?? null, [...op.operatorIds].sort()]);
    if (op.operatorIds.length === 0 || seen.has(key)) delete m.solidOps[op.id];
    else seen.add(key);
  }
};

/** Strip footings (v99): every wall that took over keeps one, re-derived under it. */
const rehostFootings = (m: SceneModel, r: WallRehost): void => {
  for (const from of namedWalls(r)) {
    const ex = footingOfHost(m, from);
    if (!ex?.footing) continue;
    const [first, ...rest] = targetsOf(r, from);
    for (const wallId of rest) {
      if (footingOfHost(m, wallId)) continue;
      const { id: _id, outerProfileId: _outer, holeProfileIds: _holes, name: _name, type: _type, ...look } = cloneData(ex) as Extrusion;
      createPartExtrusion(m, {
        ...look,
        name: `Strip footing ${m.walls[wallId].name}`.trim(),
        outline: profileRing(m, ex.outerProfileId),
        levelId: ex.levelId!,
        height: ex.footing.depth,
        baseOffset: ex.baseOffset ?? 0,
        footing: { ...ex.footing, hostId: wallId },
      });
    }
    if (first !== from) {
      if (footingOfHost(m, first)) removeFooting(m, ex.id);
      else m.extrusions[ex.id].footing = { ...ex.footing, hostId: first };
    }
  }
  for (const wallId of new Set(r.pieces.map((p) => p.to))) {
    const ex = footingOfHost(m, wallId);
    if (ex) updateFooting(m, ex.id);
  }
};

const distToWall = (w: Wall, p: Vec2): number => {
  let best = Infinity;
  for (let i = 0; i + 1 < w.baseline.length; i++) {
    const [a, b] = [w.baseline[i], w.baseline[i + 1]];
    const l2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / l2)) : 0;
    best = Math.min(best, distance(p, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]));
  }
  return best;
};

/** Element tags (v97): to the wall nearest the point they call out. A tag in a section or elevation has no plan point and goes to the first. */
const rehostTags = (m: SceneModel, r: WallRehost): void => {
  const named = namedWalls(r);
  for (const a of Object.values(m.annotations)) {
    if (a.kind !== 'elementTag' || a.target.kind !== 'wall' || !named.has(a.target.id)) continue;
    const targets = targetsOf(r, a.target.id);
    const tip = a.leaders?.[0]?.points;
    const at: Vec2 = tip?.length ? tip[tip.length - 1] : a.position;
    let best = targets[0];
    if (!a.hostViewId) for (const t of targets) if (distToWall(m.walls[t], at) < distToWall(m.walls[best], at)) best = t;
    if (best !== a.target.id) a.target = { ...a.target, id: best };
  }
};

/** Every kind of record that names a wall. See the module comment. */
export const WALL_DEPENDENTS: readonly WallDependent[] = [
  { fields: ['HostedOpening.wallId'], rehost: rehostOpenings },
  { fields: ['ObjectWallHost.wallId'], rehost: rehostObjects },
  { fields: ['Anchor.wallId', "Anchor:'wall'"], rehost: rehostGlue },
  { fields: ['SolidOp.targetId', 'SolidOp.operatorIds'], rehost: rehostSolidOps },
  { fields: ['FootingSpec.hostId', "FootingSpec:'wall'"], rehost: rehostFootings },
  { fields: ["TagTargetKind:'wall'"], rehost: rehostTags },
];

/**
 * Carry everything that names the old walls onto the walls that took over.
 * Called with the new walls in `m` (an old wall that keeps its id is listed
 * too, so what sits past the node leaves it). Mutates `m`.
 */
export const rehostWallDependents = (m: SceneModel, r: WallRehost): void => {
  for (const d of WALL_DEPENDENTS) d.rehost(m, r);
};
