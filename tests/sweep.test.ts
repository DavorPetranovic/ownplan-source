/**
 * Verbs — SweepSolid (cross-section along a rail).
 *
 * A closed cross-section swept along a rail must produce a watertight,
 * consistently-wound mesh — verified topologically (every directed edge once,
 * with a reverse twin), for both a straight and a curved (arc) rail. Plus the
 * geometry (the section rides the rail's left-normal / height) and the model +
 * createSweep path.
 */
import { describe, it, expect } from 'vitest';
import {
  sweepOutline,
  buildSweepMesh,
  railPolyline,
  createSweep,
  emptyModel,
  createPolygonProfile,
  createOpenPathProfile,
  LEVEL_0_ID,
  type SceneModel,
} from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';

// A 100-wide × 100-tall cross-section, centred on x, rising 0→100 in local y.
const SECTION: Vec2[] = [
  [-50, 0],
  [50, 0],
  [50, 100],
  [-50, 100],
];

const edgeAudit = (indices: Uint32Array) => {
  const count = new Map<string, number>();
  for (let i = 0; i < indices.length; i += 3) {
    const t = [indices[i], indices[i + 1], indices[i + 2]];
    for (let e = 0; e < 3; e++) {
      const k = `${t[e]},${t[(e + 1) % 3]}`;
      count.set(k, (count.get(k) ?? 0) + 1);
    }
  }
  let consistent = true;
  let closed = true;
  for (const [k, c] of count) {
    if (c !== 1) consistent = false;
    const [u, v] = k.split(',');
    if (!count.has(`${v},${u}`)) closed = false;
  }
  return { consistent, closed };
};

const bounds = (positions: Float32Array) => {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], positions[i + a]);
      max[a] = Math.max(max[a], positions[i + a]);
    }
  }
  return { min, max };
};

describe('sweepOutline', () => {
  it('a straight rail gives a watertight prism at the section height', () => {
    const rail: Vec2[] = [[0, 0], [1000, 0]];
    const md = sweepOutline(SECTION, rail, 0)!;
    expect(md).not.toBeNull();
    const { consistent, closed } = edgeAudit(md.indices);
    expect(consistent).toBe(true);
    expect(closed).toBe(true);
    // Rail along +x, left-normal [0,1]: section x → world y (−50..50), y → Z (0..100).
    const { min, max } = bounds(md.positions);
    expect(min[0]).toBeCloseTo(0, 6);
    expect(max[0]).toBeCloseTo(1000, 6);
    expect(min[1]).toBeCloseTo(-50, 6);
    expect(max[1]).toBeCloseTo(50, 6);
    expect(min[2]).toBeCloseTo(0, 6);
    expect(max[2]).toBeCloseTo(100, 6);
  });

  it('a multi-station polyline rail stays watertight', () => {
    const rail: Vec2[] = [[0, 0], [500, 0], [500, 500]];
    const md = sweepOutline(SECTION, rail, 0)!;
    expect(edgeAudit(md.indices).closed).toBe(true);
    expect(edgeAudit(md.indices).consistent).toBe(true);
  });

  it('rejects too few profile points or rail stations', () => {
    expect(sweepOutline([[0, 0], [1, 0]], [[0, 0], [1000, 0]], 0)).toBeNull();
    expect(sweepOutline(SECTION, [[0, 0]], 0)).toBeNull();
  });
});

describe('railPolyline', () => {
  it('tessellates a curved rail into many stations, keeping the endpoints', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'rail', LEVEL_0_ID);
    m.edges[m.profiles[pid].edgeIds[0]].sweep = Math.PI / 2; // curve the single rail segment
    const pts = railPolyline(m, pid);
    expect(pts.length).toBeGreaterThan(5);
    expect(pts[0]).toEqual([0, 0]);
    expect(pts[pts.length - 1]).toEqual([1000, 0]);
  });
});

describe('buildSweepMesh + createSweep', () => {
  const modelWithSweep = (curved: boolean): { m: SceneModel; sweepId: string } => {
    const m = emptyModel();
    const section = createPolygonProfile(m, SECTION, 'section');
    const rail = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'rail', LEVEL_0_ID);
    if (curved) m.edges[m.profiles[rail].edgeIds[0]].sweep = Math.PI / 3;
    const sweepId = createSweep(m, section, rail);
    return { m, sweepId };
  };

  it('builds a watertight mesh along a straight rail', () => {
    const { m, sweepId } = modelWithSweep(false);
    expect(edgeAudit(buildSweepMesh(m, m.sweeps[sweepId])!.indices).closed).toBe(true);
  });

  it('builds a watertight mesh along a curved rail', () => {
    const { m, sweepId } = modelWithSweep(true);
    const md = buildSweepMesh(m, m.sweeps[sweepId])!;
    expect(md).not.toBeNull();
    expect(edgeAudit(md.indices).closed).toBe(true);
    expect(edgeAudit(md.indices).consistent).toBe(true);
  });
});
