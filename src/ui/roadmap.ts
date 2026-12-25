/**
 * The roadmap: dated, workable items that the Timeline tab draws as bars and
 * that agents work off through `npm run roadmap` (scripts/roadmap.ts).
 *
 * Source of truth: src/ui/roadmap.json. The UI imports it through this
 * module, and the CLI reads, edits and rewrites the same file with
 * `setStatus` and `formatRoadmap`, so a status change lands in the same
 * commit as the work. React-free on purpose.
 *
 * Every item has a planned window (start..end, inclusive ISO dates), a status,
 * and optionally the items it depends on, the gap ids it closes, its PRs, and a decision
 * the owner must make before it can start. `validateRoadmap` holds the rules.
 */
import roadmapJson from './roadmap.json';

export type Lane = 'model' | 'drawings' | 'platform' | 'open';
export type Level = 1 | 2 | 3;
export type RoadmapStatus = 'planned' | 'active' | 'blocked' | 'done' | 'dropped';

export const LANE_IDS: readonly Lane[] = ['model', 'drawings', 'platform', 'open'];
export const STATUSES: readonly RoadmapStatus[] = ['planned', 'active', 'blocked', 'done', 'dropped'];

export interface RoadmapItem {
  /** Stable id: `OS-1`, `GAP-G30`, `PLAT-SHARING`. Never reused. */
  id: string;
  lane: Lane;
  level: Level;
  title: string;
  body: string;
  /** Planned window, ISO `YYYY-MM-DD`, both days included. */
  start: string;
  end: string;
  status: RoadmapStatus;
  dependsOn?: string[];
  /** Capability gap ids (`G30`) the item closes. */
  gaps?: string[];
  prs?: number[];
  /** A decision the owner makes before the item can start. */
  decision?: string;
  /** Day the item was done; set exactly when status is `done`. */
  doneOn?: string;
}

export interface RoadmapFile {
  /** The day the plan was last reviewed. Open items end on or after it. */
  asOf: string;
  items: RoadmapItem[];
}

export const ROADMAP: RoadmapFile = roadmapJson as RoadmapFile;
export const ROADMAP_ITEMS: readonly RoadmapItem[] = ROADMAP.items;
export const ROADMAP_PATH = 'src/ui/roadmap.json';
export const PR_URL = 'https://github.com/ownplan/ownplan/pull/';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[A-Z][A-Z0-9]*(-[A-Z0-9]+)*$/;

export const isIsoDate = (s: unknown): s is string => {
  if (typeof s !== 'string' || !ISO.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

export const isoToday = (now: Date = new Date()): string => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
};

/** An item is open while it may still be worked on. */
export const isOpen = (it: RoadmapItem): boolean => it.status !== 'done' && it.status !== 'dropped';

/**
 * Open items whose window ended before today. Kept out of validateRoadmap: the
 * calendar must not break a build. `npm run roadmap -- check` reports them.
 */
export const overdueItems = (file: RoadmapFile, today: string = isoToday()): RoadmapItem[] =>
  file.items.filter((it) => isOpen(it) && it.end < today);

/**
 * Every rule the roadmap keeps. Returns one message per broken rule; an empty
 * list means the file is valid. The CLI refuses to write a file that fails.
 */
export const validateRoadmap = (file: RoadmapFile): string[] => {
  const errors: string[] = [];
  if (!isIsoDate(file.asOf)) errors.push(`asOf "${file.asOf}" is not an ISO date`);
  const byId = new Map<string, RoadmapItem>();
  for (const it of file.items) {
    if (!ID.test(it.id)) errors.push(`${it.id}: id must be upper-case words joined by "-"`);
    if (byId.has(it.id)) errors.push(`${it.id}: duplicate id`);
    byId.set(it.id, it);
  }
  for (const it of file.items) {
    const at = it.id;
    if (!LANE_IDS.includes(it.lane)) errors.push(`${at}: unknown lane "${it.lane}"`);
    if (![1, 2, 3].includes(it.level)) errors.push(`${at}: level must be 1, 2 or 3`);
    if (!STATUSES.includes(it.status)) errors.push(`${at}: unknown status "${it.status}"`);
    if (!it.title?.trim()) errors.push(`${at}: empty title`);
    if (!it.body?.trim()) errors.push(`${at}: empty body`);
    if (/—/.test(`${it.title} ${it.body} ${it.decision ?? ''}`)) errors.push(`${at}: em dash in the text`);
    if (!isIsoDate(it.start)) errors.push(`${at}: start "${it.start}" is not an ISO date`);
    if (!isIsoDate(it.end)) errors.push(`${at}: end "${it.end}" is not an ISO date`);
    if (it.start > it.end) errors.push(`${at}: starts (${it.start}) after it ends (${it.end})`);
    if (it.status === 'done') {
      if (!isIsoDate(it.doneOn)) errors.push(`${at}: done without a doneOn date`);
    } else if (it.doneOn !== undefined) {
      errors.push(`${at}: doneOn set but status is ${it.status}`);
    }
    if (isOpen(it) && isIsoDate(file.asOf) && it.end < file.asOf) {
      errors.push(`${at}: open but its window ended ${it.end}, before asOf ${file.asOf}; replan it`);
    }
    for (const g of it.gaps ?? []) if (!/^G\d{2}$/.test(g)) errors.push(`${at}: gap id "${g}" is not G + two digits`);
    for (const pr of it.prs ?? []) if (!Number.isInteger(pr) || pr <= 0) errors.push(`${at}: PR "${pr}" is not a number`);
    for (const dep of it.dependsOn ?? []) {
      const d = byId.get(dep);
      if (!d) {
        errors.push(`${at}: depends on unknown item ${dep}`);
        continue;
      }
      if (dep === at) errors.push(`${at}: depends on itself`);
      // Same-day hand-over is allowed: a one-day item can follow another the day it ends.
      else if (it.start < d.end && d.status !== 'done' && d.status !== 'dropped') {
        errors.push(`${at}: starts ${it.start}, before its dependency ${dep} ends ${d.end}`);
      }
    }
  }
  // Cycles: depth-first search over dependsOn.
  const state = new Map<string, 1 | 2>();
  const visit = (id: string, path: string[]): void => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) {
      errors.push(`dependency cycle: ${[...path.slice(path.indexOf(id)), id].join(' -> ')}`);
      return;
    }
    state.set(id, 1);
    for (const dep of byId.get(id)?.dependsOn ?? []) if (byId.has(dep)) visit(dep, [...path, id]);
    state.set(id, 2);
  };
  for (const it of file.items) visit(it.id, []);
  return errors;
};

/**
 * What can be worked on now: planned or active items whose dependencies are
 * all done or dropped, active first, then by start date. Blocked items and items behind
 * an open dependency are left out.
 */
export const nextItems = (file: RoadmapFile = ROADMAP): RoadmapItem[] => {
  const byId = new Map(file.items.map((it) => [it.id, it]));
  return file.items
    .filter((it) => it.status === 'planned' || it.status === 'active')
    .filter((it) =>
      (it.dependsOn ?? []).every((d) => {
        const dep = byId.get(d);
        return !!dep && !isOpen(dep);
      }),
    )
    .sort(
      (a, b) =>
        Number(b.status === 'active') - Number(a.status === 'active') ||
        a.start.localeCompare(b.start) ||
        a.level - b.level ||
        a.id.localeCompare(b.id),
    );
};

export interface StatusChange {
  status: RoadmapStatus;
  /** A PR number to record on the item (appended once). */
  pr?: number;
  /** The day of the change; becomes doneOn when the status is done. Default: today. */
  on?: string;
}

/** A copy of the file with one item's status changed. Throws on an unknown id or a bad value. */
export const setStatus = (file: RoadmapFile, id: string, change: StatusChange): RoadmapFile => {
  const idx = file.items.findIndex((it) => it.id === id);
  if (idx < 0) throw new Error(`no roadmap item "${id}"`);
  if (!STATUSES.includes(change.status)) throw new Error(`unknown status "${change.status}" (${STATUSES.join(', ')})`);
  const prev = file.items[idx];
  // Re-marking a done item (to add a PR, say) keeps its completion day unless --on is given.
  const on = change.on ?? (prev.status === 'done' && prev.doneOn ? prev.doneOn : isoToday());
  if (!isIsoDate(on)) throw new Error(`--on "${on}" is not an ISO date`);
  if (change.pr !== undefined && (!Number.isInteger(change.pr) || change.pr <= 0)) {
    throw new Error(`--pr "${change.pr}" is not a PR number`);
  }
  const it: RoadmapItem = { ...prev, status: change.status };
  if (change.status === 'done') it.doneOn = on;
  else delete it.doneOn;
  if (change.pr !== undefined && !(it.prs ?? []).includes(change.pr)) it.prs = [...(it.prs ?? []), change.pr];
  const items = file.items.slice();
  items[idx] = normaliseKeys(it);
  return { ...file, items };
};

const KEY_ORDER: readonly (keyof RoadmapItem)[] = [
  'id', 'lane', 'level', 'title', 'body', 'start', 'end', 'status', 'dependsOn', 'gaps', 'prs', 'decision', 'doneOn',
];

/** The item with its keys in the file's order, so a rewrite changes only what changed. */
const normaliseKeys = (it: RoadmapItem): RoadmapItem => {
  const out: Record<string, unknown> = {};
  for (const k of KEY_ORDER) if (it[k] !== undefined) out[k] = it[k];
  for (const [k, v] of Object.entries(it)) if (!(k in out) && v !== undefined) out[k] = v;
  return out as unknown as RoadmapItem;
};

/**
 * The file as written to disk: two-space JSON with short arrays (ids, gaps,
 * PRs) on one line, ending in a newline. Formatting the file as it is checked
 * in returns it unchanged, so a status edit produces a minimal diff.
 */
export const formatRoadmap = (file: RoadmapFile): string => {
  const fmt = (v: unknown, indent: string): string => {
    if (Array.isArray(v)) {
      if (v.every((x) => x === null || typeof x !== 'object')) return `[${v.map((x) => JSON.stringify(x)).join(', ')}]`;
      const inner = indent + '  ';
      return `[\n${v.map((x) => inner + fmt(x, inner)).join(',\n')}\n${indent}]`;
    }
    if (v && typeof v === 'object') {
      const inner = indent + '  ';
      const entries = Object.entries(v).filter(([, x]) => x !== undefined);
      return `{\n${entries.map(([k, x]) => `${inner}${JSON.stringify(k)}: ${fmt(x, inner)}`).join(',\n')}\n${indent}}`;
    }
    return JSON.stringify(v);
  };
  return `${fmt({ asOf: file.asOf, items: file.items.map(normaliseKeys) }, '')}\n`;
};

/** One line per item, for the CLI. */
export const describeLine = (it: RoadmapItem): string => {
  const flags = [it.decision ? 'DECISION' : '', it.status !== 'planned' ? it.status : ''].filter(Boolean).join(' ');
  return `${it.id.padEnd(20)} ${it.start}..${it.end}  ${it.lane.padEnd(8)} L${it.level}  ${it.title}${flags ? `  [${flags}]` : ''}`;
};

/** The full record of one item, for the CLI. */
export const describeItem = (it: RoadmapItem, file: RoadmapFile = ROADMAP): string => {
  const byId = new Map(file.items.map((x) => [x.id, x]));
  const lines = [
    `${it.id}  ${it.title}`,
    `  lane ${it.lane}, level ${it.level}, status ${it.status}${it.doneOn ? ` on ${it.doneOn}` : ''}`,
    `  window ${it.start} .. ${it.end}`,
  ];
  if (it.decision) lines.push(`  DECISION (owner): ${it.decision}`);
  for (const d of it.dependsOn ?? []) lines.push(`  depends on ${d} (${byId.get(d)?.status ?? 'missing'}): ${byId.get(d)?.title ?? ''}`);
  if (it.gaps?.length) lines.push(`  gaps ${it.gaps.join(', ')}`);
  if (it.prs?.length) lines.push(`  PRs ${it.prs.map((n) => `#${n}`).join(', ')}`);
  const blocks = file.items.filter((x) => x.dependsOn?.includes(it.id)).map((x) => x.id);
  if (blocks.length) lines.push(`  unblocks ${blocks.join(', ')}`);
  lines.push('', `  ${it.body}`);
  return lines.join('\n');
};
