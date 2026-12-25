// Writes synthetic example data: the `real/` tier of tests/fixtures/blocks/<block>/ captured from invented models.
/**
 * `npx vite-node scripts/examples/block-fixtures.ts [--dry-run] [--cap N]`
 *
 * The block conformance corpus has a `real/` tier: port inputs captured while the app's own derivations run over
 * whole models (design section 5.2). This script rebuilds that tier from two invented models only, so no fixture
 * traces back to a real site or building:
 *
 * - `example-house`: "Example House", 1 Example Street, Example Town (designer Alex Example). An 18 m x 36 m lot at
 *   the origin, terrain about RL 10.00 falling to the street, a two-storey house with a garage, a deck with a
 *   courtyard hole, openings, a stair void cut by a solid op, a pool cut out of the terrain.
 * - `stress-medium`: the seeded stress generator's medium house (src/core/stress/generate.ts, seed 1), which is
 *   parametric and invented as well.
 *
 * Every block slot is wrapped with the kit's recording decorator (tests/blocks/kit/record.ts); the model
 * derivations run (extrusion, wall, revolve, sweep, loft, terrain and boolean meshes, Add/Subtract area over
 * overlapping extrusion footprints, the section-beyond hidden-line input) and each distinct port input becomes a
 * candidate fixture. The plan-fill inputs of the React call sites (Walls2D, Faces2D, FilledRegions2D) are built
 * from the same core functions those components call and tagged `mirrored`. Per (model, call site) at most `cap`
 * inputs are kept (8 for polygon-boolean-2d, whose strict budget is tighter), spread by size. The incumbent adapter runs each fixture in strict mode; a fixture it does not
 * pass is left out and listed (the tier holds no knownDefect).
 *
 * The run replaces every file under tests/fixtures/blocks/<block>/real/. Deterministic: the same code writes the
 * same bytes.
 */
import fs from 'node:fs';
import path from 'node:path';
import Module from 'manifold-3d';
import {
  booleanMeshes,
  buildExtrusionMesh,
  buildSectionScene,
  createPolygonProfile,
  createSolidOp,
  createWall,
  emptyModel,
  extrusionMeshes,
  loftMeshes,
  openingQuad,
  openingsOfWall,
  profileRing,
  resolveWallBands,
  revolveMeshes,
  sectionBeyondHlrMeshes,
  setBooleanEngine,
  subtractRegion,
  sweepMeshes,
  terrainMeshes,
  unionRegion,
  wallMeshes,
  createOpening,
  LEVEL_0_ID,
  type MeshData,
  type MultiPoly,
  type SceneModel,
  type SectionLine,
  type Terrain,
} from '@core/index';
import { filledRegionRings, withIdSource } from '@core/model';
import { generateStressModel, seededIdSource } from '@core/stress/generate';
import type { Vec2 } from '@core/geometry/vec2';
import type { Cdt2DInput } from '@core/blocks/terrain-tin-cdt/port';
import type { MeshCombineInput } from '@core/blocks/mesh-boolean-3d/port';
import { polygonClipping } from '@core/blocks/polygon-boolean-2d/polygonClipping';
import { earcutAdapter } from '@core/blocks/polygon-triangulation-2d/earcut';
import { cdt2dAdapter } from '@core/blocks/terrain-tin-cdt/cdt2d';
import { manifoldFactory } from '@core/blocks/mesh-boolean-3d';
import { slotById, type SlotId } from '@render/blocks/registry';
import { threeEdgeProjectionVendored } from '@render/blocks/hidden-line-projection/threeEdgeProjection';
import { hlrPlanSegments } from '@render/projection/hlr';
import { recordAdapter, type RecordedCall } from '../../tests/blocks/kit/record';
import { fixtureText, type FixtureJson } from '../../tests/blocks/kit/fixture';
import { blockFixturesDir } from '../../tests/blocks/kit/load';
import { encodeValue } from '../../tests/blocks/kit/codec';
import { hashValue } from '../../tests/blocks/kit/hash';
import { mulberry32, seedOf } from '../../tests/blocks/kit/prng';
import { inProcess, type PortSpec, type Runner } from '../../tests/blocks/kit/port-spec';
import { runOne } from '../../tests/blocks/kit/runOne';
import { probeTag } from '../../tests/blocks/kit/probes';
import { toleranceFor } from '../../tests/blocks/kit/tolerance';
import { cdt2DSpec, flatOf, hiddenLineSpec, meshBoolean3DSpec, polygonBoolean2DSpec, triangulation2DSpec } from '../../tests/blocks/kit/specs';
import { EdgeIndex } from '../../tests/blocks/kit/geom/pip';
import { meshOrigin, toLocal, topology } from '../../tests/blocks/kit/geom/mesh';
import { pieceOverlapProblems, ringProblems, sampledPieceOverlaps } from '../../tests/blocks/kit/invariants/poly2d';
import { holeTouchesOuter, regionProblems, ringsOfFlat } from '../../tests/blocks/kit/invariants/tri2d';
import { cdtFacts } from '../../tests/blocks/kit/invariants/cdt2d';

const GENERATOR = 'scripts/examples/block-fixtures.ts';
const say = (s: string) => process.stdout.write(`[block-fixtures] ${s}\n`);
const t0 = performance.now();
const elapsed = () => `${((performance.now() - t0) / 1000).toFixed(1)}s`;

// ---------------------------------------------------------------- the invented models

type Pt = Vec2;
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
/** A regular polygon (CCW), `n` sides, radius `r` about (cx, cy). */
const ngon = (cx: number, cy: number, r: number, n: number): Pt[] =>
  Array.from({ length: n }, (_, i) => [cx + r * Math.cos((2 * Math.PI * i) / n), cy + r * Math.sin((2 * Math.PI * i) / n)] as Pt);

const FFL = 10_150; // ground floor RL 10.15 (mm)
const L1 = 'lvl_example_1';

/** Example House on its 18 m x 36 m lot (street along y = 0). Every value is invented. */
const exampleHouse = (): SceneModel =>
  withIdSource(seededIdSource(), () => {
    const m = emptyModel();
    m.projectInfo = { ...m.projectInfo, ...({ projectName: 'Example House', siteAddress: '1 Example Street, Example Town', designer: 'Alex Example' } as object) };
    m.levels[LEVEL_0_ID] = { ...m.levels[LEVEL_0_ID], name: 'Ground', elevation: FFL };
    m.levels[L1] = { id: L1, name: 'First', elevation: FFL + 3_000 };

    let n = 0;
    const ex = (name: string, outer: Pt[], height: number, opts: { holes?: Pt[][]; base?: number; level?: string } = {}): string => {
      const id = `ex_example_${n++}`;
      m.extrusions[id] = {
        id,
        name,
        type: 'extrudeRegion',
        outerProfileId: createPolygonProfile(m, outer, `${name} outline`),
        holeProfileIds: (opts.holes ?? []).map((h, k) => createPolygonProfile(m, h, `${name} hole ${k + 1}`)),
        height,
        levelId: opts.level ?? LEVEL_0_ID,
        ...(opts.base ? { baseOffset: opts.base } : {}),
      };
      return id;
    };

    // Ground floor: house 12 m x 10 m set back 9 m, a 6 m x 6 m garage to its west, a deck at the rear with a
    // courtyard hole, a porch, a round water tank.
    const slab = ex('Ground slab', rect(4_000, 9_000, 16_000, 19_000), 200, { base: -200 });
    ex('Garage slab', rect(500, 9_000, 6_500, 15_000), 150, { base: -150 });
    ex('Rear deck', rect(5_000, 18_000, 15_000, 23_000), 150, { holes: [rect(8_000, 20_000, 11_000, 22_000)], base: -150 });
    ex('Porch', [[9_000, 7_500], [12_000, 7_500], [12_000, 9_500], [10_500, 10_200], [9_000, 9_500]], 150, { base: -150 });
    ex('Water tank', ngon(16_800, 25_000, 900, 24), 2_000, { base: -150 });
    ex('Planter', rect(13_000, 8_000, 17_500, 9_800), 600, { holes: [rect(13_300, 8_300, 17_200, 9_500)] });
    // First floor slab with a stair void (solid op below) and a cantilevered study.
    const slab1 = ex('First floor slab', rect(4_000, 9_000, 16_000, 19_000), 250, { base: -250, level: L1 });
    ex('Study', rect(12_000, 7_800, 16_000, 9_200), 250, { base: -250, level: L1 });
    const voidCut = ex('Stair void', rect(5_000, 15_000, 6_200, 18_200), 400, { base: -300, level: L1 });
    createSolidOp(m, 'subtract', slab1, [voidCut]);
    // A skylight box joined onto the roof and a sunken bath cut into the ground slab.
    const roof = ex('Roof', [[3_700, 8_700], [16_300, 8_700], [16_300, 19_300], [3_700, 19_300]], 300, { base: 2_800, level: L1 });
    const sky = ex('Skylight', rect(9_000, 12_000, 11_000, 14_000), 600, { base: 2_900, level: L1 });
    createSolidOp(m, 'union', roof, [sky]);
    const bath = ex('Sunken bath', rect(13_000, 16_000, 15_000, 18_000), 300, { base: -150 });
    createSolidOp(m, 'subtract', slab, [bath]);

    // Leaning pieces (tilted extrusions): a garden screen, a solar panel array, an awning, a bin store lid.
    const tilted = (name: string, outer: Pt[], height: number, pivot: Pt, axisDir: Pt, angle: number, base = 0) => {
      const id = ex(name, outer, height, { base });
      m.extrusions[id].tilt = { pivot, pivotZ: 0, axisDir, angle } as NonNullable<SceneModel['extrusions'][string]['tilt']>;
    };
    tilted('Garden screen', rect(1_000, 30_000, 1_100, 34_000), 1_800, [1_050, 30_000], [0, 1], 0.2);
    tilted('Solar panels', rect(6_000, 14_500, 14_000, 18_000), 40, [6_000, 14_500], [1, 0], 0.35, 3_300);
    tilted('Awning', rect(9_000, 7_600, 12_000, 8_900), 60, [9_000, 8_900], [1, 0], -0.15, 2_400);
    tilted('Bin store lid', ngon(16_500, 2_000, 700, 8), 30, [16_500, 1_300], [1, 0], 0.25, 1_100);

    // Walls: the outer ring on both storeys, two partitions, a garage L.
    const W0 = 4_000, W1 = 16_000, S0 = 9_000, S1 = 19_000;
    const ring: Pt[] = [[W0, S0], [W1, S0], [W1, S1], [W0, S1], [W0, S0]];
    const outer0 = createWall(m, ring, 'External ground', { thickness: 270, justification: 'center' });
    const outer1 = createWall(m, ring, 'External first', { thickness: 270, levelId: L1 });
    const part0 = createWall(m, [[W0, 14_000], [W1, 14_000]], 'Spine ground', { thickness: 110 });
    const part1 = createWall(m, [[10_000, 14_000], [10_000, S1]], 'Bed partition', { thickness: 110, levelId: L1 });
    const garage = createWall(m, [[W0, 9_500], [600, 9_500], [600, 14_900], [W0, 14_900]], 'Garage', { thickness: 200 });
    m.walls[outer0].height = 2_700;
    m.walls[outer1].height = 2_700;
    // Openings: front door and windows, rear sliding doors, upper windows, internal doors.
    const o = (wallId: string, segIndex: number, distance: number, width: number, kind: 'door' | 'window', sill?: number, head?: number) =>
      createOpening(m, { wallId, segIndex, distance, width, kind, ...(sill !== undefined ? { sillHeight: sill } : {}), ...(head !== undefined ? { headHeight: head } : {}) });
    o(outer0, 0, 1_200, 1_800, 'window', 900, 2_100);
    o(outer0, 0, 5_600, 1_000, 'door', undefined, 2_100);
    o(outer0, 0, 8_400, 2_400, 'window', 600, 2_400);
    o(outer0, 2, 1_500, 3_600, 'door', undefined, 2_400);
    o(outer0, 2, 7_000, 2_400, 'door', undefined, 2_400);
    o(outer0, 1, 2_000, 1_200, 'window', 1_200, 2_100);
    o(outer0, 3, 4_000, 900, 'window', 1_500, 2_100);
    o(outer1, 0, 1_000, 1_500, 'window', 900, 2_100);
    o(outer1, 0, 6_000, 1_500, 'window', 900, 2_100);
    o(outer1, 2, 2_000, 2_000, 'window', 700, 2_200);
    o(outer1, 2, 8_000, 1_200, 'window', 900, 2_100);
    o(outer1, 1, 4_500, 900, 'window', 1_200, 2_100);
    o(part0, 0, 2_000, 820, 'door');
    o(part0, 0, 7_500, 820, 'door');
    o(part1, 0, 1_500, 820, 'door');
    o(garage, 1, 1_000, 4_800, 'door', undefined, 2_100);

    // Terrain: the lot, RL 9.80 at the street rising to RL 10.60 at the rear, with a gentle invented undulation,
    // spot heights on a 3 m grid, two contours, a driveway and a lawn region, and a pool hole.
    const z = (x: number, y: number) => Math.round(9_800 + (800 * y) / 36_000 + 120 * Math.sin(x / 2_900) * Math.cos(y / 4_100));
    const terrain: Terrain = {
      id: 'terrain_example',
      name: 'Example site',
      boundary: [[0, 0, z(0, 0)], [18_000, 0, z(18_000, 0)], [18_000, 36_000, z(18_000, 36_000)], [0, 36_000, z(0, 36_000)]],
      points: {},
      contours: {},
      regions: {},
      holes: [[[3_000, 27_000, z(3_000, 27_000)], [9_000, 27_000, z(9_000, 27_000)], [9_000, 30_000, z(9_000, 30_000)], [3_000, 30_000, z(3_000, 30_000)]]],
    };
    let k = 0;
    for (let x = 1_500; x < 18_000; x += 3_000)
      for (let y = 1_500; y < 36_000; y += 3_000) {
        if (x > 3_500 && x < 16_500 && y > 8_500 && y < 23_500) continue; // under the house: no shots
        const id = `pt_${k++}`;
        terrain.points[id] = { id, position: [x, y, z(x, y)] };
      }
    terrain.contours.c1 = { id: 'c1', points: [[700, 6_000, 9_950], [6_000, 6_200, 9_950], [12_000, 5_900, 9_950], [17_300, 6_100, 9_950]] };
    terrain.contours.c2 = { id: 'c2', points: [[700, 25_000, 10_350], [9_000, 25_400, 10_350], [17_300, 24_800, 10_350]] };
    terrain.regions.drive = { id: 'drive', name: 'Driveway', outline: rect(1_000, 200, 6_000, 8_800) } as Terrain['regions'][string];
    terrain.regions.lawn = { id: 'lawn', name: 'Lawn', outline: rect(10_000, 31_000, 17_000, 35_000) } as Terrain['regions'][string];
    terrain.regions.path = { id: 'path', name: 'Path', outline: [[9_000, 300], [12_000, 300], [12_000, 5_000], [10_500, 7_000], [9_000, 5_000]] } as Terrain['regions'][string];
    m.terrains[terrain.id] = terrain;
    // A pool shell cut out of the terrain (terrain as a boolean target).
    const pool = ex('Pool', rect(3_000, 27_000, 9_000, 30_000), 1_400, { base: -1_400 - FFL + 10_100 });
    createSolidOp(m, 'subtract', terrain.id, [pool]);

    m.sectionLines.s1 = { id: 's1', name: 'Section A', a: [-1_000, 13_000], b: [19_000, 13_000], side: 1, viewId: 'view_s1' } as SectionLine;
    m.sectionLines.s2 = { id: 's2', name: 'Section B', a: [8_000, -1_000], b: [8_000, 37_000], side: -1, viewId: 'view_s2' } as SectionLine;
    return m;
  });

interface Source {
  model: string;
  build: () => SceneModel;
}
const SOURCES: Source[] = [
  { model: 'example-house', build: exampleHouse },
  { model: 'stress-medium', build: () => generateStressModel('medium', 1) },
];

// ---------------------------------------------------------------- recording

type Block = 'polygon-boolean-2d' | 'polygon-triangulation-2d' | 'terrain-tin-cdt' | 'mesh-boolean-3d' | 'hidden-line-projection';
const BLOCKS: Block[] = ['polygon-boolean-2d', 'polygon-triangulation-2d', 'terrain-tin-cdt', 'mesh-boolean-3d', 'hidden-line-projection'];

interface Item {
  block: Block;
  model: string;
  site: string;
  op?: string;
  mirrored?: boolean;
  input: unknown;
  size: number;
}
const items: Item[] = [];
let current = '';
/** Site override while a mirrored call runs (the HLR facade's caller is this script). */
let siteOverride: string | null = null;

const meshesOf = (ms: readonly MeshData[]): MeshData[] => ms.map((x) => ({ positions: x.positions, indices: x.indices }));
const triCount = (ms: readonly MeshData[]) => ms.reduce((s, x) => s + x.indices.length / 3, 0);

const onCall = (block: Block, c: RecordedCall): void => {
  const site = (block === 'hidden-line-projection' ? siteOverride : null) ?? c.fn ?? c.site;
  if (block === 'polygon-boolean-2d' && c.method === 'apply' && c.args.length === 3) {
    const [op, subject, clip] = c.args as [string, MultiPoly, MultiPoly];
    const n = [...subject, ...clip].reduce((s, p) => s + p.outer.length + p.holes.reduce((t, h) => t + h.length, 0), 0);
    items.push({ block, model: current, site, op, input: { subject, clip }, size: n });
  } else if (block === 'polygon-triangulation-2d' && c.method === 'triangulate' && c.args.length === 2) {
    const [coords, holeStarts] = c.args as [ArrayLike<number>, number[]];
    const rings = ringsOfFlat(Array.from(coords), holeStarts);
    items.push({ block, model: current, site, input: { rings }, size: coords.length / 2 });
  } else if (block === 'terrain-tin-cdt' && c.method === 'triangulate' && c.args.length === 1) {
    const i = c.args[0] as Cdt2DInput;
    items.push({ block, model: current, site, op: i.exterior, input: { points: i.points, edges: i.edges, delaunay: i.delaunay, exterior: i.exterior }, size: i.points.length + i.edges.length });
  } else if (block === 'mesh-boolean-3d' && c.method === 'combine' && c.args.length === 1) {
    const i = c.args[0] as MeshCombineInput;
    const ops = i.ops.map((o) => ({ op: o.op, mesh: meshesOf([o.mesh])[0] }));
    items.push({ block, model: current, site, op: [...new Set(ops.map((o) => o.op))].sort().join(','), input: { target: meshesOf([i.target])[0], ops }, size: triCount([i.target, ...ops.map((o) => o.mesh)]) });
  } else if (block === 'hidden-line-projection' && c.method === 'task' && c.args.length === 1) {
    const req = c.args[0] as { meshes?: MeshData[]; mode?: string };
    if (req?.mode === 'plan' && Array.isArray(req.meshes)) items.push({ block, model: current, site, mirrored: true, input: { mode: 'plan', meshes: meshesOf(req.meshes) }, size: triCount(req.meshes) });
  }
};

const installRecorders = (): (() => void) => {
  const undo: (() => void)[] = [];
  for (const b of BLOCKS) {
    const slot = slotById(b as SlotId);
    const was = slot.peek();
    if (!was) throw new Error(`[block-fixtures] ${b}: no adapter installed`);
    slot.install(recordAdapter(was, (c) => onCall(b, c)));
    undo.push(() => slot.install(was));
  }
  return () => undo.forEach((f) => f());
};

// ---------------------------------------------------------------- derivations

const bboxOf = (ring: readonly Pt[]): number[] => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of ring) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return [x0, y0, x1, y1];
};
const overlaps = (a: number[], b: number[]) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

/** Add / Subtract area over pairs of extrusion footprints whose boxes overlap (the shapes regionBoolean sees). */
const regionPairs = (m: SceneModel): void => {
  const pieces = Object.keys(m.extrusions)
    .sort()
    .map((id) => {
      const e = m.extrusions[id];
      const outer = profileRing(m, e.outerProfileId);
      const holes = e.holeProfileIds.map((h) => profileRing(m, h)).filter((h) => h.length >= 3);
      return { outer, holes, box: bboxOf(outer) };
    })
    .filter((p) => p.outer.length >= 3);
  let n = 0;
  for (let i = 0; i < pieces.length && n < 200; i++)
    for (let j = 0; j < pieces.length && n < 200; j++) {
      if (i === j || !overlaps(pieces[i].box, pieces[j].box)) continue;
      const base: MultiPoly = [{ outer: pieces[i].outer, holes: pieces[i].holes }];
      for (const f of [unionRegion, subtractRegion]) {
        try {
          f(base, pieces[j].outer);
        } catch {
          /* recorded anyway */
        }
      }
      n++;
    }
};

const pts = (r: readonly (readonly number[])[]): Pt[] => r.map((p) => [p[0], p[1]] as Pt);

/** The plan-fill inputs of the React call sites, built from the core functions they call (tagged mirrored). */
const planFillInputs = (m: SceneModel): void => {
  const push = (site: string, rings: Pt[][]) => items.push({ block: 'polygon-triangulation-2d', model: current, site, mirrored: true, input: { rings }, size: rings.reduce((s, r) => s + r.length, 0) });
  const bands = resolveWallBands(m);
  for (const id of Object.keys(m.walls).sort()) {
    const ring = pts(bands.get(id)?.ring ?? []);
    if (ring.length < 3) continue;
    const holes = openingsOfWall(m, id)
      .map((o) => openingQuad(m, o, 1)?.corners)
      .filter((c): c is NonNullable<typeof c> => !!c)
      .map((c) => pts(c));
    push('src/render/scene2d/Walls2D.tsx#buildFill', [ring, ...holes]);
  }
  for (const id of Object.keys(m.filledRegions ?? {}).sort()) {
    const { outer, holes } = filledRegionRings(m, id);
    if (outer.length >= 3) push('src/render/scene2d/FilledRegions2D.tsx#buildGeometry', [pts(outer), ...holes.filter((h) => h.length >= 3).map(pts)]);
  }
  for (const id of Object.keys(m.extrusions).sort()) {
    const e = m.extrusions[id];
    const outer = pts(profileRing(m, e.outerProfileId));
    if (outer.length < 3) continue;
    const holes = e.holeProfileIds.map((h) => pts(profileRing(m, h))).filter((h) => h.length >= 3);
    push('src/render/scene2d/Faces2D.tsx#buildFaceGeometry', [outer, ...holes]);
  }
};

/** Plan bounds of the model's extrusion and wall meshes. */
const meshBounds = (m: SceneModel): number[] | null => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const f of [extrusionMeshes, wallMeshes] as ((x: SceneModel) => Record<string, MeshData>)[])
    for (const mesh of Object.values(f(m)))
      for (let i = 0; i < mesh.positions.length; i += 3) {
        x0 = Math.min(x0, mesh.positions[i]);
        x1 = Math.max(x1, mesh.positions[i]);
        y0 = Math.min(y0, mesh.positions[i + 1]);
        y1 = Math.max(y1, mesh.positions[i + 1]);
      }
  return Number.isFinite(x0) ? [x0, y0, x1, y1] : null;
};

/**
 * The model's own section lines (first 3 by id), then shallow probe sections: six west-east and six south-north
 * lines across the meshes' bounds, each looking 1.5 m deep, so the scenes stay small enough for the strict tiers.
 */
const sectionLinesOf = (m: SceneModel): SectionLine[] => {
  const own = Object.keys(m.sectionLines).sort().slice(0, 3).map((id) => m.sectionLines[id]);
  const b = meshBounds(m);
  if (!b) return own;
  const [x0, y0, x1, y1] = b;
  const probes: SectionLine[] = [];
  for (let i = 0; i < 6; i++) {
    const side: 1 | -1 = i % 2 ? -1 : 1;
    const y = Math.round(y0 + ((i + 0.5) * (y1 - y0)) / 6);
    const x = Math.round(x0 + ((i + 0.5) * (x1 - x0)) / 6);
    probes.push({ id: `probe_we_${i}`, name: `P${i}`, a: [x0 - 1_000, y], b: [x1 + 1_000, y], side, depth: 1_500, viewId: `probe_we_${i}` } as SectionLine);
    probes.push({ id: `probe_sn_${i}`, name: `Q${i}`, a: [x, y0 - 1_000], b: [x, y1 + 1_000], side, depth: 1_500, viewId: `probe_sn_${i}` } as SectionLine);
  }
  return [...own, ...probes];
};

/** The section-beyond HLR input of each section line (what precomputeSectionBeyond hands the HLR facade). */
const sectionHlr = (m: SceneModel): void => {
  siteOverride = 'src/render/projection/sectionExport.ts#precomputeSectionBeyond';
  try {
    for (const line of sectionLinesOf(m)) {
      try {
        hlrPlanSegments(sectionBeyondHlrMeshes(buildSectionScene(m, line).bodies));
      } catch (err) {
        say(`  section ${line.id}: ${(err as Error).message}`);
      }
    }
  } finally {
    siteOverride = null;
  }
};

/** The plan projection of each tilted extrusion (what Projections2D's solidMeshes hands the HLR facade). */
const solidHlr = (m: SceneModel): void => {
  siteOverride = 'src/render/scene2d/Projections2D.tsx#solidMeshes';
  try {
    for (const id of Object.keys(m.extrusions).sort()) {
      if (!m.extrusions[id].tilt) continue;
      const mesh = buildExtrusionMesh(m, m.extrusions[id]);
      if (mesh && mesh.indices.length) hlrPlanSegments([mesh]);
    }
  } finally {
    siteOverride = null;
  }
};

const DERIVATIONS: [string, (m: SceneModel) => unknown][] = [
  ['extrusion', extrusionMeshes],
  ['wall', wallMeshes],
  ['revolve', revolveMeshes],
  ['sweep', sweepMeshes],
  ['loft', loftMeshes],
  ['terrain', terrainMeshes],
  ['boolean', booleanMeshes],
  ['region', regionPairs],
  ['plan-fill', planFillInputs],
  ['section-hlr', sectionHlr],
  ['solid-hlr', solidHlr],
];

// ---------------------------------------------------------------- classification and writing

const siteSlug = (site: string): string => {
  const [file, fn] = site.split('#');
  const base = file.replace(/:\d+$/, '').replace(/^src\/(core|render|state|ui)\//, '').replace(/\.[cm]?[jt]sx?$/, '');
  return `${base}${fn ? `-${fn}` : ''}`.replace(/[^\w.-]+/g, '-').replace(/^-|-$/g, '') || 'unknown';
};

const spread = <T>(list: T[], size: (t: T) => number, cap: number, seed: string): T[] => {
  if (list.length <= cap) return list;
  const sorted = [...list].sort((a, b) => size(a) - size(b));
  const pick = new Set<number>([0, Math.floor((sorted.length - 1) / 2), sorted.length - 1]);
  const rnd = mulberry32(seedOf(seed));
  while (pick.size < cap) pick.add(Math.floor(rnd() * sorted.length));
  return [...pick].sort((a, b) => a - b).map((i) => sorted[i]);
};

interface Shape {
  tier: FixtureJson['tier'] | null;
  expect: FixtureJson['expect'];
  requires: string[];
  tags: string[];
  input: unknown;
}

const classify = (it: Item): Shape => {
  switch (it.block) {
    case 'polygon-boolean-2d': {
      const input = it.input as { subject: MultiPoly; clip: MultiPoly };
      const tol = toleranceFor({}, {}, polygonBoolean2DSpec.measure(input), false).lengthMm;
      const all = [...input.subject, ...input.clip];
      const short = all.some((p) => [p.outer, ...p.holes].some((r) => r.length < 3));
      const bad = ringProblems(all).filter((p) => p.includes('closed') || p.includes('non-finite'));
      const requires = new Set<string>();
      if (!short && !bad.length)
        for (const mp of [input.subject, input.clip]) {
          if (mp.length > 1 && (pieceOverlapProblems(mp, tol, 1).length || sampledPieceOverlaps(mp, tol, 'capture'))) requires.add('acceptsOverlappingPieces');
          for (const p of mp) {
            if (!p.holes.length) continue;
            const outer = new EdgeIndex([{ outer: p.outer, holes: [] }], tol);
            if (p.holes.some((h) => h.some((v) => outer.nearBoundary(v, tol)))) requires.add('holesTouchingOuter');
          }
        }
      return { tier: it.size <= 2_000 ? 's' : it.size <= 20_000 ? 'm' : null, expect: !short && !bad.length ? 'ok' : 'may-fail', requires: [...requires].sort(), tags: [], input };
    }
    case 'polygon-triangulation-2d': {
      const rings = (it.input as { rings: Pt[][] }).rings;
      const tol = toleranceFor({}, {}, triangulation2DSpec.measure(flatOf(rings)), false).lengthMm;
      const problems = regionProblems(rings, tol);
      const touching = !problems.length && holeTouchesOuter(rings, tol);
      return {
        tier: it.size <= 2_000 ? 's' : it.size <= 20_000 ? 'm' : null,
        expect: problems.length ? 'may-fail' : 'ok',
        requires: touching ? ['holesTouchingOuter'] : [],
        tags: [...(it.mirrored ? ['mirrored'] : []), ...(problems.length ? ['invalid-input'] : []), ...(touching ? [probeTag('holesTouchingOuter')] : [])],
        input: { rings },
      };
    }
    case 'terrain-tin-cdt': {
      const input = it.input as Cdt2DInput;
      const facts = cdtFacts(input, 1e-6);
      const keys = new Set<string>();
      let dup = false;
      for (const p of input.points) {
        const k = `${p[0]},${p[1]}`;
        if (keys.has(k)) dup = true;
        keys.add(k);
      }
      const a = facts.arrangement;
      const nIn = a.vertexOf.length ? Math.max(...a.vertexOf) + 1 : 0;
      const tj = a.chains.some((ch) => {
        for (let k = 0; k + 1 < ch.length; k++) {
          const [u, v] = a.edges[ch[k]];
          const [p, q] = a.edges[ch[k + 1]];
          const shared = u === p || u === q ? u : v;
          if (shared < nIn) return true;
        }
        return false;
      });
      const requires: string[] = [];
      if (dup) requires.push('requiresDedupedPoints=false');
      if (tj) requires.push('requiresConformedEdges=false');
      const crossing = a.crossings > 0;
      return {
        tier: input.points.length <= 2_000 ? 's' : input.points.length <= 20_000 ? 'm' : null,
        expect: crossing ? 'may-fail' : 'ok',
        requires,
        tags: [`exterior:${input.exterior}`, ...(crossing ? ['invalid-input', probeTag('resolvesCrossings')] : [])],
        input,
      };
    }
    case 'mesh-boolean-3d': {
      const input = it.input as MeshCombineInput;
      const meshes = [input.target, ...input.ops.map((o) => o.mesh)];
      const tol = toleranceFor({}, {}, meshBoolean3DSpec.measure(input as never), true).lengthMm;
      const o = meshOrigin(meshes);
      const closed = meshes.every((x) => {
        const t = topology(toLocal(x, o), tol);
        return t.closed && t.triangles > 0;
      });
      const unwelded = (x: MeshData) => x.positions.length / 3 >= x.indices.length; // a triangle soup: no shared vertex
      return {
        tier: it.size <= 4_000 ? 's' : it.size <= 40_000 ? 'm' : null,
        expect: closed ? 'ok' : 'may-fail',
        requires: meshes.some(unwelded) ? ['welds'] : [],
        tags: [...(it.op ?? '').split(',').filter(Boolean).map((x) => `op:${x}`), `operands:${input.ops.length}`, ...(closed ? [] : ['open-input'])],
        input: encodeValue(input),
      };
    }
    case 'hidden-line-projection':
      return { tier: it.size <= 400 ? 's' : it.size <= 700 ? 'm' : 'l', expect: 'ok', requires: [], tags: it.mirrored ? ['mirrored'] : [], input: encodeValue(it.input) };
  }
};

const SPECS: Record<Block, { spec: PortSpec<never, unknown, unknown>; runner: () => Promise<Runner<unknown, unknown>> }> = {
  'polygon-boolean-2d': { spec: polygonBoolean2DSpec as never, runner: async () => inProcess(polygonBoolean2DSpec, polygonClipping) as never },
  'polygon-triangulation-2d': { spec: triangulation2DSpec as never, runner: async () => inProcess(triangulation2DSpec, earcutAdapter) as never },
  'terrain-tin-cdt': { spec: cdt2DSpec as never, runner: async () => inProcess(cdt2DSpec, cdt2dAdapter) as never },
  'mesh-boolean-3d': { spec: meshBoolean3DSpec as never, runner: async () => inProcess(meshBoolean3DSpec, await manifoldFactory(Module).create({ platform: 'node' })) as never },
  'hidden-line-projection': { spec: hiddenLineSpec as never, runner: async () => inProcess(hiddenLineSpec, threeEdgeProjectionVendored) as never },
};

const walk = (dir: string): string[] =>
  fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])) : [];

/** polygon-boolean-2d has 12 call sites over the two models and the block holds at most 300 strict fixtures. */
const CAP_BY_BLOCK: Partial<Record<Block, number>> = { 'polygon-boolean-2d': 8 };

const writeBlock = async (block: Block, cap: number, dryRun: boolean): Promise<void> => {
  const mine = items.filter((i) => i.block === block);
  const distinct = new Map<string, Item & { ops: Set<string> }>();
  for (const it of mine) {
    const h = hashValue(it.input);
    const seen = distinct.get(h);
    if (seen) {
      if (it.op) for (const o of it.op.split(',')) seen.ops.add(o);
    } else distinct.set(h, { ...it, ops: new Set(it.op ? it.op.split(',') : []) });
  }
  const groups = new Map<string, (Item & { ops: Set<string>; hash: string })[]>();
  for (const [hash, it] of distinct) {
    const k = `${it.model}|${it.site}`;
    groups.set(k, [...(groups.get(k) ?? []), { ...it, hash }]);
  }
  const chosen = [...groups.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .flatMap(([k, list]) => spread(list.sort((a, b) => (a.hash < b.hash ? -1 : 1)), (x) => x.size, cap, k));

  const { spec, runner: make } = SPECS[block];
  const runner = await make();
  const root = path.join(blockFixturesDir(block), 'real');
  const out = new Map<string, string>();
  const dropped: string[] = [];
  const byTier: Record<string, number> = {};
  let done = 0;
  for (const it of chosen) {
    done++;
    const id = `real/${it.model}/${siteSlug(it.site)}/${it.hash.slice(0, 8)}`;
    const shape = classify(it);
    if (!shape.tier) {
      dropped.push(`${id}: ${it.size} (tier l is lab-only)`);
      continue;
    }
    const ops = [...it.ops].sort();
    const fx: FixtureJson = {
      fixture: 1,
      port: spec.port,
      id,
      tier: shape.tier,
      tags: ['real', 'synthetic', `callsite:${it.site}`, ...(block === 'polygon-boolean-2d' ? ops.map((o) => `op:${o}`) : []), ...shape.tags],
      source: { kind: 'model', model: it.model, file: GENERATOR, generator: GENERATOR, seed: 1, site: it.site, ...(ops.length && block !== 'mesh-boolean-3d' ? { op: ops.join(',') } : {}) },
      expect: shape.expect,
      requires: shape.requires,
      truths: {},
      tolerance: {},
      knownDefect: {},
      input: shape.input,
    };
    if (shape.tier === 's' || shape.tier === 'm') {
      const rec = await runOne(spec, runner, fx, { deadlineMs: 30_000, ctx: { samples: 256, pieceSampleCap: 64 } });
      const passes = rec.class === 'pass' || rec.class === 'skipped-cap' || (fx.expect === 'may-fail' && rec.class === 'graceful');
      if (!passes) {
        dropped.push(`${id}: incumbent ${rec.class}${rec.reason ? ` (${rec.reason})` : ''}${rec.failed?.length ? `: ${rec.failed.map((i) => i.name).join(', ')}` : ''}`);
        continue;
      }
    }
    const text = fixtureText(fx);
    if (Buffer.byteLength(text) > 256 * 1024) {
      dropped.push(`${id}: ${Buffer.byteLength(text)} B > 256 KB`);
      continue;
    }
    out.set(path.join(root, ...`${id.slice('real/'.length)}.json`.split('/')), text);
    byTier[fx.tier] = (byTier[fx.tier] ?? 0) + 1;
    if (done % Math.max(1, Math.round(chosen.length / 10)) === 0) say(`  ${block}: ${done}/${chosen.length} (${Math.floor((100 * done) / chosen.length)}%) ${elapsed()} ${id}`);
  }
  await runner.close();
  const old = walk(root);
  if (!dryRun) {
    // Only this generator writes real/: clear it, then write.
    if (fs.existsSync(root)) fs.rmSync(root, { recursive: true, force: true });
    for (const [file, text] of out) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
  }
  const bySite: Record<string, number> = {};
  for (const f of out.keys()) {
    const k = path.relative(root, path.dirname(f)).split(path.sep).join('/');
    bySite[k] = (bySite[k] ?? 0) + 1;
  }
  say(`${block}: ${mine.length} calls, ${distinct.size} distinct, ${chosen.length} chosen; wrote ${out.size} (tiers ${JSON.stringify(byTier)}), replaced ${old.length}${dryRun ? ' (dry run)' : ''}`);
  for (const [k, v] of Object.entries(bySite).sort()) say(`  ${k}: ${v}`);
  for (const d of dropped) say(`  dropped ${d}`);
};

// ---------------------------------------------------------------- main

const main = async (): Promise<void> => {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const cap = Number(args.includes('--cap') ? args[args.indexOf('--cap') + 1] : 20);
  const wasm = await Module();
  wasm.setup();
  setBooleanEngine(wasm);
  const restore = installRecorders();
  try {
    for (let i = 0; i < SOURCES.length; i++) {
      const s = SOURCES[i];
      current = s.model;
      const m = s.build();
      for (const [name, f] of DERIVATIONS) {
        const before = items.length;
        try {
          f(m);
        } catch (err) {
          say(`  ${s.model} ${name}: ${(err as Error).message}`);
        }
        say(`  ${s.model} ${name}: ${items.length - before} calls`);
      }
      say(`${i + 1}/${SOURCES.length} (${Math.floor((100 * (i + 1)) / SOURCES.length)}%) ${elapsed()} ${s.model}: ${items.length} calls so far`);
    }
  } finally {
    restore();
  }
  for (let i = 0; i < BLOCKS.length; i++) {
    await writeBlock(BLOCKS[i], Math.min(cap, CAP_BY_BLOCK[BLOCKS[i]] ?? cap), dryRun);
    say(`${i + 1}/${BLOCKS.length} blocks (${Math.floor((100 * (i + 1)) / BLOCKS.length)}%) ${elapsed()}`);
  }
};

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
