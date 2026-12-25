/**
 * HLR plan projection (dev note: "robust projection method" for 3D elements).
 * Exercises the vendored ProjectionGenerator through our adapter: axis mapping
 * (the generator projects along +Y/XZ; our plan is Z-down/XY), real solid
 * meshes from the core builders, and the content-hash cache key.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  createRevolve,
  extrudeOutline,
  buildRevolveMesh,
  revolveSectionMeshes,
  type MeshData,
} from '../src/core/index';
import { hlrPlanSegments, hlrKey } from '../src/render/projection/hlr';

/** Bounding box over plan segments [x0,y0,x1,y1,...]. */
const segBounds = (segs: Float32Array) => {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < segs.length; i += 2) {
    if (segs[i] < minX) minX = segs[i];
    if (segs[i] > maxX) maxX = segs[i];
    if (segs[i + 1] < minY) minY = segs[i + 1];
    if (segs[i + 1] > maxY) maxY = segs[i + 1];
  }
  return { minX, minY, maxX, maxY };
};

// A 1000×2000 plan rectangle extruded 3000 high: the height must NOT leak into
// the plan bbox (this is the axis-mapping tripwire — a wrong swap shows 3000).
const boxMesh = (): MeshData =>
  extrudeOutline([[0, 0], [1000, 0], [1000, 2000], [0, 2000]], [], 0, 3000)!;

describe('hlrPlanSegments — axis mapping + output', () => {
  it('projects an extruded box to its plan rectangle (height stays out of XY)', () => {
    const segs = hlrPlanSegments([boxMesh()]);
    expect(segs.length).toBeGreaterThan(0);
    const b = segBounds(segs);
    expect(b.minX).toBeCloseTo(0, 3);
    expect(b.maxX).toBeCloseTo(1000, 3);
    expect(b.minY).toBeCloseTo(0, 3);
    expect(b.maxY).toBeCloseTo(2000, 3); // plan Y = our Y, not the 3000 height
  });

  it('projects an upright revolve to a plan disc of the body radius (smooth rim emitted)', () => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, [[100, 100], [300, 100], [300, 300], [100, 300]], 'sec');
    const id = createRevolve(m, [{ profileId: pid }], { axisOrigin: [0, 0], axisDir: [0, 1], upright: true });
    const mesh = buildRevolveMesh(m, m.revolves[id])!;
    const segs = hlrPlanSegments([mesh]);
    expect(segs.length).toBeGreaterThan(0);
    const b = segBounds(segs);
    // Outer rim at r≈300 in BOTH plan axes (a circle, not the profile rectangle).
    expect(b.maxX).toBeGreaterThan(295);
    expect(b.maxY).toBeGreaterThan(295);
    expect(b.minX).toBeLessThan(-295);
    expect(b.minY).toBeLessThan(-295);
  });

  it('returns empty for no meshes', () => {
    expect(hlrPlanSegments([]).length).toBe(0);
  });
});

/** Total plan length of segments whose midpoint radius (from origin) is < r. */
const lengthWithinRadius = (segs: Float32Array, r: number): number => {
  let len = 0;
  for (let i = 0; i < segs.length; i += 4) {
    const mid = Math.hypot((segs[i] + segs[i + 2]) / 2, (segs[i + 1] + segs[i + 3]) / 2);
    if (mid < r) len += Math.hypot(segs[i + 2] - segs[i], segs[i + 3] - segs[i + 1]);
  }
  return len;
};

// Occlusion regressions (dev note a5c151bb: "project as one body — trunk should
// be obscured by the canopy"). Root cause was the vendored generator's
// heightOffset: occluders more than 1e3 units above an edge never paired in the
// BVH walk, silently disabling occlusion in mm models.
describe('hlrPlanSegments — hidden-line occlusion', () => {
  it('a tree revolve (trunk + canopy sections) shows no trunk lines in plan', () => {
    // The live-save tree, axis at origin: trunk r0-100 h0-2000 under a canopy
    // r0-1500 h2000-3608 — the canopy fully covers the trunk from above.
    const m = emptyModel();
    const trunk = createPolygonProfile(m, [[0, 0], [100, 0], [100, 2000], [0, 2000]], 'trunk');
    const canopy = createPolygonProfile(m, [[0, 2000], [700, 2000], [1500, 2800], [1500, 2808], [700, 3608], [0, 3608]], 'canopy');
    const id = createRevolve(m, [{ profileId: trunk }, { profileId: canopy }], {
      axisOrigin: [0, 0],
      axisDir: [0, 1],
      sweepAngle: 2 * Math.PI,
      upright: true,
    });
    const meshes = revolveSectionMeshes(m, m.revolves[id]).map((s) => s.mesh);
    const combined = hlrPlanSegments(meshes);
    const trunkAlone = hlrPlanSegments([meshes[0]]);
    // Alone, the trunk projects its r≈100 rim; under the canopy it must vanish.
    expect(lengthWithinRadius(trunkAlone, 300)).toBeGreaterThan(500);
    expect(lengthWithinRadius(combined, 300)).toBeLessThan(1);
    // The canopy rim survives.
    expect(lengthWithinRadius(combined, 1600) - lengthWithinRadius(combined, 1400)).toBeGreaterThan(10000);
  });

  it('a box wholly under a larger slab contributes no visible plan length', () => {
    const small = extrudeOutline([[0, 0], [500, 0], [500, 500], [0, 500]], [], 0, 1000)!; // h 0..1000
    const slab = extrudeOutline([[-1000, -1000], [1500, -1000], [1500, 1500], [-1000, 1500]], [], 1500, 500)!; // h 1500..2000, spans over it
    const segs = hlrPlanSegments([small, slab]);
    // Nothing visible in the small box's XY zone (interior of the slab).
    let inZone = 0;
    for (let i = 0; i < segs.length; i += 4) {
      const mx = (segs[i] + segs[i + 2]) / 2;
      const my = (segs[i + 1] + segs[i + 3]) / 2;
      if (mx > -1 && mx < 501 && my > -1 && my < 501) inZone += Math.hypot(segs[i + 2] - segs[i], segs[i + 3] - segs[i + 1]);
    }
    expect(inZone).toBeLessThan(1);
    expect(segs.length).toBeGreaterThan(0); // the slab's own rectangle remains
  });
});

describe('hlrKey — content hash cache key', () => {
  it('same geometry content → same key (fresh arrays)', () => {
    expect(hlrKey([boxMesh()])).toBe(hlrKey([boxMesh()]));
  });

  it('a nudged vertex → different key', () => {
    const a = boxMesh();
    const b = boxMesh();
    b.positions[0] += 0.5;
    expect(hlrKey([a])).not.toBe(hlrKey([b]));
  });

  it('mesh grouping matters ([A,B] vs [AB-ish]) and empty is stable', () => {
    const a = boxMesh();
    expect(hlrKey([a, a])).not.toBe(hlrKey([a]));
    expect(hlrKey([])).toBe(hlrKey([]));
  });
});
