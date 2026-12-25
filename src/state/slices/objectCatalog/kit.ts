/**
 * Object type authoring kit (v90, decision D4): fixtures, furniture and
 * fittings authored the way doors and windows are (openingCatalog/kit.ts).
 * An author describes a type as data plus formulas ({@link defineObjectType});
 * the kit turns it into an ordinary Object Editor Space with the same part
 * builder the door and window kit uses, and states the type's category, its
 * plan symbol and whether it mounts on a wall on that Space.
 *
 * The frame: origin on the middle of the object's back edge at floor level.
 * +X runs along the back (-Width / 2 .. Width / 2), +Y runs forward away from
 * the wall (0 .. Depth), +Z runs up from the floor (0 .. Height). A
 * wall-mount type hosted on a wall has its back on the wall face and its
 * front toward the room.
 *
 * Formulas may use Width, Depth and Height (the nominal size) and the type's
 * own variables. Object types are fixed size in this version: every variable
 * is built hidden, so a placed object shows no size fields, and its plan
 * symbol is evaluated at the nominal size. Author another type for another
 * size.
 *
 * The plan symbol is part of the definition: lines, rectangles (optionally
 * with rounded corners), arcs, circles and ellipses in the object's frame,
 * drawn the way residential plans show the item. Plans and printed sheets
 * draw it in place of the 3D members' footprints.
 */
import { makeId, type Id, type ObjectPlanSymbol, type PlanSymbolItem, type SceneModel, type Unit, type Variable } from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import {
  buildPartsInModel,
  compileOrThrow,
  definitionRevision,
  evaluateSpec,
  partFault,
  validateMaterialsAndParts,
  type CatalogMaterial,
  type CatalogPart,
  type CatalogVariable,
  type EvaluateOptions,
  type EvaluatedPart,
  type Expr,
  type OpeningTypeSpec,
} from '../openingCatalog/kit';

/** A plan point [x, y] in the object's frame; either may be a formula. */
export type SymbolPoint = [Expr, Expr];

interface SymbolStyle {
  /** Draw the outline dashed (an item above the cut, or a notional space). */
  dashed?: boolean;
}
interface SymbolFillStyle extends SymbolStyle {
  /** Paint the closed shape in this #rrggbb colour under its outline. */
  fill?: string;
}

/** One plan symbol item as an author writes it. Angles are degrees, CCW from +X. */
export type PlanSymbolSpecItem =
  | (SymbolFillStyle & { line: SymbolPoint[]; closed?: boolean })
  | (SymbolFillStyle & { rect: [SymbolPoint, SymbolPoint]; radius?: Expr })
  | (SymbolStyle & { arc: { center: SymbolPoint; radius: Expr; start: Expr; end: Expr } })
  | (SymbolFillStyle & { circle: { center: SymbolPoint; radius: Expr } })
  | (SymbolFillStyle & { ellipse: { center: SymbolPoint; rx: Expr; ry: Expr } });

export interface ObjectTypeSpec {
  /** File name without .ts; lowercase letters, digits and dashes. */
  id: string;
  /** The Space name (also how a second add finds it). */
  name: string;
  /** 'fixture', 'furniture', 'fitting', 'landscape', 'structure' or a project's own word ('opening' is the door and window kit's). */
  category: string;
  /** The size the type is built at (mm): along the back, front to back, floor to top. */
  nominal: { width: number; depth: number; height: number };
  /** The type stands against a wall: a placed copy moved onto a wall face hosts there and follows the wall. */
  wallMount?: boolean;
  /** Where the sizes and the symbol come from (a standard, a convention, a brief). */
  source: { page: string; note?: string };
  variables?: CatalogVariable[];
  materials: CatalogMaterial[];
  parts: CatalogPart[];
  /** The plan symbol, in the object's frame. */
  planSymbol: PlanSymbolSpecItem[];
}

export const OBJECT_KIT_BRAND = 'object-type@1' as const;

export type ObjectTypeDefinition = Readonly<ObjectTypeSpec> & { readonly kit: typeof OBJECT_KIT_BRAND };

export const isObjectTypeDefinition = (x: unknown): x is ObjectTypeDefinition =>
  !!x && typeof x === 'object' && (x as { kit?: unknown }).kit === OBJECT_KIT_BRAND;

/** The size names every object type's formulas know. */
export const OBJECT_SIZE_NAMES = ['Width', 'Depth', 'Height'] as const;

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

/** The revision of a definition (a hash of its spec and the kit build); a type built from it records it. */
export const objectDefinitionRevision = (def: ObjectTypeSpec): string => definitionRevision(def as unknown as OpeningTypeSpec);

const namesOf = (def: ObjectTypeSpec): string[] => [...OBJECT_SIZE_NAMES, ...(def.variables ?? []).map((v) => v.name)];
const sizeOf = (def: ObjectTypeSpec): Record<string, number> => ({ Width: def.nominal.width, Depth: def.nominal.depth, Height: def.nominal.height });

/** Steps of a rounded corner: a quarter circle in 6 chords. */
const CORNER_STEPS = 6;

/** A rectangle as a closed outline, its corners rounded by `r` (clamped to half the shorter side). */
const rectOutline = (a: Vec2, b: Vec2, r: number): Vec2[] => {
  const [x0, x1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
  const [y0, y1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  const rr = Math.max(0, Math.min(r, (x1 - x0) / 2, (y1 - y0) / 2));
  if (rr < 1e-6) return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const out: Vec2[] = [];
  const corner = (cx: number, cy: number, from: number) => {
    for (let i = 0; i <= CORNER_STEPS; i++) {
      const t = ((from + (90 * i) / CORNER_STEPS) * Math.PI) / 180;
      out.push([cx + rr * Math.cos(t), cy + rr * Math.sin(t)]);
    }
  };
  corner(x1 - rr, y0 + rr, -90);
  corner(x1 - rr, y1 - rr, 0);
  corner(x0 + rr, y1 - rr, 90);
  corner(x0 + rr, y0 + rr, 180);
  return out;
};

/** The plan symbol evaluated with `ev`; throws naming the item when a value is not finite. */
const evaluateSymbol = (def: ObjectTypeSpec, ev: (where: string, e: Expr) => number): ObjectPlanSymbol => {
  const items: PlanSymbolItem[] = [];
  def.planSymbol.forEach((it, i) => {
    const at = (s: string) => `planSymbol[${i}] ${s}`;
    const num = (s: string, e: Expr): number => {
      const v = ev(at(s), e);
      if (!Number.isFinite(v)) throw new Error(`object type "${def.id}": ${at(s)} does not evaluate (${String(e)}).`);
      return Math.round(v * 1000) / 1000;
    };
    const pt = (s: string, p: SymbolPoint): Vec2 => [num(`${s}[0]`, p[0]), num(`${s}[1]`, p[1])];
    const style = { ...(it.dashed ? { dashed: true } : {}) };
    const fill = 'fill' in it && it.fill ? { fill: it.fill } : {};
    if ('line' in it) items.push({ kind: 'line', points: it.line.map((p, k) => pt(`line[${k}]`, p)), ...(it.closed ? { closed: true } : {}), ...(it.closed ? fill : {}), ...style });
    else if ('rect' in it) items.push({ kind: 'line', points: rectOutline(pt('rect[0]', it.rect[0]), pt('rect[1]', it.rect[1]), it.radius === undefined ? 0 : num('radius', it.radius)), closed: true, ...fill, ...style });
    else if ('arc' in it) items.push({ kind: 'arc', center: pt('arc.center', it.arc.center), radius: num('arc.radius', it.arc.radius), start: num('arc.start', it.arc.start), end: num('arc.end', it.arc.end), ...style });
    else if ('circle' in it) items.push({ kind: 'circle', center: pt('circle.center', it.circle.center), radius: num('circle.radius', it.circle.radius), ...fill, ...style });
    else if ('ellipse' in it) items.push({ kind: 'ellipse', center: pt('ellipse.center', it.ellipse.center), rx: num('ellipse.rx', it.ellipse.rx), ry: num('ellipse.ry', it.ellipse.ry), ...fill, ...style });
  });
  return { items };
};

/** Evaluate a type's variables, parts and plan symbol at its nominal size (pure). */
export const evaluateObjectType = (
  def: ObjectTypeSpec,
  opts: EvaluateOptions = {},
): { variables: Record<string, number>; parts: EvaluatedPart[]; planSymbol: ObjectPlanSymbol } => {
  const { variables, parts, ev } = evaluateSpec(def, namesOf(def), sizeOf(def), opts);
  return { variables, parts, planSymbol: evaluateSymbol(def, ev) };
};

const symbolKind = (it: PlanSymbolSpecItem): string | null => {
  const kinds = (['line', 'rect', 'arc', 'circle', 'ellipse'] as const).filter((k) => k in it);
  return kinds.length === 1 ? kinds[0] : null;
};

/**
 * Validate an author's spec and brand it as a definition. Throws a message
 * naming the type and the part, variable or symbol item at fault: a formula
 * that does not parse or names an unknown variable, a part that is empty or
 * inverted at the nominal size, a symbol item that is malformed or does not
 * evaluate.
 */
export const defineObjectType = (spec: ObjectTypeSpec): ObjectTypeDefinition => {
  const fail = (msg: string): never => {
    throw new Error(`object type "${spec?.id ?? '?'}": ${msg}`);
  };
  if (!spec || typeof spec !== 'object') fail('the definition must be an object.');
  if (typeof spec.id !== 'string' || !ID_RE.test(spec.id)) fail('id must be lowercase letters, digits and dashes.');
  if (typeof spec.name !== 'string' || !spec.name.trim()) fail('name is required.');
  if (typeof spec.category !== 'string' || !/^[a-z][a-z0-9 -]*$/.test(spec.category)) fail('category must be a lowercase word, such as fixture or furniture.');
  if (spec.category === 'opening') fail("category 'opening' belongs to doors and windows: author them with defineOpeningType.");
  const n = spec.nominal;
  if (!n || ![n.width, n.depth, n.height].every((x) => Number.isFinite(x) && x > 0)) fail('nominal width, depth and height must be positive numbers.');
  if (!spec.source || typeof spec.source.page !== 'string') fail('source.page is required (where the sizes and symbol come from).');
  const seen = new Set<string>();
  for (const v of spec.variables ?? []) {
    if (typeof v.name !== 'string' || !v.name.trim() || /[[\]@]/.test(v.name)) fail(`variable name "${v.name}" is empty or uses [ ] or @.`);
    if ((OBJECT_SIZE_NAMES as readonly string[]).includes(v.name)) fail(`variable "${v.name}" is reserved: Width, Depth and Height come from the nominal size.`);
    if (seen.has(v.name)) fail(`variable "${v.name}" is declared twice.`);
    seen.add(v.name);
    if (!Number.isFinite(v.value)) fail(`variable "${v.name}" needs a finite value.`);
    if (v.unit !== undefined && v.unit !== 'mm' && v.unit !== 'deg' && v.unit !== 'count') fail(`variable "${v.name}" unit must be mm, deg or count.`);
  }
  validateMaterialsAndParts(spec, fail);
  if (!Array.isArray(spec.planSymbol) || spec.planSymbol.length === 0) fail('planSymbol needs at least one item.');
  spec.planSymbol.forEach((it, i) => {
    const kind = it && typeof it === 'object' ? symbolKind(it) : null;
    if (!kind) fail(`planSymbol[${i}] must be exactly one of line, rect, arc, circle or ellipse.`);
    const fill = (it as { fill?: unknown }).fill;
    if (fill !== undefined && (typeof fill !== 'string' || !HEX_RE.test(fill))) fail(`planSymbol[${i}] fill must be a #rrggbb hex.`);
    if ('line' in it && (!Array.isArray(it.line) || it.line.length < 2)) fail(`planSymbol[${i}] line needs at least 2 points.`);
    if ('line' in it && it.closed && it.line.length < 3) fail(`planSymbol[${i}] a closed line needs at least 3 points.`);
  });

  // Every formula compiles and the nominal shape and symbol are real.
  const { variables, parts, planSymbol } = evaluateObjectType(spec);
  for (const [name, val] of Object.entries(variables)) if (!Number.isFinite(val)) fail(`variable "${name}" does not evaluate at the nominal size.`);
  for (const p of parts) {
    const f = partFault(p);
    if (f) fail(`part "${p.name}" ${f} at the nominal size.`);
  }
  planSymbol.items.forEach((it, i) => {
    if ((it.kind === 'arc' || it.kind === 'circle') && !(it.radius > 0)) fail(`planSymbol[${i}] radius must be positive.`);
    if (it.kind === 'ellipse' && !(it.rx > 0 && it.ry > 0)) fail(`planSymbol[${i}] rx and ry must be positive.`);
  });
  return Object.freeze({ ...spec, kit: OBJECT_KIT_BRAND });
};

/** What the type's Space states about itself: category, plan symbol, wall mount and catalog origin. */
export const objectTypeSpaceFields = (def: ObjectTypeDefinition) => ({
  category: def.category,
  planSymbol: evaluateObjectType(def).planSymbol,
  ...(def.wallMount ? { wallMount: true as const } : {}),
  catalog: { id: def.id, rev: objectDefinitionRevision(def) },
});

/**
 * Build a definition into an empty Object Editor model `m`: Width, Depth and
 * Height, then the type's own variables (all hidden), then its materials and
 * parts. Mutates `m`; call inside a commit, which then runs the member
 * pipeline that places every part. Returns the member ids by part name.
 */
export const buildObjectTypeInModel = (m: SceneModel, def: ObjectTypeDefinition): Record<string, Id> => {
  const table = (m.variables ??= {});
  const nominal = evaluateObjectType(def);
  const put = (v: Omit<Variable, 'id'>): Variable => {
    const id = makeId('var');
    return (table[id] = { id, ...v });
  };
  const idOf = new Map<string, Id>();
  for (const [name, value] of Object.entries(sizeOf(def))) idOf.set(name, put({ name, value, unit: 'mm', bindings: [], hidden: true }).id);
  const own: { spec: CatalogVariable; v: Variable }[] = [];
  for (const spec of def.variables ?? []) {
    const v = put({ name: spec.name, value: spec.value, unit: (spec.unit ?? 'mm') as Unit, bindings: [], hidden: true });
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
  const nominalById = new Map<Id, number>();
  for (const [name, id] of idOf) nominalById.set(id, nominal.variables[name] ?? NaN);
  return buildPartsInModel(m, def, nominalById, compile);
};
