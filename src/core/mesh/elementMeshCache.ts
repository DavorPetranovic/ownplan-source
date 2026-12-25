/**
 * Per-element 3D derive for walls and extrusions (incremental scale stage 7,
 * design section 5 "Upstream derivation is the actual wall").
 *
 * `wallMeshes(model)` and `extrusionMeshes(model)` rebuild every body on every
 * commit, and the 3D view called `wallMeshes` three times per commit. Here
 * each element's body is cached with an **input signature**: the values its
 * builder reads, gathered by `wallMeshInputs` / `extrusionMeshInputs` and the
 * element's profile and edge records. A body is reused while every signature
 * part is equal to the one it was built from; records compare by identity
 * first and by value when the identity differs (a record handed back equal
 * but re-created), derived parts (junction layers, stairwell rings, roof top)
 * by value. So the cache is a pure function of its inputs: undo, redo and a
 * revisit of an earlier value all find the right body or rebuild it, never a
 * stale one.
 *
 * What a builder reads is checked in CI with the read recorder
 * (tests/elementMeshCache.test.ts): `buildWallMeshFrom` reads nothing through
 * the model, `buildExtrusionMeshFrom` reads only the extrusion's profiles and
 * their edges, and the signature lists those records. The junction layers stay
 * a whole-model computation (`resolveWallLayers`, memoized per model and shared
 * with the plan); stage 8 makes them incremental.
 *
 * `wallMeshes` / `extrusionMeshes` here return the same record, key order
 * included, as the core functions of the same name, and the same object for
 * the same model (so the three wall readers of a commit share one pass).
 */
import type { Id, SceneModel } from '../types';
import { buildWallMeshFrom, wallMeshInputs } from '../wall/mesh';
import { buildExtrusionMeshFrom, extrusionMeshInputs, type MeshData } from './extrude';

import { sameSignature, sameValue } from '../sameValue';

export { sameSignature, sameValue };

interface Entry {
  sig: unknown[];
  mesh: MeshData | null;
}

/** The records an extrusion's builder reads through the model: each profile, then its edges in order. */
const profileRecords = (model: SceneModel, profileId: Id, out: unknown[]): void => {
  const p = model.profiles[profileId];
  out.push(profileId, p);
  if (!p) return;
  for (const eid of p.edgeIds) out.push(model.edges[eid]);
};

/** The signature of one wall's body, with the inputs to build it (null: no such wall). */
export const wallSignature = (model: SceneModel, wallId: Id) => {
  const inputs = wallMeshInputs(model, wallId);
  if (!inputs) return null;
  const sig: unknown[] = [inputs.wall, inputs.layers, inputs.baseZ, inputs.h, inputs.roofTop, inputs.openings.length, ...inputs.openings];
  return { inputs, sig };
};

/** The signature of one extrusion's body, with the inputs to build it. */
export const extrusionSignature = (model: SceneModel, id: Id) => {
  const ex = model.extrusions[id];
  if (!ex) return null;
  const inputs = extrusionMeshInputs(model, ex);
  const sig: unknown[] = [ex, inputs.height, inputs.baseZ, inputs.tiltAngle, inputs.wells];
  profileRecords(model, ex.outerProfileId, sig);
  const holes = ex.holeProfileIds ?? [];
  sig.push(holes.length);
  for (const h of holes) profileRecords(model, h, sig);
  return { inputs, sig };
};

/** Counters for tests and the drivers. */
export interface ElementMeshStats {
  wallBuilds: number;
  extrusionBuilds: number;
  wallHits: number;
  extrusionHits: number;
}

export class ElementMeshCache {
  private walls = new Map<Id, Entry>();
  private extrusions = new Map<Id, Entry>();
  private wallsOf = new WeakMap<SceneModel, Record<Id, MeshData>>();
  private extrusionsOf = new WeakMap<SceneModel, Record<Id, MeshData>>();
  stats: ElementMeshStats = { wallBuilds: 0, extrusionBuilds: 0, wallHits: 0, extrusionHits: 0 };

  /** One wall's body (null when degenerate or missing). */
  wallMesh(model: SceneModel, wallId: Id): MeshData | null {
    const s = wallSignature(model, wallId);
    if (!s) {
      this.walls.delete(wallId);
      return null;
    }
    const hit = this.walls.get(wallId);
    if (hit && sameSignature(hit.sig, s.sig)) {
      this.stats.wallHits++;
      return hit.mesh;
    }
    this.stats.wallBuilds++;
    const mesh = buildWallMeshFrom(s.inputs);
    this.walls.set(wallId, { sig: s.sig, mesh });
    return mesh;
  }

  /** One extrusion's body (null when degenerate or missing). */
  extrusionMesh(model: SceneModel, id: Id): MeshData | null {
    const s = extrusionSignature(model, id);
    if (!s) {
      this.extrusions.delete(id);
      return null;
    }
    const hit = this.extrusions.get(id);
    if (hit && sameSignature(hit.sig, s.sig)) {
      this.stats.extrusionHits++;
      return hit.mesh;
    }
    this.stats.extrusionBuilds++;
    const mesh = buildExtrusionMeshFrom(model, s.inputs);
    this.extrusions.set(id, { sig: s.sig, mesh });
    return mesh;
  }

  /** Same result as core `wallMeshes(model)`; one pass per model object. */
  wallMeshes(model: SceneModel): Record<Id, MeshData> {
    const done = this.wallsOf.get(model);
    if (done) return done;
    const out: Record<Id, MeshData> = {};
    for (const w of Object.values(model.walls)) {
      const mesh = this.wallMesh(model, w.id);
      if (mesh) out[w.id] = mesh;
    }
    for (const id of this.walls.keys()) if (!model.walls[id]) this.walls.delete(id);
    this.wallsOf.set(model, out);
    return out;
  }

  /** Same result as core `extrusionMeshes(model)`; one pass per model object. */
  extrusionMeshes(model: SceneModel): Record<Id, MeshData> {
    const done = this.extrusionsOf.get(model);
    if (done) return done;
    const out: Record<Id, MeshData> = {};
    for (const ex of Object.values(model.extrusions)) {
      const mesh = this.extrusionMesh(model, ex.id);
      if (mesh) out[ex.id] = mesh;
    }
    for (const id of this.extrusions.keys()) if (!model.extrusions[id]) this.extrusions.delete(id);
    this.extrusionsOf.set(model, out);
    return out;
  }

  /**
   * Drop the bodies of elements `model` lacks (stage 15: the plan cut reads
   * single bodies, which never prune, so it sweeps once per model it reads).
   */
  prune(model: SceneModel): void {
    for (const id of this.walls.keys()) if (!model.walls[id]) this.walls.delete(id);
    for (const id of this.extrusions.keys()) if (!model.extrusions[id]) this.extrusions.delete(id);
  }

  /** Forget everything (tests; a cold derive). */
  clear(): void {
    this.walls.clear();
    this.extrusions.clear();
    this.wallsOf = new WeakMap();
    this.extrusionsOf = new WeakMap();
    this.stats = { wallBuilds: 0, extrusionBuilds: 0, wallHits: 0, extrusionHits: 0 };
  }
}
