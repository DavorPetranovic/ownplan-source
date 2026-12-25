/**
 * Structural members (v82): beams and columns placed with a section profile.
 * Frames and handedness, heights from storeys, the body mesh, the plan outline,
 * hit testing, and persistence.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BEAM_Z,
  DEFAULT_COLUMN_HEIGHT,
  LEVEL_0_ID,
  buildStructuralMesh,
  createStructuralMember,
  deserializeModel,
  emptyModel,
  layerUsage,
  serializeModel,
  structuralFrame,
  structuralHit,
  structuralPlan,
  structuralSnapSegments,
  structuralZBounds,
  type Beam,
  type Column,
  type SceneModel,
} from '@core/index';

const close = (a: number, b: number, tol = 1e-3): void => expect(Math.abs(a - b)).toBeLessThanOrEqual(tol);

const twoStoreys = (): SceneModel => {
  const m = emptyModel();
  m.levels['l1'] = { id: 'l1', name: 'Level 1', elevation: 3000 };
  return m;
};

/** Signed volume of a closed mesh (positive = outward-facing triangles). */
const volume = (pos: Float32Array, idx: Uint32Array): number => {
  let v = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3;
    const b = idx[i + 1] * 3;
    const c = idx[i + 2] * 3;
    v +=
      (pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) -
        pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) +
        pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c])) /
      6;
  }
  return v;
};

describe('beams', () => {
  it('a level beam hangs under its reference line (top centre) at the given height', () => {
    const m = emptyModel();
    const id = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [4000, 0], startZ: 2700 });
    const b = m.structuralMembers![id] as Beam;
    expect(b.name).toBe('Beam 1');
    expect(b.endZ).toBe(2700);
    expect(b.anchor).toBeUndefined();
    expect(b.sectionProfileId).toBeUndefined(); // the default profile, stored as absent
    const z = structuralZBounds(m, b)!;
    close(z.maxZ, 2700);
    close(z.minZ, 2700 - 90);
    const mesh = buildStructuralMesh(m, b)!;
    close(volume(mesh.positions, mesh.indices), 90 * 45 * 4000, 1);
  });

  it('profile x points left of the line, y up', () => {
    const m = emptyModel();
    const id = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [1000, 0] });
    const f = structuralFrame(m, m.structuralMembers![id])!;
    expect(f.x.map((v) => Math.round(v))).toEqual([0, 1, 0]);
    expect(f.y.map((v) => Math.round(v))).toEqual([0, 0, 1]);
    expect(f.dir.map((v) => Math.round(v))).toEqual([1, 0, 0]);
  });

  it('a mirrored angle turns its heel to the other side; the body still faces out', () => {
    const m = emptyModel();
    m.sectionProfiles['ang'] = { id: 'ang', name: 'L', shape: 'angle', dims: { d: 100, b: 75, t: 8 } };
    const a = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [1000, 0], sectionProfileId: 'ang', anchor: 5 });
    const b = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [1000, 0], sectionProfileId: 'ang', anchor: 5, mirrored: true });
    const ya = structuralPlan(m, m.structuralMembers![a])!;
    const yb = structuralPlan(m, m.structuralMembers![b])!;
    // Plan outlines are the same band; the bodies differ in where the vertical leg sits.
    const legY = (id: string): number => {
      const mesh = buildStructuralMesh(m, m.structuralMembers![id])!;
      // Points high up belong to the vertical leg: their mean y tells its side.
      let s = 0;
      let n = 0;
      for (let i = 0; i < mesh.positions.length; i += 3) {
        if (mesh.positions[i + 2] > DEFAULT_BEAM_Z + 30) {
          s += mesh.positions[i + 1];
          n++;
        }
      }
      return s / n;
    };
    expect(Math.sign(legY(a))).toBe(-Math.sign(legY(b)));
    expect(ya.rings[0].length).toBeGreaterThan(2);
    expect(yb.rings[0].length).toBeGreaterThan(2);
    for (const id of [a, b]) {
      const mesh = buildStructuralMesh(m, m.structuralMembers![id])!;
      expect(volume(mesh.positions, mesh.indices)).toBeGreaterThan(0);
    }
  });

  it('a sloped beam runs from start height to end height, and a hollow profile keeps its hole', () => {
    const m = emptyModel();
    const id = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [3000, 0], startZ: 2400, endZ: 3400, sectionProfileId: 'sp-89shs5', anchor: 5 });
    const z = structuralZBounds(m, m.structuralMembers![id])!;
    expect(z.minZ).toBeLessThan(2400);
    expect(z.maxZ).toBeGreaterThan(3400);
    const mesh = buildStructuralMesh(m, m.structuralMembers![id])!;
    const len = Math.hypot(3000, 1000);
    // 89x89x5.0 SHS: outer corners 12.5, inner 7.5 (AS/NZS 1163 rule for t > 3).
    const corner = (r: number): number => 4 * r * r * (1 - Math.PI / 4);
    const area = 89 * 89 - corner(12.5) - (79 * 79 - corner(7.5));
    const v = volume(mesh.positions, mesh.indices);
    expect(Math.abs(v - area * len) / (area * len)).toBeLessThan(0.01);
  });

  it('refuses a beam with no length in plan', () => {
    expect(() => createStructuralMember(emptyModel(), { kind: 'beam', start: [5, 5], end: [5, 5] })).toThrow();
  });

  it('hits inside its plan outline and snaps to its edges and line', () => {
    const m = emptyModel();
    const id = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [2000, 0], sectionProfileId: 'sp-200ub25' });
    const b = m.structuralMembers![id];
    expect(structuralHit(m, b, [1000, 30])).toBe(true);
    expect(structuralHit(m, b, [1000, 200])).toBe(false);
    expect(structuralHit(m, b, [1000, 70], 5)).toBe(true);
    expect(structuralSnapSegments(m, b).length).toBeGreaterThan(4);
  });
});

describe('columns', () => {
  it('stands from its storey to the next one, its profile cut exactly in plan', () => {
    const m = twoStoreys();
    const id = createStructuralMember(m, { kind: 'column', position: [500, 500], sectionProfileId: 'sp-200ub25', levelId: LEVEL_0_ID });
    const c = m.structuralMembers![id] as Column;
    const z = structuralZBounds(m, c)!;
    close(z.minZ, 0);
    close(z.maxZ, 3000);
    const plan = structuralPlan(m, c)!;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [x, y] of plan.rings[0]) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    // Rotation 0: profile x (width 133) along plan X, depth 203.2 along plan Y.
    close(maxX - minX, 133);
    close(maxY - minY, 203.2);
    close((minX + maxX) / 2, 500);
    expect(structuralHit(m, c, [500, 500])).toBe(true);
    // The web is 5.8 thick: a point beside it, between the flanges, misses.
    expect(structuralHit(m, c, [530, 500])).toBe(false);
  });

  it('turns with its rotation, follows an unlinked height, and a base offset', () => {
    const m = twoStoreys();
    const id = createStructuralMember(m, { kind: 'column', position: [0, 0], rotation: Math.PI / 2, topLinked: false, height: 2000, baseOffset: 150 });
    const c = m.structuralMembers![id] as Column;
    const f = structuralFrame(m, c)!;
    expect(f.x.map((v) => Math.round(v))).toEqual([0, 1, 0]);
    expect(f.y.map((v) => Math.round(v))).toEqual([-1, 0, 0]);
    const z = structuralZBounds(m, c)!;
    close(z.minZ, 150);
    close(z.maxZ, 2150);
  });

  it('with no storey above and no height, is the default height', () => {
    const m = emptyModel();
    const id = createStructuralMember(m, { kind: 'column', position: [0, 0] });
    close(structuralZBounds(m, m.structuralMembers![id])!.maxZ, DEFAULT_COLUMN_HEIGHT);
  });

  it('draws with the default profile when its own is deleted', () => {
    const m = emptyModel();
    const id = createStructuralMember(m, { kind: 'column', position: [0, 0], sectionProfileId: 'sp-89shs5' });
    delete m.sectionProfiles['sp-89shs5'];
    const mesh = buildStructuralMesh(m, m.structuralMembers![id])!;
    close(volume(mesh.positions, mesh.indices), 90 * 45 * DEFAULT_COLUMN_HEIGHT, 1);
  });
});

describe('persistence and layers', () => {
  it('members round-trip and count on their layer', () => {
    const m = emptyModel();
    m.layers['L'] = { id: 'L', name: 'Structure' } as never;
    createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [1000, 0], layerId: 'L' });
    createStructuralMember(m, { kind: 'column', position: [0, 0], layerId: 'L', anchor: 1, roll: 0.5, mirrored: true });
    const back = deserializeModel(serializeModel(m));
    expect(back.structuralMembers).toEqual(m.structuralMembers);
    expect(layerUsage(back).get('L')).toBe(2);
  });
});
