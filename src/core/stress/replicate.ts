/**
 * Scale-out stress models (incremental scale, stage 17): a generated project
 * repeated as a campus of N sites, one coherent model.
 *
 * Copy 0 is the source model. Every other copy is the source's buildings,
 * site, rooms, objects, links and annotations again, with fresh ids and moved
 * by a grid offset in plan, so the copies never touch:
 * - **shared** tables stay single: storeys, parameters (so the "Storey wall
 *   height" parameter drives every copy's walls, the design's hub edit),
 *   materials, styles, slab, wall and opening types, imported model defs;
 * - **per copy** tables (walls, edges, solids, objects, rooms, stairs, roofs,
 *   railings, structural members, terrains, openings, links, glues, tags, plan dimensions) are
 *   copied with every id renamed `<id>_c<k>`;
 * - **source only**: views, sheets, section lines, schedules and annotations
 *   hosted in a section or elevation view (their coordinates are not plan
 *   coordinates). Plan views are shared, so a storey plan shows the campus.
 *
 * Ids are renamed generically: every string in a copied record that is an id
 * of a per-copy record, or a seeded id (`<prefix>_s<n>`) that is no key of a
 * shared table, gets the copy's suffix, as do record keys. Coordinates move
 * per kind ({@link translateCopy}); a table this module does not know how to
 * move throws when it has records, so a new kind cannot be copied unmoved.
 *
 * Group member geometry is in its group's local frame and stays put; the
 * group's placement moves. The result is checked in tests/scaleOut.test.ts:
 * a settle pass changes nothing, and every copy draws the source's walls and
 * solids moved by its offset.
 */
import type { Id, SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { groupEdgeIds } from '../group';

/** Tables every copy shares (kept once, ids unchanged). */
const SHARED = new Set<string>([
  'parameters',
  'layers',
  'levels',
  'pens',
  'lineTypes',
  'materials',
  'textures',
  'fills',
  'hatchPatterns',
  'projectInfo',
  'textStyles',
  'dimStyles',
  'stairStyles',
  'renovationFilters',
  'renovationStyles',
  'styles3d',
  'sectionProfiles',
  'slabTypes',
  'wallTypes',
  'openingTypes',
  'importedModelDefs',
  'keynotes',
  'viewPresets',
  'layerPresets',
  'variables',
  'referencePlanes',
]);

/** Tables kept from the source only. */
const SOURCE_ONLY = new Set<string>(['views', 'sectionLines', 'sheets', 'viewFolders', 'sheetGroups', 'issueSets', 'schedules']);

/** Per-copy tables whose records carry no plan coordinates of their own (or only relative ones). */
const UNMOVED = new Set<string>([
  'profiles',
  'links',
  'glues',
  'filletLinks',
  'extrusions',
  'componentDefs',
  'openings',
  'memberPlacements',
  'memberArrays',
  'solidOps',
  'filledRegions',
]);

/** Per-copy tables {@link translateCopy} moves. */
const MOVED = new Set<string>([
  'edges',
  'revolves',
  'walls',
  'groups',
  'annotations',
  'terrains',
  'stairs',
  'roofs',
  'rooms',
  'railings',
  'freeforms',
  'plants',
  'plantingAreas',
  'lamps',
  'importedModels',
  'structuralMembers',
]);

/** A seeded generator id (`<prefix>_s<base36>`). */
const SEEDED = /^[a-z][a-z0-9-]*_s[0-9a-z]+$/;

/** The suffix copy `k` gives its ids. */
export const copySuffix = (k: number): string => `_c${k}`;

/** Plan offset (mm) of copy `k` on a grid `cols` wide with the given pitch. */
export const copyOffset = (k: number, cols: number, pitch: Vec2): Vec2 => [(k % cols) * pitch[0], Math.floor(k / cols) * pitch[1]];

/** Plan extent of everything a copy moves (walls, edges, terrain, rooms, ...), for the grid pitch. */
const planExtent = (m: SceneModel): { min: Vec2; max: Vec2 } => {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const add = (p: readonly number[]) => {
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[1] > y1) y1 = p[1];
  };
  for (const t of Object.values(m.terrains)) t.boundary.forEach(add);
  for (const w of Object.values(m.walls)) w.baseline.forEach(add);
  for (const r of Object.values(m.roofs ?? {})) r.footprint.forEach(add);
  if (!Number.isFinite(x0)) return { min: [0, 0], max: [0, 0] };
  return { min: [x0, y0], max: [x1, y1] };
};

export interface ReplicateOptions {
  /** Copies in a grid row (default: ceil(sqrt(n))). */
  cols?: number;
  /** Gap between neighbouring sites (mm, default 10 m). */
  gap?: number;
  /** Progress per copy. */
  onProgress?: (done: number, total: number) => void;
}

/**
 * `m` repeated `n` times (n >= 1) as a grid of sites; copy 0 is `m` itself.
 * Returns a new model; `m` is not changed.
 */
export const replicateModel = (m: SceneModel, n: number, opts: ReplicateOptions = {}): SceneModel => {
  if (!Number.isInteger(n) || n < 1) throw new Error(`replicateModel: n must be a positive integer, got ${n}`);
  const src = m as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(src)) {
    if (!v || typeof v !== 'object' || Array.isArray(v) || k === 'docSettings' || k === 'tagTemplates') continue;
    if (SHARED.has(k) || SOURCE_ONLY.has(k) || UNMOVED.has(k) || MOVED.has(k)) continue;
    if (Object.keys(v).length > 0) throw new Error(`replicateModel: table "${k}" has records and no copy rule`);
  }
  const cols = opts.cols ?? Math.ceil(Math.sqrt(n));
  const ext = planExtent(m);
  const gap = opts.gap ?? 10_000;
  const pitch: Vec2 = [ext.max[0] - ext.min[0] + gap, ext.max[1] - ext.min[1] + gap];

  // Shared keys never rename, even when seeded.
  const sharedKeys = new Set<string>();
  for (const t of SHARED) for (const id of Object.keys((src[t] as Record<string, unknown> | undefined) ?? {})) sharedKeys.add(id);
  // Per-copy record ids rename even when not seeded.
  const ownKeys = new Set<string>();
  for (const t of [...MOVED, ...UNMOVED]) for (const id of Object.keys((src[t] as Record<string, unknown> | undefined) ?? {})) ownKeys.add(id);

  // Annotations a copy keeps: plan annotations (no host view, or a plan view), never schedules.
  const views = m.views;
  const copiesAnno = (a: { kind: string; viewId?: Id }): boolean =>
    a.kind !== 'schedule' && (!a.viewId || views[a.viewId]?.kind === 'plan');

  // Edges and revolves in a group's local frame do not move; their group does.
  const localEdges = new Set<Id>();
  for (const gid of Object.keys(m.groups)) for (const e of groupEdgeIds(m, gid)) localEdges.add(e);
  const members = new Set<Id>();
  for (const d of Object.values(m.componentDefs)) for (const id of d.memberIds) members.add(id);

  const out = structuredClone(m) as unknown as Record<string, Record<string, unknown>>;
  for (let k = 1; k < n; k++) {
    const suffix = copySuffix(k);
    const rename = (s: string): string => (ownKeys.has(s) || (SEEDED.test(s) && !sharedKeys.has(s)) ? s + suffix : s);
    const renameDeep = (v: unknown): unknown => {
      if (typeof v === 'string') return rename(v);
      if (Array.isArray(v)) return v.map(renameDeep);
      if (v && typeof v === 'object') {
        const o: Record<string, unknown> = {};
        for (const [key, x] of Object.entries(v)) o[rename(key)] = renameDeep(x);
        return o;
      }
      return v;
    };
    const d = copyOffset(k, cols, pitch);
    for (const t of [...MOVED, ...UNMOVED]) {
      const table = src[t] as Record<string, Record<string, unknown>> | undefined;
      if (!table) continue;
      const dst = (out[t] ??= {});
      for (const [id, rec] of Object.entries(table)) {
        if (t === 'annotations' && !copiesAnno(rec as { kind: string; viewId?: Id })) continue;
        const copy = renameDeep(rec) as Record<string, unknown>;
        translateCopy(t, id, copy, d, localEdges, members);
        dst[rename(id)] = copy;
      }
    }
    opts.onProgress?.(k, n - 1);
  }
  return out as unknown as SceneModel;
};

const mv = (p: number[], d: Vec2): number[] => {
  const q = p.slice();
  q[0] += d[0];
  q[1] += d[1];
  return q;
};
const mvAll = (ps: number[][] | undefined, d: Vec2): number[][] | undefined => ps?.map((p) => mv(p, d));

/**
 * Move one copied record by `d` in plan. `id` is the source id (the local
 * frame sets are keyed by it). Throws on an annotation kind it does not know.
 */
export const translateCopy = (table: string, id: Id, r: Record<string, unknown>, d: Vec2, localEdges: ReadonlySet<Id>, members: ReadonlySet<Id>): void => {
  const a = r as Record<string, any>;
  switch (table) {
    case 'edges':
      if (localEdges.has(id)) return;
      a.start = mv(a.start, d);
      a.end = mv(a.end, d);
      return;
    case 'revolves':
      if (members.has(id)) return;
      a.axisOrigin = mv(a.axisOrigin, d);
      return;
    case 'walls':
      a.baseline = mvAll(a.baseline, d);
      return;
    case 'groups':
      if (members.has(id)) return;
      a.transform = { ...a.transform, position: mv(a.transform.position, d) };
      return;
    case 'stairs':
      a.position = mv(a.position, d);
      return;
    case 'roofs':
      a.footprint = mvAll(a.footprint, d);
      return;
    case 'rooms':
      a.boundary = mvAll(a.boundary, d);
      if (a.holes) a.holes = a.holes.map((h: number[][]) => mvAll(h, d));
      if (a.seed) a.seed = mv(a.seed, d);
      return;
    case 'railings':
      a.path = mvAll(a.path, d);
      return;
    case 'freeforms':
      a.vertices = mvAll(a.vertices, d);
      return;
    case 'importedModels':
    case 'plants':
    case 'lamps':
      a.position = mv(a.position, d);
      return;
    case 'plantingAreas':
      a.boundary = mvAll(a.boundary, d);
      if (a.holes) a.holes = a.holes.map((h: number[][]) => mvAll(h, d));
      return;
    case 'structuralMembers':
      if (a.kind === 'column') a.position = mv(a.position, d);
      else {
        a.start = mv(a.start, d);
        a.end = mv(a.end, d);
      }
      return;
    case 'terrains':
      a.boundary = mvAll(a.boundary, d);
      if (a.holes) a.holes = a.holes.map((h: number[][]) => mvAll(h, d));
      for (const p of Object.values(a.points ?? {}) as { position: number[] }[]) p.position = mv(p.position, d);
      for (const c of Object.values(a.contours ?? {}) as { points: number[][] }[]) c.points = mvAll(c.points, d)!;
      for (const g of Object.values(a.regions ?? {}) as { outline: number[][] }[]) g.outline = mvAll(g.outline, d)!;
      return;
    case 'annotations':
      switch (a.kind) {
        case 'elementTag':
          a.position = mv(a.position, d);
          return;
        case 'dimension':
          for (const end of [a.a, a.b]) if (end?.point) end.point = mv(end.point, d);
          return;
        case 'text':
          a.position = mv(a.position, d);
          return;
        default:
          throw new Error(`replicateModel: annotation kind "${a.kind}" has no copy rule`);
      }
    default:
      return;
  }
};
