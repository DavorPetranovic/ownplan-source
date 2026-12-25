/**
 * Link and glue violations by change (incremental scale, stage 13; design
 * section 3, "Violations are kept per cell and measured in finish()").
 *
 * Up to stage 12 every changed commit, and every undo and redo, measured all
 * links (linkViolations, 6,293 on large, 3.4-7 ms) and all glues. Here the
 * error of each link is kept from the last model measured (the reference),
 * and a new model re-measures only the links a change can reach:
 *
 * - a link record that changed (or a new link);
 * - a link whose reference or dependent edge changed;
 * - a link whose driver reads a variable table whose owner record changed
 *   (a group, extrusion or revolve; '' = the model's own table, the
 *   `variables` field);
 * - a link whose driver read a parameter that changed (the parameters each
 *   link's driver read are recorded through a proxy when it is measured).
 *
 * Glues: a glue whose record changed, whose anchored edge or wall changed, or
 * (a line glue with a gap parameter) any parameter change.
 *
 * What changed comes from the commit's ChangeSet (the step from the model
 * the commit started from to its result) when the reference is that start
 * model, else from an identity diff of the reference and the new model (undo,
 * redo, a gesture end), which is exact because both are published models and
 * a published record is never written. An opaque step (a load) measures
 * everything. The result is linkViolations / glueViolations exactly,
 * including order (tests/scopedPasses.test.ts compares them on every step of
 * a fuzz).
 *
 * React-free and store-free.
 */
import type { Anchor, Id, Link, SceneModel } from '../types';
import { identityChangeSet, type ChangeSet } from '../changeSet';
import { linkError, type LinkViolation } from './resolve';
import { glueError, type GlueViolation } from './glueViolations';

const TOL = 0.5;

/** The parameter reads of one measure (ids; the values are compared through the ChangeSet). */
const recordingView = (m: SceneModel, sink: { ids: Set<Id> }): SceneModel => {
  const params = m.parameters;
  const proxy = new Proxy(params, {
    get(target, key, receiver) {
      if (typeof key === 'string') sink.ids.add(key);
      return Reflect.get(target, key, receiver);
    },
  });
  const view = Object.create(m) as SceneModel;
  Object.defineProperty(view, 'parameters', { value: proxy, enumerable: true });
  return view;
};

/** The owner key of a variable reference: '' for the model's own table. */
const ownerKey = (ref: { ownerId?: Id } | undefined): string | null => (ref ? (ref.ownerId ?? '') : null);

interface LinkIndex {
  links: object;
  pos: Map<Id, number>;
  byEdge: Map<Id, Id[]>;
  byOwner: Map<string, Id[]>;
}

const push = <K>(m: Map<K, Id[]>, k: K, id: Id) => {
  const l = m.get(k);
  if (l) l.push(id);
  else m.set(k, [id]);
};

const buildLinkIndex = (links: Record<Id, Link>): LinkIndex => {
  const pos = new Map<Id, number>();
  const byEdge = new Map<Id, Id[]>();
  const byOwner = new Map<string, Id[]>();
  let i = 0;
  for (const id of Object.keys(links)) {
    const l = links[id];
    pos.set(id, i++);
    push(byEdge, l.referenceEdgeId, id);
    if (l.dependentEdgeId !== l.referenceEdgeId) push(byEdge, l.dependentEdgeId, id);
    const o = ownerKey(l.distanceVariable);
    if (o !== null) push(byOwner, o, id);
  }
  return { links, pos, byEdge, byOwner };
};

interface State {
  ref: SceneModel;
  index: LinkIndex;
  /** Link id -> its error above the tolerance. */
  violators: Map<Id, number>;
  /** Link id -> the parameters its driver read; and the reverse. */
  reads: Map<Id, Id[]>;
  byParam: Map<Id, Set<Id>>;
}

let linkState: State | null = null;

/** How the last {@link scopedLinkViolations} call ran (tests and drivers). */
export const scopedViolationStats = { full: 0, scoped: 0, measured: 0, lastMeasured: 0, lastFull: false };

const OWNER_TABLES = ['groups', 'extrusions', 'revolves'] as const;

const measure = (s: State, m: SceneModel, id: Id, view: SceneModel, sink: { ids: Set<Id> }) => {
  const old = s.reads.get(id);
  if (old) for (const p of old) s.byParam.get(p)?.delete(id);
  const link = m.links[id];
  if (!link) {
    s.violators.delete(id);
    s.reads.delete(id);
    return;
  }
  sink.ids.clear();
  const e = linkError(view, link);
  const ids = [...sink.ids];
  s.reads.set(id, ids);
  for (const p of ids) {
    let set = s.byParam.get(p);
    if (!set) s.byParam.set(p, (set = new Set()));
    set.add(id);
  }
  if (e !== null && e > TOL) s.violators.set(id, e);
  else s.violators.delete(id);
};

const fullLinks = (m: SceneModel): State => {
  const s: State = { ref: m, index: buildLinkIndex(m.links), violators: new Map(), reads: new Map(), byParam: new Map() };
  const sink = { ids: new Set<Id>() };
  const view = recordingView(m, sink);
  for (const id of Object.keys(m.links)) measure(s, m, id, view, sink);
  return s;
};

const listOf = (s: State): LinkViolation[] => {
  const out: LinkViolation[] = [];
  for (const [linkId, error] of s.violators) out.push({ linkId, error });
  if (out.length > 1) out.sort((a, b) => s.index.pos.get(a.linkId)! - s.index.pos.get(b.linkId)!);
  return out;
};

/** The changes from `ref` to `m`: the hint's when it starts at `ref`, else an identity diff. */
const changesFrom = (ref: SceneModel, m: SceneModel, hint?: { from: SceneModel; changes: ChangeSet }): ChangeSet =>
  hint && hint.from === ref ? hint.changes : identityChangeSet(ref, m);

/**
 * `linkViolations(m)`, re-measuring only the links the step from the last
 * measured model can reach. `hint` is the commit's ChangeSet from `from` to `m`.
 */
export const scopedLinkViolations = (m: SceneModel, hint?: { from: SceneModel; changes: ChangeSet }): LinkViolation[] => {
  const s0 = linkState;
  if (s0 && s0.ref === m) return listOf(s0);
  const c = s0 ? changesFrom(s0.ref, m, hint) : null;
  if (!s0 || !c || c.opaque) {
    linkState = fullLinks(m);
    scopedViolationStats.full++;
    scopedViolationStats.lastFull = true;
    scopedViolationStats.lastMeasured = Object.keys(m.links).length;
    scopedViolationStats.measured += scopedViolationStats.lastMeasured;
    return listOf(linkState);
  }
  const s = s0;
  const dirty = new Set<Id>();
  const linkIds = c.tables.get('links');
  if (linkIds || (c.top.has('links') && m.links !== s.index.links)) {
    // Added, removed or edited links: their own errors, and a fresh index (order and edges).
    s.index = buildLinkIndex(m.links);
    if (linkIds) for (const id of linkIds) dirty.add(id);
    if (!linkIds) for (const id of Object.keys(m.links)) dirty.add(id);
  }
  const edges = c.tables.get('edges');
  if (edges) for (const e of edges) for (const id of s.index.byEdge.get(e) ?? []) dirty.add(id);
  for (const t of OWNER_TABLES) {
    const ids = c.tables.get(t);
    if (ids) for (const o of ids) for (const id of s.index.byOwner.get(o) ?? []) dirty.add(id);
  }
  if (c.top.has('variables')) for (const id of s.index.byOwner.get('') ?? []) dirty.add(id);
  const params = c.tables.get('parameters');
  if (params) for (const p of params) for (const id of s.byParam.get(p) ?? []) dirty.add(id);
  // A parameters field replaced as a whole (not a per-id change) re-reads every link that read any.
  if (c.top.has('parameters') && !params) for (const ids of s.byParam.values()) for (const id of ids) dirty.add(id);
  const sink = { ids: new Set<Id>() };
  const view = recordingView(m, sink);
  for (const id of dirty) measure(s, m, id, view, sink);
  s.ref = m;
  scopedViolationStats.scoped++;
  scopedViolationStats.lastFull = false;
  scopedViolationStats.lastMeasured = dirty.size;
  scopedViolationStats.measured += dirty.size;
  return listOf(s);
};

// ------------------------------------------------------------------ glues

/** The record an anchor reads (anchor.ts anchorLine / anchorPos): an edge or a wall. */
const anchorRecord = (a: Anchor): readonly [string, Id] => (a.kind === 'edge' || a.kind === 'vertex' ? ['edges', a.edgeId] : ['walls', a.wallId]);

interface GlueState {
  ref: SceneModel;
  glues: object | undefined;
  pos: Map<Id, number>;
  /** `table|id` of an anchored record -> the glues anchored on it. */
  byRecord: Map<string, Id[]>;
  violators: Map<Id, number>;
}

let glueState: GlueState | null = null;

const glueMeasure = (s: GlueState, m: SceneModel, id: Id) => {
  const g = m.glues?.[id];
  if (!g) {
    s.violators.delete(id);
    return;
  }
  const e = glueError(m, g);
  if (e !== null && e > TOL) s.violators.set(id, e);
  else s.violators.delete(id);
};

const glueIndex = (m: SceneModel, s: Pick<GlueState, 'pos' | 'byRecord' | 'glues'>) => {
  s.glues = m.glues;
  s.pos.clear();
  s.byRecord.clear();
  let i = 0;
  for (const [id, g] of Object.entries(m.glues ?? {})) {
    s.pos.set(id, i++);
    const ra = anchorRecord(g.a);
    const rb = anchorRecord(g.b);
    push(s.byRecord, `${ra[0]}|${ra[1]}`, id);
    if (ra[0] !== rb[0] || ra[1] !== rb[1]) push(s.byRecord, `${rb[0]}|${rb[1]}`, id);
  }
};

const glueList = (s: GlueState): GlueViolation[] => {
  const out: GlueViolation[] = [];
  for (const [glueId, error] of s.violators) out.push({ glueId, error });
  if (out.length > 1) out.sort((a, b) => s.pos.get(a.glueId)! - s.pos.get(b.glueId)!);
  return out;
};

/** `glueViolations(m)`, re-measuring only the glues the step from the last measured model can reach. */
export const scopedGlueViolations = (m: SceneModel, hint?: { from: SceneModel; changes: ChangeSet }): GlueViolation[] => {
  const s0 = glueState;
  if (s0 && s0.ref === m) return glueList(s0);
  const c = s0 ? changesFrom(s0.ref, m, hint) : null;
  if (!s0 || !c || c.opaque) {
    const s: GlueState = { ref: m, glues: undefined, pos: new Map(), byRecord: new Map(), violators: new Map() };
    glueIndex(m, s);
    for (const id of Object.keys(m.glues ?? {})) glueMeasure(s, m, id);
    glueState = s;
    return glueList(s);
  }
  const s = s0;
  const dirty = new Set<Id>();
  if (c.top.has('glues') || m.glues !== s.glues) {
    glueIndex(m, s);
    const ids = c.tables.get('glues');
    if (ids) for (const id of ids) dirty.add(id);
    else for (const id of Object.keys(m.glues ?? {})) dirty.add(id);
  }
  for (const t of ['edges', 'walls']) {
    const ids = c.tables.get(t);
    if (ids) for (const r of ids) for (const id of s.byRecord.get(`${t}|${r}`) ?? []) dirty.add(id);
  }
  // A line glue's gap can follow a parameter.
  if (c.tables.has('parameters') || c.top.has('parameters')) {
    for (const [id, g] of Object.entries(m.glues ?? {})) if (g.type === 'line' && g.gapParameterId) dirty.add(id);
  }
  for (const id of dirty) glueMeasure(s, m, id);
  s.ref = m;
  return glueList(s);
};

/** Forget both references (tests; a new store). */
export const resetScopedViolations = (): void => {
  linkState = null;
  glueState = null;
};
