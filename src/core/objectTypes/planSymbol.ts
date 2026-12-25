/**
 * Object type plan symbols (v90, decision D4): an object type may carry its
 * own 2D plan symbol (lines, arcs, circles, ellipses and fills in the type's
 * local frame). Plans and printed sheets draw it in place of the placed
 * object's members (footprints, fills, hatches, plan cut and hidden-line
 * projection).
 *
 * This module flattens a symbol into neutral polylines and fill rings, the one
 * geometry the canvas (PlanSymbols2D) and both sheet emitters (through
 * planPrint.ts) draw, so screen, SVG and PDF agree.
 */
import type { Group, ObjectPlanSymbol, PlanSymbolItem } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { applyTransform, type Transform } from '../geometry/transform';

/** One flattened stroke: a polyline (closed rings repeat their first point). */
export interface SymbolStroke {
  points: Vec2[];
  dashed: boolean;
}

/** One flattened fill: a closed ring and its colour. */
export interface SymbolFill {
  ring: Vec2[];
  color: string;
}

export interface SymbolPaths {
  strokes: SymbolStroke[];
  fills: SymbolFill[];
}

/** Largest angle step of a tessellated arc (radians): 7.5 degrees. */
const ARC_STEP = Math.PI / 24;

const finite2 = (p: unknown): p is Vec2 => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** Points of an elliptical arc from `a0` to `a1` (radians, CCW), inclusive. */
const arcPoints = (c: Vec2, rx: number, ry: number, a0: number, a1: number): Vec2[] => {
  const sweep = a1 - a0;
  const n = Math.max(2, Math.ceil(Math.abs(sweep) / ARC_STEP));
  const out: Vec2[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    out.push([c[0] + rx * Math.cos(a), c[1] + ry * Math.sin(a)]);
  }
  return out;
};

const DEG = Math.PI / 180;

/** One item as its outline points and whether the outline closes, or null when malformed. */
const itemOutline = (it: PlanSymbolItem): { points: Vec2[]; closed: boolean } | null => {
  switch (it.kind) {
    case 'line': {
      if (!Array.isArray(it.points) || it.points.length < 2 || !it.points.every(finite2)) return null;
      return { points: it.points.map((p) => [p[0], p[1]] as Vec2), closed: !!it.closed && it.points.length >= 3 };
    }
    case 'arc': {
      if (!finite2(it.center) || !(it.radius > 0) || !Number.isFinite(it.start) || !Number.isFinite(it.end)) return null;
      return { points: arcPoints(it.center, it.radius, it.radius, it.start * DEG, it.end * DEG), closed: false };
    }
    case 'circle': {
      if (!finite2(it.center) || !(it.radius > 0)) return null;
      return { points: arcPoints(it.center, it.radius, it.radius, 0, 2 * Math.PI).slice(0, -1), closed: true };
    }
    case 'ellipse': {
      if (!finite2(it.center) || !(it.rx > 0) || !(it.ry > 0)) return null;
      return { points: arcPoints(it.center, it.rx, it.ry, 0, 2 * Math.PI).slice(0, -1), closed: true };
    }
    default:
      return null;
  }
};

/** True when `it` is a well-formed plan symbol item (the load keeps only these). */
export const isPlanSymbolItem = (it: unknown): it is PlanSymbolItem => {
  if (!it || typeof it !== 'object') return false;
  const kind = (it as { kind?: unknown }).kind;
  if (kind !== 'line' && kind !== 'arc' && kind !== 'circle' && kind !== 'ellipse') return false;
  const fill = (it as { fill?: unknown }).fill;
  if (fill !== undefined && typeof fill !== 'string') return false;
  return itemOutline(it as PlanSymbolItem) !== null;
};

/** A symbol with its malformed items dropped, or undefined when none is left. */
export const sanitizePlanSymbol = (raw: unknown): ObjectPlanSymbol | undefined => {
  const items = (raw as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return undefined;
  const kept = items.filter(isPlanSymbolItem);
  return kept.length ? { items: kept } : undefined;
};

/**
 * A symbol flattened to strokes and fills, placed by `t` (absent = the
 * type's local frame). Fills come first in item order; each item's outline
 * strokes over every fill.
 */
export const planSymbolPaths = (sym: ObjectPlanSymbol | undefined, t?: Transform): SymbolPaths => {
  const local = localPlanSymbolPaths(sym);
  return t ? placePlanSymbolPaths(local, t) : local;
};

/**
 * A symbol's paths in the type's local frame, flattened once per symbol
 * object (incremental scale stage 15): every object placed from one def
 * content shares them and only applies its own transform. Shared and
 * read-only: callers never mutate the result.
 */
const localPathCache = new WeakMap<ObjectPlanSymbol, SymbolPaths>();
const EMPTY_PATHS: SymbolPaths = { strokes: [], fills: [] };
export const localPlanSymbolPaths = (sym: ObjectPlanSymbol | undefined): SymbolPaths => {
  if (!sym) return EMPTY_PATHS;
  const hit = localPathCache.get(sym);
  if (hit) return hit;
  const out: SymbolPaths = { strokes: [], fills: [] };
  for (const it of sym.items) {
    const o = itemOutline(it);
    if (!o) continue;
    const pts = o.points;
    const fill = 'fill' in it ? it.fill : undefined;
    if (fill && o.closed) out.fills.push({ ring: pts, color: fill });
    out.strokes.push({ points: o.closed ? [...pts, pts[0]] : pts, dashed: !!it.dashed });
  }
  localPathCache.set(sym, out);
  return out;
};

/** Local paths placed by a transform (fresh arrays; the same numbers as flattening in place). */
export const placePlanSymbolPaths = (local: SymbolPaths, t: Transform): SymbolPaths => ({
  strokes: local.strokes.map((s) => ({ points: s.points.map((p) => applyTransform(t, p)), dashed: s.dashed })),
  fills: local.fills.map((f) => ({ ring: f.ring.map((p) => applyTransform(t, p)), color: f.color })),
});

/** True when a placed object draws its type's plan symbol on plans. */
export const drawsPlanSymbol = (g: Pick<Group, 'planSymbol'> | undefined): boolean => !!g?.planSymbol && g.planSymbol.items.length > 0;

/** A placed object's plan symbol in world mm (its group transform applied). */
export const groupPlanSymbolPaths = (g: Group): SymbolPaths => planSymbolPaths(g.planSymbol, g.transform);

/** The local-frame bounds of a symbol ([minX, minY, maxX, maxY]), or null when empty. */
export const planSymbolBounds = (sym: ObjectPlanSymbol | undefined): [number, number, number, number] | null => {
  const { strokes } = planSymbolPaths(sym);
  let b: [number, number, number, number] | null = null;
  for (const s of strokes)
    for (const [x, y] of s.points) {
      if (!b) b = [x, y, x, y];
      else b = [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)];
    }
  return b;
};
