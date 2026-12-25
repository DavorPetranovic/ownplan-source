/**
 * FROZEN ORACLE COPY (incremental scale, stage 3 review fix). Do not edit.
 *
 * Verbatim extract of reprojectOpenings and the helpers it calls from src/core/wall/openings.ts at stream/scale 3c7c6956 (behaviour identical to f1af428d), imports
 * rewritten to the other frozen copies. The reference commit
 * (tests/oracle/referenceCommit.ts) runs only these copies, so the copy-on-write
 * commit (stage 4) and the scoped passes (stage 13) cannot share a bug with it.
 * Its content hash is pinned by tests/oracle/frozenCommit.test.ts.
 *
 * Deliberate change (v118, free openings): a door or window with no host wall
 * (`free`) is skipped, so it is not taken for one whose wall was deleted, and a
 * free opening a verb hosts in the edit is checked like a wall change.
 */
import type { HostedOpening, Id, SceneModel } from '../../../src/core/types';
import { sub, length } from '../../../src/core/geometry/vec2';
import type { Vec2 } from '../../../src/core/geometry/vec2';

/** Length (mm) of a wall's straight baseline segment, or null if invalid/arc. */
export const wallSegmentLength = (m: SceneModel, wallId: Id, segIndex: number): number | null => {
  const w = m.walls[wallId];
  if (!w) return null;
  if (!Number.isInteger(segIndex) || segIndex < 0 || segIndex >= w.baseline.length - 1) return null;
  // Arc segments refuse openings in stage 1 (span math assumes a straight run).
  if (w.baselineArcs?.some((a) => a.segment === segIndex)) return null;
  return length(sub(w.baseline[segIndex + 1], w.baseline[segIndex]));
};

export const openingsOfWall = (m: SceneModel, wallId: Id): HostedOpening[] =>
  Object.values(m.openings ?? {}).filter((o): o is HostedOpening => !o.free && o.wallId === wallId);

export const openingsOnSegment = (m: SceneModel, wallId: Id, segIndex: number): HostedOpening[] =>
  openingsOfWall(m, wallId).filter((o) => o.segIndex === segIndex);

/** Tolerance (mm) for "same point / same length / still fits" in re-projection. */
const REPROJECT_EPS = 1e-6;

const sameBaseline = (a: SceneModel['walls'][Id], b: SceneModel['walls'][Id]): boolean =>
  a.baseline.length === b.baseline.length &&
  a.baseline.every((p, i) => p[0] === b.baseline[i][0] && p[1] === b.baseline[i][1]) &&
  JSON.stringify(a.baselineArcs ?? []) === JSON.stringify(b.baselineArcs ?? []);

/** Same vertex count, arcs and segment lengths: a rigid move/rotate/mirror. */
const rigidlyMoved = (a: SceneModel['walls'][Id], b: SceneModel['walls'][Id]): boolean => {
  if (a.baseline.length !== b.baseline.length) return false;
  if (JSON.stringify(a.baselineArcs ?? []) !== JSON.stringify(b.baselineArcs ?? [])) return false;
  for (let i = 0; i + 1 < a.baseline.length; i++) {
    const la = length(sub(a.baseline[i + 1], a.baseline[i]));
    const lb = length(sub(b.baseline[i + 1], b.baseline[i]));
    if (Math.abs(la - lb) > REPROJECT_EPS) return false;
  }
  return true;
};

/** Whether `o` sits inside its (straight) segment and clear of its siblings. */
const openingFits = (m: SceneModel, o: HostedOpening): string | null => {
  const segLen = wallSegmentLength(m, o.wallId, o.segIndex);
  if (segLen === null) return `its wall run ${o.segIndex} is gone or curved`;
  if (o.distance < -REPROJECT_EPS || o.distance + o.width > segLen + REPROJECT_EPS)
    return `it needs ${Math.round(o.width)} mm and the run is ${Math.round(segLen)} mm`;
  for (const other of openingsOnSegment(m, o.wallId, o.segIndex)) {
    if (other.id === o.id) continue;
    if (o.distance < other.distance + other.width - REPROJECT_EPS && other.distance < o.distance + o.width - REPROJECT_EPS)
      return `it would overlap ${other.kind} ${other.id}`;
  }
  return null;
};

/**
 * Post-commit pass (BIMCraft adoption scan item 1): openings follow their wall
 * through every baseline edit. For each wall whose baseline changed between
 * `before` and `after`, each opening keeps its place in the world:
 * - a rigid move/rotate/mirror (same runs, same lengths) keeps segIndex + distance;
 * - otherwise the opening's old world centre is projected onto the same run
 *   (node move, push-pull). Since v77 a wall is one run, so there is no other
 *   run to re-find; an opening that changes wall (split, merge) is placed by
 *   the verb that moved it.
 * Openings of deleted walls are dropped. Mutates `after.openings`. Returns null,
 * or a refusal message naming the first opening that no longer fits (the caller
 * then discards the edit). An opening that was already invalid before the edit
 * is dropped instead of blocking it (self-healing, like {@link pruneOpenings}).
 */
export const reprojectOpenings = (before: SceneModel, after: SceneModel): string | null => {
  if (!after.openings) return null;
  const touched = new Set<Id>();
  for (const o of Object.values(after.openings)) {
    if (o.free) continue; // v118: no wall to follow
    const w = after.walls[o.wallId];
    if (!w) {
      delete after.openings[o.id];
      continue;
    }
    const wOld = before.walls[o.wallId];
    const oOld0 = before.openings?.[o.id];
    const oOld = oOld0 && !oOld0.free ? oOld0 : undefined;
    // An opening a verb moved to another wall (split, merge), or hosted from free
    // (v118), is placed by that verb, but still checked: it must fit where it landed.
    const changedWall = (!!oOld0 && !!oOld0.free) || (!!oOld && oOld.wallId !== o.wallId);
    if (!changedWall && (!wOld || sameBaseline(wOld, w))) continue;
    touched.add(o.id);
    if (!oOld || !wOld || changedWall || rigidlyMoved(wOld, w)) continue;
    const a0 = wOld.baseline[oOld.segIndex];
    const b0 = wOld.baseline[oOld.segIndex + 1];
    const len0 = a0 && b0 ? length(sub(b0, a0)) : 0;
    if (!a0 || !b0 || len0 === 0) continue; // stale before the edit; the fit check decides
    const t0 = oOld.distance + oOld.width / 2;
    const centre: Vec2 = [a0[0] + ((b0[0] - a0[0]) * t0) / len0, a0[1] + ((b0[1] - a0[1]) * t0) / len0];

    // Since v77 a wall is one run and no edit changes its vertex count (a new
    // node splits the wall, `splitWallAt`), so the opening stays on its run and
    // its old centre is projected onto the run's new position.
    const i = Math.min(oOld.segIndex, w.baseline.length - 2);
    const a = w.baseline[i];
    const b = w.baseline[i + 1];
    const len = a && b ? length(sub(b, a)) : 0;
    if (len === 0) continue;
    const dir: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const t = (centre[0] - a[0]) * dir[0] + (centre[1] - a[1]) * dir[1];
    // Write only if different (identity spine): an opening that keeps its spot keeps its record.
    const distance = Math.round((t - o.width / 2) * 1e6) / 1e6;
    if (!Object.is(o.segIndex, i)) o.segIndex = i;
    if (!Object.is(o.distance, distance)) o.distance = distance;
  }
  for (const id of touched) {
    const o = after.openings[id];
    if (o.free) continue;
    const why = openingFits(after, o);
    if (!why) continue;
    const old = before.openings?.[id];
    if (!old || (!old.free && openingFits(before, old) !== null)) {
      delete after.openings[id]; // already broken before this edit: heal, don't block
      continue;
    }
    const wallName = after.walls[o.wallId]?.name;
    return `Edit refused: ${o.kind} ${o.id} on wall ${wallName ? `"${wallName}"` : o.wallId} would no longer fit (${why}). Move or delete the ${o.kind} first.`;
  }
  return null;
};
