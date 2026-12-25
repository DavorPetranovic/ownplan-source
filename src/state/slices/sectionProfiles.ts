/**
 * Section profiles (v82, UI: Profiles): the attribute's CRUD, catalogue import
 * and "profile from selection". Every edit is one labelled, undoable commit.
 * A profile edit that could not be drawn is refused (no change); the default
 * profile cannot be deleted, and members using a deleted profile fall back to it.
 */
import { cloneData } from '@core/cloneData';
import {
  DEFAULT_SECTION_PROFILE_ID,
  PROFILE_ARC_TOL_MM,
  customSectionFromRings,
  freeSectionProfileName,
  makeId,
  patchedSectionProfile,
  profileRing,
  sectionProfileFromCatalogue,
  sectionProfileRings,
  type SceneModel,
  type SectionProfile,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

type SectionProfilesSlice = Pick<
  AppState,
  | 'addSectionProfile'
  | 'duplicateSectionProfile'
  | 'updateSectionProfile'
  | 'deleteSectionProfile'
  | 'importCatalogueProfile'
  | 'sectionProfileFromSelection'
>;

/** A closed outline read from the model: outer ring, hole rings and a name. */
export interface ClosedRings {
  outer: Vec2[];
  holes: Vec2[][];
  name: string;
}

/** The closed outline of one filled region or extrusion (arcs at the profile tolerance), or null. */
const elementClosedRings = (
  m: SceneModel,
  el: { outerProfileId: string; holeProfileIds?: string[]; name?: unknown } | undefined,
): ClosedRings | null => {
  if (!el) return null;
  const outer = profileRing(m, el.outerProfileId, PROFILE_ARC_TOL_MM);
  if (outer.length < 3) return null;
  const holes = (el.holeProfileIds ?? []).map((h) => profileRing(m, h, PROFILE_ARC_TOL_MM)).filter((r) => r.length >= 3);
  const name = el.name;
  return { outer, holes, name: typeof name === 'string' && name.trim() ? name.trim() : 'Custom profile' };
};

/** Every closed outline a model holds: its filled regions, then its extrusions (the profile editor reads these). */
export const closedRingsOf = (m: SceneModel): ClosedRings[] => {
  const out: ClosedRings[] = [];
  for (const fr of Object.values(m.filledRegions ?? {})) {
    const r = elementClosedRings(m, fr);
    if (r) out.push(r);
  }
  for (const ex of Object.values(m.extrusions ?? {})) {
    const r = elementClosedRings(m, ex);
    if (r) out.push(r);
  }
  return out;
};

/** The closed outline (outer + holes) of the selected filled region or extrusion, or null. */
export const selectedClosedRings = (s: Pick<AppState, 'model' | 'selectedFilledRegionId' | 'selectedExtrusionId' | 'multiSelection'>): ClosedRings | null => {
  const m: SceneModel = s.model;
  const one =
    (s.selectedFilledRegionId && { kind: 'filledRegion' as const, id: s.selectedFilledRegionId }) ||
    (s.selectedExtrusionId && { kind: 'extrusion' as const, id: s.selectedExtrusionId }) ||
    s.multiSelection.find((r) => r.kind === 'filledRegion' || r.kind === 'extrusion') ||
    null;
  if (!one) return null;
  return elementClosedRings(m, one.kind === 'filledRegion' ? m.filledRegions[one.id] : m.extrusions[one.id]);
};

/** "<name>", or "<name> 2", "<name> 3" ... when the name is taken. */
const freeName = freeSectionProfileName;

export const createSectionProfilesSlice: StoreSlice<SectionProfilesSlice> = (_set, get, commit) => ({
  addSectionProfile: (spec) => {
    const id = makeId('sp');
    const base: SectionProfile = { id, name: freeName(get().model, 'Profile'), shape: 'rectangle', dims: { d: 100, b: 50 } };
    // A name given is kept as given; otherwise the next free "Profile N".
    const rec = spec ? patchedSectionProfile(base, spec) : base;
    if (!rec) return '';
    commit((m) => {
      if (!m.sectionProfiles) m.sectionProfiles = {};
      m.sectionProfiles[id] = rec;
      return m;
    }, 'profile.add');
    return id;
  },

  duplicateSectionProfile: (srcId) => {
    const src = get().model.sectionProfiles?.[srcId];
    if (!src) return '';
    const id = makeId('sp');
    commit((m) => {
      m.sectionProfiles[id] = { ...cloneData(src), id, name: freeName(m, `${src.name} copy`) };
      return m;
    }, 'profile.add');
    return id;
  },

  updateSectionProfile: (id, patch) => {
    const cur = get().model.sectionProfiles?.[id];
    if (!cur || !patch) return;
    const next = patchedSectionProfile(cur, patch);
    if (!next) return;
    commit((m) => {
      m.sectionProfiles[id] = next;
      return m;
    }, 'profile.update');
  },

  deleteSectionProfile: (id) => {
    if (id === DEFAULT_SECTION_PROFILE_ID || !get().model.sectionProfiles?.[id]) return;
    commit((m) => {
      delete m.sectionProfiles[id];
      // Members using it fall back to the default profile.
      for (const x of Object.values(m.structuralMembers ?? {})) if (x.sectionProfileId === id) delete x.sectionProfileId;
      return m;
    }, 'profile.delete');
  },

  importCatalogueProfile: (key) => {
    const existing = Object.values(get().model.sectionProfiles ?? {}).find((p) => p.catalogueKey === key);
    if (existing) return existing.id;
    const id = makeId('sp');
    const rec = sectionProfileFromCatalogue(key, id);
    if (!rec) return '';
    rec.name = freeName(get().model, rec.name);
    commit((m) => {
      if (!m.sectionProfiles) m.sectionProfiles = {};
      m.sectionProfiles[id] = rec;
      return m;
    }, 'profile.import');
    return id;
  },

  sectionProfileFromSelection: (name) => {
    const rings = selectedClosedRings(get());
    if (!rings) return '';
    const id = makeId('sp');
    const rec = customSectionFromRings(rings.outer, rings.holes, id, freeName(get().model, name?.trim() || rings.name));
    if (!rec || !sectionProfileRings(rec)) return '';
    commit((m) => {
      if (!m.sectionProfiles) m.sectionProfiles = {};
      m.sectionProfiles[id] = rec;
      return m;
    }, 'profile.add');
    return id;
  },
});
