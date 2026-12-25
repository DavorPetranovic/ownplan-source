/**
 * Link driver values with an identity-keyed cache (incremental scale, stage
 * 10; design section 2, rule 4: caches key on the record objects they read).
 *
 * A link's distance (or a rigid link's offset, or a fillet's radius) is a
 * function of the link record, the variable table its `distanceVariable`
 * points at, and, only when that table holds a formula or a limit or the link
 * names a parameter, the parameters table. The cache keeps the value per link
 * record together with those objects. It records an entry only while every
 * one of them sits in a sealed table (published by the store, or frozen),
 * which the store's contract keeps immutable for good (depsIndex.ts; a writer
 * copies a record before it writes). A lookup answers when the same objects
 * come back, wherever they now sit; anything else (a draft record, a writer
 * copy, a model a caller builds in place) evaluates exactly as before, so the
 * value is always today's `linkDistance` / `effectiveRigidOffset` /
 * `filletRadius`.
 */
import type { FilletLink, Id, Link, LinkVariableRef, RigidOffsetLink, SceneModel, Variable } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { linkDistance, effectiveRigidOffset, filletRadius } from '../model';
import { isSealedTable, isSealedVariableTable } from '../deps/depsIndex';

/** The variable table a reference resolves to, and whether its holder is sealed. Mirrors variableTableFor. */
const varTable = (m: SceneModel, ref: LinkVariableRef | undefined): { vt: Record<Id, Variable> | undefined; sealed: boolean } => {
  if (!ref) return { vt: undefined, sealed: true };
  if (!ref.ownerId) return { vt: m.variables, sealed: m.variables === undefined || isSealedTable(m.variables) };
  const id = ref.ownerId;
  const r = m.revolves[id];
  if (r) return { vt: r.variables, sealed: isSealedTable(m.revolves) || isSealedVariableTable(r.variables) };
  const ex = m.extrusions[id];
  if (ex) return { vt: ex.variables, sealed: isSealedTable(m.extrusions) || isSealedVariableTable(ex.variables) };
  const g = m.groups[id];
  if (g) return { vt: g.variables, sealed: isSealedTable(m.groups) || isSealedVariableTable(g.variables) };
  return { vt: undefined, sealed: isSealedTable(m.revolves) && isSealedTable(m.extrusions) && isSealedTable(m.groups) };
};

/** One parameter a computation read: whether it existed, and its value. */
interface ParamRead {
  id: Id;
  present: boolean;
  value: number | undefined;
}

interface Entry<V> {
  vt: object | undefined;
  /** The parameters the computation read, by value (a parameter edit misses only the entries that read it). */
  reads: ParamRead[];
  value: V;
}

const linkCache = new WeakMap<object, Entry<number>>();
const rigidCache = new WeakMap<object, Entry<Vec2>>();
const filletCache = new WeakMap<object, Entry<number>>();

/** Cache hits and misses since the last reset (the drivers and tests read them). */
export const driverStats = { hits: 0, misses: 0 };

const sameReads = (reads: ParamRead[], params: SceneModel['parameters']): boolean => {
  for (const r of reads) {
    const p = params[r.id];
    if (!!p !== r.present || (p && !Object.is(p.value, r.value))) return false;
  }
  return true;
};

/**
 * Run `compute` on a view of `m` whose parameters table records every id read
 * (the value plumbing reads parameters only as `parameters[id]`, then `.value`).
 */
const withParamReads = <V>(m: SceneModel, compute: (view: SceneModel) => V): { value: V; reads: ParamRead[] } => {
  const params = m.parameters;
  const seen = new Map<Id, ParamRead>();
  const proxy = new Proxy(params, {
    get(target, key, receiver) {
      const v = Reflect.get(target, key, receiver);
      if (typeof key === 'string' && !seen.has(key)) {
        const rec = Object.prototype.hasOwnProperty.call(target, key) ? (v as { value: number } | undefined) : undefined;
        seen.set(key, { id: key, present: !!rec, value: rec?.value });
      }
      return v;
    },
  });
  const view = Object.create(m) as SceneModel;
  Object.defineProperty(view, 'parameters', { value: proxy, enumerable: true });
  const value = compute(view);
  return { value, reads: [...seen.values()] };
};

const cached = <R extends object, V>(
  cache: WeakMap<object, Entry<V>>,
  m: SceneModel,
  rec: R,
  table: object | undefined,
  ref: LinkVariableRef | undefined,
  compute: (view: SceneModel) => V,
): V => {
  const { vt, sealed } = varTable(m, ref);
  // A read needs identity only: an entry is written only while the record and
  // the variable table it keys on sit in sealed tables, and an object once
  // sealed is never written again (a writer copies before it writes), so the
  // same objects later, even inside an unsealed copy of their table, still
  // hold the same data. Parameters are compared by value.
  const e = cache.get(rec);
  if (e && e.vt === vt && sameReads(e.reads, m.parameters)) {
    driverStats.hits++;
    return e.value;
  }
  driverStats.misses++;
  if (!(isSealedTable(table) && sealed)) return compute(m);
  const { value, reads } = withParamReads(m, compute);
  cache.set(rec, { vt, reads, value });
  return value;
};

/** `linkDistance(m, link)`, cached when its inputs are sealed. */
export const linkDistanceOf = (m: SceneModel, link: Link): number =>
  link.type === 'rigidOffset'
    ? linkDistance(m, link)
    : cached(linkCache, m, link, m.links, link.distanceVariable, (v) => linkDistance(v, link));

/** `effectiveRigidOffset(m, link)`, cached when its inputs are sealed. Callers must not write the result. */
export const rigidOffsetOf = (m: SceneModel, link: RigidOffsetLink): Vec2 =>
  cached(rigidCache, m, link, m.links, link.distanceVariable, (v) => effectiveRigidOffset(v, link));

/** `filletRadius(m, link)`, cached when its inputs are sealed. */
export const filletRadiusOf = (m: SceneModel, link: FilletLink): number =>
  cached(filletCache, m, link, m.filletLinks, link.radiusVariable, (v) => filletRadius(v, link));
