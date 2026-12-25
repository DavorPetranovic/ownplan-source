/**
 * Stair builder registry (v78): the contracts. A stair record stores only its
 * SEED (`Stair.builder` + `Stair.params`) and its placement; a builder turns
 * the seed into geometry in the STAIR FRAME (origin = `position`, +x =
 * `rotation`, z = 0 at the home storey) and core places it (resolve.ts).
 * Nothing here is ever persisted.
 *
 * Pure core: imports only `../types`, `../geometry/vec2` and the `MeshData` type.
 */
import type { Vec2 } from '../geometry/vec2';
import type { MeshData } from '../mesh/extrude';
import type { Stair, StairParams, StairPart } from '../types';

/** What a builder may know about the storeys; everything else is in its params. */
export interface StairSite {
  /** Z of the stair's foot (mm): home storey elevation + the stair's base offset. */
  baseZ: number;
  /**
   * The stair height from its foot to its top (mm): the linked storey + top
   * offset - baseZ, else the stair's own `height`. null = no height known
   * (the builder's default applies). Named for v67-v79, when it was always
   * the rise to the next storey.
   */
  storeyRise: number | null;
}

export type { StairPart };

/** Stair-frame triangle mesh in plain doubles (core places it and converts to Float32). */
export interface StairLocalMesh {
  positions: number[];
  indices: number[];
  /** Absent = a body with no part breakdown. */
  part?: StairPart;
}

/** One placed body mesh and the part it stands for. */
export interface StairPartMesh {
  part?: StairPart;
  mesh: MeshData;
}

export interface StairPlan {
  /** Rings drawn as closed outlines (the consumer closes them). 'basic': one 4-point ring. */
  outlines: Vec2[][];
  /** Nosing lines. */
  treads: [Vec2, Vec2][];
  /** UP arrow strokes (always drawn, also in plan-cut mode). */
  arrow: [Vec2, Vec2][];
  /**
   * Walking line: a polyline from the foot to the top, with no head. A stair
   * style draws its arrow from it (head, start mark, the part past the break).
   * Absent = `arrow` is drawn as it is.
   */
  walk?: Vec2[];
  /** Flight width (mm) for sizing the arrow head. Absent = the first outline's extent across the walking line, which is the whole stair on a turned one. */
  flightWidth?: number;
  /** Pick area (later: slab opening). A point inside any ring hits. 'basic': [outlines[0]]. */
  footprint: Vec2[][];
}

/** Where a stair meets the plan cut: the break line and the lower part's plan ring. */
export interface StairPlanBreak {
  /** The diagonal break line across the flight. */
  line: [Vec2, Vec2];
  /** The flight's plan from its foot up to the break line, 1 mm oversize. */
  lower: Vec2[];
}

export interface StairMetrics {
  risers: number;
  rise: number;
  riserHeight: number;
  runLength: number;
  /**
   * Set when the risers or the goings are not all alike (stair frame, z from
   * the foot): the line over the nosings from the first riser line to the
   * arrival edge, the going of every tread but the top one, and the tread
   * count. Absent = one straight line, `risers` equal risers and goings.
   */
  pitch?: { nosings: Vec2[]; going: number; treads: number };
}

export interface StairDiagnostic {
  rule: string;
  message: string;
  /** 'warning' = shown on the stair's Properties card (a value outside a code range). Absent = a note for tools and tests. */
  level?: 'warning';
}

/** Builder output, STAIR FRAME. */
export interface StairLocal {
  plan: StairPlan;
  /** Solid body, built on call, one closed mesh per part; [] = no body (degenerate, or every part off). */
  body(): StairLocalMesh[];
  /**
   * The body a plan projects from above, when it is not `body()`: a builder
   * whose connections reach past its plan symbol (a slab piece carried into the
   * arrival floor) gives the flight without them here, so the plan cut draws
   * what the symbol and print draw. Absent = `body()`.
   */
  planBody?(): StairLocalMesh[];
  /** Break for a cut `h` mm above the stair base; null = the cut misses the stair. */
  breakAt(h: number): StairPlanBreak | null;
  metrics: StairMetrics;
  diagnostics?: StairDiagnostic[];
}

export interface StairBuilder<P extends StairParams = StairParams> {
  readonly id: string;
  readonly label: string;
  /** Bump when resolve() output changes for the same params (future cache key, cured seedRev). */
  readonly rev: number;
  /** Fresh params for a new stair (new object per call). */
  defaults(): P;
  /** Tolerant read of stored params: absent key = default, wrong type = null. No range checks. Never throws. */
  parse(raw: unknown): P | null;
  /** Edit gate: false = the edit is refused (no-op). */
  valid(p: P): boolean;
  /** Pure in (p, site). Never sees position or rotation. */
  resolve(p: P, site: StairSite): StairLocal;
  /**
   * Params a stored seed takes on its site (v80): a value that follows the
   * stair height, such as an automatic riser count. Null = nothing to change.
   * Run on every model commit (`fitStairsToSites`) and on placement. Absent =
   * the builder has no such value.
   */
  fitToSite?(p: P, site: StairSite): P | null;
  /** One line for the palette note. */
  summary(p: P): string;
}

/** WORLD result: the only thing plan, pick, plan cut, section and 3D read. Never persisted. */
export interface ResolvedStair {
  /** Where the geometry came from. A later stage adds 'cured'. */
  source: 'seed' | 'placeholder';
  /** The stored builder id (also when this build does not know it). */
  builder: string;
  /** World plan coordinates, eager. */
  plan: StairPlan;
  /** World frame body meshes with their part, built on first call and kept; [] = no body. */
  parts(): StairPartMesh[];
  /** The meshes of `parts()` in the same order; the same array on every call. */
  meshes(): MeshData[];
  /**
   * The meshes the plan cut projects from above: `meshes()` (the same array)
   * unless the builder gives a plan body of its own. Kept after the first call.
   */
  planMeshes(): MeshData[];
  /** `cutZ` = world height. */
  planBreak(cutZ: number): StairPlanBreak | null;
  metrics: StairMetrics & { baseZ: number };
  diagnostics: StairDiagnostic[];
}

/**
 * A stair's SEED on its own: the builder id and that builder's parameters. A
 * placed stair carries one (`Stair.builder` + `Stair.params`); so does the Stair
 * tool, for the stair it places next.
 */
export type StairSeed = Pick<Stair, 'builder' | 'params'>;

/** The seed as this build understands it. */
export type StairSeedRead =
  | { status: 'ok'; builder: StairBuilder; params: StairParams }
  | { status: 'unknown-builder' }
  | { status: 'unreadable-params'; builder: StairBuilder };

/** Common fields editable through updateStair. The seed is not in this type on purpose. */
export type StairPatch = Partial<
  Pick<
    Stair,
    | 'name'
    | 'rotation'
    | 'position'
    | 'layerId'
    | 'renovation'
    | 'styleId'
    | 'baseOffset'
    | 'topLinked'
    | 'topLevelId'
    | 'topOffset'
    | 'height'
    | 'cutsSlabs'
    | 'materials'
  >
>;
