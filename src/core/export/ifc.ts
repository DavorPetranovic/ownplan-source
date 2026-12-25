/**
 * IFC export (gap G29, decision D6): the model as an IFC4 STEP physical file
 * (ISO 10303-21, `.ifc`), written as text here with no IFC library.
 *
 * Why no library: the IFC4 Reference View needs only a few dozen entity types,
 * all of which are plain STEP records, and writing them directly keeps the
 * export headless (src/core), synchronous, dependency-free and outside the
 * licence gate. web-ifc (MPL-2.0) would pass the gate but adds a WASM chunk
 * for a job that is string formatting.
 *
 * Spatial structure: IfcProject > IfcSite > IfcBuilding > one IfcBuildingStorey
 * per Level (with its elevation). Every element is placed relative to its
 * storey, so element geometry is written in the storey frame (world minus the
 * storey elevation). Units: millimetres, radians.
 *
 * Element mapping:
 * - Wall: IfcWall, its junction-resolved band extruded (IfcExtrudedAreaSolid),
 *   one solid per height layer where a neighbour is shorter; a wall trimmed to a
 *   roof is tessellated from its 3D body (its gable top), openings uncut; each door or window is an IfcOpeningElement voiding the wall
 *   (IfcRelVoidsElement) and an IfcDoor / IfcWindow filling it
 *   (IfcRelFillsElement) with its overall width and height.
 * - Extrusion: a typed slab (or a roof-purposed solid) is an IfcSlab, extruded
 *   from its region (stairwells cut); a footing is an IfcFooting, a ceiling an
 *   IfcCovering (CEILING), a ramp an IfcRamp; anything else is an
 *   IfcBuildingElementProxy. Tilted, tapered or boolean-cut solids are written
 *   tessellated.
 * - Roof: IfcRoof aggregating one IfcSlab (ROOF) per plane piece.
 * - Stair: IfcStair, tessellated from its parts, each in its material.
 * - Railing: IfcRailing, tessellated from its parts (GUARDRAIL on a stair,
 *   BALUSTRADE elsewhere).
 * - Beam / column: IfcBeam / IfcColumn, the placed profile extruded along the
 *   member line (IfcArbitraryClosedProfileDef / ...WithVoids); a boolean-cut
 *   member is written tessellated.
 * - Room: IfcSpace (Name = number, LongName = name), its outline extruded
 *   through the storey height.
 * - Placed object, plain group, imported model: IfcFurnishingElement (placed
 *   objects, imported models) or IfcBuildingElementProxy (plain groups),
 *   tessellated. Revolves, sweeps and lofts are proxies.
 * - Terrain: IfcGeographicElement (TERRAIN) in the site.
 *
 * Left out: wall type layers, the planning envelope, and any solid the sections
 * draw that has no element here; the result names them (`leftOut`).
 *
 * Renovation: when any element carries a renovation status, every element
 * with a Pset_<Class>Common gets its Status (EXISTING, DEMOLISH, NEW).
 *
 * Materials: IfcMaterial per material (with its colour as a surface style on
 * the geometry), slab types as IfcMaterialLayerSet with named layers. Layers
 * become IfcPresentationLayerAssignment. GlobalIds are derived from the element
 * ids alone (never the IFC class), so a re-export keeps every GUID, also after
 * an element is reclassified (a proxy given a slab type).
 */
import type { Extrusion, Id, Level, SceneModel, StructuralMember, Wall, WallOpening } from '../types';
import { LEVEL_0_ID, isFreeOpening } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { MeshData } from '../mesh/extrude';
import { baseZOfExtrusion, levelHeight, orderedLevels } from '../model';
import { resolveWallLayers } from '../wall/junctions';
import { wallTrimActive } from '../wall/roofTop';
import { buildWallMesh } from '../wall/mesh';
import { openingHostFrame } from '../openingObjects/hostFrame';
import { extrusionRegion } from '../slabs';
import { resolveHeight } from '../mesh/height';
import { gatherSectionJobs } from '../view/sectionScene';
import { booleanTargetIds } from '../boolean/display2d';
import { railingHomeLevel, railingParts, railingsOf } from '../railings';
import { STAIR_PART_LABELS } from '../stairs/materials';
import { resolveStair } from '../stairs/resolve';
import { structuralFrame, structuralMembersOf, structuralSectionRings } from '../structural';
import { resolveRoomBoundary, roomsOf } from '../rooms';
import { importedOrientedMesh } from '../mesh/imported';
import { terrainMesh } from '../terrain/triangulate';
import { terrainCutMesh2d } from '../boolean/display2d';
import { defMemberIds } from '../group';
import { statusOf } from '../renovation';
import type { LampKind, PlantForm, RenovationStatus } from '../types';

import { $, StepWriter, en, ifcGuid, ref, refs, stepReal, stepString } from './ifcStep';
import { kindNameOf } from './ifcLeftOut';
import { plantBodies, plantName, plantingRecords } from '../planting/plan';
import { plantingSkin } from '../planting/areaSkin';
import { groundReader } from '../planting/ground';
import { PLANTING_ELEMENT } from '../planting/schedule';
import { lampZ } from '../lamp/light';
import { lampBody, lampName } from '../lamp/plan';

export { ifcGuid, stepReal, stepString } from './ifcStep';
export { ifcLeftOutNotice } from './ifcLeftOut';

// ── Export ──────────────────────────────────────────────────────────────────

export interface IfcExportOptions {
  /** Project name (default: the "Project Name" project information, else "Project"). */
  projectName?: string;
  /**
   * Key the project, site and building GUIDs derive from (default: the project
   * name). Element GUIDs derive from element ids alone.
   */
  projectKey?: string;
  /** Timestamp written to the header and owner history (default: now). */
  timestamp?: Date;
  /** Application version written to the owner history. */
  appVersion?: string;
}

/** The IFC class each exported element was written as, by element id (tests and reports). */
export interface IfcExportResult {
  text: string;
  /** Element id -> [IFC class, entity number]. */
  elements: Record<string, { ifcClass: string; entity: number; storeyLevelId: Id | null }>;
  /** The kinds of model content the file does not hold (plural names, for the user). */
  leftOut: string[];
}

const isoSeconds = (d: Date): string => d.toISOString().replace(/\.\d{3}Z$/, '');

/** The level an element belongs to: its own when it exists, else level-0, else the lowest. */
const storeyOf = (m: SceneModel, levelId: Id | undefined, levels: Level[]): Level | null =>
  (levelId ? m.levels[levelId] : undefined) ?? m.levels[LEVEL_0_ID] ?? levels[0] ?? null;

const cleanRing = (ring: Vec2[]): Vec2[] => {
  const out: Vec2[] = [];
  for (const p of ring) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-3) out.push(p);
  }
  if (out.length > 1) {
    const a = out[0];
    const b = out[out.length - 1];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) <= 1e-3) out.pop();
  }
  return out;
};

/** The IFC4 common property set (with a Status property) of each exported class. */
const PSET_COMMON: Record<string, string> = {
  IFCWALL: 'Pset_WallCommon',
  IFCSLAB: 'Pset_SlabCommon',
  IFCROOF: 'Pset_RoofCommon',
  IFCDOOR: 'Pset_DoorCommon',
  IFCWINDOW: 'Pset_WindowCommon',
  IFCSTAIR: 'Pset_StairCommon',
  IFCRAILING: 'Pset_RailingCommon',
  IFCFOOTING: 'Pset_FootingCommon',
  IFCCOVERING: 'Pset_CoveringCommon',
  IFCRAMP: 'Pset_RampCommon',
  IFCBEAM: 'Pset_BeamCommon',
  IFCCOLUMN: 'Pset_ColumnCommon',
  IFCBUILDINGELEMENTPROXY: 'Pset_BuildingElementProxyCommon',
  IFCLIGHTFIXTURE: 'Pset_LightFixtureTypeCommon',
  // IFC4 has no common set with a Status for these two; names starting with Pset_ are the standard's own.
  IFCGEOGRAPHICELEMENT: 'Ownplan_GeographicElement',
  IFCFURNISHINGELEMENT: 'Ownplan_FurnishingElement',
};

/** What an IFC viewer calls each plant form. */
const PLANT_OBJECT_TYPE: Record<PlantForm, string> = { tree: 'Tree', shrub: 'Shrub', plant: 'Plant', grass: 'Grass' };

/** The IfcLightFixtureTypeEnum value of each lamp kind; a line lamp has none of its own. */
const LAMP_TYPE: Record<LampKind, string> = { point: 'POINTSOURCE', spot: 'DIRECTIONSOURCE', line: 'USERDEFINED' };

/** Renovation status as the IFC4 Status enumeration value. */
const IFC_STATUS: Record<RenovationStatus, string> = { existing: 'EXISTING', demolition: 'DEMOLISH', proposed: 'NEW' };

/** Export `model` as an IFC4 STEP file. */
export const exportIfcModel = (model: SceneModel, opts: IfcExportOptions = {}): IfcExportResult => {
  const w = new StepWriter();
  const elements: IfcExportResult['elements'] = {};
  const time = opts.timestamp ?? new Date();
  const projectName =
    opts.projectName ?? (Object.values(model.projectInfo ?? {}).find((e) => e.id === 'pi-name')?.value.trim() || 'Project');
  const projectKey = opts.projectKey ?? projectName;

  // ── Header-level entities: owner history, units, contexts ──
  const person = w.add('IFCPERSON', $, $, stepString(''), $, $, $, $, $);
  const org = w.add('IFCORGANIZATION', $, stepString('Ownplan'), $, $, $);
  const pao = w.add('IFCPERSONANDORGANIZATION', ref(person), ref(org), $);
  const app = w.add('IFCAPPLICATION', ref(org), stepString(opts.appVersion ?? '1'), stepString('Ownplan'), stepString('Ownplan'));
  const oh = w.add(
    'IFCOWNERHISTORY',
    ref(pao),
    ref(app),
    $,
    en('NOCHANGE'),
    $,
    $,
    $,
    String(Math.floor(time.getTime() / 1000)),
  );
  const OH = ref(oh);

  const pt3 = (x: number, y: number, z: number): number => w.shared('IFCCARTESIANPOINT', `(${stepReal(x)},${stepReal(y)},${stepReal(z)})`);
  const pt2 = (x: number, y: number): number => w.shared('IFCCARTESIANPOINT', `(${stepReal(x)},${stepReal(y)})`);
  const dir3 = (x: number, y: number, z: number): number => w.shared('IFCDIRECTION', `(${stepReal(x)},${stepReal(y)},${stepReal(z)})`);
  const axis3 = (o: [number, number, number], z?: [number, number, number], x?: [number, number, number]): number =>
    w.shared(
      'IFCAXIS2PLACEMENT3D',
      ref(pt3(o[0], o[1], o[2])),
      z ? ref(dir3(z[0], z[1], z[2])) : $,
      x ? ref(dir3(x[0], x[1], x[2])) : $,
    );
  const ORIGIN = axis3([0, 0, 0]);
  const UP = dir3(0, 0, 1);

  const units = [
    w.add('IFCSIUNIT', '*', en('LENGTHUNIT'), en('MILLI'), en('METRE')),
    w.add('IFCSIUNIT', '*', en('AREAUNIT'), $, en('SQUARE_METRE')),
    w.add('IFCSIUNIT', '*', en('VOLUMEUNIT'), $, en('CUBIC_METRE')),
    w.add('IFCSIUNIT', '*', en('PLANEANGLEUNIT'), $, en('RADIAN')),
  ];
  const unitAssignment = w.add('IFCUNITASSIGNMENT', refs(units));
  const ctx = w.add('IFCGEOMETRICREPRESENTATIONCONTEXT', $, stepString('Model'), '3', '1.E-05', ref(ORIGIN), $);
  const body = w.add('IFCGEOMETRICREPRESENTATIONSUBCONTEXT', stepString('Body'), stepString('Model'), '*', '*', '*', '*', ref(ctx), $, en('MODEL_VIEW'), $);

  const project = w.add(
    'IFCPROJECT',
    stepString(ifcGuid(`project:${projectKey}`)),
    OH,
    stepString(projectName),
    $,
    $,
    $,
    $,
    refs([ctx]),
    ref(unitAssignment),
  );

  // ── Spatial structure ──
  const sitePlacement = w.add('IFCLOCALPLACEMENT', $, ref(ORIGIN));
  const buildingPlacement = w.add('IFCLOCALPLACEMENT', ref(sitePlacement), ref(ORIGIN));
  const levels = orderedLevels(model);
  const site = w.add(
    'IFCSITE',
    stepString(ifcGuid(`site:${projectKey}`)),
    OH,
    stepString('Site'),
    $,
    $,
    ref(sitePlacement),
    $,
    $,
    en('ELEMENT'),
    $,
    $,
    $,
    $,
    $,
  );
  const building = w.add(
    'IFCBUILDING',
    stepString(ifcGuid(`building:${projectKey}`)),
    OH,
    stepString(projectName),
    $,
    $,
    ref(buildingPlacement),
    $,
    $,
    en('ELEMENT'),
    $,
    $,
    $,
  );
  w.add('IFCRELAGGREGATES', stepString(ifcGuid(`agg:project:${projectKey}`)), OH, $, $, ref(project), refs([site]));
  w.add('IFCRELAGGREGATES', stepString(ifcGuid(`agg:site:${projectKey}`)), OH, $, $, ref(site), refs([building]));

  const storeyEntity = new Map<Id, { entity: number; placement: number; elevation: number }>();
  for (const lv of levels) {
    const placement = w.add('IFCLOCALPLACEMENT', ref(buildingPlacement), ref(axis3([0, 0, lv.elevation])));
    const entity = w.add(
      'IFCBUILDINGSTOREY',
      stepString(ifcGuid(`storey:${lv.id}`)),
      OH,
      stepString(lv.name),
      $,
      $,
      ref(placement),
      $,
      $,
      en('ELEMENT'),
      stepReal(lv.elevation),
    );
    storeyEntity.set(lv.id, { entity, placement, elevation: lv.elevation });
  }
  if (storeyEntity.size > 0)
    w.add('IFCRELAGGREGATES', stepString(ifcGuid(`agg:building:${projectKey}`)), OH, $, $, ref(building), refs([...storeyEntity.values()].map((s) => s.entity)));

  // Spatial entity -> its stable key (for relationship GUIDs) and contained elements.
  const contained = new Map<number, { key: string; els: number[] }>();
  const spatialKey = new Map<number, string>([[site, `site:${projectKey}`]]);
  for (const [id, st] of storeyEntity) spatialKey.set(st.entity, `storey:${id}`);
  const contain = (spatial: number, el: number): void => {
    const e = contained.get(spatial) ?? { key: spatialKey.get(spatial) ?? String(spatial), els: [] };
    e.els.push(el);
    contained.set(spatial, e);
  };

  // ── Materials, styles, layers ──
  const materialEntity = new Map<Id, number>();
  const styleEntity = new Map<Id, number>();
  const materialUse = new Map<number, { key: string; els: number[] }>(); // material (or layer set) -> elements
  const layerReps = new Map<Id, number[]>();
  const materialKey = new Map<number, string>();
  const materialOf = (materialId: Id | undefined): number | null => {
    if (!materialId) return null;
    const mat = model.materials[materialId];
    if (!mat) return null;
    let id = materialEntity.get(materialId);
    if (!id) {
      id = w.add('IFCMATERIAL', stepString(mat.name), $, $);
      materialEntity.set(materialId, id);
      materialKey.set(id, `material:${materialId}`);
    }
    return id;
  };
  const styleOf = (materialId: Id | undefined): number | null => {
    if (!materialId) return null;
    const mat = model.materials[materialId];
    if (!mat || !/^#[0-9a-f]{6}$/i.test(mat.color)) return null;
    let id = styleEntity.get(materialId);
    if (!id) {
      const c = (i: number): string => stepReal(parseInt(mat.color.slice(1 + i * 2, 3 + i * 2), 16) / 255);
      const rgb = w.add('IFCCOLOURRGB', $, c(0), c(1), c(2));
      const shading = w.add('IFCSURFACESTYLESHADING', ref(rgb), stepReal(1 - (mat.opacity ?? 1)));
      id = w.add('IFCSURFACESTYLE', stepString(mat.name), en('BOTH'), refs([shading]));
      styleEntity.set(materialId, id);
    }
    return id;
  };
  const useMaterial = (mat: number | null, el: number): void => {
    if (!mat) return;
    const e = materialUse.get(mat) ?? { key: materialKey.get(mat) ?? String(mat), els: [] };
    e.els.push(el);
    materialUse.set(mat, e);
  };
  const slabTypeEntity = new Map<Id, number>();
  const layerSetOf = (typeId: Id | undefined): number | null => {
    if (!typeId) return null;
    const t = model.slabTypes?.[typeId];
    if (!t || t.layers.length === 0) return null;
    let id = slabTypeEntity.get(typeId);
    if (!id) {
      const layers = t.layers.map((l) => {
        const mat = materialOf(l.materialId);
        return w.add('IFCMATERIALLAYER', mat ? ref(mat) : $, stepReal(l.thickness), $, stepString(l.name), $, $, $);
      });
      id = w.add('IFCMATERIALLAYERSET', refs(layers), stepString(t.name), $);
      slabTypeEntity.set(typeId, id);
      materialKey.set(id, `slabtype:${typeId}`);
    }
    return id;
  };

  // ── Geometry builders (storey frame) ──
  const polyline2 = (ring: Vec2[]): number => {
    const pts = ring.map((p) => pt2(p[0], p[1]));
    return w.add('IFCPOLYLINE', refs([...pts, pts[0]]));
  };
  const profile = (outer: Vec2[], holes: Vec2[][], name?: string): number | null => {
    const o = cleanRing(outer);
    if (o.length < 3) return null;
    const hs = holes.map(cleanRing).filter((h) => h.length >= 3);
    const nm = name ? stepString(name) : $;
    return hs.length
      ? w.add('IFCARBITRARYPROFILEDEFWITHVOIDS', en('AREA'), nm, ref(polyline2(o)), refs(hs.map(polyline2)))
      : w.add('IFCARBITRARYCLOSEDPROFILEDEF', en('AREA'), nm, ref(polyline2(o)));
  };
  /** A vertical prism: the plan region from `z0` (storey frame) up by `depth`. */
  const prism = (outer: Vec2[], holes: Vec2[][], z0: number, depth: number): number | null => {
    if (!(depth > 1e-6)) return null;
    const p = profile(outer, holes);
    if (!p) return null;
    return w.add('IFCEXTRUDEDAREASOLID', ref(p), ref(axis3([0, 0, z0])), ref(UP), stepReal(depth));
  };
  const faceSet = (mesh: MeshData, dz: number, closed: boolean | null): number | null => {
    const { positions, indices } = mesh;
    if (indices.length < 3 || positions.length < 9) return null;
    const coords: string[] = [];
    for (let i = 0; i < positions.length; i += 3)
      coords.push(`(${stepReal(positions[i])},${stepReal(positions[i + 1])},${stepReal(positions[i + 2] - dz)})`);
    const tris: string[] = [];
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const a = indices[i];
      const b = indices[i + 1];
      const c = indices[i + 2];
      if (a === b || b === c || a === c) continue;
      tris.push(`(${a + 1},${b + 1},${c + 1})`);
    }
    if (tris.length === 0) return null;
    const list = w.add('IFCCARTESIANPOINTLIST3D', `(${coords.join(',')})`);
    return w.add('IFCTRIANGULATEDFACESET', ref(list), $, closed === null ? $ : closed ? '.T.' : '.F.', `(${tris.join(',')})`, $);
  };
  /** A product shape from items of one kind; styles each item with the material colour. */
  const shape = (items: number[], kind: 'SweptSolid' | 'Tessellation', materialId?: Id, layerId?: Id): number | null => {
    if (items.length === 0) return null;
    const style = styleOf(materialId);
    if (style) for (const it of items) w.add('IFCSTYLEDITEM', ref(it), refs([style]), $);
    const rep = w.add('IFCSHAPEREPRESENTATION', ref(body), stepString('Body'), stepString(kind), refs(items));
    if (layerId && model.layers[layerId]) {
      const list = layerReps.get(layerId) ?? [];
      list.push(rep);
      layerReps.set(layerId, list);
    }
    return w.add('IFCPRODUCTDEFINITIONSHAPE', $, $, refs([rep]));
  };
  const tessellated = (meshes: MeshData[], dz: number, materialId?: Id, layerId?: Id, closed: boolean | null = null): number | null =>
    shape(
      meshes.map((mm) => faceSet(mm, dz, closed)).filter((x): x is number => x !== null),
      'Tessellation',
      materialId,
      layerId,
    );

  // Renovation: Status is written only when the model uses renovation at all.
  const renoSources: { renovation?: RenovationStatus }[] = [
    ...Object.values(model.walls),
    ...Object.values(model.extrusions),
    ...Object.values(model.revolves),
    ...Object.values(model.sweeps),
    ...Object.values(model.lofts),
    ...Object.values(model.roofs ?? {}),
    ...Object.values(model.stairs ?? {}),
    ...railingsOf(model),
    ...(structuralMembersOf(model) as StructuralMember[]),
    ...Object.values(model.groups),
    ...Object.values(model.importedModels),
    ...Object.values(model.terrains),
    ...Object.values(model.openings ?? {}).filter(isFreeOpening),
    ...plantingRecords(model),
  ] as { renovation?: RenovationStatus }[];
  const renoUsed = renoSources.some((el) => !!el.renovation);
  const reno = (el: { renovation?: RenovationStatus } | undefined): RenovationStatus | undefined =>
    renoUsed ? statusOf(el) : undefined;
  const statusUse = new Map<string, { ifcClass: string; status: RenovationStatus; els: number[] }>();

  /** An element on a storey: placement, product record, containment. */
  const product = (
    ifcClass: string,
    elementId: Id,
    name: string,
    levelId: Id | undefined,
    rep: number | null,
    tail: string[],
    opts2: { contain?: boolean; relTo?: number; objectType?: string; position?: number; status?: RenovationStatus } = {},
  ): { entity: number; placement: number; storey: { entity: number; placement: number; elevation: number } | null; levelId: Id | null } => {
    const lv = storeyOf(model, levelId, levels);
    const st = lv ? storeyEntity.get(lv.id) ?? null : null;
    const relTo = opts2.relTo ?? st?.placement;
    const placement = w.add('IFCLOCALPLACEMENT', relTo ? ref(relTo) : $, ref(opts2.position ?? ORIGIN));
    const entity = w.add(
      ifcClass,
      // Keyed on the element id alone: reclassifying an element keeps its GUID.
      stepString(ifcGuid(`el:${elementId}`)),
      OH,
      stepString(name),
      $,
      opts2.objectType ? stepString(opts2.objectType) : $,
      ref(placement),
      rep ? ref(rep) : $,
      stepString(elementId),
      ...tail,
    );
    if (opts2.contain !== false && st) contain(st.entity, entity);
    if (opts2.status) {
      const key = `${ifcClass}:${opts2.status}`;
      const e = statusUse.get(key) ?? { ifcClass, status: opts2.status, els: [] };
      e.els.push(entity);
      statusUse.set(key, e);
    }
    elements[elementId] = { ifcClass, entity, storeyLevelId: lv?.id ?? null };
    return { entity, placement, storey: st, levelId: lv?.id ?? null };
  };
  const elevOf = (levelId: Id | undefined): number => {
    const lv = storeyOf(model, levelId, levels);
    return lv ? lv.elevation : 0;
  };

  // Tessellated bodies of everything that has no parametric form here, keyed by owner.
  const jobs = gatherSectionJobs(model, {}, { terrains: false, slabLayers: false, imported: false, plants: false });
  const jobMeshes = new Map<string, MeshData[]>();
  const openingJobMeshes = new Map<Id, { meshes: MeshData[] }>();
  for (const j of jobs) {
    const parts = j.solidId.split('/');
    if (parts.length > 1) {
      const second = parts[1].split('#')[0];
      if (model.openings?.[second]) {
        const e = openingJobMeshes.get(second) ?? { meshes: [] };
        e.meshes.push(...j.meshes);
        openingJobMeshes.set(second, e);
        continue;
      }
    }
    const owner = parts[0].split('#')[0];
    const list = jobMeshes.get(owner) ?? [];
    list.push(...j.meshes);
    jobMeshes.set(owner, list);
  }
  const targets = booleanTargetIds(model);
  const grouped = new Set<Id>();
  for (const g of Object.values(model.groups)) for (const mid of defMemberIds(model, g)) grouped.add(mid);

  // ── Walls, openings, doors, windows ──
  const wallLayers = resolveWallLayers(model);
  const wallEntity = new Map<Id, { entity: number; placement: number; levelId: Id | undefined }>();
  for (const wall of Object.values(model.walls) as Wall[]) {
    const elev = elevOf(wall.levelId);
    let rep: number | null;
    if (targets.has(wall.id)) {
      rep = tessellated(jobMeshes.get(wall.id) ?? [], elev, wall.materialId, wall.layerId, true);
    } else if (wallTrimActive(model, wall.id)) {
      // Trimmed to a roof: the gable top has no extruded form. The openings' voids cut it.
      const mesh = buildWallMesh(model, wall.id, { openings: false });
      rep = tessellated(mesh ? [mesh] : [], elev, wall.materialId, wall.layerId, true);
    } else {
      const items = (wallLayers.get(wall.id) ?? [])
        .flatMap((l) => l.polys.map((p) => prism(p.outer, p.holes, l.z0 - elev, l.z1 - l.z0)))
        .filter((x): x is number => x !== null);
      rep = shape(items, 'SweptSolid', wall.materialId, wall.layerId);
    }
    const out = product('IFCWALL', wall.id, wall.name, wall.levelId, rep, [en('NOTDEFINED')], { status: reno(wall) });
    useMaterial(materialOf(wall.materialId), out.entity);
    wallEntity.set(wall.id, { entity: out.entity, placement: out.placement, levelId: wall.levelId });
  }

  for (const o of Object.values(model.openings ?? {}) as WallOpening[]) {
    // A hosted opening's storey, layer and status are its wall's, and it fills
    // a void in that wall. A free one (v118) carries its own and cuts nothing:
    // no opening element, no voids, no fills.
    let owner: { levelId?: Id; layerId?: Id; renovation?: RenovationStatus };
    let host: { entity: number; placement: number } | undefined;
    if (isFreeOpening(o)) owner = o;
    else {
      const wall = model.walls[o.wallId];
      host = wallEntity.get(o.wallId);
      if (!wall || !host) continue;
      owner = wall;
    }
    const f = openingHostFrame(model, o);
    if (!f) continue;
    const elev = elevOf(owner.levelId);
    // The opening's local frame: origin at the hinge jamb on the band centre at
    // the sill, Z up, +Y toward the swing side (IFC reads door handedness
    // looking along +Y), X = Y x Z along the run. Opening, door and window are
    // placed in this frame and their bodies written in it.
    const s = f.scale[1];
    const ax: [number, number] = [s * Math.cos(f.angle), s * Math.sin(f.angle)];
    const ay: [number, number] = [-ax[1], ax[0]];
    const frame = axis3([f.origin[0], f.origin[1], f.sillZ - elev], [0, 0, 1], [ax[0], ax[1], 0]);
    const toLocal = (mesh: MeshData): MeshData => {
      const p = mesh.positions;
      const out = new Float32Array(p.length);
      for (let i = 0; i < p.length; i += 3) {
        const dx = p[i] - f.origin[0];
        const dy = p[i + 1] - f.origin[1];
        out[i] = ax[0] * dx + ax[1] * dy;
        out[i + 1] = ay[0] * dx + ay[1] * dy;
        out[i + 2] = p[i + 2] - f.sillZ;
      }
      return { positions: out, indices: mesh.indices };
    };
    // The span along local X: from the hinge jamb toward the far jamb. It runs
    // toward +X when hinge and swing are both default or both flipped.
    const hingeLeft = f.scale[0] * f.scale[1] === 1;
    const x0 = hingeLeft ? 0 : -f.width;
    const x1 = x0 + f.width;
    const rect = (halfDepth: number): Vec2[] => [
      [x0, -halfDepth],
      [x1, -halfDepth],
      [x1, halfDepth],
      [x0, halfDepth],
    ];
    // The void: the span through the whole wall (with a margin), sill to head.
    let opening: { entity: number } | null = null;
    if (host) {
      const voidSolid = prism(rect(f.thickness / 2 + 10), [], 0, f.height);
      const voidRep = voidSolid ? shape([voidSolid], 'SweptSolid') : null;
      opening = product('IFCOPENINGELEMENT', `${o.id}:void`, `${o.kind === 'door' ? 'Door' : 'Window'} opening`, owner.levelId, voidRep, [en('OPENING')], {
        contain: false,
        relTo: host.placement,
        position: frame,
      });
      delete elements[`${o.id}:void`];
      w.add('IFCRELVOIDSELEMENT', stepString(ifcGuid(`voids:${o.id}`)), OH, $, $, ref(host.entity), ref(opening.entity));
    }

    // The filling: the type's body when typed, else a panel at the band centre.
    const typed = openingJobMeshes.get(o.id)?.meshes ?? [];
    const type = o.typeId ? model.openingTypes?.[o.typeId] : undefined;
    let fillRep: number | null;
    if (typed.length) fillRep = tessellated(typed.map(toLocal), 0, undefined, owner.layerId, true);
    else {
      const panel = prism(rect(o.kind === 'door' ? 20 : 5), [], 0, f.height);
      fillRep = panel ? shape([panel], 'SweptSolid', undefined, owner.layerId) : null;
    }
    const name = type?.name ?? (o.kind === 'door' ? 'Door' : 'Window');
    let fill: { entity: number };
    if (o.kind === 'door') {
      const style = o.doorStyle ?? type?.operation ?? 'hinged';
      const operation =
        style === 'hinged'
          ? hingeLeft
            ? 'SINGLE_SWING_LEFT'
            : 'SINGLE_SWING_RIGHT'
          : style === 'double'
            ? 'DOUBLE_DOOR_SINGLE_SWING'
            : style === 'sliding'
              ? 'SLIDING_TO_LEFT'
              : style === 'sectional'
                ? 'ROLLINGUP'
                : 'NOTDEFINED';
      fill = product('IFCDOOR', o.id, name, owner.levelId, fillRep, [stepReal(f.height), stepReal(f.width), en('DOOR'), en(operation), $], {
        objectType: type?.name,
        position: frame,
        status: reno(owner),
      });
    } else {
      fill = product('IFCWINDOW', o.id, name, owner.levelId, fillRep, [stepReal(f.height), stepReal(f.width), en('WINDOW'), en('NOTDEFINED'), $], {
        objectType: type?.name,
        position: frame,
        status: reno(owner),
      });
    }
    if (opening) w.add('IFCRELFILLSELEMENT', stepString(ifcGuid(`fills:${o.id}`)), OH, $, $, ref(opening.entity), ref(fill.entity));
  }

  // ── Extrusions: slabs, building parts and proxies ──
  /** The class and predefined type of a building part (v99), or null. */
  const partClass = (ex: Extrusion): [string, string] | null =>
    ex.part === 'footing'
      ? ['IFCFOOTING', ex.footing ? (ex.footing.host === 'column' ? 'PAD_FOOTING' : 'STRIP_FOOTING') : 'NOTDEFINED']
      : ex.part === 'ceiling'
        ? ['IFCCOVERING', 'CEILING']
        : ex.part === 'ramp'
          ? ['IFCRAMP', 'STRAIGHT_RUN_RAMP']
          : null;
  for (const ex of Object.values(model.extrusions) as Extrusion[]) {
    if (grouped.has(ex.id)) continue;
    const elev = elevOf(ex.levelId);
    const isSlab = !!ex.slabTypeId || !!ex.roofPlan;
    const plain = !targets.has(ex.id) && !ex.tilt && !(ex.taperAngle ?? 0) && !model.memberArrays?.[ex.id];
    let rep: number | null;
    if (plain) {
      const h = resolveHeight(model, ex);
      const z0 = baseZOfExtrusion(model, ex.id) - elev;
      const items = extrusionRegion(model, ex, h)
        .map((p) => prism(p.outer, p.holes, z0, h))
        .filter((x): x is number => x !== null);
      rep = shape(items, 'SweptSolid', ex.materialId, ex.layerId);
    } else rep = tessellated(jobMeshes.get(ex.id) ?? [], elev, ex.materialId, ex.layerId, true);
    const [ifcClass, type] = partClass(ex) ?? (isSlab ? ['IFCSLAB', ex.roofPlan ? 'ROOF' : 'FLOOR'] : ['IFCBUILDINGELEMENTPROXY', 'NOTDEFINED']);
    const out = product(ifcClass, ex.id, ex.name, ex.levelId, rep, [en(type)], { status: reno(ex) });
    useMaterial(layerSetOf(ex.slabTypeId) ?? materialOf(ex.materialId), out.entity);
  }

  // ── Revolves, sweeps, lofts: proxies ──
  for (const s of [...Object.values(model.revolves), ...Object.values(model.sweeps), ...Object.values(model.lofts)]) {
    if (grouped.has(s.id)) continue;
    const meshes = jobMeshes.get(s.id) ?? [];
    if (meshes.length === 0) continue;
    const rep = tessellated(meshes, elevOf(s.levelId), s.materialId, s.layerId, true);
    const out = product('IFCBUILDINGELEMENTPROXY', s.id, s.name, s.levelId, rep, [en('NOTDEFINED')], { status: reno(s) });
    useMaterial(materialOf(s.materialId), out.entity);
  }

  // ── Roofs: IfcRoof aggregating one IfcSlab per plane piece ──
  for (const rf of Object.values(model.roofs ?? {})) {
    const roof = product('IFCROOF', rf.id, rf.name, rf.levelId, null, [en('NOTDEFINED')], { status: reno(rf) });
    const elev = elevOf(rf.levelId);
    const parts: number[] = [];
    (jobMeshes.get(rf.id) ?? []).forEach((mesh, i) => {
      const rep = tessellated([mesh], elev, rf.materialId, rf.layerId, true);
      const part = product('IFCSLAB', `${rf.id}#${i}`, `${rf.name} ${i + 1}`, rf.levelId, rep, [en('ROOF')], {
        contain: false,
        relTo: roof.placement,
        status: reno(rf),
      });
      delete elements[`${rf.id}#${i}`];
      parts.push(part.entity);
      useMaterial(materialOf(rf.materialId), part.entity);
    });
    if (parts.length) w.add('IFCRELAGGREGATES', stepString(ifcGuid(`agg:roof:${rf.id}`)), OH, $, $, ref(roof.entity), refs(parts));
    useMaterial(materialOf(rf.materialId), roof.entity);
  }

  // ── Stairs ──
  for (const st of Object.values(model.stairs ?? {})) {
    // Each part in its own material colour; the stair's material is the set of them, by part.
    const items: number[] = [];
    const mats = new Map<string, number>();
    for (const { part, mesh } of resolveStair(model, st).parts()) {
      const item = faceSet(mesh, elevOf(st.levelId), true);
      if (item === null) continue;
      const style = part && styleOf(st.materials?.[part]);
      if (style) w.add('IFCSTYLEDITEM', ref(item), refs([style]), $);
      const mat = part && materialOf(st.materials?.[part]);
      if (mat) mats.set(STAIR_PART_LABELS[part], mat);
      items.push(item);
    }
    const rep = shape(items, 'Tessellation', undefined, st.layerId);
    const out = product('IFCSTAIR', st.id, st.name, st.levelId, rep, [en('NOTDEFINED')], { status: reno(st) });
    if (mats.size === 0) continue;
    const set = w.add(
      'IFCMATERIALCONSTITUENTSET',
      stepString(st.name),
      $,
      refs([...mats].map(([name, mat]) => w.add('IFCMATERIALCONSTITUENT', stepString(name), $, ref(mat), $, $))),
    );
    materialKey.set(set, `stairparts:${st.id}`);
    useMaterial(set, out.entity);
  }

  // ── Railings: each part in its own material colour ──
  for (const r of railingsOf(model)) {
    const levelId = railingHomeLevel(model, r)?.id;
    const items: number[] = [];
    for (const p of railingParts(model, r)) {
      const item = faceSet(p.mesh, elevOf(levelId), true);
      if (item === null) continue;
      const style = styleOf(p.material === 'panel' ? r.panelMaterialId : r.materialId);
      if (style) w.add('IFCSTYLEDITEM', ref(item), refs([style]), $);
      items.push(item);
    }
    if (items.length === 0) continue; // a degenerate path draws nothing in 3D either
    const rep = shape(items, 'Tessellation', undefined, r.layerId);
    const out = product('IFCRAILING', r.id, r.name, levelId, rep, [en(r.host?.kind === 'stair' ? 'GUARDRAIL' : 'BALUSTRADE')], { status: reno(r) });
    useMaterial(materialOf(r.materialId), out.entity);
  }

  // ── Beams and columns: the placed profile extruded along the member line ──
  // A boolean target (Solid Element Operations) has no extruded form: its cut
  // body is tessellated, as walls and extrusions are. An operator keeps its
  // parametric form (a column cutting a slab is still a whole column).
  for (const x of structuralMembersOf(model) as StructuralMember[]) {
    const f = targets.has(x.id) ? null : structuralFrame(model, x);
    let rep: number | null = null;
    if (targets.has(x.id)) rep = tessellated(jobMeshes.get(x.id) ?? [], elevOf(x.levelId), x.materialId, x.layerId, true);
    else if (f) {
      const rings = structuralSectionRings(model, x);
      const sp = model.sectionProfiles?.[x.sectionProfileId ?? ''];
      const prof = profile(rings.outer, rings.holes, sp?.name);
      if (prof) {
        const elev = elevOf(x.levelId);
        const pos = axis3([f.origin[0], f.origin[1], f.origin[2] - elev], f.dir, f.x);
        const solid = w.add('IFCEXTRUDEDAREASOLID', ref(prof), ref(pos), ref(UP), stepReal(f.length));
        rep = shape([solid], 'SweptSolid', x.materialId, x.layerId);
      }
    }
    const out =
      x.kind === 'beam'
        ? product('IFCBEAM', x.id, x.name, x.levelId, rep, [en('BEAM')], { status: reno(x) })
        : product('IFCCOLUMN', x.id, x.name, x.levelId, rep, [en('COLUMN')], { status: reno(x) });
    useMaterial(materialOf(x.materialId), out.entity);
  }

  // ── Rooms: IfcSpace through the storey height ──
  const spaceByStorey = new Map<number, { key: string; els: number[] }>();
  for (const r of roomsOf(model)) {
    const b = resolveRoomBoundary(model, r);
    const lv = storeyOf(model, r.levelId, levels);
    const h = lv ? levelHeight(model, lv.id) : 3000;
    const solid = prism(b.outer, b.holes, 0, h);
    const rep = solid ? shape([solid], 'SweptSolid', undefined, r.layerId) : null;
    const lvId = lv?.id;
    const st = lvId ? storeyEntity.get(lvId) : undefined;
    const placement = w.add('IFCLOCALPLACEMENT', st ? ref(st.placement) : $, ref(ORIGIN));
    const entity = w.add(
      'IFCSPACE',
      stepString(ifcGuid(`el:${r.id}`)),
      OH,
      stepString(r.number || r.name),
      $,
      $,
      ref(placement),
      rep ? ref(rep) : $,
      stepString(r.name),
      en('ELEMENT'),
      en('SPACE'),
      $,
    );
    elements[r.id] = { ifcClass: 'IFCSPACE', entity, storeyLevelId: lvId ?? null };
    if (st && lvId) {
      const e = spaceByStorey.get(st.entity) ?? { key: `spaces:${lvId}`, els: [] };
      e.els.push(entity);
      spaceByStorey.set(st.entity, e);
    }
  }
  for (const [storey, e] of spaceByStorey) w.add('IFCRELAGGREGATES', stepString(ifcGuid(`agg:${e.key}`)), OH, $, $, ref(storey), refs(e.els));

  // ── Objects: placed objects, groups, imported models ──
  for (const g of Object.values(model.groups)) {
    const meshes = jobMeshes.get(g.id) ?? [];
    if (meshes.length === 0) continue;
    const rep = tessellated(meshes, elevOf(g.levelId), undefined, g.layerId, true);
    if (g.source) product('IFCFURNISHINGELEMENT', g.id, g.name, g.levelId, rep, [], { status: reno(g) });
    else product('IFCBUILDINGELEMENTPROXY', g.id, g.name, g.levelId, rep, [en('NOTDEFINED')], { status: reno(g) });
  }
  const leftOut = new Set<string>();
  for (const im of Object.values(model.importedModels)) {
    let mesh: MeshData;
    try {
      mesh = importedOrientedMesh(model, im);
    } catch {
      leftOut.add(kindNameOf(model, im.id));
      continue;
    }
    const lv = storeyOf(model, im.levelId, levels);
    const baseZ = (lv?.elevation ?? 0) + (im.baseOffset ?? 0);
    const cos = Math.cos(im.rotation);
    const sin = Math.sin(im.rotation);
    const positions = new Float32Array(mesh.positions.length);
    for (let i = 0; i < positions.length; i += 3) {
      const x = mesh.positions[i];
      const y = mesh.positions[i + 1];
      positions[i] = im.position[0] + cos * x - sin * y;
      positions[i + 1] = im.position[1] + sin * x + cos * y;
      positions[i + 2] = mesh.positions[i + 2] + baseZ;
    }
    const rep = tessellated([{ positions, indices: mesh.indices }], lv?.elevation ?? 0, im.materialId, im.layerId);
    const out = product('IFCFURNISHINGELEMENT', im.id, im.name, im.levelId, rep, [], { status: reno(im) });
    useMaterial(materialOf(im.materialId), out.entity);
  }

  // ── Terrain: geographic elements in the site ──
  for (const t of Object.values(model.terrains)) {
    // A terrain cut by a solid operation exports its cut surface (as the 3D
    // view and the sections show it), else the plain TIN.
    const cut = targets.size > 0 ? terrainCutMesh2d(model, t.id, targets) : null;
    const mesh = cut ? cut.mesh : terrainMesh(t);
    if (!mesh) continue;
    const rep = tessellated([mesh], 0, t.materialId, t.layerId, false);
    const out = product('IFCGEOGRAPHICELEMENT', t.id, t.name, undefined, rep, [en('TERRAIN')], {
      contain: false,
      relTo: sitePlacement,
      status: reno(t),
    });
    elements[t.id].storeyLevelId = null;
    contain(site, out.entity);
  }

  // ── Plants: geographic elements on their storey ──
  for (const { plant, parts } of plantBodies(model)) {
    const rep = tessellated(parts.map((b) => b.mesh), elevOf(plant.levelId), undefined, plant.layerId, true);
    product('IFCGEOGRAPHICELEMENT', plant.id, plant.mark ? `${plant.mark} ${plantName(plant)}` : plantName(plant), plant.levelId, rep, [en('USERDEFINED')], {
      objectType: PLANT_OBJECT_TYPE[plant.form],
      status: reno(plant),
    });
  }

  // ── Planting areas: their ground surface; one drawn without a surface is named as left out ──
  const ground = groundReader(model);
  for (const a of Object.values(model.plantingAreas ?? {})) {
    const skin = plantingSkin(model, a, ground);
    const rep = skin ? tessellated([skin], elevOf(a.levelId), undefined, a.layerId, false) : null;
    if (rep === null) {
      leftOut.add('planting areas');
      continue;
    }
    product('IFCGEOGRAPHICELEMENT', a.id, a.name, a.levelId, rep, [en('USERDEFINED')], { objectType: PLANTING_ELEMENT[a.kind], status: reno(a) });
  }

  // ── Lamps: light fixtures on their storey ──
  for (const l of Object.values(model.lamps ?? {})) {
    const rep = tessellated([lampBody(l, lampZ(model, l))], elevOf(l.levelId), undefined, l.layerId, true);
    product('IFCLIGHTFIXTURE', l.id, l.mark ? `${l.mark} ${lampName(l)}` : lampName(l), l.levelId, rep, [en(LAMP_TYPE[l.kind])], {
      ...(l.kind === 'line' ? { objectType: 'Line' } : {}),
      status: reno(l),
    });
  }

  // ── What the file does not hold ──
  for (const owner of jobMeshes.keys()) if (!elements[owner]) leftOut.add(kindNameOf(model, owner));
  for (const o of openingJobMeshes.keys()) if (!elements[o]) leftOut.add(kindNameOf(model, o));
  if (Object.values(model.walls).some((x) => x.wallTypeId && model.wallTypes?.[x.wallTypeId])) leftOut.add('wall layers');
  if (Object.values(model.terrains).some((t) => t.envelope?.maxHeight || t.envelope?.edges?.some(Boolean))) leftOut.add('planning envelope');

  // ── Relationships ──
  for (const [spatial, e] of contained)
    w.add('IFCRELCONTAINEDINSPATIALSTRUCTURE', stepString(ifcGuid(`contains:${e.key}`)), OH, $, $, refs(e.els), ref(spatial));
  for (const [mat, e] of materialUse) w.add('IFCRELASSOCIATESMATERIAL', stepString(ifcGuid(`associates:${e.key}`)), OH, $, $, refs(e.els), ref(mat));
  for (const e of statusUse.values()) {
    const pset = PSET_COMMON[e.ifcClass];
    if (!pset) continue;
    const key = `${e.ifcClass}:${e.status}`;
    const prop = w.add('IFCPROPERTYSINGLEVALUE', stepString('Status'), $, `IFCLABEL(${stepString(IFC_STATUS[e.status])})`, $);
    const set = w.add('IFCPROPERTYSET', stepString(ifcGuid(`pset:${key}`)), OH, stepString(pset), $, refs([prop]));
    w.add('IFCRELDEFINESBYPROPERTIES', stepString(ifcGuid(`defines:${key}`)), OH, $, $, refs(e.els), ref(set));
  }
  for (const [layerId, reps] of layerReps) w.add('IFCPRESENTATIONLAYERASSIGNMENT', stepString(model.layers[layerId].name), $, refs(reps), $);

  const header = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [DesignTransferView_V1.0]'),'2;1');",
    `FILE_NAME(${stepString(`${projectName}.ifc`)},${stepString(isoSeconds(time))},(''),(''),'Ownplan','Ownplan','');`,
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
  ];
  const text = [...header, ...w.lines, 'ENDSEC;', 'END-ISO-10303-21;', ''].join('\n');
  return { text, elements, leftOut: [...leftOut] };
};

/** The IFC4 STEP text of `model`. */
export const exportIfc = (model: SceneModel, opts: IfcExportOptions = {}): string => exportIfcModel(model, opts).text;

/** A file name for the export: the project name made safe, with `.ifc`. */
export const ifcFileName = (model: SceneModel): string => {
  const name = Object.values(model.projectInfo ?? {}).find((e) => e.id === 'pi-name')?.value.trim() || 'model';
  return `${name.replace(/[\\/:*?"<>|]+/g, '_')}.ifc`;
};
