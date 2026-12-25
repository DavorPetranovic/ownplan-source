/**
 * Core domain types — the single source of truth for the model.
 *
 * These mirror the MVP data model. They are pure data: no rendering, no Three.js, no React. The
 * rendering layer derives display geometry from these structures.
 */

import { type Vec2 } from './geometry/vec2';
import { type Vec3 } from './geometry/vec3';
import { type Transform } from './geometry/transform';
import { type HatchFamily } from './appearance/hatch';
import { type FreeformGeometry } from './freeform/types';

export type Id = string;

/**
 * A segment between two points, optionally owned by a profile. A non-zero
 * `sweep` makes it a circular arc (DXF-bulge semantics: the arc scales with
 * its chord under endpoint edits); absent/0 = straight.
 */
export interface Edge {
  id: Id;
  start: Vec2;
  end: Vec2;
  /**
   * Signed included angle of the arc in radians, counter-clockwise positive,
   * in (-2π, 2π) excluding 0; absent/0 = straight segment (v31). Center,
   * radius and sagitta are derived from `start`/`end`/`sweep`
   * (core/geometry/arc.ts).
   */
  sweep?: number;
  /**
   * Optional parameter driving this edge's arc **radius** (a 'distance' param,
   * mm): the solver recomputes `sweep` to hold that radius as the chord changes
   * (v33). Mutually exclusive with {@link sweepParameterId}.
   */
  radiusParameterId?: Id;
  /**
   * Optional parameter driving this edge's arc **sweep** (an 'angle' param,
   * degrees) directly (v33). Mutually exclusive with {@link radiusParameterId}.
   */
  sweepParameterId?: Id;
  profileId?: Id;
  /** Optional pen override; absent = ByLayer (inherit profile/extrusion/default). */
  penId?: Id;
  /** Optional line type override (→ `model.lineTypes`); absent = inherit profile/extrusion, else solid. */
  lineTypeId?: Id;
}

export type ProfileType = 'closedProfile' | 'openPath';

/**
 * A **relative** storey span: how far an element's plan footprint reaches from its
 * home `levelId`, in storey-order steps — `above` storeys up and `below` storeys
 * down (0/0 = home only). Relative (not named) so it travels unchanged when the
 * element is copied/instanced to another storey ("the floor above" stays "above").
 */
export interface LevelSpan {
  above: number;
  below: number;
}

/**
 * The shared storey-visibility shape every placeable kind exposes: a home
 * `levelId`, an optional relative `levelSpan` (reach above/below home), and an
 * `allLevels` flag (show on every storey, e.g. a grid line). Absent span +
 * `allLevels` = home only. `isShownOnLevel` (core/model.ts) is the single rule
 * that reads it (it needs the storey ordering to resolve a relative span).
 */
export interface LevelVisible {
  levelId?: Id;
  levelSpan?: LevelSpan;
  allLevels?: boolean;
}

/**
 * An ordered list of edges. A `closedProfile` forms a closed loop (last vertex
 * wraps to the first) and is the outline of an extrusion; an `openPath` is a
 * standalone open polyline (no wrap, no extrusion) — 2D linework.
 */
export interface Profile {
  id: Id;
  name: string;
  type: ProfileType;
  edgeIds: Id[];
  /** Optional pen for this profile's edges (overridden by an edge's own penId). */
  penId?: Id;
  /** Optional line type for this profile's edges (overridden by an edge's own). */
  lineTypeId?: Id;
  /**
   * Owning storey for a standalone `openPath` (loose 2D linework) — the plan
   * filters it by this, defaulting to `level-0`. Closed profiles ignore it: they
   * inherit their level from the owning extrusion.
   */
  levelId?: Id;
  /**
   * Storey reach for an `openPath` (loose 2D linework), relative to `levelId`:
   * `levelSpan` shows it on extra storeys above/below home; `allLevels` shows it on
   * every storey; absent = home only. Closed profiles ignore it.
   */
  levelSpan?: LevelSpan;
  allLevels?: boolean;
  /**
   * For an `openPath` (polyline): whether it forms a closed loop (the last vertex
   * joins back to the first). A closed polyline encloses an area, so it can carry
   * a {@link Profile.fillId}. Absent / false = an open run (no fill).
   */
  closed?: boolean;
  /**
   * Optional plan {@link Fill} for the enclosed area of a **closed** `openPath`
   * (ignored on an open run / a `closedProfile`, whose fill comes from its solid).
   */
  fillId?: Id;
  /**
   * Renovation status of a standalone `openPath` (absent = 'existing'). Closed
   * profiles ignore it: they inherit status from the owning solid/region.
   */
  renovation?: RenovationStatus;
  /**
   * Optional organizational layer for a standalone `openPath` (polyline) —
   * hiding that layer hides the polyline, on the plan and inside a group. Closed
   * profiles ignore it: they inherit their layer from the owning solid/region.
   */
  layerId?: Id;
  /**
   * Construction / reference line (v56): a standalone `openPath` drawn as a datum
   * (a "reference plane") rather than model linework. Renders in a distinct dashed
   * style and — inside an object editor — is carried onto placed objects so edges
   * linked to it keep driving the geometry. Absent = ordinary linework.
   */
  construction?: boolean;
  /**
   * For a standalone `openPath` (v106): its place among the plan's annotation
   * elements. Polylines, filled regions, text notes and dimensions share one
   * stack and the building model sits at 0 in it: negative draws behind the
   * model (over the ground), positive in front of it, and a higher value over
   * a lower one. Absent = the kind's default place (core/view/annoStack.ts).
   * Set by Bring to Front / Send to Back.
   */
  drawOrder?: number;
}

/** A variable's unit: a length, an angle, or a whole-number count (v81, a member array's copies). */
export type Unit = 'mm' | 'deg' | 'count';

/** What a {@link Parameter} measures — a length (mm) or an angle (degrees). */
export type ParameterKind = 'distance' | 'angle';

/**
 * A named, reusable scalar value (e.g. External Wall Thickness = 300mm, or
 * Canopy Sweep = 90°). `kind` (absent = 'distance') selects length vs angle: a
 * distance drives link offsets / heights / thicknesses / arc **radius** in mm;
 * an angle drives an arc **sweep** in degrees.
 *
 * Parameters are project-global (v58): one shared set, usable from any Space
 * (the "Model" space, a revolve editor, an object editor, …) — see
 * `spaces.ts`'s Space-activation sync and `serialize.ts`'s
 * `mergeGlobalParameters` migration for how every Space's `SceneModel.parameters`
 * stays in lockstep with the same table.
 */
export interface Parameter {
  id: Id;
  name: string;
  value: number;
  unit: Unit;
  kind?: ParameterKind;
  /**
   * The Space this parameter was created in (v58) — display-only provenance,
   * shown as a `[Space Name]` suffix when the parameter is referenced from a
   * DIFFERENT Space than this one (`parameterOriginSuffix` in `core/model.ts`).
   * Never affects resolution — a parameter works identically from any Space.
   * Absent on parameters that predate v58; the migration back-fills it from
   * whichever Space each was found in. Dangles harmlessly if that Space is
   * later deleted (the suffix helper just omits it).
   */
  originSpaceId?: Id;
  /**
   * Calculation formula (v74), id-tokenised like {@link Variable.expr}: `@<id>`
   * refers to ANOTHER parameter (never a variable). Present = a calculated
   * parameter: read-only, its `value` is the formula's last result, written back
   * on every commit and at load (`recomputeCalculatedParameters`), so every
   * reader of `value` sees it. A cycle or dangling reference keeps the last
   * value. Absent = a plain parameter. Clearing the formula keeps the value.
   */
  expr?: string;
}

/**
 * One target a {@link Variable} drives (v46; a variable may drive several —
 * v48):
 *  - `sectionRadius` — a placed revolve section's radial size: the section's
 *    ring is scaled about the axis so its widest point sits at `value` mm
 *    ("trunk radius = 150"). `sectionIndex` picks the section.
 *  - `regionRadius` (v48) — the revolve-editor equivalent: a drawn Region's
 *    radial reach from the editor axis (x = 0), identified by the region's
 *    (extrusion record's) id. `placeRevolve` rebinds it to the placed
 *    section's `sectionRadius`.
 *  - `sweepAngle` — the revolve's sweep, in degrees (wins over the global
 *    `sweepAngleParameterId`).
 *  - `height` — an extrusion (prism) height in mm (wins over the global
 *    `heightParameterId` and the fixed height).
 *  - `tiltAngle` (v59) — a tilted extrusion's lean, in degrees (wins over
 *    `tilt.angleParameterId` and the fixed `tilt.angle`); see `resolveTiltAngle`.
 *  - `linkDistance` (v47) — an offset link's distance, in mm (wins over the
 *    link's parameter and fixed distance). The link points back via
 *    {@link LinkVariableRef}; the solver reads the variable each resolve, so
 *    the linked profile edge follows the instance's value — set up in the
 *    Revolve editor, this is what lets each placed tree carry its own trunk
 *    diameter.
 */
export type VariableTarget =
  | { target: 'sectionRadius'; sectionIndex: number }
  | { target: 'regionRadius'; regionId: Id }
  | { target: 'sweepAngle' }
  | { target: 'height' }
  | { target: 'tiltAngle' }
  | { target: 'linkDistance'; linkId: Id }
  | { target: 'arcRadius'; edgeId: Id }
  | { target: 'arcSweep'; edgeId: Id }
  | { target: 'filletRadius'; filletId: Id }
  // Object-editor member positioning (v56): a member's placement offset within
  // the object — plan X/Y translate, Z base offset (mm), rotation (deg) about the
  // editor origin. Keyed by member id; resolved + re-applied by
  // core/objectMembers.ts. `memberVariable` (v56) aliases an object variable onto
  // a member's own variable (one Width drives four legs).
  | { target: 'memberOffsetX'; memberId: Id }
  | { target: 'memberOffsetY'; memberId: Id }
  | { target: 'memberOffsetZ'; memberId: Id }
  | { target: 'memberRotation'; memberId: Id }
  | { target: 'memberHeight'; memberId: Id }
  | { target: 'memberVariable'; memberId: Id; varId: Id }
  // Member arrays (v81): the copy count and spacing of a member's array
  // (`SceneModel.memberArrays`), keyed by member id.
  | { target: 'memberArrayCount'; memberId: Id }
  | { target: 'memberArraySpacing'; memberId: Id }
  // Member shapes (v81, kit shapes): a coordinate of one corner of an
  // extrusion member's outer profile (`index` in ring order, `coord` 0 = plan
  // X, 1 = plan Y), and one field of its tilt (`angle` in degrees, the hinge
  // line's plan point `pivotX` / `pivotY` and its height `pivotZ` above the
  // member's base). Both are in the member's BASE frame (before its placement
  // offset), so the member's offset and rotation carry them; written by
  // `propagateMemberVariables` (core/objectMembers.ts).
  | { target: 'memberVertex'; memberId: Id; index: number; coord: 0 | 1 }
  | { target: 'memberTilt'; memberId: Id; field: 'angle' | 'pivotX' | 'pivotY' | 'pivotZ' }
  // Object-editor reference planes (v57): a variable drives a datum plane's
  // offset along its axis (mm), so one object variable positions the datum AND
  // every member pinned to it. Symmetric with `linkDistance`. Keyed by plane id.
  | { target: 'planeOffset'; planeId: Id };

/**
 * A link's back-reference to the {@link Variable} driving its distance (v47):
 * the variable's id plus the solid it lives on. `ownerId` absent (v48) means
 * the variable is model-scoped — a revolve editor's own table
 * (`SceneModel.variables`) rather than a placed solid. Kept in lockstep with
 * the variable's `linkDistance` binding by the variables slice.
 */
export interface LinkVariableRef {
  ownerId?: Id;
  varId: Id;
}

/**
 * A named per-instance scalar (v46) — a {@link Parameter} whose locality is
 * ONE placed solid or ONE revolve editor: it lives on the revolve/extrusion it
 * drives (or, in a revolve editor, on the editor's model — v48), surfaces in
 * the properties panel / editor navigator, and is applied when the
 * body/footprint is derived. One variable may drive several targets
 * (`bindings`, v48) — e.g. two regions' radii plus a link distance — and an
 * unbound variable (no bindings yet) is a plain named value waiting to be
 * wired up. Copy/paste clones solid-owned variables with the solid.
 */
export interface Variable {
  id: Id;
  name: string;
  value: number;
  unit: Unit;
  bindings: VariableTarget[];
  /**
   * Calculated variables (v53): an id-tokenised arithmetic expression (`@<id>`
   * references a sibling variable or a global parameter — see core/expr.ts).
   * When present the variable is **read-only** — its effective value is derived
   * from this each resolve (via `effectiveVariableValue`), and `value` holds the
   * last computed value (baked in when the expression is removed, so nothing
   * jumps). Absent = a plain user-typed value.
   */
  expr?: string;
  /**
   * Limits (v54): a floor / ceiling, each an id-tokenised expression (a literal
   * number or a formula over siblings + parameters, same grammar as `expr`).
   * The effective value is clamped to `[min, max]` on every read — for a plain
   * OR a calculated value — so a bound like `max = min(Height, Radius)/2` makes
   * an invalid range unreachable. Absent = unbounded on that side.
   */
  min?: string;
  max?: string;
  /**
   * Hidden (v55): kept out of a PLACED solid's properties list — useful for
   * calculated intermediates the user drives through but doesn't edit per
   * instance. Authored in the revolve editor; carries onto placement and is part
   * of the definition hash. The editor's own list still shows it (dimmed) so it
   * can be un-hidden. Absent = shown.
   */
  hidden?: boolean;
  /**
   * On the card (v81): a plain variable of a hosted opening type shown on the
   * opening's card beside OpenAngle; every other plain visible variable sits in
   * the card's folded Settings group. Absent = folded.
   */
  card?: boolean;
}

/**
 * An organizational layer. Groups may be assigned to a layer (`Group.layerId`);
 * hiding a layer hides every group on it across the 2D plan and 3D preview.
 * Layer *definitions* are model data (persisted, undoable); their on/off
 * visibility is transient view state kept in the store (like `showLinkLabels`).
 */
export interface Layer {
  id: Id;
  name: string;
  /**
   * Elements on a locked layer cannot be selected or edited (v71, DM-20;
   * layer lock kept, follow-up 1 2026-10-30). Absent = unlocked.
   */
  locked?: boolean;
}

/**
 * A Space's working mode:
 *  - `'2d3d'` — a full modelling space with both the 2D plan and the 3D preview.
 *  - `'2d'`   — a flat, 2D-only space used to host reference documents (PDFs,
 *               DWGs, images) and 2D notes; the 3D preview is hidden.
 */
/**
 * A vertical datum (storey) inside one building model — a *horizontal* sibling
 * to `Layer`. `elevation` is the base Z; `height` is optional and, when absent,
 * is derived from the next level up (the gap to the level above). Elements are
 * **assigned** to a level (`Extrusion.levelId` etc.) and a plan view filters by
 * that assignment, not by a geometric Z-range. Migration seeds a single
 * `level-0` at elevation 0, so every existing model sits on it unchanged.
 */
export interface Level {
  id: Id;
  name: string;
  elevation: number; // base Z (mm)
  height?: number; // explicit storey height (mm); else derived from the next level
  /**
   * Plan view range (v73): the horizontal cut plane's height above this
   * level's elevation (mm). Absent = {@link DEFAULT_PLAN_CUT_HEIGHT}. Read by
   * the plan-cut display (core/view/planCut.ts); plan regions override it.
   */
  cutHeight?: number;
  /**
   * How far below the level the plan projects (mm, >= 0). Absent = 0: the
   * plan shows what lies between the level and the cut.
   */
  viewDepth?: number;
  /**
   * Top of the plan view range (mm above the level). Solids wholly between
   * the cut and the top draw as a dashed overhead outline. Absent = the
   * storey height (up to the next level). At or below the cut = no overhead.
   */
  viewTop?: number;
  /**
   * Whether the storey's datum shows in sections and elevations (v110).
   * Absent or true = shown; false = no datum line or label there.
   */
  showInSections?: boolean;
}

/** The default plan cut height above a level (mm). */
export const DEFAULT_PLAN_CUT_HEIGHT = 1200;

/**
 * A **plan region** (v73): an area of one storey's plan drawn with its own
 * view range (a split level, high windows, a mezzanine), like Revit's Plan
 * Region. Inside `outline` the plan cuts at `cutHeight` above the level
 * instead of the level's own cut height. Regions on one level should not
 * overlap; where they do, the later one in the collection wins.
 */
export interface PlanRegion {
  id: Id;
  levelId: Id;
  /** Closed plan outline (model mm, world frame); first point not repeated. */
  outline: Vec2[];
  /** Cut height above the level's elevation (mm). */
  cutHeight: number;
  /** Projection depth below the level (mm, >= 0); absent = the level's. */
  viewDepth?: number;
  /** Top of the view range above the level (mm); absent = the level's. */
  viewTop?: number;
  name?: string;
}

/** The default storey every migrated / new model starts with. */
export const LEVEL_0_ID = 'level-0';

/**
 * Whether a line type's dash/gap lengths are authored in **paper** millimetres
 * (fixed on the printed sheet; scaled up on the model canvas by the drawing
 * scale) or **model** millimetres (a real-world size, e.g. a 500 mm ground dash).
 */
export type LineScale = 'paper' | 'model';

/** One on/off unit of a dash pattern: a drawn `dash` followed by a `gap` (mm). */
export interface DashSegment {
  dash: number;
  gap: number;
}

/**
 * A named **line type** (Resource table): an ordered list of dash/gap segments,
 * a `scale` flag (paper- vs model-mm), and an end-rounding fraction (`round`,
 * 0..1 → butt..round caps). An empty `segments` array is a solid line. Multiple
 * segments compose richer rhythms — e.g. a centre line is a long dash + a short
 * dash. Entities reference a line type by id (`Edge.lineTypeId`); reusable model
 * data like `Pen`s and `Parameter`s.
 */
export interface LineStyle {
  id: Id;
  name: string;
  segments: DashSegment[];
  scale: LineScale;
  round: number; // 0..1 — dash end rounding (0 = butt caps, >0 = round caps)
}

/**
 * A named pen (Resource table, tier 1 of the appearance model): a colour +
 * plotted **weight in mm**. Entities reference a pen by id (their default
 * appearance); views can override per-entity (tier 3). Line type is a *separate*
 * element attribute (see `Edge.lineTypeId`), so a single pen can draw solid or
 * dashed without duplicating the pen. Reusable model data, like `Parameter`s.
 */
export interface Pen {
  id: Id;
  name: string;
  color: string; // CSS hex
  weight: number; // plotted weight in mm (e.g. 0.13, 0.25, 0.50)
}

/**
 * A named surface/building material: a colour + PBR-ish roughness/metalness for
 * the 3D view, plus an optional 2D `hatchId` (vector poché, Phase 6) and a 3D
 * image `texture` (v116). Reusable model data.
 */
export interface SurfaceMaterial {
  id: Id;
  name: string;
  color: string; // CSS hex
  roughness: number; // 0..1
  metalness: number; // 0..1
  hatchId?: Id; // 2D vector hatch pattern (Phase 6)
  /** Image drawn on the material's faces in 3D (v116); absent = the flat colour. */
  texture?: MaterialTexture;
  /** Surface opacity 0..1 for glass (v81); absent = 1 (opaque). */
  opacity?: number;
  /** How strongly it reflects, 0..2 (v122); absent = 1, what its roughness and metalness give. */
  reflection?: number;
  /** A smooth clear layer on top, 0..1 (v122): lacquer, car paint, glazing. Absent = none. */
  clearCoat?: number;
  /** Roughness of the clear coat, 0..1 (v122); absent = 0.05. */
  clearCoatRoughness?: number;
  /** Shines in its own colour, 0..1 (v122); it lights nothing around it. Absent = none. */
  glow?: number;
  /** How far see-through glass colours what is behind it, 0..1 (v122). Absent = none. */
  tint?: number;
  /**
   * Below full opacity it is cloth (a curtain, a fly screen), not glass (v127):
   * dull, lit through from behind, with a shadow when it is dense. Absent = glass.
   */
  cloth?: true;
  /**
   * Someone chose the roughness a new material starts with (v127), so it is a
   * finish: see-through, it is frosted. Absent at that number = nobody set a
   * finish, and see-through it is clear glass.
   */
  finishSet?: true;
  /** Product data for the materials legend (v103); absent = none. */
  product?: MaterialProduct;
  /**
   * The door, window and skylight types that drew with this material when their
   * last opening was deleted (v120), by type id: the material's id in the type
   * and what it looked like there. Placing the type again links it here.
   */
  typeLinks?: Record<Id, { id: Id; look: SurfaceMaterial }[]>;
}

/**
 * A surface map of a material (v122). `roughness` reads green and `metalness`
 * blue, so a grey image serves either; `arm` packs occlusion, roughness and
 * metalness in red, green and blue. The material's roughness and metalness
 * multiply the map's.
 */
export type TextureMapKind = 'normal' | 'roughness' | 'metalness' | 'ao' | 'arm';

/**
 * A material's image texture (v116): which image of the model's pool
 * ({@link SceneModel.textures}) and how it lies on a face. The image repeats;
 * `size` is the real extent one repeat covers, so a brick course keeps its
 * height on every element. See core/textures.ts.
 */
export interface MaterialTexture {
  /** The {@link TextureAsset} drawn; absent = the material's colour, under its surface maps (v122). */
  textureId?: Id;
  /** Surface maps laid like the image (v122), by asset id. See {@link TextureMapKind}. */
  maps?: Partial<Record<TextureMapKind, Id>>;
  /** Strength of the normal map (v122); absent = 1. */
  normalScale?: number;
  /** The normal map's green runs down, the DirectX way (v122); absent = up (OpenGL). */
  directX?: boolean;
  /** What one repeat of the image covers, width then height (mm, both above 0). */
  size: [number, number];
  /** Turn of the image on the face (radians, anticlockwise); absent = 0. */
  rotation?: number;
  /** Shift of the image on the face, along its width then its height (mm); absent = none. */
  offset?: [number, number];
}

/**
 * One image of the model's texture pool (v116), shared by every material that
 * names it. Immutable once added, so `rev` (a content hash) is a dedup key:
 * adding or pasting the same image again reuses this asset. An asset no
 * material names is pruned.
 */
export interface TextureAsset {
  id: Id;
  /** Display name (the file it came from). */
  name: string;
  /** The compressed image bytes; drawn with `repeat` unless `wrap` says otherwise. */
  image: EmbeddedTexture;
  /** Pixel size of the image, width then height. */
  px: [number, number];
  /** Content hash of `image` (core/textures.ts `textureContentRev`). */
  rev: string;
}

/** A material's product data (v103), plain text for the materials legend. */
export interface MaterialProduct {
  manufacturer?: string;
  product?: string;
  colour?: string;
  code?: string;
}

/**
 * A named **fill**: a 2D poché definition (a hatch `pattern` + foreground `color`,
 * an optional solid `background` behind it, density `spacing` and `opacity`).
 * Reusable model data, like pens/materials. Assigned by id (`fillId`) to any
 * closed plan region — a closed polyline, a wall body, a terrain (or its regions),
 * or an extrusion's face — and rendered as the plan fill (see `scene2d/Fills2D`).
 * A `solid` pattern paints just the background colour (no lines).
 */
export interface Fill {
  id: Id;
  name: string;
  /**
   * Hatch pattern key: a built-in id (`solid` = flat fill, no lines; else
   * `hatch45` / `crosshatch` / `brick` / `concrete` / `earth`) **or** a custom
   * {@link HatchPattern} id authored in the Hatch Patterns editor. Resolved by
   * `isBuiltinHatch` → the procedural library, else `model.hatchPatterns`.
   */
  pattern: string;
  /** Foreground colour: the hatch line colour, or the fill colour when `solid`. */
  color: string; // CSS hex
  /** Optional solid backdrop drawn behind the hatch; absent / null = transparent. */
  background?: string | null; // CSS hex
  /** Hatch line spacing in model-mm; absent = a sensible default. */
  spacing?: number;
  /** Overall opacity (0..1) of the rendered fill; absent = default. */
  opacity?: number;
  /**
   * Foreground share (0..100) of a `percentBlend` pattern: the painted colour
   * is `background` mixed toward `color` by this percentage (absent = 50). With
   * a transparent background the foreground paints at this share of the fill's
   * opacity instead. Ignored by every other pattern.
   */
  blendPercent?: number;
}

/**
 * A user-defined **hatch pattern** (Options ▸ Hatch Patterns): one or more
 * straight {@link HatchFamily} line families (angle + spacing + offset + dash).
 * Referenced by id from a {@link Fill.pattern} to extend the built-in pattern set
 * with custom poché. Reusable model data, like pens / line types / fills.
 */
export interface HatchPattern {
  id: Id;
  name: string;
  families: HatchFamily[];
}

/** Sentinel meaning "inherit appearance from the layer / pen-table default". */
export const BY_LAYER = 'byLayer';

/** Default pen ids seeded into every model (a fine→heavy set). */
export const DEFAULT_PEN_IDS = ['pen-fine', 'pen-medium', 'pen-heavy', 'pen-extra'] as const;
/** Default surface material id seeded into every model. */
export const DEFAULT_MATERIAL_ID = 'mat-default';
/** The built-in solid line type seeded into every model (the "no dash" default). */
export const SOLID_LINE_ID = 'line-solid';

/**
 * A per-entity/per-layer attribute delta a view can apply (appearance tier 3 /
 * P4a). Lives here so `View.overrides` and `resolveAppearance` share one shape.
 */
export interface AttrDelta {
  penId?: Id;
  color?: string;
  weight?: number;
  lineTypeId?: Id;
  hidden?: boolean;
}

/** A view's graphic-override map: per entity, per layer, (+ rules later). */
export interface ViewOverrides {
  byEntity?: Record<Id, AttrDelta>;
  byLayer?: Record<Id, AttrDelta>;
}

/**
 * An element's renovation status: does it exist today, is it coming down, or is
 * it planned? Carried by every placeable kind (solids, walls, terrains, groups,
 * filled regions, open paths, annotations) as an optional `renovation` field —
 * **absent = `'existing'`**, so pre-v29 files load unchanged and the common case
 * costs nothing in the file.
 */
export type RenovationStatus = 'existing' | 'demolition' | 'proposed';

/**
 * How a floor plan draws one revolve, sweep, loft or imported model (v105):
 * 'cut' = through the plan cut like any solid, 'projection' = its whole
 * hidden-line projection, never cut (a tree, a piece of furniture). Absent =
 * follow the plan (cut when the plan cut is on, projected otherwise).
 */
export type PlanDisplay = 'cut' | 'projection';

/**
 * One per-storey plan display rule (v108, Dev Note 54795db2): on the storey
 * `fromLevelId`, or every storey from it to `toLevelId` (either order, by
 * storey id so renames and reorders keep the rule), the element draws as
 * `display`. The first rule whose range holds a plan's storey wins; with
 * none, the element's plain `planDisplay` applies. A rule naming a storey the
 * model no longer has is dropped.
 */
export interface PlanDisplayRule {
  fromLevelId: Id;
  /** Last storey of the range; absent = `fromLevelId` alone. */
  toLevelId?: Id;
  display: PlanDisplay;
}

/** The three statuses in display order (UI dropdowns, filter editors). */
export const RENOVATION_STATUSES: readonly RenovationStatus[] = [
  'existing',
  'demolition',
  'proposed',
];

/** What a renovation filter does with one status: draw as authored, drop, or recolor. */
export type RenovationAction = 'show' | 'hide' | 'override';

/**
 * A named **renovation filter** (Archicad's Renovation Filter): per status,
 * show / hide / override. The *look* of an overridden status is not stored here —
 * it comes from the model-wide {@link SceneModel.renovationStyles} table, so
 * "demolition is red" is defined once and every filter that overrides demolition
 * agrees. Filters are a Resource (like dim styles): seeded set, user-editable,
 * the default undeletable. A `View.renovationFilterId` applies one per view.
 */
export interface RenovationFilter {
  id: Id;
  name: string;
  perStatus: Record<RenovationStatus, RenovationAction>;
}

/**
 * The model-wide override look of one {@link RenovationStatus}, applied only
 * where the active filter says `'override'`. Every field is optional and only
 * fields a renderer honours exist: `color` recolours linework/annotation
 * graphics (2D + export), `lineTypeId` re-dashes linework, `fillColor` tints 2D
 * poché (wall bands, fills, hatch), `materialColor` tints 3D meshes.
 */
export interface RenovationStyle {
  color?: string;
  lineTypeId?: Id;
  fillColor?: string;
  /**
   * Plan fill background for the status, apart from `fillColor` (which then colours only the
   * hatch lines): Archicad's separate fill foreground / background pen overrides. Absent = the
   * background takes `fillColor` too.
   */
  fillBackground?: string;
  materialColor?: string;
}

/**
 * `'elevation'` is the legacy flat projection: since v84 elevations are
 * section views driven by an elevation marker (`SectionLine.marker`), and the
 * load migration converts every `'elevation'` view. It stays in the union so
 * old saves type-check on the way in.
 */
export type ViewKind = 'plan' | 'elevation' | 'section' | '3d';

/** How 3D solid faces are painted (the 3D Styles display setting). */
export type FaceStyle3D = 'by-material' | 'white' | 'transparent' | 'wireframe';

/**
 * A 3D display style (v31): how solids are painted + edged in the 3D preview.
 * Every field is optional — an absent field falls back to the global display
 * prefs at apply time, so a style saved by an older build keeps working as
 * fields are added.
 */
export interface Style3D {
  faceStyle?: FaceStyle3D;
  /** Show crease edges (outlines on dihedral edges sharper than `smoothAngle`). */
  edges?: boolean;
  /** Edge line thickness in screen px. */
  edgeWidth?: number;
  /** Crease threshold (degrees) for edge extraction + normal splitting. */
  smoothAngle?: number;
  /** Sun shadows. */
  shadows?: boolean;
  /** Daylight, exposure and screen effects (v123). Absent = the browser's own. */
  light?: StyleLight3D;
}

/** What lights a realistic 3D view: the daylight sky, or an even studio room. */
export type LightSource3D = 'sky' | 'studio';
/** The operator that compresses scene light into screen colour. */
export type ToneMapping3D = 'aces' | 'agx' | 'neutral';
/** Screen effects: none, ambient occlusion, or occlusion with reflections. */
export type Effects3D = 'off' | 'ao' | 'ao-ssr';

/**
 * The light of a 3D style (v123). Every field is optional; an absent one takes
 * its default (`resolveLight3d`), so a saved view looks the same for everybody
 * who opens the project.
 */
export interface StyleLight3D {
  /** Realistic light. Off or absent draws the plain 3D view. */
  on?: boolean;
  source?: LightSource3D;
  /** The sun stands where it is on the project's site at this moment. */
  when?: ShadowStudyTime;
  /** A fixed sun, used without `when`: degrees clockwise from plan up, and above the horizon. */
  sun?: { azimuth: number; altitude: number };
  /** Cloud amount, 0 (clear) to 1. */
  clouds?: number;
  /** Stops brighter or darker than the automatic exposure. */
  exposure?: number;
  toneMapping?: ToneMapping3D;
  /** Polish every floor and slab top, whatever its material's finish. */
  glossy?: boolean;
  effects?: Effects3D;
  /** Glow around very bright spots, 0 to 1. */
  bloom?: number;
  /** Rooms lit by what their walls and floors pass on, with the camera opening up inside. Off: the sky alone lights them. */
  roomLight?: boolean;
}

/**
 * A named, reusable 3D style preset (v31) — model data, like renovation
 * filters: a View references one by id (`View.style3dId`) and the status-bar
 * picker activates one transiently. Deleting a preset unassigns it everywhere.
 */
export interface Style3DPreset extends Style3D {
  id: Id;
  name: string;
}

/**
 * A saved 2D plan camera: the pan target (model mm) + orthographic zoom. Lets a
 * View restore *what was displayed in the viewport*, not just the level/scale.
 */
export interface ViewCamera {
  x: number;
  y: number;
  zoom: number;
}

/**
 * A saved 3D orbit camera: eye position + orbit target (model mm). Lets a `3d`
 * View restore the exact perspective it was captured from (v43).
 */
export interface ViewCamera3D {
  position: Vec3;
  target: Vec3;
  /** Vertical field of view in degrees (v123). Absent = 45. */
  fov?: number;
  /** Vertical shift of the picture as a share of its height, up positive (v123). Absent = 0. */
  shift?: number;
}

/**
 * The live workspace state written into the save file (v44) so a loaded
 * project reopens exactly where it was left: both cameras, the work-area
 * layout, and the active display context. Every field is optional — an old
 * file (or one saved from a pane-less layout) simply restores less. Stale ids
 * (a deleted level/view/filter) are validated on apply and skipped.
 */
export interface SessionSnapshot {
  /** Live 2D plan camera (pan + zoom). */
  camera?: ViewCamera;
  /** Live 3D orbit camera (eye + target). */
  camera3d?: ViewCamera3D;
  /** Work-area viewport layout (matches @state ViewportLayout). */
  layout?: '2d' | '3d' | 'split-h' | 'split-v';
  /** Split divider positions (plan's share per orientation). */
  splitFraction?: { h: number; v: number };
  /** The storey the plan was on. */
  levelId?: Id;
  /** The active plan view / the view applied to the 3D pane. */
  viewId?: Id;
  view3dId?: Id;
  /** Live shared display state (may diverge from the active view's). */
  hiddenLayers?: Id[];
  renovationFilterId?: Id;
  style3dId?: Id;
  /**
   * The shared working copy's link and its other two fields (S7): the view
   * whose settings the tiles draw through, the layer preset the hidden set
   * came from (null = an own set) and the working scale (null = the browser
   * default). Absent in older files: opening their views sets them.
   */
  settingsViewId?: Id;
  layerPresetId?: Id | null;
  scale?: number | null;
  /**
   * The working canvas's trace (v72; null = none). The model's views carry
   * their own (`View.trace`); 2D drawings have no views, so the trace each
   * one was showing is kept here by Space id (`itemTraces`).
   */
  trace?: SpaceTraceRef | null;
  itemTraces?: Record<Id, SpaceTraceRef>;
  /**
   * The rest of the window arrangement (v45) — with `layout` + `splitFraction`
   * this makes the saved session a complete Viewspace: whether the left
   * Properties panel is shown, and which Resources floating windows are open
   * (keyed by window id; unknown keys from other builds are ignored on apply).
   */
  showSettingsPanel?: boolean;
  resourceWindows?: Record<string, boolean>;
  /**
   * The view tiles (S5): the tile tree, each tile's item and the focus
   * (`layout`, validated on load by `validLayout` in @state/tileLayout), and
   * each tile's own camera. `layout` above keeps the classic name for older
   * readers; a file without tiles restores through it.
   */
  tiles?: {
    layout: unknown;
    cameras?: Record<string, { camera?: ViewCamera; camera3d?: ViewCamera3D }>;
  };
  /**
   * The project item open at save time (S10): its Space id and its own tiles.
   * Every field above stays the MODEL's display context (the file's
   * `activeSpaceId` is always the host), so a reader without this field still
   * opens on the model; with it, the item reopens over that context.
   */
  openItem?: {
    id: Id;
    tiles?: {
      layout: unknown;
      cameras?: Record<string, { camera?: ViewCamera; camera3d?: ViewCamera3D }>;
    };
  };
  /** The Navigator tab showing at save time (S10; 'project' | 'views' | 'sheets' | 'issues'). */
  navTab?: string;
  /**
   * What each creating tool makes next: the tool values (`defaults`, the store's
   * ToolDefaults) and the renovation status of new elements. They belong to the
   * project, whatever was open at save time. Absent in older files, which open
   * on the initial values; validated on load (`toolValuesFromSaved` in @state).
   */
  toolValues?: { defaults?: unknown; renovationStatus?: unknown };
}

/**
 * A drawing **View** (paper-space): a filtered, scaled window onto the model. A
 * `plan` view filters to its `levelId` and renders at `scale` (1:`scale`); an
 * `elevation`/`section` adds a cut plane + direction (generated in Phase 7); a
 * `3d` view is the model preview. `overrides` carries per-view graphic overrides
 * (P4a) that `resolveAppearance` applies on top of entity/layer/pen-table.
 */
export interface View {
  id: Id;
  name: string;
  kind: ViewKind;
  /** The storey a plan view cuts/filters (plans only). */
  levelId?: Id;
  /** Drawing scale denominator (e.g. 100 = 1:100). */
  scale: number;
  /**
   * A plan view's own cut height above its storey (mm). Absent = the storey's
   * (`Level.cutHeight`). Plan regions keep their own cut. Optional and
   * absent-safe, so it rides on the current schema version.
   */
  cutHeight?: number;
  /** Cut plane / camera for section/elevation/3d (Phase 7); plan ignores it. */
  cut?: { origin: Vec3; direction: Vec3 };
  /** Plan-as-cut: also show the level below as a grey underlay (P7-T1). */
  showBelow?: boolean;
  /** Elevation/section projection axis: which in-plane axis is horizontal (P7-T3). */
  elevationAxis?: 'x' | 'y';
  /**
   * Where the elevation's natural-ground line is read (v70, visual finding
   * V13): the CROSS-axis coordinate (model mm) of a vertical plane the
   * terrain is sectioned at — normally the building face the viewer sees, so
   * the drawn ground is the ground AT the building, the line a height limit
   * is measured against. Absent = the whole-site silhouette (max ground per
   * column), the legacy reading.
   */
  groundAt?: number;
  /**
   * The {@link SectionLine} driving this section view (v64). Absent on legacy
   * section/elevation views, which keep the flat `elevationAxis` projection.
   */
  sectionLineId?: Id;
  /** Per-view graphic overrides (appearance tier 3, P4a). */
  overrides?: ViewOverrides;
  /** The Space this view was captured in (informational; {@link View.itemId} says what it shows). */
  spaceId?: Id;
  /**
   * The 2D drawing this view looks at (v115): its content, layers and
   * underlays are that drawing's, its camera, scale and settings its own.
   * Absent = the model. Every view lives in the model's one view list, so a
   * drawing's views sit in folders and on sheets like any other.
   */
  itemId?: Id;
  /** Saved 2D plan camera (pan + zoom) — restored when the view is activated. */
  camera?: ViewCamera;
  /**
   * Saved 3D orbit camera (v43) — captured by "Save current 3D view" and
   * restored when the view is applied to the 3D pane (`setActiveView3d`).
   */
  camera3d?: ViewCamera3D;
  /**
   * How a `3d` view prints on a sheet: `'parallel'` is an axonometric view
   * along the saved camera's line of sight. Absent = perspective, as the 3D
   * pane shows it. Optional and absent-safe, so it rides on the current
   * schema version.
   */
  projection3d?: 'perspective' | 'parallel';
  /** Layers hidden in this view (ids that are OFF); restored on activation. */
  hiddenLayers?: Id[];
  /** Hidden DXF underlay layers per reference (refId → layer names OFF); restored on activation. */
  hiddenDxfLayers?: Record<Id, string[]>;
  /**
   * The {@link RenovationFilter} this view displays through; restored on
   * activation. Absent = no filtering (everything as authored) — like
   * `hiddenLayers`, absent means "none", not "inherit the previous view's".
   */
  renovationFilterId?: Id;
  /**
   * The {@link Style3DPreset} the 3D preview displays through while this view
   * is active (v31); restored on activation like `renovationFilterId`. Absent =
   * the global 3D style (display prefs) — "none", not "inherit the previous".
   */
  style3dId?: Id;
  /**
   * Where the view takes its display settings from (v71, D4 A): `'inherit'`
   * from its folder's view preset, `'preset'` from {@link viewPresetId}, or
   * `'manual'` from its own fields above. Absent = manual, today's reading.
   * Never read directly: `resolveViewSettings` (core/doc/viewSettings.ts) is
   * the one reader of every setting field (DM-72 / K-44 A).
   */
  settingsMode?: ViewSettingsMode;
  /** The chosen {@link ViewPreset} when `settingsMode` is `'preset'` (v71). */
  viewPresetId?: Id;
  /**
   * The {@link LayerPreset} a manual view shows its layers through (v71).
   * Absent (or dangling) = the inline `hiddenLayers` set.
   */
  layerPresetId?: Id;
  /**
   * The drawing traced under this view on screen (v72, Alex 2026-11-08):
   * another Space drawn as a wireframe beneath the plan. Never printed: sheets,
   * SVG and PDF ignore it. Absent = no trace. A 3D view carries none. Read
   * through `resolveViewSettings` only.
   */
  trace?: SpaceTraceRef;
  /**
   * This view's own opening lines convention (v81, optional): absent = the
   * project's (`DocSettings.openingLines`). Like scale, a view preset leaves it
   * to the view. Read through `resolveViewSettings` only.
   */
  openingLines?: OpeningLinesMode;
  /**
   * A roof plan (v87, plan views only): the roofs on the storey and below draw
   * their eaves, verges, ridges, hips, valleys and fall arrows, and the
   * storey's walls draw dashed underneath. Absent = a floor plan. The view's
   * own, like `cutHeight`.
   */
  roofPlan?: boolean;
  /** A roof plan also prints the ridge and eave RLs beside each ridge (v87). */
  roofPlanRl?: boolean;
  /**
   * Terrain contours and spot levels shown on this plan, on screen and in
   * print (v104, plan views only). Absent = off: the canvas shows them only
   * inside an entered terrain, as editing handles. The view's own, like
   * `roofPlan`.
   */
  siteLevels?: boolean;
  /**
   * A shadow diagram (v100, gap G21, plan views only): the plan also draws the
   * ground shadows of every solid at this date and hour, hatched, on screen
   * and in print. Absent = no shadows.
   */
  shadowStudy?: ShadowStudyTime;
  /**
   * A parts plan (v99, plan views only): 'ceiling' is a reflected ceiling plan
   * (the storey's ceilings with their heights), 'footing' a footing plan (the
   * storey's footings with their sizes). Absent = a floor plan. Never set
   * together with `roofPlan`.
   */
  partsPlan?: PartsPlan;
  /**
   * The site's height plane on this section or elevation (v110). Absent =
   * shown, red and dashed, with any breach outlined.
   */
  heightPlane?: HeightPlaneDisplay;
  /**
   * Sections and elevations (v128): what stands behind glass shows through it
   * in lighter lines, the glass itself as a faint tint. Absent = glass draws as
   * a solid pane, as every view made before v128 does; the section and
   * elevation commands turn it on for the views they make. Read through
   * `resolveViewSettings` only.
   */
  seeThroughGlass?: boolean;
}

/** How one section or elevation draws the height plane (v110). */
export interface HeightPlaneDisplay {
  /** false = no height plane and no breach in this view; absent = shown. */
  show?: boolean;
  /** Pen of the plane and its caption (colour and weight); absent = red, 0.35 mm. */
  penId?: Id;
  /** Line type of the plane; absent = a 4 mm dash, 1.5 mm gap. */
  lineTypeId?: Id;
}

/** The parts plans a plan view can be (v99). */
export type PartsPlan = 'ceiling' | 'footing';

/** How a view takes its display settings (v71, D4 A). */
export type ViewSettingsMode = 'inherit' | 'preset' | 'manual';

/**
 * UI: View preset (v71, D4 A / D5 A). Display settings under one name; a view
 * in `'preset'` mode (or inheriting it through its folder) shows through these
 * instead of its own fields. Absent fields mean "none", as on a view, except
 * `scale` and `trace` (v72): absent means each view keeps its own (UI-3); a
 * preset trace with `enabled: false` switches the trace off for its views.
 */
export interface ViewPreset {
  id: Id;
  name: string;
  settings: {
    layerPresetId?: Id;
    hiddenLayers?: Id[];
    renovationFilterId?: Id;
    style3dId?: Id;
    scale?: number;
    trace?: SpaceTraceRef;
  };
}

/**
 * UI: a folder in the Views tab (v71). A view sits in at most one folder
 * (`items`, ordered). An Inherit view takes the nearest `viewPresetId` up the
 * `parentId` chain; a subfolder with its own preset starts a new branch.
 */
export interface ViewFolder {
  id: Id;
  name: string;
  parentId?: Id;
  order: number;
  items: Id[];
  viewPresetId?: Id;
  /**
   * How the Navigator orders the folder's views (S4): by name, or by source
   * then name. Absent = as placed (`items` order). Display only.
   */
  sort?: 'name' | 'source';
}

/**
 * A layer's state in a {@link LayerPreset} (D4 A). `'grey'` is stored but drawn
 * as visible until grey rendering lands.
 */
export type LayerState = 'visible' | 'grey' | 'hidden';

/**
 * UI: Layer preset (v71, D4 A, DM-20). A named set of layer states plus the
 * declared state for every layer it does not name (including layers created
 * later). Layers keep their lock (follow-up 1, 2026-10-30): a preset may lock
 * layers too, and `otherLayersLocked` locks every layer it does not name.
 */
export interface LayerPreset {
  id: Id;
  name: string;
  states: Record<Id, LayerState>;
  otherLayers: LayerState;
  locked?: Id[];
  otherLayersLocked?: boolean;
}

/**
 * A **section line** (v64): a vertical cut plane through the model, drawn in
 * plan as two points plus a viewing side. It is the model-space *marker* that
 * drives a `View` of kind `'section'` (`viewId`) — the drawing derives from
 * the line, so moving the line re-cuts the section. The cut plane contains the
 * segment `a→b` and is vertical (world Z); the viewer stands on the opposite
 * side and looks along the normal `rot90(b−a)·side`.
 */
export interface SectionLine {
  id: Id;
  /** Marker name (default "S-01", "S-02", …) — also the section view's name. */
  name: string;
  /** Plan endpoints of the cut line (model mm, world frame). */
  a: Vec2;
  b: Vec2;
  /** Viewing side: the normal is `rot90(b−a)` for +1, its negation for −1. */
  side: 1 | -1;
  /** Far clip distance along the normal (mm); absent = infinite depth. */
  depth?: number;
  /** The section `View` this line drives (kind 'section', `sectionLineId` back-ref). */
  viewId: Id;
  /** Optional organizational layer; hiding that layer hides the marker in plan. */
  layerId?: Id;
  /** Renovation status of the marker (absent = 'existing'); a filter that hides the status hides the marker. */
  renovation?: RenovationStatus;
  /**
   * What the marker is (v84, decision D3): absent = a section. `'elevation'`
   * looks at the building with no cut and draws the ground line; `'interior'`
   * looks at one wall of a room. Both crop the drawing to the segment `a→b`
   * and draw an elevation marker in plan instead of the section flags.
   */
  marker?: SectionMarkerKind;
  /**
   * Where an elevation reads its ground line (v84): the distance (mm) along
   * the viewing normal from the line, normally to the building face. Absent =
   * at the line itself.
   */
  groundAt?: number;
  /**
   * What the drawing does below the ground with what stands beyond, where a terrain gives it a ground line: `'hidden'`
   * ends it there (view/underGround.ts, view/elevationEarth.ts). Absent = it shows (cellars, footings), as in every
   * section and elevation made before the setting; a new one hides it. Optional and absent-safe, so it rides on the current schema version.
   */
  belowGround?: 'hidden';
  /** An interior elevation's vertical crop (v84): world Z range (mm), low to high. */
  vCrop?: [number, number];
  /** The storey an interior elevation marker belongs to (v84): its plan shows the marker. */
  levelId?: Id;
}

/** The marker kinds of a {@link SectionLine} other than a plain section (v84). */
export type SectionMarkerKind = 'elevation' | 'interior';

/** ISO paper sizes (landscape), in mm. */
export type PaperSize = 'A0' | 'A1' | 'A2' | 'A3' | 'A4';

export const PAPER_SIZES_MM: Record<PaperSize, { width: number; height: number }> = {
  A0: { width: 1189, height: 841 },
  A1: { width: 841, height: 594 },
  A2: { width: 594, height: 420 },
  A3: { width: 420, height: 297 },
  A4: { width: 297, height: 210 },
};

/**
 * A placed view on a sheet: which `View`, and where on the page (`sheetRect`,
 * in paper-mm with origin at the bottom-left of the sheet).
 */
export interface Viewport {
  id: Id;
  viewId: Id;
  sheetRect: { x: number; y: number; w: number; h: number };
  /**
   * Optional drawing crop, in **model** coordinates (the {@link ReferenceClip}
   * shape) so it tracks the model through view-scale changes: only content
   * inside `outer` and outside every hole renders, intersected with the frame.
   */
  clip?: { outer: Vec2[]; holes: Vec2[][] };
  /**
   * The drawing's stored number (v71, R-06 / DM-32), so deleting one drawing
   * never renumbers the others. The v71 migration writes today's insertion
   * position; absent (never on a migrated file) falls back to that position.
   */
  number?: string;
  /** Title printed with the drawing (v71); absent = the view's name. */
  title?: string;
  /** Hide the drawing's title (v71). */
  titleHidden?: boolean;
  /**
   * A whole 2D drawing placed on the sheet (v71, K-07 / follow-up 1 B): the
   * project item (today a 2D Space) whose content this drawing prints, in its
   * own model coordinates. Set only on such drawings; `viewId` is then empty.
   */
  itemId?: Id;
  /**
   * A 2D drawing's scale denominator (100 = 1:100); absent = 100. Ignored while lined up.
   * On a schedule drawing it sizes the table: absent = 1, its natural size; 0.5 prints it twice as large.
   */
  scale?: number;
  /**
   * A 2D drawing lined up with a plan drawing on the same sheet (follow-up
   * 1 B): it prints at that drawing's scale and places every shared
   * coordinate where the plan drawing places it, so the survey sits exactly
   * under the building. Moving either drawing moves the stack.
   */
  alignWith?: Id;
  /**
   * A schedule placed on the sheet (v111): the {@link ProjectSchedule} this
   * drawing prints as a table at 1:1 on paper. Set only on such drawings;
   * `viewId` is then empty and `sheetRect` takes the table's size.
   */
  scheduleId?: Id;
  /**
   * Draw a scale bar with the drawing (v91, gap G20): on screen, in SVG and in
   * PDF, sized to the drawing's scale. Absent = shown on plan drawings only.
   */
  scaleBar?: boolean;
  /** Draw a north point with the drawing (v91, gap G20), at the project's true north. Absent = shown on plan drawings only. */
  northPoint?: boolean;
  /**
   * The point of the drawing at the middle of its frame (v129), in the
   * drawing's own mm: model XY on a plan, `(h, v)` on a section or elevation
   * (across the view from the line's start, and world height). Set when the
   * drawing is placed, so the drawing stays put on the paper while the model
   * grows. Absent = the older rule, its content's lower left corner at the
   * frame's lower left corner, until the next edit stores it
   * (layout/drawingPlacement.ts). A 3D view uses none: its camera aims it.
   */
  center?: Vec2;
  /**
   * A 3D view printed as a picture instead of as lines (v129). The frame shows
   * the picture `id` of `SceneModel.pictures`, centred and filling the frame
   * (never stretched); without one it prints an empty frame until "Update
   * picture" takes it. Absent = lines.
   */
  picture?: { id?: Id };
}

/**
 * The rendered 3D view a drawing on a sheet prints (v129), taken once at print
 * resolution, so the screen, the PDF and the SVG show the same picture on
 * every machine. Shared by the drawings that name it and dropped with the last.
 */
export interface SheetPicture {
  id: Id;
  /** The compressed picture (JPEG). */
  image: EmbeddedImage;
  /** What it was taken of: a hash of the view and the model then (doc/pictures.ts). */
  of: string;
}

/**
 * UI: Sheet group (v71, DM-29). A numbering scope: a sheet in the group gets
 * `numberPrefix` + its sequence. `numbering` absent = follows the book order.
 */
export interface SheetGroup {
  id: Id;
  name: string;
  parentId?: Id;
  order: number;
  numberPrefix?: string;
  numbering?: {
    mode: 'book' | 'own';
    start: number;
    step: number;
    /** Zero padding, e.g. 3 for DA-010. */
    digits?: number;
  };
  /** Group-scope text field values (v71, DM-33): its sheets inherit them unless they set their own. */
  fields?: Record<string, string>;
}

/** One entry of an {@link IssueDocument}: a whole sheet group (linked) or one sheet. */
export type IssueEntry = { kind: 'group'; groupId: Id } | { kind: 'sheet'; sheetId: Id };

/** UI: Issue document (v71). One output file, or one family of split files. */
export interface IssueDocument {
  id: Id;
  name: string;
  entries: IssueEntry[];
  format: 'pdf' | 'svg';
  /** Text-field expression for the file name (its length counts the extension). */
  fileNameTemplate: string;
  split: 'one-file' | 'per-group' | 'per-sheet';
}

/**
 * UI: Issue set (v71, D8 B). A reusable recipe for a submission. The issued
 * records themselves live outside the save, in the add-only issue ledger
 * (OQ-27, follow-up 2); nothing issued is copied into the model.
 */
export interface IssueSet {
  id: Id;
  name: string;
  documents: IssueDocument[];
  purposeDefault?: string;
}

/** Project-wide documentation settings (v71). */
export interface DocSettings {
  revisionScheme: 'letter' | 'number';
  /** The sheet template new sheets adopt; absent = the first one (today's rule). */
  defaultTemplateId?: Id;
  /**
   * How operable doors and windows are marked in 3D, elevations and sections
   * (v81, Alex 2026-11-21): absent = {@link DEFAULT_OPENING_LINES}. A view may
   * override it (`View.openingLines`). Optional, so it rides on v81.
   */
  openingLines?: OpeningLinesMode;
  /**
   * True north (v91, gap G20): the angle in degrees, clockwise, from the plan's
   * up direction (+Y) to true north. Absent = 0 (plan north is true north).
   * The north point on sheets draws it; the shadow study will read it too.
   */
  trueNorth?: number;
  /**
   * Project datum (v94): the AHD height of model z = 0, in mm. Every RL the
   * project shows (storey datums, level markers, spot levels, level
   * dimensions) is the model height plus this offset. Absent = 0.
   */
  datumOffset?: number;
  /**
   * The site's location for the sun (v100, gap G21): latitude and longitude in
   * degrees (+N, +E) and the local standard time's offset from UTC in hours.
   * Absent = Sydney ({@link DEFAULT_SITE_LOCATION}).
   */
  site?: SiteLocation;
  /**
   * How a storey datum is labelled in sections and elevations (v110).
   * Absent = 'name-rl'.
   */
  datumLabel?: DatumLabelFormat;
}

/**
 * A storey datum label (v110): 'name-rl' = "FIRST FLOOR RL 13.000",
 * 'rl-name' = "RL 13,000 / FIRST FLOOR" (whole millimetres).
 */
export type DatumLabelFormat = 'name-rl' | 'rl-name';

/** The datum label formats, in the order a picker lists them. */
export const DATUM_LABEL_FORMATS: readonly DatumLabelFormat[] = ['name-rl', 'rl-name'];

/** Where the site is on the earth (v100): what the sun position needs. */
export interface SiteLocation {
  lat: number;
  lon: number;
  tzOffset: number;
}

/** The site location a project starts with: Sydney, AEST. */
export const DEFAULT_SITE_LOCATION: SiteLocation = { lat: -33.8688, lon: 151.2093, tzOffset: 10 };

/**
 * A plan view that draws the ground shadows at one moment (v100, gap G21):
 * the calendar date and the local clock hour (decimal, 9 = 9 am).
 */
export interface ShadowStudyTime {
  date: { year: number; month: number; day: number };
  hour: number;
}

/**
 * Opening lines (v81): the two lines drawn on an operable leaf or sash face.
 * 'converge' meets at the middle of the hinge side, 'diverge' (Archicad's
 * "inverse") meets at the middle of the opening side; 'off' draws none.
 * Sliders draw an arrow the way they open in both conventions.
 */
export type OpeningLinesMode = 'off' | 'converge' | 'diverge';

/** The opening lines convention when the project names none. */
export const DEFAULT_OPENING_LINES: OpeningLinesMode = 'converge';

/** The opening lines modes, in the order a picker lists them. */
export const OPENING_LINES_MODES: readonly OpeningLinesMode[] = ['off', 'converge', 'diverge'];

/** What a picker calls each opening lines mode. */
export const OPENING_LINES_LABELS: Readonly<Record<OpeningLinesMode, string>> = {
  off: 'Off',
  converge: 'Converge at hinge',
  diverge: 'Diverge from hinge',
};

/** True for a stored opening lines mode. */
export const isOpeningLinesMode = (x: unknown): x is OpeningLinesMode => (OPENING_LINES_MODES as readonly unknown[]).includes(x);

/** Title-block metadata shown in the sheet's title strip. */
export interface TitleBlock {
  project?: string;
  address?: string;
  drawingNo?: string;
  revision?: string;
  date?: string;
  /** Who drew the sheet. Optional and absent-safe, like the source: both ride on the current schema version. */
  drawnBy?: string;
  /** What the sheet was drawn from: a survey, an older set. */
  source?: string;
}

/** A paper **Sheet**: a page (size) holding placed viewports + a title block. */
export interface Sheet {
  id: Id;
  name: string;
  size: PaperSize;
  viewports: Record<Id, Viewport>;
  titleBlock?: TitleBlock;
  /**
   * The master-layout Space this sheet renders through ({@link SpaceMaster}).
   * When set, the master's 2D content draws 1:1 under the sheet's drawings and
   * the effective page size is the master's; `size` + `titleBlock` remain the
   * master-less (legacy) path. Dangling ids (master deleted) fall back to legacy.
   */
  masterId?: Id;
  /**
   * The sheet's stored number (v71, R-06 / DM-30): printed in place of the old
   * key position. The v71 migration writes today's position; absent (never on
   * a migrated file) falls back to the book position.
   */
  number?: string;
  /** The {@link SheetGroup} this sheet sits in (v71); absent = ungrouped. */
  groupId?: Id;
  /**
   * Sheet-scope text field values (v71, DM-33), keyed by token name: the
   * fields its template exposes (status, drawn, checked). Built-in tokens
   * such as Sheet Number never live here (one source each).
   */
  fields?: Record<string, string>;
  /** The 0.4 mm page edge (v110): absent or true = printed, false = none. */
  pageBorder?: boolean;
  /**
   * The plain title strip of a sheet without a template: `'margin'` stands it inside the margin a printer keeps free,
   * with the sheet's own revision and date, and every new sheet has it. Absent = in the corner of the paper, as on
   * every sheet made before. Optional and absent-safe, so it rides on the current schema version.
   */
  titleStrip?: 'margin';
}

/**
 * An **associative** anchor for an annotation: an edge endpoint, so the
 * annotation re-measures when that geometry moves (the parametric ethos). A
 * shared vertex is referenced through any edge that meets it.
 */
/**
 * A dimension endpoint. Usually an **associative** edge endpoint (`edgeId` +
 * `end`), so the dimension re-measures when that vertex moves. Falls back to a
 * **free point** (`point`) when the user dimensions somewhere with no nearby
 * corner — the basic, always-works case.
 */
export interface AnchorRef {
  edgeId?: Id;
  end?: 'start' | 'end';
  point?: Vec2;
}

/**
 * A linear/aligned dimension between two associative anchors. `value` is never
 * stored — it is derived from the live anchor points (`core/annotation/
 * measure.ts`), so moving a referenced vertex updates the dimension. `offset`
 * slides the dimension line clear of the geometry (display-only).
 */
export interface DimensionAnno {
  id: Id;
  kind: 'dimension';
  dimType: 'linear' | 'aligned' | 'radius';
  a: AnchorRef;
  b: AnchorRef;
  offset?: number; // perpendicular offset of the dimension line (mm)
  /**
   * Dimension-line direction (radians): set = a **rotated** dimension measuring
   * the projection of a→b onto this direction (witness lines run perpendicular
   * to it), for when the wanted length is not the straight a→b distance. Absent
   * = aligned along a→b. Set via the palette's "Align parallel/perpendicular
   * to…" actions (pick a reference edge).
   */
  direction?: number;
  styleId?: Id; // a DimStyle resource (absent = default style)
  textStyleId?: Id; // per-dimension number style; absent = the dim style's (else built-in)
  /** Optional organizational layer; hiding that layer hides the dimension. */
  layerId?: Id;
  viewId?: Id; // bound to a view (else shown in model space)
  /**
   * The section or elevation view this dimension is drawn in (v86). Set: the
   * anchors are free points in that view's drawing plane (h along the view,
   * v = height), and the dimension shows and prints only in that view. Absent
   * = a plan dimension in model coordinates.
   */
  hostViewId?: Id;
  /** Renovation status (absent = 'existing') — a demo wall's dimensions go with it. */
  renovation?: RenovationStatus;
  /** Paint a background behind the number that hides what lies under it (v106). Absent = off. */
  textBackground?: boolean;
  /** Place among the plan's annotation elements (v106), as {@link Profile.drawOrder}. */
  drawOrder?: number;
}

/** A free text note placed in the plan (or on a view). */
export interface TextAnno {
  id: Id;
  kind: 'text';
  position: Vec2;
  text: string;
  rotation?: number; // glyph rotation about the anchor (radians, CCW); absent = 0 (upright)
  height?: number; // per-instance text height (mm); else from the style
  styleId?: Id; // a TextStyle resource (absent = default style)
  // What the note's on-screen size is anchored to (it never scales with zoom).
  // `model` (default) is a constant size at the nominal plot scale, so it reads
  // the same whatever drawing scale the plan is set to; `paper` is sized by the
  // plan's drawing scale, so it tracks the scale like a paper-space annotation.
  space?: 'model' | 'paper';
  viewId?: Id;
  /**
   * The section or elevation view this note is placed in (v86): `position` is
   * then a point in that view's drawing plane (h, v) and the note shows and
   * prints only there (storey fields are ignored). Absent = a plan note.
   */
  hostViewId?: Id;
  /**
   * Storey visibility, the same {@link LevelVisible} shape as other placeables:
   * home `levelId` + optional relative `levelSpan` reach, or `allLevels`. New
   * notes are pinned to the storey they were placed on; a **legacy** note with
   * none of the three fields keeps the old behaviour and shows on every storey
   * (see `isTextOnLevel` in core/model.ts).
   */
  levelId?: Id;
  levelSpan?: LevelSpan;
  allLevels?: boolean;
  /** Renovation status (absent = 'existing'); see {@link RenovationStatus}. */
  renovation?: RenovationStatus;
  /** Optional organizational layer; hiding it hides the note (as a dimension's does). */
  layerId?: Id;
  /** Leader lines from the note to the points it calls out (v97). Absent = none. */
  leaders?: Leader[];
  /**
   * Paint a background behind the note that hides the fills, hatches and lines
   * under it (v106): the canvas colour on screen, paper white in print. Absent = off.
   */
  background?: boolean;
  /** Margin of the background around the text in paper mm (v106). Absent = 0.8. */
  backgroundPadding?: number;
  /** Place among the plan's annotation elements (v106), as {@link Profile.drawOrder}. */
  drawOrder?: number;
  /**
   * Styled text (Dev Note c99c9f83): the note's words in runs, each with its own
   * text style and B / I / U / colour on top. Absent = one style for the whole
   * note (`styleId`). When set, `text` is kept equal to the runs' text joined, so
   * search, schedules and older builds still read the words.
   */
  runs?: TextRun[];
  /**
   * Text box outline (v112, Dev Note 6097d693): a closed {@link Profile} of real
   * plan {@link Edge}s, as a {@link FilledRegion.outerProfileId}, so its corners
   * and edges edit with the vertex and edge palettes. The words wrap inside it;
   * overflow continues below at the width of its lowest row. Plan notes only: a
   * hosted or view-bound note carries no box. Absent = a free note.
   */
  boxProfileId?: Id;
  /** Draw and print the box outline (v112). Absent = off: the outline shows only while the note or a part of it is selected. */
  frame?: boolean;
}

/**
 * A run of styled text inside a note: its words (may hold line breaks) and how
 * they differ from the note's own style. Every field but `text` is optional;
 * absent = as the note.
 */
export interface TextRun {
  text: string;
  /** A text style for these words (font, height, colour, weight); absent = the note's style. */
  styleId?: Id;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Colour over the style's; absent = the style's colour. */
  color?: string;
}

/** The mark at a leader's far end (v97). */
export type LeaderEnd = 'arrow' | 'dot' | 'none';

/**
 * A leader line (v97): from the side of its note through `points` in order;
 * the last point is the one it calls out. Points are in the note's frame
 * (plan mm, or (h, v) in a section or elevation view).
 */
export interface Leader {
  points: Vec2[];
  /** Absent = 'arrow'. */
  end?: LeaderEnd;
}

/** One entry of the project keynote list (v97): a code and its text. */
export interface Keynote {
  id: Id;
  code: string;
  text: string;
}

/** The fields the kit annotations of v97 share: storey, view host, layer, status, leaders. */
interface KitAnnoBase {
  id: Id;
  position: Vec2;
  /** Plan storey (absent = every storey). Ignored on a hosted annotation. */
  levelId?: Id;
  /** The section or elevation view the annotation is drawn in (as {@link TextAnno.hostViewId}). */
  hostViewId?: Id;
  viewId?: Id;
  layerId?: Id;
  renovation?: RenovationStatus;
}

/** A keynote tag (v97): the code of a project {@link Keynote}, boxed, with optional leaders. */
export interface KeynoteAnno extends KitAnnoBase {
  kind: 'keynote';
  keynoteId: Id;
  leaders?: Leader[];
}

/** What a legend row shows (v97): a fill, a hatch pattern or a line type. */
export interface LegendEntry {
  kind: 'fill' | 'hatch' | 'lineType';
  /** A fill id, a hatch pattern key (built-in or custom id) or a line type id. */
  ref: string;
  /** Row label; absent = the resource's name. */
  label?: string;
}

/** A legend table (v97): a swatch and a label per row. */
export interface LegendAnno extends KitAnnoBase {
  kind: 'legend';
  title?: string;
  /** Rows picked by the user; absent = the fills and line types used on the legend's storey. */
  entries?: LegendEntry[];
}

/**
 * A revision cloud (v97): a closed outline drawn as a chain of arcs, with a
 * revision tag. `position` is the tag point.
 */
export interface RevisionCloudAnno extends KitAnnoBase {
  kind: 'revisionCloud';
  /** Closed outline (implicit close), at least three points. */
  points: Vec2[];
  /** The revision code the tag shows ("B"); matches a revision of the issue register when it went out. */
  revision: string;
}

/** The element kinds a tag can name (v97). */
export type TagTargetKind = 'wall' | 'opening' | 'room' | 'roof' | 'stair' | 'structural';

export interface TagTarget {
  kind: TagTargetKind;
  id: Id;
}

/** A tag on any element (v97): its text comes from the per-kind template in `SceneModel.tagTemplates`. */
export interface ElementTagAnno extends KitAnnoBase {
  kind: 'elementTag';
  target: TagTarget;
  leaders?: Leader[];
}

/** A built-in text font (core/text/fonts.ts): the PDF base-14 Helvetica, Times and Courier. */
export type TextFont = 'sans' | 'serif' | 'mono';

/**
 * A reusable **text style** (Options ▸ Text Styles): the graphic attributes a
 * text annotation draws with — font, height (mm), colour, weight. Referenced by id
 * from {@link TextAnno.styleId}; absent = the seeded default.
 */
export interface TextStyle {
  id: Id;
  name: string;
  /** Absent = Sans. */
  font?: TextFont;
  height: number; // text height in model mm
  color: string;
  bold?: boolean;
  italic?: boolean;
}

/**
 * A reusable **dimension style** (Options ▸ Dimension Styles): the graphic
 * attributes a dimension draws with — the main line and the witness (leader)
 * lines' stroke width + line type, and the architectural end-tick's stroke
 * width, angle and size. Widths/sizes are **screen px** (dimension graphics are
 * zoom-stable, like the built-in look they parameterise); line types reference
 * `SceneModel.lineTypes`, absent = solid. `textStyleId` styles the number
 * (height + colour from Text Styles); absent = the built-in constant-size
 * number. Referenced by id from {@link DimensionAnno.styleId}; absent = the
 * seeded default.
 */
export interface DimStyle {
  id: Id;
  name: string;
  lineWidth: number; // main dimension line stroke (screen px) — used when no linePenId
  lineTypeId?: Id; // main line dash (absent = solid)
  /** Main line pen: its plotted weight (+ colour) drives the stroke, WYSIWYG like edges; absent = fixed `lineWidth` px. */
  linePenId?: Id;
  witnessWidth: number; // witness/leader line stroke (screen px) — used when no witnessPenId
  witnessTypeId?: Id; // witness line dash (absent = solid)
  /** Witness/leader line pen; absent = fixed `witnessWidth` px. */
  witnessPenId?: Id;
  tickWidth: number; // end-tick stroke (screen px) — used when no tickPenId
  tickAngle: number; // end-tick angle from the dimension line (degrees)
  tickLength: number; // end-tick half-length (screen px)
  /** End-tick pen; absent = fixed `tickWidth` px. */
  tickPenId?: Id;
  textStyleId?: Id; // number's TextStyle (absent = built-in constant-size number)
  /** How the number reads (v110): absent = 'm'. */
  numberFormat?: DimNumberFormat;
  /** Gap from the dimension line to the number's baseline, paper mm (v110); absent = 0.8 of the text height. */
  textGap?: number;
}

/**
 * A dimension number (v110): 'm' = metres to two places from 1 m ("9.26 m"),
 * whole millimetres below ("950 mm"); 'mm' = whole millimetres with a
 * thousands separator ("9,264").
 */
export type DimNumberFormat = 'm' | 'mm';

/** The dimension number formats, in the order a picker lists them. */
export const DIM_NUMBER_FORMATS: readonly DimNumberFormat[] = ['m', 'mm'];

/** Pen + line type of one stair plan stroke. Absent pen = pen-table default; absent line type = solid. */
export interface StairLine {
  penId?: Id;
  lineTypeId?: Id;
}

/** A stair plan stroke that can be switched off. */
export interface StairPartLine extends StairLine {
  visible: boolean;
}

/** How a stair draws on one storey. */
export interface StairStoreyDisplay {
  /** On: lower + upper + the break stroke. Off: `whole` only. */
  breakLine: boolean;
  /** The whole flight: break off, or the cut misses the flight. */
  whole: StairLine;
  /** Foot side of the break (UI: "Below break"). */
  lower: StairPartLine;
  /** Top side of the break (UI: "Above break"). */
  upper: StairPartLine;
}

export type StairArrowHead = 'none' | 'open' | 'closed' | 'filled';
export type StairArrowStart = 'none' | 'circle' | 'tick';

/** The walking line of a stair plan. The line type dashes the shaft only; head and start mark are solid. */
export interface StairArrowStyle extends StairLine {
  /** Walking line, head and start mark together. */
  visible: boolean;
  head: StairArrowHead;
  /** Head length in PAPER mm (x plan scale = model mm), 1..10. */
  headSize: number;
  start: StairArrowStart;
}

/**
 * A reusable stair plan style (Resources > Stair Styles). It names plan ROLES
 * (whole, lower, upper, break, arrow), never builder parts, so every stair
 * builder draws through it. Referenced by id from {@link Stair.styleId};
 * absent or dangling = the seeded default.
 */
export interface StairStyle {
  id: Id;
  name: string;
  /** Display on the stair's own storey. */
  home: StairStoreyDisplay;
  /** Draw on the arrival storey too. */
  showAbove: boolean;
  /** Display on the arrival storey (read only while `showAbove` is on). */
  above: StairStoreyDisplay;
  /** The break line, the same on both storeys. */
  breakStroke: StairLine;
  arrow: StairArrowStyle;
}

/** The storey a stair is drawn on, seen from the stair: its own, or the one it arrives at. */
export type StairStoreyRole = 'home' | 'above';

/** A room/area label that derives its m² from a solid's face and updates on reshape. */
export interface AreaAnno {
  id: Id;
  kind: 'area';
  extrusionId: Id;
  position?: Vec2; // label anchor; default = the face centroid
  name?: string; // optional room name shown above the area
  viewId?: Id;
  /** Renovation status (absent = 'existing'); see {@link RenovationStatus}. */
  renovation?: RenovationStatus;
}

/** A tag whose text auto-fills from the tagged solid's parameters (thickness/level/area). */
export interface TagAnno {
  id: Id;
  kind: 'tag';
  extrusionId: Id;
  position: Vec2;
  field: 'level' | 'height' | 'area';
  viewId?: Id;
  /** Renovation status (absent = 'existing'); see {@link RenovationStatus}. */
  renovation?: RenovationStatus;
}

/**
 * The live tables a schedule annotation can show ('rooms' since v85,
 * 'roofCatchment' and 'cutFill' since v88, 'wallTypes' since v96, 'keynotes'
 * since v97; 'finishes', 'drawings', 'planting' and 'materials' since v103).
 */
export type ScheduleTable =
  | 'area'
  | 'openings'
  | 'rooms'
  | 'roofCatchment'
  | 'cutFill'
  | 'wallTypes'
  | 'keynotes'
  | 'finishes'
  | 'drawings'
  | 'planting'
  | 'materials';

/** Every schedule table, in the order a picker lists them. */
export const SCHEDULE_TABLES: readonly ScheduleTable[] = [
  'area',
  'openings',
  'rooms',
  'finishes',
  'drawings',
  'planting',
  'materials',
  'wallTypes',
  'keynotes',
  'roofCatchment',
  'cutFill',
];

/**
 * A schedule table placed on a sheet/plan (P9-T2): its rows are computed **live**
 * from the model (`core/schedule/area.ts`), so a changed wall updates the GFA.
 */
export interface ScheduleAnno {
  id: Id;
  kind: 'schedule';
  position: Vec2;
  title?: string;
  viewId?: Id;
  /** Which live table this annotation renders (v66; absent = 'area'; 'rooms' v85; site tables v88; 'wallTypes' v96). */
  table?: ScheduleTable;
  /**
   * The columns this schedule shows, by column key, in table order (v103;
   * `core/schedule/docTables.ts`). Absent = the table's default columns.
   * Only the openings, finishes, drawings, planting and materials tables read it.
   */
  columns?: string[];
  /** Renovation status (absent = 'existing'); see {@link RenovationStatus}. */
  renovation?: RenovationStatus;
}

/**
 * A schedule as a project item (v111, Dev Note 2726109b): a live table with
 * its own spreadsheet view, listed in the Project map and placed on sheets.
 * Its rows are never stored; `core/schedule/project.ts` builds them on read.
 */
export interface ProjectSchedule {
  id: Id;
  name: string;
  /**
   * What it lists (v114): the elements or records, the conditions they meet,
   * the columns, sort and grouping. Definition and report may both be set;
   * report wins, the definition is kept for switching back.
   */
  definition?: ScheduleDefinition;
  /**
   * A calculated report (v114: the area, roof catchment and cut and fill
   * tables, which sum the model rather than list it). While set it is what
   * the schedule shows. A v111 schedule of any other table loads as a definition.
   */
  report?: ScheduleReport;
}

/** The calculated reports a schedule can show in place of a definition (v114). */
export type ScheduleReport = 'area' | 'roofCatchment' | 'cutFill';

export const SCHEDULE_REPORTS: readonly ScheduleReport[] = ['area', 'roofCatchment', 'cutFill'];

/** What a built schedule lists, one row per element or record (v114). */
export type ScheduleSource =
  | 'wall'
  | 'opening'
  | 'room'
  | 'slab'
  | 'roof'
  | 'column'
  | 'beam'
  | 'stair'
  | 'railing'
  | 'plant'
  | 'plantingArea'
  | 'lamp'
  | 'surface'
  | 'wallType'
  | 'material'
  | 'sheet'
  | 'keynote';

/** Every source, in the order a picker lists them and rows of several sources follow. */
export const SCHEDULE_SOURCES: readonly ScheduleSource[] = [
  'wall',
  'opening',
  'room',
  'slab',
  'roof',
  'column',
  'beam',
  'stair',
  'railing',
  'plant',
  'plantingArea',
  'lamp',
  'surface',
  'wallType',
  'material',
  'sheet',
  'keynote',
];

/** How a condition compares a field with its value (v114). */
export type ScheduleOp =
  | 'is'
  | 'isNot'
  | 'contains'
  | 'notContains'
  | 'startsWith'
  | 'lt'
  | 'le'
  | 'gt'
  | 'ge'
  | 'empty'
  | 'notEmpty';

export const SCHEDULE_OPS: readonly ScheduleOp[] = ['is', 'isNot', 'contains', 'notContains', 'startsWith', 'lt', 'le', 'gt', 'ge', 'empty', 'notEmpty'];

/** One condition of a schedule: field, operator, value (as typed, in the field's display units). */
export interface ScheduleCondition {
  field: string;
  op: ScheduleOp;
  value?: string;
}

/** A bracketed set of conditions, combined by `match`. */
export interface ScheduleConditionGroup {
  match: 'all' | 'any';
  conditions: ScheduleCondition[];
}

/** One sort key. */
export interface ScheduleSort {
  field: string;
  desc?: boolean;
}

/**
 * A user-built schedule (v114, Dev Note 2726109b): the sources it lists, the
 * conditions a row meets, the columns in order, the sort, and an optional
 * grouping with subtotals. Fields are keys of `core/schedule/builder.ts`.
 */
export interface ScheduleDefinition {
  sources: ScheduleSource[];
  /** How the top-level conditions combine. */
  match: 'all' | 'any';
  conditions: (ScheduleCondition | ScheduleConditionGroup)[];
  /** Field keys, in column order (never empty). */
  columns: string[];
  sort?: ScheduleSort[];
  /** Rows group by this field, each group under a heading row. */
  groupBy?: string;
  /** A subtotal row closes each group (needs `groupBy`). */
  subtotals?: boolean;
  /** false = rows alike in every shown column become one, counted (absent = one row each). */
  itemize?: boolean;
  /** A total row closes the table. */
  totals?: boolean;
  /** Printed column heading per field key when renamed; absent = the field's label. */
  headings?: Record<string, string>;
}

/**
 * A level marker on a section or elevation (v94, gap G16): a datum head with
 * the RL. `position` is a point in the host view's plane (h, v). With
 * `levelId` the marker follows that storey's elevation (v is ignored);
 * without it, v is the height it reads.
 */
export interface LevelMarkerAnno {
  id: Id;
  kind: 'levelMarker';
  hostViewId: Id;
  position: Vec2;
  levelId?: Id;
  layerId?: Id;
  renovation?: RenovationStatus;
}

/**
 * A spot level on a plan (v94): a cross with the RL of the topmost surface
 * under `position` on its storey (terrain, slab top, roof, stair landing),
 * read live, so the label follows the model. `levelId` is the storey it
 * shows on (absent = every storey).
 */
export interface SpotLevelAnno {
  id: Id;
  kind: 'spotLevel';
  position: Vec2;
  levelId?: Id;
  layerId?: Id;
  renovation?: RenovationStatus;
}

/**
 * A three-point angular dimension on a section or elevation (v94): the angle
 * at `vertex` between the arms through `a` and `b`, drawn as an arc of
 * `radius` mm (absent = 0.6 of the shorter arm).
 */
export interface AngleDimAnno {
  id: Id;
  kind: 'angleDim';
  hostViewId: Id;
  vertex: Vec2;
  a: Vec2;
  b: Vec2;
  radius?: number;
  layerId?: Id;
  renovation?: RenovationStatus;
}

/** One point of a level dimension: a height, or a storey it follows. */
export interface LevelDimPoint {
  v: number;
  levelId?: Id;
}

/**
 * A level dimension on a section or elevation (v94): a vertical chain at
 * `h` with a tick and an RL at each point, lowest first.
 */
export interface LevelDimAnno {
  id: Id;
  kind: 'levelDim';
  hostViewId: Id;
  h: number;
  points: LevelDimPoint[];
  layerId?: Id;
  renovation?: RenovationStatus;
}

/** The level annotations (v94): markers, spot levels, angular and level dimensions. */
export type LevelAnnotation = LevelMarkerAnno | SpotLevelAnno | AngleDimAnno | LevelDimAnno;

/**
 * The site plan marks (v104, gap G38): a driveway gradient arrow, a stormwater
 * pit, a downpipe, a stormwater pipe line and a structural grid line.
 */
export type SiteMarkKind = 'gradient' | 'pit' | 'downpipe' | 'pipe' | 'grid';
export const SITE_MARK_KINDS: readonly SiteMarkKind[] = ['gradient', 'pit', 'downpipe', 'pipe', 'grid'];

/**
 * A site plan mark (v104, gap G38), drawn on plans and printed by both sheet
 * emitters (core/site/siteMarks.ts builds the primitives).
 *
 * - `gradient`: two or more points along a driveway or path. The percentage
 *   is the fall between the first and last point over the path length; the
 *   heights come from `levels`, else from the terrain under each end. The
 *   arrow points downhill.
 * - `pit`: a square stormwater pit at `points[0]`, `size` wide (default 450).
 * - `downpipe`: a downpipe at `points[0]`, `size` diameter (default 90).
 * - `pipe`: a stormwater pipe from `points[0]` (upstream) to the last point,
 *   `size` diameter (default 100) at `grade` percent fall (default 1).
 * - `grid`: a structural grid line from `points[0]` to `points[1]` with a
 *   bubble at each end carrying `label`. Grid lines show on every storey and
 *   in every section and elevation they cross.
 */
export interface SiteMarkAnno {
  id: Id;
  kind: 'siteMark';
  mark: SiteMarkKind;
  /** Plan points (world mm); see the kinds above for how many. */
  points: Vec2[];
  /** A grid line's bubble label ('A', '1'); a pit's name ('SWP1'). */
  label?: string;
  /** Pit width, or downpipe and pipe diameter (mm). */
  size?: number;
  /** Pipe fall in percent. */
  grade?: number;
  /** Gradient: the RL at the first and last point (mm); null or absent = read from the terrain. */
  levels?: [number | null, number | null];
  viewId?: Id;
  /** Home storey (grid lines ignore it); absent = shown on every storey. */
  levelId?: Id;
  /** Renovation status (absent = 'existing'); see {@link RenovationStatus}. */
  renovation?: RenovationStatus;
  /** Optional organizational layer; hiding it hides the mark. */
  layerId?: Id;
}

/** Any persisted annotation (dimensions, text, area labels, tags, schedules, levels, kit kinds, site marks). */
export type Annotation =
  | DimensionAnno
  | TextAnno
  | AreaAnno
  | TagAnno
  | ScheduleAnno
  | LevelAnnotation
  | KeynoteAnno
  | LegendAnno
  | RevisionCloudAnno
  | ElementTagAnno
  | SiteMarkAnno;

/**
 * A Project Information entry: a named field (e.g. "Project Name", "Client")
 * with a value. Entries are referenceable from text annotations as autotext —
 * `{{Project Name}}` resolves to the entry's value (see `resolveAutotext`).
 */
export interface ProjectInfoEntry {
  id: Id;
  name: string;
  value: string;
}

export type SpaceKind = '2d3d' | '2d';

/**
 * A "trace reference": one Space overlaid as a wireframe underlay inside another,
 * so you can trace / coordinate against it (e.g. a survey shown under the model).
 * It points at another Space (never the host itself), renders in a single colour,
 * and can be toggled on/off. The reference is drawn at a **shared origin** (1:1,
 * no placement) so coordinates and snapping line up directly. This is view config,
 * not scene geometry: it lives on the host Space's metadata, keyed off the
 * referenced Space's live model — the referenced Space's own layer visibility
 * (global `hiddenLayerIds`) carries through.
 */
export interface SpaceTraceRef {
  spaceId: Id; // the Space being traced (must differ from the host Space)
  color: string; // single render colour, CSS hex
  enabled: boolean; // on/off toggle
}

/** Default colour for a freshly added trace reference (muted orange). */
export const DEFAULT_TRACE_REF_COLOR = '#e08a3c';

/**
 * Revolve-space settings: marks a Space as a **revolve editor** — an ordinary
 * 2D+3D Space where every drawn Region is interpreted by the 3D pane as a
 * cross-section revolved around the vertical world axis at x = 0 (plan x =
 * radius, plan y = height) instead of an extruded prism. "Place Revolve" copies
 * the sections into `targetSpaceId` as one multi-section upright RevolveSolid.
 * Space metadata serializes verbatim, so this round-trips with no migration.
 */
export interface SpaceRevolve {
  /** Space the placed RevolveSolid is committed into (default: the Space active at creation). */
  targetSpaceId?: Id;
  /** Sweep angle (degrees, 1..360) used for the preview and the placed solid. */
  sweepAngleDeg: number;
}

/**
 * Object-space settings: marks a Space as an **object editor** — an ordinary
 * 2D+3D Space where you compose several primitives (extrusions, placed revolves,
 * filled regions) into one placeable, variable-driven object (e.g. a table: four
 * revolve legs + an extruded top). Unlike a revolve editor its geometry behaves
 * normally (regions extrude, placed revolves lathe); "Place Object" copies every
 * member into `targetSpaceId` as one component instance ({@link Group}) that
 * carries the editor's variables and a {@link ObjectSource} back-reference, so
 * editing the object re-syncs its placements. Space metadata serializes verbatim,
 * so this round-trips with no migration.
 */
export interface SpaceObject {
  /** Space the placed object instance is committed into (default: the Space active at creation). */
  targetSpaceId?: Id;
  /**
   * Hosted as an opening type (v81): the object is a door or window that wall
   * openings reference by this Space id (`WallOpening.typeId`). Its reserved
   * variables Width, Height and WallThickness (mm) are written from each
   * opening, and OpenAngle (deg) per instance. Absent = an ordinary object.
   * 'skylight' (v101): hosted by a roof face instead of a wall.
   */
  host?: ObjectHostKind;
  /**
   * How the hosted type operates (v81; a {@link DoorStyle} for a door, a
   * {@link WindowOperation} for a window), stated by a catalog type. Its
   * snapshots carry it and an assigned door draws its plan symbol from it.
   * Absent = hinged for a door, unstated for a window.
   */
  operation?: OpeningOperation;
  /**
   * The sizes a hosted type is made in (v81, mm, each [min, max]), stated by a
   * catalog type. Its snapshots carry it; an opening outside it shows a
   * warning on its card. Absent = any size.
   */
  range?: OpeningSizeRange;
  /**
   * The catalog definition a hosted type was built from (v81): its id and the
   * revision (a hash of the definition) at build time. The catalog matches a
   * project type by `id`, and offers an update when the catalog's revision
   * differs. Absent = a type the user built.
   */
  catalog?: OpeningCatalogRef;
  /** Schedule data of a hosted type (v103): frame material and glazing. Its snapshots carry it. */
  spec?: OpeningScheduleSpec;
  /**
   * What kind of object the type is (v90): one of {@link OBJECT_CATEGORIES}
   * or a project's own word. Placed objects carry it. Absent = uncategorised
   * (a hosted door or window reads as 'opening').
   */
  category?: ObjectCategory;
  /**
   * The type's own plan symbol (v90), in its local frame (mm). Plans and
   * printed sheets draw it in place of the members' footprints, fills,
   * hatches, plan cut and hidden-line projection. Placed objects carry a copy.
   */
  planSymbol?: ObjectPlanSymbol;
  /**
   * The type stands against a wall (v90): a placed object moved onto a wall
   * face hosts on that wall and follows it. Its local frame has the back on
   * y = 0 and the front toward +Y.
   */
  wallMount?: boolean;
}

/**
 * The object categories the app knows (v90). The list is open: a type may
 * carry any other short word, and pickers group it under that word.
 */
export const OBJECT_CATEGORIES = ['opening', 'fixture', 'furniture', 'fitting', 'landscape', 'structure'] as const;
export type KnownObjectCategory = (typeof OBJECT_CATEGORIES)[number];
export type ObjectCategory = KnownObjectCategory | (string & {});

/**
 * One item of an object type's plan symbol (v90), in the type's local frame
 * (mm). Angles are degrees, counter-clockwise from +X. `fill` paints the
 * closed shape under its outline; `dashed` draws the outline dashed (an
 * element above the cut, such as a wall cabinet).
 */
export type PlanSymbolItem =
  | { kind: 'line'; points: Vec2[]; closed?: boolean; fill?: string; dashed?: boolean }
  | { kind: 'arc'; center: Vec2; radius: number; start: number; end: number; dashed?: boolean }
  | { kind: 'circle'; center: Vec2; radius: number; fill?: string; dashed?: boolean }
  | { kind: 'ellipse'; center: Vec2; rx: number; ry: number; fill?: string; dashed?: boolean };

/** An object type's plan symbol (v90): what plans draw for it. */
export interface ObjectPlanSymbol {
  items: PlanSymbolItem[];
}

/**
 * Where a placed object stands against a wall (v90): on the face to the
 * `side` of the wall's drawing direction, its origin `along` mm from the
 * baseline's start, its back `gap` mm off the face. The commit pipeline
 * re-derives the object's transform from the wall after every edit, so it
 * follows a moved, turned or rethickened wall.
 */
export interface ObjectWallHost {
  wallId: Id;
  side: 'left' | 'right';
  along: number;
  gap?: number;
}

/** Glazing of a door or window (v103), the fields BASIX reads. */
export interface OpeningGlazing {
  /** Glazing description, e.g. "Double clear 6/12/6". */
  type?: string;
  /** Total system U-value (W/m2K). */
  uValue?: number;
  /** Total system solar heat gain coefficient (0..1). */
  shgc?: number;
}

/**
 * The schedule data of an opening type (v103). An opening may override any
 * field (`WallOpening.spec`); a field it leaves out comes from its type.
 */
export interface OpeningScheduleSpec {
  /** Frame material, e.g. "Aluminium, powder coated". */
  frame?: string;
  glazing?: OpeningGlazing;
}

/** Sizes an opening type is made in (mm), each `[min, max]`. */
export interface OpeningSizeRange {
  width?: [number, number];
  height?: [number, number];
}

/** A catalog definition's id and revision, as a type built from it records them. */
export interface OpeningCatalogRef {
  id: string;
  rev: string;
}

/**
 * Master-layout settings: marks a Space as a **master layout** — a 2D-only
 * Space whose canvas IS a paper page at 1:1 (model-mm ≡ paper-mm). The user
 * draws the titleblock there with the ordinary 2D tools (polylines, text with
 * `{{…}}` autotext, filled regions); every {@link Sheet} referencing the master
 * (`Sheet.masterId`) renders this content under its own drawings, resolving
 * autotext per layout ({{Layout Name}}, {{Sheet Size}}, project info…).
 * Space metadata serializes verbatim, so this round-trips with no migration.
 */
export interface SpaceMaster {
  /** Paper size of the page this master lays out (drives the layouts using it). */
  size: PaperSize;
  /**
   * The printable-margin guide, paper mm inset from each page edge. Absent =
   * 10 mm on every side; read it through `masterMargins`, which also tolerates
   * a bad stored value.
   */
  margins?: MasterMargins;
}

/** A sheet template's margin on each side of the page, in paper mm. */
export interface MasterMargins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * A Space is an independent canvas (page/tab): it owns its own SceneModel and
 * undo history, so switching Spaces swaps the entire working set. The Space
 * *metadata* (this record) lives in the store alongside the per-Space models;
 * a Space's content is a full SceneModel like any other.
 */
export interface Space {
  id: Id;
  name: string;
  kind: SpaceKind;
  /**
   * Legacy (before v72): the trace was a Space setting. Moved on load into the
   * view settings (the working canvas, `SessionSnapshot.trace` / `itemTraces`);
   * nothing reads it afterwards.
   */
  traceRef?: SpaceTraceRef;
  /** Present on revolve-editor Spaces (drawn regions revolve instead of extrude). */
  revolve?: SpaceRevolve;
  /** Present on object-editor Spaces (compose primitives into one placeable object). */
  object?: SpaceObject;
  /** Present on master-layout Spaces (a 1:1 paper page holding the titleblock). */
  master?: SpaceMaster;
  /** Present on profile-editor Spaces (a section profile's outline, drawn in 2D). */
  profile?: SpaceProfile;
}

/**
 * A profile editor: a 2D Space holding one section profile's outline as a
 * filled region. Leaving it for the host writes the outline back into the
 * host model's profile. Space metadata, saved verbatim (no model migration).
 */
export interface SpaceProfile {
  /** The Space whose model holds the profile. */
  hostSpaceId: Id;
  /** The profile in that model. */
  profileId: Id;
  /** Fingerprint of the editor outline last seeded from or written to the profile (unchanged since = nothing to write). */
  syncedKey?: string;
}

export type ReferenceKind = 'pdf' | 'dwg' | 'dxf' | 'image';

/**
 * Where a reference underlay is placed in the plan, in model units: an insertion
 * origin plus a uniform scale and a rotation (degrees, CCW). The drawing's own
 * coordinates are transformed by this before rendering, so the user can line an
 * underlay up against the model. `DEFAULT_PLACEMENT` leaves it at the origin,
 * unscaled and unrotated.
 */
export interface ReferencePlacement {
  x: number;
  y: number;
  scale: number;
  rotation: number; // degrees, CCW
}

export const DEFAULT_PLACEMENT: ReferencePlacement = { x: 0, y: 0, scale: 1, rotation: 0 };

/**
 * A crop/mask applied to a reference underlay, in the reference's **local**
 * (drawing) coordinates — so it tracks the drawing through placement edits. Only
 * geometry inside `outer` and outside every hole is rendered; everything else is
 * cropped away. Rings are open loops (>= 3 points, first vertex not repeated),
 * matching how the draw / measure / crop commands store their points.
 */
export interface ReferenceClip {
  outer: Vec2[];
  holes: Vec2[][];
}

/**
 * An embedded raster-image payload for an `image` reference (v63): the
 * compressed file bytes, base64 — embedded in the model (unlike DXF bytes,
 * which live in IndexedDB) so image underlays travel with the save JSON.
 * Re-encoded on import (JPEG when opaque, PNG with alpha) and downscaled to
 * ≤2048px to bound the save payload. `width`/`height` are the stored pixel
 * dimensions; the image's local frame spans [0..width]×[0..height] with y up
 * (pixel row 0 at local y=height), so `placement.scale` is model-mm per pixel.
 */
export interface EmbeddedImage {
  /** 'image/png' | 'image/jpeg'. */
  mime: string;
  /** Base64 of the compressed file bytes. */
  data: string;
  width: number;
  height: number;
}

/**
 * An imported reference document hosted in a (typically 2D-only) Space — a PDF,
 * DWG/DXF drawing, or image used as an underlay to trace or coordinate against.
 * DXF underlays are parsed and drawn in the plan (see `placement`); the file
 * bytes live out-of-band in IndexedDB keyed by this id, not in the model.
 * Image references embed their (re-compressed) pixels in `image` and draw as a
 * placed textured plane. A PDF reference with a `page` (v109) keeps the PDF's
 * bytes out of band like a DXF and draws that page as vector line work through
 * the DXF path; one without a page (older files) and DWG are metadata-only.
 */
export interface Reference {
  id: Id;
  name: string;
  kind: ReferenceKind;
  /** Original file name as picked (e.g. "ground-floor.pdf"). */
  fileName?: string;
  mimeType?: string;
  /** File size in bytes (display only). */
  size?: number;
  /** When the reference was added (epoch ms). */
  addedAt?: number;
  /** Underlay placement in the plan (used by DXF and image references). */
  placement?: ReferencePlacement;
  /** Optional crop/mask (in local coords) limiting what of the underlay renders. */
  clip?: ReferenceClip;
  /**
   * Embedded pixels (kind 'image', v63). A vector 'pdf' reference (v109) carries
   * its page as a picture too, drawn only where its PDF bytes are not on the
   * device (another browser, a cleared site), scaled by `pageSize`.
   */
  image?: EmbeddedImage;
  /** The 1-based page a 'pdf' reference draws as vector line work (v109); absent = not drawn. */
  page?: number;
  /** A vector 'pdf' page's paper size in mm, width and height (v109). */
  pageSize?: [number, number];
  /**
   * The key of the file bytes in the device's reference store (v109, vector
   * 'pdf'): the file's content hash, shared by every page placed from one PDF.
   * Absent = the reference id (DXF).
   */
  bytesKey?: string;
  /** Underlay opacity 0..1 (image references; absent = the 0.9 default). */
  opacity?: number;
}

export type LinkType = 'parallelOffset' | 'rigidOffset';

/** Which side of the reference edge the dependent edge sits on. */
export type OffsetSide = 'left' | 'right';

/**
 * A one-directional relationship: the reference edge controls the dependent
 * edge. The dependent edge stays parallel at `distance` (or the value of the
 * referenced parameter) on the chosen `side`.
 */
export interface ParallelOffsetLink {
  id: Id;
  /**
   * Frozen (incremental scale stage 13, decision 3): the link is kept but not
   * solved. Its dependent stays where it is and its violation is not reported
   * until it is unfrozen. Set and cleared by the Freeze and Unfreeze links
   * commands; absent = live.
   */
  frozen?: boolean;
  type: 'parallelOffset';
  referenceEdgeId: Id;
  dependentEdgeId: Id;
  /** Fixed distance, used when no parameter is assigned. */
  distance?: number;
  /** Optional named parameter; overrides `distance` when present. */
  distanceParameterId?: Id;
  /** Optional instance variable (v47); wins over parameter + fixed distance. */
  distanceVariable?: LinkVariableRef;
  side: OffsetSide;
  /**
   * Display-only: lateral offset (mm, along the edge direction) of the dimension
   * marker from the base midpoints, so it can be dragged clear of the geometry.
   * Does not affect solving.
   */
  dimOffset?: number;
}

/**
 * A one-directional relationship for **non-parallel** edges: the dependent edge
 * keeps **its own orientation** and is offset rigidly so it follows the
 * reference (it "moves as a whole" rather than rotating to stay parallel). The
 * `offset` is the vector from the reference edge's midpoint to the dependent's,
 * captured at creation; on resolve the dependent's support line is repositioned
 * through `refMid + offset` keeping the dependent's direction. An optional
 * parameter scales the offset's magnitude while preserving its direction.
 */
export interface RigidOffsetLink {
  id: Id;
  /**
   * Frozen (incremental scale stage 13, decision 3): the link is kept but not
   * solved. Its dependent stays where it is and its violation is not reported
   * until it is unfrozen. Set and cleared by the Freeze and Unfreeze links
   * commands; absent = live.
   */
  frozen?: boolean;
  type: 'rigidOffset';
  referenceEdgeId: Id;
  dependentEdgeId: Id;
  /** Vector (dependentMid − referenceMid) at creation, in the edges' frame. */
  offset: Vec2;
  /** Optional named parameter; scales `offset`'s length (direction kept). */
  distanceParameterId?: Id;
  /** Optional instance variable (v47); wins over the parameter (same scaling). */
  distanceVariable?: LinkVariableRef;
  /** Display-only lateral offset of the dimension marker (see ParallelOffsetLink). */
  dimOffset?: number;
}

/**
 * **Vertex ← edge** link (v50): a driven CORNER held at `distance` from a
 * reference edge, measured along the edge's `side` normal. The corner is named
 * via one of the edge endpoints meeting there (`dependentEdgeId` +
 * `dependentEnd` — vertices aren't first-class records); solving slides the
 * corner along the normal only (its tangential position is kept) and moves
 * every coincident endpoint with it, exactly like an interactive vertex move.
 * Distance drives like a parallel link: variable > parameter > fixed.
 */
export interface VertexOffsetLink {
  id: Id;
  /**
   * Frozen (incremental scale stage 13, decision 3): the link is kept but not
   * solved. Its dependent stays where it is and its violation is not reported
   * until it is unfrozen. Set and cleared by the Freeze and Unfreeze links
   * commands; absent = live.
   */
  frozen?: boolean;
  type: 'vertexOffset';
  referenceEdgeId: Id;
  /** The edge owning the driven corner… */
  dependentEdgeId: Id;
  /** …and which of its endpoints the corner is. */
  dependentEnd: 'start' | 'end';
  /** Fixed distance, used when no parameter is assigned. */
  distance?: number;
  /** Optional named parameter; overrides `distance` when present. */
  distanceParameterId?: Id;
  /** Optional variable (v47 plumbing); wins over parameter + fixed distance. */
  distanceVariable?: LinkVariableRef;
  side: OffsetSide;
  /** Display-only lateral offset of the dimension marker (see ParallelOffsetLink). */
  dimOffset?: number;
}

export type Link = ParallelOffsetLink | RigidOffsetLink | VertexOffsetLink;

/**
 * **Constructive fillet** link (v52): a rounded corner kept *live*. The
 * dependent is the rounding `arc` edge; its two straight neighbours (`edge1`
 * sharing `arc.start` at its `end1` endpoint, `edge2` sharing `arc.end` at its
 * `end2`) are the references. On solve the arc is re-derived from the two
 * neighbours' current support lines + the driven `radius`, so the tangent
 * points **slide along the walls** (staying tangent) as the neighbours move or
 * the radius changes — unlike a plain `arcRadius`-driven arc, which holds its
 * chord and only re-bulges. Radius drives like a link distance: variable >
 * parameter > fixed. Solved last, after offset links + healing settle the
 * neighbour lines (see solver/resolve.ts `applyFilletLinks`).
 */
export interface FilletLink {
  id: Id;
  /**
   * Frozen (incremental scale stage 13, decision 3): the link is kept but not
   * solved. Its dependent stays where it is and its violation is not reported
   * until it is unfrozen. Set and cleared by the Freeze and Unfreeze links
   * commands; absent = live.
   */
  frozen?: boolean;
  type: 'fillet';
  /** The rounding arc edge (the dependent — the solver owns its geometry). */
  arcEdgeId: Id;
  /** Neighbour sharing the arc's start, and which of its endpoints that is. */
  edge1Id: Id;
  end1: 'start' | 'end';
  /** Neighbour sharing the arc's end, and which of its endpoints that is. */
  edge2Id: Id;
  end2: 'start' | 'end';
  /** Fixed radius (mm), used when no parameter/variable drives it. */
  radius?: number;
  /** Optional named parameter; overrides `radius` when present. */
  radiusParameterId?: Id;
  /** Optional instance variable (v52); wins over parameter + fixed radius. */
  radiusVariable?: LinkVariableRef;
}

/**
 * A reference to one element feature a {@link GlueLink} binds. Two shapes:
 *
 *  - **Line** anchors (glued parallel at a gap): `edge` names a model {@link Edge}
 *    (a profile/open-path segment); `wall` names one segment of a wall's baseline
 *    polyline (`segIndex` → `baseline[segIndex]`→`baseline[segIndex+1]`), so a
 *    wall's reference line glues even though a wall carries no loose edges.
 *  - **Point** anchors (glued coincident / at a fixed offset): `vertex` names a
 *    shared model vertex via one of its edge endpoints; `wallVertex` names a wall
 *    baseline vertex.
 *
 * Read/written by core/anchor.ts. A glue couples two anchors of the **same**
 * shape (line↔line or point↔point).
 */
export type Anchor =
  | { kind: 'edge'; edgeId: Id }
  | { kind: 'wall'; wallId: Id; segIndex: number }
  | { kind: 'vertex'; edgeId: Id; field: 'start' | 'end' }
  | { kind: 'wallVertex'; wallId: Id; index: number };

interface GlueBase {
  id: Id;
  a: Anchor;
  b: Anchor;
}

/**
 * **Line glue**: keep two reference lines parallel at a fixed perpendicular `gap`
 * (0 = coincident), on the side each sits relative to the other (captured at
 * creation, so the follower keeps its side even if the master translates/rotates
 * past it). Optionally driven by a named parameter.
 */
export interface LineGlue extends GlueBase {
  type: 'line';
  gap: number;
  sideA: OffsetSide;
  sideB: OffsetSide;
  gapParameterId?: Id;
}

/**
 * **Point glue**: keep two vertices at the offset captured at creation
 * (`offset = pointB − pointA`; `[0,0]` = coincident). Moving either drags the
 * other so the offset is preserved.
 */
export interface PointGlue extends GlueBase {
  type: 'point';
  offset: Vec2;
}

/**
 * A **bidirectional** coupling ("glue") between two {@link Anchor}s. Unlike the
 * one-directional offset {@link Link} (fixed reference → dependent), a glue has
 * no fixed master: at solve time whichever side the user just moved drives the
 * other ("edit-time master", see solver/glue.ts), so a wall and a glued slab edge
 * (or two coincident vertices) move as a pair in either direction.
 */
export type GlueLink = LineGlue | PointGlue;

export type ExtrusionType = 'extrudeRegion';

/**
 * Statutory area classification for a solid's plan footprint (v65). 'living'
 * counts toward GFA/FSR; the rest are excluded per the usual NSW LEP
 * definitions (garage, porch/portico, covered outdoor/alfresco, voids/other).
 */
export type AreaClass = 'living' | 'garage' | 'porch' | 'outdoor' | 'other';

export const AREA_CLASSES: readonly AreaClass[] = ['living', 'garage', 'porch', 'outdoor', 'other'];

/**
 * Surface class of a piece of site (v88, gap G26): what the ground is finished
 * with, for the landscaped / deep soil / impervious site schedule and the
 * stormwater numbers. Set on terrain regions and on slabs (extrusions). See
 * `core/schedule/surfaces.ts` for how each class counts.
 */
export type SurfaceClass = 'deepSoil' | 'landscaped' | 'permeable' | 'impervious' | 'driveway' | 'pool' | 'building';

export const SURFACE_CLASSES: readonly SurfaceClass[] = [
  'deepSoil',
  'landscaped',
  'permeable',
  'impervious',
  'driveway',
  'pool',
  'building',
];

/**
 * A solid 3D body generated by extruding a closed outer profile up +Z, with
 * any `holeProfileIds` subtracted as through-holes. Always watertight (top +
 * bottom caps + walls).
 */
export interface Extrusion {
  id: Id;
  name: string;
  type: ExtrusionType;
  outerProfileId: Id;
  holeProfileIds: Id[];
  height: number;
  heightParameterId?: Id;
  /** Owning storey; its `elevation` is the extrusion's base Z (default level-0 @ 0). */
  levelId?: Id;
  /**
   * Storey reach of the solid's plan footprint relative to `levelId` (`levelSpan`
   * above/below, or `allLevels`); absent = home only. The 3D body always stays at
   * `levelId`'s elevation — this only affects the 2D plan. See {@link LevelSpan} /
   * `isShownOnLevel`.
   */
  levelSpan?: LevelSpan;
  allLevels?: boolean;
  /**
   * Vertical offset of the **bottom** from the home storey's elevation (mm; +up,
   * −down). Absent = 0 (flush with the storey). `height` stays the solid's
   * extent, so the whole solid shifts: base = storey + baseOffset, top = base +
   * height (a Revit-style base offset).
   */
  baseOffset?: number;
  /**
   * Draft angle (radians; absent = 0 = straight prism). Positive leans every
   * side face inward toward the material as Z rises — the top section is the
   * base section eroded by `height·tan(taperAngle)` (outer ring shrinks, holes
   * grow); negative flares outward. Battered walls, pyramids, splayed reveals.
   */
  taperAngle?: number;
  /**
   * Lean of the whole solid about a horizontal hinge line (absent = plumb,
   * v59). Composes with the plan Z-rotation applied at placement: any
   * orientation reaches from plan-spin ∘ one lean, so this never needs more
   * than a single angle. See `tiltMeshInPlace` (mesh/extrude.ts) for the
   * rotation this drives.
   */
  tilt?: {
    /** Plan point the hinge line passes through (model XY, mm). */
    pivot: Vec2;
    /** Hinge height above the solid's base plane (mm; 0 = hinge at the base). */
    pivotZ: number;
    /** Plan direction the hinge line runs (need not be unit — cf. `RevolveSolid.axisDir`). */
    axisDir: Vec2;
    /** Signed lean angle (radians); right-hand rule about `axisDir`. */
    angle: number;
    /** Optional 'angle' parameter (degrees) — same pattern as `heightParameterId`. */
    angleParameterId?: Id;
  };
  /**
   * Statutory area class of the solid's footprint (v65; absent = 'living').
   * Council GFA counts 'living' only — garages, porches/porticos, outdoor
   * rooms and voids are excluded from FSR maths even though they are real
   * built volume. Drives the class-aware schedule (`core/schedule/area.ts`).
   * First loop-confirmed platform gap of the reproduction loop (ledger L1:
   * one DA stated three conflicting GFAs; none were computable without this).
   */
  areaClass?: AreaClass;
  /**
   * Building/dwelling label (v68; absent = unassigned). Free text ("Principal
   * dwelling", "Secondary dwelling") grouping the GFA schedule per building —
   * multi-dwelling compliance (SEPP Housing secondary ≤ 60 m², NatHERS per
   * building) reads its quantities through this.
   */
  building?: string;
  /**
   * Roof-purposed solid (v69; absent = false): excluded from FLOOR-plan
   * rendering (canvas + sheets + emitters via the `edgeIdsOnLevel` choke
   * point) so roof planes stop polluting the storey plans (visual finding
   * V2); still present in 3D, sections, elevations, and height/ridge maths.
   * A dedicated roof-plan view is the follow-on consumer of this flag.
   */
  roofPlan?: boolean;
  /**
   * Site surface class of the solid's footprint (v88; absent = a building
   * footprint when the solid stands on the ground level, else nothing). A
   * classed solid is also a pad for the cut and fill schedule: its base is
   * the formation level. See {@link SurfaceClass}.
   */
  surfaceClass?: SurfaceClass;
  /** Optional pen for this solid's edges (the entity-level default). */
  penId?: Id;
  /** Optional line type for this solid's edges (the entity-level default). */
  lineTypeId?: Id;
  /** Optional surface material (drives the 3D look + 2D hatch). */
  materialId?: Id;
  /** Optional plan {@link Fill} for the face; overrides the material's hatch in 2D. */
  fillId?: Id;
  /** Renovation status (absent = 'existing'); see {@link RenovationStatus}. */
  renovation?: RenovationStatus;
  /** Optional organizational layer; hiding that layer hides this solid (plan + 3D). */
  layerId?: Id;
  /** Per-instance variables (v46) driving this solid's derived body. */
  variables?: Record<Id, Variable>;
  /**
   * Slab type (v89; absent = an untyped solid). The type's layers set the
   * thickness (`height` is kept equal to their total) and a section cut fills
   * each layer on its own.
   */
  slabTypeId?: Id;
  /**
   * Slab edge offset (v89, mm; absent = 0): how far the outline sits outside
   * the line it was drawn on (+ out, - in). Changing it moves the stored
   * outline by the difference, so every view reads the outline as stored.
   */
  edgeOffset?: number;
  /** Stairwells (v89): every stair passing through this slab cuts its plan footprint out of it. */
  stairwells?: boolean;
  /**
   * Building part (v99, gap G11; absent = a plain solid). A ceiling hangs at
   * `baseOffset` above its storey and draws on a reflected ceiling plan, not a
   * floor plan. A ramp takes its slope from `ramp`. A footing sits under the
   * wall or column named in `footing` and draws on a footing plan, not a floor
   * plan. See core/parts.
   */
  part?: BuildingPart;
  /** The ramp's run and heights (v99; only on `part: 'ramp'`). */
  ramp?: RampSpec;
  /** The footing's host and size (v99; only on `part: 'footing'`). */
  footing?: FootingSpec;
}

/** What a building part solid is (v99, gap G11). */
export type BuildingPart = 'ceiling' | 'ramp' | 'footing';

/**
 * A ramp (v99): the outline rises from `from` to `to` (mm above the storey,
 * the walking surface) along the plan direction `dir`. The solid is tilted
 * about the low edge so its top meets both heights (core/parts/ramp.ts).
 */
export interface RampSpec {
  dir: Vec2;
  from: number;
  to: number;
}

/**
 * A footing (v99): a strip under a wall or a pad under a column. Its outline
 * follows the host; `width` (mm) is the strip width or the pad side, `depth`
 * (mm) its depth below the host's base.
 */
export interface FootingSpec {
  host: 'wall' | 'column';
  hostId: Id;
  width: number;
  depth: number;
}

/** One layer of a {@link SlabType} (v89), listed top to bottom. */
export interface SlabLayer {
  name: string;
  /** Section fill colour comes from this material; absent = the default poché. */
  materialId?: Id;
  /** mm, > 0. */
  thickness: number;
}

/**
 * A slab type (v89): a named build-up of layers, top to bottom. Several slabs
 * share one type; their thickness is the layers' total.
 */
export interface SlabType {
  id: Id;
  name: string;
  layers: SlabLayer[];
}

/**
 * A solid of revolution (v35): a closed **profile** (cross-section, in the XY
 * plan) revolved around a **plan axis** into 3D — the lathe verb. Each profile
 * point sweeps a circle in the plane spanned by its perpendicular-to-axis
 * direction and +Z, so the profile lifts out of plan; a full 2π sweep makes a
 * torus-like solid, a partial sweep a wedge closed by two cross-section end
 * caps. The profile must lie entirely on one side of the axis (touching is a
 * pole; straddling is rejected). Body derived on demand, like an extrusion.
 */
/**
 * One cross-section of a {@link RevolveSolid} (v39): a closed profile revolved
 * around the shared axis into its own body, with its own optional material. A
 * revolve holds one or more of these, so a single "sweep" can carry several
 * concentric/side-by-side sections (e.g. a mullion + glazing), each materialed
 * independently. Absent `materialId` falls back to the revolve's `materialId`.
 */
export interface RevolveSection {
  profileId: Id;
  materialId?: Id;
}

export interface RevolveSolid {
  id: Id;
  name: string;
  /** Cross-sections revolved around the shared axis (v39; ≥1). Each is its own body. */
  sections: RevolveSection[];
  /** A point on the revolve axis (XY plan). */
  axisOrigin: Vec2;
  /** Axis direction (XY plan; need not be unit). */
  axisDir: Vec2;
  /** Signed sweep angle (radians); 2π = a full lathe. */
  sweepAngle: number;
  /** Optional 'angle' parameter (degrees) driving {@link sweepAngle}. */
  sweepAngleParameterId?: Id;
  /**
   * When true (v38), the profile is revolved around a **vertical** world axis
   * standing at `axisOrigin` — the profile's coordinates read as (radius across,
   * height up) and the body stands upright (columns, balusters, vases; a
   * quarter-circle profile → a dome). This is what the Sweep Editor produces.
   * Absent/false keeps the legacy plan-axis lathe (axis in the ground plane, body
   * domes into +Z), so existing revolves are unaffected. See `axisDir` semantics.
   */
  upright?: boolean;
  /** Owning storey; its `elevation` is the profile plane's Z (default level-0 @ 0). */
  levelId?: Id;
  /** Height offset above the level base (mm, v41; absent = 0), like `Extrusion.baseOffset`. */
  baseOffset?: number;
  /** Storey reach of the plan footprint relative to `levelId` (v42): `levelSpan`
   *  above/below home, or `allLevels`; absent = home only. Plan-only, like the
   *  other placeables ({@link LevelSpan}). */
  levelSpan?: LevelSpan;
  allLevels?: boolean;
  /** Default surface material for sections without their own `materialId`. */
  materialId?: Id;
  /** Renovation status (absent = 'existing'). */
  renovation?: RenovationStatus;
  /** Optional organizational layer. */
  layerId?: Id;
  /** How a floor plan draws this solid (v105, {@link PlanDisplay}); absent = follow the plan. */
  planDisplay?: PlanDisplay;
  /** Per-storey plan display (v108, {@link PlanDisplayRule}); the first rule holding a plan's storey wins. */
  planDisplayRules?: PlanDisplayRule[];
  /** Per-instance variables (v46) driving this solid's derived body. */
  variables?: Record<Id, Variable>;
  /**
   * Back-reference to the revolve-editor Space this instance was placed from
   * (v49). `rev` is the content hash of the editor definition at the last
   * placement/sync; when the editor's content no longer matches, entering the
   * instance's Space rebuilds its sections/links/variables from the editor
   * (keeping the instance's transform, properties, and variable VALUES).
   * Absent (legacy placements, or the editor was deleted) = a frozen copy.
   */
  source?: RevolveSource;
}

/** Where a placed {@link RevolveSolid} came from (v49) — see `RevolveSolid.source`. */
export interface RevolveSource {
  spaceId: Id;
  /** Definition content hash at last placement/sync. */
  rev: string;
}

/**
 * A swept solid (v36): a closed cross-section **profile** swept along an open
 * **rail** path. The rail is a plan polyline (arcs allowed); at each rail station
 * the profile is placed in the vertical plane perpendicular to the rail's plan
 * tangent — the profile's local x becomes the horizontal offset (left of the
 * rail), its local y the height above the level. Cornices, handrails, curved
 * copings, ramps. Body derived on demand, like an extrusion.
 */
export interface SweepSolid {
  id: Id;
  name: string;
  /** Closed cross-section profile (local x = perpendicular offset, y = height). */
  profileId: Id;
  /** Open path the profile is swept along (a {@link Profile} of type openPath). */
  railProfileId: Id;
  /** Owning storey; its `elevation` is the sweep's base Z (default level-0 @ 0). */
  levelId?: Id;
  /** Optional surface material (drives the 3D look). */
  materialId?: Id;
  /** Renovation status (absent = 'existing'). */
  renovation?: RenovationStatus;
  /** Optional organizational layer. */
  layerId?: Id;
  /** How a floor plan draws this solid (v105, {@link PlanDisplay}); absent = follow the plan. */
  planDisplay?: PlanDisplay;
  /** Per-storey plan display (v108, {@link PlanDisplayRule}); the first rule holding a plan's storey wins. */
  planDisplayRules?: PlanDisplayRule[];
}

/**
 * A lofted solid (v37): a ruled skin through a stack of closed section profiles
 * at ascending heights. Each section (a plan {@link Profile}) sits at its
 * `sectionHeights[i]` above the level; consecutive sections are skinned
 * vertex-for-vertex (each resampled to a common count by arc length), the first
 * and last are capped. ≥ 2 sections. Chairs, hoppers, transitions, tapered
 * massing. Body derived on demand, like an extrusion.
 */
export interface LoftSolid {
  id: Id;
  name: string;
  /** Ordered closed section profiles (≥ 2), bottom → top. */
  sectionProfileIds: Id[];
  /** Height of each section above the level base (mm); one per section profile. */
  sectionHeights: number[];
  /** Owning storey; its `elevation` is the loft's base Z (default level-0 @ 0). */
  levelId?: Id;
  /** Optional surface material (drives the 3D look). */
  materialId?: Id;
  /** Renovation status (absent = 'existing'). */
  renovation?: RenovationStatus;
  /** Optional organizational layer. */
  layerId?: Id;
  /** How a floor plan draws this solid (v105, {@link PlanDisplay}); absent = follow the plan. */
  planDisplay?: PlanDisplay;
  /** Per-storey plan display (v108, {@link PlanDisplayRule}); the first rule holding a plan's storey wins. */
  planDisplayRules?: PlanDisplayRule[];
}

/** File formats the 3D model importer understands (v61; fbx/3ds joined with
 *  the file-bundle import — additive, no migration). */
export type ImportedModelFormat = 'glb' | 'stl' | 'obj' | 'fbx' | '3ds';

/**
 * Mesh geometry encoded for JSON persistence (v61): base64 of the underlying
 * typed-array bytes (little-endian). Decoded with `decodeMesh` into the same
 * `MeshData` shape every derived solid produces. Embedded in the project JSON
 * (unlike Reference bytes) so a save/load round trip — including the online
 * save — keeps the geometry.
 */
export interface EncodedMesh {
  /** Base64 Float32Array — flat XYZ triples, model units (mm), Z-up. */
  positions: string;
  /** Base64 Uint32Array — triangle indices into positions. */
  indices: string;
  /**
   * Base64 Float32Array — one UV pair per vertex (v61 textures). Present only
   * on textured parts; UV-seam vertices stay split (welding respects UVs), so
   * a textured part is denser than the welded union derived for projection.
   */
  uvs?: string;
  /**
   * The file's own vertex normals (glTF, v127): base64, three bytes a vertex
   * (`mesh/octNormals.ts`). Vertices stay split where the normal breaks.
   * Absent = the 3D view makes them from the triangles at the 3D style's
   * smooth angle.
   */
  normals?: string;
}

/**
 * One geometry chunk of an imported model (v61 textures) — the import merges
 * primitives BY LOOK, so each part is everything that shares one texture,
 * alpha mode, colour and opacity (untextured geometry splits by its source
 * colour and opacity; imports from before colours carry one untextured part).
 */
export interface ImportedModelPart {
  mesh: EncodedMesh;
  /** Index into {@link ImportedModel.textures}; absent = untextured (uses the
   *  record's Ownplan `materialId` look). */
  texture?: number;
  /**
   * Source material's alpha mode (glTF MASK/BLEND, captured at import):
   * `mask` = cutout at 0.5 (foliage cards), `blend` = translucent. Absent =
   * opaque — the texture's alpha channel is ignored, per the glTF contract.
   */
  alpha?: 'mask' | 'blend';
  /**
   * Source material's base (diffuse) colour, `#rrggbb` sRGB, captured at import
   * for UNTEXTURED parts (car paint, glass, trim). Absent = the placement's
   * Ownplan material colour, as before. Textured parts never carry it (the map
   * draws untinted).
   */
  color?: string;
  /**
   * Source material's opacity 0..1 (glass, lenses), 2 decimals. Absent = 1
   * (opaque). A part below 1 draws translucent and is left out of the crease
   * outline.
   */
  opacity?: number;
  /** Name of the source material (glTF, v125; of a see-through part in any format, v127). */
  material?: string;
  /** Colour the image is multiplied by, `#rrggbb` sRGB (textured glTF parts, v125); absent = white. */
  tint?: string;
  /** How the source material takes light (glTF, v125). Absent = the placement material's finish. */
  finish?: ImportedPartFinish;
}

/** The finish of a glTF material (v125). Its images are indexes into the def's textures. */
export interface ImportedPartFinish {
  metalness: number;
  roughness: number;
  /** The numbers the file does not state, which hold the format's default of 1 (v127); absent = all stated, or not noted. */
  unset?: ('metalness' | 'roughness')[];
  /** The file gives it the sheen of cloth (KHR_materials_sheen, v127): see {@link SurfaceMaterial.cloth}. */
  cloth?: true;
  /** KHR_materials_clearcoat; absent = none. */
  clearCoat?: number;
  clearCoatRoughness?: number;
  /** How far see-through glass colours what is behind it (KHR_materials_transmission); absent = none. */
  glassTint?: number;
  /** Its own light, `#rrggbb` sRGB; absent = none. */
  emissive?: string;
  /** KHR_materials_emissive_strength; absent = 1. */
  emissiveStrength?: number;
  /** Strength of the normal map; absent = 1. */
  normalScale?: number;
  /** `metalRough`: roughness in green, metalness in blue, multiplying the numbers. `occlusion`: red. */
  maps?: { normal?: number; metalRough?: number; occlusion?: number; emissive?: number };
}

/** An embedded texture image: the compressed file bytes, base64. Capped at
 *  2048px on import to bound the save payload. */
export interface EmbeddedTexture {
  /** 'image/png' | 'image/jpeg'. */
  mime: string;
  data: string;
  /**
   * UV wrap captured from the source sampler; absent = `repeat` (the glTF
   * default — bark-style tiling UVs far outside [0,1] rely on it; three's
   * loader default of clamp smears them).
   */
  wrap?: 'repeat' | 'clamp' | 'mirror';
}

/**
 * The shared heavy payload of an imported model (v62): the flattened geometry
 * parts + embedded texture pool, referenced by any number of placements via
 * {@link ImportedModel.defId}. Splitting def from placement is what keeps N
 * copies of a tree at ~one payload in the save instead of N (the online save
 * has a hard byte limit). Defs are immutable once minted — every edit lives on
 * the placement — so `rev` (a content hash) is a trustworthy dedup/cache key:
 * re-importing the same file, or pasting across models, reuses an existing def.
 */
export interface ImportedModelDef {
  id: Id;
  /** Original file name (provenance display only). */
  fileName: string;
  format: ImportedModelFormat;
  /**
   * Flattened local-frame geometry (mm, Z-up), embedded base64, split by
   * texture ({@link ImportedModelPart}). Projection/footprint/pick consume the
   * derived position-welded UNION of the parts (`importedBaseMesh`); the 3D
   * renderer draws each part with its texture.
   */
  parts: ImportedModelPart[];
  /** Embedded texture pool referenced by part index; absent = untextured. */
  textures?: EmbeddedTexture[];
  /** FNV-1a content hash over parts + textures (dedup + derived-cache key). */
  rev: string;
}

/**
 * An imported external 3D model PLACEMENT (v61; def split off in v62) — a
 * placeable solid whose body came from a file (GLB/FBX/OBJ/3DS/STL) rather
 * than an authoring verb. The heavy geometry lives once on the shared
 * {@link ImportedModelDef}; the placement is a lightweight record of where and
 * how one copy stands.
 *
 * Placement splits by what it costs the plan projection: `scaleFactor`,
 * `mirrored`, `tiltX`, `tiltY` are baked into the oriented mesh (its content
 * hash keys the HLR plan cache → silhouette recompute), while `position` /
 * `rotation` (about Z) are applied as a cheap 2D/3D transform on top — moving
 * or plan-rotating an imported model never recomputes its projection.
 */
export interface ImportedModel {
  id: Id;
  name: string;
  /** The shared geometry definition this placement draws ({@link ImportedModelDef}). */
  defId: Id;
  /** @deprecated v61 embedded shape — migrated onto a def on load. */
  fileName?: string;
  /** @deprecated v61 embedded shape — migrated onto a def on load. */
  format?: ImportedModelFormat;
  /** @deprecated v61 embedded shape — migrated onto a def on load. */
  parts?: ImportedModelPart[];
  /** @deprecated v61 embedded shape — migrated onto a def on load. */
  textures?: EmbeddedTexture[];
  /** @deprecated pre-texture v61 shape — migrated onto a def on load. */
  mesh?: EncodedMesh;
  /** Plan XY of the model's local origin. */
  position: Vec2;
  /** Rotation about the vertical axis (radians, CCW in plan). */
  rotation: number;
  /** Tilt about the world X axis (radians, applied before `rotation`); absent = 0. */
  tiltX?: number;
  /** Tilt about the world Y axis (radians, applied after `tiltX`, before `rotation`); absent = 0. */
  tiltY?: number;
  /** Uniform scale on the stored mesh; absent = 1. */
  scaleFactor?: number;
  /** Plan mirror (X-flip in the local frame, winding kept outward); absent = false. */
  mirrored?: boolean;
  /** Owning storey; its `elevation` is the local origin's Z (default level-0 @ 0). */
  levelId?: Id;
  /** Height offset above the level base (mm); absent = 0. */
  baseOffset?: number;
  /** Storey reach of the plan footprint ({@link LevelSpan}); absent = home only. */
  levelSpan?: LevelSpan;
  allLevels?: boolean;
  /** Optional surface material (drives the 3D look; one for the whole model). */
  materialId?: Id;
  /**
   * The see-through materials of the file that are cloth (true) or glass
   * (false), by their key (`seeThroughKey`, v127). The import fills it from
   * their names; absent = what the file says.
   */
  cloth?: Record<string, boolean>;
  /** Renovation status (absent = 'existing'). */
  renovation?: RenovationStatus;
  /** Optional organizational layer. */
  layerId?: Id;
  /** How a floor plan draws this solid (v105, {@link PlanDisplay}); absent = follow the plan. */
  planDisplay?: PlanDisplay;
  /** Per-storey plan display (v108, {@link PlanDisplayRule}); the first rule holding a plan's storey wins. */
  planDisplayRules?: PlanDisplayRule[];
}

/**
 * How a wall's body sits relative to its drawn baseline (the polyline you
 * clicked). `center` — half the thickness falls on each side (the baseline is
 * the wall centreline). `left` / `right` — the baseline is one face and the body
 * grows entirely to that side, measured relative to the **drawing direction**
 * (left = the segment's left normal). Mirrors a Revit "location line".
 */
export type WallJustification = 'center' | 'left' | 'right';

/**
 * An arc annotation on one baseline segment of a {@link Wall} (v32). `segment` is
 * the index of the baseline segment it curves (from `baseline[segment]` to
 * `baseline[segment + 1]`); `sweep` is the signed included angle in radians (CCW
 * positive), same convention as {@link Edge.sweep}. Mirrors DXF LWPOLYLINE bulge
 * / Archicad per-edge arc angle. Segments with no entry stay straight.
 */
export interface WallBaselineArc {
  segment: number;
  sweep: number;
}

/**
 * A first-class **wall**: a polyline baseline given a thickness. Following the
 * Terrain pattern, it stores only its *authoring inputs* — the `baseline`
 * polyline, a `thickness` (or a named parameter), `justification`, and a height —
 * and its visible body (a closed band outline + an extruded solid) is **derived**
 * by `core/wall/outline.ts` + `core/wall/mesh.ts`. This is the "store inputs,
 * derive geometry" rule applied to walls, so a wall never materialises loose
 * edges/links: it is a single editable object that schedules, tags, and (later)
 * composite layers can hang off. Geometry is world-coordinate (top-level only
 * for now, like Terrain).
 */
export interface Wall {
  id: Id;
  name: string;
  /**
   * Baseline (world mm). Since v77 every wall is one straight or curved run:
   * exactly 2 points (a chain is drawn as several walls, see `chainId`). The
   * type stays a list so older code paths and pre-v77 data read the same way.
   */
  baseline: Vec2[];
  /**
   * Walls drawn in one go (one wall-tool chain, or one pre-v77 chain split on
   * load) share this tag (v77). It is a junction hint, not a container: where
   * two walls of one chain meet end to end at a node other walls also reach,
   * the junction resolver keeps them continuous (the chain wraps its corner and
   * the visitor butts). Every wall is still selected and edited on its own.
   */
  chainId?: Id;
  justification: WallJustification;
  /** Fixed thickness (mm), used when no parameter is assigned. */
  thickness?: number;
  /** Optional named parameter; overrides `thickness` when present. */
  thicknessParameterId?: Id;
  /** Fixed height (mm); else from `heightParameterId`, else the level height. */
  height?: number;
  heightParameterId?: Id;
  /**
   * Optional arc annotations on baseline segments (v32): curved wall runs. Absent
   * / empty = a straight polyline baseline (unchanged). See {@link WallBaselineArc}.
   */
  baselineArcs?: WallBaselineArc[];
  /**
   * Vertical offset of the **bottom** from the home storey's elevation (mm; +up,
   * −down). Absent = 0 (sits on the storey). `height` stays the extent, so the
   * whole wall shifts: base = storey + baseOffset, top = base + height.
   */
  baseOffset?: number;
  /** Owning storey; its `elevation` is the wall's base Z (default level-0 @ 0). */
  levelId?: Id;
  /**
   * Storey reach of the wall's plan footprint relative to `levelId` (`levelSpan`
   * above/below, or `allLevels`); absent = home only. The 3D body stays at
   * `levelId` — this only affects the plan.
   */
  levelSpan?: LevelSpan;
  allLevels?: boolean;
  /** Optional pen for the wall's outline edges (the entity-level default). */
  penId?: Id;
  /** Optional line type for the wall's outline edges. */
  lineTypeId?: Id;
  /** Optional surface material (drives the 3D look + 2D hatch). */
  materialId?: Id;
  /** Optional plan {@link Fill} for the wall body; overrides the material's hatch in 2D. */
  fillId?: Id;
  /** Renovation status (absent = 'existing'); see {@link RenovationStatus}. */
  renovation?: RenovationStatus;
  /** Optional organizational layer; hiding that layer hides this wall (plan + 3D). */
  layerId?: Id;
  /**
   * Trimmed to a roof (v92, roof stage 5): under that roof's eave outline the
   * wall's top follows the roof underside, never dropping below the plate line
   * or its own top, whichever is lower; a wall off the roof footprint is only
   * cut down, and the link is dormant off the roof's storey
   * (`src/core/wall/roofTop.ts`). The record
   * keeps its own height; deleting the link restores the flat top.
   */
  topRoofId?: Id;
  /**
   * A site wall (v104, gap G38): a fence or a retaining wall. It is a wall in
   * every other way (plan, 3D, sections); plans add its label, and a
   * retaining wall's label gives its top and bottom RLs (core/site/siteWalls.ts).
   * Absent = a building wall.
   */
  siteKind?: SiteWallKind;
  /**
   * Wall type (v96; gap G09): the skins and the total thickness come from
   * `SceneModel.wallTypes[wallTypeId]`, which then overrides `thickness` and
   * `thicknessParameterId`. Absent (or naming no type) = a plain wall of
   * `thickness`, as before v96.
   */
  wallTypeId?: Id;
  /** Lay the type's skins from the right face instead of the left (v96); absent = false. */
  typeFlipped?: boolean;
}

/** What a wall skin does in the build-up; it sets the default fill of a skin without a material. */
export type WallSkinFunction = 'structure' | 'insulation' | 'cavity' | 'finish';

/** One layer of a {@link WallType}. */
export interface WallSkin {
  name: string;
  /** Thickness (mm, > 0). */
  thickness: number;
  function: WallSkinFunction;
  /** Optional material: its colour fills the skin and its hatch draws over it. */
  materialId?: Id;
}

/**
 * A reusable wall build-up (v96; gap G09; UI: Wall Types): an ordered list of
 * skins from the wall's left face (looking along the drawn baseline) to its
 * right face, the core (skins `core[0]..core[1]`, inclusive), and a mark the
 * wall type schedule lists it under. The total thickness is the sum of the
 * skins. Walls reference a type by `Wall.wallTypeId`.
 */
export interface WallType {
  id: Id;
  name: string;
  /** Schedule mark, e.g. "WT1". */
  mark: string;
  skins: WallSkin[];
  /** First and last skin index of the core (inclusive). */
  core: [number, number];
}

/** What a site wall is (v104). */
export type SiteWallKind = 'fence' | 'retaining';
export const SITE_WALL_KINDS: readonly SiteWallKind[] = ['fence', 'retaining'];

/** The default thickness (mm) a freshly drawn wall starts with. */
export const DEFAULT_WALL_THICKNESS = 200;

/** The kind of boolean a {@link SolidOp} performs between its target and operators. */
export type SolidOperation = 'subtract' | 'union' | 'intersect';

/**
 * A subtraction's vertical extension (v75, Archicad "subtraction with upward /
 * downward extrusion"): the operator is swept up (removing the target above the
 * operator's lower surface) or down (below its upper surface).
 */
export type SolidOpExtrude = 'up' | 'down';

/**
 * An **associative Solid Element Operation** (ArchiCAD SEO / Revit void model).
 *
 * It records a *relationship* — `target  <operation>  operators` — never baked
 * geometry. Both the target and every operator remain first-class, fully editable
 * parametric solids (`Extrusion`, `Wall`, `RevolveSolid`, `SweepSolid`, `LoftSolid`,
 * a beam or column `StructuralMember`, or (v76) a `Terrain`, closed into a solid on demand); the displayed body of the target is a
 * **derived body**, re-evaluated by the CSG engine each mesh pass (like a Wall or
 * Terrain derives its mesh). So you keep the parametrics of the operands while
 * getting a genuine 3D cut: move/resize an operator and the cut re-follows.
 *
 * - One-directional (operator → target), like links, so the derivation is acyclic.
 * - A solid referenced as an `operator` renders ghosted; its *role* is derived
 *   from membership here (see `isOperator`), not a stored flag, so removing the
 *   op restores the operand automatically.
 * - World-coordinate / top-level operands only (no group members).
 * - A union with a terrain operator is refused (`solidOpRejectReason`).
 */
export interface SolidOp {
  id: Id;
  operation: SolidOperation;
  /** The solid being cut/merged (any operand id, see `isSolidOperand`). */
  targetId: Id;
  /** One or more cutter solids (operand ids, see `isSolidOperand`). */
  operatorIds: Id[];
  /** Subtract only (v75): extend each operator upward or downward first. Absent = as it is. */
  extrude?: SolidOpExtrude;
}

/**
 * A **component definition**: the shared geometry of a group/component, stored in
 * **definition-local** coordinates. Its `memberIds` are a mix of solids (extrusion
 * ids) and standalone open paths (open-path profile ids), living in the flat global
 * maps but read as one frame; edge membership is derived (`groupEdgeIds`). One def
 * is referenced by one or more {@link Group} **instances**, so editing the def's
 * members updates every instance — the basis for clones (Phase 2).
 */
export interface ComponentDef {
  id: Id;
  name: string;
  memberIds: Id[];
}

/**
 * A SketchUp-style **group / component instance**: a placement of a
 * {@link ComponentDef} via a local→world `transform`. The member geometry lives on
 * the def (in local frame), so moving an instance is an O(1) transform edit and
 * never disturbs internal links. A plain group is a def with a single instance; a
 * component is a def shared by many instances (edit one → all reflect). Single-level
 * only for now (an instance does not contain other instances).
 */
export interface Group {
  id: Id;
  name: string;
  transform: Transform;
  /** The {@link ComponentDef} this instance places (holds the member geometry). */
  defId: Id;
  /** Optional organizational layer; hiding that layer hides this instance. */
  layerId?: Id;
  /** Optional owning storey (the instance is shown on this level's plan). */
  levelId?: Id;
  /**
   * Storey reach of the instance relative to its home `levelId` (`levelSpan`
   * above/below, or `allLevels`); absent = home only. A multi-storey member (e.g.
   * an `allLevels` open path) can still surface itself on extra storeys beyond the
   * instance's own span.
   */
  levelSpan?: LevelSpan;
  allLevels?: boolean;
  /**
   * Renovation status of the whole instance (absent = 'existing'). The closed
   * instance filters/recolours as one unit; members' own status only matters
   * while the group is open for editing.
   */
  renovation?: RenovationStatus;
  /**
   * Back-reference to the object-editor Space this instance was placed from
   * (v56, {@link ObjectSource}). Present ⇒ this is a **placed object**: a sealed
   * component whose members were copied from the editor; entering the instance's
   * Space rebuilds them when the editor's content hash no longer matches (keeping
   * the instance's transform, properties, and variable VALUES). Absent = a plain
   * user-made group (unsealed, freely editable).
   */
  source?: ObjectSource;
  /**
   * Object-level variables carried from the editor onto this placed object (v56),
   * surfaced in the instance's properties. Each placement keeps its own copy
   * (own values); calculated/limit formulas reference sibling ids preserved
   * across placement. Absent on plain groups.
   */
  variables?: Record<Id, Variable>;
  /** The placed object's category, carried from its type (v90, {@link SpaceObject.category}). */
  category?: ObjectCategory;
  /** The type's plan symbol, carried from its type (v90, {@link SpaceObject.planSymbol}). */
  planSymbol?: ObjectPlanSymbol;
  /** The type stands against a wall (v90, {@link SpaceObject.wallMount}). */
  wallMount?: boolean;
  /** The wall this placed object stands against (v90); absent = free-standing. */
  wallHost?: ObjectWallHost;
  /** How a floor plan draws the whole object (v108, {@link PlanDisplay}); absent = follow the plan. Members follow it. */
  planDisplay?: PlanDisplay;
  /** Per-storey plan display of the whole object (v108, {@link PlanDisplayRule}). */
  planDisplayRules?: PlanDisplayRule[];
}

/** Where a placed object {@link Group} came from (v56) — see `Group.source`. */
export interface ObjectSource {
  spaceId: Id;
  /** Object-definition content hash at last placement/sync. */
  rev: string;
}

/**
 * A member's variable-drivable **placement offset** within an object editor
 * (v56): a rigid transform laid on top of the member's authored geometry —
 * translate X/Y in plan mm, Z as a base-offset (mm), rotation (deg) about the
 * editor origin. Each axis is a fixed value **or** driven by an object variable
 * (a `memberOffset*` / `memberRotation` binding, which wins). The effective
 * offset is re-applied by `core/objectMembers.ts` whenever it changes; `applied*`
 * is the last-applied resolved offset — internal bookkeeping so the re-apply is
 * incremental and never double-counts. Keyed by member id, on the editor model
 * and carried (remapped) onto a placed object's members.
 */
export interface MemberPlacement {
  memberId: Id;
  x?: number;
  y?: number;
  z?: number;
  rotation?: number; // degrees, about the editor origin
  appliedX?: number;
  appliedY?: number;
  appliedZ?: number;
  appliedRotation?: number;
}

/**
 * A count-driven **member array** (v81): copies of one object member laid out
 * along an axis of the member's own frame. Copy `i` (0-based; copy 0 is the
 * member itself) sits at R(member rotation) * (i * spacing * axis). The count
 * is `max(0, round(value))`: 0 draws nothing, 1 the member alone. `count` and
 * `spacing` are the fixed values; a `memberArrayCount` / `memberArraySpacing`
 * binding wins. Copies are derived placements, never cloned geometry. Keyed
 * by member id in `SceneModel.memberArrays`.
 */
export interface MemberArray {
  memberId: Id;
  axis: 'x' | 'y' | 'z';
  count: number;
  spacing: number;
}

/**
 * A **reference plane** (v57) — the object editor's cross-view datum. An
 * axis-aligned plane (its `normal` is a world axis) that reads as a line in the
 * two views it is perpendicular to; the drivable value is its `offset` (mm along
 * the normal). Unlike a 2D reference *line* (a `construction`-flagged plan
 * polyline), a plane is genuine cross-view state — a member pinned to it in an
 * elevation follows it in 3D. `offset` resolves like a link distance: the bound
 * object variable wins, else a parameter, else the fixed number. Editor-scoped
 * (lives in `SceneModel.referencePlanes`, alongside the object's variables).
 */
export interface ReferencePlane {
  id: Id;
  name: string;
  /** Orthographic v1: the normal is a world axis, so the plane is a line in the
   *  two perpendicular views. `z` = a horizontal datum (a height); `x`/`y` =
   *  vertical datums (a face position in plan/elevation). */
  normal: 'x' | 'y' | 'z';
  /** Position along the normal (mm). The fixed fallback when undriven. */
  offset: number;
  /** …or driven by a global parameter (frozen fallback across placement). */
  offsetParameterId?: Id;
  /** …or by an object variable (wins) — a `planeOffset` binding's back-ref,
   *  kept in lockstep by the variables slice; re-homed to the group on place. */
  offsetVariable?: LinkVariableRef;
}

/**
 * A spot height: a single interior elevation sample placed on a terrain. Its
 * `position` is a `Vec3` (plan XY + elevation Z) in world coordinates.
 */
export interface TerrainPoint {
  id: Id;
  position: Vec3;
}

/**
 * A contour: an iso-elevation polyline drawn on a terrain. Each vertex carries
 * its own Z (the authoring command writes one shared elevation across the
 * contour). Contours act as **break-lines** in the triangulation, so the surface
 * folds along them. `closed` rings back to the first vertex.
 */
export interface TerrainContour {
  id: Id;
  points: Vec3[];
  closed?: boolean;
}

/**
 * A **material region**: a closed plan polygon that carves the terrain surface
 * into a sub-area carrying its own material (soil / grass / paving …). Stored as
 * an authoring input — a plan outline only (its elevation drapes onto the derived
 * surface, so no Z is authored) — exactly like contours and spots. The outline is
 * fed into the TIN as additional break-line constraints, so the triangulation
 * **splits along it** with no separate clipping pass; triangles whose centroid
 * falls inside get the region's `materialId`. Later-defined regions paint over
 * earlier ones (so a paving patch can sit on a grass field).
 */
export interface TerrainRegion {
  id: Id;
  name?: string;
  /**
   * Closed plan polygon (world XY); the first vertex is not repeated. Since v30
   * this is a **mirror** of the outline profile's edge ring (see
   * `outlineProfileId`), refreshed by `syncTerrainRegionOutlines` after every
   * model resolve — geometry consumers (triangulation, fills, picking) read it,
   * while edge-level behaviour (pens, line types, per-view hiding, selection)
   * lives on the real edges.
   */
  outline: Vec2[];
  /**
   * The closed {@link Profile} of real edges forming this region's outline —
   * what makes the outline behave like other forms' (per-edge pen / line type,
   * per-view hidden edges, edge picking + bulk editing). Absent only on
   * pre-v30 files until migration mints it on load.
   */
  outlineProfileId?: Id;
  /** Surface material applied to triangles inside this region. */
  materialId: Id;
  /** Optional plan {@link Fill} for this region; overrides the material's hatch in 2D. */
  fillId?: Id;
  /**
   * Renovation status of this sub-area — absent = follow the owning terrain's
   * status (a plain region goes with its site). Set it to give one patch (e.g. a
   * new paving area) its own existing/demolition/proposed state independent of
   * the terrain around it.
   */
  renovation?: RenovationStatus;
  /** Site surface class of this sub-area (v88; absent = counted as landscaped). */
  surfaceClass?: SurfaceClass;
  /**
   * Finished (design) level over this sub-area, mm RL (v88; absent = none).
   * When set, the cut and fill schedule reports the earthworks between the
   * existing surface and this flat level inside the outline.
   */
  finishedLevel?: number;
}

/**
 * A topography (site) mesh. Stores only its *authoring inputs* — a closed
 * boundary outline plus interior contours and spot points, each carrying an
 * elevation. The visible surface (a constrained-Delaunay TIN) is **derived** from
 * these by `core/terrain/triangulate.ts`, the same "store inputs, derive
 * geometry" pattern Extrusions follow. Geometry is stored in world coordinates
 * (no local frame); a terrain is top-level only for now.
 */
/**
 * A terrain's look in section. A site is usually drawn as its cut line over a
 * band of ground fill, and nothing of it beyond the cut (what an Archicad user
 * gets only by overlaying a 0-depth section and a drafted 2D fill).
 */
export interface TerrainSectionDisplay {
  /**
   * Ground fill under the cut line: `full` = down to the drawing's ground
   * baseline (the default), `band` = a band {@link bandDepth} deep that follows
   * the surface, with no bottom line, `none` = the cut line only. The section
   * shows the ground as built: an existing ground fills only where no finished
   * ground (`Terrain.ground`) in the same drawing covers it with a fill at least
   * as deep, and over a slab or ramp below it only from that floor's top down.
   */
  poche?: 'full' | 'band' | 'none';
  /** Depth of the `band` fill below the surface (mm); absent = {@link DEFAULT_TERRAIN_BAND_DEPTH}. */
  bandDepth?: number;
  /** In a section, draw only the cut: nothing of this terrain beyond the cut plane (an elevation still sees it). */
  cutOnly?: boolean;
  /** Pen of the cut line (its colour; a natural ground line drawn blue); absent = the cut ink. */
  penId?: Id;
  /** Line type of the cut line (a dashed natural ground line); absent = solid. */
  lineTypeId?: Id;
}

/** Default depth of a terrain's `band` ground fill in section (mm). */
export const DEFAULT_TERRAIN_BAND_DEPTH = 1000;

export interface Terrain {
  id: Id;
  name: string;
  /** Closed boundary outline (world); each vertex carries Z (default 0). */
  boundary: Vec3[];
  points: Record<Id, TerrainPoint>;
  contours: Record<Id, TerrainContour>;
  /**
   * Material regions splitting the surface into sub-areas (soil/grass/paving).
   * Empty by default; absent on pre-v19 files (defaulted on load).
   */
  regions: Record<Id, TerrainRegion>;
  /** Surface material outside every region (absent = the default earthy look). */
  materialId?: Id;
  /** Optional plan {@link Fill} for the surface (outside regions); overrides material hatch in 2D. */
  fillId?: Id;
  /**
   * Interior voids ("holes in the mesh"): closed rings (world XY, rim Z per
   * vertex) whose interiors are excluded from the surface. Created by a
   * Subtract-area gesture fully inside the boundary; absent = none (additive,
   * older files load unchanged).
   */
  holes?: Vec3[][];
  /** Optional organizational layer; hiding that layer hides this terrain. */
  layerId?: Id;
  /** Optional owning storey (the terrain is shown on this level's plan). */
  levelId?: Id;
  /**
   * Storey reach of the terrain's plan footprint relative to `levelId` (`levelSpan`
   * above/below, or `allLevels`); absent = home only. Material regions are
   * sub-objects and follow the terrain.
   */
  levelSpan?: LevelSpan;
  allLevels?: boolean;
  /** Optional line type for the boundary outline (absent = solid). */
  lineTypeId?: Id;
  /** Optional pen (colour + weight) for the boundary outline (absent = default). */
  penId?: Id;
  /**
   * How sections and elevations draw this terrain ({@link TerrainSectionDisplay});
   * absent = the cut closed down to the drawing's ground baseline and filled,
   * and the surface seen beyond the cut. Optional and absent-safe, no migration.
   */
  sectionDisplay?: TerrainSectionDisplay;
  /** Renovation status (absent = 'existing'); see {@link RenovationStatus}. */
  renovation?: RenovationStatus;
  /**
   * Which ground this surface stands for (v93, gap G27): absent = the existing
   * (natural) ground a height limit is measured from; `'finished'` = the
   * designed ground after earthworks. Elevations draw both lines.
   */
  ground?: TerrainGroundKind;
  /** The planning envelope of the site this terrain bounds (v93, gap G27); absent = none. */
  envelope?: SiteEnvelope;
}

/** What a terrain surface stands for (v93): the existing or the finished ground. */
export type TerrainGroundKind = 'existing' | 'finished';

/** The role of a site boundary edge in a setback control (v93). */
export type SetbackRole = 'front' | 'side' | 'rear';

/** One boundary edge's setback (v93): its role and the distance (mm) measured square to the edge. */
export interface SiteEdgeSetback {
  role?: SetbackRole;
  /** Setback distance (mm, > 0); absent = no setback line on this edge. */
  distance?: number;
}

/**
 * A site's planning envelope (v93, gap G27): the maximum building height above
 * natural ground and the setback from each boundary edge.
 */
export interface SiteEnvelope {
  /** Maximum building height above natural ground (mm); absent = no height plane. */
  maxHeight?: number;
  /**
   * Setbacks per boundary edge: entry `i` is the edge from `boundary[i]` to
   * `boundary[i + 1]` (the last edge closes the ring). Missing or null = none.
   */
  edges?: (SiteEdgeSetback | null)[];
}

/**
 * A **filled region**: a first-class 2D poché area — the plan-space twin of an
 * {@link Extrusion} (an extrusion minus its height / 3D body). Its outline is a
 * closed {@link Profile} of real {@link Edge}s (`outerProfileId`) with any
 * `holeProfileIds` subtracted, exactly like an extrusion's face — so its vertices
 * and edges are first-class and reuse the whole edit toolkit (Move / Push-pull /
 * Add vertex / Link), while the higher-order Add/Subtract area tools rewrite those
 * profiles (a subtract can carve a hole or split it into siblings). Carries a plan
 * {@link Fill} + pen/line-type + the shared {@link LevelVisible} storey fields.
 * Unlike a closed `openPath` polyline (linework that happens to enclose a fill), a
 * filled region *is* the fill.
 */
export interface FilledRegion {
  id: Id;
  name: string;
  /** Closed outer profile (a ring of {@link Edge}s), like an extrusion's face. */
  outerProfileId: Id;
  /** Closed hole profiles subtracted from the outer (empty for a simple region). */
  holeProfileIds: Id[];
  /** Plan {@link Fill} painted inside the outer minus holes (absent = outline only). */
  fillId?: Id;
  /** Optional pen (colour + weight) for the outline (absent = default). */
  penId?: Id;
  /** Optional line type for the outline (absent = solid). */
  lineTypeId?: Id;
  /** Owning storey; the plan filters by it (default level-0). */
  levelId?: Id;
  /** Storey reach relative to `levelId` ({@link LevelSpan}); absent = home only. */
  levelSpan?: LevelSpan;
  allLevels?: boolean;
  /** Renovation status (absent = 'existing'); see {@link RenovationStatus}. */
  renovation?: RenovationStatus;
  /** Optional organizational layer; hiding that layer hides this filled region. */
  layerId?: Id;
  /** Place among the plan's annotation elements (v106), as {@link Profile.drawOrder}. */
  drawOrder?: number;
}

/** The complete serialisable model. */
export interface SceneModel {
  /** Schema version for forward-compatible persistence. */
  version: number;
  edges: Record<Id, Edge>;
  profiles: Record<Id, Profile>;
  parameters: Record<Id, Parameter>;
  /**
   * Model-scoped {@link Variable}s (v48) — a revolve editor's own table, local
   * to the whole editor rather than one drawn region, so a single variable can
   * drive several items (region radii via `regionRadius`, link distances).
   * `placeRevolve` translates them onto each placed solid's per-instance set.
   * Absent (and unused) outside revolve editors.
   */
  variables?: Record<Id, Variable>;
  /**
   * Object-editor member placements (v56) — a member id → its variable-drivable
   * placement offset ({@link MemberPlacement}). Absent (and unused) outside
   * object editors and placed objects.
   */
  memberPlacements?: Record<Id, MemberPlacement>;
  /**
   * Object-editor reference planes (v57) — cross-view datums a member's Z /
   * height can be pinned to. Editor-scoped, like `variables`; absent (and
   * unused) outside object editors.
   */
  referencePlanes?: Record<Id, ReferencePlane>;
  /**
   * Object-editor member arrays (v81): member id → its count-driven copies
   * ({@link MemberArray}). Absent (and unused) outside object editors, placed
   * objects and opening type snapshots.
   */
  memberArrays?: Record<Id, MemberArray>;
  links: Record<Id, Link>;
  /** Bidirectional reference-line couplings ("glue"); see {@link GlueLink}. */
  glues: Record<Id, GlueLink>;
  /** Constructive fillet links (v52) — a live rounded corner; see {@link FilletLink}. */
  filletLinks: Record<Id, FilletLink>;
  extrusions: Record<Id, Extrusion>;
  /** Solids of revolution (profile revolved around a plan axis); body derived. */
  revolves: Record<Id, RevolveSolid>;
  /** Swept solids (cross-section swept along an open rail path); body derived. */
  sweeps: Record<Id, SweepSolid>;
  /** Lofted solids (ruled skin through stacked section profiles); body derived. */
  lofts: Record<Id, LoftSolid>;
  /** First-class walls (baseline + thickness); body derived, like terrains. */
  walls: Record<Id, Wall>;
  /** Associative Solid Element Operations (target ⊖/∪/∩ operators); body derived. */
  solidOps: Record<Id, SolidOp>;
  /** Shared component definitions (member geometry in local frame); placed by groups. */
  componentDefs: Record<Id, ComponentDef>;
  /** Group / component instances — each places a {@link ComponentDef} via a transform. */
  groups: Record<Id, Group>;
  layers: Record<Id, Layer>;
  /** Vertical datums (storeys); elements assign to a level + plans filter by it. */
  levels: Record<Id, Level>;
  /** Named pens (colour + plotted weight) — appearance tier 1. */
  pens: Record<Id, Pen>;
  /** Named line types (dash patterns) — a separate appearance resource. */
  lineTypes: Record<Id, LineStyle>;
  /** Named surface/building materials. */
  materials: Record<Id, SurfaceMaterial>;
  /** Images the materials draw with in 3D (v116), one per distinct image. */
  textures: Record<Id, TextureAsset>;
  /** Named plan fills (2D poché) — assigned to closed regions by `fillId`. */
  fills: Record<Id, Fill>;
  /** User-defined hatch patterns (line families) referenced by a fill's `pattern`. */
  hatchPatterns: Record<Id, HatchPattern>;
  /** Drawing views (plan/elevation/section/3d) — paper-space windows. */
  views: Record<Id, View>;
  /** Section lines (v64) — plan markers, each driving a section {@link View}. */
  sectionLines: Record<Id, SectionLine>;
  /** Paper sheets (pages holding placed viewports + a title block). */
  sheets: Record<Id, Sheet>;
  /** Pictures of 3D views on the sheets (v129; absent = none), named by `Viewport.picture`. */
  pictures?: Record<Id, SheetPicture>;
  /** Annotations (associative dimensions, text, area labels, tags). */
  annotations: Record<Id, Annotation>;
  /** Reference documents hosted in this Space (PDFs, DWGs, images). */
  references: Record<Id, Reference>;
  /** Topography (site) meshes. */
  terrains: Record<Id, Terrain>;
  /** Imported external 3D models (v61) — lightweight placements (v62). */
  importedModels: Record<Id, ImportedModel>;
  /** Shared imported-model geometry definitions (v62) — the heavy payloads,
   *  one per distinct source file, referenced by placements via `defId`. */
  importedModelDefs: Record<Id, ImportedModelDef>;
  /** First-class 2D filled regions (poché areas); boolean-editable, hole-capable. */
  filledRegions: Record<Id, FilledRegion>;
  /** Project Information entries — named fields referenced from text (autotext). */
  projectInfo: Record<Id, ProjectInfoEntry>;
  /** Reusable text styles (height + colour) referenced by text annotations. */
  textStyles: Record<Id, TextStyle>;
  /** Reusable dimension styles (line/witness/tick graphics) referenced by dimensions. */
  dimStyles: Record<Id, DimStyle>;
  /** Reusable stair plan styles (break line, storey display, arrow) referenced by stairs. Read it tolerantly: a file of an older build has none until it is loaded. */
  stairStyles: Record<Id, StairStyle>;
  /** Named renovation filters (per-status show/hide/override); applied per view. */
  renovationFilters: Record<Id, RenovationFilter>;
  /** Model-wide override look per renovation status (all three keys always present). */
  renovationStyles: Record<RenovationStatus, RenovationStyle>;
  /** Named 3D style presets (face style / edges / smooth angle); applied per view or via the status bar. */
  styles3d: Record<Id, Style3DPreset>;
  /** Wall openings — doors + windows cut into wall runs (v66; absent = none). */
  openings?: Record<Id, WallOpening>;
  /**
   * Opening object types (v81; absent = none): one snapshot per door or window
   * object type that an opening references (`WallOpening.typeId`), keyed by the
   * object Space id. Never per instance.
   */
  openingTypes?: Record<Id, OpeningObjectType>;
  /** Placed stairs (v67; absent = none). Plan representation first; 3D later. */
  stairs?: Record<Id, Stair>;
  /** Roofs (v83; absent = none). Planes, lines and parts are derived on read (core/roofs/resolve.ts). */
  roofs?: Record<Id, Roof>;
  /** Rooms (v85; absent = none). A wall-bound room's outline is derived on read (core/rooms.ts). */
  rooms?: Record<Id, Room>;
  /** Plan regions — areas of a storey plan with their own cut height (v73; absent = none). */
  planRegions?: Record<Id, PlanRegion>;
  /** Wall types (v96; UI: Wall Types; absent = none). Walls reference one by `Wall.wallTypeId`. */
  wallTypes?: Record<Id, WallType>;
  /** Named cross-sections (v82; UI: Profiles). Seeded; read tolerantly through `resolveSectionProfile`. */
  sectionProfiles: Record<Id, SectionProfile>;
  /** Beams and columns (v82; absent = none). Bodies are derived from their profile. */
  structuralMembers?: Record<Id, StructuralMember>;
  /** Railings and balustrades (v95; absent = none). Parts are derived on read (core/railings.ts). */
  railings?: Record<Id, Railing>;
  /** Free forms (v119; absent = none): editable polygon meshes in the world frame. */
  freeforms?: Record<Id, Freeform>;
  /** Single plants (v124; absent = none). Body, symbol and height on the ground are derived on read (core/planting). */
  plants?: Record<Id, Plant>;
  /** Lawns, meadows and planted beds (v124; absent = none): outlines with a recipe. */
  plantingAreas?: Record<Id, PlantingArea>;
  /** Lamps (v126; absent = none): light sources placed in the model (core/lamp). */
  lamps?: Record<Id, Lamp>;
  /** Slab types (v89; absent = none): shared build-ups that typed slabs reference by `Extrusion.slabTypeId`. */
  slabTypes?: Record<Id, SlabType>;
  /** The project keynote list (v97; absent = none). */
  keynotes?: Record<Id, Keynote>;
  /** Element tag text templates per kind (v97; a kind absent = its default template). */
  tagTemplates?: Partial<Record<TagTargetKind, string>>;
  // --- Documentation (v71). Kept in the HOST model (the project's one model);
  // empty on 2D drawings, sheet templates and definitions. ---
  /** Folders of the Views tab. */
  viewFolders: Record<Id, ViewFolder>;
  /** Named view settings bundles (UI: View preset). */
  viewPresets: Record<Id, ViewPreset>;
  /** Named layer state sets (UI: Layer preset). */
  layerPresets: Record<Id, LayerPreset>;
  /** Numbering scopes for sheets (UI: Sheet group). */
  sheetGroups: Record<Id, SheetGroup>;
  /** Book order of `sheets`; ids missing here follow in key order. */
  sheetOrder: Id[];
  /** Submission recipes (UI: Issue set). */
  issueSets: Record<Id, IssueSet>;
  /**
   * Schedules (v111; absent = none): live tables with their own spreadsheet
   * view, listed in the Project map and placed on sheets as drawings
   * (`Viewport.scheduleId`). Rows are computed from the model on read.
   */
  schedules?: Record<Id, ProjectSchedule>;
  docSettings: DocSettings;
}

/** JSON-plain parameter bag owned by ONE stair builder (structuredClone- and JSON-safe). */
export type StairParams = { [key: string]: unknown };

/** The construction parts of a stair body. */
export type StairPart = 'concrete' | 'tread' | 'riser' | 'stringer' | 'post';

/**
 * RESERVED (v78 neither reads nor writes it): baked or hand-edited geometry of a stair.
 * Invariants: (1) it sits ALONGSIDE the seed (`builder` + `params`), never instead of it;
 * (2) geometry is in the STAIR FRAME, so move / rotate / re-level keep it valid;
 * (3) "rebuild from settings" = delete `cured`. The first build that writes it bumps the version.
 */
export interface StairCured {
  /** Payload format. A build that does not know it draws from the seed. */
  format: number;
  /** baked = pure output of the seed; edited = changed by hand since. */
  origin: 'baked' | 'edited';
  /** Hash of { builder, builder rev, params } at bake time; differs from the live seed = seed edited since. */
  seedRev: string;
  /** Stair-frame geometry; shape set by `format`. */
  geometry: unknown;
}

/**
 * A stair placed in plan. The record holds placement plus its SEED: the builder id and that
 * builder's parameters. All drawn geometry is derived on read (core/stairs/resolve.ts) and
 * never stored, so a stair is always editable from its seed.
 * Stair frame: origin = `position`, +x = `rotation`, z = 0 at the home storey.
 * Reserved key for a later stage, do not reuse: `parked` (params last held under other builders).
 */
export interface Stair {
  id: Id;
  name: string;
  /** Stair-frame origin in plan. Builder 'basic': centre of the bottom tread edge. */
  position: Vec2;
  /** Stair-frame +x (radians; 0 = +X, CCW positive). */
  rotation: number;
  /** SEED 1/2: registry id of the builder. An id this build does not know is kept verbatim. */
  builder: string;
  /** SEED 2/2: that builder's parameters. Always present, cured or not. */
  params: StairParams;
  /** Reserved, see StairCured. */
  cured?: StairCured;
  /** Optional organizational layer; hiding it hides the stair. */
  layerId?: Id;
  /** Owning storey (plan filter; the stair climbs FROM this level). */
  levelId?: Id;
  /**
   * Height of the stair's foot above its home storey (mm; +up, -down). Absent
   * = 0. The whole stair sits on it: base Z = home elevation + baseOffset.
   */
  baseOffset?: number;
  /**
   * Whether the top is linked to a storey (v80). Absent = linked (every stair
   * before v80 climbed to the next storey above). Linked: the stair height is
   * (top storey + `topOffset`) - base Z. Unlinked: `height`.
   */
  topLinked?: boolean;
  /** The storey the top is linked to. Absent = the next storey above the home storey. */
  topLevelId?: Id;
  /** Offset of the top from the linked storey (mm; +up, -down). Absent = 0. */
  topOffset?: number;
  /**
   * Stair height (mm) when the top is not linked, or its storey is missing.
   * Absent = the builder's own default (risers x 175 for 'basic').
   */
  height?: number;
  /** Renovation status (absent = 'existing'). */
  renovation?: RenovationStatus;
  /** A StairStyle resource (absent = default style). */
  styleId?: Id;
  /**
   * The point the stair is held by, in its own frame: `[along the climb,
   * across to the left]` (mm) from `position`. Move grabs the stair here and a
   * change of direction turns it about this point. Absent = `[0, 0]`, the
   * middle of the first riser. Geometry never reads it.
   */
  anchor?: Vec2;
  /** Stairwell (v89): this stair cuts its plan footprint out of every slab it passes through. */
  cutsSlabs?: boolean;
  /** Material of each part (v121); a part without one draws in its own fixed colour. */
  materials?: Partial<Record<StairPart, Id>>;
}

/** One footprint edge of a roof. Absent fields = a pitched edge with the roof's own values. */
export interface RoofEdge {
  /** The edge is a gable end: no plane rises from it. */
  gable?: boolean;
  /**
   * Pitch of this edge's plane in radians (v98); absent = the roof's pitch.
   * A roof with an edge pitch solves with roof-skeleton-2d@1.
   */
  pitch?: number;
}

/**
 * A roof (v83): a footprint (the plate line) with one pitch, an eave overhang
 * and a gable flag per edge. Planes, ridges, hips, valleys and the part meshes
 * are derived on read (core/roofs/resolve.ts) and never stored.
 */
export interface Roof {
  id: Id;
  name: string;
  /** Home storey (absent = the ground level). */
  levelId?: Id;
  /** Plate height above the home storey elevation (mm). */
  baseOffset: number;
  /** Plate line, world mm, either orientation, implicit close. */
  footprint: Vec2[];
  /** edges[i] = footprint[i] -> footprint[i + 1]; short or absent = pitched. */
  edges?: RoofEdge[];
  /** Pitch in radians, like `Extrusion.tilt.angle`. */
  pitch: number;
  /** A project parameter holding the pitch in degrees; wins over `pitch` while it exists. */
  pitchParameterId?: Id;
  /** Horizontal eave overhang of pitched edges (mm). */
  overhang: number;
  /** Horizontal overhang of gable edges (mm); absent = 0. */
  vergeOverhang?: number;
  /** Roof thickness square to the slope (mm). */
  thickness: number;
  materialId?: Id;
  layerId?: Id;
  /** Renovation status (absent = 'existing'). */
  renovation?: RenovationStatus;
  /**
   * Solver id. Absent = 'rect-envelope@1', falling back to 'roof-skeleton-2d@1'
   * (v98) for a footprint that is not right-angled or an edge with its own
   * pitch. An id this build does not know leaves the roof unsolved.
   */
  solver?: string;
  /** Fascia board along the pitched eaves (v101). Absent = none. */
  fascia?: RoofFascia;
  /** Eaves gutter along the pitched eaves (v101). Absent = none. */
  gutter?: RoofGutter;
  /** Eave lining (soffit) under the pitched overhangs (v101). Absent = none. */
  soffit?: RoofSoffit;
  /** Downpipes on the gutter (v101). Absent = none. */
  downpipes?: RoofDownpipe[];
  /** Skylights and roof windows hosted on the roof's faces (v101). Absent = none. */
  openings?: RoofOpening[];
}

/** A fascia board (v101): `depth` down from the eave, `thickness` out from the eave line (mm). */
export interface RoofFascia {
  depth: number;
  thickness: number;
}

export type RoofGutterProfile = 'quad' | 'half-round';

/** An eaves gutter (v101) hung outside the fascia (or the eave line when there is none). */
export interface RoofGutter {
  profile: RoofGutterProfile;
  /** Width across the top (mm). */
  size: number;
  /** Fall toward the downpipes as 1 in `fall` (absent = 500). */
  fall?: number;
}

/** A flat eave lining (v101) under the pitched overhangs. */
export interface RoofSoffit {
  /** Lining thickness (mm). */
  thickness: number;
}

/** A downpipe (v101): a round pipe hanging from the gutter at the eave point nearest `at`. */
export interface RoofDownpipe {
  id: Id;
  /** Plan point (world mm); the pipe sits on the gutter at the eave point nearest it. */
  at: Vec2;
  /** Diameter (mm); absent = 90. */
  diameter?: number;
}

/**
 * A roof-hosted opening (v101): a skylight or roof window on the face under
 * `at`. The face part gets a hole of `width` (along the eave) by `length` (up
 * the slope); the type, when set, is an object type of kind 'skylight' in
 * `SceneModel.openingTypes`, evaluated with Width = width, Height = length and
 * WallThickness = the roof thickness, its X along the eave, Z up the slope and
 * +Y out of the roof.
 */
export interface RoofOpening {
  id: Id;
  /** Plan point of the opening's centre (world mm). */
  at: Vec2;
  /** Along the eave (mm). */
  width: number;
  /** Up the slope, measured on the slope (mm). */
  length: number;
  typeId?: Id;
  /** Per-opening values of the type's own variables (by variable id). */
  values?: Record<Id, number>;
}

/** Finish descriptions of a room, plain text for the finishes schedule. */
export interface RoomFinishes {
  floor?: string;
  walls?: string;
  ceiling?: string;
}

/**
 * A room (v85, gap G10): a named, numbered plan area on one storey.
 * A room with a `seed` is wall-bound: its outline is the region the storey's
 * walls enclose around the seed, derived on read (core/rooms.ts
 * `resolveRoomBoundary`), so it follows the walls when they move. `boundary`
 * holds the outline found when the room was placed, replaced by the one the
 * walls enclosed before each wall edit near the room (or the drawn outline of
 * a room without a seed), and is used whenever the walls no longer enclose the
 * seed. The tag sits at the seed, else at the outline centroid.
 */
export interface Room {
  id: Id;
  name: string;
  /** Room number as text ("1", "G.01"). */
  number: string;
  /** Home storey (absent = the ground level). */
  levelId?: Id;
  /** Outline, world mm, CCW, implicit close. */
  boundary: Vec2[];
  /** Areas cut out of the room (free-standing walls), CW. Absent = none. */
  holes?: Vec2[][];
  /** Wall-bound: the point the enclosed region is found around. Absent = a drawn outline. */
  seed?: Vec2;
  finishes?: RoomFinishes;
  /** Light plan fill. Absent = on. */
  fill?: boolean;
  /** Optional organizational layer; hiding it hides the room. */
  layerId?: Id;
  /** Renovation status (absent = 'existing'). */
  renovation?: RenovationStatus;
}

// ── Section profiles + structural members (v82) ─────────────────────────────
// A section profile is a named, reusable cross-section (the UI word: Profile).
// Elements refer to one by `sectionProfileId`; the name `Profile` is the sketch
// edge ring above, a different thing. Plan and geometry: core/profiles/.

/** Parametric shape families (IFC IfcParameterizedProfileDef subtypes), plus `custom` rings. */
export type SectionShape = 'rectangle' | 'circle' | 'ishape' | 'channel' | 'angle' | 'tee' | 'rhs' | 'chs' | 'custom';

/**
 * Dimensions of a parametric section (mm). Which keys a shape reads, in the
 * profile frame (x across, y up, origin at the bounding-box centre):
 * rectangle d, b, r? (corner) · circle d (diameter) · ishape d, b, tf, tw, r1? ·
 * channel d, b, tf, tw, r1? (web at -x) · angle d (leg on y), b (leg on x), t, r1?
 * (heel lower-left) · tee d, b, tf, tw, r1? (flange on top) · rhs d, b, t, ro?, ri? ·
 * chs d (outside diameter), t.
 */
export interface SectionDims {
  d?: number;
  b?: number;
  tf?: number;
  tw?: number;
  t?: number;
  r?: number;
  r1?: number;
  ro?: number;
  ri?: number;
}

/** A named cross-section (v82), referenced by members through `sectionProfileId`. */
export interface SectionProfile {
  id: Id;
  name: string;
  shape: SectionShape;
  /** Parametric dimensions (every shape but `custom`). */
  dims?: SectionDims;
  /** `custom`: the outer ring in the profile frame (mm, any winding). */
  outer?: Vec2[];
  /** `custom`: hole rings in the profile frame. */
  holes?: Vec2[][];
  /** Catalogue key when imported from the bundled catalogue (e.g. 'au:200UB25.4'); absent = made in the project. */
  catalogueKey?: string;
}

export type StructuralKind = 'beam' | 'column';

/**
 * Where the member's reference line sits on its profile: IFC cardinal points
 * (1-9 = bottom-left .. top-right of the bounding box, read with x across and y
 * up; 10 = the centroid).
 */
export type CardinalPoint = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

interface StructuralBase {
  id: Id;
  name: string;
  kind: StructuralKind;
  /** The section profile (absent, or an id the model lacks = the default profile). */
  sectionProfileId?: Id;
  /** Surface material (absent = the model default). */
  materialId?: Id;
  /** Reference point on the profile (absent = 8 for a beam, 5 for a column). */
  anchor?: CardinalPoint;
  /** Turn of the profile about the reference line (radians, CCW looking along it). Absent = 0. */
  roll?: number;
  /** Profile mirrored across its y axis (x negated). Absent = false. */
  mirrored?: boolean;
  /** Optional organizational layer; hiding it hides the member. */
  layerId?: Id;
  /** Owning storey (plan filter; heights are measured from it). */
  levelId?: Id;
  /** Renovation status (absent = 'existing'). */
  renovation?: RenovationStatus;
}

/**
 * A straight beam. The reference line runs from `start` to `end` in plan, at
 * `startZ` / `endZ` above the home storey (different = a sloped beam). Profile
 * frame: x points to the LEFT looking from start to end, y up (perpendicular to
 * the line on a sloped beam).
 */
export interface Beam extends StructuralBase {
  kind: 'beam';
  start: Vec2;
  end: Vec2;
  startZ: number;
  endZ: number;
}

/**
 * A vertical column. Its foot and top follow the stair height rules (v80):
 * home storey + `baseOffset`, top linked to a storey (+ `topOffset`) or `height`.
 * Profile frame: x along `rotation` in plan, y 90 degrees counter-clockwise.
 */
export interface Column extends StructuralBase {
  kind: 'column';
  position: Vec2;
  /** Plan rotation of the profile x axis (radians; 0 = +X). */
  rotation: number;
  baseOffset?: number;
  /** Absent = linked (to `topLevelId`, else the next storey above). */
  topLinked?: boolean;
  topLevelId?: Id;
  topOffset?: number;
  /** Height when the top is not linked, or has no storey to link to. */
  height?: number;
}

export type StructuralMember = Beam | Column;

// ── Free forms (v119) ────────────────────────────────────────────────────────
/**
 * A free form: a polygon mesh the user draws and pushes or pulls in 3D. Its
 * vertices are world coordinates (mm, +Z up): no placement transform, a move
 * rewrites them. Triangles are derived on read (core/mesh/freeform.ts).
 */
export interface Freeform extends FreeformGeometry {
  id: Id;
  name?: string;
  /** Owning storey (plan filter; absent = the ground storey). */
  levelId?: Id;
  layerId?: Id;
  /** Renovation status (absent = 'existing'). */
  renovation?: RenovationStatus;
  /** Surface material (absent = the model default). */
  materialId?: Id;
}

// ── Plants and planting areas (v124) ────────────────────────────────────────

/** What a plant is drawn as when its species is not known to this build. */
export type PlantForm = 'tree' | 'shrub' | 'plant' | 'grass';

export const PLANT_FORMS: readonly PlantForm[] = ['tree', 'shrub', 'plant', 'grass'];

/**
 * A single plant (v124). Its picture comes from a species; its body, symbol
 * and schedule row from these fields. Its z is read from the ground below
 * (core/planting/ground.ts), never stored.
 */
export interface Plant {
  id: Id;
  /** Absent = the species' common name. */
  name?: string;
  /** Tree number on the survey or plan ("T3"). */
  mark?: string;
  /** Key of the species list (core/planting/species.ts), 'acer-saccharinum'. */
  speciesId: string;
  form: PlantForm;
  /** Trunk centre (world mm). */
  position: Vec2;
  /** What it stands on, where the user chose it: 'drape' the terrain, 'level' its storey. Absent = worked out on read (core/planting/ground.ts). */
  ground?: 'drape' | 'level';
  /** Above that ground (mm). */
  baseOffset?: number;
  height: number;
  /** Crown diameter (mm). */
  spread: number;
  /** At 1.4 m above the ground (mm); absent = height / 40, at least 60 for trees. */
  trunkDiameter?: number;
  /** Radians. */
  rotation?: number;
  /** Radians from vertical, and the plan direction it leans to. */
  lean?: { angle: number; direction: number };
  /** Unsigned 32 bit: the variation of this plant's picture. Set when placed. */
  seed: number;
  /** Colour variation, -1..1. */
  tint?: number;
  /** Absent = its plan symbol has its usual fill; none = outline only. */
  planFill?: 'none';
  /** Retain = existing (absent), Remove = demolition, Proposed = proposed. */
  renovation?: RenovationStatus;
  levelId?: Id;
  layerId?: Id;
}

/** How a lamp gives its light: every way from a point, in a beam, or along a length. */
export type LampKind = 'point' | 'spot' | 'line';

export const LAMP_KINDS: readonly LampKind[] = ['point', 'spot', 'line'];

/** A light source placed in the model (v126). */
export interface Lamp {
  id: Id;
  /** Absent = the kind's name. */
  name?: string;
  mark?: string;
  kind: LampKind;
  /** Plan point (world mm): the light of a point or a spot, the middle of a line. */
  position: Vec2;
  /** Above its storey (mm). */
  height: number;
  /** Light output (lumen). */
  output: number;
  /** Colour temperature (kelvin). */
  temperature: number;
  /** Spot: the full angle of the beam (radians; absent = 60 degrees). */
  angle?: number;
  /** Spot: radians from straight down (absent = 0). */
  tilt?: number;
  /** Line: its length (mm; absent = 1200). */
  length?: number;
  /** Radians in plan: the way a tilted spot points, the run of a line. */
  rotation?: number;
  /** Switched off. */
  off?: true;
  renovation?: RenovationStatus;
  levelId?: Id;
  layerId?: Id;
}

/** One species of a planting area's mix. */
export interface PlantingMix {
  speciesId: string;
  /** Share of the plants, any positive number. */
  weight: number;
  /** Height range (mm); absent = the species' range. */
  height?: [number, number];
  /** 0 = even, 1 = in drifts. */
  clump?: number;
}

export type PlantingAreaKind = 'lawn' | 'meadow' | 'plants';

export const PLANTING_AREA_KINDS: readonly PlantingAreaKind[] = ['lawn', 'meadow', 'plants'];

/** A lawn, meadow or planted bed (v124): an outline and a recipe. Its single plants are never stored (core/planting/scatter.ts). */
export interface PlantingArea {
  id: Id;
  name: string;
  kind: PlantingAreaKind;
  /** Counter-clockwise, implicit close (world mm). */
  boundary: Vec2[];
  /** Clockwise. */
  holes?: Vec2[][];
  /** The plants of kind 'plants', and plants scattered within a meadow. */
  mix?: PlantingMix[];
  /** Plants per m2 for the mix. */
  density?: number;
  /** 0..1 share of full blade density (lawn, meadow). */
  cover?: number;
  /** Blade height range (mm). */
  height?: [number, number];
  /** 0..1 (meadow). */
  flowers?: number;
  /** 0..1 (meadow). */
  seedHeads?: number;
  /** 0..1. */
  dryness?: number;
  /** Lawn stripes: width (mm), direction (radians), strength 0..1. */
  mow?: { width: number; angle: number; strength: number };
  /** Edge fade in mm. Negative on lawns and meadows extends the grass beyond the drawn outline. */
  edgeSoftness?: number;
  /** Grass fade width in mm, overriding the automatic width. Zero gives a sharp edge. */
  edgeDropoff?: number;
  /** Share of the ground left bare, in patches (0..1). */
  barePatches?: number;
  /** Fallen leaves on the ground (0..1). */
  leafLitter?: number;
  seed: number;
  /** The skin under the plants. */
  ground?: 'grass' | 'bed' | 'none';
  /** What skin and plants stand on, where the user chose it, as `Plant.ground`. Absent = worked out on read. */
  standsOn?: 'drape' | 'level';
  renovation?: RenovationStatus;
  levelId?: Id;
  layerId?: Id;
}

// ── Railings (v95; gap G07, decision D7)─────────────────────────────────────
// A coded path element: a plan path with a height and a type. Posts, rails,
// balusters, panels and the plan symbol are derived on read (core/railings.ts).

/** What a railing is built from: posts with a top rail and balusters, posts with glass panels, or a solid low wall. */
export type RailingType = 'balusters' | 'glass' | 'solid';

export const RAILING_TYPES: readonly RailingType[] = ['balusters', 'glass', 'solid'];

/**
 * The element a railing follows. Its path and walking surface are derived
 * from the host on read: a stair flight's side (along the pitch line) or a
 * slab's edge (on the slab top). A host that is gone leaves the stored path.
 */
export type RailingHost =
  | { kind: 'stair'; stairId: Id; side: 'left' | 'right' }
  | { kind: 'slab'; extrusionId: Id };

export interface Railing {
  id: Id;
  name: string;
  /**
   * Plan path (mm), two or more points. A hosted railing derives its path from
   * the host; this copy is the path at the last edit, kept for a host that is gone.
   */
  path: Vec2[];
  /** The path returns to its first point (absent = open). */
  closed?: boolean;
  type: RailingType;
  /** Top of the rail above the walking surface, plumb (mm). On a stair: above the pitch line. */
  height: number;
  /** Baluster centres (mm; absent = 110). Type 'balusters' only. */
  balusterSpacing?: number;
  /** Largest distance between post centres (mm; absent = 1500). */
  postSpacing?: number;
  /** Distance of a hosted path inside the host's edge (mm; absent = 50). */
  inset?: number;
  /** Height of the walking surface above the home storey for a free railing (mm; absent = 0). */
  baseOffset?: number;
  /** Posts, rails, balusters and a solid wall (absent = the model default). */
  materialId?: Id;
  /** Glass panels (absent = clear glass). */
  panelMaterialId?: Id;
  host?: RailingHost;
  /** Owning storey (plan filter; a free railing's walking surface is measured from it). */
  levelId?: Id;
  layerId?: Id;
  /** Renovation status (absent = 'existing'). */
  renovation?: RenovationStatus;
}

// ── Wall openings (v66) ──────────────────────────────────────────────────────
// The reproduction loop's top-ranked platform gap (ledger, iteration 0: ~20
// coded openings on one ground floor, none expressible). Stage 1 is the data
// spine only — rendering (plan gap + swing/sill symbology), picking, and the
// 3D wall cut land in later stages.

export type OpeningKind = 'door' | 'window';

/**
 * What an object type is hosted by (v101): a wall opening (door or window) or a
 * roof face (skylight, `RoofOpening.typeId`).
 */
export type ObjectHostKind = OpeningKind | 'skylight';

/**
 * How a door operates — drives plan symbology (v69; absent = 'hinged').
 * Visual-inspection finding V1: the 3 m stacker drew a hinged swing arc
 * across the room. hinged = leaf + quarter swing; sliding = overlapping
 * offset leaf lines (stackers); sectional = dashed panel line (garage).
 * v81: double = two half-width leaves, one on each jamb, two arcs meeting at
 * the centre; none = jambs only (a cased opening or a fixed panel). The plan
 * symbol of every style comes from `openingPlanSymbol` (wall/openings.ts).
 */
export type DoorStyle = 'hinged' | 'double' | 'sliding' | 'sectional' | 'none';

export const DOOR_STYLES: readonly DoorStyle[] = ['hinged', 'double', 'sliding', 'sectional', 'none'];

/**
 * How a window type operates (v81, recorded on the type; the plan symbol is
 * the same for every window).
 */
export type WindowOperation = 'fixed' | 'casement' | 'awning' | 'sliding' | 'double-hung' | 'louvre';

export const WINDOW_OPERATIONS: readonly WindowOperation[] = ['fixed', 'casement', 'awning', 'sliding', 'double-hung', 'louvre'];

/** A door's or a window's operation, as an opening type states it. */
export type OpeningOperation = DoorStyle | WindowOperation;

/** True when `op` is a valid operation for an opening of `kind`. */
export const isOperationOfKind = (kind: ObjectHostKind, op: unknown): op is OpeningOperation =>
  kind === 'door' ? (DOOR_STYLES as readonly unknown[]).includes(op) : (WINDOW_OPERATIONS as readonly unknown[]).includes(op);

/** The fields every door and window has, hosted by a wall or free (v118). */
export interface OpeningCommon {
  id: Id;
  /** Clear opening width (mm, > 0): along the wall segment, or along the free opening's width axis. */
  width: number;
  kind: OpeningKind;
  /**
   * Sill height (mm): above the wall base for a hosted opening, above its
   * storey's floor for a free one. Doors default 0, windows ~900.
   */
  sillHeight?: number;
  /** Head height (mm), same reference as the sill; absent = the wall's full height (hosted only). */
  headHeight?: number;
  /** Door swing: hinge on the far jamb (default near) / opens to the other side. */
  flipHinge?: boolean;
  flipSwing?: boolean;
  /** Door operation → plan symbology (doors only; absent = 'hinged', v69). */
  doorStyle?: DoorStyle;
  /**
   * The opening's object type (v81): a key of `SceneModel.openingTypes` (= the
   * object Space id). Absent = an untyped opening (a plain hole in 3D).
   */
  typeId?: Id;
  /**
   * Per-instance overrides of the type's object variables (v81), keyed by the
   * object variable id. Calculated variables ignore them.
   */
  values?: Record<Id, number>;
  /** Per-opening overrides of the type's schedule data (v103); a field left out comes from the type. */
  spec?: OpeningScheduleSpec;
  /** Schedule remarks (v103). */
  remarks?: string;
}

/**
 * One opening cut into a wall run. Anchored to a baseline segment: `distance`
 * runs from the segment's start vertex along the segment to the opening's
 * near jamb; the opening spans `[distance, distance + width]`. Straight
 * segments only for now (arc segments refuse openings at validation). Its
 * storey, layer and renovation status are its wall's.
 */
export interface HostedOpening extends OpeningCommon {
  wallId: Id;
  /** Baseline segment index: between `baseline[segIndex]` and `[segIndex+1]`. */
  segIndex: number;
  /** From the segment start vertex to the near jamb (mm, along the segment). */
  distance: number;
  free?: undefined;
  levelId?: undefined;
  layerId?: undefined;
  renovation?: undefined;
}

/** Where a free opening stands in plan (v118). */
export interface FreePlacement {
  /** The centre of the clear width, on the centre line of its depth (mm). */
  at: Vec2;
  /** Direction of the width axis (radians). The left of that direction is the unflipped swing side. */
  angle: number;
  /** Nominal depth (mm, > 0): the wall thickness its type is built for. */
  thickness: number;
}

/**
 * A door or window with no host wall (v118, Requests cb9573c0): it stands at
 * its own point on its own storey and cuts nothing. Sill and head are above
 * the storey floor; the head is required, as there is no wall top to reach.
 */
export interface FreeOpening extends OpeningCommon {
  free: FreePlacement;
  headHeight: number;
  /** Home storey. */
  levelId: Id;
  layerId?: Id;
  renovation?: RenovationStatus;
  wallId?: undefined;
  segIndex?: undefined;
  distance?: undefined;
}

/** A door or window: cut into a wall run, or free (v118). */
export type WallOpening = HostedOpening | FreeOpening;

/** True for a door or window with no host wall. */
export const isFreeOpening = (o: WallOpening): o is FreeOpening => !!o.free;

/** True for a door or window cut into a wall run. */
export const isHostedOpening = (o: WallOpening): o is HostedOpening => !o.free;

/**
 * A snapshot of one opening object type (v81). `def` is an otherwise empty
 * model holding ONE placed object (a {@link Group} at identity) built from the
 * object Space, so links are already re-homed to the group's variable table and
 * the ordinary member pipeline evaluates it per opening.
 */
export interface OpeningObjectType {
  /** The object Space id (the key in `SceneModel.openingTypes`). */
  id: Id;
  name: string;
  /** 'skylight' (v101): a roof-hosted type ({@link RoofOpening}). */
  kind: ObjectHostKind;
  /** The opening type revision the snapshot was taken at: the object definition
   *  hash plus the variable values and material content (openingTypeRevision). */
  rev: string;
  /** Door operation written to an opening when the type is assigned. */
  operation?: DoorStyle;
  /** Window operation (recorded; the plan symbol does not read it). */
  windowOperation?: WindowOperation;
  /** The sizes the type is made in (from its Space, {@link SpaceObject.range}). */
  range?: OpeningSizeRange;
  /** The catalog definition the type was built from (from its Space, {@link SpaceObject.catalog}). */
  catalog?: OpeningCatalogRef;
  /** Frame and glazing (v103, from its Space, {@link SpaceObject.spec}). */
  spec?: OpeningScheduleSpec;
  /** The project material each material of `def` draws with (v120): id in `def.materials` -> id in the model's own `materials`. */
  materials?: Record<Id, Id>;
  def: SceneModel;
}

// v30: terrain material region outlines gained real edge profiles
// (`TerrainRegion.outlineProfileId`) — migration mints them from `outline` on load.
// v31: edges may carry an arc annotation (`Edge.sweep`, signed included angle in
// radians) — absent = straight, so v30 files load unchanged.
// v32: walls may carry baseline arc annotations (`Wall.baselineArcs`) — curved
// wall runs; absent = a straight baseline, so v31 files load unchanged.
// v33: arc edges may be parameter-driven (`Edge.radiusParameterId` /
// `sweepParameterId`) and parameters gained a `kind` (distance | angle);
// absent fields load unchanged, so v32 files are unaffected.
// v34: extrusions gained an optional draft angle (`Extrusion.taperAngle`, radians);
// absent = 0 = the old straight prism, so no load migration is needed.
// v35: solids of revolution (`SceneModel.revolves`, the lathe verb); an absent
// collection defaults to empty on load, so v34 files are unaffected.
// v36: swept solids (`SceneModel.sweeps`, cross-section along a rail); an absent
// collection defaults to empty on load, so v35 files are unaffected.
// v37: lofted solids (`SceneModel.lofts`, ruled skin through sections); an absent
// collection defaults to empty on load, so v36 files are unaffected.
// v38: upright revolves (`RevolveSolid.upright`, vertical-axis lathe from the Sweep
// Editor); an absent flag reads as false, so v37 revolves keep their plan-axis lathe.
// v39: multi-section revolves (`RevolveSolid.sections`, each profile its own body +
// material); v38 files migrate their single `profileId` to one section on load.
// v40: named 3D style presets (`SceneModel.styles3d`) + an optional per-view
// reference (`View.style3dId`) — purely additive, absent-safe (views pass
// through verbatim; a missing collection defaults empty), no migration.
// v41: `RevolveSolid.baseOffset` (height offset above the level base) — additive,
// absent-safe (absent reads as 0), no migration.
// v42: `RevolveSolid.levelSpan`/`allLevels` (storey reach) — additive, absent-safe
// (absent = home storey only), no migration.
// v43: `View.camera3d` (saved 3D orbit camera for `3d` views) — additive,
// absent-safe (absent = no camera restore), no migration.
// v44: project-level `session` block (live cameras + viewport layout + active
// display context, restored on load) — additive, absent-safe (an old file
// simply restores nothing), no migration.
// v45: session gains the rest of the window arrangement (`showSettingsPanel`,
// `resourceWindows`) so the restored session is a complete Viewspace —
// additive, absent-safe, no migration.
// v46: per-instance `variables` on revolves + extrusions (named scalars driving
// a section's radial size / the sweep angle / the prism height, applied at
// body-derivation time) — additive, absent-safe (absent = none), no migration.
// v47: variables can drive an offset link's distance (`linkDistance` binding +
// `Link.distanceVariable` back-ref; placeRevolve carries intra-section parallel
// links) — additive, absent-safe, no migration.
// v48: variables gained multi-target `bindings` (replacing single `binding`;
// wrapped on load) and revolve-editor variables moved off individual regions
// onto the editor's model (`SceneModel.variables`, `regionRadius` target,
// optional `LinkVariableRef.ownerId`) — editor-space extrusion variables are
// hoisted on load (`hoistEditorVariables`).
// v49: placed revolves carry `source` ({editor spaceId, definition hash}) so
// editor edits propagate to instances on space switch — additive, absent-safe
// (absent = frozen copy, the pre-v49 behavior), no migration.
// v50: vertex ← edge links (`VertexOffsetLink`: a corner held at a driven
// distance from a reference edge) — additive (a new `links` type tag), no
// migration.
// v51: arcRadius/arcSweep variable targets + radius dimension type — additive
// (new VariableTarget cases + new dimType), no migration.
// v52: constructive fillet links (`filletLinks` + the `filletRadius` variable
// target) — a live rounded corner whose tangent points slide as the radius or
// neighbour walls change. Additive (new collection defaults empty + new target),
// no migration.
// v53: calculated variables (`Variable.expr` — an id-tokenised formula over
// sibling variables + global parameters). Additive (optional field), no migration.
// v54: variable limits (`Variable.min` / `Variable.max` — clamp the effective
// value, each a literal or a formula). Additive (optional fields), no migration.
// v55: `Variable.hidden` (keep a variable out of a placed solid's properties)
// + placement now carries EVERY editor variable, not only geometry-bound ones
// (so calculated vars evaluate on instances). Additive (optional field), no
// migration — a v54 file's variables just default to shown.
// v56: object editors (`Space.object`) — a Space that composes several primitives
// (extrusions + placed revolves + filled regions) into one placeable object;
// "Place Object" copies the members into a component instance (`Group`) that
// carries `Group.source` ({editor spaceId, definition hash}, absent = a plain
// group) and `Group.variables` (object-level scalars). Object variables can drive
// member positioning (`SceneModel.memberPlacements` + `memberOffsetX/Y/Z` /
// `memberRotation` targets) and alias member variables (`memberVariable` target).
// All additive/absent-safe (Space metadata round-trips verbatim; the new Group
// fields default to a plain group; memberPlacements defaults empty), no migration.
// v57: object-editor reference planes (`SceneModel.referencePlanes` — axis-aligned
// cross-view datums) + a drivable `planeOffset` variable target (an object variable
// positions the datum, symmetric with `linkDistance`). Additive/absent-safe (a
// missing collection defaults empty, new target), no migration.
// v58: parameters move from per-Space to project-global — every Space's
// `SceneModel.parameters` is kept as the SAME table (synced on Space activation/
// save; see `spaces.ts` + `store.ts` `exportJson`), plus `Parameter.originSpaceId?`
// (additive) for the `[Space]` provenance suffix. Migration: `mergeGlobalParameters`
// in `serialize.ts` unions every Space's parameters by id (ids are already globally
// unique) into one table, auto-suffixing any name collision — runs unconditionally
// (idempotent), not version-gated.
// v59: tilted extrusions (`Extrusion.tilt` — hinge + lean orientation) — additive,
// absent-safe (absent = upright), no migration. (Shipped without a constant bump;
// documented here retroactively.)
// v60: object-member focus mode (member tree + per-member ghost/focus session
// state) — additive/absent-safe, no migration. (Also shipped without a bump.)
// v61: imported external 3D models (`SceneModel.importedModels` — GLB/STL/OBJ
// flattened to an embedded base64 mesh + placement transform). Additive (an
// absent collection defaults empty), no migration. Textures (same version —
// v61 never shipped): geometry moved from one `mesh` to per-texture `parts`
// (+ `textures` pool, UV-capable EncodedMesh); a legacy `mesh` record is
// wrapped into a single untextured part on load.
// v62: imported-model def/instance split (`SceneModel.importedModelDefs`) — the
// heavy parts/textures payload moved off each placement onto one shared def per
// source file, so N copies cost one payload in the save (the online save has a
// hard byte limit). Migration: v61 records embedding parts/mesh mint a def on
// load (identical content — FNV rev — dedupes to one def). The VERSION BUMP is
// the forward guard: a pre-v62 build refuses a v62 file instead of silently
// dropping the defs collection and orphaning every placement.
// v64: section lines (`SceneModel.sectionLines` — plan markers for vertical cut
// planes, each driving a `View` of kind 'section' via `View.sectionLineId`).
// Additive/absent-safe (a missing collection defaults empty; views without
// `sectionLineId` keep the legacy flat projection), no migration. (v59 was
// already taken by tilted extrusions by the time this stream rebased onto
// main — renumbered from the original v59 to avoid a collision.)
// v65: statutory area classes (`Extrusion.areaClass` — living/garage/porch/
// outdoor/other; absent = 'living', so every pre-v65 solid keeps counting
// toward GFA exactly as before). Class-aware GFA in core/schedule/area.ts.
// Additive, no migration. First platform gap built from a reproduction-loop
// finding (ledger L1).
// v66: wall openings (`SceneModel.openings` — doors + windows anchored to
// wall baseline segments; stage 1 data spine, rendering later). Additive,
// absent-safe (missing collection defaults empty), no migration.
// v67: stairs (`SceneModel.stairs` — placed plan stairs: position/rotation/
// width/going/risers; plan symbology + palette; 3D body is a later stage).
// Additive, absent-safe, no migration.
// v68: per-building attribution (`Extrusion.building` — a free-text building
// label grouping GFA per dwelling; absent = unassigned). Built from the
// SEPP Housing cl.52(c) (secondary <= 60 m²)
// needs per-building GFA, which total/per-level/per-class could not express.
// Additive, no migration.
// v69: door styles (`WallOpening.doorStyle` — hinged/sliding/sectional plan
// symbology; absent = hinged) + roof-purposed solids (`Extrusion.roofPlan` —
// excluded from floor plans). Both from layer-3 visual findings V1/V2.
// Additive, no migration.
// v70: `View.groundAt` (elevation ground line read at a building face, V13).
// Additive, no migration.
// v71: documentation workspace data (fork spec §3.2): view folders, view
// presets (+ `View.settingsMode`/`viewPresetId`/`layerPresetId`), layer presets
// with lock (+ `Layer.locked`), sheet groups, `sheetOrder`, issue sets and
// `docSettings` on the model; stored `Sheet.number`/`groupId` and
// `Viewport.number`/`title`/`titleHidden`. Every collection is absent-safe
// (defaults empty). Migration (`stampDocNumbers`, version-gated < 71) writes
// each sheet's and drawing's number from today's positions (R-06), so every
// printed label stays byte-identical (M-INV-7).
// v72: the trace reference is a view setting (Alex 2026-11-08): `View.trace`,
// `ViewPreset.settings.trace` (absent = left to each view, like scale) and the
// working canvas's `SessionSnapshot.trace` / `itemTraces`. Migration
// (`migrateTraceRefs`, project-level, gated < 72) moves each Space's legacy
// `traceRef` onto the working canvas of that Space and, for the model, onto
// each of its 2D views (they all showed it), so opening a view keeps it.
// v73: plan view range (`Level.cutHeight` / `viewDepth` / `viewTop`) and plan
// regions (`SceneModel.planRegions`), read by the plan-cut display. Additive,
// absent-safe, no migration.
// v74: calculated parameters (`Parameter.expr`, id-tokenised, over other
// parameters only); `value` holds the last result. Additive, absent-safe, no
// migration; the bump keeps an older tab from typing over a calculated value.
// v75: `SolidOp.extrude` ('up' | 'down'): subtraction with upward / downward
// extrusion. Additive, absent-safe, no migration; an older build would cut plain.
// v76: a `SolidOp` target or operator may be a terrain (closed into a solid in
// the boolean pass; union with a terrain operator is refused). No migration;
// the bump keeps an older build from pruning those ops as dangling.
// v77: walls are stored as individual segments (one `Wall` per straight or
// curved run; `Wall.chainId` tags walls drawn as one chain). The load
// migration (`splitMultiRunWalls`) splits every multi-run wall in place and
// remaps openings, glue anchors and solid operations onto the runs' walls.
// v78: a stair stores its SEED as `Stair.builder` (stair builder registry id) +
// `Stair.params` (that builder's parameters); the flat width/going/risers of v67
// move into `params` of builder 'basic' (load migration `migrateStairSeeds`,
// idempotent). `Stair.cured` is reserved for baked geometry that keeps its seed.
// v79: builder 'basic' builds its body from parts (concrete with a waist soffit,
// tread plates, riser plates) and reads seven more `Stair.params` keys
// (`treadOn` / `riserOn` / `concreteOn`, `treadThickness`, `riserThickness`,
// `waist`, `nosing`). Additive, absent-safe (an absent key reads as its
// default), no migration; the bump keeps an older build from drawing these
// stairs with the one-box-per-step body.
// v80: stair height relations on the record (`Stair.baseOffset`, `topLinked`,
// `topLevelId`, `topOffset`, `height`) and builder 'basic' param `risersAuto`
// (the riser count follows the height and going until the user picks one),
// and builder 'basic' top joint `topType: 'taper'` (the waist runs on until it
// meets the slab soffit), which an older build reads as unknown and refuses.
// Additive, absent-safe (absent = the v79 stair: foot on the home storey, top
// linked to the next storey above, risers as stored), no migration.
// v81: doors and windows as object types. `WallOpening.typeId` + `values`
// (per-instance variable overrides), `SceneModel.openingTypes` (one snapshot
// model per referenced object type), `SpaceObject.host` (an object Space hosted
// as a door or window) and `SurfaceMaterial.opacity` (glass). Additive,
// absent-safe (absent = an untyped opening drawn as a plain hole), no migration.
// Also v81: object member arrays (`SceneModel.memberArrays`, the
// `memberArrayCount` / `memberArraySpacing` variable targets) and the 'count'
// variable unit. Absent = no copies.
// Also v81: member shapes, the `memberVertex` / `memberTilt` variable targets
// (a profile corner and a tilt driven by object variables), and a member's
// tilt line now moves with its placement offset. Absent = as before.
// Also v81: door styles 'double' and 'none', `SpaceObject.operation` and
// `OpeningObjectType.windowOperation`. Absent = as before.
// v82: section profiles (`SceneModel.sectionProfiles`, a seeded attribute table;
// UI: Profiles) and structural members (`SceneModel.structuralMembers`, beams and columns
// that reference a profile by `sectionProfileId`). Additive, absent-safe (a file
// without them seeds the profiles and has no members), no migration; the bump
// keeps an older build from dropping both tables on its next save.
// v83: roofs (`SceneModel.roofs`, `Roof`, `RoofEdge`): a footprint with one
// pitch, overhangs and per-edge gable flags; planes and parts derived on read.
// Additive, absent-safe (absent = no roofs), no migration; the bump keeps an
// older build from dropping the roofs of a file it saves back.
// v84: elevations are named views on the section engine (decision D3, gap
// G14). `SectionLine.marker` ('elevation' | 'interior'; absent = a section),
// `SectionLine.groundAt` (the ground line's distance from the marker line),
// `SectionLine.vCrop` and `SectionLine.levelId` (interior elevations). The
// load migration (`migrateLegacyElevations`, idempotent) turns every legacy
// lineless elevation or section view (the flat `elevationAxis` projection)
// into a section-engine view driven by an elevation marker placed around the
// building: axis 'x' becomes a south elevation, 'y' an east one, and a legacy
// `View.groundAt` becomes the marker's `groundAt`.
// v85: rooms (`SceneModel.rooms`, `Room`, `RoomFinishes`; gap G10) and the
// room schedule (`ScheduleAnno.table: 'rooms'`). A wall-bound room's outline is
// derived on read from the walls around its seed. Additive, absent-safe
// (absent = no rooms), no migration; the bump keeps an older build from
// dropping the rooms of a file it saves back.
// v86: annotations hosted on section and elevation views (gap G15).
// `DimensionAnno.hostViewId` and `TextAnno.hostViewId` name the view; the
// anchors and position are then that view's drawing-plane coordinates (h, v).
// Additive, absent-safe (absent = a plan annotation); the load drops a hosted
// annotation whose view is gone or has no section line, and the bump keeps an
// older build from drawing hosted notes on the plan at their (h, v) points.
// v87: roof plans (gap G02, roof stage 4). `View.roofPlan` turns a plan view
// into a roof plan (roof symbology, fall arrows, the storey's walls dashed);
// `View.roofPlanRl` adds the ridge and eave RLs. Additive, absent-safe (absent
// = a floor plan); the load keeps them only as `true` on a plan view. The bump
// keeps an older build from turning a roof plan back into a floor plan on save.
// v88: site surface classes (gap G26). `Extrusion.surfaceClass` and
// `TerrainRegion.surfaceClass` (deep soil, landscaped, permeable paving,
// impervious paving, driveway, pool, building footprint),
// `TerrainRegion.finishedLevel` (a flat design level for cut and fill) and the
// schedule tables 'roofCatchment' and 'cutFill'. Additive, absent-safe
// (absent = the v87 schedule: the open site counts as landscaped), no
// migration; the bump keeps an older build from dropping the classes.
// v89: slabs (gap G08). `SceneModel.slabTypes` (shared layer build-ups),
// `Extrusion.slabTypeId` (the layers' total is the slab thickness; a section
// fills each layer), `Extrusion.edgeOffset` (the outline's offset from its
// drawn line, applied to the stored outline), `Extrusion.stairwells` and
// `Stair.cutsSlabs` (a stair passing through a slab cuts its footprint out of
// it, derived on read). Additive, absent-safe, no migration; the load sets a
// typed slab's `height` to its type's total.
// v90: general object types (decision D4, gap G12). `SpaceObject.category`,
// `SpaceObject.planSymbol` and `SpaceObject.wallMount` on a type, the same three
// carried onto each placed object `Group`, and `Group.wallHost` (the wall a
// placed object stands against). Additive, absent-safe, no migration; the load
// drops malformed symbol items and a host whose wall is gone. The bump keeps
// an older build from dropping them on its next save.
// v91: sheets and print (gaps G19, G20, G31). `DocSettings.trueNorth` (degrees
// clockwise from plan up; absent = 0) and the per-drawing `Viewport.scaleBar` /
// `Viewport.northPoint` switches (absent = shown on plan drawings). Additive,
// absent-safe, no migration; the load normalizes a non-finite true north away
// and folds the angle into (-180, 180]. The bump keeps an older build from
// dropping the true north of a file it saves back.
// v92: walls trimmed to a roof (roof stage 5, decision D5). `Wall.topRoofId`
// names the roof whose underside the wall's top follows under its eave
// outline. Additive, absent-safe (absent = a flat-topped wall); the load drops
// a link to a missing roof, and the bump keeps an older build from drawing
// gable walls flat and dropping the link on its next save.
// v93: the planning envelope (gap G27). `Terrain.ground` ('finished' marks the
// designed ground; absent = existing) and `Terrain.envelope` (maximum height
// above natural ground and per-edge setbacks). Additive, absent-safe; the load
// drops malformed values (`normalizeTerrainEnvelope`), and the bump keeps an
// older build from dropping the envelope of a file it saves back.
// v94: levels on drawings (gap G16). Four annotation kinds: `levelMarker`
// and `levelDim` and `angleDim` hosted on section and elevation views, and
// `spotLevel` on plans. `DocSettings.datumOffset` sets the project datum
// (AHD of model z = 0) every RL adds. Additive, absent-safe (no level
// annotations, datum 0), no migration; the load drops a malformed record,
// and the bump keeps an older build from dropping the new kinds it cannot draw.
// v95: railings (`SceneModel.railings`, `Railing`, `RailingHost`; gap G07,
// decision D7). A path element with a height and a type (balusters, glass,
// solid), free on a storey or hosted on a stair flight side or a slab edge.
// Additive, absent-safe (absent = no railings), no migration; the load drops a
// record without a two-point path, and the bump keeps an older build from
// dropping the railings of a file it saves back.
// v96: wall types (`SceneModel.wallTypes`, `WallType`, `WallSkin`; gap G09).
// `Wall.wallTypeId` takes the skins and the total thickness from a type and
// `Wall.typeFlipped` lays them from the other face; the wall type schedule is
// `ScheduleAnno.table: 'wallTypes'`. Additive, absent-safe (absent = a plain
// wall of `thickness`), no migration; the load drops a `wallTypeId` naming no
// type. The bump keeps an older build from dropping the types on its next save.
// v97: the annotation kit (gaps G17, G18). `TextAnno.leaders`, the project
// keynote list (`SceneModel.keynotes`) with keynote tags and the 'keynotes'
// legend table, legend tables of fills, hatches and line types, revision
// clouds, and element tags on walls, openings, rooms, roofs, stairs and
// structural members with per-kind templates (`SceneModel.tagTemplates`).
// Additive, absent-safe, no migration; the load drops leaders without points,
// keynote tags whose keynote is gone, element tags whose element is gone and
// clouds with fewer than three points. The bump keeps an older build from
// dropping the new annotations of a file it saves back.
// v98: per-edge roof pitch and the straight-skeleton roof solver (roof stage
// 7). `RoofEdge.pitch` (radians) overrides the roof's pitch for one edge;
// `Roof.solver` may name 'roof-skeleton-2d@1', and a roof with no solver falls
// back to it when its footprint is not right-angled or an edge has its own
// pitch. Additive, absent-safe (absent = the roof's pitch); the load drops an
// edge pitch outside the solver's range. The bump keeps an older build from
// dropping the edge pitches of a file it saves back.
// v99: building parts (gap G11). `Extrusion.part` ('ceiling', 'ramp',
// 'footing') with `Extrusion.ramp` (run direction and the two heights; the
// tilt is derived from them) and `Extrusion.footing` (host wall or column,
// width and depth), and `View.partsPlan` ('ceiling' = a reflected ceiling
// plan, 'footing' = a footing plan). Ceilings and footings stay off floor
// plans. Additive, absent-safe, no migration; the load drops a part record
// that does not read and the bump keeps an older build from drawing ceilings
// and footings on floor plans.
// v100: shadow study (gap G21). `DocSettings.site` (latitude, longitude, UTC
// offset; absent = Sydney), `DocSettings.trueNorth` (degrees clockwise from
// plan up, shared with gap G20) and `View.shadowStudy` (a plan view that draws
// the ground shadows at one date and hour). Additive, absent-safe, no
// migration; the load drops an unreadable site or shadow time. The bump keeps
// an older build from dropping the site and the shadow diagrams on save.
// v101: roof parts (gap G04). `Roof.fascia`, `Roof.gutter` (quad or half-round,
// falling toward the downpipes), `Roof.soffit`, `Roof.downpipes` and
// `Roof.openings` (skylights hosted on a roof face, cutting a hole in its
// part), and object types of kind 'skylight' (`ObjectHostKind`). Additive,
// absent-safe, no migration; the load drops malformed parts. The bump keeps an
// older build from dropping the parts of a file it saves back.
// v102: turned stairs (gap G06). Two stair builders beside 'basic': 'quarter'
// (an L stair, `turnType` 'landing' or 'winders') and 'half' (a U stair with a
// landing), stored as `Stair.builder` + `Stair.params` like any seed. Additive,
// no migration; an older build reads the new ids as unknown and draws a
// placeholder while it keeps the seed, and the bump keeps it from saving over one.
// v103: schedules (gaps G24, G25). `ScheduleAnno.columns` (configurable
// columns), the tables 'finishes', 'drawings', 'planting' and 'materials',
// opening schedule data (`SpaceObject.spec` / `OpeningObjectType.spec` frame
// and glazing with U-value and SHGC, `WallOpening.spec` per-opening overrides,
// `WallOpening.remarks`) and `SurfaceMaterial.product`. Additive, absent-safe
// (absent = the v103 tables, no product data); the load drops malformed
// values. The bump keeps an older build from dropping the new fields on save.
// v104: site plan content (gap G38). `SiteMarkAnno` (annotation kind
// 'siteMark': driveway gradient arrows, stormwater pits, downpipes, pipe lines
// with fall labels, structural grid lines), `Wall.siteKind` (fence or
// retaining wall) and `View.siteLevels` (terrain contours and spot levels on
// a plan, on screen and in print). Additive, absent-safe, no migration; the
// load drops a site mark with an unknown kind or too few points, an unknown
// site kind and a `siteLevels` that is not `true` on a plan view. The bump
// keeps an older build from dropping the marks on its next save.
// v105: per-element plan display (Dev Note 54795db2). `planDisplay` on
// revolves, sweeps, lofts and imported models: 'projection' keeps the element
// out of the plan cut and draws its whole hidden-line projection instead.
// Additive, absent-safe (absent = follow the plan), no migration; the load
// drops any other value. The bump keeps an older build from dropping the
// setting of a file it saves back.
// v106: display order and text backgrounds (Dev Note 78e75d34). `drawOrder`
// on polylines, filled regions, text notes and dimensions orders them against
// each other and against the building model (Bring to Front / Send to Back);
// `TextAnno.background` / `backgroundPadding` and `DimensionAnno.textBackground`
// paint a background behind the text that hides what lies under it. Additive,
// absent-safe, no migration; the load drops a non-finite order and a
// background that is not a boolean. The bump keeps an older build from
// dropping the fields on its next save.
// v107: terrain section display and renovation fill background.
// `Terrain.sectionDisplay` (ground fill full, band or none; band depth; cut
// only; the cut line's own pen and line type) and `RenovationStyle.fillBackground`
// (an override colours a fill's hatch and its background apart). Additive,
// absent-safe, no migration; the load drops a malformed section display field.
// The bump keeps an older build from dropping them on its next save.
// v108: plan display by storey and on placed objects (Dev Note 54795db2).
// `planDisplayRules` (one storey or a storey range by id, each Cut or
// Projection; the first rule holding the plan's storey wins) on revolves,
// sweeps, lofts, imported models and groups, and `Group.planDisplay` (a placed
// object draws as one unit). Additive, absent-safe, no migration; the load
// drops a malformed rule and a rule naming a storey the file does not have.
// The bump keeps an older build from dropping the rules on its next save.
// v109: vector PDF underlays (Dev Note 29b1670f). `Reference.page` on a 'pdf'
// reference: the page it draws as vector line work, its bytes kept out of band
// like a DXF under `bytesKey` (the file's content hash, one copy per file), with
// `pageSize` and the page as a picture in `image` for a device without the
// bytes. Additive, absent-safe (absent = not drawn), no migration; the load
// drops a page that is not a positive whole number, a size that is not two
// positive numbers and a key that is not a non-empty string. Image references
// made from PDF pages before stay images. The bump keeps an older build from
// dropping the fields on its next save.
// v110: Example St print conventions as settings. `DimStyle.numberFormat`
// ('mm' = "9,264") and `DimStyle.textGap` (paper mm), `Sheet.pageBorder`
// (false = no page edge), `Level.showInSections` (false = no datum in
// sections and elevations), `DocSettings.datumLabel` ('rl-name' = "RL 13,000
// / FIRST FLOOR") and `View.heightPlane` (shown, pen, line type). Additive,
// absent-safe (absent = the v109 print), no migration; the load drops a value
// that does not read, a pen or line type the file lacks and a `heightPlane`
// off a section or elevation. The bump keeps an older build from dropping
// the settings on its next save.
// v111: schedules as project items (Dev Note 2726109b). `SceneModel.schedules`
// (a live table with its own spreadsheet view) and `Viewport.scheduleId` (a
// schedule placed on a sheet). Additive, absent-safe, no migration; the load
// drops a schedule whose table does not read and a schedule drawing whose
// schedule is gone. The bump keeps an older build from dropping them on save.
// v112: text boxes (Dev Note 6097d693). `TextAnno.boxProfileId` (a closed
// profile of plan edges the words wrap inside, overflow below at the lowest
// row's width) and `TextAnno.frame` (draw and print the outline). Additive,
// absent-safe (absent = a free note), no migration; the load drops a box
// naming a missing or open profile, or held by a hosted note, and a frame
// that is not a boolean. The bump keeps an older build from dropping the box
// on its next save.
// v113: a SolidOp target or operator may be a beam or column
// (structuralMembers id). No migration; the bump keeps an older build from
// pruning those ops as dangling.
// v114: the schedule builder (Dev Note 2726109b). `ProjectSchedule.table`
// and `.columns` give way to `definition` (sources, conditions in AND / OR
// groups, ordered columns, sort, grouping with subtotals, itemize, totals)
// or, for the calculated area, roof catchment and cut and fill tables,
// `report` (both may be set: the report shows, the definition is parked).
// Renamed column heads live in `definition.headings`. Migration: a v111 schedule of a listing table (openings, rooms,
// finishes, drawings, planting, materials, wall types, keynotes) loads as the
// definition that lists the same rows (`definitionForTable`); its columns
// carry over. The bump keeps an older build from dropping the definitions.
// v115: one view list (Alex 2026-12-08). A 2D drawing's views move from the
// drawing's own model into the model's `views` with `View.itemId` naming the
// drawing, so they sit in folders and list beside every other view. The load
// moves them (ids kept; a view in preset or inherit mode is baked to manual
// first, since its folder and presets stay behind) and is idempotent. The
// bump keeps an older build from losing them on its next save.
// v116: material textures. `SceneModel.textures` (the image pool, one
// `TextureAsset` per distinct image, saved as binary parts) and
// `SurfaceMaterial.texture` (which image and the size one repeat covers).
// Additive and absent-safe: an older file loads with an empty pool. The
// reserved `SurfaceMaterial.textureRef` was never written and is dropped. The
// bump keeps an older build from dropping the pool on its next save.
// v117: the stringer stair (Requests 72245f93). A stair builder 'stringer'
// beside 'basic', 'quarter' and 'half': a straight flight of open slab treads
// on posts and one or two steel stringers, stored as Stair.builder + Stair.params
// like any seed. Additive, no migration; an
// older build reads the new id as unknown and draws a placeholder while it
// keeps the seed, and the bump keeps it from saving over one.
// v118: free doors and windows (Requests cb9573c0). A `WallOpening` may stand
// with no host wall: `free` (centre point, angle, nominal depth) plus its own
// `levelId`, `layerId` and `renovation`, sill and head above its storey floor.
// Additive, absent = wall-hosted, no migration. The bump keeps an older build
// from loading a free opening and dropping it at its first edit.
// v119: free forms (`SceneModel.freeforms`, `Freeform`): polygon meshes drawn
// and pushed or pulled in the 3D view, vertices in world mm. Additive,
// absent-safe (absent = none), no migration; the load drops a broken face, a
// record left with no face and a storey that is gone. The bump keeps an older
// build from dropping the free forms of a file it saves back.
// v120: the materials of door, window and skylight types are project materials
// (Requests bd7e64b2). `OpeningObjectType.materials` links each material of a
// type's snapshot to one in `SceneModel.materials`, which the parts draw with.
// The load links the types of an older file, adding the materials it lacks
// (equal ones once). The bump keeps an older build from dropping the links
// and drawing the type's own colours again.
// v124: plants (`SceneModel.plants`, `Plant`) and planting areas
// (`SceneModel.plantingAreas`, `PlantingArea`: an outline and a recipe, its
// plants derived on read). Additive, absent-safe (absent = none), no
// migration: placed landscape objects stay as they are. The load drops a
// plant with no finite position or no positive size and an area with no
// usable outline. Where the user chose it, both say whether they stand on the
// terrain or on their storey (`Plant.ground`, `PlantingArea.standsOn`; absent =
// on a slab of their storey, else the terrain, else the storey). The bump keeps an older build
// from dropping both tables on its next save.
// v121: stringer stairs with three stringers, long cross risers and a level
// foot, a first riser and a top tread of their own size and a top tread flush
// with the arrival floor (params of builder 'stringer', absent = as before),
// and a material for each part of any stair (`Stair.materials`). Additive, no
// migration; the load drops a link to a material the file lacks. The bump
// keeps an older build from drawing a placeholder for such a stair and from
// dropping its materials on its next save.
// v123: the light of a 3D style (`Style3D.light`: daylight or studio, the sun's
// date and hour or a fixed sun, clouds, exposure, tone mapping, effects, bloom)
// and the lens of a saved 3D camera (`ViewCamera3D.fov`, `.shift`). Additive,
// absent-safe (absent = the browser's own light, 45 degrees, no shift), no
// migration; the load drops a value that does not read. The bump keeps an
// older build from dropping a view's look on its next save.
// v122: material finish (`SurfaceMaterial.reflection`, `clearCoat`,
// `clearCoatRoughness`, `glow`, `tint`) and the surface maps of a material's
// texture (`MaterialTexture.maps`, `normalScale`, `directX`; the colour image
// `textureId` is optional beside them). The images live in the same pool.
// Additive, absent-safe, no migration; the load drops a value that does not
// read and a map whose image is gone. The bump keeps an older build from
// pruning the map images of a file it saves back.
// v125: the finish of imported glTF parts (`ImportedModelPart.finish`,
// `material`, `tint`): metalness, roughness, clear coat, glass, own light and
// the normal, metal and roughness, occlusion and emissive images in the def's
// texture list. Additive, absent-safe, no migration; a part without them draws
// with its placement's material and keeps its def's `rev`; the load drops a
// value that does not read. The bump keeps an older build from drawing such a
// part without its finish and saving it back.
// with its placement's material and keeps its def's `rev`. The bump keeps an
// older build from drawing such a part without its finish and saving it back.
// v126: lamps (`SceneModel.lamps`, `Lamp`): a point, spot or line light with
// its height, output, colour temperature and aim. Additive, absent-safe
// (absent = none), no migration. The load drops a lamp with no finite
// position and gives an unusable value its default. The bump keeps an older
// build from dropping the table on its next save.
// v127: the vertex normals of imported glTF models (`EncodedMesh.normals`,
// three bytes a vertex), which the 3D view draws with instead of making them
// from the triangles. Additive, absent-safe, no migration; a model without them
// draws as before and keeps its def's `rev`. The bump keeps an older build from
// drawing such a part, whose vertices are split at its creases, as if it had none.
// With it: `SurfaceMaterial.cloth` (see-through cloth instead of glass) and
// `finishSet` (the starting roughness chosen as a finish), of a glTF part's
// finish `cloth` and the numbers its file leaves open (`unset`), and
// `ImportedModel.cloth`, glass or cloth by source material. All absent-safe:
// without them a see-through material is glass, as it was.
// v128: see-through glass in a section or elevation view
// (`View.seeThroughGlass`). Additive, absent-safe, no migration: absent draws
// glass as a solid pane, so a drawing made before prints as it did. The load
// drops a value that does not read. The bump keeps an older build from saving
// the project back as its own and drawing such a view with solid glass.
// v129: a 3D view on a sheet as a picture (`Viewport.picture`, the images in
// `SceneModel.pictures`), and the point of a drawing at the middle of its
// frame (`Viewport.center`). Additive, absent-safe, no migration: a drawing
// without a centre point is placed as before and gets one with the next edit.
// The load drops a picture that does not read or that no drawing names. The
// bump keeps an older build from dropping the pictures on its next save and
// from sliding the drawings across their sheets.
export const SCHEMA_VERSION = 129;

/** The id of the seeded default section profile (every model has it; it cannot be deleted). */
export const DEFAULT_SECTION_PROFILE_ID = 'sp-default';

/** The id of the seeded default text style (every model has it). */
export const DEFAULT_TEXT_STYLE_ID = 'text-default';

/** The id of the seeded default dimension style (every model has it). */
export const DEFAULT_DIM_STYLE_ID = 'dim-default';

/** The id of the seeded default stair style (every model has it). */
export const DEFAULT_STAIR_STYLE_ID = 'stair-default';

/** Seeded renovation filter ids. The first ("Existing Plan") is undeletable. */
export const DEFAULT_RENO_FILTER_ID = 'reno-existing';
export const RENO_FILTER_DEMOLITION_ID = 'reno-demolition';
export const RENO_FILTER_AFTER_DEMO_ID = 'reno-after-demo';
export const RENO_FILTER_PROPOSED_ID = 'reno-proposed';
