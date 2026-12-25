/**
 * Clipboard: copy a selection to a self-contained snapshot, then paste it back as
 * fresh entities. Copy (`collectClipboard`) deep-copies the closed set of records
 * a selection touches — solids and their profiles/edges, walls, terrains, groups
 * and their members, plus the parametric links/glues and annotations that live
 * *entirely* inside that set — keyed by their **original** ids. Paste (`cloneInto`)
 * re-clones that snapshot into a live model with brand-new ids, remapping every
 * internal cross-reference and reassigning each placeable's `levelId` (plan
 * annotations included) to the target storey. Paste is **in place** (no coordinate change): only ids and the
 * home level move, so "copy on storey 1, paste on storey 2" lands directly above.
 *
 * Like the other core mutators (model.ts / group.ts), `cloneInto` mutates and
 * returns through the model so it composes inside the store's `commit()`.
 */
import { cloneData } from './cloneData';
import { adoptMaterialTextures, materialAssets } from './textures';
import type { TextureAsset } from './types';
import { pasteOpeningType } from './openingObjects/typeMaterials';
import { roofHomeLevel } from './roofs/resolve';
import {
  LEVEL_0_ID,
  isFreeOpening,
  type SceneModel,
  type Edge,
  type Profile,
  type Extrusion,
  type Wall,
  type WallOpening,
  type OpeningObjectType,
  type Terrain,
  type Group,
  type ComponentDef,
  type Link,
  type GlueLink,
  type FilletLink,
  type Anchor,
  type Annotation,
  type FilledRegion,
  type RevolveSolid,
  type ImportedModel,
  type ImportedModelDef,
  type SurfaceMaterial,
  type Variable,
  type VariableTarget,
  type Id,
} from './types';
import { transformSelection, type SelectionRefs, type TransformOp } from './transformSelection';
import { type Transform } from './geometry/transform';
import { makeId } from './model';
import { addMemberToDef } from './group';
import { hostOf, isHostView } from './annotation/viewHost';
import { tagTargetOnLevel } from './annotation/annoKit';
import type { PlantVary } from './planting/vary';
import { type UnitClipboard, collectUnits, cloneUnits, unitsEmpty } from './clipboardUnits';
import type { UnitRefs } from './transformUnits';

/**
 * A self-contained sub-model snapshot, keyed by the entities' **original** ids.
 * Stairs, beams and columns, rooms, roofs and railings: `UnitClipboard`.
 */
export interface ClipboardData extends UnitClipboard {
  edges: Record<Id, Edge>;
  profiles: Record<Id, Profile>;
  extrusions: Record<Id, Extrusion>;
  walls: Record<Id, Wall>;
  /** Openings hosted by the copied walls (absent on pre-opening snapshots). */
  openings?: Record<Id, WallOpening>;
  /** The object type snapshots those openings use (v81), so a paste into another model keeps them typed. */
  openingTypes?: Record<Id, OpeningObjectType>;
  /** The project materials only those types draw with (v120): pasted with a type the target lacks. */
  typeMaterials?: Record<Id, SurfaceMaterial>;
  terrains: Record<Id, Terrain>;
  groups: Record<Id, Group>;
  /** Component definitions of the copied group instances (member geometry). */
  componentDefs: Record<Id, ComponentDef>;
  /** Filled regions (each expands to its outer + hole profiles, like an extrusion). */
  filledRegions: Record<Id, FilledRegion>;
  /** Revolves (each expands to its section profiles + edges, like an extrusion). */
  revolves: Record<Id, RevolveSolid>;
  /** Imported 3D model placements (v61; def split v62). */
  importedModels: Record<Id, ImportedModel>;
  /** The shared geometry defs those placements reference (heavy payloads). */
  importedModelDefs: Record<Id, ImportedModelDef>;
  /** Surface materials the copied elements use (re-seeded on paste if absent). */
  materials: Record<Id, SurfaceMaterial>;
  /** The texture images those materials draw with (v116; absent on older snapshots). */
  textures?: Record<Id, TextureAsset>;
  links: Record<Id, Link>;
  glues: Record<Id, GlueLink>;
  /** Constructive fillet links whose arc + both neighbours are in the copy (v52). */
  filletLinks: Record<Id, FilletLink>;
  annotations: Record<Id, Annotation>;
  /** The active storey when the copy was taken (informational). */
  sourceLevelId: Id;
  /**
   * The open group context the copy was taken in (null/absent = top level).
   * In-group geometry is stored in the group's **local frame**, so a paste into
   * a different frame converts coordinates via the two group transforms — the
   * paste lands where the copy visually was.
   */
  sourceGroupId?: Id | null;
  /**
   * That group's transform at copy time. A paste reframes from this record, so
   * it lands where the copy showed even in another Space (which has no such
   * group) or after the source group moved or was deleted.
   */
  sourceGroupTransform?: Transform;
  /**
   * Set by Cut: the plants its pastes put back as they were. A paste puts them back
   * again, unvaried, while the model holds none of these and none of the plants cut
   * (the paste before it was undone or deleted).
   */
  cut?: Id[];
}

/** The geometry an annotation references (for the auto-include rule). */
const annotationGeoRefs = (a: Annotation): { edges: Id[]; extrusions: Id[] } => {
  if (a.kind === 'dimension')
    return { edges: [a.a.edgeId, a.b.edgeId].filter((x): x is Id => !!x), extrusions: [] };
  if (a.kind === 'area' || a.kind === 'tag') return { edges: [], extrusions: [a.extrusionId] };
  return { edges: [], extrusions: [] };
};

/**
 * Snapshot every entity a {@link SelectionRefs} touches into a {@link ClipboardData}.
 * Open paths are pulled in via their edges; solids/groups expand to their profiles,
 * edges, and members; links/glues join only when **both** endpoints are copied;
 * annotations join when explicitly selected, or when every geometry reference they
 * carry is in the copied set.
 */
export const collectClipboard = (
  m: SceneModel,
  refs: SelectionRefs,
  activeLevelId: Id,
  sourceGroupId: Id | null = null,
): ClipboardData => {
  const data: ClipboardData = {
    edges: {}, profiles: {}, extrusions: {}, walls: {}, openings: {}, terrains: {},
    groups: {}, componentDefs: {}, filledRegions: {}, revolves: {}, importedModels: {},
    importedModelDefs: {},
    materials: {},
    links: {}, glues: {}, filletLinks: {}, annotations: {}, sourceLevelId: activeLevelId,
    sourceGroupId,
  };
  const sourceTransform = sourceGroupId ? m.groups[sourceGroupId]?.transform : undefined;
  if (sourceTransform) data.sourceGroupTransform = cloneData(sourceTransform);

  const addEdge = (id: Id): void => {
    const e = m.edges[id];
    if (e && !data.edges[id]) data.edges[id] = cloneData(e);
  };
  const addProfile = (id: Id): void => {
    const p = m.profiles[id];
    if (!p || data.profiles[id]) return;
    data.profiles[id] = cloneData(p);
    for (const eid of p.edgeIds) addEdge(eid);
  };
  const addExtrusion = (id: Id): void => {
    const ex = m.extrusions[id];
    if (!ex || data.extrusions[id]) return;
    data.extrusions[id] = cloneData(ex);
    for (const pid of [ex.outerProfileId, ...ex.holeProfileIds]) addProfile(pid);
  };
  const addFilledRegion = (id: Id): void => {
    const fr = m.filledRegions[id];
    if (!fr || data.filledRegions[id]) return;
    data.filledRegions[id] = cloneData(fr);
    for (const pid of [fr.outerProfileId, ...fr.holeProfileIds]) addProfile(pid);
  };
  const addMaterial = (id: Id | undefined): void => {
    if (id && m.materials[id] && !data.materials[id]) data.materials[id] = cloneData(m.materials[id]);
  };
  const addRevolve = (id: Id): void => {
    const r = m.revolves[id];
    if (!r || data.revolves[id]) return;
    data.revolves[id] = cloneData(r);
    addMaterial(r.materialId);
    for (const sec of r.sections) {
      addProfile(sec.profileId);
      addMaterial(sec.materialId);
    }
  };
  const addMember = (memberId: Id): void => {
    if (m.extrusions[memberId]) addExtrusion(memberId);
    else if (m.revolves[memberId]) addRevolve(memberId);
    else if (m.filledRegions[memberId]) addFilledRegion(memberId);
    else if (m.profiles[memberId]) addProfile(memberId);
  };
  const addGroup = (id: Id): void => {
    const g = m.groups[id];
    if (!g || data.groups[id]) return;
    data.groups[id] = cloneData(g);
    // Capture the instance's shared definition + its members (def-local geometry).
    const def = m.componentDefs[g.defId];
    if (def && !data.componentDefs[def.id]) data.componentDefs[def.id] = cloneData(def);
    for (const mid of def?.memberIds ?? []) addMember(mid);
  };

  // Loose / open-path edges carry their owning open path (closed profiles arrive
  // through their extrusion, never on their own).
  for (const id of refs.edgeIds) {
    const e = m.edges[id];
    if (!e) continue;
    addEdge(id);
    if (e.profileId && m.profiles[e.profileId]?.type === 'openPath') addProfile(e.profileId);
  }
  for (const id of refs.extrusionIds) addExtrusion(id);
  for (const id of refs.revolveIds) addRevolve(id);
  for (const id of refs.wallIds) if (m.walls[id]) data.walls[id] = cloneData(m.walls[id]);
  const addOpening = (o: WallOpening): void => {
    data.openings![o.id] = cloneData(o);
    const type = o.typeId ? m.openingTypes?.[o.typeId] : undefined;
    if (type && !data.openingTypes?.[type.id]) (data.openingTypes ??= {})[type.id] = cloneData(type);
  };
  // Hosted openings travel with their wall (they are meaningless without it).
  for (const o of Object.values(m.openings ?? {})) if (!isFreeOpening(o) && data.walls[o.wallId]) addOpening(o);
  // A free door or window (v118) copies on its own, with its type.
  for (const id of refs.openingIds ?? []) {
    const o = m.openings?.[id];
    if (o && isFreeOpening(o)) addOpening(o);
  }
  for (const id of refs.terrainIds)
    if (m.terrains[id]) {
      data.terrains[id] = cloneData(m.terrains[id]);
      // Region outline profiles (+ their edges, via addProfile) ride along so the
      // paste can remint an independent copy per region.
      for (const r of Object.values(m.terrains[id].regions ?? {}))
        if (r.outlineProfileId) addProfile(r.outlineProfileId);
    }
  for (const id of refs.groupIds) addGroup(id);
  for (const id of refs.filledRegionIds) addFilledRegion(id);
  // A selected text box (v112) carries its outline, as a filled region does.
  for (const id of refs.annotationIds) {
    const a = m.annotations[id];
    if (a?.kind === 'text' && a.boxProfileId && m.profiles[a.boxProfileId]) addProfile(a.boxProfileId);
  }
  // Imported models: the placement snapshot + its shared def (once — many
  // placements of one def carry ONE payload, on the clipboard too).
  for (const id of refs.importedModelIds ?? []) {
    const im = m.importedModels[id];
    if (!im) continue;
    data.importedModels[id] = cloneData(im);
    const def = m.importedModelDefs[im.defId];
    if (def && !data.importedModelDefs[def.id]) data.importedModelDefs[def.id] = cloneData(def);
  }

  // Stairs, beams and columns, rooms, roofs and railings (core/clipboardUnits.ts).
  Object.assign(data, collectUnits(m, refs, (id) => !!data.extrusions[id], (data.openingTypes ??= {}), data.materials));
  // Solids, walls, terrains (with their regions) and imported models bring their
  // materials too, so a paste into another Space keeps their look.
  for (const ex of Object.values(data.extrusions)) addMaterial(ex.materialId);
  for (const w of Object.values(data.walls)) addMaterial(w.materialId);
  for (const t of Object.values(data.terrains)) {
    addMaterial(t.materialId);
    for (const r of Object.values(t.regions ?? {})) addMaterial(r.materialId);
  }
  for (const im of Object.values(data.importedModels)) addMaterial(im.materialId);
  for (const t of Object.values(data.openingTypes ?? {}))
    for (const id of Object.values(t.materials ?? {}))
      if (m.materials[id] && !data.materials[id]) (data.typeMaterials ??= {})[id] = cloneData(m.materials[id]);
  // The images the copied materials draw with travel with them.
  for (const mat of [...Object.values(data.materials), ...Object.values(data.typeMaterials ?? {})]) {
    for (const asset of materialAssets(m, mat)) if (!data.textures?.[asset.id]) (data.textures ??= {})[asset.id] = cloneData(asset);
  }

  // Links / glues only when fully inside the copied geometry.
  const hasEdge = (id: Id): boolean => !!data.edges[id];
  const hasWall = (id: Id): boolean => !!data.walls[id];
  const anchorCopied = (a: Anchor): boolean =>
    a.kind === 'edge' || a.kind === 'vertex' ? hasEdge(a.edgeId) : hasWall(a.wallId);
  for (const [lid, link] of Object.entries(m.links))
    if (hasEdge(link.referenceEdgeId) && hasEdge(link.dependentEdgeId)) data.links[lid] = cloneData(link);
  for (const [gid, glue] of Object.entries(m.glues))
    if (anchorCopied(glue.a) && anchorCopied(glue.b)) data.glues[gid] = cloneData(glue);
  // Fillet links join when the arc + both neighbours are all in the copy.
  for (const [fid, f] of Object.entries(m.filletLinks ?? {}))
    if (hasEdge(f.arcEdgeId) && hasEdge(f.edge1Id) && hasEdge(f.edge2Id))
      data.filletLinks[fid] = cloneData(f);

  // Annotations: explicitly selected, plus any whose every geometry ref is copied.
  const selectedAnno = new Set(refs.annotationIds);
  for (const [aid, a] of Object.entries(m.annotations)) {
    if (selectedAnno.has(aid)) {
      data.annotations[aid] = cloneData(a);
      continue;
    }
    const r = annotationGeoRefs(a);
    if (r.edges.length + r.extrusions.length === 0) continue; // free notes: only when selected
    if (r.edges.every(hasEdge) && r.extrusions.every((id) => !!data.extrusions[id]))
      data.annotations[aid] = cloneData(a);
  }

  return data;
};

/** Whether a clipboard snapshot holds anything pasteable. */
export const clipboardIsEmpty = (data: ClipboardData): boolean =>
  Object.keys(data.edges).length === 0 &&
  Object.keys(data.walls).length === 0 &&
  Object.keys(data.terrains).length === 0 &&
  Object.keys(data.groups).length === 0 &&
  Object.keys(data.extrusions).length === 0 &&
  Object.keys(data.filledRegions).length === 0 &&
  Object.keys(data.revolves).length === 0 &&
  Object.keys(data.importedModels ?? {}).length === 0 &&
  Object.keys(data.annotations).length === 0 &&
  Object.keys(data.openings ?? {}).length === 0 &&
  unitsEmpty(data);

/** The fresh ids of pasted top-level entities, shaped for the store's selection. */
export interface PastedRefs extends UnitRefs {
  edgeIds: Id[];
  extrusionIds: Id[];
  /** Cloned revolves (each with fresh section profiles/edges). */
  revolveIds: Id[];
  wallIds: Id[];
  terrainIds: Id[];
  groupIds: Id[];
  annotationIds: Id[];
  /** Cloned filled regions (each with fresh outer + hole profiles/edges). */
  filledRegionIds: Id[];
  /** Cloned imported 3D models (v61; each a fresh self-contained record). */
  importedModelIds: Id[];
}

const remapAnchor = (a: Anchor, edgeMap: Record<Id, Id>, wallMap: Record<Id, Id>): void => {
  if (a.kind === 'edge' || a.kind === 'vertex') a.edgeId = edgeMap[a.edgeId] ?? a.edgeId;
  else a.wallId = wallMap[a.wallId] ?? a.wallId;
};

/**
 * Paste a {@link ClipboardData} into `m`: every entity is re-created with a fresh
 * id, internal references are remapped, and each placeable's `levelId` is set to
 * `targetLevelId`. Geometry coordinates are untouched (paste in place). Mutates
 * `m`; returns the new top-level ids for selecting the paste (group members are
 * represented by their group, not listed separately).
 *
 * `keepUnitLevels`: stairs, beams and columns, rooms, roofs and railings stay on
 * their source's storey instead (the in-place copy, see {@link cloneAndTransform}).
 * `vary`: how a pasted plant differs from its source (planting/vary.ts).
 */
export const cloneInto = (m: SceneModel, data: ClipboardData, targetLevelId: Id, keepUnitLevels = false, vary: PlantVary = 'none'): PastedRefs => {
  const edgeMap: Record<Id, Id> = {};
  const profileMap: Record<Id, Id> = {};
  const extrusionMap: Record<Id, Id> = {};
  const wallMap: Record<Id, Id> = {};
  const terrainMap: Record<Id, Id> = {};
  const groupMap: Record<Id, Id> = {};
  const defMap: Record<Id, Id> = {};
  const filledRegionMap: Record<Id, Id> = {};
  const revolveMap: Record<Id, Id> = {};
  for (const id of Object.keys(data.edges)) edgeMap[id] = makeId('edge');
  for (const id of Object.keys(data.profiles)) profileMap[id] = makeId('profile');
  for (const id of Object.keys(data.extrusions)) extrusionMap[id] = makeId('extrusion');
  for (const id of Object.keys(data.walls)) wallMap[id] = makeId('wall');
  for (const id of Object.keys(data.terrains)) terrainMap[id] = makeId('terrain');
  for (const id of Object.keys(data.groups)) groupMap[id] = makeId('group');
  for (const id of Object.keys(data.componentDefs)) defMap[id] = makeId('def');
  for (const id of Object.keys(data.filledRegions)) filledRegionMap[id] = makeId('fillregion');
  for (const id of Object.keys(data.revolves)) revolveMap[id] = makeId('revolve');
  // Members of the copied groups' defs: reached through their group, never
  // top level on their own.
  const memberOriginalIds = new Set<Id>();
  for (const g of Object.values(data.groups)) {
    const def = data.componentDefs[g.defId];
    if (def) for (const mid of def.memberIds) memberOriginalIds.add(mid);
  }

  for (const [oldId, e] of Object.entries(data.edges)) {
    const ne: Edge = cloneData(e);
    ne.id = edgeMap[oldId];
    if (ne.profileId) ne.profileId = profileMap[ne.profileId] ?? ne.profileId;
    m.edges[ne.id] = ne;
  }
  for (const [oldId, p] of Object.entries(data.profiles)) {
    const np: Profile = cloneData(p);
    np.id = profileMap[oldId];
    np.edgeIds = np.edgeIds.map((id) => edgeMap[id] ?? id);
    if (np.type === 'openPath') np.levelId = targetLevelId;
    m.profiles[np.id] = np;
  }
  for (const [oldId, ex] of Object.entries(data.extrusions)) {
    const nx: Extrusion = cloneData(ex);
    nx.id = extrusionMap[oldId];
    // A footing follows one host (v99): the copy pastes as a plain solid.
    if (nx.part === 'footing') {
      delete nx.part;
      delete nx.footing;
    }
    nx.outerProfileId = profileMap[nx.outerProfileId] ?? nx.outerProfileId;
    nx.holeProfileIds = nx.holeProfileIds.map((id) => profileMap[id] ?? id);
    nx.levelId = targetLevelId;
    m.extrusions[nx.id] = nx;
  }
  // Filled regions: remap outer + hole profiles (shared fill/pen/lineType refs are
  // kept as-is), re-home to the target storey. Their profile edges rode in via
  // addProfile, so the clone is a complete, independent region.
  for (const [oldId, fr] of Object.entries(data.filledRegions)) {
    const nfr: FilledRegion = cloneData(fr);
    nfr.id = filledRegionMap[oldId];
    nfr.outerProfileId = profileMap[nfr.outerProfileId] ?? nfr.outerProfileId;
    nfr.holeProfileIds = nfr.holeProfileIds.map((id) => profileMap[id] ?? id);
    // A member fill has no storey of its own (its group's storey governs it).
    if (memberOriginalIds.has(oldId)) delete nfr.levelId;
    else nfr.levelId = targetLevelId;
    m.filledRegions[nfr.id] = nfr;
  }
  // Revolves: remap section profiles, re-home to the target storey; the axis
  // fields are plain coordinates (paste is in place). Referenced materials are
  // re-seeded under their original ids when the target model lacks them (same
  // stable-id convention as placeRevolve), so section looks never dangle.
  // A re-seeded material brings its texture image (reused when the target
  // already holds the same image).
  const seeded: SurfaceMaterial[] = [];
  for (const mat of Object.values(data.materials)) {
    if (!m.materials[mat.id]) seeded.push((m.materials[mat.id] = cloneData(mat)));
  }
  adoptMaterialTextures(m, data.textures, seeded);
  for (const [oldId, r] of Object.entries(data.revolves)) {
    const nr: RevolveSolid = cloneData(r);
    nr.id = revolveMap[oldId];
    nr.sections = nr.sections.map((sec) => ({ ...sec, profileId: profileMap[sec.profileId] ?? sec.profileId }));
    nr.levelId = targetLevelId;
    m.revolves[nr.id] = nr;
  }
  // Stairs, beams and columns, rooms, roofs and railings; a pasted wall's roof link
  // follows a roof pasted with it.
  const units = cloneUnits(m, data, targetLevelId, extrusionMap, keepUnitLevels, vary);
  for (const [oldId, w] of Object.entries(data.walls)) {
    const nw: Wall = cloneData(w);
    nw.id = wallMap[oldId];
    nw.levelId = targetLevelId;
    if (nw.topRoofId && units.roofMap[nw.topRoofId]) nw.topRoofId = units.roofMap[nw.topRoofId];
    // A roof link (v92) holds only on the roof's own storey in this model.
    const roof = nw.topRoofId ? m.roofs?.[nw.topRoofId] : undefined;
    if (nw.topRoofId && (!roof || (roofHomeLevel(m, roof)?.id ?? LEVEL_0_ID) !== targetLevelId)) delete nw.topRoofId;
    m.walls[nw.id] = nw;
  }
  // Openings re-host on their wall's clone (segIndex/distance are wall-relative,
  // so an in-place paste needs nothing else). A free one (v118) lands on the
  // target storey (its own, for an in-place copy), at its own point.
  const bringType = (typeId: Id): void => {
    const type = data.openingTypes?.[typeId];
    if (type && !m.openingTypes?.[type.id]) pasteOpeningType(m, cloneData(type), { ...data.materials, ...data.typeMaterials }, data.textures);
  };
  for (const roofId of units.roofIds) for (const o of m.roofs?.[roofId]?.openings ?? []) if (o.typeId) bringType(o.typeId);
  const openingMap: Record<Id, Id> = {};
  const freeOpeningIds: Id[] = [];
  for (const [oldId, o] of Object.entries(data.openings ?? {})) {
    let no: WallOpening;
    if (isFreeOpening(o)) {
      const levelId = keepUnitLevels && m.levels[o.levelId] ? o.levelId : targetLevelId;
      no = { ...cloneData(o), id: makeId('opening'), levelId };
      if (no.layerId && !m.layers[no.layerId]) delete no.layerId;
      freeOpeningIds.push(no.id);
    } else {
      const wallId = wallMap[o.wallId];
      if (!wallId) continue;
      no = { ...cloneData(o), id: makeId('opening'), wallId };
    }
    openingMap[oldId] = no.id;
    (m.openings ??= {})[no.id] = no;
    // Its type joins the target when the target has none of that id (a model
    // that already holds the type keeps its own, possibly newer, snapshot).
    if (no.typeId) bringType(no.typeId);
  }
  // Imported models: defs paste by REFERENCE — a def already in the target
  // model (same id ⇒ same immutable content, or same content rev from a
  // different session) is reused, so pasting N copies never multiplies the
  // heavy payload. Only a genuinely foreign def is inserted.
  const defIdMap: Record<Id, Id> = {};
  for (const [oldId, def] of Object.entries(data.importedModelDefs ?? {})) {
    if (m.importedModelDefs[oldId]) {
      defIdMap[oldId] = oldId;
      continue;
    }
    const byRev = Object.values(m.importedModelDefs).find((d) => d.rev === def.rev && d.format === def.format);
    if (byRev) {
      defIdMap[oldId] = byRev.id;
    } else {
      m.importedModelDefs[oldId] = cloneData(def);
      defIdMap[oldId] = oldId;
    }
  }
  const importedMap: Record<Id, Id> = {};
  for (const [oldId, im] of Object.entries(data.importedModels ?? {})) {
    const ni: ImportedModel = cloneData(im);
    ni.id = makeId('imodel');
    importedMap[oldId] = ni.id;
    ni.defId = defIdMap[ni.defId] ?? ni.defId;
    ni.levelId = targetLevelId;
    m.importedModels[ni.id] = ni;
  }
  for (const [oldId, t] of Object.entries(data.terrains)) {
    const nt: Terrain = cloneData(t);
    nt.id = terrainMap[oldId];
    nt.levelId = targetLevelId;
    // Region outline profiles were copied + reminted above — point each region at
    // its fresh profile so the paste never shares edges with the source terrain.
    for (const r of Object.values(nt.regions ?? {}))
      if (r.outlineProfileId) r.outlineProfileId = profileMap[r.outlineProfileId] ?? r.outlineProfileId;
    m.terrains[nt.id] = nt;
  }
  // Each copied group's definition is re-created with a fresh id + remapped members
  // (paste = a unique copy, not a link back to the source instance).
  for (const [oldId, def] of Object.entries(data.componentDefs)) {
    const nd: ComponentDef = cloneData(def);
    nd.id = defMap[oldId];
    nd.memberIds = nd.memberIds.map(
      (id) => filledRegionMap[id] ?? extrusionMap[id] ?? revolveMap[id] ?? profileMap[id] ?? id,
    );
    m.componentDefs[nd.id] = nd;
  }
  for (const [oldId, g] of Object.entries(data.groups)) {
    const ng: Group = cloneData(g);
    ng.id = groupMap[oldId];
    ng.defId = defMap[g.defId] ?? g.defId;
    ng.levelId = targetLevelId;
    m.groups[ng.id] = ng;
  }
  const linkMap: Record<Id, Id> = {}; // old link id → pasted link id (for variable rebinding)
  for (const [oldLinkId, link] of Object.entries(data.links)) {
    const nl: Link = cloneData(link);
    nl.id = makeId('link');
    linkMap[oldLinkId] = nl.id;
    nl.referenceEdgeId = edgeMap[nl.referenceEdgeId] ?? nl.referenceEdgeId;
    nl.dependentEdgeId = edgeMap[nl.dependentEdgeId] ?? nl.dependentEdgeId;
    // A link-distance variable ref (v47) follows its owner's pasted id — the
    // paste is a fully independent parametric copy. An owner that wasn't part
    // of the copy leaves the ref dangling-safe (linkVariableValue falls back).
    // Group owners (v56 placed objects) remap too — they carry variable tables
    // just like revolves/extrusions and were silently skipped before, leaving
    // the copy showing the variable's NAME while resolving the stale fallback.
    if (nl.distanceVariable?.ownerId) {
      const oid = nl.distanceVariable.ownerId;
      const no = revolveMap[oid] ?? extrusionMap[oid] ?? groupMap[oid];
      if (no) nl.distanceVariable = { ...nl.distanceVariable, ownerId: no };
    } else if (nl.distanceVariable) {
      // Model-scoped variable (a revolve/object editor's own table): the table
      // is SHARED, not copied — so the pasted link joins the same variable by
      // gaining its own binding (both links then read the same length). If the
      // paste landed in a model without that variable, drop the ref cleanly so
      // the link reads as Fixed instead of showing a phantom name.
      const v = m.variables?.[nl.distanceVariable.varId];
      if (v) v.bindings.push({ target: 'linkDistance', linkId: nl.id });
      else delete nl.distanceVariable;
    }
    m.links[nl.id] = nl;
  }
  const filletMap: Record<Id, Id> = {}; // old fillet id → pasted fillet id
  for (const [oldFid, f] of Object.entries(data.filletLinks ?? {})) {
    const nf: FilletLink = cloneData(f);
    nf.id = makeId('fillet');
    filletMap[oldFid] = nf.id;
    nf.arcEdgeId = edgeMap[nf.arcEdgeId] ?? nf.arcEdgeId;
    nf.edge1Id = edgeMap[nf.edge1Id] ?? nf.edge1Id;
    nf.edge2Id = edgeMap[nf.edge2Id] ?? nf.edge2Id;
    if (nf.radiusVariable?.ownerId) {
      const oid = nf.radiusVariable.ownerId;
      const no = revolveMap[oid] ?? extrusionMap[oid] ?? groupMap[oid];
      if (no) nf.radiusVariable = { ...nf.radiusVariable, ownerId: no };
    } else if (nf.radiusVariable) {
      // Model-scoped radius variable: same shared-table treatment as links.
      const v = m.variables?.[nf.radiusVariable.varId];
      if (v) v.bindings.push({ target: 'filletRadius', filletId: nf.id });
      else delete nf.radiusVariable;
    }
    (m.filletLinks ??= {})[nf.id] = nf;
  }
  // The pasted owners' variables point at the pasted links / fillets / edges.
  // A link/fillet binding whose target was NOT part of the copy (its other
  // endpoint stayed behind, so collectClipboard dropped it) is removed instead
  // of kept: on the clone it could only ever dangle at the ORIGINAL's ids.
  const rebindLinkVariables = (vars: Record<Id, Variable> | undefined) => {
    for (const v of Object.values(vars ?? {})) {
      v.bindings = v.bindings.flatMap((b): VariableTarget[] => {
        if (b.target === 'linkDistance')
          return linkMap[b.linkId] ? [{ target: 'linkDistance', linkId: linkMap[b.linkId] }] : [];
        if (b.target === 'filletRadius')
          return filletMap[b.filletId] ? [{ target: 'filletRadius', filletId: filletMap[b.filletId] }] : [];
        if ((b.target === 'arcRadius' || b.target === 'arcSweep') && edgeMap[b.edgeId])
          return [{ target: b.target, edgeId: edgeMap[b.edgeId] }];
        return [b];
      });
    }
  };
  for (const oldId of Object.keys(data.revolves)) rebindLinkVariables(m.revolves[revolveMap[oldId]]?.variables);
  for (const oldId of Object.keys(data.extrusions)) rebindLinkVariables(m.extrusions[extrusionMap[oldId]]?.variables);
  // Placed-object groups (v56) carry variable tables too — they were skipped
  // before, so a copied object's variable kept driving the ORIGINAL's link ids.
  for (const oldId of Object.keys(data.groups)) rebindLinkVariables(m.groups[groupMap[oldId]]?.variables);
  for (const glue of Object.values(data.glues)) {
    const gg: GlueLink = cloneData(glue);
    gg.id = makeId('glue');
    remapAnchor(gg.a, edgeMap, wallMap);
    remapAnchor(gg.b, edgeMap, wallMap);
    m.glues[gg.id] = gg;
  }
  const annotationIds: Id[] = [];
  for (const a of Object.values(data.annotations)) {
    // A note or dimension hosted on a section view (v86) pastes only where
    // that view exists: elsewhere its (h, v) point would show nowhere.
    if (hostOf(a) && !isHostView(m, hostOf(a))) continue;
    const na: Annotation = cloneData(a);
    na.id = makeId('anno');
    // A plan annotation on one storey lands on the target storey (a hosted one
    // keeps its view, and a level marker the storey it follows).
    if (!hostOf(na) && 'levelId' in na && na.levelId) na.levelId = targetLevelId;
    // An element tag names the copied element. Copied without it, the tag keeps
    // its element where that shows on the target storey, else it is left out.
    if (na.kind === 'elementTag') {
      const { kind, id } = na.target;
      const copiedOf: Record<typeof kind, Record<Id, Id>> = {
        wall: wallMap,
        opening: openingMap,
        stair: units.stairMap,
        structural: units.structuralMap,
        room: units.roomMap,
        roof: units.roofMap,
      };
      const copied = copiedOf[kind]?.[id];
      if (copied) na.target = { kind, id: copied };
      else if (!hostOf(na) && !tagTargetOnLevel(m, na.target, targetLevelId)) continue;
    }
    if (na.kind === 'dimension') {
      if (na.a.edgeId) na.a.edgeId = edgeMap[na.a.edgeId] ?? na.a.edgeId;
      if (na.b.edgeId) na.b.edgeId = edgeMap[na.b.edgeId] ?? na.b.edgeId;
    } else if (na.kind === 'area' || na.kind === 'tag') {
      na.extrusionId = extrusionMap[na.extrusionId] ?? na.extrusionId;
    } else if (na.kind === 'text' && na.boxProfileId) {
      // The copy's box is its own copied outline; a note copied without it pastes free.
      const pid = profileMap[na.boxProfileId];
      if (pid) na.boxProfileId = pid;
      else delete na.boxProfileId;
    }
    m.annotations[na.id] = na;
    annotationIds.push(na.id);
  }

  // Selection refs: top-level only (group members are reached via their group).
  const extrusionIds: Id[] = [];
  for (const oldId of Object.keys(data.extrusions)) if (!memberOriginalIds.has(oldId)) extrusionIds.push(extrusionMap[oldId]);
  const revolveIds: Id[] = [];
  for (const oldId of Object.keys(data.revolves)) if (!memberOriginalIds.has(oldId)) revolveIds.push(revolveMap[oldId]);

  const topOpenPaths = new Set<Id>();
  for (const [oldId, p] of Object.entries(data.profiles))
    if (p.type === 'openPath' && !memberOriginalIds.has(oldId)) topOpenPaths.add(oldId);
  const edgeIds: Id[] = [];
  for (const [oldId, e] of Object.entries(data.edges))
    if (!e.profileId || topOpenPaths.has(e.profileId)) edgeIds.push(edgeMap[oldId]);

  return {
    edgeIds,
    extrusionIds,
    revolveIds,
    wallIds: Object.values(wallMap),
    terrainIds: Object.values(terrainMap),
    groupIds: Object.values(groupMap),
    annotationIds,
    filledRegionIds: Object.entries(filledRegionMap)
      .filter(([oldId]) => !memberOriginalIds.has(oldId))
      .map(([, id]) => id),
    importedModelIds: Object.values(importedMap),
    stairIds: units.stairIds,
    structuralIds: units.structuralIds,
    roomIds: units.roomIds,
    roofIds: units.roofIds,
    railingIds: units.railingIds,
    openingIds: freeOpeningIds,
    freeformIds: units.freeformIds,
    plantIds: units.plantIds,
    plantingAreaIds: units.plantingAreaIds,
    lampIds: units.lampIds,
  };
};

/**
 * Clone `refs` in place (fresh ids, same coords, same storey), then apply `op` to
 * the **clones** — leaving the originals untouched. The engine behind the Move /
 * Rotate / Mirror "+ Copy" variants: a move-copy drops a duplicate offset by the
 * delta, etc. Returns the new top-level ids (for selecting the copy). Mutates `m`.
 *
 * `intoGroupId`: the open group context the copy is made in, if any. Clones made
 * inside a group must belong to that group (dev-note bug: they landed top-level,
 * outside the group and in the wrong frame) — every member-able clone (lines,
 * solids, lathe solids, fills; defs hold nothing else) is adopted into that group's def, so
 * it renders, picks and moves with the group like the originals. Editing a
 * shared def this way updates every instance — same rule as any in-group edit.
 */
export const cloneAndTransform = (
  m: SceneModel,
  refs: SelectionRefs,
  op: TransformOp,
  targetLevelId: Id,
  intoGroupId: Id | null = null,
  vary: PlantVary = 'none',
): PastedRefs => {
  const data = collectClipboard(m, refs, targetLevelId);
  // Placed elements keep their own storey: a column spanning storeys, picked on
  // another storey or in 3D, copies with the span it has.
  const pasted = cloneInto(m, data, targetLevelId, true, vary);
  transformSelection(m, pasted, op);
  const group = intoGroupId ? m.groups[intoGroupId] : undefined;
  if (group) adoptPastedIntoDef(m, pasted, group);
  return pasted;
};

/**
 * Adopt a paste made inside an open group into that group's def, so the clones
 * render, pick and move with the group like the originals (dev-note bug: they
 * landed top-level, outside the group and in the wrong frame). Def members are
 * solids (extrusion ids), lathe solids (revolve ids), fills (filled-region ids)
 * and open-path PROFILE ids — never bare edges (memberEdgeIds resolves an edge
 * id to nothing) — so pasted polyline edges map to their cloned profile,
 * dedup'd. A fill drawn in a group has no storey of its own (the group's
 * storey governs it), so an adopted fill drops the one the paste gave it.
 * Editing a shared def this way updates every instance — same rule as any
 * in-group edit. Mutates `m`.
 */
export const adoptPastedIntoDef = (m: SceneModel, pasted: PastedRefs, group: Group): void => {
  const memberIds = new Set<Id>([...pasted.extrusionIds, ...pasted.revolveIds, ...pasted.filledRegionIds]);
  for (const id of pasted.edgeIds) {
    const pid = m.edges[id]?.profileId;
    if (pid && m.profiles[pid]?.type === 'openPath') memberIds.add(pid);
  }
  for (const id of pasted.filledRegionIds) {
    const fr = m.filledRegions[id];
    if (fr) delete fr.levelId;
  }
  for (const id of memberIds) addMemberToDef(m, group, id);
};

/**
 * The part of a paste a group def can hold (lines, solids, lathe solids, fills,
 * see {@link adoptPastedIntoDef}). Only this part lives in a group's local frame:
 * every other kind stays top level in world coordinates wherever it was copied
 * or pasted, so a paste with a group open re-frames only this part.
 */
export const groupMemberPart = (pasted: PastedRefs): PastedRefs => ({
  edgeIds: pasted.edgeIds,
  extrusionIds: pasted.extrusionIds,
  revolveIds: pasted.revolveIds,
  wallIds: [],
  terrainIds: [],
  groupIds: [],
  annotationIds: [],
  filledRegionIds: pasted.filledRegionIds,
  importedModelIds: [],
});

/**
 * Re-frame a paste whose clipboard was copied in a different editing frame:
 * clipboard coordinates are in the **source** frame (a group's local frame, or
 * world at top level), and the paste must read in the **target** frame so it
 * lands where the copy visually was. The composite `F2⁻¹ ∘ F1` of two rigid
 * transforms is rigid, so it applies as a rotate about the origin by (r1 − r2)
 * followed by a translate of `R(−r2)·(t1 − t2)` — both via `transformSelection`,
 * which already moves every pasted kind. Identity frames (top level / a deleted
 * source group) pass `undefined`. Mutates `m`.
 */
export const reframePasted = (
  m: SceneModel,
  pasted: PastedRefs,
  source: Transform | undefined,
  target: Transform | undefined,
): void => {
  const r1 = source?.rotation ?? 0;
  const r2 = target?.rotation ?? 0;
  const t1 = source?.position ?? [0, 0];
  const t2 = target?.position ?? [0, 0];
  const deg = ((r1 - r2) * 180) / Math.PI;
  if (deg !== 0) transformSelection(m, pasted, { kind: 'rotate', pivot: [0, 0], deg });
  const c = Math.cos(-r2);
  const s = Math.sin(-r2);
  const dx = c * (t1[0] - t2[0]) - s * (t1[1] - t2[1]);
  const dy = s * (t1[0] - t2[0]) + c * (t1[1] - t2[1]);
  if (dx !== 0 || dy !== 0) transformSelection(m, pasted, { kind: 'translate', dx, dy });
};
