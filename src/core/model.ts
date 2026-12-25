/**
 * Model container helpers: construction, id generation, and pure query/lookup
 * functions over a SceneModel. Mutation that drives parametric propagation
 * lives in solver/resolve.ts; this file holds the low-level building blocks.
 */

import {
  isFreeOpening,
  type SceneModel,
  type DocSettings,
  type Edge,
  type Profile,
  type Parameter,
  type Link,
  type RigidOffsetLink,
  type VertexOffsetLink,
  type FilletLink,
  type Level,
  type Layer,
  type Pen,
  type LineStyle,
  type SurfaceMaterial,
  type Fill,
  type HatchPattern,
  type ProjectInfoEntry,
  type TextStyle,
  type DimStyle,
  type StairStyle,
  type Wall,
  type WallJustification,
  type WallBaselineArc,
  type SolidOp,
  type SolidOperation,
  type SolidOpExtrude,
  type FilledRegion,
  type LevelVisible,
  type RenovationFilter,
  type RenovationStatus,
  type RenovationStyle,
  type Id,
  SCHEMA_VERSION,
  LEVEL_0_ID,
  DEFAULT_MATERIAL_ID,
  DEFAULT_TEXT_STYLE_ID,
  DEFAULT_DIM_STYLE_ID,
  DEFAULT_STAIR_STYLE_ID,
  DEFAULT_RENO_FILTER_ID,
  RENO_FILTER_DEMOLITION_ID,
  RENO_FILTER_AFTER_DEMO_ID,
  RENO_FILTER_PROPOSED_ID,
  DEFAULT_WALL_THICKNESS,
  SOLID_LINE_ID,
  type Terrain,
  type TerrainRegion,
  type RevolveSection,
} from './types';
import { isSealedTable } from './deps/depsIndex';
import { type Vec2, equals, sub, clone, distance } from './geometry/vec2';
import { linkVariableValue, filletVariableValue } from './variables';
import {
  isArc,
  arcFromChord,
  arcPointAt,
  arcParamOfAngle,
  arcSegmentArea,
  arcMidpoint,
  arcClosestPoint,
  tessellateEdgePoints,
  ARC_TOL_MM,
} from './geometry/arc';
import { filletArc, type FilletFailure } from './geometry/fillet';
import { signedPolygonArea } from './geometry/polygon';
import { defaultStairStyle } from './stairs/style';
import { defaultSectionProfiles } from './profiles/resolve';
import { wallTypeOf, wallTypeThickness } from './wall/wallTypes';
import {
  extrusionOwningProfile,
  filledRegionOwningProfile,
  terrainRegionOwningProfile,
  textOwningProfile,
  solidOpsTargeting,
  isSolidOpOperator,
  isSolidOpTarget,
  linksWithReference,
  linksWithDistanceParameter,
  isEdgeLinkDependent,
} from './deps/lookups';

let idCounter = 0;
let idSource: ((prefix: string) => Id) | null = null;

const defaultId = (prefix: string): Id => `${prefix}_${Date.now().toString(36)}_${(idCounter++).toString(36)}`;

/** Generate a readable, unique id with a type prefix. */
export const makeId = (prefix: string): Id => (idSource ? idSource(prefix) : defaultId(prefix));

/**
 * Run `fn` and return the ids `makeId` handed out during it, in order. They are
 * the ids `makeId` would have made anyway (from the current source, or the
 * default), so recording changes nothing. The commit tap (state/commitTap.ts)
 * uses it so a test can replay a transform with the same ids (withIdSource).
 */
export const recordingIds = <T>(fn: () => T, into: Id[] = []): { value: T; ids: Id[] } => {
  const prev = idSource;
  const ids = into; // also filled when fn throws
  idSource = (prefix) => {
    const id = prev ? prev(prefix) : defaultId(prefix);
    ids.push(id);
    return id;
  };
  try {
    return { value: fn(), ids };
  } finally {
    idSource = prev;
  }
};

/**
 * Run `fn` with `makeId` handing out `ids` first, in order, then drawing from
 * the source that was current before (or the default). The commit's
 * copy-on-write fallback uses it to rerun a transform with the ids its failed
 * draft attempt drew: a rerun that needs more ids gets fresh ones from the
 * outer source, never from itself.
 */
export const withIdReplay = <T>(ids: readonly Id[], fn: () => T): T => {
  const prev = idSource;
  let next = 0;
  idSource = (prefix) => (next < ids.length ? ids[next++] : prev ? prev(prefix) : defaultId(prefix));
  try {
    return fn();
  } finally {
    idSource = prev;
  }
};

/**
 * Run `fn` with `makeId` drawing from `source` (a seeded generator builds the
 * same ids every run, e.g. the stress projects). The previous source is
 * restored afterwards, also when `fn` throws.
 */
export const withIdSource = <T>(source: (prefix: string) => Id, fn: () => T): T => {
  const prev = idSource;
  idSource = source;
  try {
    return fn();
  } finally {
    idSource = prev;
  }
};

/**
 * The default pen set seeded into every model: a fine→heavy weight ladder in
 * solid black, the canonical CAD starting palette. Stable ids so assignments +
 * migrations are reproducible.
 */
export const defaultPens = (): Record<Id, Pen> => ({
  'pen-fine': { id: 'pen-fine', name: 'Fine', color: '#1e293b', weight: 0.13 },
  'pen-medium': { id: 'pen-medium', name: 'Medium', color: '#1e293b', weight: 0.25 },
  'pen-heavy': { id: 'pen-heavy', name: 'Heavy', color: '#0f172a', weight: 0.5 },
  'pen-extra': { id: 'pen-extra', name: 'Extra Heavy', color: '#000000', weight: 0.7 },
});

/**
 * The default line-type table seeded into every model. Lengths are authored in
 * **paper millimetres** (`scale: 'paper'`), the canonical CAD convention. `Solid`
 * carries no segments. `Center` shows off a multi-segment rhythm (long + short),
 * the same construction the editor lets you extend (double-dash, etc.). Stable
 * ids so assignments + migrations are reproducible.
 */
export const defaultLineTypes = (): Record<Id, LineStyle> => ({
  [SOLID_LINE_ID]: { id: SOLID_LINE_ID, name: 'Solid', segments: [], scale: 'paper', round: 0 },
  'line-dashed': { id: 'line-dashed', name: 'Dashed', segments: [{ dash: 1.5, gap: 1 }], scale: 'paper', round: 0 },
  'line-dotted': { id: 'line-dotted', name: 'Dotted', segments: [{ dash: 0.2, gap: 0.8 }], scale: 'paper', round: 1 },
  'line-center': {
    id: 'line-center',
    name: 'Center',
    segments: [{ dash: 6, gap: 1.5 }, { dash: 1, gap: 1.5 }],
    scale: 'paper',
    round: 0,
  },
  'line-hidden': { id: 'line-hidden', name: 'Hidden', segments: [{ dash: 0.8, gap: 0.7 }], scale: 'paper', round: 0 },
});

/**
 * The standard Project Information fields seeded into every model. Stable ids so
 * a text autotext reference (`{{Project Name}}`) keeps resolving across saves.
 * Values start blank for the user to fill in (File ▸ Project Information…).
 */
export const defaultProjectInfo = (): Record<Id, ProjectInfoEntry> => ({
  'pi-name': { id: 'pi-name', name: 'Project Name', value: '' },
  'pi-client': { id: 'pi-client', name: 'Client', value: '' },
  'pi-address': { id: 'pi-address', name: 'Project Address', value: '' },
  'pi-architect': { id: 'pi-architect', name: 'Architect', value: '' },
});

/**
 * The default text style seeded into every model. Height is model-mm (a 250mm
 * note plots ~2.5mm at 1:100). Stable id so a text annotation's `styleId` keeps
 * resolving across saves.
 */
export const defaultTextStyles = (): Record<Id, TextStyle> => ({
  [DEFAULT_TEXT_STYLE_ID]: { id: DEFAULT_TEXT_STYLE_ID, name: 'Default', height: 250, color: '#1e293b' },
});

/**
 * The default dimension style seeded into every model — the exact constants the
 * renderer used before styles existed, so legacy dimensions look unchanged. No
 * `textStyleId`, so the number keeps the built-in constant-size look until a
 * text style is chosen. Stable id so a dimension's `styleId` keeps resolving
 * across saves.
 */
export const defaultDimStyles = (): Record<Id, DimStyle> => ({
  [DEFAULT_DIM_STYLE_ID]: {
    id: DEFAULT_DIM_STYLE_ID,
    name: 'Default',
    lineWidth: 1.2,
    witnessWidth: 0.8,
    tickWidth: 1.4,
    tickAngle: 45,
    tickLength: 7,
  },
});

/**
 * The default stair style seeded into every model (its values: core/stairs/style.ts).
 * Stable id, so a stair's `styleId` keeps resolving across saves.
 */
export const defaultStairStyles = (): Record<Id, StairStyle> => ({
  [DEFAULT_STAIR_STYLE_ID]: defaultStairStyle(),
});

/**
 * The four standard renovation filters seeded into every model — the classic
 * drawing set: current state, demolition plan (demo recoloured), after
 * demolition (demo gone), and the proposed design (new work recoloured). All
 * are user-editable; only the first ("Existing Plan") is undeletable, so a
 * `View.renovationFilterId` always has a safe target. Stable ids so view
 * assignments + migrations are reproducible.
 */
export const defaultRenovationFilters = (): Record<Id, RenovationFilter> => ({
  [DEFAULT_RENO_FILTER_ID]: {
    id: DEFAULT_RENO_FILTER_ID,
    name: 'Existing Plan',
    perStatus: { existing: 'show', demolition: 'show', proposed: 'hide' },
  },
  [RENO_FILTER_DEMOLITION_ID]: {
    id: RENO_FILTER_DEMOLITION_ID,
    name: 'Demolition Plan',
    perStatus: { existing: 'show', demolition: 'override', proposed: 'hide' },
  },
  [RENO_FILTER_AFTER_DEMO_ID]: {
    id: RENO_FILTER_AFTER_DEMO_ID,
    name: 'After Demolition',
    perStatus: { existing: 'show', demolition: 'hide', proposed: 'hide' },
  },
  [RENO_FILTER_PROPOSED_ID]: {
    id: RENO_FILTER_PROPOSED_ID,
    name: 'Proposed Construction',
    perStatus: { existing: 'show', demolition: 'hide', proposed: 'override' },
  },
});

/**
 * The model-wide override look per renovation status (used where a filter says
 * `'override'`): demolition red, proposed green — the conventional palette.
 * `existing` starts empty (an override of existing draws as authored until the
 * user styles it, e.g. grey for new-construction plans).
 */
export const defaultRenovationStyles = (): Record<RenovationStatus, RenovationStyle> => ({
  existing: {},
  demolition: { color: '#dc2626', fillColor: '#fca5a5', materialColor: '#ef4444' },
  proposed: { color: '#16a34a', fillColor: '#86efac', materialColor: '#22c55e' },
});

/** The default surface material seeded into every model (neutral grey). */
export const defaultMaterials = (): Record<Id, SurfaceMaterial> => ({
  [DEFAULT_MATERIAL_ID]: {
    id: DEFAULT_MATERIAL_ID,
    name: 'Default',
    color: '#94a3b8',
    roughness: 0.9,
    metalness: 0,
  },
});

/**
 * The starter plan fills seeded into every model — a flat solid plus a few common
 * poché patterns, so the Fills window is usable out of the box. Stable ids so
 * assignments + migrations are reproducible.
 */
export const defaultFills = (): Record<Id, Fill> => ({
  'fill-solid': { id: 'fill-solid', name: 'Solid', pattern: 'solid', color: '#cbd5e1' },
  'fill-blend': { id: 'fill-blend', name: 'Blend 50%', pattern: 'percentBlend', color: '#475569', background: '#ffffff', blendPercent: 50 },
  'fill-hatch': { id: 'fill-hatch', name: 'Hatch 45°', pattern: 'hatch45', color: '#475569' },
  'fill-concrete': { id: 'fill-concrete', name: 'Concrete', pattern: 'concrete', color: '#64748b' },
  'fill-earth': { id: 'fill-earth', name: 'Earth', pattern: 'earth', color: '#92765a' },
});

/**
 * Starter **custom hatch patterns** seeded into every model, so the pattern list
 * is already richer than the built-ins and the editor opens with worked examples.
 * Each is one or more line families (angle°, spacing-mm, optional offset / dash).
 * Stable ids so a fill's `pattern` reference + migrations stay reproducible.
 */
export const defaultHatchPatterns = (): Record<Id, HatchPattern> => ({
  'hp-grid': {
    id: 'hp-grid',
    name: 'Grid',
    families: [
      { angle: 0, spacing: 300 },
      { angle: 90, spacing: 300 },
    ],
  },
  'hp-diagonal-grid': {
    id: 'hp-diagonal-grid',
    name: 'Diagonal grid',
    families: [
      { angle: 45, spacing: 250 },
      { angle: -45, spacing: 250 },
    ],
  },
  'hp-timber': {
    id: 'hp-timber',
    name: 'Timber',
    families: [
      { angle: 45, spacing: 140 },
      { angle: 45, spacing: 140, offset: 45 },
    ],
  },
  'hp-dashed-45': {
    id: 'hp-dashed-45',
    name: 'Dashed 45°',
    families: [{ angle: 45, spacing: 220, dash: [120, 80] }],
  },
});

export const emptyModel = (): SceneModel => ({
  version: SCHEMA_VERSION,
  edges: {},
  profiles: {},
  parameters: {},
  links: {},
  glues: {},
  filletLinks: {},
  extrusions: {},
  revolves: {},
  sweeps: {},
  lofts: {},
  walls: {},
  solidOps: {},
  componentDefs: {},
  groups: {},
  sectionLines: {},
  layers: {},
  // Every model starts with a single ground storey at elevation 0, so existing
  // (level-less) geometry sits on it unchanged.
  levels: { [LEVEL_0_ID]: { id: LEVEL_0_ID, name: 'Level 0', elevation: 0 } },
  pens: defaultPens(),
  lineTypes: defaultLineTypes(),
  materials: defaultMaterials(),
  textures: {},
  fills: defaultFills(),
  hatchPatterns: defaultHatchPatterns(),
  views: {},
  sheets: {},
  annotations: {},
  references: {},
  terrains: {},
  importedModels: {},
  importedModelDefs: {},
  filledRegions: {},
  projectInfo: defaultProjectInfo(),
  textStyles: defaultTextStyles(),
  dimStyles: defaultDimStyles(),
  stairStyles: defaultStairStyles(),
  renovationFilters: defaultRenovationFilters(),
  renovationStyles: defaultRenovationStyles(),
  styles3d: {},
  openings: {},
  stairs: {},
  roofs: {},
  rooms: {},
  planRegions: {},
  sectionProfiles: defaultSectionProfiles(),
  structuralMembers: {},
  railings: {},
  freeforms: {},
  plants: {},
  plantingAreas: {},
  lamps: {},
  viewFolders: {},
  viewPresets: {},
  layerPresets: {},
  sheetGroups: {},
  sheetOrder: [],
  issueSets: {},
  docSettings: defaultDocSettings(),
});

/** The documentation settings every model starts with (v71). */
export const defaultDocSettings = (): DocSettings => ({ revisionScheme: 'letter' });

// --- Levels (storeys) ----------------------------------------------------

/**
 * Levels ordered by elevation (ascending), so UIs list ground → up. Ties keep
 * insertion order via a stable sort fallback on id.
 */
export const orderedLevels = (m: SceneModel): Level[] =>
  [...Object.values(m.levels)].sort(byLevelOrder);

/**
 * Layers in natural name order (case-insensitive, numeric-aware, so
 * "Layer 2" sorts before "Layer 10") — the one ordering every layer list in
 * the UI shares (Layers window, per-view layer toggles, layer dropdowns).
 * Layers have no explicit order field; storage order is insertion order.
 */
export const orderedLayers = (m: SceneModel): Layer[] =>
  [...Object.values(m.layers)].sort(byLayerName);

/** Natural name order for layers: case-insensitive and numeric-aware. */
export const byLayerName = (a: Layer, b: Layer): number =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

/**
 * Ground→up ordering: ascending RL only. Levels that share an RL (e.g. a freshly
 * inserted 0-offset storey) keep their existing position — `Array.sort` is stable
 * and `Object.values` preserves the map's key-insertion order, which round-trips
 * through `structuredClone`/JSON. So the *order in which levels are written to
 * the map* is the source of truth for same-RL ties (see `writeLevels`), making
 * inserts land — and stay — exactly where they were placed.
 */
export const byLevelOrder = (a: Level, b: Level): number => a.elevation - b.elevation;

/**
 * Height-to-next of the level at `index` in a ground→up ordered list: the gap up
 * to the *immediately* next level — 0 when they share an RL (e.g. a freshly
 * inserted 0-offset storey, so the gap is reported rather than silently skipped).
 * The topmost level has nothing above it, so it falls back to its explicit
 * `height` (else `fallback`).
 */
export const levelHeightToNext = (ordered: Level[], index: number, fallback = 3000): number => {
  const l = ordered[index];
  const above = ordered[index + 1];
  return above ? above.elevation - l.elevation : l.height ?? fallback;
};

/**
 * Insert a **0-offset** storey into a ground→up list at slot `k`, where slot 0 is
 * below the bottom level and slot `asc.length` is above the top. The new level
 * copies the RL of the level directly below the slot (or the level above, when
 * inserting at the very bottom), so nothing moves; it's placed *exactly* at `k`
 * so the stable, RL-only ordering keeps it there even when it shares an RL with a
 * neighbour. Returns a new ground→up list; never mutates the input.
 */
export const insertLevelAtSlot = (asc: Level[], k: number, newId: Id, name: string): Level[] => {
  const i = Math.max(0, Math.min(k, asc.length));
  const elevation = (asc[i - 1] ?? asc[i])?.elevation ?? 0; // 0-offset from below (else above)
  const next = [...asc];
  next.splice(i, 0, { id: newId, name, elevation });
  return next;
};

/**
 * Set a level's height-to-next, cascading by **list position** so same-RL
 * siblings are handled correctly: the level immediately above (and everything
 * above it) shifts so the gap equals `height`, keeping their relative spacing.
 * The topmost level (none above) instead stores an explicit `height`. Returns a
 * new ground→up ordered list; never mutates the input.
 */
export const cascadeHeightInList = (levels: Level[], levelId: Id, height: number): Level[] => {
  const asc = [...levels].sort(byLevelOrder).map((l) => ({ ...l }));
  const i = asc.findIndex((l) => l.id === levelId);
  if (i < 0) return asc;
  const h = Math.max(0, height);
  if (i === asc.length - 1) {
    asc[i].height = h; // top storey: explicit height (nothing above to push)
    return asc;
  }
  const delta = h - (asc[i + 1].elevation - asc[i].elevation);
  if (delta !== 0) for (let j = i + 1; j < asc.length; j++) asc[j].elevation += delta;
  delete asc[i].height; // a non-top level derives its height from the gap
  return asc;
};

/** The level an extrusion is assigned to (its `levelId`, default `level-0`). */
export const levelOfExtrusion = (m: SceneModel, extrusionId: Id): Level | undefined => {
  const ex = m.extrusions[extrusionId];
  if (!ex) return undefined;
  return m.levels[ex.levelId ?? LEVEL_0_ID] ?? m.levels[LEVEL_0_ID];
};

/** Extrusion ids assigned to a level (a level-less extrusion belongs to `level-0`). */
export const extrusionsOnLevel = (m: SceneModel, levelId: Id): Id[] =>
  Object.values(m.extrusions)
    .filter((ex) => (ex.levelId ?? LEVEL_0_ID) === levelId)
    .map((ex) => ex.id);

/**
 * The base Z for an extrusion: its owning level's elevation plus the solid's
 * `baseOffset` (0 when unassigned or the level is missing). The mesh builder
 * lifts the solid by this; `height` then extrudes up from here.
 */
export const baseZOfExtrusion = (m: SceneModel, extrusionId: Id): number =>
  (levelOfExtrusion(m, extrusionId)?.elevation ?? 0) + (m.extrusions[extrusionId]?.baseOffset ?? 0);

/**
 * The effective height of a level: its explicit `height`, else the gap up to the
 * next level by elevation, else a sensible default for the topmost/only level.
 */
export const levelHeight = (m: SceneModel, levelId: Id, fallback = 3000): number => {
  const level = m.levels[levelId];
  if (!level) return fallback;
  if (level.height != null) return level.height;
  const above = orderedLevels(m).find((l) => l.elevation > level.elevation);
  return above ? above.elevation - level.elevation : fallback;
};

// --- Walls ---------------------------------------------------------------

/** The level a wall is assigned to (its `levelId`, default `level-0`). */
export const levelOfWall = (m: SceneModel, wallId: Id): Level | undefined => {
  const w = m.walls[wallId];
  if (!w) return undefined;
  return m.levels[w.levelId ?? LEVEL_0_ID] ?? m.levels[LEVEL_0_ID];
};

/**
 * The base Z of a wall: its owning level's elevation plus the wall's `baseOffset`
 * (0 when unassigned). `height` extrudes up from here, so the whole wall shifts.
 */
export const baseZOfWall = (m: SceneModel, wallId: Id): number =>
  (levelOfWall(m, wallId)?.elevation ?? 0) + (m.walls[wallId]?.baseOffset ?? 0);

/**
 * The effective thickness of a wall (mm): its assigned parameter's value, else
 * the fixed `thickness`, else the seeded default. Parameter wins so "edit the
 * type → every wall using it updates" falls out, exactly like a link's distance.
 */
export const wallThickness = (m: SceneModel, wall: Wall): number => {
  // A wall type (v96) sets the thickness: the sum of its skins.
  const type = wallTypeOf(m, wall);
  if (type) return wallTypeThickness(type);
  if (wall.thicknessParameterId) {
    const p = m.parameters[wall.thicknessParameterId];
    if (p) return p.value;
  }
  return wall.thickness ?? DEFAULT_WALL_THICKNESS;
};

/**
 * The effective height of a wall (mm): its assigned parameter's value, else the
 * fixed `height`, else the owning level's storey height (so a wall fills its
 * floor by default, mirroring `levelHeight`).
 */
export const wallHeight = (m: SceneModel, wall: Wall): number => {
  if (wall.heightParameterId) {
    const p = m.parameters[wall.heightParameterId];
    if (p) return p.value;
  }
  if (wall.height != null) return wall.height;
  return levelHeight(m, wall.levelId ?? LEVEL_0_ID);
};

/** Wall ids assigned to a level (a level-less wall belongs to `level-0`). */
export const wallsOnLevel = (m: SceneModel, levelId: Id): Id[] =>
  Object.values(m.walls)
    .filter((w) => (w.levelId ?? LEVEL_0_ID) === levelId)
    .map((w) => w.id);

/**
 * Create a wall from a baseline polyline. Mutates `m` and returns the new wall
 * id. Requires at least 2 points; extra options (justification, thickness, level)
 * default to a centred wall at the seeded thickness on the given level.
 */
export const createWall = (
  m: SceneModel,
  baseline: Vec2[],
  name: string,
  opts: {
    justification?: WallJustification;
    thickness?: number;
    thicknessParameterId?: Id;
    levelId?: Id;
    wallId?: Id;
    /** Optional per-segment sweeps (index i = baseline[i]→[i+1]); curves the run. */
    sweeps?: number[];
  } = {},
): Id => {
  const id = opts.wallId ?? makeId('wall');
  const baselineArcs = sweepsToBaselineArcs(opts.sweeps);
  m.walls[id] = {
    id,
    name,
    baseline: baseline.map((p) => [p[0], p[1]] as Vec2),
    justification: opts.justification ?? 'center',
    ...(opts.thicknessParameterId
      ? { thicknessParameterId: opts.thicknessParameterId }
      : { thickness: opts.thickness ?? DEFAULT_WALL_THICKNESS }),
    ...(opts.levelId ? { levelId: opts.levelId } : {}),
    ...(baselineArcs ? { baselineArcs } : {}),
  };
  return id;
};

/** Pack a per-segment sweep array into sparse {@link WallBaselineArc}s (arc segments only). */
export const sweepsToBaselineArcs = (sweeps?: number[]): WallBaselineArc[] | undefined => {
  if (!sweeps) return undefined;
  const arcs: WallBaselineArc[] = [];
  for (let i = 0; i < sweeps.length; i++) if (isArc(sweeps[i])) arcs.push({ segment: i, sweep: sweeps[i] });
  return arcs.length ? arcs : undefined;
};

// --- Solid operations (Solid Element Operations) -------------------------

/**
 * Whether an id is an existing boolean operand: an Extrusion, Wall, Revolve,
 * Sweep, Loft, a Beam or Column (`structuralMembers`, an optional table), or
 * (v76) a Terrain, which the boolean pass closes into a solid on demand
 * (src/core/boolean/evaluate.ts).
 */
export const isSolidOperand = (m: SceneModel, id: Id): boolean =>
  id in m.extrusions || id in m.walls || id in m.revolves || id in m.sweeps || id in m.lofts || id in m.terrains ||
  !!m.structuralMembers?.[id];

/**
 * Create a {@link RevolveSolid} from a closed profile. The default axis is a
 * plan-vertical line 1mm left of the profile (a hairline-hole torus — a clean
 * manifold with no pole), and the default sweep is a full 2π; both are editable.
 * Mutates `m`, returns the new revolve id.
 */
export const createRevolve = (
  m: SceneModel,
  sections: RevolveSection[],
  opts: { axisOrigin?: Vec2; axisDir?: Vec2; sweepAngle?: number; upright?: boolean; materialId?: Id; levelId?: Id; name?: string; revolveId?: Id } = {},
): Id => {
  const id = opts.revolveId ?? makeId('revolve');
  // Default axis sits just left of the union of every section's profile.
  let minX = Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const s of sections) {
    for (const v of profileVertices(m, s.profileId)) {
      if (v[0] < minX) minX = v[0];
      if (v[1] < minY) minY = v[1];
      if (v[1] > maxY) maxY = v[1];
    }
  }
  const axisOrigin = opts.axisOrigin ?? [Number.isFinite(minX) ? minX - 1 : -1, (minY + maxY) / 2 || 0];
  const axisDir = opts.axisDir ?? [0, 1]; // plan-vertical axis
  const count = Object.keys(m.revolves).length + 1;
  m.revolves[id] = {
    id,
    name: opts.name ?? `Revolve ${count}`,
    sections: sections.map((s) => ({ profileId: s.profileId, ...(s.materialId ? { materialId: s.materialId } : {}) })),
    axisOrigin: [axisOrigin[0], axisOrigin[1]],
    axisDir: [axisDir[0], axisDir[1]],
    sweepAngle: opts.sweepAngle ?? 2 * Math.PI,
    ...(opts.upright ? { upright: true } : {}),
    ...(opts.materialId ? { materialId: opts.materialId } : {}),
    ...(opts.levelId ? { levelId: opts.levelId } : {}),
  };
  return id;
};

/**
 * Create a {@link SweepSolid}: sweep the closed `profileId` cross-section along
 * the open `railProfileId` path. Mutates `m`, returns the new sweep id.
 */
export const createSweep = (
  m: SceneModel,
  profileId: Id,
  railProfileId: Id,
  opts: { levelId?: Id; name?: string; sweepId?: Id } = {},
): Id => {
  const id = opts.sweepId ?? makeId('sweep');
  const count = Object.keys(m.sweeps).length + 1;
  m.sweeps[id] = {
    id,
    name: opts.name ?? `Sweep ${count}`,
    profileId,
    railProfileId,
    ...(opts.levelId ? { levelId: opts.levelId } : {}),
  };
  return id;
};

/**
 * Create a {@link LoftSolid} through `sectionProfileIds` (≥ 2, bottom → top).
 * `sectionHeights` gives each section's height above the level (defaults to an
 * even spread over `spread` mm, 3000 by default). Mutates `m`, returns the id.
 */
export const createLoft = (
  m: SceneModel,
  sectionProfileIds: Id[],
  opts: { sectionHeights?: number[]; spread?: number; levelId?: Id; name?: string; loftId?: Id } = {},
): Id => {
  const id = opts.loftId ?? makeId('loft');
  const k = sectionProfileIds.length;
  const spread = opts.spread ?? 3000;
  const heights = opts.sectionHeights ?? sectionProfileIds.map((_, i) => (k > 1 ? (i * spread) / (k - 1) : 0));
  const count = Object.keys(m.lofts).length + 1;
  m.lofts[id] = {
    id,
    name: opts.name ?? `Loft ${count}`,
    sectionProfileIds: [...sectionProfileIds],
    sectionHeights: heights,
    ...(opts.levelId ? { levelId: opts.levelId } : {}),
  };
  return id;
};

/** The solid ops whose target is `solidId` — the cuts/merges applied *to* it. */
export const solidOpsForTarget = (m: SceneModel, solidId: Id): SolidOp[] => solidOpsTargeting(m, solidId);

/**
 * Whether a solid acts as an **operator** (cutter) in any solid op. Operators
 * render ghosted (a terrain operator draws as normal ground); the role is *derived* from op
 * membership — not a stored flag — so removing the op restores the operand.
 */
export const isOperator = (m: SceneModel, solidId: Id): boolean => isSolidOpOperator(m, solidId);

/** Whether a solid is the **target** of any solid op (its body is derived by CSG). */
export const isBooleanTarget = (m: SceneModel, solidId: Id): boolean => isSolidOpTarget(m, solidId);

/**
 * Whether adding `operatorIds → targetId` edges would create a cycle in the op
 * graph (operators point at their target). Ops are one-directional like links, so
 * the body derivation must stay acyclic. A cycle appears iff `target` can already
 * reach one of the new operators, since that operator→target edge would close it.
 */
export const solidOpWouldCycle = (
  m: SceneModel,
  targetId: Id,
  operatorIds: Id[],
): boolean => {
  const adj = new Map<Id, Id[]>(); // operator → its targets
  for (const op of Object.values(m.solidOps)) {
    for (const o of op.operatorIds) {
      const list = adj.get(o);
      if (list) list.push(op.targetId);
      else adj.set(o, [op.targetId]);
    }
  }
  const seen = new Set<Id>([targetId]);
  const stack = [targetId];
  while (stack.length > 0) {
    const n = stack.pop() as Id;
    for (const nx of adj.get(n) ?? []) {
      if (!seen.has(nx)) {
        seen.add(nx);
        stack.push(nx);
      }
    }
  }
  // `o === targetId` is caught too (targetId ∈ seen): a self-op is a 0-length cycle.
  return operatorIds.some((o) => seen.has(o));
};

/**
 * Why `target <operation> operators` cannot be created (or an existing op cannot
 * switch to `operation`), as one line for a notice, or null when it can:
 * - the target is not a solid operand;
 * - no operator is a solid operand other than the target;
 * - the op would close a cycle;
 * - a union with a terrain operator (v76): it would turn the target into a
 *   site-sized block of earth. A terrain TARGET accepts every operation.
 * Operators that are missing or equal the target are ignored, as createSolidOp does.
 */
export const solidOpRejectReason = (
  m: SceneModel,
  op: { operation: SolidOperation; targetId: Id; operatorIds: readonly Id[] },
): string | null => {
  if (!isSolidOperand(m, op.targetId)) return 'The target is not a solid or terrain.';
  const operators = [...new Set(op.operatorIds)].filter((o) => o !== op.targetId && isSolidOperand(m, o));
  if (operators.length === 0) return 'Pick a solid or terrain other than the target.';
  if (op.operation === 'union' && operators.some((o) => o in m.terrains)) {
    return 'A terrain cannot be added with Union: it would turn the target into a block of earth.';
  }
  if (solidOpWouldCycle(m, op.targetId, operators)) return 'That would make the operations depend on each other in a loop.';
  return null;
};

/**
 * Create a solid op relating `targetId` to `operatorIds` via `operation`. Mutates
 * `m` and returns the new op id, or `null` if invalid (see {@link solidOpRejectReason}):
 * a missing target, no valid operator, a cycle, or a union with a terrain operator.
 * Operators are de-duplicated and never include the target.
 */
export const createSolidOp = (
  m: SceneModel,
  operation: SolidOperation,
  targetId: Id,
  operatorIds: Id[],
  opts: { opId?: Id; extrude?: SolidOpExtrude } = {},
): Id | null => {
  if (solidOpRejectReason(m, { operation, targetId, operatorIds })) return null;
  const operators = [...new Set(operatorIds)].filter(
    (o) => o !== targetId && isSolidOperand(m, o),
  );
  const id = opts.opId ?? makeId('solidop');
  m.solidOps[id] = {
    id,
    operation,
    targetId,
    operatorIds: operators,
    ...(operation === 'subtract' && opts.extrude ? { extrude: opts.extrude } : {}),
  };
  return id;
};

/**
 * Drop any solid op whose target no longer exists, and prune operators that no
 * longer exist; an op left with no operators is removed. Mutates `m` and returns
 * it. Call after deleting a solid so cuts referencing it clean up — an operator's
 * deletion restores its former target's plain (un-cut) body.
 */
export const pruneSolidOps = (m: SceneModel): SceneModel => {
  for (const [id, op] of Object.entries(m.solidOps)) {
    if (!isSolidOperand(m, op.targetId)) {
      delete m.solidOps[id];
      continue;
    }
    const operators = op.operatorIds.filter((o) => isSolidOperand(m, o));
    if (operators.length === 0) {
      delete m.solidOps[id];
    } else if (operators.length !== op.operatorIds.length) {
      op.operatorIds = operators;
    }
  }
  return m;
};

/** The extrusion id owning a profile (as outer or hole), or undefined. */
const extrusionIdOfProfile = (m: SceneModel, profileId: Id): Id | undefined =>
  extrusionOwningProfile(m, profileId)?.id;

/**
 * A storey-order index (levelId → rank, low elevation = 0) for the relative
 * {@link isShownOnLevel} span. Build it once per render/pick pass and thread it
 * through, rather than re-deriving the ordering for every element.
 */
export const buildLevelIndex = (m: SceneModel): Map<Id, number> => {
  const index = new Map<Id, number>();
  orderedLevels(m).forEach((l, i) => index.set(l.id, i));
  return index;
};

/**
 * The display bucket of an element's storey reach, for the Properties UI:
 * `all` (every storey), `range` (a non-empty relative span), or `home` (home only).
 */
export const levelScopeOf = (el: LevelVisible): 'home' | 'all' | 'range' =>
  el.allLevels
    ? 'all'
    : el.levelSpan && (el.levelSpan.above > 0 || el.levelSpan.below > 0)
      ? 'range'
      : 'home';

/**
 * Whether a placeable element's plan footprint is drawn/picked on storey
 * `levelId`. The single source of truth read by every per-level plan filter (the
 * renderers, picking, group membership). `allLevels` shows everywhere; otherwise
 * it shows on its home level plus the storeys within its relative `levelSpan`
 * (`above` up / `below` down, in storey order). `levelIndex` is the storey
 * ordering ({@link buildLevelIndex}). The element's 3D body is unaffected — this
 * is a 2D rule.
 */
export const isShownOnLevel = (el: LevelVisible, levelId: Id, levelIndex: Map<Id, number>): boolean => {
  // Ceilings and footings (v99) stay off floor plans: the reflected ceiling
  // plan and the footing plan draw them through core/parts/plan2d.ts.
  const part = (el as { part?: unknown }).part;
  if (part === 'ceiling' || part === 'footing') return false;
  if (el.allLevels) return true;
  const home = el.levelId ?? LEVEL_0_ID;
  if (levelId === home) return true; // home is always shown
  const span = el.levelSpan;
  if (!span) return false;
  const hi = levelIndex.get(home);
  const ti = levelIndex.get(levelId);
  if (hi == null || ti == null) return false;
  const d = ti - hi; // +ve = storeys above home, −ve = below
  return d > 0 ? d <= span.above : -d <= span.below;
};

/**
 * Whether a text note shows on storey `levelId`. A note carrying any of the
 * {@link LevelVisible} fields follows the standard `isShownOnLevel` rule like
 * every other placeable; a **legacy** note with none of them (placed before
 * text had storey fields) keeps its old behaviour and shows on every storey —
 * behaviourally identical to `allLevels`, without rewriting old files.
 */
export const isTextOnLevel = (
  anno: LevelVisible,
  levelId: Id,
  levelIndex: Map<Id, number>,
): boolean =>
  anno.levelId == null && anno.levelSpan == null && anno.allLevels == null
    ? true
    : isShownOnLevel(anno, levelId, levelIndex);

/**
 * True when a terrain sits on a hidden layer. `hiddenLayerIds` is the store's
 * transient view state (layerId → true when off); a terrain with no layer, or
 * one whose layer is on, is visible. Pure so renderers, snapping, and picking
 * share one rule (the terrain counterpart of `isGroupHidden`).
 */
export const isTerrainHidden = (
  terrain: { layerId?: Id },
  hiddenLayerIds: Record<Id, boolean>,
): boolean => terrain.layerId != null && hiddenLayerIds[terrain.layerId] === true;

/** True when `layerId` is set and its layer is currently toggled off. The one
 *  rule every per-element layer check (solids, polylines, filled regions, walls)
 *  shares — the generic form of {@link isTerrainHidden} / `isGroupHidden`. */
export const isLayerHidden = (
  layerId: Id | undefined,
  hiddenLayerIds: Record<Id, boolean>,
): boolean => layerId != null && hiddenLayerIds[layerId] === true;

/**
 * Every model element that can sit on a layer: groups, terrains, solids
 * (extrusions, revolves, sweeps, lofts), walls, imported models, filled
 * regions, stairs, roofs, rooms, section markers, dimensions and standalone polylines
 * (closed profiles take their layer from the owning element, so they are left
 * out). The one list the layer usage count and layer deletion share, so a new
 * layered kind is counted and unassigned in one place.
 */
export const layeredElements = (m: SceneModel): { layerId?: Id }[] => [
  ...Object.values(m.groups),
  ...Object.values(m.terrains),
  ...Object.values(m.extrusions),
  ...Object.values(m.revolves),
  ...Object.values(m.sweeps),
  ...Object.values(m.lofts),
  ...Object.values(m.walls),
  ...Object.values(m.importedModels),
  ...Object.values(m.filledRegions),
  ...Object.values(m.stairs ?? {}),
  ...Object.values(m.roofs ?? {}),
  ...Object.values(m.rooms ?? {}),
  ...Object.values(m.structuralMembers ?? {}),
  ...Object.values(m.railings ?? {}),
  ...Object.values(m.openings ?? {}).filter(isFreeOpening),
  ...Object.values(m.freeforms ?? {}),
  ...Object.values(m.plants ?? {}),
  ...Object.values(m.plantingAreas ?? {}),
  ...Object.values(m.lamps ?? {}),
  ...Object.values(m.sectionLines),
  ...Object.values(m.annotations).filter((a) => a.kind === 'dimension'),
  ...Object.values(m.profiles).filter((p) => p.type === 'openPath'),
];

/** How many elements sit on each layer (layer id to count; layers with none are absent). */
export const layerUsage = (m: SceneModel): Map<Id, number> => {
  const usage = new Map<Id, number>();
  for (const el of layeredElements(m)) {
    if (el.layerId) usage.set(el.layerId, (usage.get(el.layerId) ?? 0) + 1);
  }
  return usage;
};

/**
 * Every edge id belonging to an element on a hidden layer — the loose linework a
 * per-element layer toggle must drop from the plan **and** from picking, whether
 * the element is top-level or a group member. Covers solids (extrusions) and
 * filled regions (via their outer/hole profiles) and standalone polylines
 * (open-path profiles); walls carry no loose edges (their band is derived and
 * filtered by the wall itself). Empty when nothing is hidden, so the common case
 * is a single `some` scan and no allocation churn.
 */
export const hiddenLayerEdgeIds = (
  m: SceneModel,
  hiddenLayerIds: Record<Id, boolean>,
): Set<Id> => {
  const set = new Set<Id>();
  if (!Object.values(hiddenLayerIds).some(Boolean)) return set;
  const addProfile = (pid?: Id): void => {
    const p = pid ? m.profiles[pid] : undefined;
    if (p) for (const eid of p.edgeIds) set.add(eid);
  };
  for (const ex of Object.values(m.extrusions))
    if (isLayerHidden(ex.layerId, hiddenLayerIds)) {
      addProfile(ex.outerProfileId);
      ex.holeProfileIds.forEach(addProfile);
    }
  for (const fr of Object.values(m.filledRegions))
    if (isLayerHidden(fr.layerId, hiddenLayerIds)) {
      addProfile(fr.outerProfileId);
      fr.holeProfileIds.forEach(addProfile);
    }
  for (const p of Object.values(m.profiles))
    if (p.type === 'openPath' && isLayerHidden(p.layerId, hiddenLayerIds))
      for (const eid of p.edgeIds) set.add(eid);
  // A text box's outline (v112) follows its note's layer.
  for (const a of Object.values(m.annotations))
    if (a.kind === 'text' && a.boxProfileId && isLayerHidden(a.layerId, hiddenLayerIds)) addProfile(a.boxProfileId);
  // Terrain material regions follow their terrain's layer (a region has no
  // layer of its own) — a hidden terrain takes its region outline edges along.
  for (const t of Object.values(m.terrains))
    if (isLayerHidden(t.layerId, hiddenLayerIds))
      for (const r of Object.values(t.regions ?? {})) addProfile(r.outlineProfileId);
  return set;
};

/**
 * The organizational layer an edge inherits from its owning element — a
 * standalone polyline (open-path profile), a solid (extrusion), or a filled
 * region — or `undefined` when the edge is loose or its owner carries no layer.
 * Used by hover-pick to drop an edge candidate whose element is layer-hidden
 * (only a handful of candidates per move, so the owner scan is cheap).
 */
export const edgeLayerId = (m: SceneModel, edgeId: Id): Id | undefined => {
  const e = m.edges[edgeId];
  if (!e?.profileId) return undefined;
  const p = m.profiles[e.profileId];
  if (!p) return undefined;
  if (p.type === 'openPath') return p.layerId;
  const ex = extrusionOwningProfile(m, e.profileId);
  if (ex) return ex.layerId;
  const fr = filledRegionOwningProfile(m, e.profileId);
  if (fr) return fr.layerId;
  const note = textOwningProfile(m, e.profileId);
  if (note) return note.layerId;
  // A terrain region's outline edge follows the owning terrain's layer.
  return terrainRegionForProfile(m, e.profileId)?.terrain.layerId;
};

/**
 * The set of edge ids belonging to a given level — i.e. edges of extrusions
 * shown on it (`isShownOnLevel`). Loose edges (no profile) are treated as
 * `level-0`. Used by the per-level plan filter (P2-T5) to scope what the 2D
 * canvas shows + picks; the 3D view ignores it and stacks every level.
 */
export const edgeIdsOnLevel = (m: SceneModel, levelId: Id): Set<Id> => {
  // Stage 17: kept per level while every table it reads is the same sealed
  // object (the plan's edges, vertices, link markers and pick each asked for it
  // on every commit: 0.9 s of a 10x edit profile). The set is shared: callers
  // only read it.
  // The annotations: a text box's outline (v112) follows its note's storey.
  const tables = [m.edges, m.extrusions, m.profiles, m.filledRegions, m.terrains, m.levels, m.annotations] as const;
  if (!tables.every((t) => isSealedTable(t))) return edgeIdsOnLevelFull(m, levelId);
  const hit = edgesOnLevelCache.get(m.edges);
  if (hit && hit.tables.every((t, i) => t === tables[i])) {
    const known = hit.byLevel.get(levelId);
    if (known) return known;
    const fresh = edgeIdsOnLevelFull(m, levelId);
    hit.byLevel.set(levelId, fresh);
    return fresh;
  }
  const fresh = edgeIdsOnLevelFull(m, levelId);
  edgesOnLevelCache.set(m.edges, { tables, byLevel: new Map([[levelId, fresh]]) });
  return fresh;
};
const edgesOnLevelCache = new WeakMap<object, { tables: readonly object[]; byLevel: Map<Id, Set<Id>> }>();

/** {@link edgeIdsOnLevel} computed from the tables (no cache; the oracle). */
export const edgeIdsOnLevelFull = (m: SceneModel, levelId: Id): Set<Id> => {
  const levelIndex = buildLevelIndex(m);
  // Profiles whose owning extrusion is shown on this level (closed regions), plus
  // standalone open paths shown on it (own home + relative span / allLevels).
  const profilesOnLevel = new Set<Id>();
  for (const ex of Object.values(m.extrusions)) {
    // Roof-purposed solids stay off FLOOR plans (v69, visual finding V2) —
    // one exclusion here covers canvas, sheets, and both emitters.
    if (ex.roofPlan) continue;
    if (isShownOnLevel(ex, levelId, levelIndex)) {
      profilesOnLevel.add(ex.outerProfileId);
      for (const h of ex.holeProfileIds) profilesOnLevel.add(h);
    }
  }
  for (const p of Object.values(m.profiles)) {
    if (p.type === 'openPath' && isShownOnLevel(p, levelId, levelIndex)) {
      profilesOnLevel.add(p.id);
    }
  }
  // Filled regions: their outline is a closed profile like an extrusion's, so their
  // edges are level-filtered (hence pickable + rendered) the same way.
  for (const fr of Object.values(m.filledRegions)) {
    if (isShownOnLevel(fr, levelId, levelIndex)) {
      profilesOnLevel.add(fr.outerProfileId);
      for (const h of fr.holeProfileIds) profilesOnLevel.add(h);
    }
  }
  // A text box's outline (v112) shows where its plan note shows.
  for (const a of Object.values(m.annotations)) {
    if (a.kind === 'text' && a.boxProfileId && !a.hostViewId && isTextOnLevel(a, levelId, levelIndex)) profilesOnLevel.add(a.boxProfileId);
  }
  // Terrain material region outlines follow their terrain's storey visibility.
  for (const t of Object.values(m.terrains)) {
    if (!isShownOnLevel(t, levelId, levelIndex)) continue;
    for (const r of Object.values(t.regions ?? {})) {
      if (r.outlineProfileId) profilesOnLevel.add(r.outlineProfileId);
    }
  }
  const out = new Set<Id>();
  for (const e of Object.values(m.edges)) {
    if (e.profileId) {
      if (profilesOnLevel.has(e.profileId)) out.add(e.id);
    } else if (levelId === LEVEL_0_ID) {
      out.add(e.id); // loose geometry lives on the ground storey
    }
  }
  return out;
};

/** Whether an extrusion is shown on the given level (home + relative span / allLevels). */
export const isExtrusionOnLevel = (m: SceneModel, exId: Id, levelId: Id): boolean => {
  const ex = m.extrusions[exId];
  return ex != null && isShownOnLevel(ex, levelId, buildLevelIndex(m));
};

/** The level an edge is shown on (its owning extrusion's level; loose → `level-0`). */
export const edgeLevelId = (m: SceneModel, edgeId: Id): Id => {
  const e = m.edges[edgeId];
  if (!e?.profileId) return LEVEL_0_ID;
  const exId = extrusionIdOfProfile(m, e.profileId);
  if (exId) return m.extrusions[exId]?.levelId ?? LEVEL_0_ID;
  // No owning extrusion → a standalone open path; it carries its own level.
  return m.profiles[e.profileId]?.levelId ?? LEVEL_0_ID;
};

// --- Lookups -------------------------------------------------------------

export const getEdge = (m: SceneModel, id: Id): Edge | undefined => m.edges[id];
export const getProfile = (m: SceneModel, id: Id): Profile | undefined => m.profiles[id];
export const getParameter = (m: SceneModel, id: Id): Parameter | undefined => m.parameters[id];

/**
 * A `[Space Name]` provenance suffix for a parameter shown away from its
 * origin Space (v58, project-global parameters) — `''` when the parameter was
 * created in the currently active Space (the common case, no clutter), when it
 * predates v58 (no `originSpaceId`), or when its origin Space no longer exists
 * (dangling id — no cleanup needed, the suffix just disappears). Pure/testable:
 * callers pass a small `(id) => name` lookup rather than the whole Space table,
 * keeping this core module decoupled from the state layer's `Space` type.
 */
export const parameterOriginSuffix = (
  p: Parameter,
  activeSpaceId: Id,
  spaceName: (id: Id) => string | undefined,
): string => {
  if (!p.originSpaceId || p.originSpaceId === activeSpaceId) return '';
  const name = spaceName(p.originSpaceId);
  return name ? ` [${name}]` : '';
};

export const profileEdges = (m: SceneModel, profileId: Id): Edge[] => {
  const profile = m.profiles[profileId];
  if (!profile) return [];
  return profile.edgeIds.map((eid) => m.edges[eid]).filter(Boolean) as Edge[];
};

/** Resolve the effective distance for a link (variable > parameter > fixed). */
export const linkDistance = (m: SceneModel, link: Link): number => {
  if (link.type === 'rigidOffset') {
    const o = effectiveRigidOffset(m, link);
    return Math.hypot(o[0], o[1]);
  }
  const vv = linkVariableValue(m, link);
  if (vv !== undefined) return vv;
  if (link.distanceParameterId) {
    const p = m.parameters[link.distanceParameterId];
    if (p) return p.value;
  }
  return link.distance ?? 0;
};

/** Resolve the effective radius for a fillet link (variable > parameter > fixed). */
export const filletRadius = (m: SceneModel, link: FilletLink): number => {
  const vv = filletVariableValue(m, link);
  if (vv !== undefined) return vv;
  if (link.radiusParameterId) {
    const p = m.parameters[link.radiusParameterId];
    if (p) return p.value;
  }
  return link.radius ?? 0;
};

/**
 * The effective offset vector for a rigid link: the stored `offset`, or — when
 * an instance variable (v47) or a parameter is assigned — that offset rescaled
 * to the driven value while keeping its direction. A zero-length stored offset
 * has no direction to keep, so drivers are ignored.
 */
export const effectiveRigidOffset = (m: SceneModel, link: RigidOffsetLink): Vec2 => {
  const [ox, oy] = link.offset;
  const len = Math.hypot(ox, oy);
  if (len <= 1e-9) return [ox, oy];
  const vv = linkVariableValue(m, link);
  if (vv !== undefined) return [(ox / len) * vv, (oy / len) * vv];
  if (link.distanceParameterId) {
    const p = m.parameters[link.distanceParameterId];
    if (p) return [(ox / len) * p.value, (oy / len) * p.value];
  }
  return [ox, oy];
};

/** Midpoint of an edge (its drawn extent's centre; the bulge apex for an arc). */
export const edgeMidpoint = (e: Edge): Vec2 =>
  isArc(e.sweep)
    ? arcMidpoint(e.start, e.end, e.sweep)
    : [(e.start[0] + e.end[0]) / 2, (e.start[1] + e.end[1]) / 2];

/**
 * The displayed dimension segment for a link, in the link edges' frame. `a`/`b`
 * are the reference/dependent edge midpoints; `n` is the unit offset direction
 * (reference normal toward the dependent for a parallel link; the stored offset
 * direction for a rigid one); `p1`→`p2` is the dimension line itself, slid
 * laterally by the link's display-only `dimOffset`. Shared by the link marker
 * renderer and entity picking so the hit query matches the drawn line exactly.
 * Returns null if either edge is missing.
 */
export interface LinkDimSegment {
  a: Vec2;
  b: Vec2;
  n: Vec2;
  p1: Vec2;
  p2: Vec2;
}

/** The current position of the corner a vertex link drives (v50), or null. */
export const linkVertexPoint = (m: SceneModel, link: VertexOffsetLink): Vec2 | null => {
  const dep = m.edges[link.dependentEdgeId];
  return dep ? clone(link.dependentEnd === 'start' ? dep.start : dep.end) : null;
};

export const linkDimSegment = (m: SceneModel, link: Link): LinkDimSegment | null => {
  const ref = m.edges[link.referenceEdgeId];
  const dep = m.edges[link.dependentEdgeId];
  if (!ref || !dep) return null;

  const a = edgeMidpoint(ref);
  // A vertex link measures to the driven corner itself; edge links to the
  // dependent's midpoint.
  const b = link.type === 'vertexOffset' ? linkVertexPoint(m, link)! : edgeMidpoint(dep);

  let n: Vec2;
  if (link.type === 'rigidOffset') {
    const off = effectiveRigidOffset(m, link);
    const ol = Math.hypot(off[0], off[1]) || 1;
    n = [off[0] / ol, off[1] / ol];
  } else {
    const ex = ref.end[0] - ref.start[0];
    const ey = ref.end[1] - ref.start[1];
    const el = Math.hypot(ex, ey) || 1;
    n = [-ey / el, ex / el];
    if ((b[0] - a[0]) * n[0] + (b[1] - a[1]) * n[1] < 0) n = [-n[0], -n[1]];
  }

  const o = link.dimOffset ?? 0;
  const t: Vec2 = [-n[1], n[0]]; // lateral (along the edges)
  const d = (b[0] - a[0]) * n[0] + (b[1] - a[1]) * n[1]; // measured offset
  const p1: Vec2 = [a[0] + t[0] * o, a[1] + t[1] * o];
  const p2: Vec2 = [p1[0] + n[0] * d, p1[1] + n[1] * d];
  return { a, b, n, p1, p2 };
};

/** All links whose reference edge is the given edge. */
export const linksReferencing = (m: SceneModel, edgeId: Id): Link[] => linksWithReference(m, edgeId);

/** All links that use the given parameter for their distance. */
export const linksUsingParameter = (m: SceneModel, parameterId: Id): Link[] =>
  linksWithDistanceParameter(m, parameterId);

/**
 * True if the edge is the dependent side of an edge link (i.e. not freely
 * editable). A vertex link (v50) drives only one corner, so it does NOT lock
 * its edge — hand edits simply get re-pinned at that corner by the solver.
 */
export const isDependentEdge = (m: SceneModel, edgeId: Id): boolean => isEdgeLinkDependent(m, edgeId);

// --- Profile geometry ----------------------------------------------------

/** Ordered vertex loop for a closed profile, derived from its edges. */
export const profileVertices = (m: SceneModel, profileId: Id): Edge['start'][] => {
  const edges = profileEdges(m, profileId);
  return edges.map((e) => e.start);
};

/**
 * Ordered vertex loop for a closed profile with arc edges tessellated (max
 * sagitta deviation ≤ `tolerance`). Identical to {@link profileVertices} for
 * all-straight profiles. The ring consumers (meshing, fills, picking, region
 * booleans, shadows) use this so curved profiles behave as their true shape.
 */
export const profileRing = (m: SceneModel, profileId: Id, tolerance = ARC_TOL_MM): Vec2[] => {
  const edges = profileEdges(m, profileId);
  const ring: Vec2[] = [];
  for (const e of edges) {
    const pts = tessellateEdgePoints(e, tolerance);
    for (let i = 0; i + 1 < pts.length; i++) ring.push(pts[i]); // drop each edge's end (= next start)
  }
  return ring;
};

/**
 * Exact signed area of a closed profile: shoelace over the chord vertices plus
 * the signed circular-segment correction of every arc edge (no tessellation
 * error). CCW positive, matching {@link signedPolygonArea}.
 */
export const profileSignedArea = (m: SceneModel, profileId: Id): number => {
  const edges = profileEdges(m, profileId);
  if (edges.length < 2) return 0;
  let area = signedPolygonArea(edges.map((e) => e.start));
  for (const e of edges) {
    if (isArc(e.sweep)) area += arcSegmentArea(e.start, e.end, e.sweep);
  }
  return area;
};

/**
 * Create a closed profile from an ordered list of polygon vertices, generating
 * one edge per side (last vertex wraps to the first). Mutates `m` and returns
 * the new profile id. Requires at least 3 points.
 */
export const createPolygonProfile = (
  m: SceneModel,
  points: Vec2[],
  name: string,
  profileId?: Id,
  sweeps?: number[],
): Id => {
  const pid = profileId ?? makeId('profile');
  const edgeIds: Id[] = [];
  for (let i = 0; i < points.length; i++) {
    const eid = makeId('edge');
    const start = points[i];
    const end = points[(i + 1) % points.length];
    const sweep = sweeps?.[i];
    m.edges[eid] = {
      id: eid,
      start: [start[0], start[1]],
      end: [end[0], end[1]],
      ...(sweep !== undefined && isArc(sweep) ? { sweep } : {}),
      profileId: pid,
    };
    edgeIds.push(eid);
  }
  m.profiles[pid] = { id: pid, name, type: 'closedProfile', edgeIds };
  return pid;
};

/** The default plan fill a freshly drawn {@link FilledRegion} starts with (light solid). */
export const DEFAULT_FILL_ID = 'fill-solid';

/**
 * Create a {@link FilledRegion} (a first-class 2D poché area) from an outer ring.
 * Its outline is a closed {@link Profile} of real edges (so its vertices/edges are
 * editable like an extrusion's); it starts with no holes and, by default, the
 * seeded light solid fill so it reads as filled the moment it's drawn. Mutates `m`,
 * returns the new id. Requires >= 3 points.
 */
export const createFilledRegion = (
  m: SceneModel,
  outer: Vec2[],
  name: string,
  opts: { fillId?: Id | null; levelId?: Id; id?: Id; sweeps?: number[] } = {},
): Id => {
  const id = opts.id ?? makeId('fillregion');
  const fillId = opts.fillId === undefined ? DEFAULT_FILL_ID : opts.fillId;
  // `sweeps` (optional): one arc sweep per outer edge, as createPolygonProfile takes them.
  const outerProfileId = createPolygonProfile(m, outer, `${name} outline`, undefined, opts.sweeps);
  m.filledRegions[id] = {
    id,
    name,
    outerProfileId,
    holeProfileIds: [],
    ...(fillId ? { fillId } : {}),
    ...(opts.levelId ? { levelId: opts.levelId } : {}),
  };
  return id;
};

/** Outer + hole rings of a filled region (via its profiles) — for pick / render / boolean. */
export const filledRegionRings = (m: SceneModel, id: Id, tolerance = ARC_TOL_MM): { outer: Vec2[]; holes: Vec2[][] } => {
  const fr = m.filledRegions[id];
  if (!fr) return { outer: [], holes: [] };
  return {
    outer: profileRing(m, fr.outerProfileId, tolerance),
    holes: fr.holeProfileIds.map((pid) => profileRing(m, pid, tolerance)).filter((h) => h.length >= 3),
  };
};

/** Every edge id of a filled region (its outer + hole profile edges). */
export const filledRegionEdgeIds = (m: SceneModel, id: Id): Id[] => {
  const fr = m.filledRegions[id];
  if (!fr) return [];
  const out: Id[] = [];
  for (const pid of [fr.outerProfileId, ...fr.holeProfileIds]) {
    const p = m.profiles[pid];
    if (p) out.push(...p.edgeIds);
  }
  return out;
};

/** Every edge id of a text note's box outline (v112), [] for a free note. */
export const textBoxEdgeIds = (m: SceneModel, annoId: Id): Id[] => {
  const a = m.annotations[annoId];
  const p = a?.kind === 'text' && a.boxProfileId ? m.profiles[a.boxProfileId] : undefined;
  return p ? [...p.edgeIds] : [];
};

/**
 * A text box outline (v112): a closed profile of real edges, one per side of
 * `points` (`sweeps`, one per side, keep drawn arcs as arc edges), as a filled
 * region's outline. Mutates `m`, returns the profile id. Requires >= 3 points.
 */
export const createTextBoxProfile = (m: SceneModel, points: Vec2[], sweeps?: number[]): Id =>
  createPolygonProfile(m, points, 'Text box', undefined, sweeps);

/**
 * Remove a note's text box (v112) in place: its outline edges with the links,
 * glues and fillets on them and the per-view overrides keyed by them, its
 * profile, and the note's `boxProfileId`. A free note is left as is.
 */
export const removeTextBox = (m: SceneModel, annoId: Id): void => {
  const a = m.annotations[annoId];
  if (a?.kind !== 'text' || !a.boxProfileId) return;
  const edgeIds = new Set<Id>(m.profiles[a.boxProfileId]?.edgeIds ?? []);
  for (const eid of edgeIds) delete m.edges[eid];
  delete m.profiles[a.boxProfileId];
  delete a.boxProfileId;
  for (const [lid, link] of Object.entries(m.links))
    if (edgeIds.has(link.referenceEdgeId) || edgeIds.has(link.dependentEdgeId)) delete m.links[lid];
  for (const [gid, g] of Object.entries(m.glues ?? {}))
    if ([g.a, g.b].some((x) => 'edgeId' in x && edgeIds.has(x.edgeId))) delete m.glues[gid];
  for (const [fid, f] of Object.entries(m.filletLinks ?? {}))
    if (edgeIds.has(f.arcEdgeId) || edgeIds.has(f.edge1Id) || edgeIds.has(f.edge2Id)) delete m.filletLinks![fid];
  pruneOrphanEdgeOverrides(m, edgeIds);
};

/**
 * Every edge id of a revolve's cross-section profiles. These edges carry the
 * revolve's authoring geometry (radius/height coords), so a rigid transform of a
 * placed revolve moves them together with the revolve's `axisOrigin`/`axisDir`.
 */
export const revolveEdgeIds = (m: SceneModel, id: Id): Id[] => {
  const r = m.revolves[id];
  if (!r) return [];
  const out: Id[] = [];
  for (const s of r.sections) {
    const p = m.profiles[s.profileId];
    if (p) out.push(...p.edgeIds);
  }
  return out;
};

/**
 * Every edge id of every revolve's cross-section profiles, as a set. These are
 * authoring geometry (radius / height), never plan geometry: a placed revolve
 * carries its editor's links on them, and those links are edited in the
 * revolve editor, so the plan neither draws nor picks them (Dev Note d026177b).
 */
export const revolveSectionEdgeIdSet = (m: SceneModel): Set<Id> => {
  const out = new Set<Id>();
  for (const id of Object.keys(m.revolves)) for (const eid of revolveEdgeIds(m, id)) out.add(eid);
  return out;
};

// --- Terrain material region outline profiles -----------------------------
// A region's outline is a closed Profile of real edges (v30) so it behaves
// like other forms' outlines: per-edge pens / line types, per-view hidden
// edges, edge picking + bulk edits. `region.outline` stays the geometry
// mirror every surface consumer (triangulation, fills, pick) reads — it is
// refreshed from the profile by `syncTerrainRegionOutlines` after each model
// resolve, so edge-level edits (move, links) reshape the region too.

/** Mint the outline profile for a region that lacks one (from its `outline`). */
export const ensureTerrainRegionProfile = (m: SceneModel, region: TerrainRegion): void => {
  if (region.outlineProfileId && m.profiles[region.outlineProfileId]) return;
  if (region.outline.length < 3) return;
  region.outlineProfileId = createPolygonProfile(
    m,
    region.outline,
    `${region.name ?? 'Region'} outline`,
  );
};

/** Every edge id of a terrain region's outline profile ([] when unmigrated). */
export const terrainRegionEdgeIds = (m: SceneModel, region: TerrainRegion): Id[] => {
  const p = region.outlineProfileId ? m.profiles[region.outlineProfileId] : undefined;
  return p ? [...p.edgeIds] : [];
};

/** The terrain + region owning an outline profile, or undefined. */
export const terrainRegionForProfile = (
  m: SceneModel,
  profileId: Id,
): { terrain: Terrain; region: TerrainRegion } | undefined => terrainRegionOwningProfile(m, profileId);

/**
 * Delete a region's outline profile + edges, pruning links anchored to them and
 * per-view overrides keyed by them (the delete-path contract). Safe on
 * unmigrated regions (no profile → no-op).
 */
export const deleteTerrainRegionProfile = (m: SceneModel, region: TerrainRegion): void => {
  const pid = region.outlineProfileId;
  const p = pid ? m.profiles[pid] : undefined;
  if (!pid || !p) return;
  const edgeIds = new Set<Id>(p.edgeIds);
  for (const eid of edgeIds) delete m.edges[eid];
  delete m.profiles[pid];
  delete region.outlineProfileId;
  for (const [lid, link] of Object.entries(m.links)) {
    if (edgeIds.has(link.referenceEdgeId) || edgeIds.has(link.dependentEdgeId)) delete m.links[lid];
  }
  pruneOrphanEdgeOverrides(m, edgeIds);
};

/**
 * Mirror every region's `outline` from its profile edges. Immutable-when-changed:
 * untouched regions/terrains keep their object identity (memo-friendly); a model
 * with no drifted region is returned as-is. Ran at the end of `resolveModel`, so
 * every path that moves edges (edge move, links, push-pull) reshapes the owning
 * region's polygon too — the one invariant that keeps the mirror honest.
 */
export const syncTerrainRegionOutlines = (m: SceneModel): SceneModel => {
  let terrainsOut: Record<Id, Terrain> | null = null;
  for (const terrain of Object.values(m.terrains)) {
    let regionsOut: Record<Id, TerrainRegion> | null = null;
    for (const region of Object.values(terrain.regions ?? {})) {
      const p = region.outlineProfileId ? m.profiles[region.outlineProfileId] : undefined;
      if (!p || p.edgeIds.length < 3) continue;
      const ring: Vec2[] = [];
      let intact = true;
      for (const eid of p.edgeIds) {
        const e = m.edges[eid];
        if (!e) {
          intact = false;
          break;
        }
        ring.push([e.start[0], e.start[1]]);
      }
      if (!intact) continue;
      const same =
        ring.length === region.outline.length &&
        ring.every((pt, i) => pt[0] === region.outline[i][0] && pt[1] === region.outline[i][1]);
      if (same) continue;
      regionsOut ??= { ...terrain.regions };
      regionsOut[region.id] = { ...region, outline: ring };
    }
    if (regionsOut) {
      terrainsOut ??= { ...m.terrains };
      terrainsOut[terrain.id] = { ...terrain, regions: regionsOut };
    }
  }
  return terrainsOut ? { ...m, terrains: terrainsOut } : m;
};

/**
 * Replace a profile's ring in place: drop its old edges and rebuild one edge per
 * side of `ring` (last vertex wraps to the first), keeping the **same profile id**
 * and its entity-level attributes (name / pen / line type / level / fill). Used
 * by the region boolean tools to reshape a solid's outline without minting a new
 * profile, so the extrusion keeps pointing at it. Requires ≥ 3 points.
 */
export const replaceProfileRing = (m: SceneModel, profileId: Id, ring: Vec2[]): void => {
  const profile = m.profiles[profileId];
  if (profile) for (const eid of profile.edgeIds) delete m.edges[eid];
  const edgeIds: Id[] = [];
  for (let i = 0; i < ring.length; i++) {
    const eid = makeId('edge');
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    m.edges[eid] = { id: eid, start: [a[0], a[1]], end: [b[0], b[1]], profileId };
    edgeIds.push(eid);
  }
  m.profiles[profileId] = profile
    ? { ...profile, edgeIds }
    : { id: profileId, name: 'Profile', type: 'closedProfile', edgeIds };
};

/** Order-independent geometry key for an edge segment, rounded to absorb the tiny
 *  FP drift a boolean can add so an *unchanged* segment still matches. */
const segmentKey = (a: Vec2, b: Vec2): string => {
  const r = (v: number): number => Math.round(v * 1000) / 1000; // micron precision
  const p = `${r(a[0])},${r(a[1])}`;
  const q = `${r(b[0])},${r(b[1])}`;
  return p < q ? `${p}|${q}` : `${q}|${p}`;
};

/**
 * Snapshot which of `edgeIds` are **hidden per view** (`View.overrides.byEntity`'s
 * `hidden` flag), keyed by segment *geometry* rather than edge id — so the flag
 * survives an edge-id regeneration (a boolean reshape rebuilds a profile's edges
 * with fresh ids). Pair with {@link restoreHiddenEdges} run after the rewrite.
 * Returns `viewId → set of hidden segment keys`.
 */
export const captureHiddenEdges = (m: SceneModel, edgeIds: Iterable<Id>): Map<Id, Set<string>> => {
  const ids = new Set(edgeIds);
  const out = new Map<Id, Set<string>>();
  for (const v of Object.values(m.views)) {
    const byEntity = v.overrides?.byEntity;
    if (!byEntity) continue;
    for (const id of ids) {
      if (!byEntity[id]?.hidden) continue;
      const e = m.edges[id];
      if (!e) continue;
      let set = out.get(v.id);
      if (!set) {
        set = new Set<string>();
        out.set(v.id, set);
      }
      set.add(segmentKey(e.start, e.end));
    }
  }
  return out;
};

/**
 * Re-apply a {@link captureHiddenEdges} snapshot: any of `candidateEdgeIds` whose
 * segment matches a captured hidden edge (per view) is hidden again. So a
 * fill-region / solid outline edit (Add / Subtract area) keeps its per-view hidden
 * edges where the geometry is unchanged; genuinely new geometry starts visible.
 */
export const restoreHiddenEdges = (
  m: SceneModel,
  captured: Map<Id, Set<string>>,
  candidateEdgeIds: Iterable<Id>,
): void => {
  if (captured.size === 0) return;
  const cands = [...candidateEdgeIds];
  for (const [viewId, keys] of captured) {
    const v = m.views[viewId];
    if (!v) continue;
    const byEntity = { ...(v.overrides?.byEntity ?? {}) };
    let changed = false;
    for (const id of cands) {
      const e = m.edges[id];
      if (!e || !keys.has(segmentKey(e.start, e.end))) continue;
      byEntity[id] = { ...byEntity[id], hidden: true };
      changed = true;
    }
    if (changed) v.overrides = { ...v.overrides, byEntity };
  }
};

/** Drop any per-view entity overrides that reference `edgeIds` — the edges a
 *  reshape has deleted — so a view's `byEntity` map keeps no orphans pointing at
 *  ids that no longer exist. */
export const pruneOrphanEdgeOverrides = (m: SceneModel, edgeIds: Iterable<Id>): void => {
  const ids = [...edgeIds];
  for (const v of Object.values(m.views)) {
    const byEntity = v.overrides?.byEntity;
    if (!byEntity) continue;
    let changed = false;
    const next = { ...byEntity };
    for (const id of ids) {
      if (id in next) {
        delete next[id];
        changed = true;
      }
    }
    if (changed) v.overrides = { ...v.overrides, byEntity: next };
  }
};

/**
 * Create an **open path** (standalone polyline) from an ordered list of points:
 * one edge per consecutive pair. With `closed`, a final wrap edge joins the last
 * point back to the first (so the path encloses an area and can carry a fill) and
 * the profile is flagged `closed`. Mutates `m` and returns the new profile id.
 * Requires at least 2 points (one segment). `levelId` assigns the path to a storey.
 */
export const createOpenPathProfile = (
  m: SceneModel,
  points: Vec2[],
  name: string,
  levelId?: Id,
  profileId?: Id,
  closed = false,
  sweeps?: number[],
): Id => {
  const pid = profileId ?? makeId('profile');
  const edgeIds: Id[] = [];
  // Open: n-1 segments. Closed: n segments (the last wraps back to the first).
  const segs = closed ? points.length : points.length - 1;
  for (let i = 0; i < segs; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const eid = makeId('edge');
    const sweep = sweeps?.[i];
    m.edges[eid] = {
      id: eid,
      start: [a[0], a[1]],
      end: [b[0], b[1]],
      ...(sweep !== undefined && isArc(sweep) ? { sweep } : {}),
      profileId: pid,
    };
    edgeIds.push(eid);
  }
  m.profiles[pid] = {
    id: pid,
    name,
    type: 'openPath',
    edgeIds,
    ...(levelId ? { levelId } : {}),
    ...(closed ? { closed: true } : {}),
  };
  return pid;
};

// --- Topology (shared vertices) ------------------------------------------

export interface EndpointRef {
  edgeId: Id;
  field: 'start' | 'end';
}

/**
 * Every edge endpoint coincident with point `p`. Endpoints at the same
 * location are treated as one shared vertex, so moving the vertex moves all of
 * them together.
 */
export const coincidentEndpoints = (m: SceneModel, p: Vec2, eps = 1e-6): EndpointRef[] => {
  const out: EndpointRef[] = [];
  for (const e of Object.values(m.edges)) {
    if (equals(e.start, p, eps)) out.push({ edgeId: e.id, field: 'start' });
    if (equals(e.end, p, eps)) out.push({ edgeId: e.id, field: 'end' });
  }
  return out;
};

/**
 * Translate an edge by (dx, dy), moving both of its endpoints AND every other
 * edge endpoint that shares those vertices. Connected edges keep their far
 * endpoint and are therefore reshaped — the expected behaviour for geometry
 * with shared vertices. Mutates and returns the model.
 */
export const translateEdgeShared = (
  m: SceneModel,
  edgeId: Id,
  dx: number,
  dy: number,
): SceneModel => {
  const edge = m.edges[edgeId];
  if (!edge) return m;

  // Resolve affected endpoints against the original positions before moving.
  const affected = new Map<string, EndpointRef>();
  for (const p of [edge.start, edge.end]) {
    for (const ref of coincidentEndpoints(m, p)) {
      affected.set(`${ref.edgeId}.${ref.field}`, ref);
    }
  }

  for (const ref of affected.values()) {
    const target = m.edges[ref.edgeId];
    const pt = target[ref.field];
    target[ref.field] = [pt[0] + dx, pt[1] + dy];
  }
  return m;
};

/**
 * Translate a single shared vertex (every edge endpoint coincident with
 * `point`) by (dx, dy). Edges keep their other endpoint and are reshaped, so
 * all geometry meeting at that corner follows. Mutates and returns the model.
 */
export const translateVertexShared = (
  m: SceneModel,
  point: Vec2,
  dx: number,
  dy: number,
): SceneModel => {
  for (const ref of coincidentEndpoints(m, point)) {
    const target = m.edges[ref.edgeId];
    const pt = target[ref.field];
    target[ref.field] = [pt[0] + dx, pt[1] + dy];
  }
  return m;
};

/**
 * Every distinct vertex position in the model (coincident endpoints collapsed
 * into one). Used to render selectable vertex handles in the plan view.
 */
export const uniqueVertices = (m: SceneModel, eps = 1e-6): Vec2[] => {
  const out: Vec2[] = [];
  for (const e of Object.values(m.edges)) {
    for (const p of [e.start, e.end]) {
      if (!out.some((q) => equals(q, p, eps))) out.push([p[0], p[1]]);
    }
  }
  return out;
};

// --- Snapping ------------------------------------------------------------

export interface SnapResult {
  point: Vec2;
  kind: 'vertex' | 'edge';
}

/** Closest point to `p` on segment a→b (clamped to the segment ends). */
const closestOnSegment = (p: Vec2, a: Vec2, b: Vec2): Vec2 => {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const denom = abx * abx + aby * aby;
  if (denom === 0) return [a[0], a[1]];
  let t = ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / denom;
  t = Math.max(0, Math.min(1, t));
  return [a[0] + abx * t, a[1] + aby * t];
};

/** A snap candidate segment, in the same coordinate frame as the query point. */
export interface SnapEdge {
  start: Vec2;
  end: Vec2;
  /** Signed arc sweep (radians); present makes this a curved candidate (arc snaps). */
  sweep?: number;
}

/**
 * Discrete point snaps an arc candidate contributes beyond its endpoints: the
 * arc **centre**, its **midpoint** (bulge apex), and any axis **quadrant** points
 * (N/E/S/W of the circle) lying within the arc's angular span. Returns [] for a
 * straight (or degenerate) candidate.
 */
const arcSnapPoints = (e: SnapEdge): Vec2[] => {
  if (!isArc(e.sweep)) return [];
  const g = arcFromChord(e.start, e.end, e.sweep);
  if (!g) return [];
  const pts: Vec2[] = [g.center, arcMidpoint(e.start, e.end, e.sweep)];
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2;
    if (arcParamOfAngle(g, a) !== null) {
      pts.push([g.center[0] + g.radius * Math.cos(a), g.center[1] + g.radius * Math.sin(a)]);
    }
  }
  return pts;
};

/**
 * Snap `p` to the nearest vertex/edge among an explicit candidate list (all in
 * the same coordinate frame as `p`). Vertices win over edges (stronger snap);
 * any candidate vertex/edge coincident with a point in `exclude` is ignored, so
 * moving geometry never snaps to itself. Returns the snap target, or null when
 * nothing is in range. Frame-agnostic: callers feed either local model edges
 * (`snapPoint`) or edges baked across group frames into world (`worldEdges`).
 */
export const snapAmong = (
  candidates: SnapEdge[],
  p: Vec2,
  tolerance: number,
  exclude: Vec2[] = [],
): SnapResult | null => {
  if (tolerance <= 0) return null;
  const isExcluded = (q: Vec2) => exclude.some((e) => equals(e, q));

  // 1) Vertices take priority — edge endpoints plus, for arc candidates, the
  //    arc's centre / midpoint / quadrant points (all strong point snaps).
  let bestVertex: Vec2 | null = null;
  let bestDist = tolerance;
  const seen: Vec2[] = [];
  const considerPoint = (v: Vec2) => {
    const d = Math.hypot(p[0] - v[0], p[1] - v[1]);
    if (d <= bestDist) {
      bestDist = d;
      bestVertex = v;
    }
  };
  for (const e of candidates) {
    for (const v of [e.start, e.end]) {
      // Out of reach: no need to remember it (the list can hold thousands of vertices).
      if (Math.hypot(p[0] - v[0], p[1] - v[1]) > tolerance) continue;
      if (seen.some((q) => equals(q, v))) continue;
      seen.push(v);
      if (isExcluded(v)) continue;
      considerPoint(v);
    }
    // Arc snap points belong to a static arc; skip when the arc itself is moving.
    if (isArc(e.sweep) && !isExcluded(e.start) && !isExcluded(e.end)) {
      for (const v of arcSnapPoints(e)) considerPoint(v);
    }
  }
  if (bestVertex) return { point: bestVertex, kind: 'vertex' };

  // 2) Fall back to the nearest point on an edge — the arc itself for a curved
  //    candidate, else the straight segment (skip edges we're moving).
  let bestEdge: Vec2 | null = null;
  for (const e of candidates) {
    if (isExcluded(e.start) || isExcluded(e.end)) continue;
    const q = isArc(e.sweep) ? arcClosestPoint(e.start, e.end, e.sweep, p) : closestOnSegment(p, e.start, e.end);
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d <= bestDist) {
      bestDist = d;
      bestEdge = q;
    }
  }
  return bestEdge ? { point: bestEdge, kind: 'edge' } : null;
};

/**
 * Snap a point to the nearest model vertex or edge within `tolerance` (mm).
 * Vertices win over edges (stronger snap). Any vertex/edge coincident with a
 * point in `exclude` is ignored, so moving geometry never snaps to itself.
 * `restrictEdgeIds` limits the candidates to that subset — used to keep snapping
 * inside the active editing context (a group's own local frame), so it never
 * locks onto another frame's local coordinates. Returns the snap target, or
 * null when nothing is in range.
 */
export const snapPoint = (
  m: SceneModel,
  p: Vec2,
  tolerance: number,
  exclude: Vec2[] = [],
  restrictEdgeIds?: readonly Id[],
): SnapResult | null => {
  const candidates = restrictEdgeIds
    ? (restrictEdgeIds.map((id) => m.edges[id]).filter(Boolean) as Edge[])
    : Object.values(m.edges);
  return snapAmong(candidates, p, tolerance, exclude);
};

// --- Splitting (insert vertex on an edge) --------------------------------

export interface EdgeProjection {
  point: Vec2; // closest point on the edge (clamped to its ends)
  t: number; // parameter 0..1 from start to end
  distanceFromStart: number; // mm along the edge
  length: number; // total edge length (mm)
}

/** Project a point onto an edge, returning its clamped position + distances. */
export const projectPointToEdge = (edge: Edge, p: Vec2): EdgeProjection => {
  if (isArc(edge.sweep)) {
    const g = arcFromChord(edge.start, edge.end, edge.sweep);
    if (g) {
      const length = g.radius * Math.abs(g.sweep);
      const angle = Math.atan2(p[1] - g.center[1], p[0] - g.center[0]);
      let t = arcParamOfAngle(g, angle);
      if (t === null) {
        // Off the angular span: clamp to the nearer endpoint.
        const dStart = Math.hypot(p[0] - edge.start[0], p[1] - edge.start[1]);
        const dEnd = Math.hypot(p[0] - edge.end[0], p[1] - edge.end[1]);
        t = dStart <= dEnd ? 0 : 1;
      }
      const point = arcPointAt(g, t);
      return { point, t, distanceFromStart: t * length, length };
    }
  }
  const dx = edge.end[0] - edge.start[0];
  const dy = edge.end[1] - edge.start[1];
  const length = Math.hypot(dx, dy);
  if (length === 0) {
    return { point: [edge.start[0], edge.start[1]], t: 0, distanceFromStart: 0, length: 0 };
  }
  let t = ((p[0] - edge.start[0]) * dx + (p[1] - edge.start[1]) * dy) / (length * length);
  t = Math.max(0, Math.min(1, t));
  return {
    point: [edge.start[0] + dx * t, edge.start[1] + dy * t],
    t,
    distanceFromStart: t * length,
    length,
  };
};

/** The point a given distance from one end of an edge (clamped to its length). */
export const pointAlongEdge = (edge: Edge, distance: number, fromEnd: 'start' | 'end'): Vec2 => {
  if (isArc(edge.sweep)) {
    const g = arcFromChord(edge.start, edge.end, edge.sweep);
    if (g) {
      const length = g.radius * Math.abs(g.sweep);
      const d = Math.max(0, Math.min(length, distance));
      const fromStart = fromEnd === 'start' ? d : length - d;
      return arcPointAt(g, fromStart / length);
    }
  }
  const dx = edge.end[0] - edge.start[0];
  const dy = edge.end[1] - edge.start[1];
  const length = Math.hypot(dx, dy);
  if (length === 0) return [edge.start[0], edge.start[1]];
  const d = Math.max(0, Math.min(length, distance));
  const fromStart = fromEnd === 'start' ? d : length - d;
  const t = fromStart / length;
  return [edge.start[0] + dx * t, edge.start[1] + dy * t];
};

export interface SplitResult {
  firstId: Id; // start → point (keeps the original edge id)
  secondId: Id; // point → end (new edge)
  point: Vec2;
}

/**
 * Insert a vertex at `point` on edge `edgeId`, splitting it into two collinear
 * edges that share the new vertex. The original id is kept for the first half
 * (start → point); a new edge is created for the second half (point → end). If
 * the edge belongs to a profile, the new edge is inserted right after it in the
 * profile's ordered loop so the boundary stays continuous. Mutates `m`.
 */
export const splitEdge = (m: SceneModel, edgeId: Id, point: Vec2): SplitResult | null => {
  const edge = m.edges[edgeId];
  if (!edge) return null;

  const secondId = makeId('edge');
  m.edges[secondId] = {
    id: secondId,
    start: [point[0], point[1]],
    end: [edge.end[0], edge.end[1]],
    profileId: edge.profileId,
  };
  // An arc splits into two arcs on the same circle: the split point lies on the
  // arc (callers pass the projected point), so each half keeps its share of the
  // included angle — exact, no re-fitting.
  if (isArc(edge.sweep)) {
    const t = projectPointToEdge(edge, point).t;
    const first = edge.sweep * t;
    const second = edge.sweep * (1 - t);
    if (isArc(second)) m.edges[secondId].sweep = second;
    if (isArc(first)) edge.sweep = first;
    else delete edge.sweep;
  }
  edge.end = [point[0], point[1]];

  if (edge.profileId) {
    const profile = m.profiles[edge.profileId];
    if (profile) {
      const i = profile.edgeIds.indexOf(edgeId);
      if (i >= 0) profile.edgeIds.splice(i + 1, 0, secondId);
    }
  }

  return { firstId: edgeId, secondId, point: [point[0], point[1]] };
};

export interface FilletResult {
  ok: boolean;
  reason?: FilletFailure | 'not-found' | 'straight-required';
  /** Id of the arc edge created between the trimmed neighbours (on success). */
  arcEdgeId?: Id;
  /** The neighbour sharing the arc's start (its `end` is the tangent point). */
  incomingId?: Id;
  /** The neighbour sharing the arc's end (its `start` is the tangent point). */
  outgoingId?: Id;
}

/**
 * Round the corner of `profileId` at `vertex` with a tangent arc of `radius`:
 * find the two adjacent straight edges meeting there, trim them back to their
 * tangent points, and splice one `Edge.sweep` arc between them (keeping the
 * ring's winding). Mutates `m`.
 *
 * Fillets a corner of two straight edges only (a neighbour that is already an
 * arc returns `straight-required`); the geometry checks — collinear corner,
 * radius too large for the available edge — come from {@link filletArc}.
 */
export const filletProfileVertex = (
  m: SceneModel,
  profileId: Id,
  vertex: Vec2,
  radius: number,
  eps = 1e-6,
): FilletResult => {
  const profile = m.profiles[profileId];
  if (!profile) return { ok: false, reason: 'not-found' };
  const edgeIds = profile.edgeIds;
  const edges = edgeIds.map((id) => m.edges[id]).filter(Boolean) as Edge[];
  const n = edges.length;
  if (n < 2) return { ok: false, reason: 'not-found' };

  // The two free ends of an open path are not corners; a closed profile wraps.
  const closed = profile.type === 'closedProfile' || profile.closed === true;
  const last = closed ? n : n - 1;
  let incoming: Edge | null = null;
  let outgoing: Edge | null = null;
  let incomingIndex = -1;
  for (let i = 0; i < last; i++) {
    const a = edges[i];
    const b = edges[(i + 1) % n];
    if (distance(a.end, vertex) <= eps && distance(b.start, vertex) <= eps) {
      incoming = a;
      outgoing = b;
      incomingIndex = i;
      break;
    }
  }
  if (!incoming || !outgoing) return { ok: false, reason: 'not-found' };
  if (isArc(incoming.sweep) || isArc(outgoing.sweep)) {
    return { ok: false, reason: 'straight-required' };
  }

  const res = filletArc(incoming.start, vertex, outgoing.end, radius, eps);
  if (!res.ok) return { ok: false, reason: res.reason };
  const { t1, t2, sweep } = res.arc;

  incoming.end = [t1[0], t1[1]];
  outgoing.start = [t2[0], t2[1]];
  const arcId = makeId('edge');
  const arc: Edge = { id: arcId, start: [t1[0], t1[1]], end: [t2[0], t2[1]], sweep, profileId };
  // Inherit the incoming edge's appearance so the rounded corner reads uniform.
  if (incoming.penId) arc.penId = incoming.penId;
  if (incoming.lineTypeId) arc.lineTypeId = incoming.lineTypeId;
  m.edges[arcId] = arc;
  edgeIds.splice(incomingIndex + 1, 0, arcId);

  return { ok: true, arcEdgeId: arcId, incomingId: incoming.id, outgoingId: outgoing.id };
};

/** Tasks needed to reassign links/dependents that pointed at a split edge. */
export interface ReassignTask {
  linkId: Id;
  role: 'reference' | 'dependent';
}

/** Every link role currently pointing at `edgeId` (the just-split edge). */
export const linkRolesForEdge = (m: SceneModel, edgeId: Id): ReassignTask[] => {
  const tasks: ReassignTask[] = [];
  for (const link of Object.values(m.links)) {
    if (link.referenceEdgeId === edgeId) tasks.push({ linkId: link.id, role: 'reference' });
    if (link.dependentEdgeId === edgeId) tasks.push({ linkId: link.id, role: 'dependent' });
  }
  return tasks;
};

// --- Cascading split (split + propagate to linked dependents) -------------

/**
 * Parameter epsilon for the "is the projected cut inside the dependent
 * segment?" test. Cuts within this fraction of an endpoint are treated as
 * landing on the corner (the overhang case) rather than producing a sliver.
 */
const EPS_T = 1e-6;

/** Parameter t (unclamped) of point `p`'s foot on the infinite line of `seg`. */
const footParam = (start: Vec2, dir: Vec2, p: Vec2): number => {
  const len2 = dir[0] * dir[0] + dir[1] * dir[1];
  if (len2 === 0) return 0;
  return ((p[0] - start[0]) * dir[0] + (p[1] - start[1]) * dir[1]) / len2;
};

export interface CascadeSplitResult extends SplitResult {
  /** Dependent edges that were also split, as their two resulting halves. */
  dependentSplits: Array<{ firstId: Id; secondId: Id }>;
}

/**
 * Split `edgeId` at `point` and propagate the cut across every link.
 *
 * - When the split edge is a link **reference**, the dependent edge is cut at
 *   the corresponding (perpendicular-projected) point and each half is linked
 *   to the matching reference half. If that projected point falls outside the
 *   dependent's visible segment — the corner-overhang case, where the inset
 *   geometry was consumed by an adjacent wall — no dependent is fabricated;
 *   the single existing link is repointed to whichever reference half overlaps
 *   the dependent, and the other (short) half is left with no dependent.
 * - When the split edge is a link **dependent**, both halves stay dependent on
 *   the same reference (the cut introduces no overhang).
 *
 * Mutates `m`. Returns the reference split plus any dependent splits.
 */
export const splitEdgeCascade = (
  m: SceneModel,
  edgeId: Id,
  point: Vec2,
): CascadeSplitResult | null => {
  const original = m.edges[edgeId];
  if (!original) return null;

  // Capture the original reference geometry before any mutation.
  const refStart = clone(original.start);
  const refDir = sub(original.end, original.start);
  const tCut = footParam(refStart, refDir, point);

  // Snapshot link roles + dependent geometry before splitting moves endpoints.
  const refLinks = Object.values(m.links)
    .filter((l) => l.referenceEdgeId === edgeId)
    .map((l) => {
      const d = m.edges[l.dependentEdgeId];
      return d
        ? { link: l, dStart: clone(d.start), dEnd: clone(d.end), dDir: sub(d.end, d.start) }
        : null;
    });
  const depLinks = Object.values(m.links).filter((l) => l.dependentEdgeId === edgeId);

  const res = splitEdge(m, edgeId, point);
  if (!res) return null;
  const R1 = res.firstId; // edgeId, start → point
  const R2 = res.secondId; // point → end

  const dependentSplits: Array<{ firstId: Id; secondId: Id }> = [];

  // (a) Split edge is a REFERENCE → cut each dependent to match.
  for (const info of refLinks) {
    if (!info) continue;
    const { link, dStart, dEnd, dDir } = info;
    if (link.type === 'vertexOffset') {
      // A driven corner has nothing to split — keep the link on the half its
      // perpendicular foot lands on.
      const corner = link.dependentEnd === 'start' ? dStart : dEnd;
      link.referenceEdgeId = footParam(refStart, refDir, corner) < tCut ? R1 : R2;
      continue;
    }
    const tQ = footParam(dStart, dDir, point); // dep line is parallel to ref
    const inside = tQ > EPS_T && tQ < 1 - EPS_T;

    if (inside) {
      const Q: Vec2 = [dStart[0] + dDir[0] * tQ, dStart[1] + dDir[1] * tQ];
      const dres = splitEdge(m, link.dependentEdgeId, Q);
      if (!dres) continue;
      const D1 = dres.firstId; // dependent, start → Q
      const D2 = dres.secondId; // Q → end
      // Orientation decides which dependent half pairs with which reference half.
      const sameDir = refDir[0] * dDir[0] + refDir[1] * dDir[1] > 0;
      const newId = makeId('link');
      if (sameDir) {
        // Existing link already R1↔D1; add R2↔D2.
        m.links[newId] = { ...link, id: newId, referenceEdgeId: R2, dependentEdgeId: D2 };
      } else {
        // Reverse pairing: R1↔D2, R2↔D1.
        link.dependentEdgeId = D2;
        m.links[newId] = { ...link, id: newId, referenceEdgeId: R2, dependentEdgeId: D1 };
      }
      dependentSplits.push({ firstId: D1, secondId: D2 });
    } else {
      // Overhang: don't fabricate a dependent. Keep one link on the half that
      // overlaps the dependent; the other half is left unlinked.
      const dMid: Vec2 = [(dStart[0] + dEnd[0]) / 2, (dStart[1] + dEnd[1]) / 2];
      const tMid = footParam(refStart, refDir, dMid);
      link.referenceEdgeId = tMid < tCut ? R1 : R2;
    }
  }

  // (b) Split edge is a DEPENDENT → both halves keep the same reference.
  for (const link of depLinks) {
    if (link.type === 'vertexOffset') {
      // The driven corner is one endpoint: 'start' stays on R1 (which keeps
      // the original id + start); 'end' now belongs to the second half.
      if (link.dependentEnd === 'end') link.dependentEdgeId = R2;
      continue;
    }
    const newId = makeId('link');
    m.links[newId] = { ...link, id: newId, dependentEdgeId: R2 };
  }

  return { ...res, dependentSplits };
};
