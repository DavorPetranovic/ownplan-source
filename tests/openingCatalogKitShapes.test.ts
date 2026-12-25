// @vitest-environment jsdom
/**
 * Opening catalog kit shapes (v81): a horizontal tilt, a sloped member and a
 * profile section, on their own and with an array or a hinge. Each is built
 * through the store as an object Space and checked against the corners its
 * formulas give, in the Object Editor model and on an opening, at three
 * sizes, for every flip of the opening, and through a section.
 */
import { catalogOpeningType, describeCatalogType, expectCatalogTypeFlexes, meshesOverlap, resolveCatalogType } from './helpers/catalogFlex';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  buildExtrusionMesh,
  buildSectionScene,
  clearOpeningTypeCache,
  createOpening,
  createWall,
  emptyModel,
  gatherSectionJobs,
  hostFramePoint,
  memberArrayOffsets,
  openingHostFrame,
  projectOpeningBodiesElevation,
  resolveOpeningObject,
  type MeshData,
  type SceneModel,
  type OpeningKind,
} from '@core/index';
import {
  defineOpeningType,
  evaluateDefinition,
  fitSize,
  partCopyPoints,
  type CatalogPart,
  type OpeningTypeDefinition,
  type OpeningTypeSpec,
} from '@state/slices/openingCatalog/kit';
import louvre from '@state/slices/openingCatalog/types/_example-louvre-window';
import braced from '@state/slices/openingCatalog/types/_example-braced-door';
import rebated from '@state/slices/openingCatalog/types/_example-rebated-window';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterAll(() => useStore.setState(INITIAL_STATE, true));
beforeEach(() => clearOpeningTypeCache());

type V3 = [number, number, number];
const TOL = 0.05;

/** The distinct vertices of a mesh. */
const verticesOf = (mesh: MeshData): V3[] => {
  const out: V3[] = [];
  for (let i = 0; i < mesh.positions.length; i += 3) out.push([mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]);
  return out;
};
const near = (a: V3, b: V3, tol = TOL) => Math.abs(a[0] - b[0]) < tol && Math.abs(a[1] - b[1]) < tol && Math.abs(a[2] - b[2]) < tol;

/** Every vertex of `mesh` is one of `corners`, and every corner is a vertex: the solid is exactly that shape. */
const expectCorners = (mesh: MeshData, corners: V3[], where: string): void => {
  const verts = verticesOf(mesh);
  for (const v of verts) expect(corners.some((c) => near(v, c)), `${where}: vertex ${v.map((n) => n.toFixed(2))} is no corner of the formulas`).toBe(true);
  for (const c of corners) expect(verts.some((v) => near(v, c)), `${where}: corner ${c.map((n) => n.toFixed(2))} is missing`).toBe(true);
};

/** The three sizes a feature is checked at: nominal, narrow and tall, wide and low. */
const threeSizes = (def: OpeningTypeDefinition) => [
  { width: def.nominal.width, height: def.nominal.height },
  fitSize(def, def.nominal.width * 0.75, def.nominal.height * 1.25),
  fitSize(def, def.nominal.width * 1.3, def.nominal.height * 0.9),
];

/** Resolve on an opening and compare every copy of every part with the corners its formulas give. */
const expectFormulaShapes = (def: OpeningTypeDefinition, size: { width: number; height: number; thickness?: number; open?: boolean; values?: Record<string, number> }): void => {
  const thickness = size.thickness ?? def.nominal.wallThickness;
  const ev = evaluateDefinition(def, { width: size.width, height: size.height, thickness }, { closed: !size.open, values: size.values });
  const parts = resolveCatalogType(def, { ...size, thickness });
  for (const e of ev.parts)
    partCopyPoints(e).forEach((corners, copy) => {
      const got = parts.find((p) => p.name === e.name && p.copy === copy);
      const where = `${def.id} ${size.width} x ${size.height}${size.open ? ' open' : ''}: ${e.name} copy ${copy}`;
      expect(got, `${where}: missing`).toBeDefined();
      expectCorners(got!.mesh, corners, where);
    });
};

// --- A matrix of shapes: every section axis with no tilt, a tilt about x and a tilt about y ---

/** An L-shaped (non-convex) corner list per axis, following Width, Height and WallThickness. */
const L_POINTS: Record<'x' | 'y' | 'z', [string | number, string | number][]> = {
  x: [[-30, 200], [30, 200], [30, 260], [0, 260], [0, 'Height / 3'], [-30, 'Height / 3']],
  y: [[100, 200], ['Width / 3', 200], ['Width / 3', 260], [160, 260], [160, 'Height / 3'], [100, 'Height / 3']],
  z: [[100, '-WallThickness / 2'], ['Width / 3', '-WallThickness / 2'], ['Width / 3', -10], [160, -10], [160, 'WallThickness / 2'], [100, 'WallThickness / 2']],
};
const RUN: Record<'x' | 'y' | 'z', [string | number, string | number]> = {
  x: ['Width / 4', 'Width / 2'],
  y: ['-WallThickness / 2', 'WallThickness / 4'],
  z: [300, 'Height / 2'],
};
const TILTS = {
  none: undefined,
  x: { axis: 'x' as const, at: [10, 'Height / 4'] as [number, string], angle: 'Tilt' },
  y: { axis: 'y' as const, at: ['Width / 5', 'Height / 4'] as [string, string], angle: 'Tilt' },
};
const HINGE = { about: ['Width / 6', 20] as [string, number], angle: 'OpenAngle' };

const matrixParts: CatalogPart[] = [];
for (const along of ['x', 'y', 'z'] as const)
  for (const [tn, tilt] of Object.entries(TILTS))
    for (const hinged of [false, true])
      matrixParts.push({
        name: `S ${along} tilt ${tn}${hinged ? ' hinged' : ''}`,
        material: 'm',
        section: { along, points: L_POINTS[along] },
        [along]: RUN[along],
        ...(tilt ? { tilt } : {}),
        ...(hinged ? { hinge: HINGE, array: { axis: 'x' as const, count: 2, spacing: 'Width / 10' } } : { array: { axis: 'z' as const, count: 2, spacing: 450 } }),
      } as CatalogPart);
for (const [tn, tilt] of Object.entries(TILTS)) {
  matrixParts.push({ name: `Box tilt ${tn}`, material: 'm', x: [120, 'Width - 120'], y: [-15, 25], z: [500, 'Height - 600'], ...(tilt ? { tilt } : {}), array: { axis: 'y', count: 2, spacing: 60 } });
  matrixParts.push({ name: `Box tilt ${tn} hinged`, material: 'm', x: [120, 'Width - 120'], y: [-15, 25], z: [500, 'Height - 600'], ...(tilt ? { tilt } : {}), hinge: HINGE });
  for (const ends of ['horizontal', 'vertical'] as const)
    matrixParts.push({
      name: `Slope ${ends} tilt ${tn}`,
      material: 'm',
      slope: { from: ['Width / 4', 300], to: ['Width * 0.7', 'Height / 2'], width: 80, ends },
      y: [-20, 5],
      ...(tilt ? { tilt } : {}),
      hinge: HINGE,
    });
}

const matrixSpec: OpeningTypeSpec = {
  id: 'test-shape-matrix',
  name: 'Test - Shape Matrix',
  kind: 'door',
  nominal: { width: 1000, height: 2100, wallThickness: 150 },
  range: { width: [900, 1200], height: [2000, 2300] },
  source: { page: 'test' },
  variables: [
    { name: 'OpenAngle', value: 30 },
    { name: 'Tilt', value: 25, unit: 'deg' },
  ],
  materials: [{ key: 'm', name: 'M', color: '#888888' }],
  parts: matrixParts,
};
const matrix = defineOpeningType(matrixSpec);

describe('every shape, tilt and hinge resolves to the corners its formulas give', () => {
  it.each(threeSizes(matrix).map((sz, i) => ({ ...sz, i })))('at size $i ($width x $height), closed, open and with other values', (sz) => {
    for (const thickness of [110, 270]) {
      expectFormulaShapes(matrix, { ...sz, thickness });
      expectFormulaShapes(matrix, { ...sz, thickness, open: true });
      expectFormulaShapes(matrix, { ...sz, thickness, open: true, values: { OpenAngle: -50, Tilt: 70 } });
    }
  });

  it('keeps every part a closed solid of positive volume', () => {
    for (const p of resolveCatalogType(matrix, { open: true })) {
      expect(volumeOf(p.mesh), p.name).toBeGreaterThan(0);
    }
  });
});

const volumeOf = (mesh: MeshData): number => {
  const p = mesh.positions;
  const t = mesh.indices;
  let six = 0;
  for (let i = 0; i + 2 < t.length; i += 3) {
    const [a, b, c] = [t[i] * 3, t[i + 1] * 3, t[i + 2] * 3];
    six +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return six / 6;
};

// --- The features one at a time -------------------------------------------------------

/** An awning sash: every part turns about one line under the head; a hopper turns about the sill. */
const sashSpec = (hung: 'awning' | 'hopper'): OpeningTypeSpec => {
  const line: [string, string] = hung === 'awning' ? ['WallThickness / 2 - 30', 'Height - Frame'] : ['WallThickness / 2 - 30', 'Frame'];
  const tilt = { axis: 'x' as const, at: line, angle: 'OpenAngle' };
  const y: [string, string] = ['WallThickness / 2 - 30 - Sash', 'WallThickness / 2 - 30'];
  return {
    id: `test-${hung}`,
    name: `Test - ${hung}`,
    kind: 'window',
    nominal: { width: 1200, height: 900, wallThickness: 110 },
    range: { width: [900, 1600], height: [700, 1200] },
    source: { page: 'test' },
    variables: [
      { name: 'OpenAngle', value: 30, unit: 'deg' },
      { name: 'Frame', value: 50, min: 30, max: 80 },
      { name: 'Sash', value: 45, min: 30, max: 70 },
      { name: 'Stile', value: 55, min: 30, max: 80 },
    ],
    materials: [
      { key: 'frame', name: 'Frame', color: '#eeeeee' },
      { key: 'sash', name: 'Sash', color: '#dddddd' },
      { key: 'glass', name: 'Glass', color: '#9ec4dc', opacity: 0.3 },
    ],
    parts: [
      { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
      { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
      { name: 'Head', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: ['Height - Frame', 'Height'] },
      { name: 'Sill', material: 'frame', x: ['Frame', 'Width - Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Frame'] },
      { name: 'Stile Left', material: 'sash', x: ['Frame', 'Frame + Stile'], y, z: ['Frame', 'Height - Frame'], tilt },
      { name: 'Stile Right', material: 'sash', x: ['Width - Frame - Stile', 'Width - Frame'], y, z: ['Frame', 'Height - Frame'], tilt },
      { name: 'Rail Top', material: 'sash', x: ['Frame + Stile', 'Width - Frame - Stile'], y, z: ['Height - Frame - Stile', 'Height - Frame'], tilt },
      { name: 'Rail Bottom', material: 'sash', x: ['Frame + Stile', 'Width - Frame - Stile'], y, z: ['Frame', 'Frame + Stile'], tilt },
      { name: 'Glass', material: 'glass', x: ['Frame + Stile', 'Width - Frame - Stile'], y: ['WallThickness / 2 - 30 - Sash / 2 - 3', 'WallThickness / 2 - 30 - Sash / 2 + 3'], z: ['Frame + Stile', 'Height - Frame - Stile'], tilt },
    ],
  };
};
const awning = defineOpeningType(sashSpec('awning'));
const hopper = defineOpeningType(sashSpec('hopper'));

describe('horizontal tilt', () => {
  it.each([awning, hopper])('$id: a sash turns as one about its shared line and flexes', (def) => {
    expectCatalogTypeFlexes(def, { log: false });
    for (const sz of threeSizes(def)) {
      expectFormulaShapes(def, sz);
      expectFormulaShapes(def, { ...sz, open: true });
    }
  });

  it('opens an awning out at the bottom and a hopper in at the top (positive angles)', () => {
    const face = 110 / 2 - 30;
    const bottomRail = resolveCatalogType(awning, { open: true }).find((p) => p.name === 'Rail Bottom')!;
    expect(bottomRail.bounds.y[1]).toBeGreaterThan(face + 100); // swung out toward +Y
    const topRail = resolveCatalogType(hopper, { open: true }).find((p) => p.name === 'Rail Top')!;
    expect(topRail.bounds.y[0]).toBeLessThan(face - 45 - 100); // tipped in toward -Y
    // The hinge rail stays put: its line is on the sash.
    const head = resolveCatalogType(awning, { open: true }).find((p) => p.name === 'Rail Top')!;
    expect(head.bounds.z[1]).toBeCloseTo(900 - 50, 3);
  });

  it.each(threeSizes(louvre).map((sz, i) => ({ ...sz, i })))('louvre blades (array + tilt) each turn about their own line at size $i', (sz) => {
    expectFormulaShapes(louvre, sz);
    expectFormulaShapes(louvre, { ...sz, open: true });
    const parts = resolveCatalogType(louvre, { ...sz, open: true }).filter((p) => p.name === 'Blade');
    const ev = evaluateDefinition(louvre, { width: sz.width, height: sz.height, thickness: 110 });
    const pitch = ev.variables.Pitch;
    expect(parts.length).toBe(ev.variables.Blades);
    parts.forEach((p, i) => {
      // Centred on its own line, one Pitch above the last.
      expect((p.bounds.z[0] + p.bounds.z[1]) / 2).toBeCloseTo(40 + pitch / 2 + i * pitch, 3);
      expect((p.bounds.y[0] + p.bounds.y[1]) / 2).toBeCloseTo(0, 3);
    });
  });

  it('follows the driving variable per opening, and closes for sections and elevations', () => {
    const open = resolveCatalogType(louvre, { open: true, values: { OpenAngle: 70 } }).find((p) => p.name === 'Blade')!;
    const shut = resolveCatalogType(louvre, { open: false, values: { OpenAngle: 70 } }).find((p) => p.name === 'Blade')!;
    expect(open.bounds.y[1] - open.bounds.y[0]).toBeGreaterThan(80);
    expect(shut.bounds.y[1] - shut.bounds.y[0]).toBeCloseTo(6, 3);
  });
});

describe('sloped member', () => {
  it.each(threeSizes(braced).map((sz, i) => ({ ...sz, i })))('a brace runs ledge to ledge with level cuts at size $i', (sz) => {
    expectFormulaShapes(braced, sz);
    expectFormulaShapes(braced, { ...sz, open: true, values: { OpenAngle: 40 } });
    const ev = evaluateDefinition(braced, { width: sz.width, height: sz.height, thickness: 110 }, { closed: true });
    const parts = resolveCatalogType(braced, sz);
    const brace = parts.find((p) => p.name === 'Brace Lower')!;
    const below = parts.find((p) => p.name === 'Ledge Bottom')!;
    const above = parts.find((p) => p.name === 'Ledge Middle')!;
    expect(brace.bounds.z[0]).toBeCloseTo(below.bounds.z[1], 3);
    expect(brace.bounds.z[1]).toBeCloseTo(above.bounds.z[0], 3);
    // Square width: the distance between the long edges is the Brace width.
    const [a, b, c] = ev.parts.find((p) => p.name === 'Brace Lower')!.points!;
    const dir = [c[0] - b[0], c[1] - b[1]];
    const len = Math.hypot(dir[0], dir[1]);
    const dist = Math.abs((a[0] - b[0]) * dir[1] - (a[1] - b[1]) * dir[0]) / len;
    expect(dist).toBeCloseTo(ev.variables.Brace, 6);
    // Brace and ledge touch but do not overlap.
    expect(meshesOverlap(brace.mesh, below.mesh)).toBe(false);
    expect(meshesOverlap(brace.mesh, above.mesh)).toBe(false);
  });

  it('cuts the ends plumb when asked', () => {
    const ev = evaluateDefinition(matrix, { width: 1000, height: 2100, thickness: 150 });
    const [p0, p1, p2, p3] = ev.parts.find((p) => p.name === 'Slope vertical tilt none')!.points!;
    expect(p0[0]).toBeCloseTo(p3[0], 9);
    expect(p1[0]).toBeCloseTo(p2[0], 9);
  });
});

describe('profile section', () => {
  it.each(threeSizes(rebated).map((sz, i) => ({ ...sz, i })))('a rebated frame and a sloped sill follow their corners at size $i', (sz) => {
    for (const thickness of [110, 270]) expectFormulaShapes(rebated, { ...sz, thickness });
    const sill = resolveCatalogType(rebated, sz).find((p) => p.name === 'Sill')!;
    // The weathering slopes out past the wall face.
    expect(sill.bounds.y[1]).toBeCloseTo(110 / 2 + 40, 3);
  });
});

// --- The Object Editor view draws what an opening draws -------------------------------------

describe('the Object Editor model of a type', () => {
  /** The editor's own meshes, placed as the 3D view places them (array copies included), by part name. */
  const editorMeshes = (m: SceneModel): Map<string, MeshData[]> => {
    const out = new Map<string, MeshData[]>();
    for (const ex of Object.values(m.extrusions)) {
      const mesh = buildExtrusionMesh(m, ex);
      if (!mesh) continue;
      const list = memberArrayOffsets(m, ex.id, m.variables).map(([dx, dy, dz]) => {
        const positions = new Float32Array(mesh.positions);
        for (let i = 0; i < positions.length; i += 3) {
          positions[i] += dx;
          positions[i + 1] += dy;
          positions[i + 2] += dz;
        }
        return { positions, indices: mesh.indices };
      });
      out.set(ex.name, list);
    }
    return out;
  };

  it.each([louvre, braced, rebated, matrix])('$id: the editor shows every part where an opening puts it, before and after Width changes', (def) => {
    const spaceId = s().addOpeningTypeFromDefinition(def)!;
    expect(spaceId).toBeTruthy();
    s().switchSpace(spaceId);
    const check = (width: number) => {
      const resolved = resolveCatalogType(def, { width, open: true });
      const editor = editorMeshes(s().model);
      for (const p of resolved) {
        const mine = editor.get(p.name)?.[p.copy];
        expect(mine, `${def.id}: ${p.name} copy ${p.copy} in the editor`).toBeDefined();
        expectCorners(mine!, verticesOf(p.mesh), `${def.id} editor at ${width}: ${p.name} copy ${p.copy}`);
      }
    };
    check(def.nominal.width);
    const widthVar = Object.values(s().model.variables ?? {}).find((v) => v.name === 'Width')!;
    const wider = Math.round(def.nominal.width * 1.2);
    s().setVariableValue({ kind: 'model' }, widthVar.id, wider);
    check(wider);
    s().switchSpace(s().spaceOrder?.[0] ?? Object.keys(s().spaces)[0]);
  });
});

// --- On a wall: every flip, sections and elevations -----------------------------------------

/** A 4 m wall along +X, 200 thick, with one opening of the type at x = 1000. */
const hostWith = (def: OpeningTypeDefinition, flips: { flipHinge?: boolean; flipSwing?: boolean } = {}, values?: Record<string, number>) => {
  const type = catalogOpeningType(def);
  const m: SceneModel = emptyModel();
  const wallId = createWall(m, [[0, 0], [4000, 0]], 'W', { thickness: 200, justification: 'center' });
  m.walls[wallId].height = 3200;
  const sill = def.kind === 'window' ? 900 : 0;
  const oid = createOpening(m, {
    wallId,
    segIndex: 0,
    distance: 1000,
    width: def.nominal.width,
    kind: def.kind as OpeningKind,
    ...(def.kind === 'window' ? { sillHeight: sill } : {}),
    headHeight: sill + def.nominal.height,
  })!;
  const o = m.openings![oid];
  o.typeId = type.id;
  Object.assign(o, flips);
  if (values) {
    const group = Object.values(type.def.groups)[0];
    const byName = new Map(Object.values(group.variables ?? {}).map((v) => [v.name, v.id]));
    o.values = Object.fromEntries(Object.entries(values).map(([n, v]) => [byName.get(n)!, v]));
  }
  m.openingTypes = { [type.id]: type };
  return { m, wallId, oid, o };
};

describe('on an opening', () => {
  const FLIPS = [
    {},
    { flipHinge: true },
    { flipSwing: true },
    { flipHinge: true, flipSwing: true },
  ];
  it.each([louvre, braced, rebated, matrix])('$id: every flip places the local parts by the host frame, closed and outward', (def) => {
    for (const flips of FLIPS) {
      const { m, o } = hostWith(def, flips, def.kind === 'door' ? { OpenAngle: 35 } : undefined);
      const f = openingHostFrame(m, o)!;
      const world = resolveOpeningObject(m, o)!;
      const local = resolveCatalogType(def, { thickness: 200, open: true, values: def.kind === 'door' ? { OpenAngle: 35 } : undefined });
      expect(world.length).toBe(local.length);
      world.forEach((w, i) => {
        const expected = verticesOf(local[i].mesh).map(([x, y, z]) => hostFramePoint(f, x, y, z));
        expectCorners(w.mesh, expected, `${def.id} ${JSON.stringify(flips)}: ${local[i].name} copy ${local[i].copy}`);
        expect(volumeOf(w.mesh), `${def.id} ${JSON.stringify(flips)}: ${local[i].name} winds outward`).toBeGreaterThan(0);
      });
    }
  });
});

/** A fixed ventilator: blades held at a Blade Angle that is not the open angle, so sections cut them tilted. */
const vent = defineOpeningType({
  id: 'test-fixed-vent',
  name: 'Test - Fixed Vent',
  kind: 'window',
  nominal: { width: 600, height: 600, wallThickness: 200 },
  range: { width: [500, 800], height: [500, 800] },
  source: { page: 'test' },
  variables: [
    { name: 'Blade Angle', value: 40, unit: 'deg' },
    { name: 'Frame', value: 40, min: 20, max: 100 },
    { name: 'Pitch', value: 0, expr: '(Height - 2 * Frame) / 5', hidden: true },
  ],
  materials: [
    { key: 'frame', name: 'Frame', color: '#cccccc' },
    { key: 'blade', name: 'Blade', color: '#556677' },
  ],
  parts: [
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    {
      name: 'Blade',
      material: 'blade',
      x: ['Frame', 'Width - Frame'],
      y: [-4, 4],
      z: ['Frame', 'Frame + Pitch'],
      tilt: { axis: 'x', at: [0, 'Frame + Pitch / 2'], angle: '[Blade Angle]' },
      array: { axis: 'z', count: 5, spacing: 'Pitch' },
    },
  ],
});

describe('sections and elevations', () => {
  it('cuts a tilted blade as its tilted cross-section', () => {
    const { m, wallId, oid } = hostWith(vent);
    const jobs = gatherSectionJobs(m, {}).filter((j) => j.solidId.startsWith(`${wallId}/${oid}#`));
    expect(jobs.length).toBe(2 + 5);
    // Across the wall through the middle of the vent (world x = 1300), looking along +x.
    const scene = buildSectionScene(m, { id: 'sl', name: 'S-01', a: [1300, -1000], b: [1300, 1000], side: 1, viewId: 'v' });
    const cuts = scene.cuts.filter((c) => c.solidId.startsWith(`${wallId}/${oid}#`));
    expect(cuts.length).toBe(5);
    const ev = evaluateDefinition(vent, { width: 600, height: 600, thickness: 200 }, { closed: true });
    const blade = ev.parts.find((p) => p.name === 'Blade')!;
    const copies = partCopyPoints(blade);
    // Each cut is the blade's (y, z) corners: h = y + 1000 (from the line start), v = z + 900 (sill).
    const want = copies.map((pts) => {
      const yz = pts.map(([, y, z]) => [y + 1000, z + 900] as [number, number]);
      return yz.filter((q, i) => yz.findIndex((r) => Math.abs(r[0] - q[0]) < 1e-6 && Math.abs(r[1] - q[1]) < 1e-6) === i);
    });
    for (const c of cuts) {
      expect(c.regions.length).toBe(1);
      const outer = c.regions[0].outer;
      const match = want.find((w) => w.every((q) => outer.some((o) => Math.abs(o[0] - q[0]) < 0.05 && Math.abs(o[1] - q[1]) < 0.05)));
      expect(match, `cut ${c.solidId} is a blade at 40 degrees`).toBeDefined();
      // A tilted outline: no edge of it is level or plumb.
      for (let i = 0; i < outer.length; i++) {
        const a = outer[i];
        const b = outer[(i + 1) % outer.length];
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.5) continue;
        expect(Math.abs(b[0] - a[0]) > 0.5 && Math.abs(b[1] - a[1]) > 0.5).toBe(true);
      }
    }
  });

  it('draws a brace in elevation along its sloped edges, at every size', () => {
    for (const sz of threeSizes(braced)) {
      const def = braced;
      const { m, o } = hostWith(def);
      o.width = sz.width;
      o.headHeight = sz.height;
      const segs = projectOpeningBodiesElevation(m, 'x');
      const ev = evaluateDefinition(def, { width: sz.width, height: sz.height, thickness: 200 }, { closed: true });
      for (const name of ['Brace Lower', 'Brace Upper']) {
        // The long edges: corner 1 to 2 and corner 3 to 0, at world x = 1000 + x.
        const [c0, c1, c2, c3] = ev.parts.find((p) => p.name === name)!.points!.map(([x, z]) => [x + 1000, z] as [number, number]);
        for (const [a, b] of [[c1, c2], [c3, c0]]) {
          const found = segs.some(
            ([p, q]) =>
              (Math.hypot(p[0] - a[0], p[1] - a[1]) < 0.05 && Math.hypot(q[0] - b[0], q[1] - b[1]) < 0.05) ||
              (Math.hypot(p[0] - b[0], p[1] - b[1]) < 0.05 && Math.hypot(q[0] - a[0], q[1] - a[1]) < 0.05),
          );
          expect(found, `${name} edge ${a} to ${b} at ${sz.width} x ${sz.height}`).toBe(true);
        }
      }
    }
  });

  it('cuts a profile section as its polygon', () => {
    const { m, wallId, oid } = hostWith(rebated);
    const scene = buildSectionScene(m, { id: 'sl', name: 'S-01', a: [1600, -1000], b: [1600, 1000], side: 1, viewId: 'v' });
    const local = resolveCatalogType(rebated, { thickness: 200 });
    const headIndex = local.findIndex((p) => p.name === 'Head');
    const head = scene.cuts.find((c) => c.solidId === `${wallId}/${oid}#${headIndex}`)!;
    expect(head).toBeDefined();
    const ev = evaluateDefinition(rebated, { width: 1200, height: 1200, thickness: 200 }, { closed: true });
    const corners = ev.parts.find((p) => p.name === 'Head')!.points!.map(([y, z]) => [y + 1000, z + 900]);
    const outer = head.regions[0].outer;
    expect(head.regions.length).toBe(1);
    // Every corner is on the cut outline and every outline point is on an edge of the polygon.
    for (const q of corners) expect(outer.some((o) => Math.abs(o[0] - q[0]) < 0.05 && Math.abs(o[1] - q[1]) < 0.05)).toBe(true);
    const onEdge = (o: readonly number[]) =>
      corners.some((a, i) => {
        const b = corners[(i + 1) % corners.length];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const t = ((o[0] - a[0]) * (b[0] - a[0]) + (o[1] - a[1]) * (b[1] - a[1])) / (len * len);
        const d = Math.abs((o[0] - a[0]) * (b[1] - a[1]) - (o[1] - a[1]) * (b[0] - a[0])) / len;
        return t > -1e-6 && t < 1 + 1e-6 && d < 0.05;
      });
    for (const o of outer) expect(onEdge(o), `outline point ${o.join(', ')}`).toBe(true);
  });
});

// --- Checks and refusals ---------------------------------------------------------------------

describe('authoring checks', () => {
  const base = matrixSpec;
  const one = (part: CatalogPart): OpeningTypeSpec => ({ ...base, id: 'test-one', parts: [part] });

  it('refuses a range the shape does not take, a missing run and a crossing polygon', () => {
    expect(() =>
      defineOpeningType(one({ name: 'B', material: 'm', slope: { from: [0, 0], to: [100, 500], width: 50 }, y: [0, 10], x: [0, 1] } as unknown as CatalogPart)),
    ).toThrow(/part "B" gives x, which a slope/);
    expect(() => defineOpeningType(one({ name: 'S', material: 'm', section: { along: 'x', points: [[0, 0], [10, 0], [0, 10]] } }))).toThrow(/part "S" x must be \[from, to\]/);
    expect(() =>
      defineOpeningType(one({ name: 'S', material: 'm', section: { along: 'z', points: [[0, 0], [200, 0], [200, 100], [100, -50], [0, 100]] }, z: [0, 100] })),
    ).toThrow(/part "S" section edges 0 and 2 cross/);
    expect(() =>
      defineOpeningType(one({ name: 'T', material: 'm', x: [0, 1], y: [0, 1], z: [0, 1], tilt: { axis: 'z' as 'x', at: [0, 0], angle: 10 } })),
    ).toThrow(/tilt.axis must be 'x' or 'y'/);
    expect(() =>
      defineOpeningType(one({ name: 'F', material: 'm', slope: { from: [0, 100], to: [500, 100], width: 50 }, y: [0, 10] })),
    ).toThrow(/part "F" slope has no rise for level end cuts/);
  });

  it('reports crossing bars of one material as overlapping and touching ones as not', () => {
    const crossed = defineOpeningType({
      ...base,
      id: 'test-crossed',
      name: 'Test - Crossed Bars',
      // Two fixed bars and no leaf: a jambs-only door, so the plan check agrees.
      operation: 'none',
      parts: [
        { name: 'A', material: 'm', slope: { from: [200, 100], to: ['Width - 200', 'Height - 100'], width: 60 }, y: [0, 20] },
        { name: 'B', material: 'm', slope: { from: ['Width - 200', 100], to: [200, 'Height - 100'], width: 60 }, y: [0, 20] },
      ],
    });
    expect(() => expectCatalogTypeFlexes(crossed, { log: false })).toThrow(/"A" and "B" \(material m\) overlap \(real shapes\)/);
    expect(() => expectCatalogTypeFlexes(crossed, { log: false, allowOverlap: ['A'] })).not.toThrow();
  });
});

describe('kit shape examples flex', () => {
  it.each([louvre, braced, rebated])('$id flexes in width, height and wall thickness', (def) => {
    expectCatalogTypeFlexes(def, { log: false });
  });

  it('prints the shape of each part', () => {
    const table = describeCatalogType(braced);
    expect(table).toMatch(/Brace Lower\s+0\s+Ledges and braces\s+slope/);
    expect(describeCatalogType(louvre, { open: true })).toMatch(/Blade\s+0\s+Glass\s+box tilt x 35/);
    expect(describeCatalogType(rebated)).toMatch(/Head\s+0\s+Painted timber\s+section x/);
    console.log([describeCatalogType(louvre, { open: true }), describeCatalogType(braced), describeCatalogType(rebated)].join('\n\n'));
  });
});
