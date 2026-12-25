/**
 * Section profiles: seeds, tolerant reads and edits (v82). Every reader of a
 * member's profile asks `resolveSectionProfile`, so a dangling id, an emptied
 * table or an undrawable record all fall back the same way: the profile, else
 * the model's default, else the built-in 90 x 45.
 */
import { cloneData } from '../cloneData';
import { DEFAULT_SECTION_PROFILE_ID, type Id, type SceneModel, type SectionDims, type SectionProfile, type SectionShape } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { catalogueEntry } from './catalogue';
import { sectionDimsProblem, sectionProfileRings, SECTION_SHAPE_DIMS, type SectionRings } from './shapes';

/** The built-in stand-in when a model has no drawable profile at all. */
export const FALLBACK_SECTION_PROFILE: SectionProfile = {
  id: DEFAULT_SECTION_PROFILE_ID,
  name: '90x45 timber',
  shape: 'rectangle',
  dims: { d: 90, b: 45 },
};

const fromCatalogue = (key: string, id: Id): SectionProfile => {
  const e = catalogueEntry(key)!;
  return { id, name: e.name, shape: e.shape, dims: { ...e.dims }, catalogueKey: e.key };
};

/** The profiles seeded into every model (stable ids; the first is the default and cannot be deleted). */
export const defaultSectionProfiles = (): Record<Id, SectionProfile> => ({
  [DEFAULT_SECTION_PROFILE_ID]: cloneData(FALLBACK_SECTION_PROFILE),
  'sp-200ub25': fromCatalogue('au:200UB25.4', 'sp-200ub25'),
  'sp-89shs5': fromCatalogue('au:89x89x5.0SHS', 'sp-89shs5'),
});

/** A profile a model can draw: its own `id`, else the model default, else the built-in. */
export const resolveSectionProfile = (m: Pick<SceneModel, 'sectionProfiles'>, id?: Id | null): SectionProfile => {
  const table = m.sectionProfiles ?? {};
  for (const p of [id ? table[id] : undefined, table[DEFAULT_SECTION_PROFILE_ID]]) {
    if (p && sectionProfileRings(p)) return p;
  }
  return FALLBACK_SECTION_PROFILE;
};

/** The rings of the profile `id` resolves to (always drawable). */
export const resolvedSectionRings = (m: Pick<SceneModel, 'sectionProfiles'>, id?: Id | null): SectionRings =>
  sectionProfileRings(resolveSectionProfile(m, id)) ?? sectionProfileRings(FALLBACK_SECTION_PROFILE)!;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Dimensions kept for `shape`: only its keys, only finite values (>= 0). */
export const cleanSectionDims = (shape: SectionShape, dims: unknown): SectionDims => {
  const spec = shape === 'custom' ? undefined : SECTION_SHAPE_DIMS[shape];
  const out: SectionDims = {};
  if (!spec || typeof dims !== 'object' || dims === null) return out;
  const src = dims as Record<string, unknown>;
  for (const k of [...spec.required, ...spec.optional]) {
    const v = src[k];
    if (finite(v) && v >= 0) out[k] = v;
  }
  return out;
};

/**
 * `p` with `patch` applied, or null when the result could not be drawn (a
 * refused edit leaves the profile as it was). Changing the shape keeps the
 * dimensions the new shape shares; a parametric edit clears the catalogue key
 * when the size no longer matches it.
 */
export const patchedSectionProfile = (
  p: SectionProfile,
  patch: Partial<Omit<SectionProfile, 'id'>>,
): SectionProfile | null => {
  const next: SectionProfile = { ...p };
  if (typeof patch.name === 'string' && patch.name.trim()) next.name = patch.name.trim();
  if (patch.shape && (patch.shape === 'custom' || SECTION_SHAPE_DIMS[patch.shape])) next.shape = patch.shape;
  if (next.shape === 'custom') {
    if (patch.outer !== undefined) next.outer = patch.outer.map((q): Vec2 => [q[0], q[1]]);
    if (patch.holes !== undefined) next.holes = patch.holes.map((h) => h.map((q): Vec2 => [q[0], q[1]]));
    delete next.dims;
  } else {
    next.dims = cleanSectionDims(next.shape, { ...(p.dims ?? {}), ...(patch.dims ?? {}) });
    delete next.outer;
    delete next.holes;
    if (sectionDimsProblem(next.shape, next.dims)) return null;
  }
  if ('catalogueKey' in patch) {
    if (typeof patch.catalogueKey === 'string' && patch.catalogueKey) next.catalogueKey = patch.catalogueKey;
    else delete next.catalogueKey;
  } else if (next.catalogueKey) {
    const e = catalogueEntry(next.catalogueKey);
    // The same size: the same shape and exactly the entry's dimensions (an added
    // optional radius is a different section).
    const keys = Object.keys(next.dims ?? {});
    const same =
      e &&
      e.shape === next.shape &&
      keys.length === Object.keys(e.dims).length &&
      Object.entries(e.dims).every(([k, v]) => next.dims?.[k as keyof SectionDims] === v);
    if (!same) {
      delete next.catalogueKey;
      // It is no longer that catalogue size, so it no longer carries its bare name.
      if (e && next.name === e.name && !(typeof patch.name === 'string' && patch.name.trim())) next.name = `${e.name} (modified)`;
    }
  }
  return sectionProfileRings(next) ? next : null;
};

/** "<base>", or "<base> 2", "<base> 3" ... when a profile of the model already has that name. */
export const freeSectionProfileName = (m: Pick<SceneModel, 'sectionProfiles'>, base: string): string => {
  const taken = new Set(Object.values(m.sectionProfiles ?? {}).map((p) => p.name));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`)) return `${base} ${i}`;
};

/** A new profile record from a catalogue entry (null for an unknown key). */
export const sectionProfileFromCatalogue = (key: string, id: Id): SectionProfile | null =>
  catalogueEntry(key) ? fromCatalogue(key, id) : null;

/**
 * A custom profile from closed rings in plan (a selected region or slab
 * outline): recentred on the bounding-box centre of the outer ring, plan x as
 * profile x and plan y as profile y. Null when the outer ring is no polygon.
 */
export const customSectionFromRings = (outer: Vec2[], holes: Vec2[][], id: Id, name: string): SectionProfile | null => {
  const probe = sectionProfileRings({ shape: 'custom', outer, holes });
  if (!probe) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of probe.outer) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const shift = (ring: Vec2[]): Vec2[] => ring.map(([x, y]): Vec2 => [Math.round((x - cx) * 1000) / 1000, Math.round((y - cy) * 1000) / 1000]);
  return { id, name, shape: 'custom', outer: shift(probe.outer), holes: probe.holes.map(shift) };
};
