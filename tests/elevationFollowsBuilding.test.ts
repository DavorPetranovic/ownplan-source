/**
 * Exterior elevations follow the building across the drawing: what is built
 * past the marker's ends after it was placed still draws, on the canvas
 * scene, on sheets and under the ground line. The stored line never moves, so
 * hosted annotations keep their points.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  addFourElevations,
  addInteriorElevation,
  buildSectionScene,
  buildingPlanBox,
  createGroup,
  createPolygonProfile,
  buildSectionDrawingContent,
  migrateLegacyElevations,
  sectionCropOf,
  sectionPlaneOf,
  type Extrusion,
  type Id,
  type SceneModel,
  type SectionLine,
  type SectionScene,
  type Wall,
} from '../src/core/index';
import { sectionGridCrossings } from '../src/core/site/siteMarks';
import { isSiteLayerName } from '../src/core/view/siteJobs';

type Vec2 = [number, number];
let n = 0;
const ids = { makeId: (p: string) => `${p}-${++n}` };

/** Add a wall. Derived joins are cached per model object, so each read below takes a fresh one, as a commit does. */
const wall = (m: SceneModel, id: Id, a: Vec2, b: Vec2, extra: Partial<Wall> = {}): void => {
  m.walls = { ...m.walls, [id]: { id, name: 'W', baseline: [a, b], justification: 'center', thickness: 200, height: 2700, ...extra } };
};
/** A walled 6 x 4 m room from the origin. */
const room = (m: SceneModel): void => {
  wall(m, 'wall-0', [0, 0], [6000, 0]);
  wall(m, 'wall-1', [6000, 0], [6000, 4000]);
  wall(m, 'wall-2', [6000, 4000], [0, 4000]);
  wall(m, 'wall-3', [0, 4000], [0, 0]);
};
const withElevations = () => {
  const m = emptyModel();
  room(m);
  const [north, east, south, west] = addFourElevations(m, ids);
  return { m, north, east, south, west };
};
/** A low solid on the ground, `half` mm each way from x = 0, behind the room. */
const pond = (m: SceneModel, half: number, extra: Partial<Extrusion> = {}, front = 5000): void => {
  const outline = createPolygonProfile(m, [[-half, front], [half, front], [half, 30000], [-half, 30000]], 'R');
  m.extrusions.pond = { id: 'pond', name: 'Pond', type: 'extrudeRegion', outerProfileId: outline, holeProfileIds: [], height: 60, baseOffset: -500, ...extra };
};
/** A plain block over [x0, y0, x1, y1]. */
const solid = (m: SceneModel, id: Id, [x0, y0, x1, y1]: [number, number, number, number], z0: number, z1: number): void => {
  const outline = createPolygonProfile(m, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], id);
  m.extrusions = { ...m.extrusions, [id]: { id, name: id, type: 'extrudeRegion', outerProfileId: outline, holeProfileIds: [], height: z1 - z0, baseOffset: z0 } };
};
const solidsOf = (scene: SectionScene): Id[] => scene.bodies.map((b) => b.solidId);
/** The plan point a section-frame h stands for. */
const planAt = (line: SectionLine, h: number): Vec2 => {
  const p = sectionPlaneOf(line)!;
  return [p.origin[0] + p.h[0] * h, p.origin[1] + p.h[1] * h];
};

describe('exterior elevations follow the building', () => {
  it('draws a wing 3 m past the box on either side, whole, with the ground line under it', () => {
    for (const [x0, x1] of [[6000, 9000], [0, -3000]] as Vec2[]) {
      const { m, north, south } = withElevations();
      const stored = structuredClone(m.sectionLines);
      wall(m, 'wing', [x0, 2000], [x1, 2000]);
      for (const id of [north, south]) {
        const line = m.sectionLines[id];
        const scene = buildSectionScene({ ...m }, line);
        expect(solidsOf(scene)).toContain('wing');
        const wing = scene.bodies.find((b) => b.solidId === 'wing')!.body.positions;
        const xs: number[] = [];
        for (let i = 0; i < wing.length; i += 3) xs.push(planAt(line, wing[i])[0]);
        expect(x1 > 0 ? Math.max(...xs) : Math.min(...xs)).toBeCloseTo(x1, 3);
        // The ground line runs past the wing's end, and so does the drawing.
        const gx = scene.ground!.segments.flat().map((p) => planAt(line, p[0])[0]);
        expect(Math.max(...gx)).toBeGreaterThanOrEqual(Math.max(x0, x1) + 500);
        expect(Math.min(...gx)).toBeLessThanOrEqual(Math.min(x0, x1) - 500);
        expect(buildSectionDrawingContent({ ...m }, line)!.bounds).toEqual(scene.bounds);
      }
      // The stored line is untouched.
      expect(m.sectionLines).toEqual(stored);
    }
  });

  it('draws a wing past the box on the east and west faces', () => {
    const { m, east, west } = withElevations();
    wall(m, 'wing', [2000, 6000], [2000, 7000]);
    for (const id of [east, west]) expect(solidsOf(buildSectionScene({ ...m }, m.sectionLines[id]))).toContain('wing');
  });

  it('leaves the drawing of an unchanged building as it was', () => {
    const { m, north, east, south, west } = withElevations();
    for (const id of [north, east, south, west]) {
      const line = m.sectionLines[id];
      expect(buildSectionScene({ ...m }, line).crop).toEqual(sectionCropOf(line));
    }
    // A change inside the margin of the marker does not move the drawing either.
    wall(m, 'step', [6000, 2000], [6050, 2000]);
    expect(buildSectionScene({ ...m }, m.sectionLines[south]).crop).toEqual(sectionCropOf(m.sectionLines[south]));
  });

  it('keeps following after the marker slid along itself', () => {
    const { m, south } = withElevations();
    const line = m.sectionLines[south];
    line.a = [line.a[0] - 5000, line.a[1]];
    line.b = [line.b[0] - 5000, line.b[1]];
    expect(solidsOf(buildSectionScene({ ...m }, line))).toContain('wall-1');
  });

  it('follows what the view draws: not a hidden layer, a fence or a solid behind the viewer', () => {
    const { m, south } = withElevations();
    const line = m.sectionLines[south];
    const stored = sectionCropOf(line);
    m.layers.ctx = { ...Object.values(m.layers)[0], id: 'ctx', name: 'Context' };
    wall(m, 'neighbour', [20000, 2000], [30000, 2000], { layerId: 'ctx' });
    wall(m, 'fence', [-15000, 2000], [25000, 2000], { siteKind: 'fence' });
    wall(m, 'behind', [0, -9000], [30000, -9000]);
    expect(buildSectionScene({ ...m }, line, { ctx: true }).crop).toEqual(stored);
    // With the layer on it is drawn.
    expect(solidsOf(buildSectionScene({ ...m }, line))).toContain('neighbour');
  });

  it('is framed on the building, not on a solid of a site layer', () => {
    const { m, south } = withElevations();
    const line = m.sectionLines[south];
    const stored = sectionCropOf(line);
    m.layers.site = { ...Object.values(m.layers)[0], id: 'site', name: 'Site' };
    pond(m, 14000, { layerId: 'site' });
    const scene = buildSectionScene({ ...m }, line);
    expect(scene.crop).toEqual(stored);
    // It is still drawn, as far as the frame goes.
    expect(solidsOf(scene)).toContain('pond');
    // New elevations are set out around the building too.
    expect(buildingPlanBox({ ...m })!.maxX).toBeLessThan(10000);
    // A wing still widens the frame; the same solid on another layer does as well.
    wall(m, 'wing', [6000, 2000], [9000, 2000]);
    expect(buildSectionScene({ ...m }, line).crop!.h![1]).toBeGreaterThan(stored!.h![1]);
    m.layers.site = { ...m.layers.site, name: 'Ground works' };
    expect(buildSectionScene({ ...m }, line).crop!.h![1]).toBeGreaterThan(14000);
  });

  it('takes a model that is all on the site layer as the building', () => {
    const { m, south } = withElevations();
    const line = m.sectionLines[south];
    m.layers.site = { ...Object.values(m.layers)[0], id: 'site', name: 'Site' };
    wall(m, 'wing', [6000, 2000], [9000, 2000]);
    const before = buildSectionScene({ ...m }, line).crop;
    for (const id of Object.keys(m.walls)) m.walls[id] = { ...m.walls[id], layerId: 'site' };
    expect(buildSectionScene({ ...m }, line).crop).toEqual(before);
    expect(buildingPlanBox({ ...m })).not.toBeNull();
  });

  it('leaves a grouped site solid out, by the layer of the group or of its member', () => {
    const { m, south } = withElevations();
    const line = m.sectionLines[south];
    const stored = sectionCropOf(line);
    m.layers.site = { ...Object.values(m.layers)[0], id: 'site', name: 'Site' };
    pond(m, 14000, { layerId: 'site' });
    const group = createGroup(m, ['pond'], 'Water');
    expect(solidsOf(buildSectionScene({ ...m }, line))).toContain(`${group}/pond`);
    expect(buildSectionScene({ ...m }, line).crop).toEqual(stored);
    expect(buildingPlanBox({ ...m })!.maxX).toBeLessThan(10000);
    const { layerId: _none, ...plain } = m.extrusions.pond;
    m.extrusions.pond = plain;
    expect(buildSectionScene({ ...m }, line).crop).not.toEqual(stored);
    m.groups[group] = { ...m.groups[group], layerId: 'site' };
    expect(buildSectionScene({ ...m }, line).crop).toEqual(stored);
  });

  it('leaves out a low solid many times wider than the building, on any layer', () => {
    const { m, south } = withElevations();
    const line = m.sectionLines[south];
    const stored = sectionCropOf(line);
    const framed = (): boolean => JSON.stringify(buildSectionScene({ ...m }, line).crop) === JSON.stringify(stored) && buildingPlanBox({ ...m })!.maxX < 10000;
    pond(m, 500000);
    expect(framed()).toBe(true);
    createGroup(m, ['pond'], 'Water');
    expect(framed()).toBe(true);
    const single = (extra: Partial<Extrusion>, half = 500000): boolean => {
      m.groups = {};
      pond(m, half, extra);
      return framed();
    };
    // On the ground is low too; standing over it, or a floor slab, is building, as is what is not so wide.
    expect(single({ baseOffset: 0 })).toBe(true);
    expect(single({ height: 4000 })).toBe(false);
    expect(single({ slabTypeId: 'slab-a' })).toBe(false);
    expect(single({}, 14000)).toBe(false);
  });

  it('measures a small house as wide as it is once it has a floor or a room, and as 10 m before that', () => {
    const lawnIsSite = (build: (m: SceneModel) => void): boolean => {
      const m = emptyModel();
      build(m);
      const without = buildingPlanBox({ ...m })!;
      solid(m, 'lawn', [-20000, -18000, 25000, 22000], -400, -300);
      return JSON.stringify(buildingPlanBox({ ...m })) === JSON.stringify(without);
    };
    const walls = (m: SceneModel, count: number): void =>
      ([[[0, 0], [8000, 0]], [[8000, 0], [8000, 6000]], [[8000, 6000], [0, 6000]], [[0, 6000], [0, 0]]] as [Vec2, Vec2][]).slice(0, count).forEach(([a, b], i) => wall(m, `w${i}`, a, b));
    const floor = (m: SceneModel, extra: Partial<Extrusion> = {}): void => {
      solid(m, 'floor', [-100, -100, 8100, 6100], -200, 0);
      m.extrusions.floor = { ...m.extrusions.floor, ...extra };
    };
    expect(lawnIsSite((m) => walls(m, 4))).toBe(true);
    expect(lawnIsSite((m) => (walls(m, 2), floor(m)))).toBe(true);
    expect(lawnIsSite((m) => (walls(m, 2), floor(m, { slabTypeId: 'slab-a' })))).toBe(true);
    // Two walls close nothing yet, nor does a fence round them.
    expect(lawnIsSite((m) => walls(m, 2))).toBe(false);
    expect(
      lawnIsSite((m) => {
        walls(m, 2);
        ([[-3000, -3000], [12000, -3000], [12000, 9000], [-3000, 9000]] as Vec2[]).forEach((p, i, all) => wall(m, `f${i}`, p, all[(i + 1) % 4], { siteKind: 'fence' }));
      }),
    ).toBe(false);
  });

  it('leaves out the ground plate, the contour steps and the river under a house with a floor of its own', () => {
    const house = (typed: boolean, foot = 0): SceneModel => {
      const m = emptyModel();
      const c: Vec2[] = [[0, 0], [12000, 0], [12000, 9000], [0, 9000]];
      c.forEach((p, i) => wall(m, `w${i}`, p, c[(i + 1) % 4], foot ? { baseOffset: foot } : {}));
      solid(m, 'floor', [-100, -100, 12100, 9100], -200, 0);
      if (typed) m.extrusions.floor = { ...m.extrusions.floor, slabTypeId: 'slab-a' };
      return m;
    };
    const plate = (m: SceneModel): void => solid(m, 'plate', [-100000, -100000, 100000, 100000], -700, -200);
    const grounds: Record<string, (m: SceneModel) => void> = {
      plate,
      'thick plate': (m) => solid(m, 'plate', [-100000, -100000, 100000, 100000], -900, -200),
      'plate with a porch on it': (m) => {
        wall(m, 'porch', [12000, 4000], [14000, 4000], { baseOffset: -200 });
        plate(m);
      },
      'contours and a river': (m) => {
        for (let i = 0; i < 7; i++) solid(m, `step${i}`, [-100000, -100000 + i * 5000, 100000, 100000], -3700 + i * 500, -3200 + i * 500);
        solid(m, 'river', [-300000, 30000, 300000, 50000], -6000, -5000);
      },
    };
    for (const typed of [true, false])
      // Walls that start on the floor, and walls that run down past its edge onto the ground.
      for (const foot of [0, -200])
        for (const [name, add] of Object.entries(grounds)) {
          const note = `${name}, typed ${typed}, foot ${foot}`;
          const m = house(typed, foot);
          const south = m.sectionLines[addFourElevations(m, ids)[2]];
          const stored = sectionCropOf(south);
          add(m);
          const porch = name.includes('porch');
          const box = buildingPlanBox({ ...m })!;
          expect(box.maxX, note).toBeLessThan(porch ? 14200 : 12200);
          expect(box.minX, note).toBeGreaterThan(-200);
          if (porch) expect(buildSectionScene({ ...m }, south).crop!.h![1], note).toBeLessThan(20000);
          else expect(buildSectionScene({ ...m }, south).crop, note).toEqual(stored);
        }
  });

  it('keeps a large floor slab as the building while little stands on it', () => {
    const { m, south } = withElevations();
    for (const id of ['wall-1', 'wall-2', 'wall-3']) delete m.walls[id];
    m.walls['wall-0'] = { ...m.walls['wall-0'], baseline: [[0, 0], [1000, 0]] };
    pond(m, 45000, { baseOffset: -60 }, -1000);
    expect(buildSectionScene({ ...m }, m.sectionLines[south]).crop!.h![1]).toBeGreaterThan(45000);
    expect(buildingPlanBox({ ...m })!.maxX).toBeCloseTo(45000, 3);
  });

  it('keeps an untyped floor slab under the first part of the building, on any layer but a site one', () => {
    const { m, south } = withElevations();
    const line = m.sectionLines[south];
    solid(m, 'slab', [-500, -500, 119500, 59500], -200, 0);
    expect(buildSectionScene({ ...m }, line).crop!.h![1]).toBeGreaterThan(119500);
    expect(buildingPlanBox({ ...m })!.maxX).toBeCloseTo(119500, 3);
    // The house on its own floor, with a lawn round it: the lawn carries nothing.
    solid(m, 'slab', [-500, -500, 6500, 4500], -200, 0);
    solid(m, 'lawn', [-60000, -30000, 60000, 30000], -100, 0);
    expect(buildingPlanBox({ ...m })!.maxX).toBeCloseTo(6500, 3);
  });

  it('takes no furniture and no footing for a floor: the slab under the walls stays in the frame', () => {
    const framed = (slab: number, build: (m: SceneModel) => void): number => {
      const m = emptyModel();
      build(m);
      solid(m, 'slab', [-500, -500, slab, slab], -200, 0);
      return buildingPlanBox({ ...m })!.maxX;
    };
    const walls = (m: SceneModel, w: number, d: number): void =>
      ([[0, 0], [w, 0], [w, d], [0, d]] as Vec2[]).forEach((p, i, all) => wall(m, `w${i}`, p, all[(i + 1) % 4]));
    const cases: Record<string, [number, (m: SceneModel) => void]> = {
      'a bench and a table in opposite corners': [64500, (m) => {
        walls(m, 12000, 9000);
        solid(m, 'bench', [200, 200, 2600, 800], 0, 900);
        solid(m, 'table', [10000, 7800, 11800, 8800], 0, 750);
      }],
      'a bench and a bed in the first room': [24500, (m) => {
        walls(m, 4000, 3000);
        solid(m, 'bench', [200, 200, 1400, 800], 0, 900);
        solid(m, 'bed', [1800, 900, 3800, 2800], 0, 450);
      }],
      'strip footings': [64500, (m) => {
        walls(m, 12000, 9000);
        solid(m, 's', [-300, -300, 12300, 300], -600, -200);
        solid(m, 'n', [-300, 8700, 12300, 9300], -600, -200);
        solid(m, 'w', [-300, -300, 300, 9300], -600, -200);
        solid(m, 'e', [11700, -300, 12300, 9300], -600, -200);
      }],
    };
    for (const [name, [slab, build]] of Object.entries(cases)) expect(framed(slab, build), name).toBeCloseTo(slab, 3);
  });

  it('sets new elevations out around the building, not its fence, pool or imported surroundings', () => {
    const lines = (change: (m: SceneModel) => void): unknown => {
      const m = emptyModel();
      room(m);
      change(m);
      return addFourElevations(m, ids).map((id) => {
        const { a, b, depth, groundAt } = m.sectionLines[id];
        return { a, b, depth, groundAt };
      });
    };
    const plain = lines(() => {});
    expect(lines((m) => [[-15000, -12000], [30000, -12000], [30000, 40000], [-15000, 40000]].forEach((p, i, all) => wall(m, `f${i}`, p as Vec2, all[(i + 1) % 4] as Vec2, { siteKind: 'fence' })))).toEqual(plain);
    expect(
      lines((m) => {
        pond(m, 20000);
        const g = createGroup(m, ['pond'], 'Pool')!;
        m.groups[g] = { ...m.groups[g], category: 'landscape' };
      }),
    ).toEqual(plain);
  });

  it('measures a river by the widest building, not by the neighbours together', () => {
    const m = emptyModel();
    room(m);
    solid(m, 'left', [-60000, 0, -40000, 15000], 0, 9000);
    solid(m, 'right', [55000, 0, 75000, 15000], 0, 9000);
    const without = buildingPlanBox({ ...m })!;
    solid(m, 'river', [-300000, 30000, 300000, 50000], -3000, -1000);
    expect(buildingPlanBox({ ...m })).toEqual(without);
    const south = m.sectionLines[addFourElevations(m, ids)[2]];
    expect(buildSectionScene({ ...m }, south).crop).toEqual(sectionCropOf(south));
  });

  it('leaves out steps of contours that rise over the floor but not over the roof, on any layer', () => {
    const { m, south } = withElevations();
    const line = m.sectionLines[south];
    for (const id of Object.keys(m.walls)) m.walls[id] = { ...m.walls[id], height: 6000 };
    for (let i = 0; i < 7; i++) solid(m, `step${i}`, [-100000, -20000 + i * 5000, 100000, 100000], -4000 + i * 1000, -3000 + i * 1000);
    expect(buildSectionScene({ ...m }, line).crop).toEqual(sectionCropOf(line));
  });

  it('keeps the stored frame when only site things are left', () => {
    const { m, south } = withElevations();
    const line = m.sectionLines[south];
    const stored = sectionCropOf(line);
    m.layers.site = { ...Object.values(m.layers)[0], id: 'site', name: 'Site' };
    m.walls = {};
    wall(m, 'edge', [0, 2000], [8000, 2000], { siteKind: 'retaining' });
    for (const layerId of ['site', undefined]) {
      pond(m, 500000, layerId ? { layerId } : {});
      expect(buildSectionScene({ ...m }, line).crop, String(layerId)).toEqual(stored);
      expect(buildingPlanBox({ ...m })!.maxX, String(layerId)).toBeLessThan(10000);
    }
    // A small pond beside the wall is no building either; alone in the model it is what there is to frame.
    pond(m, 20000, { layerId: 'site' });
    expect(buildSectionScene({ ...m }, line).crop).toEqual(stored);
    m.walls = {};
    expect(buildSectionScene({ ...m }, line).crop!.h![1]).toBeGreaterThan(20000);
    // A house on the site layer is the building, whatever else is drawn.
    wall(m, 'edge', [0, 2000], [8000, 2000], { siteKind: 'retaining' });
    wall(m, 'house', [0, 3000], [25000, 3000], { layerId: 'site' });
    expect(buildSectionScene({ ...m }, line).crop!.h![1]).toBeGreaterThan(25000);
  });

  it('knows a site layer by its name', () => {
    for (const name of ['Site', 'L-SITE', 'Site - River', 'Site river', 'Site 1', 'Site (existing)', 'Existing landscape', 'Site works', 'TERRAIN', 'L-Site-Paving', 'Site contours', 'Site model', 'Site context', 'Site - Context', 'Site surface', 'Site - River bed', 'Site - Hardscape', 'Topo', '01 Site', 'Siteworks', 'Topographic survey', 'Topographical', 'Landscaped areas', 'Site - Block paving', 'Site blockpaving']) expect(isSiteLayerName(name), name).toBe(true);
    for (const name of ['Site office', 'Off-site', 'On-site', 'Site - House', 'Site.Building', 'Site sheds', 'Site - Block A', 'Site blocks', 'Sites', 'Topology', 'Building (site)', 'Structure', 'Context', 'Website', 'Water', '', undefined]) expect(isSiteLayerName(name), String(name)).toBe(false);
  });

  it('brings the grid lines of the new wing in', () => {
    const { m, south } = withElevations();
    const view = m.views[m.sectionLines[south].viewId];
    m.annotations.g = { id: 'g', kind: 'siteMark', mark: 'grid', points: [[9000, -1000], [9000, 5000]], label: 'D' };
    expect(sectionGridCrossings({ ...m }, view)).toEqual([]);
    wall(m, 'wing', [6000, 2000], [9000, 2000]);
    expect(sectionGridCrossings({ ...m }, view).map((c) => c.label)).toEqual(['D']);
  });

  it('keeps interior elevations and plain sections as they were', () => {
    const { m } = withElevations();
    const ie = m.sectionLines[addInteriorElevation(m, [3000, 1000], [3000, 3000], 'level-0', ids)!];
    const before = buildSectionScene({ ...m }, ie);
    wall(m, 'wing', [6000, 3500], [9000, 3500]);
    expect(buildSectionScene({ ...m }, ie).crop).toEqual(before.crop);
    expect(solidsOf(buildSectionScene({ ...m }, ie))).not.toContain('wing');
    expect(buildSectionScene({ ...m }, { id: 's', name: 'S', a: [0, 2000], b: [6000, 2000], side: 1, viewId: 'v' }).crop).toBeUndefined();
  });

  it('a migrated legacy elevation loses nothing across and follows too', () => {
    const m = emptyModel();
    room(m);
    m.views.vS = { id: 'vS', name: 'South', kind: 'elevation', scale: 100, elevationAxis: 'x', groundAt: 0 };
    migrateLegacyElevations(m);
    const line = m.sectionLines[m.views.vS.sectionLineId!];
    const before = solidsOf(buildSectionScene({ ...m }, line));
    wall(m, 'wing', [8000, 2000], [12000, 2000]);
    const after = buildSectionScene({ ...m }, line);
    expect(solidsOf(after)).toEqual(expect.arrayContaining([...before, 'wing']));
    // A building that shrank keeps the stored width.
    const { wing: _gone, ...rest } = m.walls;
    m.walls = rest;
    expect(buildSectionScene({ ...m }, line).crop).toEqual(sectionCropOf(line));
  });
});
