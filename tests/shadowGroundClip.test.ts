/**
 * Shadows and the ground (health review 2026-11-28): only the part of a solid
 * above the receiving ground casts. Every shadow here is checked against an
 * independent brute-force oracle: a ray from a ground point toward the sun,
 * tested against every caster triangle.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  makeId,
  encodeMesh,
  groundShadows,
  shadowCasters,
  shadowGroundZ,
  drawingTitleLine,
  sheetToSvg,
  sheetsToPdf,
  type SceneModel,
  type Id,
  type MultiPoly,
} from '../src/core/index';
import { castShadow, projectMeshShadow, sunPlanDirection, type ShadowCaster, type SunDir } from '../src/core/solar/shadow';
import type { PolyWithHoles } from '../src/core/geometry/polyTypes';
import { syncFootings } from '../src/core/parts/footing';
import { pointInRegion } from '../src/core/geometry/clipPolygon';
import type { MeshData } from '../src/core/mesh/extrude';

type V2 = [number, number];
type V3 = [number, number, number];
const SQUARE: V2[] = [[0, 0], [5000, 0], [5000, 5000], [0, 5000]];
const SUNS: SunDir[] = [
  { altitude: 18.9, azimuth: 43 }, // 9 am, 21 June, Sydney
  { altitude: 32.7, azimuth: 359.2 }, // 12 noon
  { altitude: 18, azimuth: 318 }, // 3 pm
  { altitude: 70, azimuth: 120 },
];

const addSolid = (m: SceneModel, ring: V2[], extra: Partial<SceneModel['extrusions'][Id]>): Id => {
  const pid = createPolygonProfile(m, ring, 'P');
  const id = makeId('extrusion');
  m.extrusions[id] = { id, name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000, ...extra };
  return id;
};

/** A closed box mesh, outward wound (or inside out). */
const box = (a: V3, b: V3, insideOut = false): MeshData => {
  const [x0, y0, z0] = a;
  const [x1, y1, z1] = b;
  const positions = new Float32Array([x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1]);
  const ix = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
  if (insideOut) for (let i = 0; i < ix.length; i += 3) [ix[i], ix[i + 1]] = [ix[i + 1], ix[i]];
  return { positions, indices: new Uint32Array(ix) };
};

/** A closed, skewed octahedron about `c` with half axes `r` (no face is level or upright). */
const octahedron = (c: V3, r: V3): MeshData => {
  const [cx, cy, cz] = c;
  const positions = new Float32Array([
    cx + r[0], cy + 300, cz - 200, cx - r[0], cy - 200, cz + 350,
    cx + 250, cy + r[1], cz + 150, cx - 300, cy - r[1], cz - 250,
    cx + 400, cy + 100, cz + r[2], cx - 100, cy - 350, cz - r[2],
  ]);
  const indices = new Uint32Array([0, 2, 4, 2, 1, 4, 1, 3, 4, 3, 0, 4, 2, 0, 5, 1, 2, 5, 3, 1, 5, 0, 3, 5]);
  return { positions, indices };
};

const ringArea = (r: V2[]) => {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const n = r[(i + 1) % r.length];
    a += p[0] * n[1] - n[0] * p[1];
  }
  return Math.abs(a / 2);
};
const area = (mp: MultiPoly) => mp.reduce((s, r) => s + ringArea(r.outer as V2[]) - r.holes.reduce((h, x) => h + ringArea(x as V2[]), 0), 0);

// --- the oracle -------------------------------------------------------------

/** Distance along `d` from `o` to the triangle (Moller-Trumbore, both faces), or null. */
const rayHit = (o: V3, d: V3, a: V3, b: V3, c: V3): number | null => {
  const sub = (p: V3, r: V3): V3 => [p[0] - r[0], p[1] - r[1], p[2] - r[2]];
  const cross = (p: V3, r: V3): V3 => [p[1] * r[2] - p[2] * r[1], p[2] * r[0] - p[0] * r[2], p[0] * r[1] - p[1] * r[0]];
  const dot = (p: V3, r: V3) => p[0] * r[0] + p[1] * r[1] + p[2] * r[2];
  const e1 = sub(b, a);
  const e2 = sub(c, a);
  const h = cross(d, e2);
  const det = dot(e1, h);
  if (Math.abs(det) < 1e-6) return null;
  const s = sub(o, a);
  const u = dot(s, h) / det;
  if (u < 0 || u > 1) return null;
  const k = cross(s, e1);
  const v = dot(d, k) / det;
  if (v < 0 || u + v > 1) return null;
  return dot(e2, k) / det;
};

/** True when a ground point sees the sun blocked by any caster triangle above it. */
const oracleShaded = (casters: ShadowCaster[], p: V2, gz: number, sun: SunDir): boolean => {
  const t = sunPlanDirection(sun);
  const alt = (sun.altitude * Math.PI) / 180;
  const d: V3 = [t[0] * Math.cos(alt), t[1] * Math.cos(alt), Math.sin(alt)];
  const o: V3 = [p[0], p[1], gz];
  for (const c of casters)
    for (const { positions: q, indices: ix } of c.meshes)
      for (let i = 0; i < ix.length; i += 3) {
        const at = (k: number): V3 => [q[ix[i + k] * 3], q[ix[i + k] * 3 + 1], q[ix[i + k] * 3 + 2]];
        const hit = rayHit(o, d, at(0), at(1), at(2));
        if (hit !== null && hit * d[2] > 1) return true; // blocked at least 1 mm above the ground
      }
  return false;
};

/** Compare a drawn shadow with the oracle over a grid; returns the points tested and the disagreements. */
const compare = (shadow: MultiPoly, casters: ShadowCaster[], gz: number, sun: SunDir, min: V2, max: V2, n = 45) => {
  let tested = 0;
  let shaded = 0;
  const wrong: V2[] = [];
  const E = 12; // a point whose neighbours 12 mm away differ sits on the shadow's edge: not judged
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const p: V2 = [min[0] + ((i + 0.37) / n) * (max[0] - min[0]), min[1] + ((j + 0.61) / n) * (max[1] - min[1])];
      const want = oracleShaded(casters, p, gz, sun);
      const edge = ([[E, E], [-E, E], [E, -E], [-E, -E]] as V2[]).some(([dx, dy]) => oracleShaded(casters, [p[0] + dx, p[1] + dy], gz, sun) !== want);
      if (edge) continue;
      tested++;
      if (want) shaded++;
      const got = shadow.some((r) => pointInRegion(p, { outer: r.outer, holes: r.holes }));
      if (got !== want) wrong.push(p);
    }
  return { tested, shaded, wrong };
};

const caster = (...meshes: MeshData[]): ShadowCaster[] => [{ id: 'c', status: 'existing', meshes }];

// --- at or below the ground ---------------------------------------------------

describe('a solid at or below the ground casts nothing', () => {
  for (const sun of SUNS) {
    it(`flush paving, sun at ${sun.altitude}`, () => {
      const m = emptyModel();
      addSolid(m, SQUARE, { baseOffset: -100, height: 100 });
      expect(shadowCasters(m)).toHaveLength(1);
      expect(groundShadows(m, sun)).toMatchObject({ base: [], added: [] });
    });
    it(`a buried solid, sun at ${sun.altitude}`, () => {
      const m = emptyModel();
      addSolid(m, SQUARE, { baseOffset: -1500, height: 1200 });
      expect(groundShadows(m, sun).base).toEqual([]);
    });
  }

  it('paving within half a millimetre of the ground is flush', () => {
    const m = emptyModel();
    addSolid(m, SQUARE, { baseOffset: -99.5, height: 100 });
    expect(groundShadows(m, SUNS[0]).base).toEqual([]);
  });

  it('a proposed in-ground pool adds no overshadowing', () => {
    const m = emptyModel();
    addSolid(m, [[20000, 0], [24000, 0], [24000, 4000], [20000, 4000]], {});
    const before = area(groundShadows(m, SUNS[1]).base);
    addSolid(m, SQUARE, { baseOffset: -1500, height: 1500, renovation: 'proposed' });
    const s = groundShadows(m, SUNS[1]);
    expect(s.added).toEqual([]);
    expect(area(s.base)).toBeCloseTo(before, 3);
  });

  it('strip footings under a wall add nothing to its shadow', () => {
    const m = emptyModel();
    m.walls['w1'] = { id: 'w1', name: 'W', baseline: [[0, 0], [6000, 0]], justification: 'center', thickness: 200, height: 2700 };
    const before = groundShadows(m, SUNS[1]).base;
    expect(syncFootings(m, null).created.length).toBeGreaterThan(0);
    expect(shadowCasters(m).length).toBeGreaterThan(1);
    expect(area(groundShadows(m, SUNS[1]).base)).toBeCloseTo(area(before), 3);
  });
});

// --- partly above the ground ----------------------------------------------------

describe('a solid through the ground casts from its exposed part only', () => {
  it('a half-buried leaning wall casts what its part above the ground casts', () => {
    // A 6 m by 200 wall leaning 1 in 2 toward +Y; its buried foot sits 750 off its ground line.
    const leaning = (z0: number, z1: number): MeshData => {
      const p = box([0, 0, z0], [6000, 200, z1]).positions.slice();
      for (let i = 0; i < p.length; i += 3) p[i + 1] += 0.5 * p[i + 2];
      return { positions: p, indices: box([0, 0, 0], [1, 1, 1]).indices };
    };
    const sunk = caster(leaning(-1500, 3000));
    for (const sun of SUNS) {
      const s = castShadow(sunk, sun, 0, 0);
      expect(Math.abs(area(s) - area(castShadow(caster(leaning(0, 3000)), sun, 0, 0)))).toBeLessThan(100); // mm2
      expect(compare(s, sunk, 0, sun, [-6000, -6000], [12000, 9000]).wrong, `sun at ${sun.altitude}`).toEqual([]);
    }
  });

  it('a battered wall, wider below the ground, casts from its ground line', () => {
    // A wedge 3 m wide at z -1500 and 1 m wide at z 1500: 2 m wide at the ground.
    const positions = new Float32Array([
      -1500, 0, -1500, 1500, 0, -1500, 1500, 4000, -1500, -1500, 4000, -1500,
      -500, 0, 1500, 500, 0, 1500, 500, 4000, 1500, -500, 4000, 1500,
    ]);
    const wedge: MeshData = { positions, indices: box([0, 0, 0], [1, 1, 1]).indices };
    const s = castShadow(caster(wedge), { altitude: 89.9, azimuth: 0 }, 0, 0);
    const xs = s.flatMap((r) => r.outer.map((p) => p[0]));
    expect(Math.min(...xs)).toBeCloseTo(-1000, 0);
    expect(Math.max(...xs)).toBeCloseTo(1000, 0);
  });

  it('a closed body the ground cuts projects only its faces turned to the sun', () => {
    // Its cut faces down, so the faces turned away add nothing but cost.
    const m = emptyModel();
    m.walls['w1'] = { id: 'w1', name: 'W', baseline: [[0, 0], [2000, 500]], justification: 'center', thickness: 200, height: 2900, baseOffset: -200 };
    const wall = shadowCasters(m)[0].meshes[0]; // its sides do not share corners
    const bodies: [MeshData, boolean][] = [
      [box([0, 0, -1500], [4000, 3000, 1500]), false],
      [box([0, 0, -1500], [4000, 3000, 1500], true), true],
      [wall, false],
    ];
    for (const [b, insideOut] of bodies)
      for (const sun of SUNS) {
        const toSun = sunPlanDirection(sun);
        const alt = (sun.altitude * Math.PI) / 180;
        const s3: V3 = [toSun[0] * Math.cos(alt), toSun[1] * Math.cos(alt), Math.sin(alt)];
        const keep: number[] = [];
        for (let i = 0; i < b.indices.length; i += 3) {
          const [a, c, d] = [0, 1, 2].map((k) => [0, 1, 2].map((j) => b.positions[b.indices[i + k] * 3 + j]));
          const u = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
          const v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
          const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
          if ((insideOut ? -1 : 1) * (n[0] * s3[0] + n[1] * s3[1] + n[2] * s3[2]) >= 0) keep.push(b.indices[i], b.indices[i + 1], b.indices[i + 2]);
        }
        const run = 1 / Math.tan(alt);
        const all: PolyWithHoles[] = [];
        projectMeshShadow(b, toSun, run, 0, all);
        const lit: PolyWithHoles[] = [];
        projectMeshShadow({ positions: b.positions, indices: new Uint32Array(keep) }, toSun, run, 0, lit);
        expect(all.length, `sun at ${sun.altitude}, inside out ${insideOut}`).toBe(lit.length);
      }
  });

  const cases: { name: string; meshes: MeshData[] }[] = [
    { name: 'a box on the ground', meshes: [box([0, 0, 0], [4000, 3000, 3000])] },
    { name: 'a sunk box', meshes: [box([0, 0, -1500], [4000, 3000, 1500])] },
    { name: 'a sunk box wound inside out', meshes: [box([0, 0, -1500], [4000, 3000, 1500], true)] },
    { name: 'a sunk octahedron', meshes: [octahedron([1000, 1000, 300], [2500, 2000, 2200])] },
    { name: 'an octahedron mostly below', meshes: [octahedron([1000, 1000, -1400], [2500, 2000, 2200])] },
    {
      name: 'a pool shell with a 300 upstand, a buried tank and a raised beam',
      meshes: [
        box([0, 0, -1500], [200, 4000, 300]),
        box([3800, 0, -1500], [4000, 4000, 300]),
        box([0, 0, -1700], [4000, 4000, -1500]),
        box([5000, 0, -2500], [7000, 2000, -200]),
        box([0, 1000, 2400], [4000, 1300, 2700]),
      ],
    },
  ];
  for (const c of cases)
    for (const gz of [0, 100_000.3])
      it(`matches the ray test: ${c.name}, ground at ${gz}`, () => {
        const meshes = c.meshes.map((m) => ({ indices: m.indices, positions: m.positions.map((v, i) => (i % 3 === 2 ? v + gz : v)) }));
        for (const sun of SUNS) {
          const r = compare(castShadow(caster(...meshes), sun, 0, gz), caster(...meshes), gz, sun, [-9000, -9000], [13000, 9000]);
          expect(r.tested).toBeGreaterThan(1700);
          expect(r.shaded).toBeGreaterThan(0);
          expect(r.wrong, `sun at ${sun.altitude}`).toEqual([]);
        }
      });

  it('matches the ray test on a model: house, basement, paving, footings and an imported body', () => {
    const m = emptyModel();
    for (const [id, a, b] of [['w1', [0, 0], [8000, 0]], ['w2', [8000, 0], [8000, 6000]], ['w3', [8000, 6000], [0, 6000]], ['w4', [0, 6000], [0, 0]]] as [string, V2, V2][])
      m.walls[id] = { id, name: id, baseline: [a, b], justification: 'center', thickness: 200, height: 2700 };
    syncFootings(m, null);
    addSolid(m, SQUARE, { baseOffset: -2600, height: 2500 });
    addSolid(m, [[9000, -3000], [14000, -3000], [14000, 3000], [9000, 3000]], { baseOffset: -100, height: 100, renovation: 'proposed' });
    addSolid(m, [[-6000, 0], [-3000, 0], [-3000, 200], [-6000, 200]], { baseOffset: -800, height: 2600 });
    m.importedModelDefs['d1'] = { id: 'd1', fileName: 'o.stl', format: 'stl', parts: [{ mesh: encodeMesh(octahedron([0, 0, 0], [1500, 1200, 1800])) }], rev: 'r1' };
    m.importedModels['im1'] = { id: 'im1', name: 'O', defId: 'd1', position: [-5000, 6000], rotation: 0.4, baseOffset: -900 };
    const casters = shadowCasters(m);
    for (const sun of SUNS) {
      const s = groundShadows(m, sun);
      expect(s.added).toEqual([]);
      const r = compare(s.base, casters, shadowGroundZ(m), sun, [-18000, -10000], [18000, 10000], 60);
      expect(r.shaded).toBeGreaterThan(100);
      expect(r.wrong, `sun at ${sun.altitude}`).toEqual([]);
    }
  });
});


// --- the sheet states the ground the shadows fall on -------------------------------

describe('a shadow diagram states its assumed ground', () => {
  const model = (): SceneModel => {
    const m = emptyModel();
    addSolid(m, SQUARE, {});
    m.docSettings = { ...m.docSettings, datumOffset: 21_450 };
    m.views['v1'] = { id: 'v1', name: 'Shadows 21 June 12 noon', kind: 'plan', levelId: 'level-0', scale: 100, shadowStudy: { date: { year: 2026, month: 6, day: 21 }, hour: 12 } };
    m.views['v2'] = { id: 'v2', name: 'Ground', kind: 'plan', levelId: 'level-0', scale: 100 };
    m.sheets['s1'] = {
      id: 's1',
      name: 'Shadows',
      size: 'A1',
      viewports: {
        vp1: { id: 'vp1', viewId: 'v1', sheetRect: { x: 20, y: 60, w: 300, h: 300 } },
        vp2: { id: 'vp2', viewId: 'v2', sheetRect: { x: 400, y: 60, w: 300, h: 300 } },
      },
    };
    return m;
  };

  it('in the title line under the drawing, at the RL of the ground used, and on no other drawing', () => {
    const m = model();
    const line = (vp: string) => drawingTitleLine(m, m.sheets['s1'], m.sheets['s1'].viewports[vp], undefined, ' - ', 'A1')!;
    expect(line('vp1')).toBe('1 - Shadows 21 June 12 noon - Flat ground at RL 21.450 - 1:100 @ A1');
    expect(line('vp2')).toBe('2 - Ground - 1:100 @ A1');
    m.levels['level-0'].elevation = 300;
    expect(line('vp1')).toContain('Flat ground at RL 21.750');
    delete m.views['v1'].shadowStudy;
    expect(line('vp1')).not.toContain('Flat ground');
  });

  it('in the SVG and the PDF', () => {
    const m = model();
    expect(sheetToSvg(m, 's1').split('Flat ground at RL 21.450').length - 1).toBe(1);
    expect(new TextDecoder('latin1').decode(sheetsToPdf(m, ['s1'])).split('Flat ground at RL 21.450').length - 1).toBe(1);
  });
});
