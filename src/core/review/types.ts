/**
 * P1 flywheel schema — the shared shape for everything the review loop
 * records, used by BOTH writers from day one:
 *
 * - `ActionEvent` — one row per store `commit()` (the single mutation choke
 *   point): who did what, which records it touched. Captured client-side
 *   (`state/actionLog.ts`), batched to the append-only `/api/events` ledger.
 * - `CorrectionRecord` — a structured finding anchored to model elements: a
 *   human redline later, an evaluator deficiency during the reproduction
 *   loop now. Appended to `/api/corrections`; a resolution is a LATER record
 *   (`resolves` set) referencing the original — the ledger itself is
 *   append-only, nothing is ever edited in place.
 *
 * Design constraints: pipeline provenance is mandatory on generated content,
 * authorship is on every record even while auth knows only one owner, and the
 * triage taxonomy is closed — PLATFORM (inexpressible), PIPELINE (agent
 * failed), SOURCE (input illegible/ambiguous).
 */

/**
 * Where the DURABLE FIX for a finding lives — the question triage answers
 * (taxonomy v2, 2026-08-08; the original 'pipeline' conflated the last two):
 *
 * - `platform` — the app cannot express/compute/draw it. Fix: build in src/.
 * - `harness`  — the loop's own machinery (reproduction scripts, evaluators,
 *   rasterizer, prompts, checklists, sheet composition) produced or permitted
 *   it. Fix: change loop tooling or process.
 * - `model`    — the agent misread or misjudged despite the harness giving it
 *   what it needed. No direct local fix: RECORD it (the error rate per
 *   capability is tracked data — exactly what a review layer must keep
 *   checking), MITIGATE with harness redundancy (verification metrics,
 *   browser cross-checks, checklists — how the tilt-sign and V12 errors were
 *   caught), and expect the class to shrink with model generations.
 * - `source`   — the input document is illegible/ambiguous/self-inconsistent.
 *   Logged; informs manifest provenance, never "fixed".
 *
 * Tie-break: attribute to the MOST UPSTREAM thing we control. If a harness
 * guard could reasonably have caught it, file `harness` (the guard's absence
 * is ours) — `model` is reserved for irreducible errors, so it never becomes
 * a dumping ground.
 */
export type ReviewTriage = 'platform' | 'harness' | 'model' | 'source';

export const REVIEW_TRIAGES: readonly ReviewTriage[] = ['platform', 'harness', 'model', 'source'];

/** Legacy label (pre-v2 rounds): accepted on read, normalized to 'harness'. */
const LEGACY_TRIAGE = 'pipeline';

export const isReviewTriage = (v: unknown): v is ReviewTriage =>
  typeof v === 'string' && (REVIEW_TRIAGES as readonly string[]).includes(v);

/** Who produced a record. `user` = a person in the app; the rest are headless. */
export type ReviewAuthorRole = 'user' | 'agent' | 'evaluator' | 'reviewer';

/** One store commit: the atom of the trajectory log. */
export interface ActionEvent {
  id: string;
  /** ISO timestamp (client clock — the server row adds its own created_at). */
  at: string;
  actor: string;
  projectId: string;
  /** Active Space at commit time (null = pre-Spaces context). */
  spaceId: string | null;
  /** Command/action name; 'unlabeled' until the commit site adopts labels. */
  label: string;
  /** Table name -> ids added, edited, or removed by this commit. */
  touched: Record<string, string[]>;
  /** SCHEMA_VERSION of the model at commit time (renderer provenance). */
  schema: number;
}

/** The marker shapes a reviewer places (G37). */
export type CorrectionMarkShape = 'point' | 'cloud' | 'arrow';

export const CORRECTION_MARK_SHAPES: readonly CorrectionMarkShape[] = ['point', 'cloud', 'arrow'];

/**
 * A reviewer's marker, in the anchor's own 2D frame: paper mm (y up) on a
 * sheet, the view's drawing coordinates on a plan or cut (plan mm, or a
 * section's h / v). A point has one position, an arrow its tail then its
 * head, a cloud two opposite corners.
 */
export interface CorrectionMark {
  shape: CorrectionMarkShape;
  pts: [number, number][];
}

/** What a human correction is about (closed list, the Corrections panel filter). */
export type CorrectionCategory = 'design' | 'drafting' | 'compliance' | 'coordination' | 'query';

export const CORRECTION_CATEGORIES: readonly CorrectionCategory[] = ['design', 'drafting', 'compliance', 'coordination', 'query'];

export const isCorrectionCategory = (v: unknown): v is CorrectionCategory =>
  typeof v === 'string' && (CORRECTION_CATEGORIES as readonly string[]).includes(v);

export interface CorrectionAnchor {
  spaceId?: string;
  /** Model record ids the finding is about (the associative anchor). */
  elementIds?: string[];
  sheetId?: string;
  /** The view (plan, section, elevation) the marker was placed on. */
  viewId?: string;
  /** Plan-space point (mm) when the finding is spatial but element-less. */
  point?: [number, number];
  /** The reviewer's marker (G37). */
  mark?: CorrectionMark;
}

export interface CorrectionRecord {
  id: string;
  at: string;
  author: { name: string; role: ReviewAuthorRole };
  projectId: string;
  /** Server save version the finding was made against, when known. */
  saveVersion?: number;
  anchor: CorrectionAnchor;
  kind: 'redline' | 'text' | 'check-flag' | 'deficiency';
  /** Reproduction-loop classification; absent on plain human corrections. */
  triage?: ReviewTriage;
  /** A reviewer's category (human corrections, G37). */
  category?: CorrectionCategory;
  content: string;
  /** What generated the content under review (mandatory for generated work). */
  provenance?: { pipeline: string; version: string };
  /** Set on a RESOLUTION record: the correction id(s) this record closes. */
  resolves?: string[];
  /** Set on a reply that opens the named correction(s) again (G37). */
  reopens?: string[];
  /** Set on a reply that only comments on the named correction(s) (G37). */
  replyTo?: string[];
  /** ActionEvent ids of the commits that implemented the fix. */
  resolvedByEventIds?: string[];
}

let idCounter = 0;

/** Monotonic-enough client id: time base36 + an in-session counter. */
export const newReviewId = (prefix: string): string =>
  `${prefix}_${Date.now().toString(36)}_${(idCounter++).toString(36)}`;

const isPt = (p: unknown): p is [number, number] =>
  Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === 'number' && Number.isFinite(n));

/** A marker as read back, or undefined when it is malformed (the record then keeps its other anchors). */
export const normalizeMark = (raw: unknown): CorrectionMark | undefined => {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const m = raw as { shape?: unknown; pts?: unknown };
  if (!(CORRECTION_MARK_SHAPES as readonly unknown[]).includes(m.shape)) return undefined;
  if (!Array.isArray(m.pts) || !m.pts.every(isPt)) return undefined;
  const need = m.shape === 'point' ? 1 : 2;
  if (m.pts.length !== need) return undefined;
  return { shape: m.shape as CorrectionMarkShape, pts: m.pts.map((p) => [p[0], p[1]] as [number, number]) };
};

const normalizeAnchor = (raw: unknown): CorrectionAnchor => {
  if (typeof raw !== 'object' || raw === null) return {};
  const a = raw as Record<string, unknown>;
  const mark = normalizeMark(a.mark);
  const rest = { ...a };
  delete rest.mark;
  return { ...(rest as CorrectionAnchor), ...(mark ? { mark } : {}) };
};

/**
 * Validate/normalize a raw parsed correction (e.g. read back from the
 * ledger). Returns null when structurally unusable rather than throwing —
 * ledger readers skip bad rows, they don't die on them.
 */
/** A reply's target ids: a list, or the single id older ledger rows store as a string. */
const idList = <K extends string>(key: K, v: unknown): Partial<Record<K, string[]>> => {
  const ids = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : null;
  return ids ? ({ [key]: ids } as Partial<Record<K, string[]>>) : {};
};

export const normalizeCorrection = (raw: unknown): CorrectionRecord | null => {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.content !== 'string') return null;
  const author = (typeof r.author === 'object' && r.author !== null ? r.author : {}) as Record<string, unknown>;
  const kind = r.kind === 'redline' || r.kind === 'text' || r.kind === 'check-flag' || r.kind === 'deficiency'
    ? r.kind
    : 'text';
  return {
    id: r.id,
    at: typeof r.at === 'string' ? r.at : new Date(0).toISOString(),
    author: {
      name: typeof author.name === 'string' ? author.name : 'unknown',
      role:
        author.role === 'user' || author.role === 'agent' || author.role === 'evaluator' || author.role === 'reviewer'
          ? author.role
          : 'user',
    },
    projectId: typeof r.projectId === 'string' ? r.projectId : '',
    ...(typeof r.saveVersion === 'number' ? { saveVersion: r.saveVersion } : {}),
    anchor: normalizeAnchor(r.anchor),
    kind,
    ...(isCorrectionCategory(r.category) ? { category: r.category } : {}),
    ...(isReviewTriage(r.triage)
      ? { triage: r.triage }
      : r.triage === LEGACY_TRIAGE
        ? { triage: 'harness' as const }
        : {}),
    content: r.content,
    ...(typeof r.provenance === 'object' && r.provenance !== null
      ? { provenance: r.provenance as { pipeline: string; version: string } }
      : {}),
    ...idList('resolves', r.resolves),
    ...idList('reopens', r.reopens),
    ...idList('replyTo', r.replyTo),
    ...(Array.isArray(r.resolvedByEventIds)
      ? { resolvedByEventIds: r.resolvedByEventIds.filter((x): x is string => typeof x === 'string') }
      : {}),
  };
};
