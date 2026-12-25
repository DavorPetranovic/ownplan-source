/**
 * Section quality (G23): cut faces fill with the material's hatch at the
 * drawing scale (canvas, sheet, SVG and PDF read one core line set), Subtract
 * operators cut the target and never draw as solids, and imported models are
 * cut and seen in sections through the same jobs.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import Module from 'manifold-3d';
import {
  emptyModel,
  makeId,
  createPolygonProfile,
  createWall,
  createSolidOp,
  setBooleanEngine,
  buildSectionScene,
  sectionCutHatches,
  sectionHatchSpacing,
  sheetToSvg,
  sheetsToPdf,
  drawingSvgChunks,
  encodeMesh,
  importedContentRev,
  syncSlabHeights,
  insertSectionQualityDemo,
  SECTION_HATCH_WEIGHT,
  type SceneModel,
  type SectionLine,
  type MeshData,
  type Id,
} from '../src/core/index';
import { gatherSectionJobs } from '../src/core/view/sectionScene';
import { planCutJobs } from '../src/core/view/planCutJobs';
import { squareTerrain } from './terrainSolid.helpers';

type Pt = [number, number];
const MM2PT = 72 / 25.4;

const box = (m: SceneModel, ring: Pt[], height: number, opts: { base?: number; materialId?: Id } = {}): Id => {
  const id = makeId('extrusion');
  m.extrusions[id] = {
    id,
    name: id,
    type: 'extrudeRegion',
    outerProfileId: createPolygonProfile(m, ring, id),
    holeProfileIds: [],
    height,
    ...(opts.base ? { baseOffset: opts.base } : {}),
    ...(opts.materialId ? { materialId: opts.materialId } : {}),
  };
  return id;
};
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/** Point in polygon (even-odd). */
const inside = (p: Pt, ring: Pt[]): boolean => {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};

/** A section line across x = 2000 looking +X... (a → b along y), with its view on a sheet at 1:`scale`. */
const withSheet = (m: SceneModel, line: Omit<SectionLine, 'id' | 'viewId' | 'name'>, scale = 100): { line: SectionLine; sheetId: Id } => {
  const viewId = makeId('view');
  const lineId = makeId('secline');
  const full: SectionLine = { id: lineId, name: 'S-01', viewId, ...line };
  m.sectionLines[lineId] = full;
  m.views[viewId] = { id: viewId, name: 'S-01', kind: 'section', scale, sectionLineId: lineId };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = {
    id: sheetId,
    name: 'A-201',
    size: 'A1',
    viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 500, h: 350 } } },
  };
  return { line: full, sheetId };
};

/** A 300 mm wall along x with a hatched brick material, cut across by a line at x = 2000. */
const hatchedWall = (scale = 100) => {
  const m = emptyModel();
  m.materials.brick = { id: 'brick', name: 'Brick', color: '#c08060', roughness: 1, metalness: 0, hatchId: 'hatch45' };
  const wallId = createWall(m, [[0, 0], [4000, 0]], 'W', { thickness: 300 });
  m.walls[wallId].materialId = 'brick';
  const { line, sheetId } = withSheet(m, { a: [2000, -1000], b: [2000, 1000], side: 1 }, scale);
  return { m, wallId, line, sheetId };
};

describe('section hatch (G23)', () => {
  it('a cut wall carries its material hatch and the hatch lines lie inside the cut', () => {
    const { m, wallId, line } = hatchedWall();
    const scene = buildSectionScene(m, line);
    const cut = scene.cuts.find((c) => c.solidId === wallId)!;
    expect(cut.hatchId).toBe('hatch45');
    const [h] = sectionCutHatches(m, scene.cuts, 100);
    expect(h.solidId).toBe(wallId);
    expect(h.segments.length).toBeGreaterThan(3);
    const outer = cut.regions[0].outer as Pt[];
    for (const [a, b] of h.segments) {
      const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      expect(inside(mid, outer)).toBe(true);
    }
  });

  it('the spacing follows the drawing scale', () => {
    const { m, line } = hatchedWall();
    const scene = buildSectionScene(m, line);
    const at100 = sectionCutHatches(m, scene.cuts, 100)[0].segments.length;
    const at50 = sectionCutHatches(m, scene.cuts, 50)[0].segments.length;
    expect(at50).toBeGreaterThan(at100 * 1.5);
    expect(sectionHatchSpacing(50)).toBe(sectionHatchSpacing(100) / 2);
  });

  it('a material without a hatch, or with a solid one, draws no hatch', () => {
    const { m, line } = hatchedWall();
    m.materials.brick.hatchId = 'solid';
    expect(sectionCutHatches(m, buildSectionScene(m, line).cuts, 100)).toEqual([]);
    delete m.materials.brick.hatchId;
    expect(sectionCutHatches(m, buildSectionScene(m, line).cuts, 100)).toEqual([]);
  });

  it('a custom hatch pattern scales its families', () => {
    const { m, line } = hatchedWall();
    m.hatchPatterns.grid = { id: 'grid', name: 'Grid', families: [{ angle: 0, spacing: 200 }, { angle: 90, spacing: 200 }] };
    m.materials.brick.hatchId = 'grid';
    const cuts = buildSectionScene(m, line).cuts;
    const at100 = sectionCutHatches(m, cuts, 100)[0].segments.length;
    const at200 = sectionCutHatches(m, cuts, 200)[0].segments.length;
    expect(at100).toBeGreaterThan(at200);
  });

  it('prints the hatch lines inside the cut wall in SVG', () => {
    const { m, sheetId } = hatchedWall();
    const svg = sheetToSvg(m, sheetId);
    const tag = svg.match(/<path class="section-hatch" d="([^"]+)" stroke="([^"]+)" stroke-width="([^"]+)"/);
    expect(tag).not.toBeNull();
    expect(Number(tag![3])).toBe(SECTION_HATCH_WEIGHT);
    // Every hatch point sits within the cut poché's paper box.
    const poche = svg.match(/<path d="([^"]+)" fill="#c08060" fill-rule="evenodd"/)!;
    const nums = (d: string) => [...d.matchAll(/-?\d+\.\d+/g)].map((x) => Number(x[0]));
    const pp = nums(poche[1]);
    const xs = pp.filter((_, i) => i % 2 === 0);
    const ys = pp.filter((_, i) => i % 2 === 1);
    const hp = nums(tag![1]);
    expect(hp.length).toBeGreaterThan(8);
    for (let i = 0; i < hp.length; i += 2) {
      expect(hp[i]).toBeGreaterThanOrEqual(Math.min(...xs) - 1e-3);
      expect(hp[i]).toBeLessThanOrEqual(Math.max(...xs) + 1e-3);
      expect(hp[i + 1]).toBeGreaterThanOrEqual(Math.min(...ys) - 1e-3);
      expect(hp[i + 1]).toBeLessThanOrEqual(Math.max(...ys) + 1e-3);
    }
  });

  it('the on-screen sheet path (drawingSvgChunks, as sheetDrawing.tsx calls it) draws the same hatch', () => {
    const { m, sheetId } = hatchedWall();
    const sheet = m.sheets[sheetId];
    const pageH = 594; // A1 landscape height in mm
    const screen = drawingSvgChunks(m, sheet, sheet.viewports.vp1, pageH, undefined, undefined, { frame: false, title: false }).join('');
    const hatch = screen.match(/<path class="section-hatch" d="([^"]+)"/);
    expect(hatch).not.toBeNull();
    // Same hatch geometry as the exported SVG.
    const svg = sheetToSvg(m, sheetId);
    expect(svg).toContain(hatch![0]);
  });

  it('prints the same hatch lines in PDF', () => {
    const { m, sheetId, line } = hatchedWall();
    const n = sectionCutHatches(m, buildSectionScene(m, line).cuts, 100)[0].segments.length;
    const text = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    const start = text.indexOf(`${(SECTION_HATCH_WEIGHT * MM2PT).toFixed(3)} w`);
    expect(start).toBeGreaterThan(-1);
    const block = text.slice(start, text.indexOf('\nS', start));
    expect((block.match(/ m [-\d.]+ [-\d.]+ l/g) ?? []).length).toBe(n);
  });

  it('a slab build-up hatches each layer in its own material', () => {
    const m = emptyModel();
    m.materials.a = { id: 'a', name: 'Screed', color: '#dddddd', roughness: 1, metalness: 0, hatchId: 'crosshatch' };
    m.materials.c = { id: 'c', name: 'Concrete', color: '#bbbbbb', roughness: 1, metalness: 0, hatchId: 'concrete' };
    m.slabTypes = {
      st: { id: 'st', name: 'Floor', layers: [{ name: 'Screed', materialId: 'a', thickness: 60 }, { name: 'Slab', materialId: 'c', thickness: 200 }] },
    };
    const exId = box(m, rect(0, 0, 4000, 3000), 999);
    m.extrusions[exId].slabTypeId = 'st';
    syncSlabHeights(m);
    const { line } = withSheet(m, { a: [-500, 1500], b: [4500, 1500], side: 1 });
    const scene = buildSectionScene(m, line);
    expect(scene.cuts.map((c) => c.hatchId).sort()).toEqual(['concrete', 'crosshatch']);
    expect(sectionCutHatches(m, scene.cuts, 100).map((h) => h.solidId).sort()).toEqual([`${exId}#0`, `${exId}#1`]);
  });

  it('a terrain hatches its ground poché down to the baseline', () => {
    const m = emptyModel();
    m.materials.e = { id: 'e', name: 'Earth', color: '#a08060', roughness: 1, metalness: 0, hatchId: 'earth' };
    m.terrains.t = { ...squareTerrain('t', 10000), materialId: 'e' };
    const { line, sheetId } = withSheet(m, { a: [-500, 5000], b: [10500, 5000], side: 1 });
    const scene = buildSectionScene(m, line);
    const cut = scene.cuts.find((c) => c.solidId === 't')!;
    expect(cut.hatchId).toBe('earth');
    expect(cut.regions).toHaveLength(0);
    expect(sectionCutHatches(m, scene.cuts, 100)).toEqual([]);
    const baseline = scene.bounds!.vMin - 2000;
    const [h] = sectionCutHatches(m, scene.cuts, 100, baseline);
    expect(h.solidId).toBe('t');
    expect(h.segments.length).toBeGreaterThan(3);
    for (const [a, b] of h.segments)
      for (const p of [a, b]) {
        expect(p[1]).toBeGreaterThanOrEqual(baseline - 1e-6);
        expect(p[1]).toBeLessThanOrEqual(1e-6);
      }
    // The sheet prints it in SVG and PDF.
    expect(sheetToSvg(m, sheetId)).toContain('class="section-hatch"');
    const text = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    expect(text).toContain(`${(SECTION_HATCH_WEIGHT * MM2PT).toFixed(3)} w`);
  });
});

describe('Subtract operators in sections (G23)', () => {
  beforeAll(async () => {
    const wasm = await Module();
    wasm.setup();
    setBooleanEngine(wasm);
  });

  const holedBox = () => {
    const m = emptyModel();
    const target = box(m, rect(0, 0, 4000, 3000), 2500);
    const cutter = box(m, rect(1500, 1000, 2500, 2000), 500, { base: 1000 });
    createSolidOp(m, 'subtract', target, [cutter]);
    const { line } = withSheet(m, { a: [-500, 1500], b: [4500, 1500], side: 1 });
    return { m, target, cutter, line };
  };

  it('the section shows the hole and never the operator body', () => {
    const { m, target, cutter, line } = holedBox();
    const scene = buildSectionScene(m, line);
    expect(scene.cuts.map((c) => c.solidId)).toEqual([target]);
    expect(scene.bodies.some((b) => b.solidId === cutter)).toBe(false);
    const [region] = scene.cuts[0].regions;
    expect(scene.cuts[0].regions).toHaveLength(1);
    expect(region.holes).toHaveLength(1);
    const hv = region.holes[0];
    const vs = hv.map((p) => p[1]);
    expect(Math.min(...vs)).toBeCloseTo(1000, 0);
    expect(Math.max(...vs)).toBeCloseTo(1500, 0);
  });

  it('a layered slab cut by a void keeps each layer hatch and colour', () => {
    const m = emptyModel();
    m.materials.a = { id: 'a', name: 'Screed', color: '#dddddd', roughness: 1, metalness: 0, hatchId: 'crosshatch' };
    m.materials.c = { id: 'c', name: 'Concrete', color: '#bbbbbb', roughness: 1, metalness: 0, hatchId: 'concrete' };
    m.slabTypes = {
      st: { id: 'st', name: 'Floor', layers: [{ name: 'Screed', materialId: 'a', thickness: 60 }, { name: 'Slab', materialId: 'c', thickness: 200 }] },
    };
    const slab = box(m, rect(0, 0, 4000, 3000), 999);
    m.extrusions[slab].slabTypeId = 'st';
    syncSlabHeights(m);
    const cutter = box(m, rect(1500, 1000, 2500, 2000), 1000, { base: -300 });
    expect(createSolidOp(m, 'subtract', slab, [cutter])).not.toBeNull();
    const { line } = withSheet(m, { a: [-500, 1500], b: [4500, 1500], side: 1 });
    const scene = buildSectionScene(m, line);
    const cuts = scene.cuts.filter((c) => c.solidId.startsWith(slab));
    expect(cuts.map((c) => c.solidId).sort()).toEqual([`${slab}#0`, `${slab}#1`]);
    expect(cuts.map((c) => c.hatchId).sort()).toEqual(['concrete', 'crosshatch']);
    expect(cuts.map((c) => c.color).sort()).toEqual(['#bbbbbb', '#dddddd']);
    // The void goes through both layers: each layer cuts in two pieces.
    for (const c of cuts) expect(c.regions).toHaveLength(2);
    const top = cuts.find((c) => c.hatchId === 'crosshatch')!;
    const vs = top.regions.flatMap((r) => r.outer.map((p) => p[1]));
    expect(Math.max(...vs) - Math.min(...vs)).toBeCloseTo(60, 0);
    expect(sectionCutHatches(m, scene.cuts, 100).map((h) => h.solidId).sort()).toEqual([`${slab}#0`, `${slab}#1`]);
  });

  it('the plan cut leaves the operator out too', () => {
    const { m, cutter } = holedBox();
    expect(gatherSectionJobs(m).some((j) => j.solidId === cutter)).toBe(false);
    expect(planCutJobs(m, {}, 'level-0').some((j) => j.id === cutter)).toBe(false);
  });
});

describe('section quality demo', () => {
  it('opens a section with hatched layers, a brick wall and the imported cube', () => {
    const m = emptyModel();
    const { viewId } = insertSectionQualityDemo(m);
    const line = m.sectionLines[m.views[viewId].sectionLineId!];
    const scene = buildSectionScene(m, line);
    const hatched = new Set(scene.cuts.map((c) => c.hatchId).filter(Boolean));
    expect(hatched).toEqual(new Set(['hatch45', 'earth', 'concrete', 'crosshatch', 'brick']));
    expect(scene.cuts.some((c) => c.solidId in m.importedModels)).toBe(true);
    const voidId = Object.values(m.extrusions).find((e) => e.name === 'Void')!.id;
    expect(scene.cuts.some((c) => c.solidId === voidId)).toBe(false);
    expect(sectionCutHatches(m, scene.cuts, m.views[viewId].scale).length).toBeGreaterThan(5);
  });
});

describe('imported models in sections (G23)', () => {
  /** A 1000 mm cube with its base corner at the origin. */
  const cube = (): MeshData => {
    const p: number[] = [];
    for (const z of [0, 1000]) for (const y of [0, 1000]) for (const x of [0, 1000]) p.push(x, y, z);
    const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    const idx: number[] = [];
    for (const [a, b, c, d] of quads) idx.push(a, b, c, a, c, d);
    return { positions: new Float32Array(p), indices: new Uint32Array(idx) };
  };
  const withImport = (rotation = 0) => {
    const m = emptyModel();
    const parts = [{ mesh: encodeMesh(cube()) }];
    m.importedModelDefs.d = { id: 'd', fileName: 'cube.glb', format: 'glb', parts, rev: importedContentRev(parts) };
    m.importedModels.im = { id: 'im', name: 'Cube', defId: 'd', position: [2000, 0], rotation, baseOffset: 500 };
    const { line } = withSheet(m, { a: [0, 500], b: [5000, 500], side: 1 });
    return { m, line };
  };

  it('an imported mesh is a section job in world frame', () => {
    const { m } = withImport();
    const job = gatherSectionJobs(m).find((j) => j.solidId === 'im')!;
    expect(job).toBeDefined();
    const p = job.meshes[0].positions;
    const xs = [...p].filter((_, i) => i % 3 === 0);
    const zs = [...p].filter((_, i) => i % 3 === 2);
    expect(Math.min(...xs)).toBe(2000);
    expect(Math.min(...zs)).toBe(500);
    expect(Math.max(...zs)).toBe(1500);
  });

  it('the section cuts it where 3D places it (rotation included)', () => {
    const { m, line } = withImport(Math.PI / 2);
    const cut = buildSectionScene(m, line).cuts.find((c) => c.solidId === 'im')!;
    expect(cut.open).toBe(true);
    const outer = cut.regions[0].outer;
    const hs = outer.map((q) => q[0]);
    const vs = outer.map((q) => q[1]);
    expect(Math.min(...hs)).toBeCloseTo(1000, 3);
    expect(Math.max(...hs)).toBeCloseTo(2000, 3);
    expect(Math.min(...vs)).toBeCloseTo(500, 3);
    expect(Math.max(...vs)).toBeCloseTo(1500, 3);
  });

  it('an elevation sees it beyond the line', () => {
    const { m, line } = withImport();
    m.sectionLines[line.id] = { ...line, a: [0, -2000], b: [5000, -2000], marker: 'elevation' };
    const scene = buildSectionScene(m, m.sectionLines[line.id]);
    expect(scene.cuts).toHaveLength(0);
    expect(scene.bodies.some((b) => b.solidId === 'im')).toBe(true);
  });

  it('the plan cut keeps one job for it, in its own frame', () => {
    const { m } = withImport();
    const jobs = planCutJobs(m, {}, 'level-0').filter((j) => j.id === 'im');
    expect(jobs).toHaveLength(1);
    expect(jobs[0].place).toBeDefined();
  });
});
