/**
 * Reviewer corrections (G37): building records for the append-only
 * `/api/corrections` ledger, reading the ledger back as threads, the panel's
 * filters, and the marker geometry the plan canvas and the sheet both draw.
 *
 * The ledger is append-only. A correction is a root record (no `resolves`);
 * every later word on it is a reply record that names it: `resolves` closes
 * it, `reopens` opens it again, `replyTo` adds a comment and leaves the status
 * as it was. Agent resolutions (a Claude Code session) and human ones read
 * the same way, as replies in the thread.
 */
import {
  newReviewId,
  type CorrectionAnchor,
  type CorrectionCategory,
  type CorrectionMark,
  type CorrectionRecord,
  type ReviewAuthorRole,
} from './types';

type Pt = [number, number];

export interface CorrectionAuthor {
  name: string;
  role: ReviewAuthorRole;
}

/** A new reviewer correction (a root record). */
export const newCorrection = (input: {
  author: CorrectionAuthor;
  projectId: string;
  anchor: CorrectionAnchor;
  category: CorrectionCategory;
  content: string;
  saveVersion?: number;
  at?: string;
}): CorrectionRecord => ({
  id: newReviewId('cor'),
  at: input.at ?? new Date().toISOString(),
  author: { ...input.author },
  projectId: input.projectId,
  ...(typeof input.saveVersion === 'number' ? { saveVersion: input.saveVersion } : {}),
  anchor: input.anchor,
  kind: 'redline',
  category: input.category,
  content: input.content.trim(),
});

export type ReplyAction = 'resolve' | 'reopen' | 'comment';

/** A reply on a correction: it resolves, reopens or only comments. */
export const newCorrectionReply = (input: {
  author: CorrectionAuthor;
  projectId: string;
  to: string;
  action: ReplyAction;
  content: string;
  at?: string;
}): CorrectionRecord => ({
  id: newReviewId('cor'),
  at: input.at ?? new Date().toISOString(),
  author: { ...input.author },
  projectId: input.projectId,
  anchor: {},
  kind: 'text',
  content: input.content.trim(),
  ...(input.action === 'resolve'
    ? { resolves: [input.to] }
    : input.action === 'reopen'
      ? { reopens: [input.to] }
      : { replyTo: [input.to] }),
});

/** The ids a record replies to, and how. */
const repliesTo = (r: CorrectionRecord): { ids: string[]; action: ReplyAction } | null => {
  if (r.resolves?.length) return { ids: r.resolves, action: 'resolve' };
  if (r.reopens?.length) return { ids: r.reopens, action: 'reopen' };
  if (r.replyTo?.length) return { ids: r.replyTo, action: 'comment' };
  return null;
};

export type CorrectionStatus = 'open' | 'resolved';

export interface CorrectionReply {
  record: CorrectionRecord;
  action: ReplyAction;
}

export interface CorrectionThread {
  root: CorrectionRecord;
  /** Oldest first. */
  replies: CorrectionReply[];
  status: CorrectionStatus;
}

const byTime = (a: CorrectionRecord, b: CorrectionRecord) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);

/**
 * The ledger as threads, newest correction first. A record is read once (the
 * ledger may repeat a row a client retried). The status is the last
 * resolve or reopen in the thread; a comment leaves it as it was.
 */
export const correctionThreads = (records: readonly CorrectionRecord[]): CorrectionThread[] => {
  const seen = new Set<string>();
  const unique = records.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
  const roots = new Map<string, CorrectionThread>();
  for (const r of unique) if (!repliesTo(r)) roots.set(r.id, { root: r, replies: [], status: 'open' });
  for (const r of [...unique].sort(byTime)) {
    const to = repliesTo(r);
    if (!to) continue;
    for (const id of to.ids) roots.get(id)?.replies.push({ record: r, action: to.action });
  }
  for (const t of roots.values()) {
    for (const rep of t.replies) {
      if (rep.action === 'resolve') t.status = 'resolved';
      else if (rep.action === 'reopen') t.status = 'open';
    }
  }
  return [...roots.values()].sort((a, b) => byTime(b.root, a.root));
};

/** Where a correction sits. */
export type CorrectionWhere = { kind: 'sheet'; id: string } | { kind: 'view'; id: string } | { kind: 'model' };

export const correctionWhere = (a: CorrectionAnchor): CorrectionWhere =>
  a.sheetId ? { kind: 'sheet', id: a.sheetId } : a.viewId ? { kind: 'view', id: a.viewId } : { kind: 'model' };

export interface CorrectionFilter {
  status: CorrectionStatus | 'all';
  category: CorrectionCategory | 'all';
  where: 'all' | 'sheet' | 'view';
  /** Case-insensitive words matched against the comment, the replies and the author. */
  text: string;
  /** Only this project's corrections; undefined shows every project. */
  projectId?: string;
}

/** The Where filter's bucket: a marker on a plan with no saved view counts with the views. */
const filterWhere = (a: CorrectionAnchor): 'sheet' | 'view' | 'model' => {
  const w = correctionWhere(a);
  return w.kind === 'model' && a.mark ? 'view' : w.kind;
};

export const DEFAULT_CORRECTION_FILTER: CorrectionFilter = { status: 'open', category: 'all', where: 'all', text: '' };

export const filterCorrectionThreads = (threads: readonly CorrectionThread[], f: CorrectionFilter): CorrectionThread[] => {
  const words = f.text.toLowerCase().split(/\s+/).filter(Boolean);
  return threads.filter((t) => {
    if (f.projectId !== undefined && t.root.projectId !== f.projectId) return false;
    if (f.status !== 'all' && t.status !== f.status) return false;
    if (f.category !== 'all' && t.root.category !== f.category) return false;
    if (f.where !== 'all' && filterWhere(t.root.anchor) !== f.where) return false;
    if (words.length) {
      const hay = [t.root.content, t.root.author.name, ...t.replies.map((r) => r.record.content)].join(' ').toLowerCase();
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
};

/** Open / resolved counts of a set of threads. */
export const correctionCounts = (threads: readonly CorrectionThread[]): { open: number; resolved: number } => ({
  open: threads.filter((t) => t.status === 'open').length,
  resolved: threads.filter((t) => t.status === 'resolved').length,
});

/** The surface a canvas shows: a sheet, a view, or a viewless plan of a Space. */
export type CorrectionSurface = Pick<CorrectionAnchor, 'sheetId' | 'viewId' | 'spaceId'>;

/** Whether a correction's marker belongs on a surface. */
export const onSurface = (a: CorrectionAnchor, s: CorrectionSurface): boolean => {
  if (!a.mark) return false;
  if (s.sheetId) return a.sheetId === s.sheetId;
  if (a.sheetId) return false;
  if (s.viewId) return a.viewId === s.viewId;
  return !a.viewId && (a.spaceId ?? null) === (s.spaceId ?? null);
};

/** The threads whose markers a surface draws. */
export const threadsOnSurface = (threads: readonly CorrectionThread[], s: CorrectionSurface): CorrectionThread[] =>
  threads.filter((t) => onSurface(t.root.anchor, s));

// --- marker geometry -----------------------------------------------------------

/**
 * A marker as polylines in its own frame, `size` setting the scale (a
 * point's radius, a cloud's scallop, an arrow's head). A point is a circle
 * with a cross, an arrow its shaft and head, a cloud its scalloped outline.
 */
export const markPolylines = (m: CorrectionMark, size: number): Pt[][] => {
  if (m.shape === 'point') {
    const [c] = m.pts;
    const r = size * 0.6;
    const ring: Pt[] = [];
    for (let i = 0; i <= 24; i++) {
      const t = (i / 24) * Math.PI * 2;
      ring.push([c[0] + Math.cos(t) * r, c[1] + Math.sin(t) * r]);
    }
    return [
      ring,
      [
        [c[0] - r * 0.5, c[1]],
        [c[0] + r * 0.5, c[1]],
      ],
      [
        [c[0], c[1] - r * 0.5],
        [c[0], c[1] + r * 0.5],
      ],
    ];
  }
  const [a, b] = m.pts;
  if (m.shape === 'arrow') return [[a, b], arrowHead(a, b, size)];
  return [cloudOutline(a, b, size)];
};

// --- marker geometry helpers ---------------------------------------------------

/** The clicks a marker shape takes. */
export const markClicks = (shape: CorrectionMark['shape']): number => (shape === 'point' ? 1 : 2);

/** A marker's centre: where a jump frames it. */
export const markCentre = (m: CorrectionMark): Pt => {
  const xs = m.pts.map((p) => p[0]);
  const ys = m.pts.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
};

/**
 * A revision cloud round the rectangle two corners span, as one closed
 * polyline (y up): scallops of about `bump` across, bulging outward.
 */
export const cloudOutline = (a: Pt, b: Pt, bump: number, steps = 6): Pt[] => {
  const x0 = Math.min(a[0], b[0]);
  const x1 = Math.max(a[0], b[0]);
  const y0 = Math.min(a[1], b[1]);
  const y1 = Math.max(a[1], b[1]);
  // Counter-clockwise (y up), so the outward normal of an edge d is (dy, -dx).
  const ring: Pt[] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  const out: Pt[] = [];
  for (let i = 0; i < 4; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % 4];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len === 0) continue;
    const ux = (q[0] - p[0]) / len;
    const uy = (q[1] - p[1]) / len;
    const nx = uy;
    const ny = -ux;
    const n = Math.max(1, Math.round(len / Math.max(bump, 1e-9)));
    const seg = len / n;
    for (let k = 0; k < n; k++) {
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        const along = (k + t) * seg;
        const lift = Math.sin(Math.PI * t) * seg * 0.5;
        out.push([p[0] + ux * along + nx * lift, p[1] + uy * along + ny * lift]);
      }
    }
  }
  if (out.length) out.push(out[0]);
  return out;
};

/** An arrow's head: two barbs `size` long either side of the head, as [barb, head, barb]. */
export const arrowHead = (tail: Pt, head: Pt, size: number): [Pt, Pt, Pt] => {
  const len = Math.hypot(head[0] - tail[0], head[1] - tail[1]) || 1;
  const ux = (head[0] - tail[0]) / len;
  const uy = (head[1] - tail[1]) / len;
  const bx = head[0] - ux * size;
  const by = head[1] - uy * size;
  const w = size * 0.45;
  return [
    [bx - uy * w, by + ux * w],
    head,
    [bx + uy * w, by - ux * w],
  ];
};
