/**
 * Project persistence. The SceneModel is already a plain JSON-friendly object,
 * so serialisation is mostly validation + versioning. Cloud accounts are out
 * of scope for the MVP; callers wire this to a file download or localStorage.
 *
 * Two shapes are supported:
 *  - a single SceneModel (`serializeModel` / `deserializeModel`), the legacy
 *    format; and
 *  - a whole multi-Space *project* (`serializeProject` / `deserializeProject`):
 *    every Space's metadata + its own model, so reference placement / crop and
 *    all parked Spaces survive a reload. `deserializeProject` returns `null` for
 *    a legacy single-model file, so loaders can fall back.
 */

import { sanitizePlanSymbol } from '../objectTypes/planSymbol';
import { type ObjectWallHost, type SceneModel, type Extrusion, type Id, type Pen, type Space, type LevelVisible, type SessionSnapshot, type VariableTarget, type Parameter, type StairParams, LEVEL_0_ID, RAILING_TYPES, RENOVATION_STATUSES, SCHEMA_VERSION, SURFACE_CLASSES } from '../types';
import { recomputeCalculatedParameters } from '../parameters';
import { emptyModel, buildLevelIndex, levelHeight, orderedLevels, makeId, createPolygonProfile, createTextBoxProfile, ensureTerrainRegionProfile, removeTextBox } from '../model';
import { importedContentRev } from '../mesh/imported';
import { normalizeTextures } from '../textures';
import { normalizePictures } from '../doc/pictures';
import { normalizeStairMaterials } from '../stairs/materials';
import { validateGeometry } from '../freeform/ops';
import { normalizePlantingAreas, normalizePlants } from '../planting/normalize';
import { normalizeLamps } from '../lamp/normalize';
import { stampDocNumbers } from '../doc/numbering';
import { hostSpaceIdOf } from '../doc/items';
import { sweepDanglingTraces } from '../doc/viewSettings';
import { migrateDrawingViews } from '../doc/drawingViews';
import { splitMultiRunWalls } from '../wall/segments';
import { freePlacementProblem, openingHeightsProblem } from '../wall/openings';
import { normalizeWallTypes } from '../wall/wallTypes';
import { pruneWallRoofLinks } from '../wall/roofTop';
import { migrateLegacyElevations } from '../view/elevations';
import { normalizeShadowDocSettings, normalizeShadowViews } from '../solar/site';
import { normalizeLens, normalizeStyles3d } from '../solar/light3d';
import { normalizeTrueNorth } from '../doc/trueNorth';
import type { DocSettings } from '../types';
import { normalizeSlabTypes, syncSlabHeights } from '../slabs';
import { normalizeParts } from '../parts/normalize';
import { isHostView } from '../annotation/viewHost';
import { normalizeScheduleData, normalizeSpaceSpecs } from './scheduleData';
import { normalizeSiteContent } from './siteContent';
import { normalizeImportedFinishes } from './importedFinish';
import { normalizePrintSettings } from './printSettings';
import { cleanRoofParts, isRoofPitch } from '../roofs/element';
import { isPoint, normalizeKitAnnotations } from '../annotation/annoKit';
import type { Vec2 } from '../geometry/vec2';
import { normalizeLevelAnnotations } from '../annotation/levels';
import { normalizeTerrainEnvelope } from '../site/envelope';
import { normalizePlanDisplay } from '../view/planDisplay';
import { mergeGlobalTextStyles } from './textStylesGlobal';
import { bindAllTypeMaterials } from '../openingObjects/typeMaterials';

/** v91: a true north that is not a finite number is dropped; a valid one is folded into (-180, 180]. */
const normalizeDocSettings = (d: DocSettings): DocSettings => {
  if (d.trueNorth === undefined) return d;
  const t = normalizeTrueNorth(d.trueNorth);
  const out = { ...d };
  if (t === null || t === 0) delete out.trueNorth;
  else out.trueNorth = t;
  return out;
};

/**
 * Drop a roof levelId that names no storey in `levels`, (v98) an edge
 * pitch outside the solver's range, and (v101) malformed parts (fascia,
 * gutter, lining, downpipes, openings); other fields pass through as stored.
 */
const normalizeRoofLevels = (
  roofs: NonNullable<SceneModel['roofs']>,
  levels: SceneModel['levels'],
): NonNullable<SceneModel['roofs']> => {
  const out: NonNullable<SceneModel['roofs']> = {};
  for (const [k, r0] of Object.entries(roofs)) {
    if (!r0) continue;
    let r = r0;
    if (r && Array.isArray(r.edges) && r.edges.some((e) => e && 'pitch' in e && !isRoofPitch(e.pitch))) {
      r = {
        ...r,
        edges: r.edges.map((e) => {
          if (!e || !('pitch' in e) || isRoofPitch(e.pitch)) return e;
          const { pitch: _bad, ...rest } = e;
          return rest;
        }),
      };
    }
    if (r && typeof r.levelId === 'string' && !levels[r.levelId]) {
      const { levelId: _gone, ...rest } = r;
      out[k] = cleanRoofParts(rest);
    } else out[k] = cleanRoofParts(r);
  }
  return out;
};

/**
 * v86: annotations whose host view (`hostViewId`) is missing, or draws no
 * section line, are left out: they would show nowhere.
 */
const dropOrphanHosted = (
  annos: SceneModel['annotations'],
  views: SceneModel['views'],
  sectionLines: SceneModel['sectionLines'],
): SceneModel['annotations'] => {
  const out: SceneModel['annotations'] = {};
  for (const [id, a] of Object.entries(annos)) {
    const host = (a as { hostViewId?: string }).hostViewId;
    if (host && !isHostView({ views, sectionLines }, host)) continue;
    out[id] = a;
  }
  return out;
};

/**
 * Rooms (v85): drop a record without an outline of at least three points (it
 * could never draw or measure), give a missing name or number an empty string,
 * and drop a levelId naming no storey (the room then sits on the ground level).
 */
const normalizeRooms = (
  rooms: NonNullable<SceneModel['rooms']>,
  levels: SceneModel['levels'],
): NonNullable<SceneModel['rooms']> => {
  const out: NonNullable<SceneModel['rooms']> = {};
  const isPt = (p: unknown): boolean => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
  for (const [k, r] of Object.entries(rooms)) {
    if (!r || !Array.isArray(r.boundary) || r.boundary.length < 3 || !r.boundary.every(isPt)) continue;
    const rec = { ...r, id: k, name: typeof r.name === 'string' ? r.name : '', number: typeof r.number === 'string' ? r.number : '' };
    if (typeof rec.levelId === 'string' && !levels[rec.levelId]) delete rec.levelId;
    if (rec.seed !== undefined && !isPt(rec.seed)) delete rec.seed;
    if (rec.holes !== undefined && !(Array.isArray(rec.holes) && rec.holes.every((h) => Array.isArray(h) && h.every(isPt))))
      delete rec.holes;
    out[k] = rec;
  }
  return out;
};

/**
 * Railings (v95): drop a record without a path of at least two points or with
 * no positive height, fill a missing name and an unknown type ('balusters'),
 * and drop a levelId naming no storey and a host that is not well formed (the
 * railing then keeps its stored path).
 */
const normalizeRailings = (
  railings: NonNullable<SceneModel['railings']>,
  levels: SceneModel['levels'],
): NonNullable<SceneModel['railings']> => {
  const out: NonNullable<SceneModel['railings']> = {};
  const isPt = (p: unknown): boolean => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
  let n = 0;
  for (const [k, r] of Object.entries(railings)) {
    if (!r || !Array.isArray(r.path) || r.path.length < 2 || !r.path.every(isPt)) continue;
    if (!(typeof r.height === 'number' && r.height > 0)) continue;
    n++;
    const rec = {
      ...r,
      id: k,
      name: typeof r.name === 'string' && r.name.trim() ? r.name : `Railing ${n}`,
      type: RAILING_TYPES.includes(r.type) ? r.type : ('balusters' as const),
    };
    if (typeof rec.levelId === 'string' && !levels[rec.levelId]) delete rec.levelId;
    const h = rec.host as { kind?: unknown; stairId?: unknown; side?: unknown; extrusionId?: unknown } | undefined;
    const hostOk =
      !h ||
      (h.kind === 'stair' && typeof h.stairId === 'string' && (h.side === 'left' || h.side === 'right')) ||
      (h.kind === 'slab' && typeof h.extrusionId === 'string');
    if (!hostOk) delete rec.host;
    out[k] = rec;
  }
  return out;
};

/**
 * Free forms (v119): the geometry is cleaned (`validateGeometry`: a vertex that
 * is not three finite numbers, a face or a hole with a bad index or fewer than
 * three corners, and the vertices then unused all go), a record left with no
 * face is dropped, and so is a levelId naming no storey.
 */
const normalizeFreeforms = (
  freeforms: NonNullable<SceneModel['freeforms']>,
  levels: SceneModel['levels'],
): NonNullable<SceneModel['freeforms']> => {
  const out: NonNullable<SceneModel['freeforms']> = {};
  if (!freeforms || typeof freeforms !== 'object' || Array.isArray(freeforms)) return out;
  for (const [k, f] of Object.entries(freeforms)) {
    if (!f || typeof f !== 'object') continue;
    const geom = validateGeometry(f);
    if (geom.faces.length === 0) continue;
    const rec = { ...f, id: k, vertices: geom.vertices, faces: geom.faces };
    if (typeof rec.levelId === 'string' && !levels[rec.levelId]) delete rec.levelId;
    out[k] = rec;
  }
  return out;
};

export const serializeModel =(model: SceneModel): string =>
  JSON.stringify(model, null, 2);

/** v87: `View.roofPlan` / `View.roofPlanRl` are kept only as `true` on a plan view. */
export const normalizeRoofPlanFlags = (model: SceneModel): void => {
  for (const v of Object.values(model.views ?? {})) {
    if (!v) continue;
    const plan = v.kind === 'plan';
    if (!(plan && v.roofPlan === true)) delete v.roofPlan;
    if (!(plan && v.roofPlan === true && v.roofPlanRl === true)) delete v.roofPlanRl;
  }
};

/**
 * v13 → v14: line type was split out of the pen into a standalone element
 * attribute (`Edge/Profile/Extrusion.lineType`). Drop the now-defunct `lineType`
 * field off any saved pen so the table stays colour + weight only. (Old
 * per-pen line types are not back-propagated onto elements — the default pens
 * were all `solid`, so default content is unaffected.)
 */
const normalizePens = (
  raw: Record<Id, Pen & { lineType?: unknown }> | undefined,
): Record<Id, Pen> | undefined => {
  if (!raw) return undefined;
  const out: Record<Id, Pen> = {};
  for (const [id, pen] of Object.entries(raw)) {
    const { lineType: _legacy, ...rest } = pen;
    out[id] = rest;
  }
  return out;
};

/**
 * v14 → v15: line type became its own Resource table referenced by id. Map the
 * old element-level `lineType` enum (briefly present in v14) onto a seeded
 * `lineTypeId`, then drop the stale enum field. Pre-v14 files have no element
 * line type at all, so this is a no-op for them.
 */
const LINE_ENUM_TO_ID: Record<string, Id> = {
  solid: 'line-solid',
  dashed: 'line-dashed',
  dotted: 'line-dotted',
  center: 'line-center',
  hidden: 'line-hidden',
};
const migrateLineTypeField = (o: { lineType?: string; lineTypeId?: Id }): void => {
  if (o.lineType && !o.lineTypeId) {
    const id = LINE_ENUM_TO_ID[o.lineType];
    if (id) o.lineTypeId = id;
  }
  delete o.lineType;
};
const migrateElementLineTypes = (model: SceneModel): void => {
  for (const e of Object.values(model.edges)) migrateLineTypeField(e);
  for (const p of Object.values(model.profiles)) migrateLineTypeField(p);
  for (const ex of Object.values(model.extrusions)) migrateLineTypeField(ex);
  for (const v of Object.values(model.views)) {
    const byEntity = v.overrides?.byEntity;
    if (byEntity) for (const d of Object.values(byEntity)) migrateLineTypeField(d);
  }
};

/**
 * v18 → v19: terrain material regions (split the surface into per-material
 * sub-areas) were added in schema v19. Older terrains have no `regions` field;
 * default it to an empty record so the renderers/triangulation can iterate it.
 */
const isSurfaceClass = (v: unknown): boolean => (SURFACE_CLASSES as readonly unknown[]).includes(v);

/** v105: keep only well-formed `Terrain.sectionDisplay` fields; drop the record when nothing is left. */
const normalizeTerrainSectionDisplay = (t: SceneModel['terrains'][string]): void => {
  const sd = (t as { sectionDisplay?: unknown }).sectionDisplay;
  if (sd === undefined) return;
  if (!sd || typeof sd !== 'object' || Array.isArray(sd)) {
    delete t.sectionDisplay;
    return;
  }
  const d = sd as Record<string, unknown>;
  if (d.poche !== undefined && d.poche !== 'full' && d.poche !== 'band' && d.poche !== 'none') delete d.poche;
  if (d.bandDepth !== undefined && !(typeof d.bandDepth === 'number' && Number.isFinite(d.bandDepth) && d.bandDepth > 0)) delete d.bandDepth;
  if (d.cutOnly !== undefined && typeof d.cutOnly !== 'boolean') delete d.cutOnly;
  if (d.penId !== undefined && typeof d.penId !== 'string') delete d.penId;
  if (d.lineTypeId !== undefined && typeof d.lineTypeId !== 'string') delete d.lineTypeId;
  if (!Object.keys(d).length) delete t.sectionDisplay;
};

/**
 * v109: a reference's PDF `page` stays only as a positive whole number, its
 * `pageSize` only as two positive numbers, its `bytesKey` only as a non-empty string.
 */
export const normalizeReferences = (refs: SceneModel['references']): SceneModel['references'] => {
  const positive = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  for (const r of Object.values(refs ?? {})) {
    if (r.page !== undefined && !(Number.isInteger(r.page) && r.page >= 1)) delete r.page;
    if (r.pageSize !== undefined && !(Array.isArray(r.pageSize) && r.pageSize.length === 2 && r.pageSize.every(positive))) delete r.pageSize;
    if (r.bytesKey !== undefined && !(typeof r.bytesKey === 'string' && r.bytesKey.length > 0)) delete r.bytesKey;
  }
  return refs;
};

const normalizeTerrains = (
  terrains: SceneModel['terrains'] | undefined,
  fallback: SceneModel['terrains'],
): SceneModel['terrains'] => {
  if (!terrains) return fallback;
  for (const t of Object.values(terrains)) {
    if (!t.regions) (t as { regions: SceneModel['terrains'][string]['regions'] }).regions = {};
    // v88: drop a surface class this build does not know and a non-numeric finished level.
    for (const r of Object.values(t.regions)) {
      if (r.surfaceClass !== undefined && !isSurfaceClass(r.surfaceClass)) delete r.surfaceClass;
      if (r.finishedLevel !== undefined && !Number.isFinite(r.finishedLevel)) delete r.finishedLevel;
    }
    // v93: a malformed ground kind or envelope is dropped.
    normalizeTerrainEnvelope(t);
    // v105: a malformed section display, or any malformed field of it, is dropped.
    normalizeTerrainSectionDisplay(t);
  }
  return terrains;
};

/**
 * Normalise an extrusion record, migrating the legacy single `innerProfileId`
 * to the `holeProfileIds` array and guaranteeing the array exists.
 */
const normalizeExtrusions = (
  raw: Record<Id, Extrusion & { innerProfileId?: Id }> | undefined,
): Record<Id, Extrusion> => {
  const out: Record<Id, Extrusion> = {};
  for (const [id, ex] of Object.entries(raw ?? {})) {
    const holes = ex.holeProfileIds ?? (ex.innerProfileId ? [ex.innerProfileId] : []);
    const { innerProfileId: _legacy, ...rest } = ex;
    out[id] = { ...rest, holeProfileIds: holes };
    if (rest.surfaceClass !== undefined && !isSurfaceClass(rest.surfaceClass)) delete out[id].surfaceClass;
  }
  return out;
};

/** A placeable carrying the legacy (v24) named storey-scope fields. */
type LegacyLevel = LevelVisible & { levelScope?: 'home' | 'all' | 'selective'; levelIds?: Id[] };

/**
 * v24 → v25: storey visibility moved from a named scope (`levelScope` +
 * `levelIds`) to a **relative** span (`levelSpan: { above, below }` + `allLevels`).
 * `all` → `allLevels`; `selective` → the bounding span of the named storeys around
 * the home level (contiguous sets convert exactly, non-contiguous over-show the
 * gaps); `home`/absent → nothing. The legacy fields are dropped.
 */
const migrateLevelScopes = (model: SceneModel): void => {
  const index = buildLevelIndex(model);
  const conv = (el: LegacyLevel): void => {
    if (el.levelScope === 'all') {
      el.allLevels = true;
    } else if (el.levelScope === 'selective') {
      const hi = index.get(el.levelId ?? LEVEL_0_ID);
      let above = 0;
      let below = 0;
      for (const id of el.levelIds ?? []) {
        const ti = index.get(id);
        if (hi == null || ti == null) continue;
        const d = ti - hi;
        if (d > 0) above = Math.max(above, d);
        else if (d < 0) below = Math.max(below, -d);
      }
      if (above > 0 || below > 0) el.levelSpan = { above, below };
    }
    delete el.levelScope;
    delete el.levelIds;
  };
  for (const ex of Object.values(model.extrusions)) conv(ex);
  for (const w of Object.values(model.walls)) conv(w);
  for (const t of Object.values(model.terrains)) conv(t);
  for (const g of Object.values(model.groups)) conv(g);
  for (const p of Object.values(model.profiles)) conv(p);
};

/**
 * v25 → v26: a group's member geometry moved onto a shared {@link ComponentDef}
 * (the basis for component instances). Build one def per legacy group from its
 * `memberIds`, point the group at it via `defId`, and drop the old field.
 */
const migrateGroupsToDefs = (model: SceneModel): void => {
  for (const g of Object.values(model.groups)) {
    const legacy = g as typeof g & { memberIds?: Id[]; defId?: Id };
    if (legacy.defId) continue;
    const defId = makeId('def');
    model.componentDefs[defId] = { id: defId, name: g.name, memberIds: legacy.memberIds ?? [] };
    legacy.defId = defId;
    delete legacy.memberIds;
  }
};

/**
 * Early v27: filled regions briefly stored raw `{ outer, holes }` point arrays; they
 * now store closed profiles (real edges) like an extrusion's face. Convert any
 * legacy record (no `outerProfileId`) by minting profiles from its rings, so a
 * dev-save from that build still loads. Idempotent — skips profile-based records.
 */
const migrateFilledRegionsToProfiles = (model: SceneModel): void => {
  for (const fr of Object.values(model.filledRegions)) {
    if (fr.outerProfileId) continue;
    const legacy = fr as unknown as { outer?: [number, number][]; holes?: [number, number][][] };
    fr.outerProfileId = createPolygonProfile(model, legacy.outer ?? [], `${fr.name} outline`);
    fr.holeProfileIds = (legacy.holes ?? [])
      .filter((h) => h.length >= 3)
      .map((h, i) => createPolygonProfile(model, h, `${fr.name} hole ${i + 1}`));
    delete legacy.outer;
    delete legacy.holes;
  }
};

/**
 * v29 → v30: terrain material region outlines became closed profiles of real
 * edges (per-edge pens / line types / per-view hiding, like filled regions).
 * Mint a profile from each region's stored `outline` when absent or dangling.
 * Idempotent — regions whose profile already exists pass through untouched.
 */
const migrateTerrainRegionProfiles = (model: SceneModel): void => {
  for (const t of Object.values(model.terrains)) {
    for (const r of Object.values(t.regions ?? {})) ensureTerrainRegionProfile(model, r);
  }
};

/**
 * v47→v48: `Variable.binding` (one target) became `bindings` (several). Wrap
 * every single-binding variable — solid-owned and model-scoped. Idempotent.
 */
const migrateVariableBindings = (model: SceneModel): void => {
  const wrap = (vars?: Record<Id, unknown>) => {
    for (const v of Object.values(vars ?? {})) {
      const rec = v as { binding?: unknown; bindings?: unknown[] };
      if (!rec.bindings) rec.bindings = rec.binding ? [rec.binding] : [];
      delete rec.binding;
    }
  };
  for (const r of Object.values(model.revolves)) wrap(r.variables);
  for (const ex of Object.values(model.extrusions)) wrap(ex.variables);
  wrap(model.variables);
};

/**
 * v47→v48, revolve-editor models only (the caller knows which Spaces are
 * editors): variables authored on individual drawn regions (extrusion records)
 * move onto the editor's own model-scoped table, so one variable can drive
 * several items. A region's `sectionRadius` binding becomes `regionRadius`
 * keyed by the region's id; link back-refs drop their `ownerId` (model scope).
 */
export const hoistEditorVariables = (model: SceneModel): void => {
  for (const ex of Object.values(model.extrusions)) {
    if (!ex.variables) continue;
    for (const v of Object.values(ex.variables)) {
      v.bindings = v.bindings.map((b): VariableTarget =>
        b.target === 'sectionRadius' ? { target: 'regionRadius', regionId: ex.id } : b,
      );
      (model.variables ??= {})[v.id] = v;
    }
    delete ex.variables;
  }
  for (const l of Object.values(model.links)) {
    if (l.distanceVariable && model.variables?.[l.distanceVariable.varId]) {
      l.distanceVariable = { varId: l.distanceVariable.varId };
    }
  }
};

/**
 * v57→v58, project-wide (the caller — `deserializeProject` — is the only place
 * that sees every Space's model at once, so this can't be a `normalizeModel`
 * single-model migration like most of these): parameters move from per-Space
 * to project-global. Unions every Space's `parameters` table by id — ids are
 * already globally unique (`makeId`'s counter is module-scoped app-wide), so
 * this is a safe union, never a collision — auto-suffixing any NAME collision
 * ("Height" → "Height (2)") so two distinct parameters never render
 * identically in a dropdown, per the user's "keep everything, don't silently
 * merge" call. `originSpaceId` back-fills from whichever Space each parameter
 * was found in during the walk (skipped if already stamped, e.g. re-running on
 * an already-global file). Every Space's `SceneModel.parameters` ends up
 * pointing at the SAME merged object. Idempotent — once every Space already
 * agrees, this is a no-op — so it runs unconditionally on every load rather
 * than being version-gated, self-healing any residual staleness for free.
 */
export const mergeGlobalParameters = (models: Record<Id, SceneModel>, spaceOrder: Id[]): void => {
  const merged: Record<Id, Parameter> = {};
  const usedNames = new Set<string>();
  for (const spaceId of spaceOrder) {
    const m = models[spaceId];
    if (!m) continue;
    for (const p of Object.values(m.parameters)) {
      if (merged[p.id]) continue; // already merged (ids are unique, but stay idempotent-safe)
      let name = p.name;
      let n = 2;
      while (usedNames.has(name)) name = `${p.name} (${n++})`;
      usedNames.add(name);
      merged[p.id] = { ...p, name, originSpaceId: p.originSpaceId ?? spaceId };
    }
  }
  // Calculated parameters (v74): bring every result up to date once, on the
  // merged table every Space now shares.
  const settled = recomputeCalculatedParameters(merged);
  for (const spaceId of spaceOrder) {
    const m = models[spaceId];
    if (m) m.parameters = settled;
  }
};

/** v38→v39: a single-profile revolve becomes one section carrying its material. */
const migrateRevolveSections = (model: SceneModel): void => {
  for (const r of Object.values(model.revolves)) {
    const legacy = r as unknown as { profileId?: Id; sections?: unknown };
    if (!r.sections && legacy.profileId) {
      r.sections = [{ profileId: legacy.profileId, ...(r.materialId ? { materialId: r.materialId } : {}) }];
      delete legacy.profileId;
    }
  }
};

/** v77→v78: a stair stores its seed as builder + params. A v67-v77 stair is the straight
 *  flight = 'basic'. Moves values, never invents or drops one; a record that already names
 *  a builder (known to this build or not) is left exactly as stored. Idempotent. */
const migrateStairSeeds = (model: SceneModel): void => {
  for (const s of Object.values(model.stairs ?? {})) {
    if (!s || typeof s !== 'object') continue;
    const rec = s as unknown as Record<string, unknown>;
    if (typeof rec.builder !== 'string' || rec.builder === '') {
      const bag = rec.params && typeof rec.params === 'object' && !Array.isArray(rec.params);
      const params: StairParams = bag ? { ...(rec.params as StairParams) } : {};
      for (const k of ['width', 'going', 'risers'] as const) {
        if (rec[k] !== undefined) params[k] = rec[k];
        delete rec[k];
      }
      rec.builder = 'basic';
      rec.params = params;
    } else if (rec.params === undefined) {
      rec.params = {};
    }
  }
};

/**
 * Coerce a parsed (untrusted) object into a valid SceneModel: light structural
 * check + fill any missing collections so older/partial models still load.
 *
 * Migration is forward-only by design (the always-latest app upgrades old
 * files on open).
 * A file from a *newer* schema is therefore refused rather than best-effort
 * loaded: silently accepting it risks dropping fields this build doesn't know
 * about and re-saving a downgraded file over the newer one.
 */
/**
 * v61 → v62 imported-model migration, run on the assembled model: records that
 * EMBED their geometry (v61 `parts`, or the pre-texture single `mesh`) mint a
 * shared {@link ImportedModelDef} and slim down to a `defId` reference.
 * Identical content (same FNV rev — e.g. many copies of one tree, each
 * embedding the full payload) dedupes to ONE def, which is the whole point:
 * the online save has a hard byte limit. Idempotent; v62 records pass through.
 */
const migrateImportedModelDefs = (model: SceneModel): void => {
  // Keyed by format as well as rev: the format decides how a payload draws
  // (UV origin, alpha mode), so equal content from two formats is two defs.
  const defByRev = new Map<string, Id>();
  for (const def of Object.values(model.importedModelDefs)) defByRev.set(`${def.format}|${def.rev}`, def.id);
  for (const im of Object.values(model.importedModels)) {
    if (im.defId && model.importedModelDefs[im.defId]) {
      delete im.parts;
      delete im.textures;
      delete im.mesh;
      continue;
    }
    // Legacy embedded shapes: pre-texture `mesh` wraps into one part first.
    const parts = im.parts && im.parts.length > 0 ? im.parts : im.mesh ? [{ mesh: im.mesh }] : [];
    if (parts.length === 0) continue; // dangling (no def, no payload) — renders empty
    const rev = importedContentRev(parts, im.textures);
    const format = im.format ?? 'glb';
    const key = `${format}|${rev}`;
    let defId = defByRev.get(key);
    if (!defId) {
      defId = makeId('imdef');
      defByRev.set(key, defId);
      model.importedModelDefs[defId] = {
        id: defId,
        fileName: im.fileName ?? im.name,
        format,
        parts,
        ...(im.textures ? { textures: im.textures } : {}),
        rev,
      };
    }
    im.defId = defId;
    delete im.parts;
    delete im.textures;
    delete im.mesh;
    delete im.fileName;
    delete im.format;
  }
};

/** A raw saved model's schema version; a missing one means the oldest (0). */
const rawModelVersion = (raw: unknown): number => {
  const v = (raw as { version?: unknown } | null)?.version;
  return typeof v === 'number' ? v : 0;
};

/** Known keys normalizeModel leaves out when a file has them empty: they never count as unknown. */
const ABSENT_SAFE_KEYS: ReadonlySet<string> = new Set<keyof SceneModel>([
  'variables',
  'memberPlacements',
  'referencePlanes',
  'memberArrays',
  'openingTypes',
  'slabTypes',
  'keynotes',
  'tagTemplates',
  'wallTypes',
  'schedules',
]);

/** Keys never taken from a file: they reach a prototype, or (`format`) mark a project file. */
const REFUSED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype', 'format']);

/**
 * Carry over, as stored, the top-level keys of a file that this build does not
 * know, so its next save keeps them (a branch can add a key without raising
 * SCHEMA_VERSION, and the newer-file guard then lets the file in). Runs before
 * the migrations: a key a migration deletes stays deleted.
 */
const keepUnknownKeys = (raw: object, model: SceneModel): void => {
  if (Array.isArray(raw)) return;
  const out = model as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(raw)) {
    if (Object.prototype.hasOwnProperty.call(out, k) || ABSENT_SAFE_KEYS.has(k) || REFUSED_KEYS.has(k)) continue;
    out[k] = v;
  }
};

const normalizeModel = (raw: unknown): SceneModel => {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Invalid project file: expected a JSON object.');
  }
  const m = raw as Partial<SceneModel> & { extrusions?: Record<Id, Extrusion & { innerProfileId?: Id }> };
  const base = emptyModel();
  const version = rawModelVersion(m);
  if (version > SCHEMA_VERSION) {
    throw new Error(
      `This file was saved with a newer app version (schema v${version}; this build supports up to v${SCHEMA_VERSION}). Refresh the page to get the latest version, then open it again.`,
    );
  }
  const model: SceneModel = {
    version,
    edges: m.edges ?? base.edges,
    // v9 → v10: standalone open paths (2D polylines) + their optional `levelId`
    // were added in schema v10. v10 → v11: an open path's `levelScope` ('all'
    // shows it on every storey) was added; absent = 'home'. v23 → v24: `levelScope`
    // gained a 'selective' value + an explicit `levelIds` set, and both fields
    // generalised to every placeable kind (extrusions/walls/terrains/groups), not
    // just open paths. All additive + absent-safe (absent ⇒ 'home'), so older
    // files load unchanged — every placeable collection passes through verbatim
    // (extrusions via the spread in `normalizeExtrusions`).
    profiles: m.profiles ?? base.profiles,
    parameters: m.parameters ?? base.parameters,
    // v48: model-scoped variables (a revolve editor's own table). Absent on
    // older files and on non-editor models — passes through verbatim.
    ...(m.variables ? { variables: m.variables } : {}),
    // v56: object-editor member placements (member id → placement offset). Absent
    // outside object editors / placed objects — passes through verbatim.
    ...(m.memberPlacements ? { memberPlacements: m.memberPlacements } : {}),
    // v57: object-editor reference planes (axis-aligned datums). Absent outside
    // object editors — passes through verbatim.
    ...(m.referencePlanes ? { referencePlanes: m.referencePlanes } : {}),
    // v81: object member arrays (member id → count-driven copies) and opening
    // type snapshots. Absent outside objects / typed openings; pass through.
    ...(m.memberArrays ? { memberArrays: m.memberArrays } : {}),
    ...(m.openingTypes ? { openingTypes: m.openingTypes } : {}),
    links: m.links ?? base.links,
    // Bidirectional reference-line glues. Additive + version-independent: files
    // saved before glues existed simply have none and default empty.
    glues: m.glues ?? base.glues,
    // v51 → v52: constructive fillet links (a live rounded corner). Additive;
    // older files have none and default empty.
    filletLinks: m.filletLinks ?? base.filletLinks,
    extrusions: normalizeExtrusions(m.extrusions),
    // v34 → v35: solids of revolution (the lathe verb) were added in schema v35;
    // older files have none and default empty.
    revolves: m.revolves ?? base.revolves,
    // v35 → v36: swept solids (cross-section along a rail) were added in schema
    // v36; older files have none and default empty.
    sweeps: m.sweeps ?? base.sweeps,
    // v36 → v37: lofted solids (ruled skin through sections) were added in schema
    // v37; older files have none and default empty.
    lofts: m.lofts ?? base.lofts,
    // v17 → v18: first-class walls (baseline + thickness, body derived) were
    // added in schema v18; older files have none and default empty. Walls +
    // extrusions later gained an optional `baseOffset` (bottom Z relative to the
    // home storey); absent = 0 (flush), so it passes through verbatim (walls) /
    // via the extrusion spread, no migration.
    walls: m.walls ?? base.walls,
    // v18 → v19: associative Solid Element Operations (target ⊖/∪/∩ operators) were
    // added in schema v19; older files have none and default empty.
    // v76: solidOps may reference terrains (passthrough, no migration).
    // v113: solidOps may reference beams and columns (passthrough; the bump keeps
    // an older build from pruning them as dangling).
    solidOps: m.solidOps ?? base.solidOps,
    // v25 → v26: a group's member geometry moved onto a shared ComponentDef (the
    // basis for component instances). Older files have no `componentDefs`; the
    // migration below builds one def per group from its legacy `memberIds`.
    componentDefs: m.componentDefs ?? base.componentDefs,
    // v1 → v2: the organizational layer (groups) was added in schema v2; older
    // files simply have none. v25 → v26: a group is now an instance referencing a
    // ComponentDef by `defId` (members moved to the def; migrated below).
    groups: m.groups ?? base.groups,
    // v2 → v3: named layers (with group assignment) were added in schema v3;
    // older files have none and every group is unassigned (always visible).
    layers: m.layers ?? base.layers,
    // v5 → v6: vertical datums (levels/storeys) were added in schema v6; older
    // files default to a single `level-0` @ elevation 0, and every level-less
    // extrusion resolves to it (its base Z stays 0), so a v5 file loads
    // pixel-identical. `levels` is never empty (the seed guarantees level-0).
    levels: m.levels && Object.keys(m.levels).length > 0 ? m.levels : base.levels,
    // v6 → v7: pen + material tables (appearance tier 1) were added in schema v7;
    // older files default to the seeded pen set + default material, and every
    // entity is ByLayer (no penId/materialId), so the look is unchanged. v13 → v14:
    // line type left the pen for the element (`normalizePens` strips it).
    pens: m.pens && Object.keys(m.pens).length > 0 ? normalizePens(m.pens) ?? base.pens : base.pens,
    // v14 → v15: line types became their own Resource table (`lineTypes`),
    // referenced by id. Older files seed the default set; element enum → id is
    // migrated below (when version < 15).
    lineTypes: m.lineTypes && Object.keys(m.lineTypes).length > 0 ? m.lineTypes : base.lineTypes,
    // The default material is always there (the look resolver's second tier,
    // and where a deleted material's terrain regions go): a table without it
    // (a hand-edited or foreign file) gets it back.
    materials:
      m.materials && Object.keys(m.materials).length > 0
        ? Object.prototype.hasOwnProperty.call(m.materials, 'mat-default') && m.materials['mat-default']
          ? m.materials
          : { ...m.materials, 'mat-default': base.materials['mat-default'] }
        : base.materials,
    // v115 → v116: the material texture pool; older files have none and
    // default empty (`normalizeTextures` below cleans it and the mappings).
    textures: m.textures ?? base.textures,
    // v21 → v22: named plan **fills** (2D poché, assigned by `fillId` to closed
    // polylines / walls / terrain / extrusion faces) were added in schema v22.
    // Older files seed the default fill set; no element carries a `fillId`, so the
    // look is unchanged (extrusion/terrain poché still comes from material hatch).
    fills: m.fills && Object.keys(m.fills).length > 0 ? m.fills : base.fills,
    // v22 → v23: user-defined **hatch patterns** (line families) referenced by a
    // fill's `pattern` id. Older files seed the default custom-pattern set; their
    // fills only reference built-in pattern ids, so the look is unchanged.
    hatchPatterns:
      m.hatchPatterns && Object.keys(m.hatchPatterns).length > 0 ? m.hatchPatterns : base.hatchPatterns,
    // v7 → v8: paper-space (views + sheets) added in schema v8; older files have
    // none (authoring-only), so they default empty. v11 → v12: a saved view's
    // captured `camera` / `hiddenLayers` / `spaceId`. v12 → v13: `hiddenDxfLayers`
    // (per-reference DXF layer visibility). All absent on older views — pass
    // through verbatim.
    views: m.views ?? base.views,
    // v63 → v64: section lines (plan markers driving section views). Older
    // files have none and default empty (additive, absent-safe).
    sectionLines: m.sectionLines ?? base.sectionLines,
    sheets: m.sheets ?? base.sheets,
    // v128 -> v129: pictures of 3D views on sheets. Older files have none (the key stays absent).
    ...(m.pictures ? { pictures: m.pictures } : {}),
    // v8 → v9: annotations (dimensions/text/area/tags) added in schema v9.
    // v18 → v19: text notes gained an optional `rotation` (glyph tilt, radians);
    // absent = 0 (upright), so older files load unchanged — no migration needed.
    // v86 → v86: a hosted annotation (`hostViewId`) whose view is gone is
    // dropped: its (h, v) point means nothing on the plan.
    annotations: dropOrphanHosted(m.annotations ?? base.annotations, m.views ?? base.views, m.sectionLines ?? base.sectionLines),
    // v3 → v4: reference documents (per Space) were added in schema v4; older
    // files simply have none. v108 → v109: a PDF reference's `page` (vector
    // underlay); a malformed one is dropped (`normalizeReferences`).
    references: normalizeReferences(m.references ?? base.references),
    // v4 → v5: topography (site) meshes were added in schema v5; older files
    // simply have none. v18 → v19: each terrain gains material `regions` (default
    // empty) — `normalizeTerrains` backfills the field on pre-v19 terrains.
    terrains: normalizeTerrains(m.terrains, base.terrains),
    // v60 → v61: imported external 3D models (embedded mesh + placement) were
    // added in schema v61; older files have none and default empty.
    importedModels: m.importedModels ?? base.importedModels,
    // v61 → v62: shared imported-model defs — the heavy payload split off each
    // placement; `migrateImportedModelDefs` (below) mints defs from any v61
    // records still embedding geometry.
    importedModelDefs: m.importedModelDefs ?? base.importedModelDefs,
    // v26 → v27: first-class 2D filled regions (poché areas, boolean-editable) were
    // added in schema v27; older files have none and default empty (additive,
    // absent-safe — the closed-polyline fills they used before still render).
    filledRegions: m.filledRegions ?? base.filledRegions,
    // v15 → v16: Project Information entries (named fields referenced from text).
    // Older files have none → seed the standard set; an explicitly-empty set is
    // honoured (the user may have deleted every entry).
    projectInfo: m.projectInfo ?? base.projectInfo,
    // v16 → v17: reusable text styles. Older files seed the default style; text
    // annotations without a `styleId` resolve to it.
    textStyles: m.textStyles && Object.keys(m.textStyles).length > 0 ? m.textStyles : base.textStyles,
    // v27 → v28: reusable dimension styles. Older files seed the default style
    // (the pre-styles built-in constants); dimensions without a `styleId`
    // resolve to it, so the look is unchanged.
    dimStyles: m.dimStyles && Object.keys(m.dimStyles).length > 0 ? m.dimStyles : base.dimStyles,
    // Stair styles (still v79, additive): a file without the table seeds the
    // default style; stairs without a `styleId` resolve to it. Records pass
    // through verbatim, `resolveStairStyle` reads them tolerantly.
    stairStyles: m.stairStyles && Object.keys(m.stairStyles).length > 0 ? m.stairStyles : base.stairStyles,
    // v28 → v29: renovation filters + per-status override styles. Older files
    // seed the standard set; no element carries a `renovation` (absent =
    // 'existing') and no view a `renovationFilterId`, so the look is unchanged —
    // the element/view fields pass through verbatim, no migration.
    renovationFilters:
      m.renovationFilters && Object.keys(m.renovationFilters).length > 0
        ? m.renovationFilters
        : base.renovationFilters,
    // Spread over the seeds so all three status keys exist even on a partial table.
    renovationStyles: { ...base.renovationStyles, ...(m.renovationStyles ?? {}) },
    // v39 → v40: named 3D style presets. Older files simply have none; view
    // `style3dId` references pass through verbatim, no migration. v123: a
    // style's light is read field by field.
    styles3d: normalizeStyles3d(m.styles3d ?? base.styles3d),
    // v65 → v66: wall openings. Older files simply have none.
    openings: m.openings ?? {},
    // v66 → v67: stairs. Older files simply have none. Records pass through
    // verbatim (unknown keys survive); `migrateStairSeeds` below moves a v67-v77
    // record's flat width/going/risers into its seed (builder + params).
    stairs: m.stairs ?? {},
    // v82 -> v83: roofs. Older files simply have none; records pass through
    // verbatim, except a levelId naming a missing storey, which is dropped (the
    // roof then stands on the ground level, where resolveRoof already drew it).
    roofs: normalizeRoofLevels(m.roofs ?? {}, m.levels && Object.keys(m.levels).length > 0 ? m.levels : base.levels),
    // v84 -> v85: rooms. Older files simply have none (normalizeRooms).
    rooms: normalizeRooms(m.rooms ?? {}, m.levels && Object.keys(m.levels).length > 0 ? m.levels : base.levels),
    // v72 → v73: plan regions. Older files simply have none.
    planRegions: m.planRegions ?? {},
    // v80 → v82: section profiles (seeded, like stair styles) and members. A file
    // without the table seeds the defaults; records pass through verbatim and
    // `resolveSectionProfile` reads them tolerantly. Older files have no members.
    sectionProfiles:
      m.sectionProfiles && Object.keys(m.sectionProfiles).length > 0 ? m.sectionProfiles : base.sectionProfiles,
    structuralMembers: m.structuralMembers ?? {},
    // v88 -> v89: slab types. Older files have none (the key stays absent);
    // unreadable layers are dropped and a type left with none is dropped.
    ...(m.slabTypes ? { slabTypes: normalizeSlabTypes(m.slabTypes) } : {}),
    // v96 -> v97: the keynote list and the tag templates. Older files have
    // none (the keys stay absent); `normalizeKitAnnotations` cleans them below.
    ...(m.keynotes ? { keynotes: m.keynotes } : {}),
    ...(m.tagTemplates ? { tagTemplates: m.tagTemplates } : {}),
    // v94 -> v95: railings. Older files simply have none (normalizeRailings).
    railings: normalizeRailings(m.railings ?? {}, m.levels && Object.keys(m.levels).length > 0 ? m.levels : base.levels),
    // v118 -> v119: free forms. Older files simply have none (normalizeFreeforms).
    freeforms: normalizeFreeforms(m.freeforms ?? {}, m.levels && Object.keys(m.levels).length > 0 ? m.levels : base.levels),
    // v123 -> v124: plants and planting areas. Older files simply have none (core/planting/normalize.ts).
    plants: normalizePlants(m.plants ?? {}, m.levels && Object.keys(m.levels).length > 0 ? m.levels : base.levels),
    plantingAreas: normalizePlantingAreas(m.plantingAreas ?? {}, m.levels && Object.keys(m.levels).length > 0 ? m.levels : base.levels),
    // v125 -> v126: lamps. Older files simply have none (core/lamp/normalize.ts).
    lamps: normalizeLamps(m.lamps ?? {}, m.levels && Object.keys(m.levels).length > 0 ? m.levels : base.levels),
    // v95 -> v96: wall types. Older files have none and the key stays absent
    // (walls keep their own thickness); records are read tolerantly.
    ...(m.wallTypes ? { wallTypes: normalizeWallTypes(m.wallTypes) } : {}),
    // v70 → v71: documentation data (folders, view/layer presets, sheet groups,
    // book order, issue sets, settings). Older files have none and default
    // empty; the new optional view/sheet/drawing fields pass through verbatim.
    viewFolders: m.viewFolders ?? base.viewFolders,
    viewPresets: m.viewPresets ?? base.viewPresets,
    layerPresets: m.layerPresets ?? base.layerPresets,
    sheetGroups: m.sheetGroups ?? base.sheetGroups,
    sheetOrder: Array.isArray(m.sheetOrder) ? m.sheetOrder : base.sheetOrder,
    issueSets: m.issueSets ?? base.issueSets,
    // v110 -> v111: schedules as project items. Older files have none (the key
    // stays absent); normalizeProjectSchedules cleans them below.
    ...(m.schedules ? { schedules: m.schedules } : {}),
    docSettings: normalizeShadowDocSettings(normalizeDocSettings({ ...base.docSettings, ...(m.docSettings ?? {}) })),
  };
  keepUnknownKeys(m, model);
  // v94: a datum offset that is not a finite number reads as none.
  if ('datumOffset' in model.docSettings && !(typeof model.docSettings.datumOffset === 'number' && Number.isFinite(model.docSettings.datumOffset)))
    delete model.docSettings.datumOffset;
  // v94: drop a level annotation that could never draw; a storey or host that is gone falls back.
  model.annotations = normalizeLevelAnnotations(model.annotations, model.levels);
  if (version < 15) migrateElementLineTypes(model);
  if (version < 25) migrateLevelScopes(model);
  if (version < 26) migrateGroupsToDefs(model);
  migrateFilledRegionsToProfiles(model); // early-v27 raw-ring → profile shape
  migrateTerrainRegionProfiles(model); // v29 → v30 outline → profile of real edges
  migrateRevolveSections(model); // v38 → v39 single profileId → sections[]
  migrateVariableBindings(model); // v47 → v48 single `binding` → `bindings[]`
  migrateImportedModelDefs(model); // v61 → v62 embedded payloads → shared defs
  normalizeImportedFinishes(model.importedModelDefs); // v125: the finish of glTF parts
  migrateStairSeeds(model); // v77 → v78 flat width/going/risers → builder + params
  // v76 -> v77: walls are individual segments. Splits every multi-run wall and
  // remaps openings, glue and solid ops; idempotent and version-independent, so
  // a chain arriving by any route (an older file, a hand-made one) is split too.
  splitMultiRunWalls(model);
  // v118: free doors and windows. A record that cannot stand is dropped; a lost storey or layer falls back.
  cleanOpeningsV118(model);
  // v70 → v71: store sheet + drawing numbers from today's positions (R-06), and
  // list every sheet once in the book order. Idempotent on a v71 file.
  stampDocNumbers(model, version < 71);
  // v84 -> v84: legacy flat elevation / section views become section-engine
  // views driven by elevation markers (decision D3). Idempotent: a converted
  // view has its `sectionLineId`, so it is never touched again.
  migrateLegacyElevations(model);
  // v87: roof plan flags. Only `true` on a plan view survives; anything else is dropped.
  normalizeRoofPlanFlags(model);
  // v100: a shadow time survives only on a plan view, and only when readable.
  normalizeShadowViews(model);
  // v123: a saved 3D camera keeps a lens only when it reads.
  for (const v of Object.values(model.views)) if (v?.camera3d) v.camera3d = normalizeLens(v.camera3d);
  // v89: a typed slab is as thick as its type; a type the file lacks is dropped.
  syncSlabHeights(model);
  // v90: placed objects' category, plan symbol and wall host (absent-safe).
  normalizeObjectTypeFields(model);
  // v92: a wall trimmed to a roof that is gone keeps its own flat top.
  pruneWallRoofLinks(model);
  // v99: building parts. A part record that does not read is dropped; ramps re-derive their tilt.
  normalizeParts(model);
  // v97: leaders cleaned; keynote tags, element tags and clouds that can no longer draw are dropped.
  normalizeKitAnnotations(model);
  // v96: a wall naming a wall type the file does not have is a plain wall.
  for (const w of Object.values(model.walls)) {
    if (w.wallTypeId !== undefined && !model.wallTypes?.[w.wallTypeId]) delete w.wallTypeId;
    if (w.typeFlipped !== undefined && w.typeFlipped !== true) delete w.typeFlipped;
  }
  // v102: turned stairs ('quarter', 'half') need no step here: a seed is read by
  // its own builder's `parse` on every resolve, and an unreadable one is kept.
  // v117, v121: the stringer stair ('stringer') likewise needs no step.
  // v103: schedule columns, opening frame and glazing, remarks, material product data.
  normalizeScheduleData(model);
  // v104: site marks, site walls and the plan's site levels switch (absent-safe).
  normalizeSiteContent(model);
  // v105: a plan display other than 'cut' or 'projection' is dropped (absent = follow the plan).
  normalizePlanDisplay(model);
  // v106: display order and text backgrounds (absent-safe).
  normalizeDrawOrder(model);
  // v112: text boxes (absent-safe; a ring or frame that does not read is dropped).
  normalizeTextBoxes(model);
  // v110: print settings (absent-safe; a value that does not read is dropped).
  normalizePrintSettings(model);
  // v116: material textures (absent-safe; an asset or mapping that does not read is dropped).
  normalizeTextures(model);
  // v129: sheet pictures and centre points (absent-safe; a value that does not read is dropped).
  normalizePictures(model);
  // v121: a stair part naming a material the file lacks draws in its own colour.
  normalizeStairMaterials(model);
  // v120: door, window and skylight types draw with project materials; an older file's types are linked here.
  bindAllTypeMaterials(model);
  // The migrations above upgraded the content to the CURRENT schema — stamp it,
  // so a re-save carries the truthful version and the newer-file guard in an
  // older build actually engages (a v5-stamped file full of v62 collections
  // would slip past it and get its unknown collections silently dropped).
  model.version = SCHEMA_VERSION;
  return model;
};

/**
 * v118: free doors and windows (`WallOpening.free`), cleaned in place. A free
 * record whose point, angle, depth, width or heights do not read is dropped; a
 * storey the file lacks falls back to level 0 (else the lowest storey), a layer
 * it lacks is removed, a missing head becomes the storey's height, and a record
 * that also names a wall stays free and loses the wall fields. Hosted records
 * are not touched. Returns one line per record dropped or mended (the report).
 */
export const cleanOpeningsV118 = (m: SceneModel): string[] => {
  const report: string[] = [];
  const table = m.openings as Record<Id, Record<string, unknown>> | undefined;
  if (!table) return report;
  const fallbackLevel = m.levels[LEVEL_0_ID] ? LEVEL_0_ID : orderedLevels(m)[0]?.id ?? LEVEL_0_ID;
  const num = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);
  for (const [id, o] of Object.entries(table)) {
    if (!o || typeof o !== 'object' || !('free' in o)) continue;
    if (o.free == null || o.free === false) {
      delete o.free; // an empty marker: a hosted record
      continue;
    }
    const f = o.free as { at?: unknown; angle?: unknown; thickness?: unknown };
    const where =
      typeof f !== 'object'
        ? 'the placement must be an object'
        : freePlacementProblem({
            at: (Array.isArray(f.at) ? f.at : []) as [number, number],
            angle: f.angle as number,
            thickness: f.thickness as number,
          });
    if (where || !num(o.width) || !((o.width as number) > 0)) {
      delete table[id];
      report.push(`free opening ${id} dropped: ${where ?? 'the width must be above 0'}`);
      continue;
    }
    if ('wallId' in o || 'segIndex' in o || 'distance' in o) {
      delete o.wallId;
      delete o.segIndex;
      delete o.distance;
      report.push(`free opening ${id}: wall fields removed`);
    }
    if (typeof o.levelId !== 'string' || !m.levels[o.levelId]) {
      report.push(`free opening ${id}: storey ${String(o.levelId)} not found, moved to ${fallbackLevel}`);
      o.levelId = fallbackLevel;
    }
    if (o.layerId !== undefined && (typeof o.layerId !== 'string' || !m.layers[o.layerId])) {
      report.push(`free opening ${id}: layer ${String(o.layerId)} not found, removed`);
      delete o.layerId;
    }
    if (o.renovation !== undefined && !RENOVATION_STATUSES.includes(o.renovation as never)) delete o.renovation;
    if (o.headHeight == null) {
      o.headHeight = levelHeight(m, o.levelId as Id);
      report.push(`free opening ${id}: head set to the storey height`);
    }
    const heights = openingHeightsProblem(o as { sillHeight?: number; headHeight?: number });
    if (heights) {
      delete table[id];
      report.push(`free opening ${id} dropped: ${heights}`);
    }
  }
  return report;
};

/** A type's or placed object's v90 fields, cleaned in place: a non-string category, malformed symbol items and a non-true wallMount are dropped. */
const cleanTypeFields = (o: { category?: unknown; planSymbol?: unknown; wallMount?: unknown }): void => {
  if (o.category !== undefined && (typeof o.category !== 'string' || !o.category.trim())) delete o.category;
  if (o.planSymbol !== undefined) {
    const sym = sanitizePlanSymbol(o.planSymbol);
    if (sym) o.planSymbol = sym;
    else delete o.planSymbol;
  }
  if (o.wallMount !== undefined && o.wallMount !== true) delete o.wallMount;
};

/**
 * v90: placed objects' type fields cleaned ({@link cleanTypeFields}); a wall
 * host whose wall is gone, or with a bad side or distance, is dropped (the
 * object keeps its transform). Idempotent.
 */
const normalizeObjectTypeFields = (m: SceneModel): void => {
  for (const g of Object.values(m.groups ?? {})) {
    cleanTypeFields(g);
    const h = g.wallHost as Partial<ObjectWallHost> | undefined;
    if (!h) continue;
    const ok = typeof h.wallId === 'string' && !!m.walls[h.wallId] && (h.side === 'left' || h.side === 'right') && Number.isFinite(h.along) && (h.gap === undefined || Number.isFinite(h.gap));
    if (!ok || !g.wallMount) delete g.wallHost;
  }
};

/**
 * v106: a `drawOrder` that is not a finite number is dropped from polylines,
 * filled regions and annotations; a text background that is not a boolean
 * and a padding that is not a finite number >= 0 are dropped. Idempotent.
 */
export const normalizeDrawOrder = (m: SceneModel): void => {
  const clean = (o: { drawOrder?: unknown } | undefined): void => {
    if (o && o.drawOrder !== undefined && !(typeof o.drawOrder === 'number' && Number.isFinite(o.drawOrder))) delete o.drawOrder;
  };
  for (const p of Object.values(m.profiles ?? {})) clean(p);
  for (const r of Object.values(m.filledRegions ?? {})) clean(r);
  for (const a of Object.values(m.annotations ?? {})) {
    if (!a) continue;
    clean(a as { drawOrder?: unknown });
    const t = a as { background?: unknown; backgroundPadding?: unknown; textBackground?: unknown };
    if (t.background !== undefined && typeof t.background !== 'boolean') delete t.background;
    if (t.textBackground !== undefined && typeof t.textBackground !== 'boolean') delete t.textBackground;
    if (t.backgroundPadding !== undefined && !(typeof t.backgroundPadding === 'number' && Number.isFinite(t.backgroundPadding) && t.backgroundPadding >= 0))
      delete t.backgroundPadding;
  }
};

/**
 * v112: a text note's `boxProfileId` that names no closed profile, or a
 * profile another note already holds, is dropped; a box on a note hosted on a
 * section or bound to one plan view is removed with its outline (boxes are
 * plan-wide). A point ring `boundary` (dev saves of the first text box build)
 * becomes an outline profile when it reads as >= 3 finite points, and is
 * dropped either way. A `frame` that is not a boolean is dropped. Idempotent.
 */
export const normalizeTextBoxes = (m: SceneModel): void => {
  const claimed = new Set<Id>();
  for (const a of Object.values(m.annotations ?? {})) {
    if (!a || a.kind !== 'text') continue;
    const t = a as { boundary?: unknown; frame?: unknown; boxProfileId?: unknown };
    const planWide = !a.hostViewId && !a.viewId;
    if (t.boxProfileId !== undefined) {
      const p = typeof t.boxProfileId === 'string' ? m.profiles[t.boxProfileId] : undefined;
      if (!p || p.type !== 'closedProfile' || claimed.has(p.id)) delete t.boxProfileId;
      else if (!planWide) removeTextBox(m, a.id);
      else claimed.add(p.id);
    }
    if (t.boundary !== undefined) {
      const ring = Array.isArray(t.boundary) && t.boundary.length >= 3 && t.boundary.every(isPoint) ? (t.boundary as Vec2[]) : null;
      delete t.boundary;
      if (ring && planWide && !a.boxProfileId) claimed.add((a.boxProfileId = createTextBoxProfile(m, ring.map((q): Vec2 => [q[0], q[1]]))));
    }
    if (t.frame !== undefined && typeof t.frame !== 'boolean') delete t.frame;
  }
};

/**
 * Parse a serialised single model. Throws on malformed JSON; performs a light
 * structural check and fills any missing collections so older/partial files
 * still load.
 */
export const deserializeModel = (json: string): SceneModel => normalizeModel(JSON.parse(json));

/** Discriminator marking a saved file as a whole multi-Space project. */
export const PROJECT_FORMAT = 'cad-d-project';

/** A loaded project: Space metadata + one normalised model per Space. */
export interface LoadedProject {
  activeSpaceId: Id;
  spaceOrder: Id[];
  spaces: Record<Id, Space>;
  /** One model per Space id (the active Space's plus every parked Space's). */
  models: Record<Id, SceneModel>;
  /**
   * Live workspace state at save time (v44): cameras, viewport layout, active
   * display context — reapplied on load so the file reopens where it was left.
   * Absent on pre-v44 files (nothing is restored).
   */
  session?: SessionSnapshot;
}

/** Serialise the whole workspace (all Spaces + their models) to a project file. */
export const serializeProject = (project: LoadedProject): string => JSON.stringify(projectSaveRoot(project), null, 2);

/**
 * The object a project file is the JSON of. The parts save (saveParts.ts)
 * cuts this object up without ever stringifying it whole.
 */
export const projectSaveRoot = (project: LoadedProject): Record<string, unknown> => ({
  format: PROJECT_FORMAT,
  version: SCHEMA_VERSION,
  ...project,
});

/**
 * Parse a saved file. Returns a consistent {@link LoadedProject} for the project
 * format, or `null` for a legacy single-model file (so the caller can fall back
 * to {@link deserializeModel}). Reconciles `spaceOrder` / `activeSpaceId` against
 * the Spaces actually present, and fills an empty model for any Space missing one.
 */
export const deserializeProject = (json: string): LoadedProject | null => projectFromParsed(JSON.parse(json));

/**
 * Parse a saved file once, whichever format it is: a project file gives
 * `{ project }`, a legacy single-model file `{ model }` (normalised as
 * {@link deserializeModel} would). Throws as those two do on a malformed file.
 * A save of a large model is many megabytes, so parsing it once saves a full
 * `JSON.parse` on the legacy path.
 */
export const deserializeSaveFile = (json: string): { project: LoadedProject } | { model: SceneModel } =>
  deserializeSaveObject(JSON.parse(json));

/**
 * {@link deserializeSaveFile} on an already parsed save (a parts save is
 * assembled as an object and never exists as one JSON string). The object is
 * consumed: its records become the loaded model's.
 */
export const deserializeSaveObject = (raw: unknown): { project: LoadedProject } | { model: SceneModel } => {
  // projectFromParsed leaves a non-project object untouched before it returns null.
  const project = projectFromParsed(raw);
  return project ? { project } : { model: normalizeModel(raw) };
};

const projectFromParsed = (raw: unknown): LoadedProject | null => {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Invalid project file: expected a JSON object.');
  }
  const r = raw as Record<string, unknown>;
  if (r.format !== PROJECT_FORMAT) return null; // legacy single model — caller handles

  const spaces = (r.spaces ?? {}) as Record<Id, Space>;
  const spaceIds = Object.keys(spaces);
  if (spaceIds.length === 0) throw new Error('Invalid project file: no spaces.');
  // v90: object types' category, plan symbol and wall mount (absent-safe).
  for (const sp of Object.values(spaces)) if (sp?.object) cleanTypeFields(sp.object);
  normalizeSpaceSpecs(spaces); // v103: a hosted type's frame and glazing

  const rawModels = (r.models ?? {}) as Record<Id, unknown>;
  const models: Record<Id, SceneModel> = {};
  for (const id of spaceIds) {
    // The saved schema, read BEFORE normalizeModel stamps SCHEMA_VERSION (a
    // missing version means the oldest schema); project-level migrations gate on it.
    const rawVersion = rawModelVersion(rawModels[id]);
    models[id] = id in rawModels ? normalizeModel(rawModels[id]) : emptyModel();
    // v47 → v48: revolve-editor variables moved off regions onto the editor's
    // model — only the project level knows which Spaces are editors.
    if (id in rawModels && spaces[id]?.revolve && rawVersion < 48) hoistEditorVariables(models[id]);
  }
  // v57 → v58: parameters move from per-Space to project-global — only the
  // project level sees every Space's model at once, so this runs here (not in
  // normalizeModel) once every model above is individually normalized.
  mergeGlobalParameters(models, spaceIds);

  // Honour the saved order, drop ids for missing Spaces, append any extras.
  const listed = (Array.isArray(r.spaceOrder) ? r.spaceOrder : []) as Id[];
  const spaceOrder = [
    ...listed.filter((id) => spaces[id]),
    ...spaceIds.filter((id) => !listed.includes(id)),
  ];

  const activeSpaceId =
    typeof r.activeSpaceId === 'string' && spaces[r.activeSpaceId] ? r.activeSpaceId : spaceOrder[0];
  // Text styles are project-wide (Dev Note 2bba999f): one table every Space shares,
  // merged in the saved Space order so the host's copy of a style wins.
  mergeGlobalTextStyles(models, spaceOrder, (id) => spaces[id]?.name);

  // v44 session block: pass through when shaped like an object; the loader
  // validates individual ids/values on apply, so no deep check here.
  const loadedSession =
    typeof r.session === 'object' && r.session !== null ? (r.session as SessionSnapshot) : undefined;
  // v71 → v72: the trace became a view setting; move each Space's legacy trace
  // onto that Space's working canvas and the model's 2D views.
  const session = migrateTraceRefs(spaces, spaceOrder, activeSpaceId, loadedSession, models);
  // v115: a 2D drawing's views join the model's one view list (idempotent).
  migrateDrawingViews(spaces, spaceOrder, activeSpaceId, models);
  // Traces of Spaces the project no longer has never survive a load.
  const spaceSet = new Set(spaceIds);
  for (const id of spaceIds) sweepDanglingTraces(models[id], spaceSet, id);

  return { activeSpaceId, spaceOrder, spaces, models, ...(session ? { session } : {}) };
};

/**
 * v72 (2026-11-08): the trace reference is a view setting. A file saved
 * before it carries `Space.traceRef`, which every view of that Space showed;
 * move it where it lives now, so nothing disappears: the model's onto the
 * session's working trace AND onto each 2D view of the model that has none
 * (opening a view applies its own trace), each 2D drawing's onto
 * `session.itemTraces`. A value the session or a view already holds wins.
 * Idempotent: the legacy field is removed from every Space.
 */
export const migrateTraceRefs = (
  spaces: Record<Id, Space>,
  spaceOrder: Id[],
  activeSpaceId: Id,
  session: SessionSnapshot | undefined,
  models: Record<Id, SceneModel> = {},
): SessionSnapshot | undefined => {
  const legacy = Object.entries(spaces).filter(([, sp]) => sp?.traceRef);
  if (!legacy.length) return session;
  const hostId = hostSpaceIdOf({ spaces, spaceOrder, activeSpaceId });
  const out: SessionSnapshot = { ...(session ?? {}) };
  const itemTraces = { ...(out.itemTraces ?? {}) };
  for (const [sid, sp] of legacy) {
    const t = sp.traceRef!;
    if (spaces[t.spaceId] && t.spaceId !== sid) {
      if (sid === hostId) {
        if (!('trace' in out)) out.trace = { ...t };
        for (const v of Object.values(models[sid]?.views ?? {})) if (v.kind !== '3d' && !v.trace) v.trace = { ...t };
      } else if (!itemTraces[sid]) itemTraces[sid] = { ...t };
    }
    const { traceRef: _moved, ...rest } = sp;
    spaces[sid] = rest;
  }
  if (Object.keys(itemTraces).length) out.itemTraces = itemTraces;
  return out;
};
