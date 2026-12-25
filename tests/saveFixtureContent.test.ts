// @vitest-environment jsdom
import './ui/indexedDBStub'; // must load before @state/store
/**
 * What older saves hold after a load (weekly review 2026-11-21, action 1).
 * docRoundTrip.test.ts checks that a second load matches the first; a
 * migration that loses a collection passes that. These check the content:
 * collection counts against the file, every opening on an existing wall at
 * the same place in plan, stair parameters, what each migration makes, and
 * the v104 fixture value by value.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hosted } from './helpers/hostedOpening';
import {
  deserializeProject,
  emptyModel,
  LEVEL_0_ID,
  projectSaveRoot,
  SCHEMA_VERSION,
  serializeProject,
  type Id,
  type LoadedProject,
  type SceneModel,
  type WallOpening,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { assembleFrame, decodeEntries, encodeSaveFrame, readFrame, splitSave } from '@core/persistence/saveParts';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

type RawModel = Record<string, unknown>;
type RawProject = { version: number; spaceOrder: Id[]; models: Record<Id, RawModel> };
const FILE = (v: number) => path.join(__dirname, 'fixtures', `save-v${v}.json`);
const text = (v: number): string => fs.readFileSync(FILE(v), 'utf8');
const raw = (v: number): RawProject => JSON.parse(text(v)) as RawProject;
const load = (v: number): LoadedProject => deserializeProject(text(v))!;
const MODEL = 'space_model';

/** How many entries a table or list holds (null: neither). */
const size = (x: unknown): number | null => (Array.isArray(x) ? x.length : x && typeof x === 'object' ? Object.keys(x).length : null);
/** Every table and list of the file that does not have as many entries after the load: key -> [file, loaded]. */
const countChanges = (file: RawModel, loaded: SceneModel): Record<string, [number, number | null]> => {
  const out: Record<string, [number, number | null]> = {};
  for (const [k, v] of Object.entries(file)) {
    const n = size(v);
    if (n === null || k === 'docSettings' || k === 'renovationStyles') continue;
    const m = size((loaded as unknown as RawModel)[k]);
    if (m !== n) out[k] = [n, m];
  }
  return out;
};

/** Where an opening starts and ends in plan, on the wall segment it names. */
const span = (m: { walls: Record<Id, { baseline: Vec2[] }> }, o0: WallOpening): [Vec2, Vec2] => {
  const o = hosted(o0);
  const b = m.walls[o.wallId].baseline;
  const [p, q] = [b[o.segIndex], b[o.segIndex + 1]];
  const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
  const at = (d: number): Vec2 => [p[0] + ((q[0] - p[0]) * d) / len, p[1] + ((q[1] - p[1]) * d) / len];
  return [at(o.distance), at(o.distance + o.width)];
};
const expectHosted = (m: SceneModel): void => {
  for (const o0 of Object.values(m.openings ?? {})) {
    const o = hosted(o0);
    const w = m.walls[o.wallId];
    expect(w, `the wall of ${o.id}`).toBeDefined();
    expect(w.baseline[o.segIndex + 1], `the run of ${o.id}`).toBeDefined();
    const [a, b] = [w.baseline[o.segIndex], w.baseline[o.segIndex + 1]];
    expect(o.distance).toBeGreaterThanOrEqual(0);
    expect(o.distance + o.width).toBeLessThanOrEqual(Math.hypot(b[0] - a[0], b[1] - a[1]) + 1e-6);
  }
};
/** The openings of the loaded model stand where the file's did, with the same sizes. */
const expectOpeningsKept = (file: RawModel, m: SceneModel): void => {
  const before = file as unknown as SceneModel;
  expect(Object.keys(m.openings!)).toEqual(Object.keys(before.openings!));
  for (const [id, o] of Object.entries(before.openings!)) {
    const { wallId: _w, segIndex: _s, distance: _d, ...rest } = o;
    expect(m.openings![id]).toMatchObject(rest);
    const [a0, b0] = span(before, o);
    const [a1, b1] = span(m, m.openings![id]);
    for (const [p, q] of [[a0, a1], [b0, b1]]) {
      expect(q[0]).toBeCloseTo(p[0], 6);
      expect(q[1]).toBeCloseTo(p[1], 6);
    }
  }
};
/** Every reference a drawing set follows leads somewhere. */
const expectReferences = (p: LoadedProject): void => {
  const m = p.models[MODEL];
  for (const s of Object.values(m.sheets)) {
    if (s.masterId) expect(p.spaces[s.masterId], `the template of ${s.id}`).toBeDefined();
    for (const vp of Object.values(s.viewports)) {
      expect(m.views[vp.viewId], `the view of ${vp.id}`).toBeDefined();
      expect(vp.number).toBeTruthy();
    }
  }
  for (const v of Object.values(m.views)) if (v.sectionLineId) expect(m.sectionLines[v.sectionLineId]?.viewId).toBe(v.id);
  for (const l of Object.values(m.sectionLines)) expect(m.views[l.viewId]?.sectionLineId).toBe(l.id);
  expect([...m.sheetOrder].sort()).toEqual(Object.keys(m.sheets).sort());
};

describe('the v70 save', () => {
  it('keeps every table; only the walls (one per run) and the elevation markers grow', () => {
    const p = load(70);
    expect(countChanges(raw(70).models[MODEL], p.models[MODEL])).toEqual({ walls: [3, 10], sectionLines: [1, 3] });
    expect(countChanges(raw(70).models.space_master_notes, p.models.space_master_notes)).toEqual({});
    expect(p.models[MODEL].version).toBe(SCHEMA_VERSION);
  });

  it('splits each wall into its runs, every one with the values of its wall', () => {
    const file = raw(70).models[MODEL] as unknown as SceneModel;
    const m = load(70).models[MODEL];
    for (const w of Object.values(file.walls)) {
      const runs = Object.values(m.walls).filter((x) => x.chainId === w.id);
      expect(runs.map((x) => x.baseline)).toEqual(w.baseline.slice(1).map((q, i) => [w.baseline[i], q]));
      const { id: _i, name: _n, baseline: _b, ...rest } = w;
      for (const x of runs) expect(x).toMatchObject(rest);
    }
  });

  it('keeps the 8 openings on their walls, in place', () => {
    const m = load(70).models[MODEL];
    expect(Object.keys(m.openings!)).toHaveLength(8);
    expectHosted(m);
    expectOpeningsKept(raw(70).models[MODEL], m);
  });

  it("moves the stair's values into its seed", () => {
    expect(load(70).models[MODEL].stairs).toEqual({
      stair_exhs01_1: {
        id: 'stair_exhs01_1',
        name: 'Stair 1',
        position: [4500, 16000],
        rotation: Math.PI / 2,
        builder: 'basic',
        params: { width: 1000, going: 270, risers: 16 },
      },
    });
  });

  it('turns the flat elevations into section views with their own markers', () => {
    const p = load(70);
    const m = p.models[MODEL];
    expectReferences(p);
    for (const [id, side] of [['view_exhs01_south', 'South Elevation'], ['view_exhs01_east', 'East Elevation']]) {
      expect(m.views[id]).toMatchObject({ name: side, kind: 'section', scale: 100 });
      expect(m.views[id].elevationAxis).toBeUndefined();
      expect(m.sectionLines[m.views[id].sectionLineId!]).toMatchObject({ marker: 'elevation', viewId: id, groundAt: 3527.51015625 });
    }
    // The drawn section is not touched.
    expect(m.sectionLines.section_exhs01_a).toEqual((raw(70).models[MODEL] as unknown as SceneModel).sectionLines.section_exhs01_a);
  });

  it('stamps the numbers the file printed (by position) and keeps the sheets', () => {
    const m = load(70).models[MODEL];
    expect(m.sheetOrder).toEqual(['sheet_exhs01_a101', 'sheet_exhs01_a000']);
    expect(m.sheetOrder.map((id) => m.sheets[id].number)).toEqual(['1', '2']);
    expect(Object.values(m.sheets.sheet_exhs01_a101.viewports).map((vp) => vp.number)).toEqual(['1', '2', '3', '4', '5']);
    expect(m.sheets.sheet_exhs01_a101.titleBlock).toMatchObject({ drawingNo: 'A101', revision: 'B' });
    expect(m.sheets.sheet_exhs01_a000.masterId).toBe('space_master_notes');
  });
});

describe('the v81 save', () => {
  it('keeps every table of every Space; only the elevation markers are new', () => {
    const p = load(81);
    const file = raw(81);
    expect(p.spaceOrder).toEqual(file.spaceOrder);
    for (const id of file.spaceOrder)
      expect(countChanges(file.models[id], p.models[id])).toEqual(id === MODEL ? { sectionLines: [1, 3] } : {});
  });

  it('keeps the walls, the openings and the typed door as stored', () => {
    const file = raw(81).models[MODEL] as unknown as SceneModel;
    const m = load(81).models[MODEL];
    expect(m.walls).toEqual(file.walls);
    expect(m.openings).toEqual(file.openings);
    expectHosted(m);
    expect(Object.keys(m.openingTypes!)).toEqual(Object.keys(file.openingTypes!));
    const door = m.openings!.opening_exhs01_d1;
    expect(m.openingTypes![door.typeId!].def.extrusions).toEqual(file.openingTypes![door.typeId!].def.extrusions);
  });

  it('keeps the stair seed and its heights', () => {
    expect(load(81).models[MODEL].stairs!.stair_exhs01_1).toMatchObject({
      builder: 'basic',
      params: { width: 1000, going: 270, risers: 16 },
      baseOffset: 50,
      topLinked: false,
      height: 2950,
    });
  });

  it("keeps the object Space's variables and placements, and the calculated parameter", () => {
    const p = load(81);
    const file = raw(81).models.space_mwpnp2jp_1 as unknown as SceneModel;
    expect(p.models.space_mwpnp2jp_1.variables).toEqual(file.variables);
    expect(p.models.space_mwpnp2jp_1.memberPlacements).toEqual(file.memberPlacements);
    expect(Object.values(p.models[MODEL].parameters).map((x) => [x.name, x.value])).toEqual([['Slab', 200], ['Slab Twice', 400]]);
    expectReferences(p);
  });
});

describe('the v104 save', () => {
  const m104 = () => load(104).models[MODEL];

  it('is the file a v104 build wrote, under 300 KB', () => {
    // The fixture's own version: fixed, never bumped with SCHEMA_VERSION.
    expect(raw(104).version).toBe(104);
    expect(fs.statSync(FILE(104)).size).toBeLessThan(300_000);
  });

  it('keeps every table of both Spaces', () => {
    const p = load(104);
    const file = raw(104);
    expect(p.spaceOrder).toEqual(['space_model', 'space_template']);
    for (const id of file.spaceOrder) expect(countChanges(file.models[id], p.models[id])).toEqual({});
  });

  it('holds the collections it was made with', () => {
    const counts = {
      levels: 2, walls: 10, openings: 5, stairs: 2, roofs: 1, extrusions: 2, rooms: 2, railings: 1, structuralMembers: 2,
      terrains: 1, views: 5, sectionLines: 2, sheets: 2, annotations: 6, layers: 1, parameters: 1, wallTypes: 1, slabTypes: 1,
      keynotes: 1, viewFolders: 1, sheetGroups: 1, issueSets: 1, profiles: 3, edges: 12,
    };
    const m = m104() as unknown as RawModel;
    expect(Object.fromEntries(Object.keys(counts).map((k) => [k, size(m[k])]))).toEqual(counts);
  });

  it('walls run in every direction, with their own thickness, justification, type and height', () => {
    const m = m104();
    const dir = (id: Id) => m.walls[id].baseline[1].map((v, i) => Math.sign(v - m.walls[id].baseline[0][i]));
    expect(['wall_f1', 'wall_f2', 'wall_f3', 'wall_f4', 'wall_f8'].map(dir)).toEqual([[1, 0], [0, 1], [1, 0], [0, -1], [-1, 0]]);
    expect(m.walls.wall_f5).toMatchObject({ name: 'Partition', thickness: 110, justification: 'left' });
    expect(m.wallTypes![m.walls.wall_f4.wallTypeId!].skins.length).toBeGreaterThan(1);
    expect(m.parameters[m.walls.wall_f2.heightParameterId!]).toMatchObject({ name: 'Wall height', value: 2700 });
    expect(m.walls.wall_f10).toMatchObject({ height: 1200, siteKind: 'fence' });
    expect(Object.values(m.walls).filter((w) => w.levelId === 'level_upper')).toHaveLength(4);
  });

  it('doors and windows stand on their walls, in place', () => {
    const m = m104();
    expectHosted(m);
    expectOpeningsKept(raw(104).models[MODEL], m);
    expect(Object.values(m.openings!).map((o) => [o.kind, m.walls[hosted(o).wallId].name, o.width, o.sillHeight, o.headHeight])).toEqual([
      ['door', 'Wall S', 920, undefined, 2040],
      ['window', 'Wall N', 1800, 900, 2100],
      ['window', 'Wall W', 1200, 600, 2100],
      ['door', 'Partition', 820, undefined, 2040],
      ['window', 'Upper S', 2400, 900, 2100],
    ]);
    expect(m.openings!.opening_f1).toMatchObject({ flipHinge: true, remarks: 'Solid core' });
  });

  it('stairs keep their parameters, the picked riser count and the counted one', () => {
    const m = m104();
    expect(m.stairs!.stair_f1).toMatchObject({ builder: 'basic', position: [6500, 1000], rotation: Math.PI / 2, levelId: LEVEL_0_ID });
    expect(m.stairs!.stair_f1.params).toMatchObject({ width: 1000, going: 250, risers: 17, risersAuto: false, waist: 150 });
    expect(m.stairs!.stair_f2).toMatchObject({ name: 'Entry steps', baseOffset: -540, topLinked: false, height: 540 });
    expect(m.stairs!.stair_f2.params).toMatchObject({ width: 1200, going: 280, risers: 3, risersAuto: true });
    expect(m.railings!.railing_f1.host).toEqual({ kind: 'stair', stairId: 'stair_f1', side: 'left' });
  });

  it('roof, slabs, rooms and structure', () => {
    const m = m104();
    expect(m.roofs!.roof_f1).toMatchObject({
      levelId: 'level_upper', baseOffset: 2700, overhang: 600, vergeOverhang: 300, thickness: 200,
      edges: [{}, { gable: true }, {}, { gable: true }], gutter: { profile: 'quad', size: 115 },
    });
    expect(m.roofs!.roof_f1.pitch).toBeCloseTo((22 * Math.PI) / 180, 9);
    const [ground, floor] = Object.values(m.extrusions);
    expect(ground).toMatchObject({ name: 'Ground slab', height: 300, baseOffset: -300, areaClass: 'living' });
    expect(floor).toMatchObject({ name: 'First floor slab', height: 213, slabTypeId: 'slabtype_f1', stairwells: true });
    for (const e of [ground, floor]) for (const pid of [e.outerProfileId, ...e.holeProfileIds]) for (const eid of m.profiles[pid].edgeIds) expect(m.edges[eid]).toBeDefined();
    expect(floor.holeProfileIds).toHaveLength(1);
    expect(Object.values(m.rooms!).map((r) => [r.number, r.name, r.finishes?.floor, r.boundary.length])).toEqual([
      ['1', 'Living', 'Timber', 4],
      ['2', 'Study', 'Timber', 4],
    ]);
    expect(Object.values(m.structuralMembers!).map((x) => x.kind)).toEqual(['beam', 'column']);
  });

  it('section, elevation, dimensions, tags and sheets with their placed views', () => {
    const p = load(104);
    const m = p.models[MODEL];
    expectReferences(p);
    expect(m.views.view_f4).toMatchObject({ name: 'Section A', kind: 'section', scale: 50 });
    expect(m.sectionLines.section_f2).toMatchObject({ marker: 'elevation', groundAt: 0, side: 1 });
    expect(m.views.view_f3).toMatchObject({ roofPlan: true });
    expect(m.views.view_f1.hiddenLayers).toEqual(['layer_f1']);
    const dims = Object.values(m.annotations).filter((a) => a.kind === 'dimension');
    expect(dims.map((d) => [d.a, d.b, d.offset])).toEqual([
      [{ point: [0, 0] }, { point: [10_000, 0] }, -1200],
      [{ point: [10_000, 0] }, { point: [10_000, 8000] }, -1200],
      [{ point: [0, 0] }, { point: [0, 3000] }, 800],
    ]);
    expect(dims[2].hostViewId).toBe('view_f4');
    expect(Object.values(m.annotations).find((a) => a.kind === 'elementTag')).toMatchObject({ target: { kind: 'room', id: 'room_f1' } });
    expect(m.tagTemplates).toEqual({ room: '<Room Number> <Room Name>' });
    expect(m.sheetOrder.map((id) => [m.sheets[id].number, m.sheets[id].name, Object.values(m.sheets[id].viewports).map((vp) => m.views[vp.viewId].name)])).toEqual([
      ['A2', 'Section and elevation', ['Section A', 'South elevation']],
      ['A1', 'Floor plans', ['Ground floor plan', 'First floor plan']],
    ]);
    expect(m.issueSets.issueset_f1.documents[0].entries).toEqual([{ kind: 'group', groupId: 'group_f1' }]);
    expect(m.docSettings).toMatchObject({ trueNorth: 12, defaultTemplateId: 'space_template' });
  });

  it('opens and saves through the app and the parts format with the same content', async () => {
    const s = () => useStore.getState();
    s().loadJson(text(104));
    const saved = s().exportSaveObject();
    const viaParts = assembleFrame(await decodeEntries(readFrame(await encodeSaveFrame(await splitSave(saved))), true));
    expect(JSON.stringify(viaParts)).toBe(JSON.stringify(saved));
    const out = deserializeProject(JSON.stringify(viaParts))!;
    expect(out.models).toEqual(load(104).models);
    expect(countChanges(raw(104).models[MODEL], out.models[MODEL])).toEqual({});
  });
});

describe('the newest fixture', () => {
  it('covers the tables a new model has, or says which it leaves to modelRoundTrip.test.ts', () => {
    const m = load(104).models[MODEL] as unknown as RawModel;
    const empty = Object.keys(emptyModel()).filter((k) => size(m[k]) === 0);
    expect(empty.sort()).toEqual([
      'componentDefs', 'filledRegions', 'filletLinks', 'freeforms', 'glues', 'groups', 'importedModelDefs', 'importedModels', 'lamps', 'layerPresets',
      'links', 'lofts', 'planRegions', 'plantingAreas', 'plants', 'references', 'revolves', 'solidOps', 'styles3d', 'sweeps', 'textures', 'viewPresets',
    ]);
  });

  it('is what the current build saves, while the schema is still 104', () => {
    if ((SCHEMA_VERSION as number) !== 104) return; // a later build migrates it; the checks above still hold
    const p = load(104);
    expect(JSON.parse(serializeProject(p))).toEqual(JSON.parse(text(104)));
    expect(projectSaveRoot(p).version).toBe(104);
  });
});
