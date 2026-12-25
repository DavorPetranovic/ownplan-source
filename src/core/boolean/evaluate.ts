/**
 * Evaluate associative Solid Element Operations into derived bodies.
 *
 * For every `SolidOp`, the target solid's mesh is combined with each operator's
 * mesh through the `mesh-boolean-3d` block (subtract / union / intersect), and
 * the result is returned as the same renderer-agnostic `MeshData` the 3D layer
 * already consumes (like `extrusionMeshes` / `wallMeshes`). This runs in the mesh
 * pass (not in `resolveModel`), so the solver stays geometry-light.
 *
 * Operands are top-level / world-coordinate solids: extrusions, walls, revolves,
 * sweeps, lofts, beams and columns (structural members) and (v76) terrains. A terrain is an open surface; it is closed
 * into a solid only here, on demand, and never displayed closed:
 * - as a target, or as an operator of a plain subtract, Subtract down or an
 *   intersect: the soil volume, its base TIN swept down to an adaptive cap
 *   ({@link terrainCapZ}: the lowest point of the chain minus 100 mm);
 * - as the operator of Subtract up: the air volume, swept up past the chain.
 * Terrain operators bypass `sweptCutters` (a closed terrain's trailing faces
 * would be its flat cap). Each terrain operand is preflighted
 * (`terrainPreflight`): a pinched rim, a broken TIN or far-from-origin
 * coordinates fail with a named reason ({@link booleanStatus}) and the target
 * keeps its plain body. A combine that fails with a terrain in the chain is
 * retried once with every mesh of the chain snapped to one power-of-two grid
 * ({@link retrySnapGrid}: at least 1e-3 mm and coarse enough to be exact in
 * Float32 at the chain's extent, so it moves vertices at survey coordinates
 * too); the retry is skipped when the snap moves nothing.
 *
 * Results are cached per target, keyed on the content of the chain (target key,
 * each op's operation + extrude + operand keys, the cap, the engine): a terrain
 * operand by `terrainKey`, any other by `meshKey` of its mesh. Commits clone the
 * model, so identity caches would miss every edit; content keys make unrelated
 * edits hits for every target kind.
 *
 * The engine (manifold-3d in production) is installed into the block's slot by the
 * render layer; welding the extruder's triangle soup and releasing WASM handles
 * live in its adapter (`blocks/mesh-boolean-3d/manifold.ts`).
 */
import { type SceneModel, type SolidOp, type SolidOperation, type Id } from '../types';
import { type MeshData, buildExtrusionMesh } from '../mesh/extrude';
import { buildWallMesh } from '../wall/mesh';
import { buildRevolveMesh } from '../mesh/revolve';
import { buildSweepMesh } from '../mesh/sweep';
import { buildLoftMesh } from '../mesh/loft';
import { buildStructuralMesh } from '../structural';
import { meshBoolean3D } from '../blocks/mesh-boolean-3d';
import { terrainBaseMesh } from '../terrain/triangulate';
import { terrainPreflight, type TerrainPreflightReason } from '../terrain/solid';
import { meshKey, terrainKey } from '../hash';
import { isSealedTable } from '../deps/depsIndex';
import { sharedElementMeshes } from '../mesh/sharedElementMeshes';
import { closeTinToZ, sweptCutters, zRange } from './sweep';

/** How far (mm) an extruded cutter, or a terrain closure, runs past the chain. */
const SWEEP_MARGIN = 100;

/** Finest grid (mm) the chain is snapped to on the one retry after an engine error. */
const RETRY_SNAP = 1e-3;

/**
 * The retry grid for a chain whose coordinates reach `maxAbs` mm: the smallest
 * power of two that is at least {@link RETRY_SNAP} and 4 Float32 ulps at
 * `maxAbs`. A multiple of it is exact in Float32, so the snap survives being
 * stored (a 1e-3 grid is below the Float32 spacing past about 16 m).
 */
export const retrySnapGrid = (maxAbs: number): number => 2 ** Math.ceil(Math.log2(Math.max(RETRY_SNAP, maxAbs * 2 ** -21)));

const maxAbsOf = (m: MeshData): number => {
  let max = 0;
  const p = m.positions;
  for (let i = 0; i < p.length; i++) {
    const a = Math.abs(p[i]);
    if (a > max) max = a;
  }
  return max;
};

/**
 * The plain (un-cut) render mesh for a boolean operand: extrusion, wall, revolve, sweep, loft,
 * beam or column. Null for a terrain (an open surface). A beam or column builds afresh on
 * every call (no cache: its body also follows its shared section profile and its storeys).
 * A wall or extrusion of a store model (sealed tables) is read from the session's
 * shared body cache, so the chain and the 3D layers build a changed body once
 * per edit and an unchanged one not at all (review 2026-11-21 item 38). Any other
 * model builds afresh.
 */
export const solidOperandMesh = (model: SceneModel, id: Id): MeshData | null => {
  if (model.extrusions[id]) {
    if (isSealedTable(model.extrusions)) return sharedElementMeshes.extrusionMesh(model, id);
    return buildExtrusionMesh(model, model.extrusions[id]);
  }
  if (model.walls[id]) return isSealedTable(model.walls) ? sharedElementMeshes.wallMesh(model, id) : buildWallMesh(model, id);
  if (model.revolves[id]) return buildRevolveMesh(model, model.revolves[id]);
  if (model.sweeps[id]) return buildSweepMesh(model, model.sweeps[id]);
  if (model.lofts[id]) return buildLoftMesh(model, model.lofts[id]);
  const member = model.structuralMembers?.[id];
  if (member) return buildStructuralMesh(model, member);
  return null;
};

/** The raw operand mesh the chain is built from: a terrain gives its open base TIN. */
const rawOperandMesh = (model: SceneModel, id: Id, tkey: (id: Id) => string): MeshData | null => {
  const t = model.terrains[id];
  if (t) return terrainBaseMesh(t, tkey(id));
  return solidOperandMesh(model, id);
};

/** Why a target's boolean failed. */
export type BooleanFailReason = TerrainPreflightReason | 'engine-error' | 'operand-error';

/** The outcome of a target's boolean chain (see {@link booleanStatus}). */
export type BooleanStatus =
  | { state: 'ok' }
  /** The CSG engine is not installed yet: the target draws plain for now. */
  | { state: 'pending' }
  /** The chain failed; the target draws its plain body. `operandId` names the operand at fault when known. */
  | { state: 'failed'; reason: BooleanFailReason; operandId?: Id; detail?: string };

interface TargetResult {
  key: string;
  mesh: MeshData | null;
  status: BooleanStatus;
  /** The terrain closure base (lowest chain point minus the margin). */
  capZ: number;
  /** `terrainKey` of a terrain target (saves the display re-hashing it). */
  tkey?: string;
}

/** Per-target result cache (content-keyed; pruned to live targets by {@link booleanMeshes}). */
const resultCache = new Map<Id, TargetResult>();

/** Number of `combine` calls made (tests: proves cache hits). */
let combineCalls = 0;
export const booleanCombineCount = (): number => combineCalls;
/** Drop every cached boolean result (tests). */
export const clearBooleanCache = (): void => resultCache.clear();

/** Group ops by their target so multiple ops on one solid compose into one body. */
const groupByTarget = (ops: SolidOp[]): Map<Id, SolidOp[]> => {
  const byTarget = new Map<Id, SolidOp[]>();
  for (const op of ops) {
    const list = byTarget.get(op.targetId);
    if (list) list.push(op);
    else byTarget.set(op.targetId, [op]);
  }
  return byTarget;
};

/** Snap a mesh to `grid`; `moved` reports whether any coordinate changed. */
export const snapMesh = (m: MeshData, grid: number): { mesh: MeshData; moved: boolean } => {
  const src = m.positions;
  const positions = new Float32Array(src.length);
  let moved = false;
  for (let i = 0; i < src.length; i++) {
    positions[i] = Math.round(src[i] / grid) * grid;
    if (positions[i] !== src[i]) moved = true;
  }
  return { mesh: { positions, indices: m.indices }, moved };
};

/**
 * Evaluate one target's chain (cached). Null when the target has no raw mesh
 * (not an operand, or a terrain without a surface: then a failed status). A
 * non-terrain target mesh that throws propagates, as before the block existed.
 */
const evaluateTarget = (model: SceneModel, targetId: Id, targetOps: SolidOp[]): TargetResult | null => {
  const csg = meshBoolean3D.current();
  const isTerrain = (id: Id) => id in model.terrains;
  // terrainKey once per terrain per evaluation: it is the cost of a cache hit.
  const tkeys = new Map<Id, string>();
  const tkey = (id: Id): string => {
    let k = tkeys.get(id);
    if (k === undefined) tkeys.set(id, (k = terrainKey(model.terrains[id])));
    return k;
  };
  const target = rawOperandMesh(model, targetId, tkey); // outside the try, as before
  if (!target) {
    if (!isTerrain(targetId)) return null;
    return { key: '', mesh: null, status: { state: 'failed', reason: 'not-closed', operandId: targetId }, capZ: 0 };
  }

  // Raw operator meshes, in chain order (may throw: buildWallMesh).
  const raw = new Map<Id, MeshData | null>();
  let span = zRange(target);
  let key: string;
  try {
    for (const op of targetOps) for (const id of op.operatorIds) if (!raw.has(id)) raw.set(id, rawOperandMesh(model, id, tkey));
    // The span (v75, v76) is taken from RAW meshes: a terrain contributes its
    // TIN's z range, never its closure (that would be circular). It is needed
    // when an op extrudes or any operand is a terrain; a union may add material
    // beyond the target, so every operand counts.
    const needsSpan = targetOps.some((o) => o.extrude) || isTerrain(targetId) || [...raw.keys()].some(isTerrain);
    if (needsSpan) {
      for (const m of raw.values()) {
        if (!m) continue;
        const r = zRange(m);
        span = { min: Math.min(span.min, r.min), max: Math.max(span.max, r.max) };
      }
    }
    const operandKey = (id: Id): string => {
      if (isTerrain(id)) return `t:${tkey(id)}`;
      const m = raw.get(id);
      return m ? `m:${meshKey([m])}` : 'none';
    };
    key = [
      meshBoolean3D.key(),
      isTerrain(targetId) ? `t:${tkey(targetId)}` : `m:${meshKey([target])}`,
      span.min,
      span.max,
      ...targetOps.map((op) => `${op.operation}/${op.extrude ?? ''}/${op.operatorIds.map(operandKey).join(',')}`),
    ].join('|');
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('booleanMeshes: CSG failed for target', targetId, err);
    return { key: '', mesh: null, status: { state: 'failed', reason: 'operand-error', detail: String(err) }, capZ: span.min - SWEEP_MARGIN };
  }
  const capZ = span.min - SWEEP_MARGIN;
  const lidZ = span.max + SWEEP_MARGIN;

  const targetTkey = isTerrain(targetId) ? tkey(targetId) : undefined;
  if (!csg) return { key: '', mesh: null, status: { state: 'pending' }, capZ, tkey: targetTkey };
  const cached = resultCache.get(targetId);
  if (cached && cached.key === key) return cached;

  const done = (r: Omit<TargetResult, 'key' | 'capZ'>): TargetResult => {
    const out = { ...r, key, capZ, tkey: targetTkey };
    resultCache.set(targetId, out);
    return out;
  };

  // Preflight every terrain operand before any closure.
  for (const id of [targetId, ...raw.keys()]) {
    if (!isTerrain(id)) continue;
    const m = id === targetId ? target : raw.get(id);
    const reason = m ? terrainPreflight(m) : 'not-closed';
    if (reason) return done({ mesh: null, status: { state: 'failed', reason, operandId: id } });
  }

  // One grid for the whole chain, so vertices the operands share stay shared.
  let maxAbs = Math.max(Math.abs(capZ), Math.abs(lidZ), maxAbsOf(target));
  for (const m of raw.values()) if (m) maxAbs = Math.max(maxAbs, maxAbsOf(m));
  const grid = retrySnapGrid(maxAbs);

  const build = (snap: boolean): { target: MeshData; chain: { op: SolidOperation; mesh: MeshData }[]; moved: boolean } => {
    let moved = false;
    const s = (m: MeshData): MeshData => {
      if (!snap) return m;
      const r = snapMesh(m, grid);
      if (r.moved) moved = true;
      return r.mesh;
    };
    const close = (m: MeshData, dir: 'up' | 'down', z: number) => closeTinToZ(m, dir, z);
    const chain: { op: SolidOperation; mesh: MeshData }[] = [];
    for (const op of targetOps) {
      for (const operatorId of op.operatorIds) {
        const mesh = raw.get(operatorId);
        if (!mesh) continue;
        if (isTerrain(operatorId)) {
          // Subtract up removes the air above the ground; every other role is the soil below.
          if (op.operation === 'subtract' && op.extrude === 'up') chain.push({ op: 'subtract', mesh: close(mesh, 'up', lidZ) });
          else chain.push({ op: op.operation, mesh: close(mesh, 'down', capZ) });
        } else if (op.operation === 'subtract' && op.extrude) {
          const limit = op.extrude === 'up' ? lidZ : capZ;
          const cutters = sweptCutters(mesh, op.extrude, limit);
          // No trailing faces, or an overhang too intricate to sweep: cut plain, and say so.
          if (cutters.length === 0) {
            // eslint-disable-next-line no-console
            console.warn('booleanMeshes: could not extend operator', operatorId, op.extrude, '- cutting it plain');
            chain.push({ op: 'subtract', mesh });
          }
          for (const c of cutters) chain.push({ op: 'subtract', mesh: c });
        } else chain.push({ op: op.operation, mesh });
      }
    }
    const out = {
      target: s(isTerrain(targetId) ? close(target, 'down', capZ) : target),
      chain: chain.map((e) => ({ op: e.op, mesh: s(e.mesh) })),
    };
    return { ...out, moved };
  };

  const hasTerrain = isTerrain(targetId) || [...raw.keys()].some(isTerrain);
  let detail = '';
  for (const snap of hasTerrain ? [false, true] : [false]) {
    let input: ReturnType<typeof build>;
    try {
      input = build(snap);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('booleanMeshes: CSG failed for target', targetId, err);
      return done({ mesh: null, status: { state: 'failed', reason: 'operand-error', detail: String(err) } });
    }
    if (snap && !input.moved) break; // the same input would fail the same way
    combineCalls++;
    const r = csg.combine({ target: input.target, ops: input.chain });
    if (r.ok) return done({ mesh: r.value.mesh, status: { state: 'ok' } });
    meshBoolean3D.report(r);
    detail = `${r.reason}${r.detail !== undefined ? `: ${String(r.detail)}` : ''}`;
    // eslint-disable-next-line no-console
    console.warn('booleanMeshes: CSG failed for target', targetId, r.reason, r.detail);
  }
  return done({ mesh: null, status: { state: 'failed', reason: 'engine-error', detail } });
};

/**
 * Derive the cut body for every solid that is a boolean target, keyed by target
 * id. Returns an empty map when the engine isn't ready yet or there are no ops;
 * the render layer then falls back to the target's plain mesh, so nothing
 * disappears during the async WASM load. A target whose CSG fails (degenerate /
 * non-manifold operand, a failed terrain preflight, or an operator mesh that
 * throws) is skipped, not crashed (see {@link booleanStatus}); a non-terrain
 * target mesh that throws propagates, as before the block existed.
 */
export const booleanMeshes = (model: SceneModel): Record<Id, MeshData> => {
  const out: Record<Id, MeshData> = {};
  const ops = Object.values(model.solidOps);
  const groups = groupByTarget(ops);
  for (const id of [...resultCache.keys()]) if (!groups.has(id)) resultCache.delete(id);
  if (!meshBoolean3D.current() || ops.length === 0) return out;
  for (const [targetId, targetOps] of groups) {
    const r = evaluateTarget(model, targetId, targetOps);
    if (r?.mesh) out[targetId] = r.mesh;
  }
  return out;
};

/** The cut body of one boolean target, or null (not a target, engine not ready, or failed). */
export const booleanMesh = (model: SceneModel, targetId: Id): MeshData | null => {
  const ops = Object.values(model.solidOps).filter((op) => op.targetId === targetId);
  if (ops.length === 0) return null;
  return evaluateTarget(model, targetId, ops)?.mesh ?? null;
};

/** The outcome of a target's boolean chain, or null when `targetId` is not a boolean target. */
export const booleanStatus = (model: SceneModel, targetId: Id): BooleanStatus | null => {
  const ops = Object.values(model.solidOps).filter((op) => op.targetId === targetId);
  if (ops.length === 0) return null;
  return evaluateTarget(model, targetId, ops)?.status ?? null;
};

/**
 * A terrain target's whole outcome from one chain evaluation: the cut body
 * (null when pending or failed), the status, and the cap z the closure used.
 * Null when `targetId` is not a terrain boolean target. One call instead of
 * {@link booleanMesh} + {@link terrainCapZ}, which would each re-derive the key.
 */
export const terrainBooleanResult = (
  model: SceneModel,
  targetId: Id,
): { mesh: MeshData | null; status: BooleanStatus; capZ: number | null; tkey: string } | null => {
  if (!(targetId in model.terrains)) return null;
  const ops = Object.values(model.solidOps).filter((op) => op.targetId === targetId);
  if (ops.length === 0) return null;
  const r = evaluateTarget(model, targetId, ops);
  if (!r) return null;
  return { mesh: r.mesh, status: r.status, capZ: r.key ? r.capZ : null, tkey: r.tkey ?? terrainKey(model.terrains[targetId]) };
};

/**
 * The z of the hidden base cap a terrain target was closed to (the lowest point
 * of its chain's raw meshes minus 100 mm), or null when `targetId` is not a
 * terrain boolean target. Lets the display classify (and drop) the cap faces.
 */
export const terrainCapZ = (model: SceneModel, targetId: Id): number | null => {
  if (!(targetId in model.terrains)) return null;
  const ops = Object.values(model.solidOps).filter((op) => op.targetId === targetId);
  if (ops.length === 0) return null;
  const r = evaluateTarget(model, targetId, ops);
  return r && r.key ? r.capZ : null;
};
