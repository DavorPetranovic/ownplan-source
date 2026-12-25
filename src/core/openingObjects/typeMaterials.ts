/**
 * The materials of door, window and skylight types as project materials (v120).
 * Pure apart from the model it is handed.
 *
 * A type's snapshot ({@link OpeningObjectType.def}) is a model of its own, so
 * the materials its parts name live in that nested model, where the Materials
 * window never sees them. `OpeningObjectType.materials` links each one to a
 * material of the project: the parts draw with the project material, so it is
 * listed, edited and textured like any other.
 *
 * Linking never changes how a type draws: a material is linked to a project
 * material that looks the same, else it is added. So ten window types with the
 * same glass list one Glass, and two types whose materials share an id but not
 * a colour (a duplicated type) keep their own. A part with no material draws
 * with the default material, which is linked the same way.
 *
 * A deleted project material leaves the link at the default material
 * (removeMaterial, textures.ts), which also keeps the next load from adding it
 * back. A type no opening uses any more leaves its links on the materials
 * ({@link SurfaceMaterial.typeLinks}), so placing it again finds them as the
 * project edited them.
 *
 * Type entries are shared by reference between history steps, so they are
 * replaced whole here, never edited in place.
 */
import { LOOK_BASE, lookOf, type LookBase, type ResolvedLook } from '../appearance/look';
import { SURFACE_KEYS } from '../appearance/surface';
import { textureImageIds } from '../appearance/textureMaps';
import { cloneData, readSnapshot } from '../cloneData';
import { DEFAULT_MATERIAL_ID, type Id, type OpeningObjectType, type SceneModel, type SurfaceMaterial, type TextureAsset } from '../types';
import { adoptMaterialTextures } from '../textures';
import type { OpeningPart } from './resolve';

/** What the parts of a type read of the model to draw with project materials. */
export type TypeMaterialModel = Partial<Pick<SceneModel, 'materials' | 'textures'>>;

const own = <T>(table: Record<Id, T> | undefined, id: Id | undefined): T | undefined =>
  id && table && Object.prototype.hasOwnProperty.call(table, id) ? table[id] : undefined;

/** The materials the parts of a type draw with, by their id in the snapshot (the default one for a part that names none). */
const drawnMaterialIds = (def: SceneModel): Id[] => {
  const out = new Set<Id>();
  const add = (id: Id | undefined): void => {
    const drawn = own(def.materials, id) ? id! : DEFAULT_MATERIAL_ID;
    if (own(def.materials, drawn)) out.add(drawn);
  };
  // No load migration reaches a snapshot, so a record that does not read is passed over.
  for (const ex of Object.values(def.extrusions ?? {})) if (ex) add(ex.materialId);
  for (const r of Object.values(def.revolves ?? {})) for (const s of Array.isArray(r?.sections) ? r.sections : []) if (s) add(s.materialId ?? r.materialId);
  return [...out];
};

const FIELDS = ['name', 'color', 'roughness', 'metalness', 'opacity', ...SURFACE_KEYS, 'cloth', 'finishSet', 'hatchId', 'product'] as const;
type Field = (typeof FIELDS)[number];

const fieldOf = (mat: SurfaceMaterial, f: Field): string =>
  JSON.stringify((f === 'opacity' ? mat.opacity ?? 1 : mat[f]) ?? null);

const changedFields = (a: SurfaceMaterial, b: SurfaceMaterial): Field[] => FIELDS.filter((f) => fieldOf(a, f) !== fieldOf(b, f));

/** True when two materials draw and read alike (an image of its own makes one different). */
const equalLook = (a: SurfaceMaterial, b: SurfaceMaterial): boolean =>
  JSON.stringify(a.texture ?? null) === JSON.stringify(b.texture ?? null) && changedFields(a, b).length === 0;

/** What the default material of a type is called in the project when the project's own Default looks different. */
const TYPE_DEFAULT_NAME = 'Default (doors and windows)';

/** The project material equal to `mat`, else `mat` added to the project. */
const adopt = (m: SceneModel, source: SurfaceMaterial, typeId: Id): Id => {
  const { typeLinks: _links, ...mat }: SurfaceMaterial = source;
  if (mat.texture && !textureImageIds(mat.texture).every((x) => own(m.textures, x))) delete mat.texture;
  const equal = (x: SurfaceMaterial | undefined): x is SurfaceMaterial => !!x && equalLook(x, mat);
  if (mat.id === DEFAULT_MATERIAL_ID) {
    // The default material is the same thing in both whatever it is called.
    const project = own(m.materials, DEFAULT_MATERIAL_ID);
    if (project && equal({ ...project, name: mat.name })) return DEFAULT_MATERIAL_ID;
    mat.name = TYPE_DEFAULT_NAME;
  }
  if (equal(own(m.materials, mat.id))) return mat.id;
  const hit = Object.values(m.materials).find(equal);
  if (hit) return hit.id;
  // An id a different material holds already gets one named after the type; the
  // ids are derived, so a file loads the same way every time.
  let id = mat.id;
  for (let n = 1; own(m.materials, id); n++) id = `${mat.id}-${typeId}${n > 1 ? `-${n}` : ''}`;
  m.materials[id] = { ...cloneData(mat), id };
  return id;
};

/** The links a type had, with what its own materials looked like then. */
interface PriorLinks {
  /** The type entries whose use of a material is the type's own. */
  ids: Id[];
  links: Record<Id, Id>;
  looks: Record<Id, SurfaceMaterial>;
}

const priorOf = (type: OpeningObjectType): PriorLinks => ({ ids: [type.id], links: type.materials ?? {}, looks: type.def?.materials ?? {} });

/** The tables {@link materialsInUse} skips: they hold no use of a material, or one {@link usedByOtherTypes} reads. */
const NO_USES = new Set(['materials', 'textures', 'openingTypes', 'importedModelDefs', 'edges', 'profiles', 'links']);

/** The project materials an element, a wall or slab type, a region or the like names. Walks the whole model, so read it once. */
const materialsInUse = (m: SceneModel): Set<Id> => {
  // A walk through a commit's draft costs a Proxy per object: take the plain state.
  const model = readSnapshot(m);
  const out = new Set<Id>();
  // Read by value, so a table that gains a material later counts without being named here.
  const walk = (v: unknown): void => {
    if (typeof v === 'string') {
      if (own(model.materials, v)) out.add(v);
    } else if (v && typeof v === 'object' && !ArrayBuffer.isView(v)) for (const x of Object.values(v)) walk(x);
  };
  for (const [key, table] of Object.entries(model)) if (!NO_USES.has(key)) walk(table);
  return out;
};

/** True when a type outside `ids` draws with project material `id`, or will when it is placed again. */
const usedByOtherTypes = (m: SceneModel, id: Id, ids: Id[]): boolean =>
  Object.keys(own(m.materials, id)?.typeLinks ?? {}).some((t) => !ids.includes(t)) ||
  Object.entries(m.openingTypes ?? {}).some(([key, t]) => !ids.includes(key) && Object.values(t?.materials ?? {}).includes(id));

/**
 * The earlier id of each material of `def` that has no link of its own: a type
 * rebuilt from the catalog has new material ids, so the links follow the name,
 * where one material on each side has it.
 */
const renamedFrom = (prior: PriorLinks, def: SceneModel, ids: Id[]): Map<Id, Id> => {
  const byName = (list: Id[], table: Record<Id, SurfaceMaterial>): Map<string, Id | null> => {
    const out = new Map<string, Id | null>();
    for (const id of list) {
      const name = own(table, id)?.name;
      if (name) out.set(name, out.has(name) ? null : id);
    }
    return out;
  };
  const gone = byName(Object.keys(prior.links).filter((id) => !ids.includes(id)), prior.looks);
  const out = new Map<Id, Id>();
  for (const [name, id] of byName(ids.filter((x) => !own(prior.links, x)), def.materials)) {
    const from = gone.get(name);
    if (id && from) out.set(id, from);
  }
  return out;
};

/**
 * `type` with every material its parts draw with linked to a project material,
 * adding to `m.materials` the ones the project lacks. The links of `prior` are
 * kept, and a material edited in the type's own editor since then passes its
 * changed values on to the project material it is linked to, or to a separate
 * one when anything else uses that material. The same object when there is
 * nothing to change.
 */
const bindTo = (m: SceneModel, type: OpeningObjectType, prior: PriorLinks): OpeningObjectType => {
  const ids = drawnMaterialIds(type.def);
  const renamed = renamedFrom(prior, type.def, ids);
  const links: Record<Id, Id> = {};
  let inUse: Set<Id> | undefined;
  const typeIds = [type.id, ...prior.ids];
  /** The link of material `id`: the one made here, else the one it had. */
  const linkOf = (id: Id): Id | undefined => links[id] ?? own(prior.links, renamed.get(id) ?? id);
  for (const id of ids) {
    const mat = type.def.materials[id];
    const linked = linkOf(id);
    const target = own(m.materials, linked);
    if (!linked || !target) {
      links[id] = adopt(m, mat, type.id);
      continue;
    }
    const was = own(prior.looks, renamed.get(id) ?? id);
    const changed = was ? changedFields(was, mat) : [];
    if (changed.length === 0) {
      links[id] = linked;
      continue;
    }
    // At the default, a deleted material's stand-in: the edited material is a new one.
    if (linked === DEFAULT_MATERIAL_ID && id !== DEFAULT_MATERIAL_ID) {
      links[id] = adopt(m, mat, type.id);
      continue;
    }
    const next: SurfaceMaterial = { ...target };
    for (const f of changed) {
      if (mat[f] === undefined) delete next[f];
      else Object.assign(next, { [f]: cloneData(mat[f]) });
    }
    // The project's Default is never changed from a type.
    const shared =
      linked === DEFAULT_MATERIAL_ID ||
      ids.some((x) => x !== id && linkOf(x) === linked) ||
      usedByOtherTypes(m, linked, typeIds) ||
      (inUse ??= materialsInUse(m)).has(linked);
    const same = shared ? undefined : Object.values(m.materials).find((x) => x && x.id !== linked && equalLook(x, next));
    if (shared) links[id] = adopt(m, next, type.id);
    else if (same) {
      // It now looks like another project material: that one is listed, and the one added for this type goes.
      links[id] = same.id;
      const from = renamed.get(id) ?? id;
      if (linked === from || linked.startsWith(`${from}-`)) delete m.materials[linked];
    } else {
      m.materials[linked] = next;
      links[id] = linked;
    }
  }
  const now = type.materials ?? {};
  if (ids.length === Object.keys(now).length && ids.every((id) => now[id] === links[id])) return type;
  const { materials: _old, ...rest } = type;
  return ids.length > 0 ? { ...rest, materials: links } : rest;
};

/** The links type `typeId` left on the project's materials when its last opening went, taken off them again; null when it left none. */
const recallTypeLinks = (m: SceneModel, typeId: Id): PriorLinks | null => {
  const out: PriorLinks = { ids: [], links: {}, looks: {} };
  for (const mat of Object.values(m.materials)) {
    const left = own(mat?.typeLinks, typeId);
    if (!left) continue;
    for (const l of Array.isArray(left) ? left : []) {
      if (!l?.look || typeof l.id !== 'string') continue;
      out.links[l.id] = mat.id;
      out.looks[l.id] = { ...l.look, id: l.id };
    }
    const { [typeId]: _taken, ...others } = mat.typeLinks!;
    const { typeLinks: _all, ...rest } = mat;
    m.materials[mat.id] = Object.keys(others).length > 0 ? { ...rest, typeLinks: others } : rest;
  }
  return Object.keys(out.links).length > 0 ? out : null;
};

/**
 * Write a type into the model's type table with its materials linked. The
 * links come from the entry it replaces (`from`, when that has another id),
 * else from what the type left when it was last used, else from the type.
 */
export const installOpeningType = (m: SceneModel, type: OpeningObjectType, from?: OpeningObjectType): void => {
  const left = recallTypeLinks(m, type.id);
  const source = m.openingTypes?.[type.id] ?? from;
  const bound = bindTo(m, type, source ? priorOf(source) : left ?? priorOf(type));
  (m.openingTypes ??= {})[type.id] = bound;
};

/**
 * Install a pasted type the model does not hold. `materials` are the project
 * materials it drew with where it was copied, `textures` their images. A
 * material the type left here when it was last used is taken as it is now; any
 * other is matched by its look, so an id that holds another material here does
 * not recolour the type.
 */
export const pasteOpeningType = (
  m: SceneModel,
  type: OpeningObjectType,
  materials: Record<Id, SurfaceMaterial>,
  textures: Record<Id, TextureAsset> | undefined,
): void => {
  const left = recallTypeLinks(m, type.id);
  const links: Record<Id, Id> = {};
  for (const [id, linked] of Object.entries(type.materials ?? {})) {
    const kept = own(left?.links, id);
    const copied = own(materials, linked);
    // The default is whatever the project's Default is, as for any other pasted element.
    if (kept || linked === DEFAULT_MATERIAL_ID || !copied) links[id] = kept ?? linked;
    else {
      const mat = cloneData(copied);
      adoptMaterialTextures(m, textures, [mat]);
      links[id] = adopt(m, mat, type.id);
    }
  }
  let entry: OpeningObjectType = type.materials ? { ...type, materials: links } : type;
  const looks = left && type.materials ? left.looks : {};
  const differ = Object.entries(looks).some(([id, look]) => {
    const mat = own(type.def?.materials, id);
    return !!mat && changedFields(mat, look).length > 0;
  });
  // The links it left go with the looks it left. A revision of its own makes the
  // next sync compare those with the type's editor and pass on what differs.
  if (differ) entry = { ...entry, rev: `${type.rev}~paste`, def: { ...type.def, materials: { ...type.def.materials, ...looks } } };
  (m.openingTypes ??= {})[type.id] = bindTo(m, entry, left && !type.materials ? left : priorOf(entry));
};

/** Drop what a type left on the materials: its place is taken by another type, or it will not be placed again. */
export const forgetTypeLinks = (m: SceneModel, typeId: Id): void => void recallTypeLinks(m, typeId);

/** Take a type out of the model's type table, leaving its links on the materials it drew with ({@link SurfaceMaterial.typeLinks}). */
export const retireOpeningType = (m: SceneModel, typeId: Id): void => {
  const type = m.openingTypes?.[typeId];
  if (!type) return;
  for (const [id, linked] of Object.entries(type.materials ?? {})) {
    const mat = own(m.materials, linked);
    const was = own(type.def?.materials, id);
    // Any other material at the project's default was deleted there: placed again, the type brings it back.
    if (!mat || !was || (linked === DEFAULT_MATERIAL_ID && id !== DEFAULT_MATERIAL_ID)) continue;
    const { texture: _texture, typeLinks: _links, ...look } = was;
    const before = own(mat.typeLinks, typeId);
    const list = [...(Array.isArray(before) ? before : []).filter((l) => l?.id !== id), { id, look: cloneData(look) }];
    m.materials[linked] = { ...mat, typeLinks: { ...mat.typeLinks, [typeId]: list } };
  }
  delete m.openingTypes![typeId];
};

/** Link every type of a loaded model (files from before v120 have no links). Mutates `m`. */
export const bindAllTypeMaterials = (m: SceneModel): void => {
  for (const [id, type] of Object.entries(m.openingTypes ?? {})) {
    if (!type?.def?.materials) continue;
    const bound = bindTo(m, type, priorOf(type));
    if (bound !== type) m.openingTypes![id] = bound;
  }
};

/** The project look of each linked material of a type, by its id in the snapshot. */
const typeLooks = (m: TypeMaterialModel, type: OpeningObjectType, base: LookBase): Map<Id, ResolvedLook> => {
  const out = new Map<Id, ResolvedLook>();
  for (const [id, linked] of Object.entries(type.materials ?? {})) {
    const mat = own(m.materials, linked);
    if (mat) out.set(id, lookOf(m, mat, base));
  }
  return out;
};

const keyOfLooks = (looks: Map<Id, ResolvedLook>): string =>
  [...looks].map(([id, l]) => `${id}>${l.materialId}|${l.color}|${l.metalness}|${l.roughness}|${l.opacity}|${l.texture?.key ?? ''}|${l.surface?.key ?? ''}`).join(';');

/** Painted copies per evaluated parts array; a colour drag leaves one per step, so each list is bounded. */
const painted = new WeakMap<OpeningPart[], Map<string, OpeningPart[]>>();
const PAINTED_MAX = 16;

/**
 * A type's evaluated parts drawn with the project materials they are linked
 * to: colour, finish, opacity, image and the project material's id. A part
 * with no material keeps none (a section fills it as any element without one).
 * The meshes are the evaluator's own, and equal looks
 * give the same array, so the caches keyed on either hold.
 */
export const paintOpeningParts = (m: TypeMaterialModel, type: OpeningObjectType, parts: OpeningPart[]): OpeningPart[] => {
  const looks = typeLooks(m, type, LOOK_BASE);
  if (looks.size === 0) return parts;
  const key = keyOfLooks(looks);
  let byKey = painted.get(parts);
  if (!byKey) painted.set(parts, (byKey = new Map()));
  const hit = byKey.get(key);
  if (hit) return hit;
  const out = parts.map((p): OpeningPart => {
    const look = looks.get(p.materialId && own(type.def.materials, p.materialId) ? p.materialId : DEFAULT_MATERIAL_ID);
    if (!look) return p;
    const { color, metalness, roughness, opacity, texture, surface } = look;
    return {
      ...p,
      materialId: p.materialId && (look.materialId ?? p.materialId),
      color,
      metalness,
      roughness,
      opacity,
      ...(texture ? { texture } : {}),
      ...(surface ? { surface } : {}),
    };
  });
  if (byKey.size >= PAINTED_MAX) byKey.clear();
  byKey.set(key, out);
  return out;
};
