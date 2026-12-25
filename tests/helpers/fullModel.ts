/**
 * A model with content in every top-level key, for modelRoundTrip.test.ts: the
 * v104 fixture house plus a valid record for each key it leaves empty or on
 * its default. `Required<SceneModel>` makes a new optional key fail the
 * typecheck here; the test finds every other key without a sample.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  createFilledRegion,
  createGroup,
  createLoft,
  createPolygonProfile,
  createRevolve,
  createSolidOp,
  createSweep,
  deserializeProject,
  emptyModel,
  withIdSource,
  LEVEL_0_ID,
  type Id,
  type Parameter,
  type SceneModel,
} from '@core/index';
import { importedContentRev } from '@core/mesh/imported';
import { setMaterialTexture } from '@core/textures';
import { drawingCenter } from '@core/layout/drawingPlacement';
import type { Vec2 } from '@core/geometry/vec2';

const must = <T>(v: T | null | undefined, what: string): T => {
  if (v === null || v === undefined) throw new Error(`full model: ${what}`);
  return v;
};
const square = (x: number, y: number, s = 500): Vec2[] => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];

const build = (): Required<SceneModel> => {
  const file = path.join(__dirname, '..', 'fixtures', 'save-v104.json');
  const m = must(deserializeProject(fs.readFileSync(file, 'utf8')), 'not a project').models.space_model;
  const X = 40_000; // clear of the house

  // Solids the fixture has none of.
  const profile = (x: number, name: string) => createPolygonProfile(m, square(x, 0), name);
  createRevolve(m, [{ profileId: profile(X, 'Revolve section') }]);
  createSweep(m, profile(X + 2000, 'Sweep section'), profile(X + 4000, 'Sweep rail'));
  createLoft(m, [profile(X + 6000, 'Loft bottom'), profile(X + 6100, 'Loft top')]);
  createFilledRegion(m, square(X + 8000, 0), 'Paving');
  const box = (id: Id, x: number) => {
    m.extrusions[id] = { id, name: id, type: 'extrudeRegion', outerProfileId: profile(x, id), holeProfileIds: [], height: 900 };
    return id;
  };
  must(createSolidOp(m, 'subtract', box('box_a', X + 10_000), [box('box_b', X + 10_200)]), 'the solid operation was refused');
  createGroup(m, [box('box_c', X + 12_000)], 'Bench');

  // Links and glue. Frozen links and a satisfied glue: a solve leaves them as they are.
  const edges = (id: Id) => m.profiles[id].edgeIds;
  const e1 = edges(profile(X + 14_000, 'Link reference'));
  const e2 = edges(profile(X + 16_000, 'Link dependent'));
  m.links.link_full = { id: 'link_full', type: 'parallelOffset', referenceEdgeId: e1[0], dependentEdgeId: e2[0], distance: 100, side: 'left', frozen: true };
  m.filletLinks.fillet_full = { id: 'fillet_full', type: 'fillet', arcEdgeId: e2[1], edge1Id: e2[0], end1: 'end', edge2Id: e2[2], end2: 'start', radius: 50, frozen: true };
  m.glues.glue_full = { id: 'glue_full', type: 'point', a: { kind: 'vertex', edgeId: e1[0], field: 'start' }, b: { kind: 'vertex', edgeId: e2[0], field: 'start' }, offset: [2000, 0] };
  m.variables = { var_full: { id: 'var_full', name: 'Depth', value: 300, unit: 'mm', bindings: [] } };
  m.memberPlacements = { box_c: { memberId: 'box_c', x: 0, y: 0 } };
  m.referencePlanes = { plane_full: { id: 'plane_full', name: 'Head', normal: 'z', offset: 2100 } };
  m.memberArrays = { box_c: { memberId: 'box_c', axis: 'x', count: 3, spacing: 700 } };
  m.parameters.param_full = { id: 'param_full', name: 'Sill', value: 900, unit: 'mm', originSpaceId: 'space_model' } satisfies Parameter;

  // Imported model and reference.
  const parts = [{ mesh: { positions: 'AAAAAAAAAAAAAAAA', indices: 'AAAAAAAAAAAAAAAA' } }];
  m.importedModelDefs.imdef_full = { id: 'imdef_full', fileName: 'tree.glb', format: 'glb', parts, rev: importedContentRev(parts) };
  m.importedModels.im_full = { id: 'im_full', name: 'Tree', defId: 'imdef_full', position: [X, 5000], rotation: 0 };
  m.references.ref_full = { id: 'ref_full', name: 'Survey', kind: 'pdf', fileName: 'survey.pdf', placement: { x: 0, y: 0, scale: 1, rotation: 0 } };

  // A material texture (long enough for the saver to lift its bytes out as a binary part).
  m.materials.mat_full = { id: 'mat_full', name: 'Brick', color: '#a0522d', roughness: 0.9, metalness: 0 };
  setMaterialTexture(m, 'mat_full', { name: 'brick.jpg', image: { mime: 'image/jpeg', data: 'QUJD'.repeat(400) }, px: [64, 32] });

  // Opening type snapshot, plan region.
  m.openingTypes = { space_gone: { id: 'space_gone', name: 'Door 920', kind: 'door', rev: 'r1', def: { ...emptyModel(), openingTypes: undefined } as SceneModel } };
  delete m.openingTypes.space_gone.def.openingTypes;
  m.planRegions = { region_full: { id: 'region_full', levelId: 'level-0', outline: square(0, 0, 2000), cutHeight: 1800, name: 'High sill' } };

  // Documentation.
  m.viewPresets.vp_full = { id: 'vp_full', name: 'Working', settings: { scale: 50 } };
  m.layerPresets.lp_full = { id: 'lp_full', name: 'All but structure', states: { layer_f1: 'hidden' }, otherLayers: 'visible' };
  m.styles3d.s3_full = { id: 's3_full', name: 'White', edges: true, smoothAngle: 30 };

  // Resource tables every model is seeded with: one record of the project's own.
  m.pens.pen_full = { ...Object.values(m.pens)[0], id: 'pen_full', name: 'Own pen' };
  m.lineTypes.lt_full = { ...Object.values(m.lineTypes)[0], id: 'lt_full', name: 'Own line type' };
  m.fills.fill_full = { ...Object.values(m.fills)[0], id: 'fill_full', name: 'Own fill' };
  m.hatchPatterns.hp_full = { ...Object.values(m.hatchPatterns)[0], id: 'hp_full', name: 'Own hatch' };
  m.projectInfo.info_full = { id: 'info_full', name: 'Lot', value: '1' };
  m.textStyles.ts_full = { ...Object.values(m.textStyles)[0], id: 'ts_full', name: 'Own text' };
  m.dimStyles.ds_full = { ...Object.values(m.dimStyles)[0], id: 'ds_full', name: 'Own dimension' };
  m.stairStyles.ss_full = { ...Object.values(m.stairStyles)[0], id: 'ss_full', name: 'Own stair' };
  m.sectionProfiles.sp_full = { ...Object.values(m.sectionProfiles)[0], id: 'sp_full', name: 'Own profile' };
  m.renovationFilters.rf_full = { ...Object.values(m.renovationFilters)[0], id: 'rf_full', name: 'Own filter' };
  m.renovationStyles = { ...m.renovationStyles, demolition: { color: '#123456' } };

  // A 3D view printed as a picture (v129), and every drawing with its centre point: an edit has nothing to add.
  m.views.v3_full = { id: 'v3_full', name: 'From the garden', kind: '3d', scale: 100, camera3d: { position: [-9000, -9000, 6000], target: [0, 0, 0] } };
  m.pictures = { pic_full: { id: 'pic_full', image: { mime: 'image/jpeg', data: 'QUJD'.repeat(400), width: 300, height: 200 }, of: 'abc' } };
  m.sheets.sheet_full = { id: 'sheet_full', name: 'Pictures', number: '9', size: 'A3', viewports: { vp_pic: { id: 'vp_pic', viewId: 'v3_full', sheetRect: { x: 20, y: 60, w: 150, h: 100 }, number: '1', picture: { id: 'pic_full' } } } };
  m.sheetOrder = [...m.sheetOrder, 'sheet_full'];
  for (const s of Object.values(m.sheets))
    for (const vp of Object.values(s.viewports)) {
      const center = m.views[vp.viewId] && drawingCenter(m, m.views[vp.viewId], vp);
      if (center) vp.center = center;
    }

  return {
    ...m,
    variables: m.variables,
    memberPlacements: m.memberPlacements,
    referencePlanes: m.referencePlanes,
    memberArrays: m.memberArrays,
    openings: must(m.openings, 'openings'),
    openingTypes: m.openingTypes,
    stairs: must(m.stairs, 'stairs'),
    roofs: must(m.roofs, 'roofs'),
    rooms: must(m.rooms, 'rooms'),
    planRegions: m.planRegions,
    pictures: must(m.pictures, 'pictures'),
    wallTypes: must(m.wallTypes, 'wallTypes'),
    structuralMembers: must(m.structuralMembers, 'structuralMembers'),
    railings: must(m.railings, 'railings'),
    // A free form (v119): a closed 1 m box standing clear of the house.
    freeforms: {
      ff_full: {
        id: 'ff_full',
        name: 'Plinth',
        levelId: LEVEL_0_ID,
        vertices: [
          [X + 30_000, 0, 0], [X + 31_000, 0, 0], [X + 31_000, 1000, 0], [X + 30_000, 1000, 0],
          [X + 30_000, 0, 1000], [X + 31_000, 0, 1000], [X + 31_000, 1000, 1000], [X + 30_000, 1000, 1000],
        ],
        faces: [
          { loop: [3, 2, 1, 0] }, { loop: [4, 5, 6, 7] }, { loop: [0, 1, 5, 4] },
          { loop: [1, 2, 6, 5] }, { loop: [2, 3, 7, 6] }, { loop: [3, 0, 4, 7] },
        ],
      },
    },
    // Plants and a planting area (v124), clear of the house.
    plants: {
      plant_full: {
        id: 'plant_full', name: 'Maple by the gate', mark: 'T3', speciesId: 'acer-saccharum', form: 'tree', position: [X + 34_000, 2000],
        ground: 'drape', baseOffset: 100, height: 12_000, spread: 8000, trunkDiameter: 350, rotation: 0.4, lean: { angle: 0.1, direction: 1 },
        seed: 1234, tint: 0.2, renovation: 'proposed', levelId: LEVEL_0_ID,
      },
    },
    plantingAreas: {
      pa_full: {
        id: 'pa_full', name: 'Meadow', kind: 'meadow', boundary: square(X + 40_000, 0, 6000), holes: [[[X + 42_000, 2000], [X + 42_000, 3000], [X + 43_000, 3000], [X + 43_000, 2000]]],
        mix: [{ speciesId: 'panicum-virgatum', weight: 2, height: [900, 1400], clump: 0.5 }], density: 1.5, cover: 0.8, height: [300, 600],
        flowers: 0.2, seedHeads: 0.3, dryness: 0.1, mow: { width: 500, angle: 0, strength: 0.5 }, edgeSoftness: 400, seed: 7, ground: 'grass', levelId: LEVEL_0_ID,
      },
    },
    lamps: {
      lamp_full: {
        id: 'lamp_full', name: 'Over the table', mark: 'L1', kind: 'spot', position: [X + 2000, 2000], height: 2400, output: 900, temperature: 3000,
        angle: 0.8, tilt: 0.4, length: 900, rotation: 0.3, off: true, renovation: 'proposed', levelId: LEVEL_0_ID,
      },
    },
    slabTypes: must(m.slabTypes, 'slabTypes'),
    keynotes: must(m.keynotes, 'keynotes'),
    tagTemplates: must(m.tagTemplates, 'tagTemplates'),
    schedules: {
      sch_full: {
        id: 'sch_full',
        name: 'Door + window schedule',
        definition: {
          sources: ['opening', 'wall'],
          match: 'all',
          conditions: [{ field: 'level', op: 'is', value: 'Level 0' }, { match: 'any', conditions: [{ field: 'width', op: 'gt', value: '800' }] }],
          columns: ['mark', 'element', 'width', 'count'],
          sort: [{ field: 'mark', desc: true }],
          groupBy: 'element',
          subtotals: true,
          itemize: false,
          totals: true,
        },
      },
      sch_area: { id: 'sch_area', name: 'Area', report: 'area' },
    },
  };
};

/** A fresh full model. Ids are stable, so two calls are equal. */
export const fullModel = (): Required<SceneModel> => {
  let n = 0;
  return withIdSource((prefix) => `${prefix}_x${++n}`, build);
};
