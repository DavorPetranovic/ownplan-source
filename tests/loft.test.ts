/**
 * Verbs — LoftSolid (ruled skin through stacked sections).
 *
 * Sections are resampled to a common vertex count and skinned into a watertight,
 * consistently-wound solid — verified topologically (every directed edge once,
 * with a reverse twin). Covers equal-count sections (a frustum), unequal-count
 * sections (resampling), rejections, and the model + createLoft path.
 */
import { describe, it, expect } from 'vitest';
import {
  loftOutline,
  resampleRing,
  buildLoftMesh,
  createLoft,
  emptyModel,
  createPolygonProfile,
  type SceneModel,
} from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';

const SMALL: Vec2[] = [[-100, -100], [100, -100], [100, 100], [-100, 100]];
const LARGE: Vec2[] = [[-200, -200], [200, -200], [200, 200], [-200, 200]];
const HEX: Vec2[] = [[-100, 0], [-50, -87], [50, -87], [100, 0], [50, 87], [-50, 87]];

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

describe('resampleRing', () => {
  it('resamples a square to its corners at n=4', () => {
    const r = resampleRing(SMALL, 4);
    expect(r).toHaveLength(4);
    expect(r[0][0]).toBeCloseTo(-100, 6);
    expect(r[0][1]).toBeCloseTo(-100, 6);
    expect(r[2][0]).toBeCloseTo(100, 6);
    expect(r[2][1]).toBeCloseTo(100, 6);
  });

  it('returns exactly n points for an upsample', () => {
    expect(resampleRing(SMALL, 20)).toHaveLength(20);
  });
});

describe('loftOutline — watertightness', () => {
  it('two equal-count sections make a watertight frustum', () => {
    const md = loftOutline([SMALL, LARGE], [0, 1000])!;
    expect(md).not.toBeNull();
    const { consistent, closed } = edgeAudit(md.indices);
    expect(consistent).toBe(true);
    expect(closed).toBe(true);
    // Z spans the two section heights.
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 2; i < md.positions.length; i += 3) {
      minZ = Math.min(minZ, md.positions[i]);
      maxZ = Math.max(maxZ, md.positions[i]);
    }
    expect(minZ).toBeCloseTo(0, 6);
    expect(maxZ).toBeCloseTo(1000, 6);
  });

  it('unequal-count sections stay watertight (resampled to a common count)', () => {
    const md = loftOutline([SMALL, HEX, LARGE], [0, 500, 1000])!;
    expect(md).not.toBeNull();
    expect(edgeAudit(md.indices).closed).toBe(true);
    expect(edgeAudit(md.indices).consistent).toBe(true);
  });

  it('rejects fewer than 2 sections or mismatched heights', () => {
    expect(loftOutline([SMALL], [0])).toBeNull();
    expect(loftOutline([SMALL, LARGE], [0])).toBeNull();
  });
});

describe('buildLoftMesh + createLoft', () => {
  const modelWithLoft = (): { m: SceneModel; loftId: string } => {
    const m = emptyModel();
    const a = createPolygonProfile(m, SMALL, 's0');
    const b = createPolygonProfile(m, LARGE, 's1');
    const loftId = createLoft(m, [a, b], { spread: 2000 });
    return { m, loftId };
  };

  it('createLoft evenly spreads the section heights', () => {
    const { m, loftId } = modelWithLoft();
    expect(m.lofts[loftId].sectionHeights).toEqual([0, 2000]);
  });

  it('builds a watertight mesh from a model loft', () => {
    const { m, loftId } = modelWithLoft();
    const md = buildLoftMesh(m, m.lofts[loftId])!;
    expect(md).not.toBeNull();
    expect(edgeAudit(md.indices).closed).toBe(true);
  });
});
