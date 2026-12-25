/**
 * Per-annotation model gate (incremental scale, stage 15; design section 6,
 * "Annotations become per-record nodes"): whether anything an annotation's
 * plan view draws from changed between two models, so a view can keep
 * rendering from the older model and skip its re-render (and the drei line
 * and text buffers it would rebuild) when a step did not touch it.
 *
 * A view is gated only for the kinds whose reads are listed here:
 *
 * - **dimension**: its record, the edges its anchors name, its dim style and
 *   number text style (DerivedDirty, deps/derivedDirty.ts), plus the pens and
 *   line types the style draws with (the whole tables: a touched pen or line
 *   type opens every dimension);
 * - **text note**: its record, its text style and its box outline's profile
 *   and edges (DerivedDirty), plus the project info when its text holds an
 *   autotext token (`{{`);
 * - **kit annotations** (`kitAnnoPrintSet`): an element tag's record and the
 *   inputs of its text (its target record, its kind's template and the tables
 *   {@link TAG_TEXT_READS} lists; its point on the plan is its own record); a
 *   keynote tag's record and the keynotes table; a revision
 *   cloud's record; a legend on every step (it reads materials, pens, fills
 *   and the storey's elements: never gated).
 *
 * A path the step log cannot walk (after an undo) is diffed by record
 * identity instead. Any other kind, and an opaque path (a load or an
 * unrelated model), counts as changed. The
 * guard is tests/stage15.test.ts: along a store fuzz, every view input that
 * changed between a view's gated model and the current one must have been
 * reported here.
 *
 * React-free and store-free: src/core must not import src/state.
 */
import { identityChangeSet, type ChangeSet } from '../changeSet';
import type { Annotation, ElementTagAnno, SceneModel, TagTargetKind } from '../types';
import { changesBetween, type ModelStep } from '../deps/modelSteps';
import { derivedDirty } from '../deps/derivedDirty';
import { OPENING_MARK_READS, openingMarks } from '../schedule/openingMarks';

/** What one step dirtied for annotations: records it wrote, and (on demand) DerivedDirty's read-time dependants. */
interface StepAnnoDirty {
  step: ModelStep;
  /** Annotation records the step wrote. */
  own: ReadonlySet<string>;
  /** DerivedDirty's annotations (anchors, styles); computed on first use. */
  derived: ReadonlySet<string> | null;
}

const byStep = new WeakMap<ChangeSet, StepAnnoDirty>();

/** Gate counters (tests, probes). */
export const annoGateStats = { stepsComputed: 0, derivedComputed: 0, kept: 0, opened: 0 };

const stepDirty = (step: ModelStep): StepAnnoDirty => {
  const known = byStep.get(step.changes);
  if (known) return known;
  annoGateStats.stepsComputed++;
  const out: StepAnnoDirty = { step, own: step.changes.tables.get('annotations') ?? new Set(), derived: null };
  byStep.set(step.changes, out);
  return out;
};

const derivedOf = (d: StepAnnoDirty): ReadonlySet<string> => {
  if (!d.derived) {
    annoGateStats.derivedComputed++;
    d.derived = derivedDirty(d.step.prev, d.step.next, d.step.changes).tables.get('annotations') ?? new Set();
  }
  return d.derived;
};

const touched = (c: ChangeSet, table: string): boolean => c.top.has(table) || c.tables.has(table);

/** The table an element tag's target lives in. */
const TARGET_TABLE: Readonly<Record<TagTargetKind, string>> = {
  wall: 'walls',
  opening: 'openings',
  room: 'rooms',
  roof: 'roofs',
  stair: 'stairs',
  structural: 'structuralMembers',
};

/**
 * Tables a tag's TEXT reads as a whole beyond its target record and its
 * kind's template (annoKit.ts tagTokenValues): a wall's material and
 * type and thickness; an opening's mark (numbered over every opening, its
 * wall's height and its type; see {@link tagTextChanged}); a roof's pitch
 * and a stair's metrics (their resolvers read storeys, walls and parameters);
 * a member's section profile. A room's text reads its record only. Checked
 * by the read recorder in tests/stage15.test.ts. The tag's place on the plan
 * is its own `position`, so the target's point and storey are not read.
 */
export const TAG_TEXT_READS: Readonly<Record<TagTargetKind, readonly string[]>> = {
  wall: ['materials', 'wallTypes', 'parameters'],
  opening: OPENING_MARK_READS,
  room: [],
  roof: ['walls', 'levels', 'wallTypes', 'parameters', 'roofs'],
  stair: ['levels', 'parameters', 'stairs'],
  structural: ['sectionProfiles'],
};

/** Whether a step changed the text of element tag `a` (its record aside). */
const tagTextChanged = ({ prev, next, changes: c }: ModelStep, a: ElementTagAnno): boolean => {
  const kind = a.target.kind;
  if (c.tables.get(TARGET_TABLE[kind])?.has(a.target.id)) return true;
  if (touched(c, 'tagTemplates')) {
    const ids = c.tables.get('tagTemplates');
    if (!ids || ids.has(kind)) return true;
  }
  if (TAG_TEXT_READS[kind].some((t) => touched(c, t))) {
    if (kind !== 'opening') return true;
    // A mark reads whole tables (a wall edit may renumber or leave every mark), so the mark itself is compared.
    const id = a.target.id;
    if (openingMarks(prev)[id] !== openingMarks(next)[id]) return true;
  }
  // A target table replaced without per-record ids (an opaque table write) is treated as changed.
  return c.top.has(TARGET_TABLE[kind]) && !c.tables.has(TARGET_TABLE[kind]);
};

/** Whether `a`'s kind is gated (its view may keep an older model). */
export const isGatedAnnotation = (a: Annotation): boolean =>
  a.kind === 'dimension' || a.kind === 'text' || a.kind === 'elementTag' || a.kind === 'keynote' || a.kind === 'revisionCloud';

/** Whether one step changed what `a`'s view draws. */
const stepOpens = (d: StepAnnoDirty, a: Annotation): boolean => {
  if (d.own.has(a.id)) return true;
  // A table listed in `top` with no ids was only re-ordered (changeSet.ts): no record changed, and no
  // view draws differently for its place in the table, so that alone opens nothing.
  const c = d.step.changes;
  switch (a.kind) {
    case 'dimension':
      return touched(c, 'pens') || touched(c, 'lineTypes') || derivedOf(d).has(a.id);
    case 'text':
      return (a.text.includes('{{') && touched(c, 'projectInfo')) || derivedOf(d).has(a.id);
    case 'keynote':
      return touched(c, 'keynotes');
    case 'elementTag':
      return tagTextChanged(d.step, a);
    case 'revisionCloud':
      return false;
    default:
      return true;
  }
};

/**
 * The two models as one step, diffed by record identity, when the step log
 * cannot walk from one to the other. The log keeps the latest step into each
 * model, so after an undo the model it restored names the undone model as
 * its predecessor and a view kept on an older model finds no path. An
 * identity diff names every record whose object differs (a superset of what
 * changed in value), so the rules above stay conservative on it. Null when
 * the diff is opaque (two unrelated models: a load). One diff per pair,
 * shared by every view on the same older model.
 */
const pairs = new WeakMap<SceneModel, WeakMap<SceneModel, ModelStep[] | null>>();
/** Pair diffs computed (tests, probes). */
export const annoGatePairStats = { diffs: 0 };
const pairStep = (from: SceneModel, to: SceneModel): ModelStep[] | null => {
  let byTo = pairs.get(from);
  if (!byTo) pairs.set(from, (byTo = new WeakMap()));
  if (byTo.has(to)) return byTo.get(to)!;
  annoGatePairStats.diffs++;
  const changes = identityChangeSet(from, to);
  const out = changes.opaque ? null : [{ prev: from, next: to, changes }];
  byTo.set(to, out);
  return out;
};

/**
 * Whether the view of annotation `a` (its record as on `to`) must re-render
 * when the model moves from `from` to `to`. True whenever unsure.
 */
export const annotationViewChanged = (from: SceneModel, to: SceneModel, a: Annotation): boolean => {
  if (from === to) return false;
  if (!isGatedAnnotation(a)) return true;
  const steps = changesBetween(from, to) ?? pairStep(from, to);
  if (!steps) {
    annoGateStats.opened++;
    return true;
  }
  for (const step of steps) {
    if (stepOpens(stepDirty(step), a)) {
      annoGateStats.opened++;
      return true;
    }
  }
  annoGateStats.kept++;
  return false;
};

/**
 * A gate for one view: `next(m, a)` returns the model the view renders from,
 * the last one it re-rendered on while nothing it draws changed since, else
 * `m`. Same input, same output, so it can serve as a store selector.
 */
export const annotationModelGate = () => {
  let last: SceneModel | null = null;
  return (m: SceneModel, a: Annotation | undefined): SceneModel => {
    if (last === m) return m;
    // The annotation's own record changing is in the step's change set, so it opens the gate.
    if (last && a && !annotationViewChanged(last, m, a)) return last;
    return (last = m);
  };
};
