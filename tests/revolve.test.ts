/**
 * Verbs — RevolveSolid (the lathe).
 *
 * A profile offset from the axis, revolved, must produce a **watertight,
 * consistently-wound** mesh: a full 2π sweep wraps into a closed torus (no
 * caps); a partial sweep is closed by two cross-section end caps. Watertightness
 * is verified topologically — every directed edge has exactly one occurrence and
 * exactly one reverse twin (the closed-2-manifold condition Manifold needs).
 */
import { describe, it, expect } from 'vitest';
import {
  revolveOutline,
  revolveUprightOutline,
  buildRevolveMesh,
  revolveSectionMeshes,
  revolveFootprint,
  resolveRevolveSweep,
  createRevolve,
  emptyModel,
  createPolygonProfile,
  type SceneModel,
} from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';

// A 200×200 square wholly on the +y side of the x-axis (no straddle, no pole).
const SQUARE: Vec2[] = [
  [100, 100],
  [300, 100],
  [300, 300],
  [100, 300],
];
const X_AXIS_ORIGIN: Vec2 = [0, 0];
const X_AXIS_DIR: Vec2 = [1, 0];

/** Directed-edge audit: a closed 2-manifold has each directed edge once, with a reverse twin. */
const edgeAudit = (indices: Uint32Array) => {
  const count = new Map<string, number>();
  for (let i = 0; i < indices.length; i += 3) {
    const t = [indices[i], indices[i + 1], indices[i + 2]];
    for (let e = 0; e < 3; e++) {
      const k = `${t[e]},${t[(e + 1) % 3]}`;
      count.set(k, (count.get(k) ?? 0) + 1);
    }
  }
  let consistent = true; // no directed edge used twice (no duplicate/flipped face)
  let closed = true; // every directed edge has its reverse (no boundary/hole)
  for (const [k, c] of count) {
    if (c !== 1) consistent = false;
    const [u, v] = k.split(',');
    if (!count.has(`${v},${u}`)) closed = false;
  }
  return { consistent, closed };
};

const zRange = (positions: Float32Array) => {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 2; i < positions.length; i += 3) {
    if (positions[i] < min) min = positions[i];
    if (positions[i] > max) max = positions[i];
  }
  return { min, max };
};

/** Signed volume (divergence sum over triangles); >0 means outward-consistent winding. */
const signedVolume = (positions: Float32Array, indices: Uint32Array) => {
  let v = 0;
  const p = (k: number): [number, number, number] => [positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]];
  for (let i = 0; i < indices.length; i += 3) {
    const [ax, ay, az] = p(indices[i]);
    const [bx, by, bz] = p(indices[i + 1]);
    const [cx, cy, cz] = p(indices[i + 2]);
    v += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  return v;
};

describe('revolveOutline — watertightness', () => {
  it('a full 2π revolve is a closed, consistently-wound torus (no caps)', () => {
    const md = revolveOutline(SQUARE, X_AXIS_ORIGIN, X_AXIS_DIR, 2 * Math.PI, 0)!;
    expect(md).not.toBeNull();
    const { consistent, closed } = edgeAudit(md.indices);
    expect(consistent).toBe(true);
    expect(closed).toBe(true);
    // Reaches ≈±maxD (300) in Z near φ = 90° / 270° (slices don't land exactly
    // on the quarter turns, so it approaches but need not equal 300).
    const { min, max } = zRange(md.positions);
    expect(max).toBeGreaterThan(299);
    expect(max).toBeLessThanOrEqual(300.001);
    expect(min).toBeLessThan(-299);
    expect(min).toBeGreaterThanOrEqual(-300.001);
  });

  it('a partial revolve is closed by two end caps (still watertight)', () => {
    const md = revolveOutline(SQUARE, X_AXIS_ORIGIN, X_AXIS_DIR, Math.PI / 2, 0)!;
    expect(md).not.toBeNull();
    const { consistent, closed } = edgeAudit(md.indices);
    expect(consistent).toBe(true);
    expect(closed).toBe(true);
    // 90° sweep lifts the far edge (d=300) to Z=300; the start ring stays at Z=0.
    const { min, max } = zRange(md.positions);
    expect(min).toBeCloseTo(0, 6);
    expect(max).toBeCloseTo(300, 1);
  });
});

describe('revolveOutline — rejections', () => {
  it('rejects a profile that straddles the axis', () => {
    const straddling: Vec2[] = [[100, -100], [300, -100], [300, 100], [100, 100]];
    expect(revolveOutline(straddling, X_AXIS_ORIGIN, X_AXIS_DIR, Math.PI, 0)).toBeNull();
  });

  it('rejects a near-zero sweep, a degenerate axis, and < 3 points', () => {
    expect(revolveOutline(SQUARE, X_AXIS_ORIGIN, X_AXIS_DIR, 0, 0)).toBeNull();
    expect(revolveOutline(SQUARE, X_AXIS_ORIGIN, [0, 0], Math.PI, 0)).toBeNull();
    expect(revolveOutline([[100, 100], [300, 100]], X_AXIS_ORIGIN, X_AXIS_DIR, Math.PI, 0)).toBeNull();
  });
});

describe('buildRevolveMesh + resolveRevolveSweep', () => {
  const modelWithRevolve = (): { m: SceneModel; revolveId: string } => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, SQUARE, 'section');
    const revolveId = 'rev-1';
    m.revolves[revolveId] = {
      id: revolveId,
      name: 'Lathe 1',
      sections: [{ profileId: pid }],
      axisOrigin: X_AXIS_ORIGIN,
      axisDir: X_AXIS_DIR,
      sweepAngle: 2 * Math.PI,
    };
    return { m, revolveId };
  };

  it('builds a watertight mesh from a model revolve', () => {
    const { m, revolveId } = modelWithRevolve();
    const md = buildRevolveMesh(m, m.revolves[revolveId])!;
    expect(md).not.toBeNull();
    expect(edgeAudit(md.indices).closed).toBe(true);
  });

  it('an angle parameter (degrees) drives the sweep', () => {
    const { m, revolveId } = modelWithRevolve();
    m.parameters['pa'] = { id: 'pa', name: 'Sweep', value: 90, unit: 'deg', kind: 'angle' };
    m.revolves[revolveId].sweepAngleParameterId = 'pa';
    expect(resolveRevolveSweep(m, m.revolves[revolveId])).toBeCloseTo(Math.PI / 2, 9);
    m.parameters['pa'].value = 180;
    expect(resolveRevolveSweep(m, m.revolves[revolveId])).toBeCloseTo(Math.PI, 9);
  });

  it('createRevolve puts the default axis 1mm off the profile → a clean watertight solid', () => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, SQUARE, 'section');
    const id = createRevolve(m, [{ profileId: pid }]);
    const r = m.revolves[id];
    expect(r.axisOrigin[0]).toBeCloseTo(99, 6); // minX(100) − 1mm, no pole
    expect(r.sweepAngle).toBeCloseTo(2 * Math.PI, 9);
    expect(edgeAudit(buildRevolveMesh(m, r)!.indices).closed).toBe(true);
  });

  it('baseOffset shifts the whole body up in Z (height offset above the level base)', () => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, SQUARE, 'section');
    const id = createRevolve(m, [{ profileId: pid }], { axisOrigin: [0, 0], axisDir: [0, 1], upright: true });
    const before = zRange(buildRevolveMesh(m, m.revolves[id])!.positions);
    m.revolves[id].baseOffset = 1000;
    const after = zRange(buildRevolveMesh(m, m.revolves[id])!.positions);
    expect(after.min).toBeCloseTo(before.min + 1000, 3);
    expect(after.max).toBeCloseTo(before.max + 1000, 3);
  });

  it('createRevolve carries the upright flag through to a vertical-lathe body', () => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, SQUARE, 'section');
    const id = createRevolve(m, [{ profileId: pid }], { axisOrigin: [0, 0], axisDir: [0, 1], upright: true });
    expect(m.revolves[id].upright).toBe(true);
    const md = buildRevolveMesh(m, m.revolves[id])!;
    // Upright: the profile's y reads as height (Z 100..300), not a plan lathe.
    const { min, max } = zRange(md.positions);
    expect(min).toBeCloseTo(100, 3);
    expect(max).toBeCloseTo(300, 3);
    expect(edgeAudit(md.indices).closed).toBe(true);
  });
});

// The vertical-axis lathe the Sweep Editor produces: the profile reads as
// (radius across, height up) and the body stands upright in +Z.
describe('revolveUprightOutline — watertightness + orientation', () => {
  const V_AXIS_ORIGIN: Vec2 = [0, 0];
  const V_AXIS_DIR: Vec2 = [0, 1]; // vertical sketch axis

  it('a full 2π upright revolve is a closed, outward-wound washer standing in +Z', () => {
    const md = revolveUprightOutline(SQUARE, V_AXIS_ORIGIN, V_AXIS_DIR, 2 * Math.PI, 0)!;
    expect(md).not.toBeNull();
    const { consistent, closed } = edgeAudit(md.indices);
    expect(consistent).toBe(true);
    expect(closed).toBe(true);
    // Outward-consistent winding → positive volume (annulus R 100..300, height 200).
    expect(signedVolume(md.positions, md.indices)).toBeGreaterThan(4.5e7);
    // Height comes from the profile's y (100..300); no dome into Z beyond it.
    const { min, max } = zRange(md.positions);
    expect(min).toBeCloseTo(100, 3);
    expect(max).toBeCloseTo(300, 3);
  });

  it('a partial upright revolve is closed by two end caps (still watertight, outward)', () => {
    const md = revolveUprightOutline(SQUARE, V_AXIS_ORIGIN, V_AXIS_DIR, Math.PI / 2, 0)!;
    expect(md).not.toBeNull();
    const { consistent, closed } = edgeAudit(md.indices);
    expect(consistent).toBe(true);
    expect(closed).toBe(true);
    expect(signedVolume(md.positions, md.indices)).toBeGreaterThan(0);
  });

  it('rejects a profile straddling the vertical axis, a zero sweep, and < 3 points', () => {
    const straddling: Vec2[] = [[-100, 100], [100, 100], [100, 300], [-100, 300]];
    expect(revolveUprightOutline(straddling, V_AXIS_ORIGIN, V_AXIS_DIR, Math.PI, 0)).toBeNull();
    expect(revolveUprightOutline(SQUARE, V_AXIS_ORIGIN, V_AXIS_DIR, 0, 0)).toBeNull();
    expect(revolveUprightOutline([[100, 100], [300, 100]], V_AXIS_ORIGIN, V_AXIS_DIR, Math.PI, 0)).toBeNull();
  });
});

// 2D plan footprint (convex hull of the projected body) — the placed revolve's
// plan representation. The hull reads as the body's bounding disc for a full lathe.
describe('revolveFootprint', () => {
  const shoelaceArea = (ring: Vec2[]) => {
    let a = 0;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % ring.length];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return Math.abs(a) / 2;
  };
  const maxRadius = (ring: Vec2[], o: Vec2) => Math.max(...ring.map((p) => Math.hypot(p[0] - o[0], p[1] - o[1])));

  const uprightRevolve = (origin: Vec2 = [0, 0]): { m: SceneModel; id: string } => {
    const m = emptyModel();
    // Profile offset so its radius spans 100..300 from the vertical axis at `origin`.
    const prof: Vec2[] = SQUARE.map((p) => [p[0] + origin[0], p[1] + origin[1]]);
    const pid = createPolygonProfile(m, prof, 'section');
    const id = createRevolve(m, [{ profileId: pid }], { axisOrigin: origin, axisDir: [0, 1], upright: true });
    return { m, id };
  };

  it('a full upright lathe footprints as a disc of the body radius', () => {
    const { m, id } = uprightRevolve();
    const ring = revolveFootprint(m, m.revolves[id]);
    expect(ring.length).toBeGreaterThanOrEqual(3);
    // Outer radius ≈ 300 (the profile's far edge); a polygon inscribed in that circle.
    expect(maxRadius(ring, [0, 0])).toBeGreaterThan(298);
    expect(maxRadius(ring, [0, 0])).toBeLessThanOrEqual(300.5);
    expect(shoelaceArea(ring)).toBeGreaterThan(250000); // ≈ π·300² = 282743
  });

  it('translates rigidly with the axis+profile (footprint follows the body)', () => {
    const centroid = (ring: Vec2[]): Vec2 => [
      ring.reduce((s, p) => s + p[0], 0) / ring.length,
      ring.reduce((s, p) => s + p[1], 0) / ring.length,
    ];
    const base = uprightRevolve([0, 0]);
    const shifted = uprightRevolve([1000, 500]);
    const cb = centroid(revolveFootprint(base.m, base.m.revolves[base.id]));
    const cs = centroid(revolveFootprint(shifted.m, shifted.m.revolves[shifted.id]));
    expect(cs[0] - cb[0]).toBeCloseTo(1000, 0);
    expect(cs[1] - cb[1]).toBeCloseTo(500, 0);
  });

  it('a plan-axis lathe yields a non-degenerate footprint', () => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, SQUARE, 'section');
    const id = createRevolve(m, [{ profileId: pid }], { axisOrigin: X_AXIS_ORIGIN, axisDir: X_AXIS_DIR });
    const ring = revolveFootprint(m, m.revolves[id]);
    expect(ring.length).toBeGreaterThanOrEqual(3);
    expect(shoelaceArea(ring)).toBeGreaterThan(0);
  });
});

// A revolve holding several sections — one body + material each (v39).
describe('multi-section revolve', () => {
  const OUTER: Vec2[] = [[500, 100], [700, 100], [700, 300], [500, 300]]; // a second ring further from x=0

  it('emits one body per section (own material, else the revolve default) and merges watertight', () => {
    const m = emptyModel();
    const p1 = createPolygonProfile(m, SQUARE, 's1');
    const p2 = createPolygonProfile(m, OUTER, 's2');
    const id = createRevolve(m, [{ profileId: p1, materialId: 'mat-a' }, { profileId: p2 }], {
      axisOrigin: [0, 0],
      axisDir: [0, 1],
      upright: true,
      materialId: 'mat-def',
    });

    const secs = revolveSectionMeshes(m, m.revolves[id]);
    expect(secs).toHaveLength(2);
    expect(secs[0].materialId).toBe('mat-a'); // section's own
    expect(secs[1].materialId).toBe('mat-def'); // falls back to the revolve default

    const merged = buildRevolveMesh(m, m.revolves[id])!;
    expect(merged.positions.length).toBe(secs[0].mesh.positions.length + secs[1].mesh.positions.length);
    const { consistent, closed } = edgeAudit(merged.indices); // two disjoint closed bodies
    expect(consistent).toBe(true);
    expect(closed).toBe(true);
  });
});
