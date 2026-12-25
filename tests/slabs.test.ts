/**
 * Slabs (v89, gap G08): slab types set the thickness and split a section cut
 * into one fill per layer (on screen and in print), stairs cut stairwells when
 * asked, and the edge offset moves the stored outline.
 */
import { describe, expect, it } from 'vitest';
import {
  buildExtrusionMesh,
  buildSectionScene,
  createPolygonProfile,
  createStair,
  emptyModel,
  extrusionAreaMm2,
  extrusionRegion,
  gfaScheduleRows,
  insertSlabDemo,
  signedPolygonArea,
  tagText,
  totalGfaM2,
  makeId,
  normalizeSlabTypes,
  offsetSlabOutline,
  profileRing,
  resolveHeight,
  serializeModel,
  deserializeModel,
  sheetToSvg,
  sheetsToPdf,
  slabLayerBands,
  stairwellRings,
  syncSlabHeights,
  SCHEMA_VERSION,
  type Id,
  type SceneModel,
  type SectionLine,
} from '../src/core/index';
import { gatherSectionJobs } from '../src/core/view/sectionScene';
import { planCutJobs } from '../src/core/view/planCutJobs';

const RED = '#ff0000';
const GREEN = '#00ff00';
const BLUE = '#0000ff';

/** A 4 x 3 m slab on the ground storey with a three-layer type (20 / 200 / 30). */
const typedSlab = (): { m: SceneModel; exId: Id; typeId: Id } => {
  const m = emptyModel();
  m.materials.r = { id: 'r', name: 'R', color: RED, roughness: 1, metalness: 0 };
  m.materials.g = { id: 'g', name: 'G', color: GREEN, roughness: 1, metalness: 0 };
  m.materials.b = { id: 'b', name: 'B', color: BLUE, roughness: 1, metalness: 0 };
  const typeId = 'st1';
  m.slabTypes = {
    [typeId]: {
      id: typeId,
      name: 'Floor',
      layers: [
        { name: 'Finish', materialId: 'r', thickness: 20 },
        { name: 'Structure', materialId: 'g', thickness: 200 },
        { name: 'Ceiling', materialId: 'b', thickness: 30 },
      ],
    },
  };
  const exId = 'slab1';
  m.extrusions[exId] = {
    id: exId,
    name: 'Slab 1',
    type: 'extrudeRegion',
    outerProfileId: createPolygonProfile(m, [[0, 0], [4000, 0], [4000, 3000], [0, 3000]], 'Slab 1'),
    holeProfileIds: [],
    height: 999,
    slabTypeId: typeId,
  };
  syncSlabHeights(m);
  return { m, exId, typeId };
};

const zRange = (positions: Float32Array): [number, number] => {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 2; i < positions.length; i += 3) {
    lo = Math.min(lo, positions[i]);
    hi = Math.max(hi, positions[i]);
  }
  return [lo, hi];
};

const LINE: SectionLine = { id: 's1', name: 'S-01', a: [-1000, 1500], b: [5000, 1500], side: 1, viewId: 'v1' };

describe('slab build-up thickness', () => {
  it('a typed slab is as thick as its layers', () => {
    const { m, exId } = typedSlab();
    expect(m.extrusions[exId].height).toBe(250);
    expect(resolveHeight(m, m.extrusions[exId])).toBe(250);
    expect(zRange(buildExtrusionMesh(m, m.extrusions[exId])!.positions)).toEqual([0, 250]);
  });

  it('the type wins over a stale stored height, and a base offset shifts the bands', () => {
    const { m, exId } = typedSlab();
    m.extrusions[exId].height = 5;
    m.extrusions[exId].baseOffset = -250;
    expect(resolveHeight(m, m.extrusions[exId])).toBe(250);
    const bands = slabLayerBands(m, m.extrusions[exId])!;
    expect(bands.map((b) => [b.z0, b.z1])).toEqual([
      [-20, 0],
      [-220, -20],
      [-250, -220],
    ]);
  });

  it('a missing type is dropped and the slab keeps its height', () => {
    const { m, exId } = typedSlab();
    delete m.slabTypes!.st1;
    syncSlabHeights(m);
    expect(m.extrusions[exId].slabTypeId).toBeUndefined();
    expect(m.extrusions[exId].height).toBe(250);
  });

  it('unreadable layers are dropped on load; a type with none left is dropped', () => {
    const t = normalizeSlabTypes({
      a: { name: 'A', layers: [{ name: 'x', thickness: 100 }, { name: 'bad', thickness: -3 }, { thickness: 'no' }] },
      b: { name: 'B', layers: [] },
    });
    expect(Object.keys(t)).toEqual(['a']);
    expect(t.a.layers).toEqual([{ name: 'x', thickness: 100 }]);
  });

  it('round-trips through a save and re-syncs the thickness', () => {
    const { m, exId } = typedSlab();
    m.extrusions[exId].height = 1;
    const back = deserializeModel(serializeModel(m));
    expect(back.version).toBe(SCHEMA_VERSION);
    expect(back.slabTypes?.st1.layers.map((l) => l.thickness)).toEqual([20, 200, 30]);
    expect(back.extrusions[exId].slabTypeId).toBe('st1');
    expect(back.extrusions[exId].height).toBe(250);
    // A file without slab types gains no key.
    expect('slabTypes' in deserializeModel(serializeModel(emptyModel()))).toBe(false);
  });
});

describe('section fills per layer', () => {
  it('one section job per layer, each in its layer colour', () => {
    const { m, exId } = typedSlab();
    const jobs = gatherSectionJobs(m).filter((j) => j.solidId.split('#')[0] === exId);
    expect(jobs.map((j) => j.solidId)).toEqual([`${exId}#0`, `${exId}#1`, `${exId}#2`]);
    expect(jobs.map((j) => j.color)).toEqual([RED, GREEN, BLUE]);
    // The plan cut keeps one body under the plain id.
    expect(gatherSectionJobs(m, {}, { slabLayers: false }).filter((j) => j.solidId.startsWith(exId)).map((j) => j.solidId)).toEqual([exId]);
    expect(planCutJobs(m, {}, 'level-0').some((j) => j.selectId === exId)).toBe(true);
  });

  it('a section through the slab fills each layer band', () => {
    const { m, exId } = typedSlab();
    const cuts = buildSectionScene(m, LINE).cuts.filter((c) => c.solidId.startsWith(exId));
    expect(cuts.map((c) => c.color)).toEqual([RED, GREEN, BLUE]);
    const vRange = (c: (typeof cuts)[number]) => {
      const vs = c.regions.flatMap((r) => r.outer.map((p) => p[1]));
      return [Math.min(...vs), Math.max(...vs)].map((v) => Math.round(v) + 0);
    };
    expect(cuts.map(vRange)).toEqual([
      [230, 250],
      [30, 230],
      [0, 30],
    ]);
  });

  it('an untyped slab stays one job', () => {
    const { m, exId } = typedSlab();
    delete m.extrusions[exId].slabTypeId;
    expect(gatherSectionJobs(m).filter((j) => j.solidId.startsWith(exId)).map((j) => j.solidId)).toEqual([exId]);
  });

  const sheetModel = () => {
    const { m } = typedSlab();
    const viewId = makeId('view');
    const lineId = makeId('secline');
    m.sectionLines[lineId] = { ...LINE, id: lineId, viewId };
    m.views[viewId] = { id: viewId, name: 'S-01', kind: 'section', scale: 20, sectionLineId: lineId };
    const sheetId = makeId('sheet');
    m.sheets[sheetId] = {
      id: sheetId,
      name: 'A-301',
      size: 'A1',
      viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 500, h: 350 } } },
    };
    return { m, sheetId };
  };

  it('prints every layer fill in SVG', () => {
    const { m, sheetId } = sheetModel();
    const svg = sheetToSvg(m, sheetId);
    for (const c of [RED, GREEN, BLUE]) expect(svg).toContain(`fill="${c}" fill-rule="evenodd"`);
  });

  it('prints every layer fill in PDF', () => {
    const { m, sheetId } = sheetModel();
    const text = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    for (const rgb of ['1.000 0.000 0.000 rg', '0.000 1.000 0.000 rg', '0.000 0.000 1.000 rg']) expect(text).toContain(rgb);
  });
});

describe('stairwells', () => {
  const demo = () => {
    const m = emptyModel();
    const ids = insertSlabDemo(m);
    return { m, ...ids };
  };

  it('a stair passing through a slab with Stairwells on cuts its footprint', () => {
    const { m, floorId, groundId, stairId } = demo();
    const rings = stairwellRings(m, m.extrusions[floorId], m.extrusions[floorId].height);
    expect(rings).toHaveLength(1);
    // The upper slab's region gains the stairwell as a second hole (the drawn hole is the first).
    const region = extrusionRegion(m, m.extrusions[floorId]);
    expect(region).toHaveLength(1);
    expect(region[0].holes).toHaveLength(2);
    // The floor the stair stands on is never cut, even when the stair asks.
    m.stairs![stairId].cutsSlabs = true;
    expect(stairwellRings(m, m.extrusions[groundId], m.extrusions[groundId].height)).toEqual([]);
  });

  it('nothing is cut until the slab or the stair asks', () => {
    const { m, floorId, stairId } = demo();
    delete m.extrusions[floorId].stairwells;
    expect(extrusionRegion(m, m.extrusions[floorId])[0].holes).toHaveLength(1);
    m.stairs![stairId].cutsSlabs = true;
    expect(extrusionRegion(m, m.extrusions[floorId])[0].holes).toHaveLength(2);
  });

  it('the stairwell leaves the slab out of a section along the flight', () => {
    const { m, floorId, sectionLineId } = demo();
    const cuts = buildSectionScene(m, m.sectionLines[sectionLineId]).cuts.filter((c) => c.solidId.startsWith(floorId));
    expect(cuts).toHaveLength(3); // three layers
    for (const c of cuts) {
      // Two pieces per layer: before the stair foot and past the stair top.
      expect(c.regions).toHaveLength(2);
      for (const r of c.regions) {
        const hs = r.outer.map((p) => p[0]);
        const lo = Math.min(...hs);
        const hi = Math.max(...hs);
        // The flight runs x 2000..6000 (16 goings of 250), h = x + 1000 from the line start; no slab between.
        expect(hi <= 3000 + 1e-3 || lo >= 7000 - 1e-3).toBe(true);
      }
    }
  });

  it('the 3D body loses the stairwell volume', () => {
    const { m, floorId } = demo();
    const ex = m.extrusions[floorId];
    const area = (mesh: { positions: Float32Array; indices: Uint32Array }) => {
      // Top-cap area: triangles whose three vertices sit at the top face.
      const top = zRange(mesh.positions)[1];
      let a = 0;
      for (let i = 0; i < mesh.indices.length; i += 3) {
        const p = [0, 1, 2].map((k) => mesh.indices[i + k] * 3);
        if (!p.every((o) => Math.abs(mesh.positions[o + 2] - top) < 1e-3)) continue;
        const [ax, ay] = [mesh.positions[p[0]], mesh.positions[p[0] + 1]];
        const [bx, by] = [mesh.positions[p[1]], mesh.positions[p[1] + 1]];
        const [cx, cy] = [mesh.positions[p[2]], mesh.positions[p[2] + 1]];
        a += Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2;
      }
      return a;
    };
    const cut = area(buildExtrusionMesh(m, ex)!);
    delete ex.stairwells;
    const whole = area(buildExtrusionMesh(m, ex)!);
    // 8 x 6 m minus the 0.8 x 0.8 m hole; the stairwell is 4 x 1 m.
    expect(whole).toBeCloseTo(48e6 - 0.64e6, -3);
    expect(cut).toBeCloseTo(whole - 4e6, -3);
  });

  it('a stair one storey up does not cut a slab below its foot', () => {
    const { m, floorId } = demo();
    const upper = m.extrusions[floorId].levelId!;
    m.levels.l2 = { id: 'l2', name: 'L2', elevation: 6000 };
    createStair(m, { position: [2000, 4000], rotation: 0, risers: 17, width: 1000, going: 250, levelId: upper });
    // Only the first stair's footprint cuts the first floor.
    expect(stairwellRings(m, m.extrusions[floorId], m.extrusions[floorId].height)).toHaveLength(1);
  });

  it('the area tag and the area schedules leave the stairwell out, as the fill does', () => {
    const { m, floorId, groundId } = demo();
    const ex = m.extrusions[floorId];
    // The region the plan fill draws: 8 x 6 m minus the 0.8 m hole and the 4 x 1 m stairwell.
    const fill = extrusionRegion(m, ex).reduce(
      (a, p) => a + Math.abs(signedPolygonArea(p.outer)) - p.holes.reduce((h, r) => h + Math.abs(signedPolygonArea(r)), 0),
      0,
    );
    expect(fill).toBeCloseTo(43.36e6, -3);
    expect(extrusionAreaMm2(m, floorId)).toBeCloseTo(fill, -3);
    expect(tagText(m, floorId, 'area')).toBe('43.4 m²');
    const row = gfaScheduleRows(m).find((r) => r.label === m.levels[ex.levelId!].name)!;
    expect(row.areaM2).toBeCloseTo(43.36, 2);
    expect(totalGfaM2(m)).toBeCloseTo(43.36 + extrusionAreaMm2(m, groundId) / 1e6, 2);
    // Without stairwells the exact outline-minus-holes area returns.
    delete ex.stairwells;
    expect(extrusionAreaMm2(m, floorId)).toBeCloseTo(47.36e6, -3);
  });

  it("a stair's Stairwell leaves a solid inside its rise uncut (a bench)", () => {
    const { m, floorId, stairId } = demo();
    m.stairs![stairId].cutsSlabs = true;
    delete m.extrusions[floorId].stairwells;
    m.extrusions.bench = {
      id: 'bench',
      name: 'Bench',
      type: 'extrudeRegion',
      outerProfileId: createPolygonProfile(m, [[2500, 1000], [4500, 1000], [4500, 3000], [2500, 3000]], 'Bench'),
      holeProfileIds: [],
      height: 900,
      baseOffset: 500,
    };
    expect(stairwellRings(m, m.extrusions.bench, 900)).toEqual([]);
    expect(extrusionRegion(m, m.extrusions.bench)[0].holes).toHaveLength(0);
    // The floor slab above still opens.
    expect(stairwellRings(m, m.extrusions[floorId], m.extrusions[floorId].height)).toHaveLength(1);
    // A slab that asks for stairwells itself still gets one wherever its underside sits in the rise.
    m.extrusions.bench.stairwells = true;
    expect(stairwellRings(m, m.extrusions.bench, 900)).toHaveLength(1);
  });
});

describe('slab edge offset', () => {
  it('moves the outline out, back, and in; refuses an outline that would turn over', () => {
    const { m, exId } = typedSlab();
    const pid = m.extrusions[exId].outerProfileId;
    const bounds = () => {
      const r = profileRing(m, pid);
      return [Math.min(...r.map((p) => p[0])), Math.min(...r.map((p) => p[1])), Math.max(...r.map((p) => p[0])), Math.max(...r.map((p) => p[1]))].map((v) => Math.round(v) + 0);
    };
    expect(offsetSlabOutline(m, exId, 100)).toBe(true);
    expect(bounds()).toEqual([-100, -100, 4100, 3100]);
    expect(m.extrusions[exId].edgeOffset).toBe(100);
    expect(offsetSlabOutline(m, exId, -50)).toBe(true);
    expect(bounds()).toEqual([50, 50, 3950, 2950]);
    expect(offsetSlabOutline(m, exId, 0)).toBe(true);
    expect(bounds()).toEqual([0, 0, 4000, 3000]);
    expect(m.extrusions[exId].edgeOffset).toBeUndefined();
    expect(offsetSlabOutline(m, exId, -2000)).toBe(false);
    expect(bounds()).toEqual([0, 0, 4000, 3000]);
  });

  it('refuses an outline with arcs', () => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, [[0, 0], [4000, 0], [4000, 3000], [0, 3000]], 'Arc', undefined, [0, 0, 1, 0]);
    m.extrusions.e = { id: 'e', name: 'E', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 200 };
    expect(offsetSlabOutline(m, 'e', 100)).toBe(false);
  });
});
