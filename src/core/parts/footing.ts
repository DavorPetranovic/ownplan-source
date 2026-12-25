/**
 * Footings (v99, gap G11): strip footings under walls and pad footings under
 * columns, generated from their hosts. A footing is an extrusion whose
 * `footing` record names its host, its width (strip width or pad side) and
 * its depth; its top is the host's base and it hangs `depth` below. The
 * outline follows the host: the commit that moves or deletes a wall or column
 * moves or removes its footing in the same step ({@link followFootingsW}), and
 * {@link syncFootings} (Generate footings) re-derives every one.
 *
 * Footings draw on a footing plan (`View.partsPlan: 'footing'`), in sections
 * and in 3D, never on a floor plan.
 */
import type { Column, Extrusion, FootingSpec, Id, SceneModel, Wall } from '../types';
import { LEVEL_0_ID } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { wallThickness } from '../model';
import { sameValue } from '../sameValue';
import { offsetPolyline, wallBaselinePolyline, wallOffsets } from '../wall/outline';
import { columnZRange, isColumn, structuralHomeLevel } from '../structural';
import { inPlaceWriter, type Writes } from '../modelWriter';
import { isSealedTable } from '../deps/depsIndex';
import { createPartExtrusion, levelElevation, partsOf } from './common';

export const DEFAULT_STRIP_WIDTH = 450;
export const DEFAULT_STRIP_DEPTH = 500;
export const DEFAULT_PAD_WIDTH = 900;
export const DEFAULT_PAD_DEPTH = 500;
export const MIN_FOOTING_SIZE = 50;

const unit = (a: Vec2, b: Vec2): Vec2 | null => {
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return l > 1e-9 ? [(b[0] - a[0]) / l, (b[1] - a[1]) / l] : null;
};

/**
 * A strip footing's outline under a wall: the band `width` wide centred on the
 * wall's centre line, running past each free end by half its width so strips
 * meeting at a corner overlap into a full corner. Empty for a degenerate wall.
 */
export const stripFootingRing = (m: SceneModel, w: Wall, width: number): Vec2[] => {
  const pts = wallBaselinePolyline(w).map((p): Vec2 => [p[0], p[1]]);
  if (pts.length < 2) return [];
  const { left, right } = wallOffsets(w.justification, wallThickness(m, w));
  const centre = offsetPolyline(pts, (left - right) / 2);
  const n = centre.length;
  const closed = n >= 4 && Math.hypot(centre[0][0] - centre[n - 1][0], centre[0][1] - centre[n - 1][1]) < 1e-6;
  if (!closed) {
    const d0 = unit(centre[1], centre[0]);
    const d1 = unit(centre[n - 2], centre[n - 1]);
    if (!d0 || !d1) return [];
    centre[0] = [centre[0][0] + (d0[0] * width) / 2, centre[0][1] + (d0[1] * width) / 2];
    centre[n - 1] = [centre[n - 1][0] + (d1[0] * width) / 2, centre[n - 1][1] + (d1[1] * width) / 2];
  }
  const l = offsetPolyline(centre, width / 2);
  const r = offsetPolyline(centre, -width / 2);
  return [...l, ...r.reverse()];
};

/** A pad footing's outline under a column: a square of side `width`, turned with the column. */
export const padFootingRing = (c: Column, width: number): Vec2[] => {
  const h = width / 2;
  const cos = Math.cos(c.rotation ?? 0);
  const sin = Math.sin(c.rotation ?? 0);
  return ([
    [-h, -h],
    [h, -h],
    [h, h],
    [-h, h],
  ] as Vec2[]).map(([x, y]): Vec2 => [c.position[0] + x * cos - y * sin, c.position[1] + x * sin + y * cos]);
};

/** Where a host stands: its storey, its base above that storey (mm) and its footing outline. */
const hostSite = (m: SceneModel, f: FootingSpec): { levelId: Id; base: number; ring: Vec2[] } | null => {
  if (f.host === 'wall') {
    const w = m.walls[f.hostId];
    if (!w) return null;
    return { levelId: w.levelId ?? LEVEL_0_ID, base: w.baseOffset ?? 0, ring: stripFootingRing(m, w, f.width) };
  }
  const c = m.structuralMembers?.[f.hostId];
  if (!isColumn(c)) return null;
  const levelId = structuralHomeLevel(m, c)?.id ?? LEVEL_0_ID;
  return { levelId, base: columnZRange(m, c).baseZ - levelElevation(m, levelId), ring: padFootingRing(c, f.width) };
};

/** The label a footing plan prints: "SF 450 x 500" for a strip, "PF 900 x 900 x 500" for a pad. */
export const footingLabel = (f: FootingSpec): string =>
  f.host === 'wall' ? `SF ${Math.round(f.width)} x ${Math.round(f.depth)}` : `PF ${Math.round(f.width)} x ${Math.round(f.width)} x ${Math.round(f.depth)}`;

/** The footing of a host, if it has one. */
export const footingOfHost = (m: Pick<SceneModel, 'extrusions'>, hostId: Id): Extrusion | null =>
  Object.values(m.extrusions).find((ex) => ex.part === 'footing' && ex.footing?.hostId === hostId) ?? null;

/** Write `ring` as the outline of a profile: its edges keep their ids, an edge already in place is not written. */
const writeOutlineW = (w: Writes, profileId: Id, ring: readonly Vec2[]): void => {
  const p = w.model.profiles[profileId];
  if (!p) return;
  const old = p.edgeIds.filter((e) => w.model.edges[e]);
  const ids = old.slice(0, ring.length);
  // A host that changed shape (a straightened curve) changes the edge count. New
  // ids come from the profile's, so a replayed commit draws the same ones.
  for (let k = 0; ids.length < ring.length; k++) {
    const id = `${profileId}.${k}`;
    if (!w.model.edges[id]) ids.push(id);
  }
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const e = w.model.edges[ids[i]];
    if (!e) w.put('edges', ids[i], { id: ids[i], start: [a[0], a[1]], end: [b[0], b[1]], profileId });
    else if (e.start[0] !== a[0] || e.start[1] !== a[1] || e.end[0] !== b[0] || e.end[1] !== b[1] || e.sweep !== undefined) {
      const d = w.edit('edges', e.id)!;
      d.start = [a[0], a[1]];
      d.end = [b[0], b[1]];
      delete d.sweep;
    }
  });
  for (const e of old.slice(ring.length)) w.remove('edges', e);
  if (ids.length !== p.edgeIds.length || ids.some((e, i) => e !== p.edgeIds[i])) w.edit('profiles', profileId)!.edgeIds = ids;
};

/** {@link updateFooting} through a writer: only what differs is written. */
const updateFootingW = (w: Writes, exId: Id): boolean => {
  const ex = w.model.extrusions[exId];
  if (!ex?.footing) return false;
  const site = hostSite(w.model, ex.footing);
  if (!site || site.ring.length < 3) return false;
  writeOutlineW(w, ex.outerProfileId, site.ring);
  const height = ex.footing.depth;
  const baseOffset = site.base - height;
  if (ex.levelId !== site.levelId || ex.height !== height || ex.baseOffset !== baseOffset) {
    const d = w.edit('extrusions', exId)!;
    d.levelId = site.levelId;
    d.height = height;
    d.baseOffset = baseOffset;
  }
  return true;
};

/** Re-derive one footing from its host (outline, storey, base and depth). False when the host is gone or degenerate. */
export const updateFooting = (m: SceneModel, exId: Id): boolean => updateFootingW(inPlaceWriter(m), exId);

/** Remove a footing and what names it: its profiles and edges, the links on them, its cuts and its group membership. */
const removeFootingW = (w: Writes, exId: Id): void => {
  const ex = w.model.extrusions[exId];
  if (!ex) return;
  const edges = new Set<Id>();
  for (const pid of [ex.outerProfileId, ...ex.holeProfileIds]) {
    for (const e of w.model.profiles[pid]?.edgeIds ?? []) edges.add(e);
    w.remove('profiles', pid);
  }
  for (const e of edges) w.remove('edges', e);
  for (const l of Object.values(w.model.links)) if (edges.has(l.referenceEdgeId) || edges.has(l.dependentEdgeId)) w.remove('links', l.id);
  for (const d of Object.values(w.model.componentDefs))
    if (d.memberIds.includes(exId)) w.edit('componentDefs', d.id)!.memberIds = d.memberIds.filter((x) => x !== exId);
  for (const op of Object.values(w.model.solidOps)) {
    const operators = op.operatorIds.filter((x) => x !== exId);
    if (op.targetId === exId || operators.length === 0) w.remove('solidOps', op.id);
    else if (operators.length !== op.operatorIds.length) w.edit('solidOps', op.id)!.operatorIds = operators;
  }
  w.remove('extrusions', exId);
};

/** Remove a footing and what names it. */
export const removeFooting = (m: SceneModel, exId: Id): void => removeFootingW(inPlaceWriter(m), exId);

/** The footings of a published extrusion table, found once per table (an edit that touches no extrusion keeps the table). */
const footingIdsMemo = new WeakMap<object, Id[]>();
const footingIdsOf = (m: Pick<SceneModel, 'extrusions'>): Id[] => {
  const memo = footingIdsMemo.get(m.extrusions);
  if (memo) return memo;
  const ids: Id[] = [];
  for (const ex of Object.values(m.extrusions)) if (ex.part === 'footing' && ex.footing) ids.push(ex.id);
  if (isSealedTable(m.extrusions)) footingIdsMemo.set(m.extrusions, ids);
  return ids;
};

/**
 * The commit's pass: a footing whose host this edit moved or reshaped (`before`
 * is the model the edit started from) is re-derived, and one whose host it
 * deleted is removed, in the same undo step. A footing whose host stands as it
 * did is left alone, so a hand-edited outline holds until its host changes and
 * an edit that moves no host writes nothing. One footing per host follows (a
 * second one is an older paste; Generate footings removes it). Returns how many
 * footings followed (moved or went), so the commit can let glue on their edges
 * catch up.
 */
export const followFootingsW = (before: SceneModel, w: Writes): number => {
  const ids = footingIdsOf(before);
  if (ids.length === 0) return 0;
  let followed = 0;
  const m = w.model;
  const sameSite = before.levels === m.levels && before.parameters === m.parameters && before.wallTypes === m.wallTypes;
  const hostIn = (x: SceneModel, f: FootingSpec) => (f.host === 'wall' ? x.walls[f.hostId] : x.structuralMembers?.[f.hostId]);
  const seen = new Set<Id>();
  for (const id of ids) {
    const f = w.model.extrusions[id]?.footing;
    // A verb that handed the footing to another host (split, merge) re-derived it.
    if (!f || f.hostId !== before.extrusions[id].footing!.hostId) continue;
    const old = hostIn(before, f);
    if (!old) continue;
    const now = hostIn(w.model, f);
    if (!now) {
      removeFootingW(w, id);
      followed++;
      continue;
    }
    if (seen.has(f.hostId)) continue;
    seen.add(f.hostId);
    if (old === now && sameSite) continue;
    if (sameValue(hostSite(before, f), hostSite(w.model, f))) continue;
    updateFootingW(w, id);
    followed++;
  }
  return followed;
};

export interface FootingDefaults {
  stripWidth?: number;
  stripDepth?: number;
  padWidth?: number;
  padDepth?: number;
}

export interface FootingSyncResult {
  created: Id[];
  updated: Id[];
  removed: Id[];
}

/**
 * Generate footings: every wall and column on `levelId` (null = every storey)
 * without a footing gets one at the default size; every existing footing
 * follows its host again; a footing whose host is gone is removed.
 */
export const syncFootings = (m: SceneModel, levelId: Id | null, defaults: FootingDefaults = {}): FootingSyncResult => {
  const out: FootingSyncResult = { created: [], updated: [], removed: [] };
  // One footing per host: a second one (a pasted copy) is removed.
  const seen = new Set<Id>();
  for (const ex of partsOf(m, 'footing')) {
    const hostId = ex.footing?.hostId;
    const duplicate = hostId !== undefined && seen.has(hostId);
    if (hostId !== undefined) seen.add(hostId);
    if (!duplicate && updateFooting(m, ex.id)) out.updated.push(ex.id);
    else {
      removeFooting(m, ex.id);
      out.removed.push(ex.id);
    }
  }
  const hosted = new Set(partsOf(m, 'footing').map((ex) => ex.footing!.hostId));
  const add = (f: FootingSpec, name: string): void => {
    const site = hostSite(m, f);
    if (!site || site.ring.length < 3) return;
    if (levelId !== null && site.levelId !== levelId) return;
    const id = createPartExtrusion(m, {
      name,
      outline: site.ring,
      levelId: site.levelId,
      height: f.depth,
      baseOffset: site.base - f.depth,
      part: 'footing',
      footing: f,
    });
    out.created.push(id);
  };
  for (const w of Object.values(m.walls)) {
    if (hosted.has(w.id)) continue;
    add({ host: 'wall', hostId: w.id, width: defaults.stripWidth ?? DEFAULT_STRIP_WIDTH, depth: defaults.stripDepth ?? DEFAULT_STRIP_DEPTH }, `Strip footing ${w.name}`.trim());
  }
  for (const c of Object.values(m.structuralMembers ?? {})) {
    if (!isColumn(c) || hosted.has(c.id)) continue;
    add({ host: 'column', hostId: c.id, width: defaults.padWidth ?? DEFAULT_PAD_WIDTH, depth: defaults.padDepth ?? DEFAULT_PAD_DEPTH }, `Pad footing ${c.name}`.trim());
  }
  return out;
};

/** Change a footing's width or depth and re-derive it from its host. */
export const patchFooting = (m: SceneModel, exId: Id, patch: { width?: number; depth?: number }): boolean => {
  const ex = m.extrusions[exId];
  if (!ex?.footing) return false;
  const f = { ...ex.footing };
  if (patch.width !== undefined && patch.width >= MIN_FOOTING_SIZE) f.width = patch.width;
  if (patch.depth !== undefined && patch.depth >= MIN_FOOTING_SIZE) f.depth = patch.depth;
  ex.footing = f;
  return updateFooting(m, exId);
};
