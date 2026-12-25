/**
 * FROZEN ORACLE COPY (incremental scale, stage 3 review fix). Do not edit.
 *
 * Verbatim copy of src/core/parameters.ts at stream/scale 3c7c6956 (behaviour identical to f1af428d), imports
 * rewritten to the other frozen copies. The reference commit
 * (tests/oracle/referenceCommit.ts) runs only these copies, so the copy-on-write
 * commit (stage 4) and the scoped passes (stage 13) cannot share a bug with it.
 * Its content hash is pinned by tests/oracle/frozenCommit.test.ts.
 */
/**
 * Calculated global parameters (v74). A {@link Parameter} with an `expr` is
 * calculated: its value is that formula evaluated over OTHER parameters (never
 * variables, which are per-object; parameters are project-global). The result is
 * written back into `Parameter.value` on every commit and at load
 * ({@link recomputeCalculatedParameters}), so every reader of `.value` (links,
 * walls, extrusion heights, arcs, glue gaps, variable formulas, labels) and every
 * Space's synced copy of the table see the computed number with no change of
 * their own. Limits are not a separate field: `clamp()`, `min()` and `max()` in the
 * formula cover them.
 */
import type { Id, Parameter, SceneModel, Variable } from '../../../src/core/types';
import { evalExpr, exprRefs, parseExpr } from '../frozenSolver/expr';

/**
 * Every parameter's effective value: a plain parameter's `value`, a calculated
 * one's formula result. A cycle, a dangling reference, a parse error or a
 * non-finite result falls back to the parameter's last stored `value`, so the
 * model never blanks.
 */
export const evaluateParameters = (params: Record<Id, Parameter>): Map<Id, number> => {
  const out = new Map<Id, number>();
  const visiting = new Set<Id>();
  const evalOne = (id: Id): number | undefined => {
    const p = params[id];
    if (!p) return undefined;
    const done = out.get(id);
    if (done !== undefined) return done;
    if (!p.expr) {
      out.set(id, p.value);
      return p.value;
    }
    if (visiting.has(id)) return p.value; // cycle: break with the last computed value
    visiting.add(id);
    const ast = parseExpr(p.expr);
    const n = ast ? evalExpr(ast, evalOne) : NaN;
    visiting.delete(id);
    const v = Number.isFinite(n) ? n : p.value;
    out.set(id, v);
    return v;
  };
  for (const id of Object.keys(params)) evalOne(id);
  return out;
};

/**
 * The parameter table with every calculated parameter's `value` brought up to
 * date. Returns the SAME object when nothing changed (cheap identity for the
 * no-op commit check); otherwise a new table with fresh records for the changed
 * parameters only.
 */
export const recomputeCalculatedParameters = (params: Record<Id, Parameter>): Record<Id, Parameter> => {
  let calculated = false;
  for (const p of Object.values(params)) if (p.expr) calculated = true;
  if (!calculated) return params;
  const values = evaluateParameters(params);
  let next: Record<Id, Parameter> | null = null;
  for (const p of Object.values(params)) {
    if (!p.expr) continue;
    const v = values.get(p.id);
    if (v === undefined || v === p.value) continue;
    next ??= { ...params };
    next[p.id] = { ...p, value: v };
  }
  return next ?? params;
};

/**
 * Would giving parameter `id` the formula `src` (id-tokenised) create a cycle?
 * True when a parameter referenced by `src` can reach `id` again through the
 * table's existing formulas.
 */
export const wouldParameterCycle = (params: Record<Id, Parameter>, id: Id, src: string): boolean => {
  const seen = new Set<Id>();
  const stack = exprRefs(src).filter((r) => params[r]);
  while (stack.length) {
    const r = stack.pop()!;
    if (r === id) return true;
    if (seen.has(r)) continue;
    seen.add(r);
    const other = params[r];
    if (other?.expr) stack.push(...exprRefs(other.expr).filter((x) => params[x]));
  }
  return false;
};

/** Does any formula field of this variable reference `id`? */
const variableRefs = (v: Variable, id: Id): boolean =>
  [v.expr, v.min, v.max].some((s) => !!s && exprRefs(s).includes(id));

/** Variable tables of a model: the editor's own plus every placed owner's. */
const variableTables = (m: SceneModel): Record<Id, Variable>[] => [
  m.variables ?? {},
  ...Object.values(m.extrusions).map((e) => e.variables ?? {}),
  ...Object.values(m.revolves).map((r) => r.variables ?? {}),
  ...Object.values(m.groups).map((g) => g.variables ?? {}),
];

/**
 * Why parameter `id` cannot be deleted: a short reason naming the first thing
 * that still uses it, or null when nothing does. Scans every given model (the
 * active one and every parked Space, since parameters are project-global) for
 * a binding slot, a variable formula (expr, min, max) or another parameter's
 * formula. The panel and the store both call this, so they never disagree.
 */
export const parameterInUse = (models: SceneModel[], id: Id): string | null => {
  const first = models[0];
  if (first) {
    for (const p of Object.values(first.parameters)) {
      if (p.id !== id && p.expr && exprRefs(p.expr).includes(id)) return `Used in the formula of ${p.name}`;
    }
  }
  for (const m of models) {
    if (Object.values(m.links).some((l) => l.distanceParameterId === id)) return 'Used by a link';
    if (Object.values(m.extrusions).some((e) => e.heightParameterId === id || e.tilt?.angleParameterId === id))
      return 'Used by a solid';
    if (Object.values(m.edges).some((e) => e.radiusParameterId === id || e.sweepParameterId === id))
      return 'Used by an arc';
    if (Object.values(m.walls).some((w) => w.thicknessParameterId === id || w.heightParameterId === id))
      return 'Used by a wall';
    if (Object.values(m.filletLinks ?? {}).some((f) => f.radiusParameterId === id)) return 'Used by a fillet';
    if (Object.values(m.glues).some((g) => g.type === 'line' && g.gapParameterId === id)) return 'Used by a glue';
    if (Object.values(m.revolves).some((r) => r.sweepAngleParameterId === id)) return 'Used by a revolve';
    if (Object.values(m.referencePlanes ?? {}).some((p) => p.offsetParameterId === id))
      return 'Used by a reference plane';
    for (const table of variableTables(m)) {
      const v = Object.values(table).find((x) => variableRefs(x, id));
      if (v) return `Used in the formula of variable ${v.name}`;
    }
  }
  return null;
};
