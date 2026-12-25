/**
 * Builder 'basic', the body (v79): a concrete flight with a waist soffit, tread
 * plates and riser plates, each its own closed mesh. The finished profile
 * (riser faces at i x going, tread tops at (i + 1) x riser height) is the same
 * for every on/off combination; the parts share it out between them.
 *
 * Side view: x up the flight, z up. Local meshes are plain doubles in the stair
 * frame, world meshes are the placed Float32 ones.
 */
import { describe, expect, it } from 'vitest';
import {
  basicStairBuilder,
  basicStairProfile,
  createStair,
  emptyModel,
  resolveStair,
  resolveStairIn,
  type BasicStairParams,
  type Stair,
  type StairLocalMesh,
  type StairSite,
} from '../src/core/index';
import type { Vec2 } from '../src/core/geometry/vec2';
import { loopArea, meshSectionCut, type SectionPlane } from '../src/core/geometry/meshSection';
import { buildEdgePoints } from '../src/render/scene3d/solidBody';
import { fullBasic } from './helpers/basicParams';
import { closedFaults, minTriangleArea, volume } from './helpers/closedMesh';
import { legacyStairPlanGeometry } from './helpers/legacyStairV77';

/** A storey of 3040 above the stair: 17 risers of 178.8. */
const SITE: StairSite = { baseZ: 0, storeyRise: 3_040 };
const siteOf = (storeyRise: number | null): StairSite => ({ baseZ: 0, storeyRise });

const body = (over: Partial<BasicStairParams> = {}, site: StairSite = SITE): StairLocalMesh[] =>
  basicStairBuilder.resolve(fullBasic(over), site).body();

type Switches = Pick<BasicStairParams, 'treadOn' | 'riserOn' | 'concreteOn'>;
const COMBOS: Switches[] = [];
for (const concreteOn of [true, false])
  for (const treadOn of [true, false]) for (const riserOn of [true, false]) COMBOS.push({ treadOn, riserOn, concreteOn });
const nameOf = (c: Switches): string =>
  [c.concreteOn && 'concrete', c.treadOn && 'tread', c.riserOn && 'riser'].filter(Boolean).join(' + ') || 'nothing';

/** Signed area of a side-view ring: positive = counter-clockwise. */
const ringArea = (ring: Vec2[]): number => loopArea(ring);
const sum = (xs: number[]): number => xs.reduce((s, x) => s + x, 0);

/** Every vertex of a body in the side view (x, z). */
const sideVerts = (meshes: StairLocalMesh[]): Vec2[] => {
  const out: Vec2[] = [];
  for (const m of meshes) for (let i = 0; i < m.positions.length; i += 3) out.push([m.positions[i], m.positions[i + 2]]);
  return out;
};

/** A placed 'basic' stair record, turned and off the origin. */
const record = (params: BasicStairParams, rotation = 0.7, position: Vec2 = [10_000.5, -2_000.25]): Stair => ({
  id: 'stair_t',
  name: 'Stair',
  position,
  rotation,
  builder: 'basic',
  params: { ...params },
});

// The waist that puts the foot of the soffit exactly on the second column line (x = 2 x going + riser plate).
const RH = 3_040 / 17;
const WAIST_ON_COLUMN = ((2 * RH - 40) * 250) / Math.hypot(250, RH);

const VARIANTS: { name: string; over: Partial<BasicStairParams>; rise: number | null }[] = [
  { name: 'default flight', over: {}, rise: 3_040 },
  { name: 'nosing 25', over: { nosing: 25 }, rise: 3_040 },
  { name: 'two risers, no storey above', over: { risers: 2 }, rise: null },
  { name: 'two risers under a full storey', over: { risers: 2 }, rise: 3_040 },
  { name: 'three risers', over: { risers: 3 }, rise: null },
  { name: 'soffit leaving the floor inside the first column', over: { waist: 20, treadThickness: 5 }, rise: 3_040 },
  { name: 'soffit leaving the floor on a column line', over: { waist: WAIST_ON_COLUMN }, rise: 3_040 },
  { name: 'thick waist', over: { waist: 400 }, rise: 3_040 },
  { name: 'riser plate of half the going', over: { riserThickness: 125 }, rise: 3_040 },
  { name: 'wide and shallow', over: { width: 1_500, going: 350, risers: 5 }, rise: 800 },
  { name: 'steep', over: { going: 200, risers: 20 }, rise: 4_000 },
];

describe("builder 'basic': the parts of the body", () => {
  it('each on/off combination gives its part list', () => {
    expect(COMBOS).toHaveLength(8);
    for (const c of COMBOS) {
      const want = [c.concreteOn && 'concrete', c.treadOn && 'tread', c.riserOn && 'riser'].filter(Boolean);
      const local = body(c);
      expect(local.map((m) => m.part), nameOf(c)).toEqual(want);
      // The same through the resolver: parts() carries the tag, meshes() the same meshes.
      const resolved = resolveStairIn(SITE, record(fullBasic(c)));
      expect(resolved.parts().map((p) => p.part), nameOf(c)).toEqual(want);
      expect(resolved.meshes(), nameOf(c)).toHaveLength(want.length);
      resolved.parts().forEach((p, i) => expect(resolved.meshes()[i]).toBe(p.mesh));
      // Treads and risers are one box per step: 16 steps for 17 risers.
      for (const m of local) if (m.part !== 'concrete') expect(m.positions.length, nameOf(c)).toBe(16 * 8 * 3);
      // The plan symbol does not depend on the parts.
      expect(resolved.plan, nameOf(c)).toEqual(resolveStairIn(SITE, record(fullBasic())).plan);
      expect(resolved.diagnostics, nameOf(c)).toEqual([]);
    }
    // Every part off: a stair with its plan symbol only.
    const none = resolveStairIn(SITE, record(fullBasic({ treadOn: false, riserOn: false, concreteOn: false })));
    expect(none.source).toBe('seed');
    expect(none.parts()).toEqual([]);
    expect(none.meshes()).toEqual([]);
    expect(none.plan.outlines[0]).toHaveLength(4);
  });

  it('every mesh edge is shared by exactly two triangles', () => {
    let checked = 0;
    for (const v of VARIANTS) {
      for (const c of COMBOS) {
        const label = `${v.name} | ${nameOf(c)}`;
        const params = fullBasic({ ...v.over, ...c });
        const site = siteOf(v.rise);
        const profile = basicStairProfile(params, site)!;
        for (const m of basicStairBuilder.resolve(params, site).body()) {
          expect(closedFaults(m, false), `${label} | ${m.part} by index`).toEqual([]);
          expect(closedFaults(m, true), `${label} | ${m.part} by position`).toEqual([]);
          expect(minTriangleArea(m), `${label} | ${m.part} triangle area`).toBeGreaterThan(1e-9);
          // Outward winding, and the caps cover the side-view rings exactly.
          const rings = m.part === 'concrete' ? [profile.concrete!.ring] : m.part === 'tread' ? profile.treads : profile.risers;
          const want = sum(rings.map(ringArea)) * params.width;
          expect(want, label).toBeGreaterThan(0);
          expect(volume(m) / want, `${label} | ${m.part} volume`).toBeCloseTo(1, 9);
          checked++;
        }
        // Placed in world (Float32, turned): the same closed meshes.
        for (const p of resolveStairIn(site, record(params)).parts()) {
          expect(closedFaults(p.mesh, false), `${label} | ${p.part} placed`).toEqual([]);
        }
      }
    }
    expect(checked).toBe(VARIANTS.length * 12); // 8 combinations hold 12 part meshes between them
  });

  it('stays closed over a sweep of sizes', () => {
    // A fixed pseudo-random walk through the valid ranges (and every on/off combination).
    let seed = 20_261_117;
    const rnd = (lo: number, hi: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return lo + (seed / 2_147_483_648) * (hi - lo);
    };
    let meshes = 0;
    for (let k = 0; k < 400; k++) {
      const going = rnd(180, 360);
      const params = fullBasic({
        ...COMBOS[k % 8],
        width: rnd(600, 1_600),
        going,
        risers: 2 + Math.floor(rnd(0, 24)),
        treadThickness: rnd(5, 200),
        riserThickness: rnd(5, going * 0.9),
        waist: rnd(20, 500),
        nosing: rnd(0, 60),
      });
      expect(basicStairBuilder.valid(params)).toBe(true);
      const site = siteOf(k % 5 === 0 ? null : rnd(300, 4_500));
      const label = JSON.stringify({ params, site });
      for (const m of basicStairBuilder.resolve(params, site).body()) {
        expect(closedFaults(m, true), label).toEqual([]);
        expect(minTriangleArea(m), label).toBeGreaterThan(0);
        expect(volume(m), label).toBeGreaterThan(0);
        meshes++;
      }
    }
    expect(meshes).toBe(400 * 1.5); // 12 part meshes per 8 combinations
  });

  it('concrete ring matches the formulas (N 17, G 250, rise 3040)', () => {
    const p = basicStairProfile(fullBasic(), SITE)!;
    const [g, a, b, w] = [250, 20, 40, 150];
    const rh = 3_040 / 17;
    const d = (w * Math.hypot(g, rh)) / g;
    const xf = a + ((b + d) * g) / rh;
    const X = (j: number): number => (j < 16 ? j * g + a : 4_000);
    const T = (i: number): number => (i + 1) * rh - b;
    const zs = (x: number): number => (rh / g) * (x - a) - b - d;
    // The numbers of the design note.
    expect(d).toBeCloseTo(184.42, 1);
    expect(xf).toBeCloseTo(333.75, 1);
    expect(zs(4_000)).toBeCloseTo(2_622.45, 1);
    expect(T(15) - zs(4_000)).toBeCloseTo(198.73, 1); // the vertical concrete face at the arrival edge
    expect(p).toMatchObject({ rise: 3_040, rh, run: 4_000, a, b, n: 0, treadClamped: false });
    expect(p.d).toBeCloseTo(d, 9);
    expect(p.xf).toBeCloseTo(xf, 9);

    // Underside from the foot: on the floor to where the soffit leaves it (between
    // the column lines 270 and 520), then one soffit vertex per column line.
    const want: Vec2[] = [[20, 0], [270, 0], [xf, 0]];
    for (let j = 2; j <= 16; j++) want.push([X(j), zs(X(j))]);
    // Steps, top to foot: the back and the front of each concrete top.
    for (let i = 15; i >= 0; i--) want.push([X(i + 1), T(i)], [X(i), T(i)]);
    const ring = p.concrete!.ring;
    expect(ring).toHaveLength(50);
    expect(ring).toHaveLength(want.length);
    ring.forEach((q, k) => {
      expect(q[0], `ring[${k}] x`).toBeCloseTo(want[k][0], 9);
      expect(q[1], `ring[${k}] z`).toBeCloseTo(want[k][1], 9);
    });
    expect(ringArea(ring)).toBeGreaterThan(0); // counter-clockwise

    // The triangles use ring vertices only, wind the same way and cover the ring once.
    const tris = p.concrete!.tris;
    expect(tris).toHaveLength((ring.length - 2) * 3);
    let area = 0;
    for (let k = 0; k < tris.length; k += 3) {
      const tri = [ring[tris[k]], ring[tris[k + 1]], ring[tris[k + 2]]];
      const one = ringArea(tri);
      expect(one, `triangle ${k / 3}`).toBeGreaterThan(0);
      area += one;
    }
    expect(area).toBeCloseTo(ringArea(ring), 6);
  });

  it('soffit is parallel to the pitch at waist from the re-entrant corners', () => {
    const flights: Partial<BasicStairParams>[] = [
      {},
      { waist: 220 },
      { going: 280, risers: 15, treadThickness: 30, riserThickness: 15 },
      { treadOn: false, riserOn: false },
    ];
    for (const over of flights) {
      const params = fullBasic(over);
      const p = basicStairProfile(params, SITE)!;
      const { rh, a, b } = p;
      const g = params.going;
      const ring = p.concrete!.ring;
      const steps = params.risers - 1;
      // The underside is the ring up to the arrival edge; the soffit is its part off the floor, with its foot.
      const end = ring.findIndex((q) => q[0] === p.run);
      const under = ring.slice(0, end + 1);
      const first = under.findIndex((q) => q[1] > 0);
      const soffit = under.slice(first - 1);
      expect(soffit.length, JSON.stringify(over)).toBeGreaterThan(3);
      expect(soffit[0]).toEqual([p.xf, 0]);
      for (let k = 1; k < soffit.length; k++) {
        const slope = (soffit[k][1] - soffit[k - 1][1]) / (soffit[k][0] - soffit[k - 1][0]);
        expect(slope, `segment ${k}`).toBeCloseTo(rh / g, 9); // the pitch
      }
      // Perpendicular distance from each concrete re-entrant corner down to the soffit line = waist.
      const [x0, z0] = soffit[0];
      for (let i = 1; i < steps; i++) {
        const corner: Vec2 = [i * g + a, i * rh - b];
        expect(ring.some((q) => q[0] === corner[0] && q[1] === corner[1]), `corner ${i} is a ring vertex`).toBe(true);
        const dist = ((corner[1] - z0) * g - (corner[0] - x0) * rh) / Math.hypot(g, rh);
        expect(dist, `corner ${i}`).toBeCloseTo(params.waist, 9);
      }
    }
  });

  it('finished faces stay put for every combination', () => {
    const g = 250;
    const rh = 3_040 / 17;
    for (const c of COMBOS) {
      const verts = sideVerts(body(c));
      const label = nameOf(c);
      if (!verts.length) continue; // every part off
      for (let i = 0; i < 16; i++) {
        // The tread top of step i: the highest material over the front half of the step.
        const top = Math.max(...verts.filter(([x]) => x >= i * g - 1e-9 && x <= i * g + g / 2 + 1e-9).map(([, z]) => z));
        expect(top, `${label} | tread top ${i}`).toBeCloseTo((i + 1) * rh, 9);
        // The riser face of step i: the foremost material within that riser's height.
        const face = Math.min(...verts.filter(([, z]) => z > i * rh + 1e-6 && z <= (i + 1) * rh + 1e-9).map(([x]) => x));
        expect(face, `${label} | riser face ${i}`).toBeCloseTo(i * g, 9);
      }
      // Nothing stands proud of the finished profile, or passes the floor, the foot or the arrival edge.
      for (const [x, z] of verts) {
        expect(x, label).toBeGreaterThanOrEqual(0);
        expect(x, label).toBeLessThanOrEqual(4_000);
        expect(z, label).toBeGreaterThanOrEqual(0);
        const step = Math.min(15, Math.floor(x / g + 1e-9));
        expect(z, `${label} | (${x}, ${z})`).toBeLessThanOrEqual((step + 1) * rh + 1e-9);
      }
      if (c.treadOn || c.concreteOn) expect(Math.max(...verts.map(([x]) => x)), label).toBe(4_000);
      if (c.riserOn || c.concreteOn) expect(Math.min(...verts.map(([, z]) => z)), label).toBe(0);
    }
  });

  it('a part switched off gives its space to the concrete', () => {
    const at = (over: Partial<BasicStairParams>) => basicStairProfile(fullBasic(over), SITE)!;
    const rh = 3_040 / 17;
    // All on: the concrete sits back by the riser plate and down by the tread plate.
    const all = at({}).concrete!.ring;
    expect(all[0]).toEqual([20, 0]);
    expect(all[all.length - 1]).toEqual([20, rh - 40]);
    // Tread off: concrete tops at the finished tread level, riser plates full height.
    const noTread = at({ treadOn: false });
    expect(noTread.b).toBe(0);
    expect(noTread.n).toBe(0);
    expect(noTread.treads).toEqual([]);
    expect(noTread.concrete!.ring[noTread.concrete!.ring.length - 1]).toEqual([20, rh]);
    expect(noTread.risers[0]).toEqual([[0, 0], [20, 0], [20, rh], [0, rh]]);
    // Riser off: concrete faces on the finished riser faces, treads end over them.
    const noRiser = at({ riserOn: false });
    expect(noRiser.a).toBe(0);
    expect(noRiser.risers).toEqual([]);
    expect(noRiser.concrete!.ring[0]).toEqual([0, 0]);
    expect(noRiser.treads[0]).toEqual([[0, rh - 40], [250, rh - 40], [250, rh], [0, rh]]);
    // Concrete off: the plates are where they were.
    const plates = at({ concreteOn: false });
    expect(plates.concrete).toBeNull();
    expect(plates.treads).toEqual(at({}).treads);
    expect(plates.risers).toEqual(at({}).risers);
    // A tread runs back under the next riser plate; the top tread stops at the arrival edge.
    const full = at({});
    expect(full.treads[0]).toEqual([[0, rh - 40], [270, rh - 40], [270, rh], [0, rh]]);
    expect(full.treads[15][1][0]).toBe(4_000);
    expect(full.risers[1]).toEqual([[250, rh], [270, rh], [270, 2 * rh - 40], [250, 2 * rh - 40]]);
    expect(full.risers).toHaveLength(16); // the top riser is the arrival floor edge: no plate
  });

  it('a short flight has no soffit', () => {
    // Two risers of 175: the soffit would leave the floor past the arrival edge.
    const p = basicStairProfile(fullBasic({ risers: 2 }), siteOf(null))!;
    expect(p.xf).toBeNull();
    expect(p.run).toBe(250);
    const ring = p.concrete!.ring;
    expect(ring).toEqual([[20, 0], [250, 0], [250, 175 - 40], [20, 175 - 40]]); // a solid block on the floor
    const [mesh] = body({ risers: 2 }, siteOf(null));
    expect(mesh.part).toBe('concrete');
    expect(closedFaults(mesh, true)).toEqual([]);
    // A longer flight of the same steps has one.
    expect(basicStairProfile(fullBasic({ risers: 4 }), siteOf(null))!.xf).not.toBeNull();
  });

  it('a tread thicker than 0.8 riser is clamped and reported', () => {
    const rh = 3_040 / 17;
    const params = fullBasic({ treadThickness: 200 });
    expect(basicStairBuilder.valid(params)).toBe(true); // the limit depends on the storeys, so the gate cannot hold it
    const p = basicStairProfile(params, SITE)!;
    expect(p.treadClamped).toBe(true);
    expect(p.b).toBe(0.8 * rh);
    expect(p.treads[0][2][1] - p.treads[0][1][1]).toBeCloseTo(0.8 * rh, 9);
    expect(p.risers[0][2][1]).toBeCloseTo(0.2 * rh, 9); // the riser plate keeps the rest
    const resolved = resolveStairIn(SITE, record(params));
    expect(resolved.source).toBe('seed');
    expect(resolved.diagnostics.map((d) => d.rule)).toEqual(['basic.treadClamped']);
    for (const part of resolved.parts()) expect(closedFaults(part.mesh, false), part.part).toEqual([]);
    for (const m of body({ treadThickness: 200 })) expect(closedFaults(m, true), m.part).toEqual([]);
    // At the limit or under it, and with the treads off: nothing to report.
    expect(resolveStairIn(SITE, record(fullBasic({ treadThickness: 0.8 * rh }))).diagnostics).toEqual([]);
    expect(resolveStairIn(SITE, record(fullBasic())).diagnostics).toEqual([]);
    expect(resolveStairIn(SITE, record(fullBasic({ treadThickness: 200, treadOn: false }))).diagnostics).toEqual([]);
  });

  it('a stored invalid thickness still draws a closed body', () => {
    const stored: Partial<BasicStairParams>[] = [
      { riserThickness: 400 }, // deeper than the going: drawn at half the going
      { nosing: 999 },
      { waist: -10 },
      { waist: 0 },
      { treadThickness: -5 }, // no tread plates; the concrete takes their space
      { riserThickness: 0 },
      { treadThickness: 0, riserThickness: -3, waist: -1, nosing: -20 },
      { risers: 12.5 }, // a fractional count a file or script wrote
    ];
    for (const over of stored) {
      const label = JSON.stringify(over);
      const params = fullBasic(over);
      expect(basicStairBuilder.valid(params), label).toBe(false);
      const local = basicStairBuilder.resolve(params, SITE).body();
      expect(local.length, label).toBeGreaterThan(0);
      for (const m of local) {
        expect(closedFaults(m, true), `${label} | ${m.part}`).toEqual([]);
        expect(minTriangleArea(m), `${label} | ${m.part}`).toBeGreaterThan(0);
        expect(volume(m), `${label} | ${m.part}`).toBeGreaterThan(0);
        expect(m.positions.every(Number.isFinite), label).toBe(true);
      }
      expect(resolveStairIn(SITE, record(params)).source, label).toBe('seed');
    }
    const p = (over: Partial<BasicStairParams>) => basicStairProfile(fullBasic(over), SITE)!;
    expect(p({ riserThickness: 400 }).a).toBe(125);
    expect(p({ nosing: 999 }).n).toBe(125);
    expect(p({ treadThickness: -5 })).toMatchObject({ b: 0, n: 0, treads: [] });
    expect(p({ riserThickness: 0 })).toMatchObject({ a: 0, risers: [] });
    expect(p({ waist: -10 }).d).toBeCloseTo(Math.hypot(250, 3_040 / 17) / 250, 9); // a waist of 1 mm
    // The degenerate rule is unchanged: no body, the plan still drawn.
    for (const over of [{ risers: 1 }, { width: 0 }, { going: 0 }, { going: -250 }]) {
      expect(basicStairProfile(fullBasic(over), SITE), JSON.stringify(over)).toBeNull();
      expect(body(over), JSON.stringify(over)).toEqual([]);
      expect(resolveStairIn(SITE, record(fullBasic(over))).plan.outlines[0], JSON.stringify(over)).toHaveLength(4);
    }
  });

  it('the axis section of each part is closed loops and no chains', () => {
    const m = emptyModel();
    m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_040 };
    const rotation = 0.6;
    const position: Vec2 = [10_000, 5_000];
    const id = createStair(m, { position, rotation });
    const stair = m.stairs![id];
    const along: Vec2 = [Math.cos(rotation), Math.sin(rotation)];
    const across: Vec2 = [-along[1], along[0]];
    const profile = basicStairProfile(fullBasic(), SITE)!;
    const rings = { concrete: [profile.concrete!.ring], tread: profile.treads, riser: profile.risers };
    const parts = resolveStair(m, stair).parts();
    expect(parts).toHaveLength(3);

    // Along the flight, on its centreline and off it.
    for (const offset of [0, 200, -449]) {
      const axis: SectionPlane = { origin: [position[0] + across[0] * offset, position[1] + across[1] * offset], h: along, n: across };
      for (const p of parts) {
        const cut = meshSectionCut(p.mesh, axis);
        const label = `${p.part} at ${offset}`;
        expect(cut.chains, label).toEqual([]);
        expect(cut.loops, label).toHaveLength(rings[p.part as keyof typeof rings].length); // one loop per ring: 1, 16, 16
        const want = sum(rings[p.part as keyof typeof rings].map(ringArea));
        expect(sum(cut.loops.map((l) => Math.abs(loopArea(l)))) / want, label).toBeCloseTo(1, 4);
      }
    }
    // Across the flight (1 mm off a column line, mid column, at the top) and at a skew.
    // A plane lying IN a face of a turned Float32 mesh is left out: its cut is rounding noise for any solid.
    const planes: SectionPlane[] = [519, 645, 3_999].map((x) => ({
      origin: [position[0] + along[0] * x, position[1] + along[1] * x] as Vec2,
      h: [along[1], -along[0]] as Vec2,
      n: along,
    }));
    planes.push({ origin: [position[0] + along[0] * 2_000, position[1] + along[1] * 2_000], h: [1, 0], n: [0, 1] });
    for (const plane of planes) {
      for (const p of parts) {
        const cut = meshSectionCut(p.mesh, plane);
        expect(cut.chains, p.part).toEqual([]);
        if (p.part === 'concrete') expect(cut.loops, 'concrete').toHaveLength(1);
      }
    }
  });

  it('the concrete has no edge inside its soffit or caps', () => {
    // Unturned at the origin, so the placed mesh is the stair frame (in Float32).
    const resolved = resolveStairIn(SITE, record(fullBasic(), 0, [0, 0]));
    const concrete = resolved.parts().find((p) => p.part === 'concrete')!;
    const ring = basicStairProfile(fullBasic(), SITE)!.concrete!.ring;
    const n = ring.length;
    const near = (p: Vec2, q: Vec2): boolean => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.01;
    /** Ring vertices where the outline turns; the others lie inside a flat face (floor or soffit). */
    const corners = ring.filter((q, k) => {
      const [p, r] = [ring[(k + n - 1) % n], ring[(k + 1) % n]];
      const turn = (q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0]);
      return Math.abs(turn) / (Math.hypot(q[0] - p[0], q[1] - p[1]) * Math.hypot(r[0] - q[0], r[1] - q[1])) > 1e-6;
    });
    expect(corners).toHaveLength(35); // foot, soffit foot, soffit top, and the 32 step corners
    expect(n - corners.length).toBe(15); // 1 on the floor, 14 inside the soffit

    const pts = buildEdgePoints(concrete.mesh, 1);
    let capEdges = 0;
    const across: Vec2[] = [];
    for (let k = 0; k < pts.length; k += 2) {
      const [a, b] = [pts[k], pts[k + 1]];
      const [pa, pb]: Vec2[] = [[a[0], a[2]], [b[0], b[2]]];
      if (Math.abs(a[1] - b[1]) < 1e-6) {
        // In a cap (y = -450 or +450): only outline edges, never a triangulation diagonal.
        expect(Math.abs(Math.abs(a[1]) - 450)).toBeLessThan(1e-3);
        const onRing = ring.some((q, i) => {
          const r = ring[(i + 1) % n];
          return (near(pa, q) && near(pb, r)) || (near(pa, r) && near(pb, q));
        });
        expect(onRing, `cap edge (${pa}) - (${pb})`).toBe(true);
        capEdges++;
      } else {
        // Across the width: at one ring vertex, full width.
        expect(near(pa, pb)).toBe(true);
        expect(Math.abs(a[1] - b[1])).toBeCloseTo(900, 3);
        across.push(pa);
      }
    }
    expect(capEdges).toBe(2 * n);
    // One edge across the width per corner, and none at a vertex inside the floor or the soffit.
    expect(across).toHaveLength(corners.length);
    for (const c of corners) expect(across.some((p) => near(p, c)), `corner (${c})`).toBe(true);
  });

  it('nosing 0 keeps the v77 plan; nosing 25 shifts outline and treads', () => {
    const m = emptyModel();
    m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_040 };
    const flat = { position: [8_000.25, 11_000.125] as Vec2, rotation: 1, width: 900, going: 250, risers: 17 };
    const id = createStair(m, flat);
    const stair = m.stairs![id];
    expect(stair.params.nosing).toBe(0);
    const want = legacyStairPlanGeometry(flat);
    const zero = resolveStair(m, stair);
    // toEqual on doubles: bit for bit, +0 and -0 apart.
    expect(zero.plan.outlines).toEqual([want.outline]);
    expect(zero.plan.treads).toEqual(want.treads);
    expect(zero.plan.arrow).toEqual(want.arrow);
    expect(zero.plan.footprint).toEqual([want.outline]);
    // Whatever the parts, as long as the nosing is 0.
    for (const c of COMBOS) {
      stair.params = fullBasic({ ...c, treadThickness: 60, riserThickness: 30, waist: 200 });
      expect(resolveStair(m, stair).plan, nameOf(c)).toEqual(zero.plan);
    }

    // Stair frame (unturned at the origin): the first tread projects 25 past the bottom riser face.
    const local = (over: Partial<BasicStairParams>) => resolveStairIn(SITE, record(fullBasic(over), 0, [0, 0]));
    const base = local({});
    const nosed = local({ nosing: 25 });
    expect(base.plan.outlines[0]).toEqual([[0, 450], [4_000, 450], [4_000, -450], [0, -450]]);
    expect(nosed.plan.outlines[0]).toEqual([[-25, 450], [4_000, 450], [4_000, -450], [-25, -450]]);
    expect(nosed.plan.footprint).toEqual(nosed.plan.outlines);
    expect(nosed.plan.treads).toHaveLength(15);
    nosed.plan.treads.forEach(([a, b], k) => {
      expect(a).toEqual([(k + 1) * 250 - 25, 450]);
      expect(b).toEqual([(k + 1) * 250 - 25, -450]);
    });
    expect(nosed.plan.arrow).toEqual(base.plan.arrow);
    expect(nosed.metrics).toEqual(base.metrics);
    // The lower part of the plan cut starts at the nosing, 1 mm oversize as before.
    expect(base.planBreak(1_200)!.lower[0]).toEqual([-1, -451]);
    expect(nosed.planBreak(1_200)!.lower[0]).toEqual([-26, -451]);
    expect(nosed.planBreak(1_200)!.line).toEqual(base.planBreak(1_200)!.line);
    // In the body only the treads move: each front edge 25 forward, the rest where it was.
    const p0 = basicStairProfile(fullBasic(), SITE)!;
    const p25 = basicStairProfile(fullBasic({ nosing: 25 }), SITE)!;
    expect(p25.n).toBe(25);
    expect(p25.concrete).toEqual(p0.concrete);
    expect(p25.risers).toEqual(p0.risers);
    p25.treads.forEach((ring, i) => {
      expect(ring[0][0]).toBe(i * 250 - 25);
      expect(ring[3][0]).toBe(i * 250 - 25);
      expect([ring[1], ring[2]]).toEqual([p0.treads[i][1], p0.treads[i][2]]);
    });
    // No treads, no nosing: the plan falls back to the riser face.
    expect(local({ nosing: 25, treadOn: false }).plan).toEqual(base.plan);
  });
});
