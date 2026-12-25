/**
 * Copy and paste of the placed elements a selection can hold beside lines,
 * solids, walls, terrains, groups and notes: stairs, beams and columns, rooms,
 * roofs, railings, free forms, plants, planting areas and lamps. The snapshot and paste rules of core/clipboard.ts apply:
 * fresh ids, the target storey as home, coordinates unchanged. A free form holds
 * world heights, so its copy is raised by the difference between the two storeys.
 *
 * A railing on a stair or a slab goes with its host, as a door goes with its
 * wall: it is copied when its host is, and not on its own.
 */
import { cloneData } from './cloneData';
import { makeId } from './model';
import { freeformHomeElevation, raiseFreeform } from './freeform/storey';
import {
  type SceneModel,
  type Id,
  type Stair,
  type StructuralMember,
  type Room,
  type Roof,
  type Railing,
  type Freeform,
  type Plant,
  type PlantingArea,
  type Lamp,
  type OpeningObjectType,
  type SectionProfile,
  type StairStyle,
  type SurfaceMaterial,
} from './types';
import type { UnitRefs } from './transformUnits';
import { varyPlant, type PlantVary } from './planting/vary';

/** The placed elements of a clipboard snapshot, keyed by original id (absent on older snapshots). */
export interface UnitClipboard {
  stairs?: Record<Id, Stair>;
  structuralMembers?: Record<Id, StructuralMember>;
  rooms?: Record<Id, Room>;
  roofs?: Record<Id, Roof>;
  railings?: Record<Id, Railing>;
  freeforms?: Record<Id, Freeform>;
  /** Each copied free form's home storey elevation at the copy (its vertices are world heights). */
  freeformElevations?: Record<Id, number>;
  plants?: Record<Id, Plant>;
  plantingAreas?: Record<Id, PlantingArea>;
  lamps?: Record<Id, Lamp>;
  /** The section profiles the copied beams and columns use (seeded on paste where the target lacks them). */
  sectionProfiles?: Record<Id, SectionProfile>;
  /** The stair styles the copied stairs use (seeded on paste where the target lacks them). */
  stairStyles?: Record<Id, StairStyle>;
}

/**
 * Snapshot the selected stairs, members, rooms, roofs and free railings, plus
 * the railings their copied hosts carry, with the section profiles and stair
 * styles they use. Their materials go into `materials` and skylight types into
 * `openingTypes` (the snapshot's shared tables, re-seeded on paste).
 */
export const collectUnits = (
  m: SceneModel,
  refs: UnitRefs,
  copiedExtrusion: (id: Id) => boolean,
  openingTypes: Record<Id, OpeningObjectType>,
  materials: Record<Id, SurfaceMaterial>,
): UnitClipboard => {
  const out: Required<UnitClipboard> = {
    stairs: {}, structuralMembers: {}, rooms: {}, roofs: {}, railings: {}, freeforms: {}, freeformElevations: {}, plants: {}, plantingAreas: {}, lamps: {}, sectionProfiles: {}, stairStyles: {},
  };
  const addMaterial = (id: Id | undefined): void => {
    if (id && m.materials[id] && !materials[id]) materials[id] = cloneData(m.materials[id]);
  };
  for (const id of refs.stairIds ?? []) {
    const s = m.stairs?.[id];
    if (!s) continue;
    out.stairs[id] = cloneData(s);
    for (const mat of Object.values(s.materials ?? {})) addMaterial(mat);
    const style = s.styleId ? m.stairStyles?.[s.styleId] : undefined;
    if (style) out.stairStyles[style.id] = cloneData(style);
  }
  for (const id of refs.structuralIds ?? []) {
    const x = m.structuralMembers?.[id];
    if (!x) continue;
    out.structuralMembers[id] = cloneData(x);
    const profile = x.sectionProfileId ? m.sectionProfiles?.[x.sectionProfileId] : undefined;
    if (profile) out.sectionProfiles[profile.id] = cloneData(profile);
    addMaterial(x.materialId);
  }
  for (const id of refs.roomIds ?? []) if (m.rooms?.[id]) out.rooms[id] = cloneData(m.rooms[id]);
  for (const id of refs.roofIds ?? []) {
    const r = m.roofs?.[id];
    if (!r) continue;
    out.roofs[id] = cloneData(r);
    addMaterial(r.materialId);
    // Skylight types ride along so a paste into another model keeps them typed.
    for (const o of r.openings ?? []) {
      const type = o.typeId ? m.openingTypes?.[o.typeId] : undefined;
      if (type && !openingTypes[type.id]) openingTypes[type.id] = cloneData(type);
    }
  }
  const selected = new Set(refs.railingIds ?? []);
  for (const r of Object.values(m.railings ?? {})) {
    const h = r.host;
    const take = !h ? selected.has(r.id) : h.kind === 'stair' ? !!out.stairs[h.stairId] : copiedExtrusion(h.extrusionId);
    if (!take) continue;
    out.railings[r.id] = cloneData(r);
    addMaterial(r.materialId);
    addMaterial(r.panelMaterialId);
  }
  for (const id of refs.freeformIds ?? []) {
    const ff = m.freeforms?.[id];
    if (!ff) continue;
    out.freeforms[id] = cloneData(ff);
    out.freeformElevations[id] = freeformHomeElevation(m, ff);
    addMaterial(ff.materialId);
  }
  for (const id of refs.plantIds ?? []) if (m.plants?.[id]) out.plants[id] = cloneData(m.plants[id]);
  for (const id of refs.plantingAreaIds ?? []) if (m.plantingAreas?.[id]) out.plantingAreas[id] = cloneData(m.plantingAreas[id]);
  for (const id of refs.lampIds ?? []) if (m.lamps?.[id]) out.lamps[id] = cloneData(m.lamps[id]);
  return out;
};

/** True when the snapshot holds any placed element. */
export const unitsEmpty = (c: UnitClipboard): boolean =>
  [c.stairs, c.structuralMembers, c.rooms, c.roofs, c.railings, c.freeforms, c.plants, c.plantingAreas, c.lamps].every((t) => Object.keys(t ?? {}).length === 0);

/**
 * The pasted ids, the roof map the pasted walls re-link their tops through, and
 * the old-to-new maps a pasted element tag re-targets through.
 */
export interface PastedUnits extends Required<Omit<UnitRefs, 'openingIds'>> {
  roofMap: Record<Id, Id>;
  stairMap: Record<Id, Id>;
  structuralMap: Record<Id, Id>;
  roomMap: Record<Id, Id>;
}

/**
 * Paste the snapshot's placed elements into `m` on `targetLevelId`; `extrusionMap` re-hosts slab railings.
 * `keepLevels`: each clone stays on its source's storey instead (the in-place copy of Move, Rotate and
 * Mirror, where a column spanning storeys, picked on another storey or in 3D, keeps its span). A hosted
 * railing then follows its host: a stair's railing its stair, a slab's railing the slab's paste storey.
 * `vary`: how a copied plant differs from its source ({@link varyPlant}; absent = an exact copy).
 */
export const cloneUnits = (
  m: SceneModel,
  c: UnitClipboard,
  targetLevelId: Id,
  extrusionMap: Record<Id, Id>,
  keepLevels = false,
  vary: PlantVary = 'none',
): PastedUnits => {
  const level = (src: { levelId?: Id }): Id => (keepLevels && src.levelId ? src.levelId : targetLevelId);
  const stairMap: Record<Id, Id> = {};
  const out: PastedUnits = {
    stairIds: [], structuralIds: [], roomIds: [], roofIds: [], railingIds: [], freeformIds: [], plantIds: [], plantingAreaIds: [], lampIds: [],
    roofMap: {}, stairMap, structuralMap: {}, roomMap: {},
  };
  // Section profiles and stair styles join the target under their own ids when
  // it has none of that id (a target that has one keeps its own), as materials
  // and opening types do; the pasted elements then never point at nothing.
  for (const p of Object.values(c.sectionProfiles ?? {})) if (!m.sectionProfiles?.[p.id]) (m.sectionProfiles ??= {})[p.id] = cloneData(p);
  for (const st of Object.values(c.stairStyles ?? {})) if (!m.stairStyles?.[st.id]) (m.stairStyles ??= {})[st.id] = cloneData(st);
  for (const [oldId, s] of Object.entries(c.stairs ?? {})) {
    const ns: Stair = { ...cloneData(s), id: makeId('stair'), levelId: level(s) };
    if (ns.styleId && !m.stairStyles?.[ns.styleId]) delete ns.styleId;
    (m.stairs ??= {})[ns.id] = ns;
    stairMap[oldId] = ns.id;
    out.stairIds.push(ns.id);
  }
  for (const [oldId, x] of Object.entries(c.structuralMembers ?? {})) {
    const nx: StructuralMember = { ...cloneData(x), id: makeId(x.kind), levelId: level(x) };
    (m.structuralMembers ??= {})[nx.id] = nx;
    out.structuralMap[oldId] = nx.id;
    out.structuralIds.push(nx.id);
  }
  for (const [oldId, r] of Object.entries(c.rooms ?? {})) {
    const nr: Room = { ...cloneData(r), id: makeId('room'), levelId: level(r) };
    (m.rooms ??= {})[nr.id] = nr;
    out.roomMap[oldId] = nr.id;
    out.roomIds.push(nr.id);
  }
  for (const [oldId, r] of Object.entries(c.roofs ?? {})) {
    const nr: Roof = { ...cloneData(r), id: makeId('roof'), levelId: level(r) };
    (m.roofs ??= {})[nr.id] = nr;
    out.roofMap[oldId] = nr.id;
    out.roofIds.push(nr.id);
  }
  for (const r of Object.values(c.railings ?? {})) {
    const nr: Railing = { ...cloneData(r), id: makeId('railing'), levelId: level(r) };
    const h = nr.host;
    const hostStair = h?.kind === 'stair' ? c.stairs?.[h.stairId] : undefined;
    if (hostStair) nr.levelId = level(hostStair);
    else if (h?.kind === 'slab') nr.levelId = targetLevelId;
    if (h?.kind === 'stair') nr.host = { ...h, stairId: stairMap[h.stairId] ?? h.stairId };
    else if (h?.kind === 'slab') nr.host = { ...h, extrusionId: extrusionMap[h.extrusionId] ?? h.extrusionId };
    (m.railings ??= {})[nr.id] = nr;
    out.railingIds.push(nr.id);
  }
  // A free form's vertices are world coordinates: the copy keeps its plan place and, as a
  // pasted slab does, its height above the floor of the storey it lands on.
  for (const [oldId, ff] of Object.entries(c.freeforms ?? {})) {
    const home = level(ff);
    const was = c.freeformElevations?.[oldId] ?? freeformHomeElevation(m, ff);
    const dz = freeformHomeElevation(m, { levelId: home }) - was;
    const nf: Freeform = { ...raiseFreeform(cloneData(ff), dz), id: makeId('freeform'), levelId: home };
    (m.freeforms ??= {})[nf.id] = nf;
    out.freeformIds.push(nf.id);
  }
  // What a plant stands on and how high that is are read from the model it lands in (planting/ground.ts): its copy needs no raise.
  for (const p of Object.values(c.plants ?? {})) {
    const np: Plant = varyPlant({ ...cloneData(p), id: makeId('plant'), levelId: level(p) }, vary);
    (m.plants ??= {})[np.id] = np;
    out.plantIds.push(np.id);
  }
  for (const a of Object.values(c.plantingAreas ?? {})) {
    const na: PlantingArea = { ...cloneData(a), id: makeId('plantingArea'), levelId: level(a) };
    (m.plantingAreas ??= {})[na.id] = na;
    out.plantingAreaIds.push(na.id);
  }
  // A lamp's height is above its storey: the copy hangs as high over the one it lands on.
  for (const l of Object.values(c.lamps ?? {})) {
    const nl: Lamp = { ...cloneData(l), id: makeId('lamp'), levelId: level(l) };
    (m.lamps ??= {})[nl.id] = nl;
    out.lampIds.push(nl.id);
  }
  return out;
};
