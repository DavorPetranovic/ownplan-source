/**
 * Opening catalog authoring kit (v81, doors and windows as object types).
 *
 * An author describes a door or window type as data plus formulas
 * ({@link defineOpeningType}); the kit turns it into an ordinary hosted object
 * Space (see openingTypes.ts) with the same machinery the starter library and
 * Add Frame use. Every size and offset is a hidden calculated variable whose
 * formula is the author's, so each part follows its formulas when Width,
 * Height or WallThickness change on an opening.
 *
 * The frame (hostFrame.ts): origin at the hinge-side jamb, on the wall centre
 * line, at sill level. +X runs along the opening from that jamb (0 .. Width),
 * +Y runs across the wall toward the swing side (the wall faces are at
 * y = -WallThickness / 2 and y = +WallThickness / 2), +Z runs up from the sill
 * (0 .. Height).
 *
 * Three part shapes, each one extrusion member:
 *  - a box: drawn at the editor origin, sized by two parallel links (length
 *    along X, depth along Y) and a `memberHeight` binding, brought home by
 *    `memberOffsetX/Y/Z` bindings;
 *  - a section: a closed polygon whose corners are formulas, extruded along X,
 *    Y or Z. Its corners are `memberVertex` bindings. A section along Z is a
 *    plain plan profile; a section along X or Y is built as the plumb solid
 *    that a 90 degree lean (`Extrusion.tilt`, driven by `memberTilt`
 *    bindings) stands up into place, so every consumer of a tilted extrusion
 *    (3D, sections, elevations, the opening resolver) draws it unchanged;
 *  - a slope: a straight bar between two points of the leaf (X-Z) plane, a
 *    section along Y whose four corners the kit writes.
 * A tilt turns any part about a horizontal line parallel to X or Y: a lean
 * whose line and angle are `memberTilt` bindings. A tilt about the axis a
 * section runs along adds to that section's lean; a tilt about the other
 * horizontal axis turns its polygon in its own plane.
 *
 * A hinge turns a part about a vertical axis through any plan point: the
 * member is rotated about the editor origin (`memberRotation`, the only pivot
 * the pipeline has) and its offset is the hinge point plus the rotated base
 * point, hinge + R(angle) * (base - hinge), written with the formula
 * language's sin and cos. Positive angles turn +X toward +Y. The member's
 * placement carries its tilt line and its array direction, so a tilt happens
 * in the leaf's own frame and the hinge swings the tilted leaf.
 *
 * Pure, except {@link buildOpeningTypeInModel}, which mutates the editor model
 * inside a store commit.
 */
import {
  compileExpr,
  createPolygonProfile,
  detectOffset,
  evalExpr,
  makeId,
  parseExpr,
  reservedKey,
  OPENING_RESERVED,
  MAX_MEMBER_ARRAY_COUNT,
  DOOR_STYLES,
  WINDOW_OPERATIONS,
  isOperationOfKind,
  type Id,
  type OpeningOperation,
  type SceneModel,
  type Unit,
  type Variable,
  type VariableTarget,
} from '@core/index';

/** A number, or a formula over Width, Height, WallThickness, OpenAngle, OpenSlide and the type's own variables. */
export type Expr = number | string;

export interface CatalogVariable {
  /** Set per opening unless hidden or calculated. Names with spaces are written [Like This] in formulas. */
  name: string;
  /** The default (for a calculated variable, a fallback only). */
  value: number;
  unit?: Unit;
  /** A formula makes the variable calculated (read-only, never on the card). */
  expr?: string;
  /** Floor and ceiling applied to the value on every read. */
  min?: Expr;
  max?: Expr;
  /** Kept off the card and out of the Object Editor's main list (a calculated intermediate). */
  hidden?: boolean;
  /**
   * On the opening's card, next to OpenAngle (at most {@link MAX_CARD_VARIABLES}).
   * Every other plain variable sits in the card's folded Settings group, and all
   * of them stay editable in the Object Editor.
   */
  card?: boolean;
}

/** Plain variables a type may put on the opening's card besides OpenAngle. */
export const MAX_CARD_VARIABLES = 3;

export interface CatalogMaterial {
  /** What parts name in `material`. */
  key: string;
  name: string;
  /** CSS hex, e.g. '#7a4b2a'. */
  color: string;
  /** 0..1, absent = 1 (opaque); glass about 0.3. */
  opacity?: number;
  roughness?: number;
  metalness?: number;
}

/**
 * Turn a part by `angle` degrees about a horizontal line parallel to `axis`
 * through `at`: for axis 'x', `at` is [y, z] and a positive angle turns +Y
 * toward +Z (the bottom of a sash hung from its head swings toward +Y); for
 * axis 'y', `at` is [x, z] and a positive angle turns +Z toward +X.
 */
export interface CatalogTilt {
  axis: 'x' | 'y';
  at: [Expr, Expr];
  angle: Expr;
}

/** A straight bar in the leaf (X-Z) plane: its centre line runs from `from` to `to` ([x, z] each). */
export interface CatalogSlope {
  from: [Expr, Expr];
  to: [Expr, Expr];
  /** Bar width measured square to its centre line (mm). */
  width: Expr;
  /**
   * How the ends are cut: 'horizontal' (default; level cuts through `from`
   * and `to`, so a brace sits flat on the ledges or rails it runs between) or
   * 'vertical' (plumb cuts, for a bar that ends against stiles).
   */
  ends?: 'horizontal' | 'vertical';
}

/**
 * A closed polygon extruded along one axis. Its corners are [u, v] pairs in
 * the plane square to `along`: along 'x' they are [y, z], along 'y' [x, z],
 * along 'z' [x, y]. The extent along `along` is the part's own `x`, `y` or `z`.
 */
export interface CatalogSection {
  along: 'x' | 'y' | 'z';
  points: [Expr, Expr][];
}

interface PartCommon {
  /** Unique within the type. */
  name: string;
  /** A material key. */
  material: string;
  /** Copies of the part, copy i shifted by i * spacing along the axis (count rounded, 0 = none). */
  array?: { axis: 'x' | 'y' | 'z'; count: Expr; spacing: Expr };
  /** Turn the part (and its copies) by `angle` degrees about the vertical line through [x, y]. */
  hinge?: { about: [Expr, Expr]; angle: Expr };
  /** Turn the part (each copy about its own shifted line) about a horizontal line. */
  tilt?: CatalogTilt;
}

/** An axis-aligned box: from and to along each axis (mm). `to` must exceed `from` at every size. */
export interface CatalogBoxPart extends PartCommon {
  x: [Expr, Expr];
  y: [Expr, Expr];
  z: [Expr, Expr];
  slope?: never;
  section?: never;
}

/** A sloped bar: `slope` in the leaf plane, `y` its thickness. */
export interface CatalogSlopePart extends PartCommon {
  slope: CatalogSlope;
  y: [Expr, Expr];
  x?: never;
  z?: never;
  section?: never;
}

/** A profile section: `section`, plus the range along its axis (`x`, `y` or `z`, matching `section.along`). */
export interface CatalogSectionPart extends PartCommon {
  section: CatalogSection;
  x?: [Expr, Expr];
  y?: [Expr, Expr];
  z?: [Expr, Expr];
  slope?: never;
}

export type CatalogPart = CatalogBoxPart | CatalogSlopePart | CatalogSectionPart;

export interface OpeningTypeSpec {
  /** File name without .ts; lowercase letters, digits and dashes. */
  id: string;
  /** The Space name (also how a second add finds it). */
  name: string;
  /**
   * 'skylight' (v101): hosted by a roof face. The frame is the window's laid on
   * the slope: X along the eave, Z up the slope from the low edge, Y square to
   * the roof (its faces at y = -WallThickness / 2 and y = +WallThickness / 2,
   * +Y the weather side). Width and Height are the hole's size on the slope.
   */
  kind: 'door' | 'window' | 'skylight';
  /**
   * How the type operates. A door's operation draws its plan symbol: 'hinged'
   * (one leaf and arc, hinged at x = 0), 'double' (a leaf and arc on each
   * jamb), 'sliding', 'sectional' or 'none' (a cased opening or fixed panel,
   * jambs only). A window's is recorded on the type: 'fixed', 'casement',
   * 'awning', 'sliding', 'double-hung' or 'louvre'. Absent = hinged for a door.
   */
  operation?: OpeningOperation;
  /** The size the photo shows (mm). `sill` defaults to 0 for a door and 900 for a window. */
  nominal: { width: number; height: number; wallThickness: number; sill?: number };
  /** Sizes the design accepts (mm); the flex test and the demo clamp into it. */
  range?: { width?: [number, number]; height?: [number, number] };
  /** Where the reference photo came from. */
  source: { page: string; note?: string };
  variables?: CatalogVariable[];
  materials: CatalogMaterial[];
  parts: CatalogPart[];
  /** Part names allowed outside the hole in X or Z (sills, casings, shutters). */
  overhang?: string[];
}

export const KIT_BRAND = 'opening-type@1' as const;

/** Raise when the kit builds a definition differently (it enters every definition's revision). */
export const KIT_BUILD = 2;

/**
 * The revision of a definition: a short hash of everything the kit builds
 * from (the spec's JSON and {@link KIT_BUILD}). A project type records it, and
 * the catalog offers an update when the type file or the kit has changed since.
 */
export const definitionRevision = (def: OpeningTypeSpec): string => {
  const s = `${KIT_BUILD}|${JSON.stringify(def)}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 + c, 0x5bd1e995) ^ (h2 >>> 13);
  }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
};

export type OpeningTypeDefinition = Readonly<OpeningTypeSpec> & { readonly kit: typeof KIT_BRAND };

export const isOpeningTypeDefinition = (x: unknown): x is OpeningTypeDefinition =>
  !!x && typeof x === 'object' && (x as { kit?: unknown }).kit === KIT_BRAND;

/** The reserved names a formula may use, by kind (OpenAngle on a window only when declared). */
const RESERVED_NAMES = ['Width', 'Height', 'WallThickness'] as const;
const OPEN_ANGLE = 'OpenAngle';
/** The slide of a sliding panel (mm), per opening like OpenAngle; 0 in sections and elevations. */
const OPEN_SLIDE = 'OpenSlide';
/** Operations whose types get OpenSlide without declaring it. */
const SLIDING_OPERATIONS: readonly string[] = ['sliding', 'double-hung'];

/** True when a definition has OpenSlide: declared, or a sliding or double-hung operation. */
export const hasOpenSlide = (def: Pick<OpeningTypeSpec, 'operation' | 'variables'>): boolean =>
  SLIDING_OPERATIONS.includes(def.operation ?? '') || (def.variables ?? []).some((v) => reservedKey(v.name) === OPENING_RESERVED.openSlide);

/** A declared name as the formulas know it: the reserved spellings normalised. */
const canonicalName = (name: string): string => {
  const k = reservedKey(name);
  return k === OPENING_RESERVED.openAngle ? OPEN_ANGLE : k === OPENING_RESERVED.openSlide ? OPEN_SLIDE : name;
};

/** The smallest size a box (or a section's run) is ever built at (mm), so a bad formula never collapses a solid. */
export const MIN_BOX = 1;

/** The default sill of a kind when the nominal names none (mm). */
export const defaultSill = (def: Pick<OpeningTypeSpec, 'kind' | 'nominal'>): number =>
  def.nominal.sill ?? (def.kind === 'window' ? 900 : 0);

/** The part's shape. */
export const partShape = (p: CatalogPart): 'box' | 'slope' | 'section' => (p.slope ? 'slope' : p.section ? 'section' : 'box');

// --- Formulas ----------------------------------------------------------------

/** A number as formula source the tokenizer accepts (no exponent form). */
const numSrc = (n: number): string => {
  if (Math.abs(n) < 1e-9) return '0';
  const s = String(Number(n.toFixed(6)));
  return n < 0 ? `(${s})` : s;
};

/** The names a definition's formulas may reference, in declaration order. */
const knownNames = (def: OpeningTypeSpec): string[] => {
  const own = (def.variables ?? []).map((v) => v.name);
  const hasOpen = def.kind === 'door' || own.some((n) => reservedKey(n) === OPENING_RESERVED.openAngle);
  const reserved = (n: string) => reservedKey(n) === OPENING_RESERVED.openAngle || reservedKey(n) === OPENING_RESERVED.openSlide;
  return [...RESERVED_NAMES, ...(hasOpen ? [OPEN_ANGLE] : []), ...(hasOpenSlide(def) ? [OPEN_SLIDE] : []), ...own.filter((n) => !reserved(n))];
};

/** Compile `e` to stored form against `resolve`, or throw naming `where`. */
export const compileOrThrow = (defId: string, where: string, e: Expr, resolve: (name: string) => string | undefined): string => {
  if (typeof e === 'number') {
    if (!Number.isFinite(e)) throw new Error(`opening type "${defId}": ${where} is not a finite number (${e}).`);
    return numSrc(e);
  }
  if (typeof e !== 'string') throw new Error(`opening type "${defId}": ${where} must be a number or a formula string.`);
  const out = compileExpr(e, resolve);
  if ('error' in out) throw new Error(`opening type "${defId}": ${where} formula "${e}": ${out.error}`);
  return out.src;
};

// --- Geometry (pure) -------------------------------------------------------------

type V2 = [number, number];
type V3 = [number, number, number];

/**
 * The four corners [x, z] of a slope bar: horizontal ends give
 * from - h, from + h, to + h, to - h along X with h = width * length / (2 * rise);
 * vertical ends give from - k, to - k, to + k, from + k along Z with
 * k = width * length / (2 * run). The kit's formulas are the same.
 */
export const slopeCorners = (from: V2, to: V2, width: number, ends: 'horizontal' | 'vertical' = 'horizontal'): V2[] => {
  const dx = to[0] - from[0];
  const dz = to[1] - from[1];
  const len = Math.hypot(dx, dz);
  if (ends === 'vertical') {
    const k = (width * len) / (2 * Math.max(Math.abs(dx), 0.001));
    return [
      [from[0], from[1] - k],
      [to[0], to[1] - k],
      [to[0], to[1] + k],
      [from[0], from[1] + k],
    ];
  }
  const h = (width * len) / (2 * Math.max(Math.abs(dz), 0.001));
  return [
    [from[0] - h, from[1]],
    [from[0] + h, from[1]],
    [to[0] + h, to[1]],
    [to[0] - h, to[1]],
  ];
};

/** Signed area of a polygon (positive counter-clockwise). */
export const polygonArea = (pts: V2[]): number => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

/** Why a polygon cannot be a solid's section (null when it can): too few corners, non-finite, no area, or crossing edges. */
export const polygonFault = (pts: V2[]): string | null => {
  if (pts.length < 3) return 'needs at least 3 corners';
  if (!pts.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return 'has a corner that does not evaluate';
  if (Math.abs(polygonArea(pts)) < 1) return 'has no area';
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) return `corners ${i} and ${(i + 1) % n} coincide`;
  }
  const orient = (p: V2, q: V2, r: V2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue; // neighbours share a corner
      const [a, b, c, d] = [pts[i], pts[(i + 1) % n], pts[j], pts[(j + 1) % n]];
      const d1 = orient(a, b, c);
      const d2 = orient(a, b, d);
      const d3 = orient(c, d, a);
      const d4 = orient(c, d, b);
      if (((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9)))
        return `edges ${i} and ${j} cross`;
    }
  return null;
};

/** A section corner [u, v] at run w along `along`, in x, y, z. */
const sectionPoint = (along: 'x' | 'y' | 'z', u: number, v: number, w: number): V3 =>
  along === 'x' ? [w, u, v] : along === 'y' ? [u, w, v] : [u, v, w];

/** A point turned by a tilt (degrees, about its horizontal line). */
export const tiltPoint = (q: V3, t: { axis: 'x' | 'y'; at: V2; angle: number }): V3 => {
  const rad = (t.angle * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  if (t.axis === 'x') {
    const dy = q[1] - t.at[0];
    const dz = q[2] - t.at[1];
    return [q[0], t.at[0] + dy * c - dz * s, t.at[1] + dy * s + dz * c];
  }
  const dx = q[0] - t.at[0];
  const dz = q[2] - t.at[1];
  return [t.at[0] + dx * c + dz * s, q[1], t.at[1] - dx * s + dz * c];
};

// --- Pure evaluation -----------------------------------------------------------

export interface HostSize {
  width: number;
  height: number;
  thickness: number;
}

/** One part evaluated at a size: its shape as the formulas give it, before tilt, hinge and array. */
export interface EvaluatedPart {
  name: string;
  material: string;
  shape: 'box' | 'slope' | 'section';
  /** A box's extents; for a slope or section, the extents of its untilted solid. */
  x: [number, number];
  y: [number, number];
  z: [number, number];
  /** Slope and section: the axis the polygon runs along, its corners [u, v] and its run (from, to). */
  along?: 'x' | 'y' | 'z';
  points?: V2[];
  range?: [number, number];
  /** Slope: how its ends are cut. */
  ends?: 'horizontal' | 'vertical';
  /** Horizontal tilt (degrees about its line), absent without one. */
  tilt?: { axis: 'x' | 'y'; at: V2; angle: number };
  /** Hinge turn (deg) and its plan pivot; 0 and [0, 0] without a hinge. */
  angle: number;
  pivot: [number, number];
  /** Copies drawn (1 without an array; 0 draws nothing). */
  count: number;
  axis: 'x' | 'y' | 'z';
  spacing: number;
}

export interface EvaluateOptions {
  /** OpenAngle and OpenSlide forced to 0, as sections, elevations and the flex test draw it. */
  closed?: boolean;
  /** Overrides of the type's own variables, by name. */
  values?: Record<string, number>;
}

/** The axis-aligned extents of a section's untilted solid. */
const sectionExtents = (along: 'x' | 'y' | 'z', pts: V2[], range: [number, number]): Pick<EvaluatedPart, 'x' | 'y' | 'z'> => {
  const us = pts.map((p) => p[0]);
  const vs = pts.map((p) => p[1]);
  const u: [number, number] = [Math.min(...us), Math.max(...us)];
  const v: [number, number] = [Math.min(...vs), Math.max(...vs)];
  return along === 'x' ? { x: range, y: u, z: v } : along === 'y' ? { x: u, y: range, z: v } : { x: u, y: v, z: range };
};

/**
 * Evaluate every variable and part formula of a definition at a host size,
 * without the store. Mirrors the store's evaluation (calculated variables,
 * limits, OpenAngle and OpenSlide forced to 0 when closed); the flex test
 * compares the two.
 */
export const evaluateDefinition = (
  def: OpeningTypeSpec,
  host: HostSize,
  opts: EvaluateOptions = {},
): { variables: Record<string, number>; parts: EvaluatedPart[] } => {
  const { variables, parts } = evaluateSpec(def, knownNames(def), { Width: host.width, Height: host.height, WallThickness: host.thickness }, opts);
  return { variables, parts };
};

/** What {@link evaluateSpec} reads of a definition: its id, variables and parts. */
export interface EvaluableSpec {
  id: string;
  variables?: CatalogVariable[];
  parts: CatalogPart[];
}

/**
 * Evaluate a definition's variables and parts with `names` known to its
 * formulas and the `fixed` ones set from outside (an opening's host size, an
 * object type's nominal size). Also returns `ev`, which evaluates any further
 * formula of the definition (an object type's plan symbol) the same way.
 */
export const evaluateSpec = (
  def: EvaluableSpec,
  names: string[],
  fixed: Record<string, number>,
  opts: EvaluateOptions = {},
): { variables: Record<string, number>; parts: EvaluatedPart[]; ev: (where: string, e: Expr) => number } => {
  const key = new Map(names.map((n, i) => [n, `n${i}`]));
  const resolve = (n: string) => key.get(n);
  const decl = new Map((def.variables ?? []).map((v) => [canonicalName(v.name), v]));
  type Slot = { name: string; plain: number; expr?: string; min?: string; max?: string };
  const slots = new Map<string, Slot>();
  for (const n of names) {
    const v = decl.get(n);
    const id = key.get(n)!;
    const where = `variable "${n}"`;
    let plain = v?.value ?? 0;
    if (n in fixed) plain = fixed[n];
    else if (opts.values && n in opts.values && !v?.expr) plain = opts.values[n];
    if ((n === OPEN_ANGLE || n === OPEN_SLIDE) && opts.closed) plain = 0;
    slots.set(id, {
      name: n,
      plain,
      ...(v?.expr ? { expr: compileOrThrow(def.id, where, v.expr, resolve) } : {}),
      ...(v?.min !== undefined ? { min: compileOrThrow(def.id, `${where} min`, v.min, resolve) } : {}),
      ...(v?.max !== undefined ? { max: compileOrThrow(def.id, `${where} max`, v.max, resolve) } : {}),
    });
  }
  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  const value = (id: string): number => {
    const hit = memo.get(id);
    if (hit !== undefined) return hit;
    const s = slots.get(id);
    if (!s) return NaN;
    if (visiting.has(id)) return s.plain; // a cycle falls back to the plain value, as the store does
    visiting.add(id);
    const field = (src?: string): number | undefined => {
      if (src === undefined) return undefined;
      const ast = parseExpr(src);
      const n = ast ? evalExpr(ast, value) : NaN;
      return Number.isFinite(n) ? n : undefined;
    };
    let out = s.expr ? field(s.expr) ?? s.plain : s.plain;
    const lo = field(s.min);
    const hi = field(s.max);
    if (lo !== undefined) out = Math.max(out, lo);
    if (hi !== undefined) out = Math.min(out, hi);
    visiting.delete(id);
    memo.set(id, out);
    return out;
  };
  const variables: Record<string, number> = {};
  for (const [id, s] of slots) variables[s.name] = value(id);
  const ev = (where: string, e: Expr): number => {
    const ast = parseExpr(compileOrThrow(def.id, where, e, resolve));
    return ast ? evalExpr(ast, value) : NaN;
  };
  const parts = def.parts.map((p): EvaluatedPart => {
    const at = (s: string) => `part "${p.name}" ${s}`;
    const pair = (s: string, e: [Expr, Expr]): [number, number] => [ev(at(`${s}[0]`), e[0]), ev(at(`${s}[1]`), e[1])];
    const count = p.array ? Math.min(MAX_MEMBER_ARRAY_COUNT, Math.max(0, Math.round(ev(at('array.count'), p.array.count)))) : 1;
    const common = {
      name: p.name,
      material: p.material,
      ...(p.tilt ? { tilt: { axis: p.tilt.axis, at: pair('tilt.at', p.tilt.at), angle: ev(at('tilt.angle'), p.tilt.angle) } } : {}),
      angle: p.hinge ? ev(at('hinge.angle'), p.hinge.angle) : 0,
      pivot: p.hinge ? pair('hinge.about', p.hinge.about) : ([0, 0] as [number, number]),
      count,
      axis: p.array?.axis ?? ('x' as const),
      spacing: p.array ? ev(at('array.spacing'), p.array.spacing) : 0,
    };
    if (p.slope) {
      const s = p.slope;
      const points = slopeCorners(pair('slope.from', s.from), pair('slope.to', s.to), ev(at('slope.width'), s.width), s.ends);
      const range = pair('y', p.y);
      return { ...common, shape: 'slope', along: 'y', points, range, ends: s.ends ?? 'horizontal', ...sectionExtents('y', points, range) };
    }
    if (p.section) {
      const along = p.section.along;
      const points = p.section.points.map((q, i): V2 => pair(`section.points[${i}]`, q));
      const range = pair(along, p[along]!);
      return { ...common, shape: 'section', along, points, range, ...sectionExtents(along, points, range) };
    }
    const box = p as CatalogBoxPart;
    return { ...common, shape: 'box', x: pair('x', box.x), y: pair('y', box.y), z: pair('z', box.z) };
  });
  return { variables, parts, ev };
};

/**
 * Why an evaluated part cannot be built (null when it can): an empty or
 * inverted box or run, a section polygon without area or with crossing
 * edges, a slope with no rise (horizontal ends) or run (vertical ends), or a
 * tilt, hinge or array that does not evaluate.
 */
export const partFault = (p: EvaluatedPart): string | null => {
  const extents = p.shape === 'box' ? (['x', 'y', 'z'] as const).map((a) => [a, p[a]] as const) : [[p.along!, p.range!] as const];
  for (const [axis, [a, b]] of extents) {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return `${axis} does not evaluate (${a} .. ${b})`;
    if (!(b - a > 0)) return `${axis} is empty or inverted (${a} .. ${b})`;
  }
  if (p.shape === 'slope' && p.points) {
    // Level cuts need a rise, plumb cuts a run (see slopeCorners for the corner order).
    const [c0, c1, c2] = p.points;
    if (p.ends === 'vertical' ? !(Math.abs(c1[0] - c0[0]) >= 1) : !(Math.abs(c2[1] - c1[1]) >= 1))
      return p.ends === 'vertical' ? "slope has no run for plumb end cuts (use ends: 'horizontal')" : "slope has no rise for level end cuts (use ends: 'vertical')";
  }
  if (p.points) {
    const f = polygonFault(p.points);
    if (f) return `${p.shape === 'slope' ? 'slope' : 'section'} ${f}`;
  }
  const t = p.tilt;
  if (t && ![t.angle, t.at[0], t.at[1]].every(Number.isFinite)) return 'tilt does not evaluate';
  if (![p.angle, p.pivot[0], p.pivot[1], p.spacing].every(Number.isFinite)) return 'hinge or array does not evaluate';
  return null;
};

/**
 * The corners of copy 0 of an evaluated part, as the store builds it: a box's
 * eight corners (extents floored at {@link MIN_BOX}) or a section's polygon at
 * both ends of its run, turned by the tilt, then by the hinge.
 */
export const partSolidPoints = (p: EvaluatedPart): V3[] => {
  let pts: V3[];
  if (p.shape === 'box') {
    const x1 = p.x[0] + Math.max(MIN_BOX, p.x[1] - p.x[0]);
    const y1 = p.y[0] + Math.max(MIN_BOX, p.y[1] - p.y[0]);
    const z1 = p.z[0] + Math.max(MIN_BOX, p.z[1] - p.z[0]);
    pts = [];
    for (const x of [p.x[0], x1]) for (const y of [p.y[0], y1]) for (const z of [p.z[0], z1]) pts.push([x, y, z]);
  } else {
    const [r0, r1] = p.range!;
    const ends = [r0, r0 + Math.max(MIN_BOX, r1 - r0)];
    pts = p.points!.flatMap(([u, v]) => ends.map((w) => sectionPoint(p.along!, u, v, w)));
  }
  if (p.tilt) pts = pts.map((q) => tiltPoint(q, p.tilt!));
  if (p.angle) {
    const rad = (p.angle * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const [hx, hy] = p.pivot;
    pts = pts.map(([x, y, z]) => [hx + c * (x - hx) - s * (y - hy), hy + s * (x - hx) + c * (y - hy), z]);
  }
  return pts;
};

/** The corners of every drawn copy: copy i shifted by i * spacing along the array axis, turned with the hinge. */
export const partCopyPoints = (p: EvaluatedPart): V3[][] => {
  const base = partSolidPoints(p);
  const rad = (p.angle * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dir: V3 = p.axis === 'x' ? [c, s, 0] : p.axis === 'y' ? [-s, c, 0] : [0, 0, 1];
  const out: V3[][] = [];
  for (let i = 0; i < p.count; i++) {
    const d = i * p.spacing;
    out.push(base.map(([x, y, z]) => [x + dir[0] * d, y + dir[1] * d, z + dir[2] * d]));
  }
  return out;
};

export interface Bounds {
  x: [number, number];
  y: [number, number];
  z: [number, number];
}

/** The axis-aligned bounds of a point set. */
export const boundsOfPoints = (pts: V3[]): Bounds => ({
  x: [Math.min(...pts.map((q) => q[0])), Math.max(...pts.map((q) => q[0]))],
  y: [Math.min(...pts.map((q) => q[1])), Math.max(...pts.map((q) => q[1]))],
  z: [Math.min(...pts.map((q) => q[2])), Math.max(...pts.map((q) => q[2]))],
});

/** The axis-aligned bounds of each drawn copy of an evaluated part, as the store builds it. */
export const partCopyBounds = (p: EvaluatedPart): Bounds[] => partCopyPoints(p).map(boundsOfPoints);

/** A short label of a part's shape for tables: 'box', 'slope', 'section y', plus ' tilt x 30'. */
export const shapeLabel = (p: EvaluatedPart): string => {
  const base = p.shape === 'section' ? `section ${p.along}` : p.shape;
  return p.tilt ? `${base} tilt ${p.tilt.axis} ${Number(p.tilt.angle.toFixed(1))}` : base;
};

/**
 * A size the design accepts: width and height rounded and clamped into the
 * definition's range, the width to at most 4000 and the head to at most 3000
 * above the floor (a demo or test wall is 3200 high).
 */
export const fitSize = (def: Pick<OpeningTypeSpec, 'kind' | 'nominal' | 'range'>, width: number, height: number): { width: number; height: number; sill: number } => {
  const sill = defaultSill(def);
  const [wLo, wHi] = def.range?.width ?? [300, Infinity];
  const [hLo, hHi] = def.range?.height ?? [300, Infinity];
  const w = Math.round(Math.min(Math.max(width, wLo), wHi, 4000));
  const h = Math.round(Math.min(Math.max(height, hLo), hHi, 3000 - sill));
  return { width: w, height: h, sill };
};

// --- Definition ----------------------------------------------------------------

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;

const isPair = (x: unknown): boolean => Array.isArray(x) && x.length === 2;

/**
 * Validate an author's spec and brand it as a definition. Throws a message
 * naming the type, the part or variable and the formula when a formula does
 * not parse, calls an unknown function or references an unknown name, and
 * when the nominal size gives a part an empty or inverted box, run or polygon.
 */
export const defineOpeningType = (spec: OpeningTypeSpec): OpeningTypeDefinition => {
  const fail = (msg: string): never => {
    throw new Error(`opening type "${spec?.id ?? '?'}": ${msg}`);
  };
  if (!spec || typeof spec !== 'object') fail('the definition must be an object.');
  if (typeof spec.id !== 'string' || !ID_RE.test(spec.id)) fail('id must be lowercase letters, digits and dashes.');
  if (typeof spec.name !== 'string' || !spec.name.trim()) fail('name is required.');
  if (spec.kind !== 'door' && spec.kind !== 'window' && spec.kind !== 'skylight')
    fail(`kind must be 'door', 'window' or 'skylight', got ${String(spec.kind)}.`);
  if (spec.operation !== undefined && !isOperationOfKind(spec.kind, spec.operation))
    fail(`operation of a ${spec.kind} must be one of ${(spec.kind === 'door' ? DOOR_STYLES : WINDOW_OPERATIONS).join(', ')}; got ${String(spec.operation)}.`);
  const n = spec.nominal;
  if (!n || ![n.width, n.height, n.wallThickness].every((x) => Number.isFinite(x) && x > 0))
    fail('nominal width, height and wallThickness must be positive numbers.');
  if (n.sill !== undefined && !(Number.isFinite(n.sill) && n.sill >= 0)) fail('nominal.sill must be 0 or more.');
  if (!spec.source || typeof spec.source.page !== 'string') fail('source.page is required (where the photo came from).');
  for (const [k, r] of Object.entries(spec.range ?? {}) as [string, [number, number] | undefined][]) {
    if (r && !(Number.isFinite(r[0]) && Number.isFinite(r[1]) && r[0] > 0 && r[0] <= r[1])) fail(`range.${k} must be [min, max] with 0 < min <= max.`);
  }

  const seenVar = new Set<string>();
  for (const v of spec.variables ?? []) {
    if (typeof v.name !== 'string' || !v.name.trim() || /[[\]@]/.test(v.name)) fail(`variable name "${v.name}" is empty or uses [ ] or @.`);
    const k = reservedKey(v.name);
    if (k === OPENING_RESERVED.width || k === OPENING_RESERVED.height || k === OPENING_RESERVED.thickness)
      fail(`variable "${v.name}" is reserved: the opening writes Width, Height and WallThickness.`);
    if (k === OPENING_RESERVED.openAngle && v.name !== OPEN_ANGLE) fail(`write the open angle variable as "${OPEN_ANGLE}".`);
    if (k === OPENING_RESERVED.openSlide && v.name !== OPEN_SLIDE) fail(`write the slide variable as "${OPEN_SLIDE}".`);
    if (k === OPENING_RESERVED.openSlide && (v.expr || v.hidden)) fail(`${OPEN_SLIDE} is set per opening; it cannot be calculated or hidden.`);
    if (seenVar.has(v.name)) fail(`variable "${v.name}" is declared twice.`);
    seenVar.add(v.name);
    if (!Number.isFinite(v.value)) fail(`variable "${v.name}" needs a finite value.`);
    if (v.unit !== undefined && v.unit !== 'mm' && v.unit !== 'deg' && v.unit !== 'count') fail(`variable "${v.name}" unit must be mm, deg or count.`);
    // A value the user can type must have a floor and a ceiling, so no setting can invert a part.
    if (!v.expr && !v.hidden && v.name !== OPEN_ANGLE && (v.unit ?? 'mm') !== 'deg' && (v.min === undefined || v.max === undefined))
      fail(`variable "${v.name}" is set per opening, so it needs both min and max (a number or a formula over Width and Height).`);
    if (v.card && (v.expr || v.hidden)) fail(`variable "${v.name}" is calculated or hidden, so it cannot be on the card.`);
  }
  const onCard = (spec.variables ?? []).filter((v) => v.card && v.name !== OPEN_ANGLE);
  if (onCard.length > MAX_CARD_VARIABLES)
    fail(`${onCard.length} variables are marked card (${onCard.map((v) => v.name).join(', ')}); at most ${MAX_CARD_VARIABLES} besides OpenAngle.`);

  const partNames = validateMaterialsAndParts(spec, fail);
  for (const o of spec.overhang ?? []) if (!partNames.has(o)) fail(`overhang names an unknown part "${o}".`);

  // Every formula compiles (throws with the part and formula) and the nominal shape is real.
  const { variables, parts } = evaluateDefinition(spec, { width: n.width, height: n.height, thickness: n.wallThickness });
  for (const [name, val] of Object.entries(variables)) if (!Number.isFinite(val)) fail(`variable "${name}" does not evaluate at the nominal size.`);
  for (const p of parts) {
    const f = partFault(p);
    if (f) fail(`part "${p.name}" ${f} at the nominal size.`);
  }
  return Object.freeze({ ...spec, kit: KIT_BRAND });
};

/**
 * Check a definition's materials and parts (shared by door, window and
 * object types): material keys and colours, part names, the ranges each
 * shape takes, slope, section, tilt and array fields. Returns the part names.
 */
export const validateMaterialsAndParts = (
  spec: { materials: CatalogMaterial[]; parts: CatalogPart[] },
  fail: (msg: string) => never,
): Set<string> => {
  if (!Array.isArray(spec.materials) || spec.materials.length === 0) fail('at least one material is required.');
  const matKeys = new Set<string>();
  for (const m of spec.materials) {
    if (!m.key || matKeys.has(m.key)) fail(`material key "${m.key}" is empty or repeated.`);
    matKeys.add(m.key);
    if (!/^#[0-9a-fA-F]{6}$/.test(m.color ?? '')) fail(`material "${m.key}" color must be a #rrggbb hex.`);
    if (m.opacity !== undefined && !(m.opacity >= 0 && m.opacity <= 1)) fail(`material "${m.key}" opacity must be 0..1.`);
  }

  if (!Array.isArray(spec.parts) || spec.parts.length === 0) fail('at least one part is required.');
  const partNames = new Set<string>();
  for (const p of spec.parts) {
    if (typeof p.name !== 'string' || !p.name.trim() || /[[\]@()]/.test(p.name)) fail(`part name "${p.name}" is empty or uses [ ] ( ) or @.`);
    if (partNames.has(p.name)) fail(`part "${p.name}" is declared twice.`);
    partNames.add(p.name);
    const where = `part "${p.name}"`;
    if (!matKeys.has(p.material)) fail(`${where} names an unknown material "${p.material}".`);
    if (p.slope && p.section) fail(`${where} is both a slope and a section; give one.`);
    // The ranges each shape takes, and only those.
    const wants: ('x' | 'y' | 'z')[] = p.slope ? ['y'] : p.section ? [p.section.along] : ['x', 'y', 'z'];
    if (p.section && !['x', 'y', 'z'].includes(p.section.along)) fail(`${where} section.along must be x, y or z.`);
    for (const axis of ['x', 'y', 'z'] as const) {
      const has = (p as Partial<Record<'x' | 'y' | 'z', unknown>>)[axis] !== undefined;
      if (wants.includes(axis) && !isPair(p[axis])) fail(`${where} ${axis} must be [from, to].`);
      if (!wants.includes(axis) && has)
        fail(`${where} gives ${axis}, which a ${p.slope ? 'slope (only y, its thickness)' : `section along ${p.section!.along} (only ${p.section!.along})`} does not take.`);
    }
    if (p.slope) {
      if (!isPair(p.slope.from) || !isPair(p.slope.to)) fail(`${where} slope.from and slope.to must be [x, z].`);
      if (p.slope.width === undefined) fail(`${where} slope.width is required.`);
      if (p.slope.ends !== undefined && p.slope.ends !== 'horizontal' && p.slope.ends !== 'vertical') fail(`${where} slope.ends must be 'horizontal' or 'vertical'.`);
    }
    if (p.section) {
      if (!Array.isArray(p.section.points) || p.section.points.length < 3 || !p.section.points.every(isPair))
        fail(`${where} section.points must be at least 3 [u, v] pairs.`);
    }
    if (p.tilt) {
      if (p.tilt.axis !== 'x' && p.tilt.axis !== 'y') fail(`${where} tilt.axis must be 'x' or 'y'.`);
      if (!isPair(p.tilt.at)) fail(`${where} tilt.at must be a pair (for axis x [y, z], for axis y [x, z]).`);
      if (p.tilt.angle === undefined) fail(`${where} tilt.angle is required.`);
    }
    if (p.array && !['x', 'y', 'z'].includes(p.array.axis)) fail(`${where} array.axis must be x, y or z.`);
  }
  return partNames;
};

// --- Building into an editor model ------------------------------------------------

/**
 * Build a definition into the active hosted editor model `m` (fresh from
 * `addOpeningObjectSpace`, so Width, Height and WallThickness exist, and
 * OpenAngle for a door). Mutates `m`; call inside a commit, which then runs
 * the member pipeline that places every part. Returns the member ids by part
 * name.
 */
export const buildOpeningTypeInModel = (m: SceneModel, def: OpeningTypeDefinition): Record<string, Id> => {
  const table = (m.variables ??= {});
  const byKey = (k: string): Variable | undefined => Object.values(table).find((v) => reservedKey(v.name) === k);
  const nominal = evaluateDefinition(def, { width: def.nominal.width, height: def.nominal.height, thickness: def.nominal.wallThickness });

  /** Nominal value of every variable by id, so a helper's formula evaluates as it is minted. */
  const nominalById = new Map<Id, number>();
  const put = (v: Omit<Variable, 'id'>): Variable => {
    const id = makeId('var');
    return (table[id] = { id, ...v });
  };
  // Host variables at the nominal size.
  const hostVals: [string, number][] = [
    [OPENING_RESERVED.width, def.nominal.width],
    [OPENING_RESERVED.height, def.nominal.height],
    [OPENING_RESERVED.thickness, def.nominal.wallThickness],
  ];
  for (const [k, val] of hostVals) {
    const v = byKey(k);
    if (!v) throw new Error(`opening type "${def.id}": the editor has no ${k} variable.`);
    v.value = val;
  }
  const idOf = new Map<string, Id>();
  for (const name of RESERVED_NAMES) idOf.set(name, byKey(reservedKey(name))!.id);
  const open = byKey(OPENING_RESERVED.openAngle);
  if (open) idOf.set(OPEN_ANGLE, open.id);
  // OpenSlide (mm, per opening): declared, or given to every sliding and double-hung type.
  let slide = byKey(OPENING_RESERVED.openSlide);
  if (!slide && hasOpenSlide(def)) slide = put({ name: OPEN_SLIDE, value: 0, unit: 'mm', bindings: [] });
  if (slide) idOf.set(OPEN_SLIDE, slide.id);

  // The author's variables: ids first (formulas may reference any of them), then formulas.
  const own: { spec: CatalogVariable; v: Variable }[] = [];
  for (const spec of def.variables ?? []) {
    let v: Variable;
    if (spec.name === OPEN_ANGLE && open) {
      v = open;
      v.value = spec.value;
      v.unit = spec.unit ?? 'deg';
    } else if (spec.name === OPEN_SLIDE && slide) {
      v = slide;
      v.value = spec.value;
      v.unit = spec.unit ?? 'mm';
    } else {
      v = put({ name: spec.name, value: spec.value, unit: spec.unit ?? (spec.name === OPEN_ANGLE ? 'deg' : 'mm'), bindings: [] });
    }
    if (spec.hidden) v.hidden = true;
    if (spec.card) v.card = true;
    idOf.set(spec.name, v.id);
    own.push({ spec, v });
  }
  const resolve = (name: string) => idOf.get(name);
  const compile = (where: string, e: Expr) => compileOrThrow(def.id, where, e, resolve);
  for (const { spec, v } of own) {
    if (spec.expr) {
      v.expr = compile(`variable "${spec.name}"`, spec.expr);
      v.value = nominal.variables[spec.name] ?? v.value;
    }
    if (spec.min !== undefined) v.min = compile(`variable "${spec.name}" min`, spec.min);
    if (spec.max !== undefined) v.max = compile(`variable "${spec.name}" max`, spec.max);
  }
  for (const [name, id] of idOf) nominalById.set(id, nominal.variables[name] ?? NaN);
  return buildPartsInModel(m, def, nominalById, compile);
};

/**
 * Build a definition's materials and parts into editor model `m` (shared by
 * door, window and object types): one extrusion member per part, every size
 * and offset a hidden calculated helper variable. `nominalById` holds the
 * nominal value of every variable a formula may reference (by id) and
 * `compile` turns a formula into stored form. Returns member ids by part name.
 */
export const buildPartsInModel = (
  m: SceneModel,
  def: { id: string; materials: readonly CatalogMaterial[]; parts: readonly CatalogPart[] },
  nominalById: Map<Id, number>,
  compile: (where: string, e: Expr) => string,
): Record<string, Id> => {
  const table = (m.variables ??= {});
  const put = (v: Omit<Variable, 'id'>): Variable => {
    const id = makeId('var');
    return (table[id] = { id, ...v });
  };

  // Materials.
  const matId = new Map<string, Id>();
  for (const mat of def.materials) {
    const id = makeId('mat');
    m.materials[id] = {
      id,
      name: mat.name,
      color: mat.color,
      roughness: mat.roughness ?? 0.8,
      metalness: mat.metalness ?? 0,
      ...(mat.opacity !== undefined && mat.opacity < 1 ? { opacity: mat.opacity } : {}),
    };
    matId.set(mat.key, id);
  }

  /** The helpers minted so far, by unit and formula: one formula is one variable, however many members it drives. */
  const helperByFormula = new Map<string, Variable>();
  /**
   * A hidden calculated helper, optionally bound; its value is its formula at
   * the nominal size. A helper with the same unit and formula is reused (the
   * binding joins it), which keeps a type's variable table, and every snapshot
   * of it, small.
   */
  const helper = (name: string, src: string, unit: Unit, binding?: VariableTarget): Variable => {
    const same = helperByFormula.get(`${unit}|${src}`);
    if (same) {
      if (binding) same.bindings.push(binding);
      return same;
    }
    const ast = parseExpr(src);
    const value = ast ? evalExpr(ast, (id) => nominalById.get(id)) : NaN;
    if (!Number.isFinite(value)) throw new Error(`opening type "${def.id}": ${name} does not evaluate at the nominal size.`);
    const v = put({ name, value, unit, bindings: binding ? [binding] : [], expr: src, hidden: true });
    nominalById.set(v.id, value);
    helperByFormula.set(`${unit}|${src}`, v);
    return v;
  };
  const ref = (v: Variable): string => `@${v.id}`;

  const members: Record<string, Id> = {};
  def.parts.forEach((p) => {
    const where = (s: string) => `part "${p.name}" ${s}`;
    const exId = makeId('extrusion');
    members[p.name] = exId;
    const label = (s: string) => `${p.name} (${s})`;

    /** A tilt on the member: its line in the member's base frame and its angle, all driven. */
    const attachTilt = (axisDir: V2, px: string, py: string, pz: string, angleSrc: string): void => {
      const PX = helper(label('tilt x'), px, 'mm', { target: 'memberTilt', memberId: exId, field: 'pivotX' });
      const PY = helper(label('tilt y'), py, 'mm', { target: 'memberTilt', memberId: exId, field: 'pivotY' });
      const PZ = helper(label('tilt z'), pz, 'mm', { target: 'memberTilt', memberId: exId, field: 'pivotZ' });
      const A = helper(label('tilt angle'), angleSrc, 'deg', { target: 'memberTilt', memberId: exId, field: 'angle' });
      m.extrusions[exId].tilt = { pivot: [PX.value, PY.value], pivotZ: PZ.value, axisDir, angle: (A.value * Math.PI) / 180 };
    };
    /** The author's tilt as helpers: [at0, at1, angle]. */
    const tiltHelpers = (t: CatalogTilt): [Variable, Variable, Variable] => [
      helper(label('tilt at 0'), compile(where('tilt.at[0]'), t.at[0]), 'mm'),
      helper(label('tilt at 1'), compile(where('tilt.at[1]'), t.at[1]), 'mm'),
      helper(label('tilt turn'), compile(where('tilt.angle'), t.angle), 'deg'),
    ];
    /** A hinge on a member whose base frame is the object frame (a section). */
    const hingeAboutOrigin = (): void => {
      if (!p.hinge) return;
      const HX = helper(label('hinge x'), compile(where('hinge.about[0]'), p.hinge.about[0]), 'mm');
      const HY = helper(label('hinge y'), compile(where('hinge.about[1]'), p.hinge.about[1]), 'mm');
      const A = helper(label('angle'), compile(where('hinge.angle'), p.hinge.angle), 'deg', { target: 'memberRotation', memberId: exId });
      const [hx, hy, a] = [ref(HX), ref(HY), ref(A)];
      helper(label('x'), `${hx} - (cos(${a}) * ${hx} - sin(${a}) * ${hy})`, 'mm', { target: 'memberOffsetX', memberId: exId });
      helper(label('y'), `${hy} - (sin(${a}) * ${hx} + cos(${a}) * ${hy})`, 'mm', { target: 'memberOffsetY', memberId: exId });
    };

    if (partShape(p) === 'box') {
      const box = p as CatalogBoxPart;
      const X0 = compile(where('x[0]'), box.x[0]);
      const X1 = compile(where('x[1]'), box.x[1]);
      const Y0 = compile(where('y[0]'), box.y[0]);
      const Y1 = compile(where('y[1]'), box.y[1]);
      const Z0 = compile(where('z[0]'), box.z[0]);
      const Z1 = compile(where('z[1]'), box.z[1]);
      const LV = helper(label('length'), `max(${MIN_BOX}, (${X1}) - (${X0}))`, 'mm');
      const DV = helper(label('depth'), `max(${MIN_BOX}, (${Y1}) - (${Y0}))`, 'mm');
      const HV = helper(label('height'), `max(${MIN_BOX}, (${Z1}) - (${Z0}))`, 'mm', { target: 'memberHeight', memberId: exId });
      const [L, D, H] = [LV.value, DV.value, HV.value];

      // The box at the editor origin, at its nominal size.
      const pid = createPolygonProfile(m, [[0, 0], [L, 0], [L, D], [0, D]], `${p.name} outline`);
      m.extrusions[exId] = { id: exId, name: p.name, type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: H, materialId: matId.get(p.material) };
      const [bottom, right, top, left] = m.profiles[pid].edgeIds;
      const link = (refId: Id, depId: Id, v: Variable): void => {
        const id = makeId('link');
        const { distance, side } = detectOffset(m.edges[refId], m.edges[depId]);
        m.links[id] = { id, type: 'parallelOffset', referenceEdgeId: refId, dependentEdgeId: depId, distance, side, distanceVariable: { varId: v.id } };
        v.bindings.push({ target: 'linkDistance', linkId: id });
      };
      link(left, right, LV);
      link(bottom, top, DV);
      helper(label('z'), Z0, 'mm', { target: 'memberOffsetZ', memberId: exId });

      if (p.hinge) {
        const HX = helper(label('hinge x'), compile(where('hinge.about[0]'), p.hinge.about[0]), 'mm');
        const HY = helper(label('hinge y'), compile(where('hinge.about[1]'), p.hinge.about[1]), 'mm');
        const A = helper(label('angle'), compile(where('hinge.angle'), p.hinge.angle), 'deg', { target: 'memberRotation', memberId: exId });
        const PX = helper(label('from x'), X0, 'mm');
        const PY = helper(label('from y'), Y0, 'mm');
        const dx = `(${ref(PX)} - ${ref(HX)})`;
        const dy = `(${ref(PY)} - ${ref(HY)})`;
        helper(label('x'), `${ref(HX)} + cos(${ref(A)}) * ${dx} - sin(${ref(A)}) * ${dy}`, 'mm', { target: 'memberOffsetX', memberId: exId });
        helper(label('y'), `${ref(HY)} + sin(${ref(A)}) * ${dx} + cos(${ref(A)}) * ${dy}`, 'mm', { target: 'memberOffsetY', memberId: exId });
      } else {
        helper(label('x'), X0, 'mm', { target: 'memberOffsetX', memberId: exId });
        helper(label('y'), Y0, 'mm', { target: 'memberOffsetY', memberId: exId });
      }
      // A tilt about a line through `at`, in the box's base frame (its from-corner at the origin).
      if (p.tilt) {
        const [T0, T1, TA] = tiltHelpers(p.tilt);
        if (p.tilt.axis === 'x') attachTilt([1, 0], '0', `${ref(T0)} - (${Y0})`, `${ref(T1)} - (${Z0})`, ref(TA));
        else attachTilt([0, 1], `${ref(T0)} - (${X0})`, '0', `${ref(T1)} - (${Z0})`, ref(TA));
      }
    } else {
      // A section (or a slope, a section along y whose corners the kit writes).
      const along: 'x' | 'y' | 'z' = p.slope ? 'y' : p.section!.along;
      const rangeSpec = (p as Partial<Record<'x' | 'y' | 'z', [Expr, Expr]>>)[along]!;
      const R0 = helper(label('from'), compile(where(`${along}[0]`), rangeSpec[0]), 'mm');
      const R1 = helper(label('to'), `${ref(R0)} + max(${MIN_BOX}, (${compile(where(`${along}[1]`), rangeSpec[1])}) - ${ref(R0)})`, 'mm');
      let pts: [string, string][];
      if (p.slope) {
        const s = p.slope;
        const FX = helper(label('from x'), compile(where('slope.from[0]'), s.from[0]), 'mm');
        const FZ = helper(label('from z'), compile(where('slope.from[1]'), s.from[1]), 'mm');
        const TX = helper(label('to x'), compile(where('slope.to[0]'), s.to[0]), 'mm');
        const TZ = helper(label('to z'), compile(where('slope.to[1]'), s.to[1]), 'mm');
        const W = helper(label('width'), compile(where('slope.width'), s.width), 'mm');
        const [fx, fz, tx, tz] = [ref(FX), ref(FZ), ref(TX), ref(TZ)];
        const len = `sqrt((${tx} - ${fx}) * (${tx} - ${fx}) + (${tz} - ${fz}) * (${tz} - ${fz}))`;
        if (s.ends === 'vertical') {
          const k = ref(helper(label('end cut'), `${ref(W)} * ${len} / (2 * max(abs(${tx} - ${fx}), 0.001))`, 'mm'));
          pts = [[fx, `${fz} - ${k}`], [tx, `${tz} - ${k}`], [tx, `${tz} + ${k}`], [fx, `${fz} + ${k}`]];
        } else {
          const h = ref(helper(label('end cut'), `${ref(W)} * ${len} / (2 * max(abs(${tz} - ${fz}), 0.001))`, 'mm'));
          pts = [[`${fx} - ${h}`, fz], [`${fx} + ${h}`, fz], [`${tx} + ${h}`, tz], [`${tx} - ${h}`, tz]];
        }
      } else {
        pts = p.section!.points.map((q, i) => [
          `(${compile(where(`section.points[${i}][0]`), q[0])})`,
          `(${compile(where(`section.points[${i}][1]`), q[1])})`,
        ]);
      }
      const r0 = ref(R0);
      const r1 = ref(R1);
      // A tilt about the other horizontal axis turns the polygon in its own plane.
      const t = p.tilt;
      const folds = !!t && ((along === 'y' && t.axis === 'y') || (along === 'x' && t.axis === 'x'));
      const leans = !!t && !folds;
      const [T0, T1, TA] = t ? tiltHelpers(t).map(ref) : ['0', '0', '0'];
      if (folds) {
        pts = pts.map(([u, v], i) => {
          const U = ref(helper(label(`u ${i}`), u, 'mm'));
          const V = ref(helper(label(`v ${i}`), v, 'mm'));
          // Along y the plane is (x, z) turned about +Y; along x it is (y, z) turned about +X.
          return along === 'y'
            ? [`${T0} + (${U} - ${T0}) * cos(${TA}) + (${V} - ${T1}) * sin(${TA})`, `${T1} - (${U} - ${T0}) * sin(${TA}) + (${V} - ${T1}) * cos(${TA})`]
            : [`${T0} + (${U} - ${T0}) * cos(${TA}) - (${V} - ${T1}) * sin(${TA})`, `${T1} + (${U} - ${T0}) * sin(${TA}) + (${V} - ${T1}) * cos(${TA})`];
        });
      }
      // The plumb solid's plan corners, base and height, and its lean.
      let plan: [string, string][];
      let zOff: string;
      let lean: { dir: V2; px: string; py: string; pz: string; angle: string } | null;
      const [a0, a1, ta] = leans ? [T0, T1, TA] : ['0', '0', '0'];
      if (along === 'z') {
        plan = pts;
        zOff = r0;
        lean = leans
          ? t!.axis === 'x'
            ? { dir: [1, 0], px: '0', py: a0, pz: `${a1} - ${r0}`, angle: ta }
            : { dir: [0, 1], px: a0, py: '0', pz: `${a1} - ${r0}`, angle: ta }
          : null;
      } else if (along === 'y') {
        // Lean about X through (y = a0, z = a1) by 90 + tilt: plan (u, a0 + v - a1), run from a1 + a0 - to.
        plan = pts.map(([u, v]) => [u, `${a0} + (${v}) - ${a1}`]);
        zOff = `${a1} + ${a0} - ${r1}`;
        lean = { dir: [1, 0], px: '0', py: a0, pz: `${r1} - ${a0}`, angle: `90 + ${ta}` };
      } else {
        // Lean about Y through (x = a0, z = a1) by 90 + tilt: plan (a0 + a1 - v, u), run from a1 + from - a0.
        plan = pts.map(([u, v]) => [`${a0} + ${a1} - (${v})`, u]);
        zOff = `${a1} + ${r0} - ${a0}`;
        lean = { dir: [0, 1], px: a0, py: '0', pz: `${a0} - ${r0}`, angle: `90 + ${ta}` };
      }
      const corners = plan.map(([x, y], i) => [
        helper(label(`corner ${i} x`), x, 'mm', { target: 'memberVertex', memberId: exId, index: i, coord: 0 }),
        helper(label(`corner ${i} y`), y, 'mm', { target: 'memberVertex', memberId: exId, index: i, coord: 1 }),
      ]);
      const HV = helper(label('height'), `${r1} - ${r0}`, 'mm', { target: 'memberHeight', memberId: exId });
      helper(label('z'), zOff, 'mm', { target: 'memberOffsetZ', memberId: exId });
      const pid = createPolygonProfile(m, corners.map(([cx, cy]) => [cx.value, cy.value]), `${p.name} section`);
      m.extrusions[exId] = { id: exId, name: p.name, type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: HV.value, materialId: matId.get(p.material) };
      if (lean) attachTilt(lean.dir, lean.px, lean.py, lean.pz, lean.angle);
      hingeAboutOrigin();
    }

    if (p.array) {
      const N = helper(label('count'), compile(where('array.count'), p.array.count), 'count', { target: 'memberArrayCount', memberId: exId });
      const S = helper(label('spacing'), compile(where('array.spacing'), p.array.spacing), 'mm', { target: 'memberArraySpacing', memberId: exId });
      const count = Math.min(MAX_MEMBER_ARRAY_COUNT, Math.max(0, Math.round(N.value)));
      (m.memberArrays ??= {})[exId] = { memberId: exId, axis: p.array.axis, count, spacing: S.value };
    }
  });
  return members;
};
