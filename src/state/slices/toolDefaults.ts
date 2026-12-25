/**
 * What each creating tool makes next (Dev Note 9527f046: "properties of the
 * element to be created should be exposed so they can be edited prior to
 * placing ... any tool that creates an entity in model space should have at
 * least basic properties exposed"). Properties edits it while a tool is armed
 * (panels/ToolProperties.tsx), the tools read it when they create, and the
 * project save carries it (`session.toolValues`, read back by
 * `toolValuesFromSaved`). `common.layerId` is the layer every new layer-bearing element goes
 * on; the renovation status of new elements is the store's
 * `workingRenovationStatus`, shown on the same card. An invalid value is ignored.
 *
 * The Stair tool's values are a stair SEED (builder id + that builder's params,
 * v78): the tool places it whole, and an edit takes the same builder gate as an
 * edit of a placed stair (`patchStairSeed`). The stair style of a new stair is
 * no part of the seed: it has its own slot, `stairDisplay.styleId`, on the
 * generic path like the other resource ids.
 */
import {
  DEFAULT_BEAM_ANCHOR,
  DEFAULT_BEAM_Z,
  DEFAULT_COLUMN_ANCHOR,
  DEFAULT_COLUMN_HEIGHT,
  DEFAULT_ROOF_OVERHANG,
  DEFAULT_ROOF_PITCH,
  DEFAULT_ROOF_THICKNESS,
  DEFAULT_STAIR_BUILDER,
  isCardinalPoint,
  openingHeightsProblem,
  DEFAULT_WALL_THICKNESS,
  PLANT_VARY,
  PLANTING_AREA_KINDS,
  LAMP_KINDS,
  RENOVATION_STATUSES,
  newStairSeed,
  patchStairSeed,
  type Id,
  type RenovationStatus,
  type SceneModel,
  type StairSeed,
  type StairHeightFields,
} from '@core/index';
import type { AppState, ToolDefaults } from '../store';
import type { StoreSlice } from './types';
import { initialPlantDefaults, PLANT_SPECIES_IDS } from './plantDefaults';
import { initialLampDefaults } from './lampDefaults';

/** Default height (mm) for an extrusion created from a freshly drawn region. */
export const DEFAULT_EXTRUSION_HEIGHT = 3000;

type ToolDefaultsSlice = Pick<AppState, 'toolDefaults' | 'setToolDefaults'>;

/** Head height (mm above the wall base, or the storey floor for a free one) of a new door or window. */
export const DEFAULT_OPENING_HEAD = 2100;

/** Depth (mm) of a new free door or window (v118): a typical stud wall. */
export const DEFAULT_FREE_DEPTH = 100;

export const initialToolDefaults = (): ToolDefaults => ({
  common: { layerId: null, planDisplay: 'projection' },
  freeform: { shape: 'rectangle' },
  plant: initialPlantDefaults(),
  plantingArea: { kind: 'lawn' },
  lamp: initialLampDefaults(),
  wall: { thickness: DEFAULT_WALL_THICKNESS, justification: 'center', height: null, baseOffset: 0, wallTypeId: null },
  slab: { height: DEFAULT_EXTRUSION_HEIGHT, baseOffset: 0 },
  door: { width: 920, headHeight: DEFAULT_OPENING_HEAD, standalone: false, thickness: DEFAULT_FREE_DEPTH },
  window: { width: 1800, sillHeight: 900, headHeight: DEFAULT_OPENING_HEAD, standalone: false, thickness: DEFAULT_FREE_DEPTH },
  stair: newStairSeed() ?? { builder: DEFAULT_STAIR_BUILDER, params: {} },
  stairDisplay: { styleId: null },
  stairHeight: { baseOffset: 0, topLinked: true, topLevelId: null, topOffset: 0, height: 3000 },
  beam: { sectionProfileId: null, materialId: null, anchor: DEFAULT_BEAM_ANCHOR, roll: 0, mirrored: false, startZ: DEFAULT_BEAM_Z, endZ: DEFAULT_BEAM_Z },
  column: {
    sectionProfileId: null,
    materialId: null,
    anchor: DEFAULT_COLUMN_ANCHOR,
    rotation: 0,
    mirrored: false,
    baseOffset: 0,
    topLinked: true,
    topLevelId: null,
    topOffset: 0,
    height: DEFAULT_COLUMN_HEIGHT,
  },
  roof: {
    pitch: DEFAULT_ROOF_PITCH,
    plateHeight: null,
    overhang: DEFAULT_ROOF_OVERHANG,
    vergeOverhang: 0,
    thickness: DEFAULT_ROOF_THICKNESS,
    materialId: null,
  },
  polyline: { penId: null, lineTypeId: null },
  fill: { fillId: null },
  dimension: { styleId: null, textStyleId: null },
  text: { height: null, styleId: null },
  openingType: { door: null, window: null },
});

/** The tool values of a state (a slice under test may run without this slice installed). */
export const toolDefaultsOf = (s: { toolDefaults?: ToolDefaults }): ToolDefaults => s.toolDefaults ?? initialToolDefaults();

/** `{ layerId }` for a new element: the tools' layer while it still exists, else nothing. */
export const newElementLayer = (s: { toolDefaults?: ToolDefaults; model: SceneModel }): { layerId?: Id } => {
  const id = toolDefaultsOf(s).common.layerId;
  return id && s.model.layers?.[id] ? { layerId: id } : {};
};

/**
 * The Stair tool's height values as the height fields of a stair on `levelId`
 * (v80): what the tool card shows and what a placed stair gets. A linked
 * storey that is gone, or not above that storey, reads as the next storey.
 */
export const toolStairHeightFields = (
  h: ToolDefaults['stairHeight'] | undefined,
  levelId: Id | null | undefined,
  levels?: SceneModel['levels'],
): StairHeightFields => {
  const v = h ?? initialToolDefaults().stairHeight;
  const home = levels ? levels[levelId ?? ''] : undefined;
  const top = v.topLevelId && levels ? levels[v.topLevelId] : undefined;
  const topOk = !!v.topLevelId && (!levels || (top !== undefined && (!home || top.elevation > home.elevation)));
  return {
    ...(levelId ? { levelId } : {}),
    ...(v.baseOffset ? { baseOffset: v.baseOffset } : {}),
    ...(v.topLinked ? {} : { topLinked: false }),
    ...(topOk && v.topLevelId ? { topLevelId: v.topLevelId } : {}),
    ...(v.topOffset ? { topOffset: v.topOffset } : {}),
    height: v.height,
  };
};

/**
 * The Stair tool's seed after `patch`, or null when the edit is refused. `params`
 * merge into the seed through its builder's gate; naming another registered
 * `builder` starts from that builder's defaults (an id this build does not have
 * is never armed).
 */
const patchedStairTool = (cur: StairSeed, patch: Partial<StairSeed>): StairSeed | null => {
  const from = patch.builder === undefined || patch.builder === cur.builder ? cur : newStairSeed(patch.builder);
  return from && patchStairSeed(from, patch.params ?? {});
};

/** Fields that must be a positive number (the rest only need to be finite, or null). */
const POSITIVE = new Set(['thickness', 'width', 'height', 'pitch', 'spread', 'output', 'temperature', 'angle', 'length']);

/**
 * The patch with every unusable value dropped: the Wall, Slab, Door and Window
 * values, and the Stair tool's height values. A stair SEED value never comes
 * through here (its builder's gate decides, see `setToolDefaults`).
 */
export const validToolPatch = <T extends object>(patch: Partial<T>, kind?: string): Partial<T> => {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(patch) as [keyof T & string, unknown][]) {
    if (v === null) {
      // "Follows the wall / storey / style", or "none" for a resource id.
      if (k === 'height' || k === 'headHeight' || k === 'plateHeight' || k.endsWith('Id')) (out as Record<string, unknown>)[k] = null;
      continue;
    }
    if (typeof v === 'string') {
      if (v) (out as Record<string, unknown>)[k] = v; // justification, a resource id
      continue;
    }
    if (typeof v === 'boolean') {
      (out as Record<string, unknown>)[k] = v; // a switch (the stair's top link)
      continue;
    }
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    // A lamp's height is a place above its storey: on it or below is one too.
    if (POSITIVE.has(k) && !(v > 0) && !(kind === 'lamp' && k === 'height')) continue;
    if ((k === 'sillHeight' || k === 'headHeight' || k === 'overhang' || k === 'vergeOverhang') && v < 0) continue;
    // A roof pitch is above 0 and below 80 degrees (the solver's range).
    if (k === 'pitch' && !(v < (80 * Math.PI) / 180)) continue;
    // A beam / column reference point is a cardinal point, 1-10.
    if (k === 'anchor' && !isCardinalPoint(v)) continue;
    (out as Record<string, unknown>)[k] = v;
  }
  return out;
};

const isBag = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** True when `k` is an own key of `o` (inherited names such as `toString` do not count). */
const owns = (o: object | undefined, k: string): boolean => !!o && Object.prototype.hasOwnProperty.call(o, k);

/** The model table each id-valued tool value names. */
const ID_TABLES: Record<string, (m: SceneModel) => Record<Id, unknown> | undefined> = {
  'common.layerId': (m) => m.layers,
  'polyline.penId': (m) => m.pens,
  'polyline.lineTypeId': (m) => m.lineTypes,
  'fill.fillId': (m) => m.fills,
  'dimension.styleId': (m) => m.dimStyles,
  'dimension.textStyleId': (m) => m.textStyles,
  'text.styleId': (m) => m.textStyles,
  'stairDisplay.styleId': (m) => m.stairStyles,
  'stairHeight.topLevelId': (m) => m.levels,
  'beam.sectionProfileId': (m) => m.sectionProfiles,
  'beam.materialId': (m) => m.materials,
  'column.sectionProfileId': (m) => m.sectionProfiles,
  'column.materialId': (m) => m.materials,
  'column.topLevelId': (m) => m.levels,
  'slab.slabTypeId': (m) => m.slabTypes,
  'roof.materialId': (m) => m.materials,
  'wall.wallTypeId': (m) => m.wallTypes,
};

/**
 * The values each string-enum tool value may take, by "kind.key". A saved
 * string that is no resource id (ID_TABLES) loads only when it is listed here,
 * so a new enum value needs its row (tests/ui/freeformPalette.test.tsx checks
 * that every string default has one).
 */
export const TOOL_ENUMS: Record<string, readonly unknown[]> = {
  'wall.justification': ['center', 'left', 'right'],
  'common.planDisplay': ['projection', 'cut', 'follow'],
  'freeform.shape': ['rectangle', 'polygon'],
  'plant.species': PLANT_SPECIES_IDS,
  'plant.vary': PLANT_VARY,
  'plantingArea.kind': PLANTING_AREA_KINDS,
  'lamp.kind': LAMP_KINDS,
};

/**
 * A saved stair seed through its builder's gate: null for a builder this build
 * does not have, that builder's defaults when its params are refused.
 */
const savedStairSeed = (from: Record<string, unknown>): StairSeed | null => {
  try {
    if (typeof from.builder !== 'string') return null;
    const fresh = newStairSeed(from.builder);
    if (!fresh) return null;
    // A tool seed saved before v80 has no `risersAuto`, which a stored stair reads
    // as off. The tool's seed is the NEXT stair, and a new stair counts (v80).
    const params = isBag(from.params) && fresh.builder === 'basic' && !('risersAuto' in from.params)
      ? { ...from.params, risersAuto: true }
      : from.params;
    return patchStairSeed({ builder: fresh.builder, params } as StairSeed, {}) ?? fresh;
  } catch {
    return null;
  }
};

/**
 * Tool values read from a save (`session.toolValues.defaults`, any shape) for
 * the loaded `models` (one model, or every Space's model of the project): the
 * initial values with every usable saved value merged in through the gates
 * `setToolDefaults` uses. Unknown tools and keys are dropped, a resource id
 * none of the models has becomes null, and a stair seed of a builder this
 * build does not have falls back to the default seed. Never throws.
 */
export const toolDefaultsFromSaved = (saved: unknown, models: SceneModel | readonly SceneModel[]): ToolDefaults => {
  const out = initialToolDefaults();
  if (!isBag(saved)) return out;
  const all: readonly SceneModel[] = Array.isArray(models) ? models : [models as SceneModel];
  const slots = out as unknown as Record<string, Record<string, unknown>>;
  for (const kind of Object.keys(slots)) {
    const from = saved[kind];
    if (!isBag(from)) continue;
    if (kind === 'stair') {
      out.stair = savedStairSeed(from) ?? out.stair;
      continue;
    }
    if (kind === 'openingType') {
      // Object Space ids (v81): checked when the tool places (a Space that is
      // gone or no longer hosted gives an untyped opening).
      for (const k of ['door', 'window'] as const) {
        const v = from[k];
        if (typeof v === 'string' && v) out.openingType[k] = v;
      }
      continue;
    }
    const slot = slots[kind];
    const known = Object.fromEntries(Object.entries(from).filter(([k]) => owns(slot, k)));
    for (const [k, v] of Object.entries(validToolPatch(known, kind))) {
      const table = ID_TABLES[`${kind}.${k}`];
      if (table) slot[k] = typeof v === 'string' && all.some((m) => owns(table(m), v)) ? v : null;
      else if (TOOL_ENUMS[kind + '.' + k] || typeof v === 'string') {
        // An enum takes a listed value only; a string lands nowhere else.
        if (TOOL_ENUMS[kind + '.' + k]?.includes(v)) slot[k] = v;
      } else if (typeof v === 'boolean') {
        if (typeof slot[k] === 'boolean') slot[k] = v;
      } else if (typeof v === 'number' ? typeof slot[k] === 'number' || slot[k] === null : slot[k] === null) slot[k] = v;
      // A saved blank door / window head keeps the 2100 default: every save before
      // that default wrote blank, so a chosen blank cannot be told from it.
    }
    // A head at or below the sill cuts no hole: it reads as blank (the wall top).
    if ((kind === 'door' || kind === 'window') && openingHeightsProblem(out[kind])) out[kind].headHeight = null;
  }
  return out;
};

/**
 * The tool state a just-loaded project starts on: its saved `session.toolValues`
 * validated against `models`, or the initial values when the file has none, so
 * a file never opens on the previous file's tool values.
 */
export const toolValuesFromSaved = (
  saved: unknown,
  models: SceneModel | readonly SceneModel[],
): Pick<AppState, 'toolDefaults' | 'workingRenovationStatus'> => {
  const bag = isBag(saved) ? saved : {};
  const status = bag.renovationStatus as RenovationStatus;
  return {
    toolDefaults: toolDefaultsFromSaved(bag.defaults, models),
    workingRenovationStatus: RENOVATION_STATUSES.includes(status) ? status : 'existing',
  };
};

export const createToolDefaultsSlice: StoreSlice<ToolDefaultsSlice> = (set, get) => ({
  toolDefaults: initialToolDefaults(),

  setToolDefaults: (kind, patch) => {
    if (kind === 'stair') {
      const stair = patchedStairTool(get().toolDefaults.stair, patch as Partial<StairSeed>);
      if (stair) set({ toolDefaults: { ...get().toolDefaults, stair } });
      return;
    }
    if (kind === 'openingType') {
      // Space ids, or null for an untyped opening (validToolPatch keeps nulls of `*Id` keys only).
      const p = patch as Partial<ToolDefaults['openingType']>;
      const next = { ...get().toolDefaults.openingType };
      for (const k of ['door', 'window'] as const) if (k in p && (p[k] === null || typeof p[k] === 'string')) next[k] = p[k] || null;
      set({ toolDefaults: { ...get().toolDefaults, openingType: next } });
      return;
    }
    const clean = validToolPatch(patch, kind);
    if (Object.keys(clean).length === 0) return;
    const s = get();
    const toolDefaults = { ...s.toolDefaults, [kind]: { ...s.toolDefaults[kind], ...clean } };
    if (kind === 'door' || kind === 'window') {
      const reason = openingHeightsProblem(toolDefaults[kind as 'door' | 'window']);
      if (reason !== null) {
        s.setNotice(`New ${kind} not changed: ${reason}.`);
        return;
      }
    }
    // A running Door / Window tool previews at the new width straight away. A
    // change of Host drops the click it was waiting on (a wall place or a centre).
    const tool = s.openingTool;
    const width = (clean as { width?: number }).width;
    const host = (clean as { standalone?: boolean }).standalone;
    const hostChanged = !!tool && tool.kind === kind && host !== undefined && host !== !!s.toolDefaults[kind as 'door' | 'window'].standalone;
    set({
      toolDefaults,
      ...(tool && tool.kind === kind && (width !== undefined || hostChanged)
        ? { openingTool: { ...tool, ...(width !== undefined ? { width } : {}), ...(hostChanged ? { pending: null, pendingFree: null } : {}) } }
        : {}),
    });
  },
});
