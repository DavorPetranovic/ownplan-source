/**
 * The solver oracle after stage 12's behaviour fix 1 (idempotent cells,
 * design section 3), built on the frozen resolveModel (tests/oracle/
 * frozenSolver, pinned by hash).
 *
 * The rule the live kernel implements (src/core/solver/cellKernel.ts
 * `solveCell`): each solve cell repeats today's solve until a round changes
 * nothing, bit for bit; a round whose link loop runs the whole cap (every link
 * of the model plus 8) ends that cell's rounds; at most 64 rounds.
 *
 * Two oracles of that rule, both from frozen code:
 *
 * - `frozenFixpointResolve`: the flat frozen solve repeated until it changes
 *   nothing. Exact whenever no flat solve runs its cap: every cell then
 *   converges in every round, and a cell at its fixed point is left bit for
 *   bit by a further flat solve.
 * - When a flat solve does run its cap (a legacy cycle that cannot settle
 *   beside a cell that needs a second round), the flat repetition would stop
 *   every cell at once. The oracle then solves per cell: an independent
 *   union-find partition (profiles, link ends, fillet edges, every edge with
 *   an endpoint on a pinned corner), and for each cell the first flat solve
 *   moved, the frozen solve on the model with only that cell's links and
 *   fillets, padded with links to missing edges so its cap is the model-wide
 *   one, repeated by the same rule.
 *
 * Contact (a shared-vertex move meeting another cell): the kernel merges the
 * cells that met and solves again until no contact is left (stage 12 review,
 * cellSweep.ts solveWithContacts), which reaches the flat solve's fixed
 * point, so `frozenFixpointResolve` is its oracle as long as no round runs
 * the cap. tests/stage12Contact.test.ts checks it on the medium ceiling
 * panel edit with a loose line and with a linked box on the corner's path.
 * The per-cell oracle does not model contact; the store fuzzes count
 * contacts and none occurs in them.
 */
import type { Id, Link, SceneModel } from '@core/index';
import { resolveModel as frozenResolve, frozenResolveStats } from './frozenSolver/resolve';

/** The live kernel's bound (src/core/solver/cellKernel.ts MAX_ROUNDS), restated so the oracle does not import it. */
export const ORACLE_MAX_ROUNDS = 64;

const edgeSame = (x: SceneModel['edges'][string], y: SceneModel['edges'][string] | undefined): boolean => {
  if (!y) return false;
  if (!Object.is(x.start[0], y.start[0]) || !Object.is(x.start[1], y.start[1]) || !Object.is(x.end[0], y.end[0]) || !Object.is(x.end[1], y.end[1])) return false;
  const hx = Object.prototype.hasOwnProperty.call(x, 'sweep');
  const hy = Object.prototype.hasOwnProperty.call(y, 'sweep');
  return hx === hy && (!hx || Object.is(x.sweep, y.sweep));
};

/** Edge ids whose geometry differs between `a` and `b`, bit for bit. */
const movedEdges = (a: SceneModel, b: SceneModel): Id[] => {
  const out: Id[] = [];
  for (const id of Object.keys(a.edges)) if (!edgeSame(a.edges[id], b.edges[id])) out.push(id);
  return out;
};

/** Statistics of the last oracle call: frozen solves run, whether a round ran the cap, and whether the per-cell path ran. */
export const fixpointStats = { rounds: 0, capped: false, perCell: false };

/** The frozen solve repeated on `m` by the rule above; returns the result and whether a round ran the cap. */
const repeat = (m: SceneModel, rounds = ORACLE_MAX_ROUNDS): { model: SceneModel; capped: boolean } => {
  let cur = m;
  for (let r = 0; r < rounds; r++) {
    const n = frozenResolve(cur);
    fixpointStats.rounds++;
    const capped = frozenResolveStats.passes >= frozenResolveStats.maxPasses;
    const still = movedEdges(cur, n).length === 0;
    cur = n;
    if (capped) return { model: cur, capped: true };
    if (still) break;
  }
  return { model: cur, capped: false };
};

const VEPS = 1e-6;
const samePt = (a: readonly number[], b: readonly number[]): boolean => Math.abs(a[0] - b[0]) < VEPS && Math.abs(a[1] - b[1]) < VEPS;

/** Union-find cells of `m` (independent of src/core/solver/partition.ts): cell id per edge id. */
const cellsOf = (m: SceneModel): Map<Id, Id> => {
  const parent = new Map<Id, Id>();
  const find = (x: Id): Id => {
    let r = x;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    if (!parent.has(r)) parent.set(r, r);
    let c = x;
    while (c !== r) {
      const n = parent.get(c) ?? r;
      parent.set(c, r);
      c = n;
    }
    return r;
  };
  const join = (a: Id, b: Id) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const id of Object.keys(m.edges)) find(id);
  for (const p of Object.values(m.profiles)) for (let i = 1; i < p.edgeIds.length; i++) join(p.edgeIds[0], p.edgeIds[i]);
  for (const l of Object.values(m.links)) {
    join(l.referenceEdgeId, l.dependentEdgeId);
    if (l.type !== 'vertexOffset') continue;
    const dep = m.edges[l.dependentEdgeId];
    if (!dep) continue;
    const pin = l.dependentEnd === 'start' ? dep.start : dep.end;
    for (const e of Object.values(m.edges)) if (samePt(e.start, pin) || samePt(e.end, pin)) join(l.dependentEdgeId, e.id);
  }
  for (const f of Object.values(m.filletLinks ?? {})) {
    join(f.edge1Id, f.edge2Id);
    join(f.edge1Id, f.arcEdgeId);
  }
  const out = new Map<Id, Id>();
  for (const id of parent.keys()) out.set(id, find(id));
  return out;
};

/** The per-cell oracle: each cell the first flat solve moved, repeated alone with the model-wide cap. */
const perCell = (model: SceneModel, first: SceneModel): SceneModel => {
  fixpointStats.perCell = true;
  const cellOf = cellsOf(model);
  const active = new Set(movedEdges(model, first).map((id) => cellOf.get(id)!));
  const links = Object.values(model.links);
  const fillets = Object.values(model.filletLinks ?? {});
  let cur = model;
  for (const c of active) {
    const own: Link[] = links.filter((l) => cellOf.get(l.dependentEdgeId) === c || cellOf.get(l.referenceEdgeId) === c);
    const ownFillets = fillets.filter((f) => cellOf.get(f.edge1Id) === c);
    const sub: Record<Id, Link> = {};
    for (const l of own) sub[l.id] = l;
    for (let i = own.length; i < links.length; i++) {
      const id = `__pad${i}`;
      sub[id] = { id, type: 'parallelOffset', referenceEdgeId: `__missing_ref${i}`, dependentEdgeId: `__missing_dep${i}`, distance: 0, side: 'left' } as Link;
    }
    const subModel: SceneModel = { ...cur, links: sub, filletLinks: Object.fromEntries(ownFillets.map((f) => [f.id, f])) };
    const r = repeat(subModel);
    if (r.capped) fixpointStats.capped = true;
    cur = { ...r.model, links: model.links, filletLinks: model.filletLinks };
    if (!Object.prototype.hasOwnProperty.call(model, 'filletLinks')) delete (cur as Partial<SceneModel>).filletLinks;
  }
  return cur;
};

/** The frozen solve under stage 12's idempotent-cell rule (see the module comment). */
export const frozenFixpointResolve = (model: SceneModel): SceneModel => {
  fixpointStats.rounds = 0;
  fixpointStats.capped = false;
  fixpointStats.perCell = false;
  const first = frozenResolve(model);
  fixpointStats.rounds++;
  if (frozenResolveStats.passes < frozenResolveStats.maxPasses) {
    if (movedEdges(model, first).length === 0) return first;
    const r = repeat(first, ORACLE_MAX_ROUNDS - 1);
    if (!r.capped) return r.model;
  }
  return perCell(model, first);
};
