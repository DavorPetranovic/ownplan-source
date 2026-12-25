/**
 * FROZEN ORACLE COPY (incremental scale, stage 3 review fix). Do not edit.
 *
 * Verbatim copy of src/core/objectTypes/wallHost.ts at stream/scale 3c7c6956 (behaviour identical to f1af428d), imports
 * rewritten to the other frozen copies. wallThickness and wallOffsets stay live: they read a wall and write nothing. The reference commit
 * (tests/oracle/referenceCommit.ts) runs only these copies, so the copy-on-write
 * commit (stage 4) and the scoped passes (stage 13) cannot share a bug with it.
 * Its content hash is pinned by tests/oracle/frozenCommit.test.ts.
 */
/**
 * Wall hosting for placed objects (v90, decision D4): a basin, a WC or a
 * bench stands against a wall face and follows that wall. The host record
 * ({@link ObjectWallHost}) names the wall, the face side, the distance along
 * the baseline and a gap; the object's transform is derived from it after
 * every edit ({@link followWallHosts}, run in the store's commit), so moving,
 * turning or rethickening the wall carries the object along.
 *
 * The object's local frame: back on y = 0, front toward +Y, origin on the
 * back edge. A hosted object's origin sits on the face, its +Y along the
 * face's outward normal. Straight walls host; a curved wall does not.
 */
import type { Group, Id, ObjectWallHost, SceneModel, Wall } from '../../../src/core/types';
import { LEVEL_0_ID } from '../../../src/core/types';
import type { Vec2 } from '../../../src/core/geometry/vec2';
import type { Transform } from '../../../src/core/geometry/transform';
import { wallThickness } from '../../../src/core/model';
import { wallOffsets } from '../../../src/core/wall/outline';

/** How far from a wall face (mm) a moved wall-mount object still lands on it. */
export const WALL_HOST_REACH = 600;

/** A straight wall's run: start, unit direction, length and left normal; null for a curved or degenerate wall. */
const wallRun = (w: Wall): { a: Vec2; dir: Vec2; len: number; n: Vec2 } | null => {
  if (w.baseline.length !== 2) return null;
  if (w.baselineArcs?.some((x) => x.segment === 0 && Math.abs(x.sweep) > 1e-9)) return null;
  const [a, b] = w.baseline;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (!(len > 1e-6)) return null;
  const dir: Vec2 = [dx / len, dy / len];
  return { a, dir, len, n: [-dir[1], dir[0]] };
};

/** The transform of an object hosted by `host`, or null when the wall cannot host. */
export const wallHostTransform = (m: SceneModel, host: ObjectWallHost): Transform | null => {
  const w = m.walls[host.wallId];
  if (!w) return null;
  const run = wallRun(w);
  if (!run) return null;
  const { left, right } = wallOffsets(w.justification, wallThickness(m, w));
  const along = Math.min(Math.max(host.along, 0), run.len);
  const sign = host.side === 'left' ? 1 : -1;
  const off = (host.side === 'left' ? left : right) + (host.gap ?? 0);
  const out: Vec2 = [run.n[0] * sign, run.n[1] * sign];
  const position: Vec2 = [run.a[0] + run.dir[0] * along + out[0] * off, run.a[1] + run.dir[1] * along + out[1] * off];
  // Local +Y onto the outward normal: R(theta) * (0, 1) = (-sin, cos) = out.
  return { position, rotation: Math.atan2(-out[0], out[1]) };
};

/**
 * The wall face nearest to `p` (world mm) within `reach`, as a host for an
 * object on storey `levelId` (absent = every storey), or null.
 */
export const nearestWallHost = (m: SceneModel, p: Vec2, levelId?: Id, reach = WALL_HOST_REACH): ObjectWallHost | null => {
  let best: { host: ObjectWallHost; d: number } | null = null;
  for (const w of Object.values(m.walls)) {
    if (levelId !== undefined && (w.levelId ?? LEVEL_0_ID) !== levelId) continue;
    const run = wallRun(w);
    if (!run) continue;
    const rel: Vec2 = [p[0] - run.a[0], p[1] - run.a[1]];
    const along = rel[0] * run.dir[0] + rel[1] * run.dir[1];
    if (along < -1e-6 || along > run.len + 1e-6) continue;
    const s = rel[0] * run.n[0] + rel[1] * run.n[1];
    const { left, right } = wallOffsets(w.justification, wallThickness(m, w));
    // The side whose half of the body (split at its middle) the point is on.
    const side: 'left' | 'right' = s >= (left - right) / 2 ? 'left' : 'right';
    const d = side === 'left' ? Math.abs(s - left) : Math.abs(s + right);
    if (d > reach) continue;
    if (!best || d < best.d) best = { host: { wallId: w.id, side, along: Math.round(along * 1000) / 1000 }, d };
  }
  return best?.host ?? null;
};

const sameTransform = (a: Transform, b: Transform): boolean =>
  Math.abs(a.position[0] - b.position[0]) < 1e-6 &&
  Math.abs(a.position[1] - b.position[1]) < 1e-6 &&
  Math.abs(a.rotation - b.rotation) < 1e-9;

/**
 * Every hosted object's transform re-derived from its wall. A host whose wall
 * is gone (or turned curved) is dropped and the object stays where it was.
 * Returns `m` itself when nothing changed, else a copy with new group records.
 */
export const followWallHosts = (m: SceneModel): SceneModel => {
  let groups: Record<Id, Group> | null = null;
  for (const g of Object.values(m.groups)) {
    if (!g.wallHost) continue;
    const t = wallHostTransform(m, g.wallHost);
    if (t && sameTransform(t, g.transform)) continue;
    groups ??= { ...m.groups };
    if (!t) {
      const { wallHost: _gone, ...rest } = g;
      groups[g.id] = rest;
    } else groups[g.id] = { ...g, transform: t };
  }
  return groups ? { ...m, groups } : m;
};

const sameHost = (a: ObjectWallHost | null | undefined, b: ObjectWallHost | null | undefined): boolean =>
  (!a && !b) || (!!a && !!b && a.wallId === b.wallId && a.side === b.side && Math.abs(a.along - b.along) < 1e-6);

/** The storey a placed object stands on (absent = the ground storey). */
const homeLevel = (g: Group): Id => g.levelId ?? LEVEL_0_ID;

const runLength = (w: Wall, i: number): number =>
  Math.hypot(w.baseline[i + 1][0] - w.baseline[i][0], w.baseline[i + 1][1] - w.baseline[i][1]);

/** Same vertex count, arcs and run lengths: the wall was only moved, turned or mirrored. */
const rigidWallMove = (a: Wall, b: Wall): boolean =>
  a.baseline.length === b.baseline.length &&
  JSON.stringify(a.baselineArcs ?? []) === JSON.stringify(b.baselineArcs ?? []) &&
  a.baseline.every((_, i) => i + 1 >= a.baseline.length || Math.abs(runLength(a, i) - runLength(b, i)) < 1e-6);

const sameBaseline = (a: Wall, b: Wall): boolean =>
  a.baseline.length === b.baseline.length &&
  a.baseline.every((p, i) => p[0] === b.baseline[i][0] && p[1] === b.baseline[i][1]) &&
  JSON.stringify(a.baselineArcs ?? []) === JSON.stringify(b.baselineArcs ?? []);

/**
 * The store's commit pass. Every wall-mount object whose transform or storey
 * this edit changed (`prev` is the model before it; a new object counts as
 * moved, except the ids in `unhosted`) hosts on the wall face nearest its
 * origin on its own storey, or comes free when none is within
 * {@link WALL_HOST_REACH}. An object that stayed put on a wall whose baseline
 * was stretched or shortened keeps its world spot: its distance along is
 * re-projected from where it stood (clamped to the wall), the way openings
 * follow their wall. Then every hosted object re-seats on its wall
 * ({@link followWallHosts}). Moving, rotating or nudging an object by any tool
 * goes through here. Returns `next` itself when nothing changed.
 */
export const settleWallHosts = (prev: SceneModel, next: SceneModel, unhosted?: ReadonlySet<Id>): SceneModel => {
  let groups: Record<Id, Group> | null = null;
  for (const g of Object.values(next.groups)) {
    if (!g.wallMount) continue;
    const before = prev.groups[g.id];
    if (!before && unhosted?.has(g.id)) continue;
    if (before && sameTransform(before.transform, g.transform) && homeLevel(before) === homeLevel(g)) {
      // Stayed put: follow a stretched or shortened host wall from its old spot.
      const h = g.wallHost;
      if (!h || before.wallHost?.wallId !== h.wallId) continue;
      const wOld = prev.walls[h.wallId];
      const w = next.walls[h.wallId];
      if (!wOld || !w || sameBaseline(wOld, w) || rigidWallMove(wOld, w)) continue;
      const run = wallRun(w);
      if (!run) continue;
      const p = before.transform.position;
      const t = (p[0] - run.a[0]) * run.dir[0] + (p[1] - run.a[1]) * run.dir[1];
      const along = Math.round(t * 1000) / 1000;
      if (Math.abs(along - h.along) < 1e-6) continue;
      groups ??= { ...next.groups };
      groups[g.id] = { ...g, wallHost: { ...h, along } };
      continue;
    }
    const found = nearestWallHost(next, g.transform.position, homeLevel(g));
    const host = found && g.wallHost?.gap ? { ...found, gap: g.wallHost.gap } : found;
    if (sameHost(host, g.wallHost)) continue;
    groups ??= { ...next.groups };
    const { wallHost: _old, ...rest } = g;
    groups[g.id] = host ? { ...rest, wallHost: host } : rest;
  }
  return followWallHosts(groups ? { ...next, groups } : next);
};

/**
 * Host a wall-mount object on the wall face nearest its origin (within
 * {@link WALL_HOST_REACH}), or free it when no face is near. Mutates `m`; the
 * commit's {@link followWallHosts} then seats it on the face. A free-standing
 * type (no `wallMount`) is left as it is.
 */
export const rehostGroup = (m: SceneModel, groupId: Id): void => {
  const g = m.groups[groupId];
  if (!g?.wallMount) return;
  const host = nearestWallHost(m, g.transform.position, homeLevel(g));
  if (host) g.wallHost = { ...host, ...(g.wallHost?.gap ? { gap: g.wallHost.gap } : {}) };
  else delete g.wallHost;
};
