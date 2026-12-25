/**
 * Incumbent adapter of `hidden-line-projection@1` (design sections 3.6 and 9,
 * commit 9): the vendored three-edge-projection `ProjectionGenerator`
 * (src/vendor/three-edge-projection, README-VENDOR.md), driven ONLY through
 * its sync iterator (the upstream async API is broken under our dependency
 * versions). The only importer of the vendored generator.
 *
 * The body of the former `hlrPlanTask` (src/render/projection/hlr.ts) moved
 * here verbatim: the empty-input short-circuit, `iterationTime = sliceMs`,
 * the `heightOffset` override and the zero-length filter.
 *
 * Axis convention: the generator projects along **+Y onto XZ** (three.js "up");
 * Ownplan's plan is a **Z-up world projected onto XY**. Input positions are mapped
 * ours (x, y, z) → generator (x, z, y), and output segments back (X, Z) → (x, y).
 */
import { BufferAttribute, BufferGeometry, Group, Mesh } from 'three';
import { fail, ok, type CommonReason, type Result } from '@core/blocks/port';
import { PORT, type HiddenLineProjection, type HlrMode, type HlrOutput } from '@core/blocks/hidden-line-projection/port';
import type { MeshData } from '@core/mesh/extrude';
import { ProjectionGenerator } from '../../../vendor/three-edge-projection/ProjectionGenerator.js';

/** Short SHA of the vendored commit; blocks.guard.test.ts checks it against README-VENDOR.md. */
export const THREE_EDGE_PROJECTION_SHA = '59a0a45';

/**
 * Our meshes as a generator-space three scene (axes swapped ours→theirs).
 * `below` turns the model 180° about X first, (x, y, z) → (x, −y, −z), which
 * keeps triangle winding: the generator, which always looks down, then sees the
 * model from below (the plan cut's overhead outline, mode plan3d-below).
 */
const buildProjectionScene = (meshes: MeshData[], below = false): Group => {
  const group = new Group();
  const s = below ? -1 : 1;
  for (const m of meshes) {
    const swapped = new Float32Array(m.positions.length);
    for (let i = 0; i < m.positions.length; i += 3) {
      swapped[i] = m.positions[i]; // x → x
      swapped[i + 1] = s * m.positions[i + 2]; // z → y (projection direction; viewer above)
      swapped[i + 2] = s * m.positions[i + 1]; // y → z
    }
    const geom = new BufferGeometry();
    geom.setAttribute('position', new BufferAttribute(swapped, 3));
    geom.setIndex(new BufferAttribute(m.indices.slice(), 1));
    group.add(new Mesh(geom));
  }
  group.updateMatrixWorld(true);
  return group;
};

/** One float32 ulp at the largest input coordinate (floor 2^-60). */
const float32Ulp = (maxAbs: number): number =>
  2 ** (Math.floor(Math.log2(Math.max(maxAbs, 2 ** -60))) - 23);

/**
 * The vendored generator's boundary-rule plan tolerance (README-VENDOR.md): 16
 * float32 ulp at the largest input coordinate, the resolution our MeshData
 * positions carry (design section 5.6), floor 1e-6 mm. An edge within it of an
 * occluding triangle's edge in plan runs along that edge (F1: hidden when
 * occluders cover both sides).
 */
export const boundaryTolerance = (maxAbs: number): number =>
  Math.max(1e-6, 16 * float32Ulp(maxAbs));

/**
 * The boundary rule's depth margin: 2 float32 ulp at the largest input
 * coordinate, floor 1e-6 mm. An occluder within it above an edge does not hide
 * the edge (F2: a body face 0.0004 mm, about 0.2 ulp, above a crease of an
 * interpenetrating body). Kept small because it has two visible costs: hidden
 * geometry within it beneath a face is drawn (at a site offset of 1e6 mm that
 * is 0.125 mm), and where an edge dives beneath a face at slope s, the piece
 * within the margin, about margin/s long, stays visible.
 */
export const boundaryDepthTolerance = (maxAbs: number): number =>
  Math.max(1e-6, 2 * float32Ulp(maxAbs));

/**
 * The projection as a cooperative generator: it yields roughly every `sliceMs`
 * of work so a scheduler can spread the compute across frames, and finally
 * returns the segments: stride 4 [x0, y0, x1, y1] in plan mode, stride 6
 * [x0, y0, h0, x1, y1, h1] with true heights in the plan3d modes (plan3d-below
 * looks up from beneath). Empty input short-circuits.
 */
function* planTask(meshes: MeshData[], sliceMs: number, mode: HlrMode = 'plan'): Generator<void, Float32Array> {
  if (meshes.length === 0 || meshes.every((m) => m.positions.length === 0)) {
    return new Float32Array(0);
  }
  const scene = buildProjectionScene(meshes, mode === 'plan3d-below');
  const generator = new ProjectionGenerator();
  generator.iterationTime = sliceMs;
  // Occluder reach must cover the model's full height: the edge/occluder BVH
  // pairing extends each edge's bounds up by this much (upstream default 1e3 —
  // a unit-scale assumption that silently broke occlusion in mm models: a
  // canopy >1m above a trunk never even paired with it).
  let minZ = Infinity;
  let maxZ = -Infinity;
  let maxAbs = 0;
  for (const m of meshes) {
    const p = m.positions;
    for (let i = 0; i < p.length; i++) {
      const a = Math.abs(p[i]);
      if (a > maxAbs) maxAbs = a;
    }
    for (let i = 2; i < p.length; i += 3) {
      if (p[i] < minZ) minZ = p[i];
      if (p[i] > maxZ) maxZ = p[i];
    }
  }
  generator.heightOffset = Math.max(1e3, (maxZ - minZ) * 1.01);
  generator.tolerance = boundaryTolerance(maxAbs);
  generator.depthTolerance = boundaryDepthTolerance(maxAbs);
  const task = generator.generate(scene);
  let r = task.next();
  while (!r.done) {
    yield;
    r = task.next();
  }
  if (mode !== 'plan') {
    // Heights are kept: the per-mesh segments are 3D (lerped along the real
    // edge, vendor overlapUtils.overlapsToLines); only the flattening
    // `getLineGeometry` zeroes them. Generator (X, Y, Z) = ours (x, z, y),
    // times −1 on Y and Z for the from-below turn.
    const s = mode === 'plan3d-below' ? -1 : 1;
    const segsByMesh = (r.value.visibleEdges as unknown as { meshToSegments: Map<unknown, Float32Array[]> })
      .meshToSegments;
    const raw: number[] = [];
    for (const segs of segsByMesh.values()) {
      for (const g of segs) {
        const x0 = g[0];
        const y0 = s * g[2];
        const x1 = g[3];
        const y1 = s * g[5];
        if (Math.hypot(x1 - x0, y1 - y0) < 1e-6) continue; // vertical or fully hidden
        raw.push(x0, y0, s * g[1], x1, y1, s * g[4]);
      }
    }
    return new Float32Array(raw);
  }
  // Visible edges only (hidden edges are a later, style-driven feature). The
  // generator emits flattened segments in its XZ plane; map back to our XY.
  // Fully-hidden edges surface as zero-length segments (the overlap inversion
  // emits [0,0]/[1,1] ranges) — drop them so buffers stay tight.
  const lineGeom = r.value.visibleEdges.getLineGeometry();
  const pos = lineGeom.getAttribute('position');
  const raw: number[] = [];
  for (let i = 0; i < pos.count; i += 2) {
    const x0 = pos.getX(i);
    const y0 = pos.getZ(i);
    const x1 = pos.getX(i + 1);
    const y1 = pos.getZ(i + 1);
    if (Math.hypot(x1 - x0, y1 - y0) < 1e-6) continue;
    raw.push(x0, y0, x1, y1);
  }
  lineGeom.dispose();
  return new Float32Array(raw);
}

export const threeEdgeProjectionVendored: HiddenLineProjection = {
  port: PORT,
  id: `three-edge-projection@${THREE_EDGE_PROJECTION_SHA}`,
  licence: 'MIT',
  loading: 'bundled',
  layer: 'render',
  caps: {
    modes: ['plan', 'plan3d', 'plan3d-below'],
    hiddenEdges: false,
    intersectionEdges: true,
    creaseAngleDeg: 50,
    cooperative: true,
    domFree: true,
    deterministic: true,
  },
  *task(req): Generator<void, Result<HlrOutput, CommonReason>> {
    try {
      const visible = yield* planTask([...req.meshes], req.sliceMs, req.mode);
      return ok({ stride: req.mode === 'plan' ? 4 : 6, visible });
    } catch (err) {
      return fail('engine-error', err);
    }
  },
};
