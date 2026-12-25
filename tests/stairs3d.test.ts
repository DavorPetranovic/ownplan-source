/**
 * The 3D view's stair selector (src/render/scene3d/stairParts3d.ts): which
 * stairs it draws, the world part meshes with their fixed colours, and the
 * signature the per-stair geometry memo is keyed on. Headless, no canvas.
 */
import { describe, expect, it } from 'vitest';
import {
  createStair,
  emptyModel,
  renoContext,
  stairSite,
  withElementHides,
  type MeshData,
  type SceneModel,
} from '../src/core/index';
import { buildEdgePoints } from '../src/render/scene3d/solidBody';
import {
  STAIR_PART_COLORS,
  drawnStair,
  stairBodyKey,
  stairParts3d,
  visibleStairs3d,
} from '../src/render/scene3d/stairParts3d';
import { fullBasic } from './helpers/basicParams';

const RISE = 3_040;

/** A model with a storey 3040 above the ground and one raised 2000 above that. */
const baseModel = (): SceneModel => {
  const m = emptyModel();
  m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: RISE };
  m.levels['level-2'] = { id: 'level-2', name: 'Level 2', elevation: RISE + 2_000 };
  return m;
};

const addStair = (m: SceneModel, over: Partial<Parameters<typeof createStair>[1]> = {}) =>
  createStair(m, { position: [10_000, 5_000], rotation: 0, risers: 17, width: 900, going: 250, ...over })!;

const bounds = (meshes: MeshData[]) => {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const mesh of meshes) {
    for (let i = 0; i < mesh.positions.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], mesh.positions[i + k]);
        hi[k] = Math.max(hi[k], mesh.positions[i + k]);
      }
    }
  }
  return { lo, hi };
};

describe('stairParts3d', () => {
  it('gives concrete, treads and risers in builder order with the fixed colours', () => {
    const m = baseModel();
    const id = addStair(m);
    const parts = stairParts3d(m, m.stairs![id]);
    expect(parts.map((p) => p.part)).toEqual(['concrete', 'tread', 'riser']);
    expect(parts.map((p) => p.color)).toEqual(['#b9b9b4', '#b08968', '#d8d2c6']);
    expect(parts.map((p) => p.color)).toEqual(parts.map((p) => STAIR_PART_COLORS[p.part!]));
    expect(new Set(parts.map((p) => p.key)).size).toBe(3);
  });

  it('parts of a turned, raised stair land in world', () => {
    const m = baseModel();
    // Quarter turn: the flight climbs along +Y from (10000, 5000), home storey at 3040.
    const id = addStair(m, { rotation: Math.PI / 2 });
    m.stairs![id].levelId = 'level-1';
    const parts = stairParts3d(m, m.stairs![id]);
    expect(parts).toHaveLength(3);
    const { lo, hi } = bounds(parts.map((p) => p.mesh));
    // 16 steps x 250 going along +Y, 900 wide centred on x = 10000.
    expect(lo[0]).toBeCloseTo(10_000 - 450, 1);
    expect(hi[0]).toBeCloseTo(10_000 + 450, 1);
    expect(lo[1]).toBeCloseTo(5_000, 1);
    expect(hi[1]).toBeCloseTo(5_000 + 16 * 250, 1);
    // From the home storey up to one riser short of the storey above (2000 higher).
    expect(lo[2]).toBeCloseTo(RISE, 1);
    expect(hi[2]).toBeCloseTo(RISE + 2_000 - 2_000 / 17, 1);
    // Every part sits inside the stair's own box, none left at the origin.
    for (const p of parts) {
      const b = bounds([p.mesh]);
      expect(b.lo[0]).toBeGreaterThanOrEqual(10_000 - 450 - 0.5);
      expect(b.lo[1]).toBeGreaterThanOrEqual(5_000 - 0.5);
      expect(b.lo[2]).toBeGreaterThanOrEqual(RISE - 0.5);
    }
  });

  it('a part switched off is absent; all off draws nothing', () => {
    const m = baseModel();
    const id = addStair(m);
    const st = m.stairs![id];
    expect(stairParts3d(m, st, fullBasic({ riserOn: false })).map((p) => p.part)).toEqual(['concrete', 'tread']);
    expect(stairParts3d(m, st, fullBasic({ concreteOn: false })).map((p) => p.part)).toEqual(['tread', 'riser']);
    expect(stairParts3d(m, st, fullBasic({ treadOn: false, riserOn: false, concreteOn: false }))).toEqual([]);
  });

  it('a params override is drawn in place of the stored parameters and leaves the record alone', () => {
    const m = baseModel();
    const id = addStair(m);
    const st = m.stairs![id];
    const stored = JSON.stringify(st);
    const wide = stairParts3d(m, st, fullBasic({ width: 1_500 }));
    const plain = stairParts3d(m, st);
    const yw = bounds(wide.map((p) => p.mesh));
    const yp = bounds(plain.map((p) => p.mesh));
    expect(yw.hi[1] - yw.lo[1]).toBeCloseTo(1_500, 1);
    expect(yp.hi[1] - yp.lo[1]).toBeCloseTo(900, 1);
    expect(JSON.stringify(st)).toBe(stored);
    expect(drawnStair(st, null)).toBe(st);
    expect(drawnStair(st)).toBe(st);
  });

  it('a seed this build cannot draw has no 3D body', () => {
    const m = baseModel();
    const id = addStair(m);
    const st = { ...m.stairs![id], builder: 'no-such-builder' };
    expect(stairParts3d(m, st)).toEqual([]);
  });

  it('each part gives a crease outline, and the concrete has no line across its soffit', () => {
    const m = baseModel();
    const id = addStair(m);
    const parts = stairParts3d(m, m.stairs![id]);
    for (const p of parts) expect(buildEdgePoints(p.mesh, 30).length).toBeGreaterThan(0);
    // The soffit is one plane cut into column quads; a line across the flight
    // at a column joint would be a seam.
    const concrete = parts.find((p) => p.part === 'concrete')!;
    const pts = buildEdgePoints(concrete.mesh, 30);
    let across = 0;
    for (let i = 0; i + 1 < pts.length; i += 2) {
      const [a, b] = [pts[i], pts[i + 1]];
      const crossesWidth = Math.abs(a[1] - b[1]) > 800 && Math.abs(a[0] - b[0]) < 1e-3 && Math.abs(a[2] - b[2]) < 1e-3;
      if (crossesWidth) across++;
    }
    // One across-the-width edge per corner of the side profile: two per step
    // (16 steps), the foot, the soffit foot and the soffit's top end. A seam
    // per column joint on the soffit would add 15.
    expect(across).toBe(2 * 16 + 3);
  });
});

describe('visibleStairs3d', () => {
  it('hidden-layer and reno-hidden stairs are skipped', () => {
    const m = baseModel();
    const plain = addStair(m);
    const onLayer = addStair(m, { position: [20_000, 5_000] });
    const demolished = addStair(m, { position: [30_000, 5_000] });
    m.stairs![onLayer].layerId = 'layer-a';
    m.stairs![demolished].renovation = 'demolition';
    m.renovationFilters['f'] = {
      id: 'f',
      name: 'Proposed',
      perStatus: { existing: 'show', demolition: 'hide', proposed: 'show' },
    };
    const ids = (reno: ReturnType<typeof renoContext>, hidden: Record<string, boolean>) =>
      visibleStairs3d(m, reno, hidden).map((s) => s.id);

    expect(ids(null, {})).toEqual([plain, onLayer, demolished]);
    expect(ids(null, { 'layer-a': true })).toEqual([plain, demolished]);
    expect(ids(null, { 'layer-a': false })).toEqual([plain, onLayer, demolished]);
    expect(ids(renoContext(m, 'f'), {})).toEqual([plain, onLayer]);
    expect(ids(renoContext(m, 'f'), { 'layer-a': true })).toEqual([plain]);
  });

  it('a stair hidden by the Navigator eye is skipped', () => {
    const m = baseModel();
    const a = addStair(m);
    const b = addStair(m, { position: [20_000, 5_000] });
    const reno = withElementHides(null, m.renovationStyles, { [a]: true });
    expect(visibleStairs3d(m, reno, {}).map((s) => s.id)).toEqual([b]);
  });

  it('a model with no stairs draws none', () => {
    const m = emptyModel();
    delete m.stairs;
    expect(visibleStairs3d(m, null, {})).toEqual([]);
  });
});

describe('stairBodyKey', () => {
  it('is equal for a cloned record and differs when the body would', () => {
    const m = baseModel();
    const id = addStair(m);
    const st = m.stairs![id];
    const site = stairSite(m, st);
    const key = stairBodyKey(st, site);
    // The store clones the model on every commit.
    expect(stairBodyKey(structuredClone(st), stairSite(structuredClone(m), st))).toBe(key);
    // Fields the body never reads.
    expect(stairBodyKey({ ...st, name: 'Other', layerId: 'x', renovation: 'proposed', anchor: [10, 0] }, site)).toBe(key);
    expect(stairBodyKey({ ...st, position: [1, 2] }, site)).not.toBe(key);
    expect(stairBodyKey({ ...st, rotation: 0.5 }, site)).not.toBe(key);
    expect(stairBodyKey(drawnStair(st, fullBasic({ waist: 200 })), site)).not.toBe(key);
    expect(stairBodyKey(st, { ...site, baseZ: 100 })).not.toBe(key);
    expect(stairBodyKey(st, { ...site, storeyRise: 2_700 })).not.toBe(key);
    // A storey moved under the stair changes its site.
    const m2 = structuredClone(m);
    m2.levels['level-1'].elevation = 2_700;
    expect(stairBodyKey(st, stairSite(m2, st))).not.toBe(key);
  });
});
