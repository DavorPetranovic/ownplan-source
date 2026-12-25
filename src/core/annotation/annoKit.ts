/**
 * The annotation kit (v97, gaps G17 and G18): text leaders, keynote tags and
 * the keynote legend, legend tables of fills, hatches and line types,
 * revision clouds, and element tags on walls, openings, rooms, roofs, stairs
 * and structural members.
 *
 * Every kit annotation draws through ONE neutral primitive set
 * ({@link kitAnnoPrintSet}: lines, texts and fills, the shape of
 * `export/annoPrint.ts`), which the plan canvas, the SVG emitter and the PDF
 * emitter all draw verbatim, so screen and print cannot disagree. Geometry is
 * in the annotation's frame (plan mm, or (h, v) in a section or elevation
 * view); text heights are paper mm, like the rest of the print set.
 */
import {
  LEVEL_0_ID,
  isFreeOpening,
  type Annotation,
  type ElementTagAnno,
  type Fill,
  type Id,
  type Keynote,
  type KeynoteAnno,
  type Leader,
  type LeaderEnd,
  type LegendAnno,
  type LegendEntry,
  type RevisionCloudAnno,
  type SceneModel,
  type TagTarget,
  type TagTargetKind,
  type WallOpening,
} from '../types';
import type { Vec2 } from '../geometry/vec2';
import { inPlaceWriter, type Writes } from '../modelWriter';
import { readSnapshot } from '../cloneData';
import type { AnnoPrintSet } from '../export/annoPrint';
import { pointInPolygon } from '../geometry/pointInPolygon';
import { polygonCentroid } from '../geometry/polygon';
import { buildLevelIndex, isShownOnLevel, levelOfExtrusion, levelOfWall, wallThickness } from '../model';
import { openingSpanPoints, openingQuad, openingThickness } from '../wall/openings';
import { openingMarks } from '../schedule/openingMarks';
import { wallOutline } from '../wall/outline';
import { roomLevelId, roomTagPoint, roomsOf, pointInRoom } from '../rooms';
import { roofHomeLevel, roofPitch, resolveRoof } from '../roofs/resolve';
import { roofPlanRing } from '../roofs/tool';
import { resolveStair, stairRiserHeights } from '../stairs/resolve';
import { stairStoreyRole } from '../stairs/style';
import { structuralHit, structuralOnStorey, structuralMembersOf } from '../structural';
import { resolveSectionProfile } from '../profiles/resolve';
import { fillPaintOf } from '../appearance/fillRegions';
import { blendHexColors } from '../appearance/hatch';
import { dashSegmentsAlong, modelDashPattern } from '../appearance/lineType';

// ── Sizes (paper mm) ─────────────────────────────────────────────────────────

/** Glyph height of tag and keynote text. */
export const KIT_TEXT_MM = 2.5;
/** Estimated glyph advance as a share of the height (the bounds estimate in annoPrint uses the same). */
export const KIT_CHAR_W = 0.55;
/** Padding between a tag's text and its box. */
const BOX_PAD_MM = 1;
const LINE_MM = 0.18;
const CLOUD_MM = 0.35;
/** Chord of one cloud scallop. */
export const CLOUD_ARC_MM = 8;
const ARROW_LEN_MM = 2.5;
const ARROW_HALF_MM = 0.8;
const DOT_MM = 0.7;
const TRIANGLE_MM = 7;
const LEGEND_SWATCH: [number, number] = [12, 5];
const LEGEND_PITCH_MM = 7;
const LEGEND_LABEL_AT_MM = 15;

export const KIT_INK = '#334155';
const KIT_LABEL_INK = '#475569';
const KIT_RULE_INK = '#94a3b8';

// ── Kinds ─────────────────────────────────────────────────────────────────────

export type KitAnno = KeynoteAnno | LegendAnno | RevisionCloudAnno | ElementTagAnno;

/** True for the four kit annotation kinds of v97 (text leaders ride on the text note). */
export const isKitAnno = (a: Annotation | null | undefined): a is KitAnno =>
  !!a && (a.kind === 'keynote' || a.kind === 'legend' || a.kind === 'revisionCloud' || a.kind === 'elementTag');

/** Whether a plan kit annotation shows on storey `levelId` (absent storey = every storey). */
export const kitAnnoOnLevel = (a: KitAnno, levelId: Id): boolean => !a.levelId || a.levelId === levelId;

// ── Element tags ──────────────────────────────────────────────────────────────

export const TAG_TARGET_KINDS: readonly TagTargetKind[] = ['wall', 'opening', 'room', 'roof', 'stair', 'structural'];

/** The template each kind tags with when the project sets none. */
export const DEFAULT_TAG_TEMPLATES: Readonly<Record<TagTargetKind, string>> = {
  wall: '{type}',
  opening: '{mark}',
  room: '{number} {name}',
  roof: '{pitch}',
  stair: '{risers} R',
  structural: '{profile}',
};

/** The tokens each kind's template can use. */
export const TAG_TOKENS: Readonly<Record<TagTargetKind, readonly string[]>> = {
  wall: ['type', 'mark', 'name', 'thickness', 'material'],
  opening: ['mark', 'width', 'sill', 'kind'],
  room: ['number', 'name'],
  roof: ['pitch', 'name'],
  stair: ['risers', 'riser', 'name'],
  structural: ['profile', 'name'],
};

/** The template a kind tags with. */
export const tagTemplateOf = (m: Pick<SceneModel, 'tagTemplates'>, kind: TagTargetKind): string =>
  m.tagTemplates?.[kind] ?? DEFAULT_TAG_TEMPLATES[kind];

const roundMm = (v: number): string => `${Math.round(v)}`;

/** The token values of a tag's element, or null when the element is gone. */
export const tagTokenValues = (m: SceneModel, t: TagTarget): Record<string, string> | null => {
  switch (t.kind) {
    case 'wall': {
      const w = m.walls[t.id];
      if (!w) return null;
      const material = w.materialId ? m.materials[w.materialId]?.name ?? '' : '';
      const thickness = roundMm(wallThickness(m, w));
      // The wall type's mark (v96), the one its schedule row carries; else the material, else the thickness.
      const mark = (w.wallTypeId && m.wallTypes?.[w.wallTypeId]?.mark?.trim()) || '';
      return { type: mark || material || thickness, mark, name: w.name, thickness, material };
    }
    case 'opening': {
      const o = m.openings?.[t.id];
      if (!o) return null;
      return {
        mark: openingMarks(m)[o.id] ?? '',
        width: roundMm(o.width),
        sill: o.sillHeight === undefined ? '' : roundMm(o.sillHeight),
        kind: o.kind === 'door' ? 'Door' : 'Window',
      };
    }
    case 'room': {
      const r = m.rooms?.[t.id];
      if (!r) return null;
      return { number: r.number, name: r.name };
    }
    case 'roof': {
      const r = m.roofs?.[t.id];
      if (!r) return null;
      const deg = (roofPitch(m, r) * 180) / Math.PI;
      return { pitch: `${Number(deg.toFixed(1))}°`, name: r.name };
    }
    case 'stair': {
      const s = m.stairs?.[t.id];
      if (!s) return null;
      const metrics = resolveStair(m, s).metrics;
      return { risers: `${metrics.risers}`, riser: stairRiserHeights(metrics, 0).join(' / '), name: s.name };
    }
    case 'structural': {
      const x = m.structuralMembers?.[t.id];
      if (!x) return null;
      return { profile: resolveSectionProfile(m, x.sectionProfileId).name, name: x.name };
    }
  }
};

/** Fill a template's `{token}`s; an unknown token stays as typed. */
export const fillTagTemplate = (template: string, values: Record<string, string>): string =>
  template.replace(/\{(\w+)\}/g, (all, key: string) => (key in values ? values[key] : all)).replace(/\s+/g, ' ').trim();

/** The text a tag on `t` shows, or null when the element is gone. */
export const elementTagText = (m: SceneModel, t: TagTarget): string | null => {
  const values = tagTokenValues(m, t);
  return values ? fillTagTemplate(tagTemplateOf(m, t.kind), values) : null;
};

/** Whether the element a tag names exists. */
export const tagTargetExists = (m: SceneModel, t: TagTarget): boolean => tagTokenValues(m, t) !== null;

/** Whether the element a tag names exists, by a record lookup only (cheap enough for every commit). */
export const tagTargetPresent = (m: SceneModel, t: TagTarget): boolean => {
  switch (t.kind) {
    case 'wall':
      return !!m.walls[t.id];
    case 'opening':
      return !!m.openings?.[t.id];
    case 'room':
      return !!m.rooms?.[t.id];
    case 'roof':
      return !!m.roofs?.[t.id];
    case 'stair':
      return !!m.stairs?.[t.id];
    case 'structural':
      return !!m.structuralMembers?.[t.id];
    default:
      return false;
  }
};

/**
 * Element tags whose element is gone leave with it: every commit runs this, so
 * the delete and its tags are one undo step and no invisible tag lingers.
 */
export const pruneOrphanElementTags = (m: SceneModel): SceneModel => {
  pruneOrphanElementTagsW(inPlaceWriter(m));
  return m;
};

/** {@link pruneOrphanElementTags} through a writer (the commit's pass, incremental scale stage 4). */
export const pruneOrphanElementTagsW = (w: Writes): void => {
  for (const [id, a] of Object.entries(w.model.annotations))
    if (a.kind === 'elementTag' && !(a.target && tagTargetPresent(w.model, a.target))) w.remove('annotations', id);
};

/** A storey going away: its plan kit annotations move to `fallback`, as its elements do. */
export const retargetKitAnnoLevel = (m: SceneModel, levelId: Id, fallback: Id): void => {
  for (const a of Object.values(m.annotations)) if (isKitAnno(a) && a.levelId === levelId) a.levelId = fallback;
};

/** The plan point an element's tag sits at by default (the element's middle). */
export const tagTargetPoint = (m: SceneModel, t: TagTarget): Vec2 | null => {
  switch (t.kind) {
    case 'wall': {
      const w = m.walls[t.id];
      if (!w || w.baseline.length < 2) return null;
      const a = w.baseline[0];
      const b = w.baseline[w.baseline.length - 1];
      return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    }
    case 'opening': {
      const o = m.openings?.[t.id];
      const span = o ? openingSpanPoints(m, o) : null;
      return span ? [(span.start[0] + span.end[0]) / 2, (span.start[1] + span.end[1]) / 2] : null;
    }
    case 'room': {
      const r = m.rooms?.[t.id];
      return r ? roomTagPoint(m, r) : null;
    }
    case 'roof': {
      const r = m.roofs?.[t.id];
      const ring = r ? roofPlanRing(resolveRoof(m, r), r) : [];
      return ring.length >= 3 ? polygonCentroid(ring) : null;
    }
    case 'stair': {
      const s = m.stairs?.[t.id];
      const ring = s ? resolveStair(m, s).plan.footprint[0] : undefined;
      return ring && ring.length >= 3 ? polygonCentroid(ring) : s ? [s.position[0], s.position[1]] : null;
    }
    case 'structural': {
      const x = m.structuralMembers?.[t.id];
      if (!x) return null;
      if (x.kind === 'column') return [x.position[0], x.position[1]];
      return [(x.start[0] + x.end[0]) / 2, (x.start[1] + x.end[1]) / 2];
    }
  }
};

/** The storey an opening's tag goes on: a free opening's own (v118), a hosted one's wall's. */
const openingTagLevelId = (m: SceneModel, o: WallOpening): Id =>
  isFreeOpening(o) ? o.levelId : (levelOfWall(m, o.wallId)?.id ?? LEVEL_0_ID);

/** The storey an element's plan tag goes on. */
export const tagTargetLevelId = (m: SceneModel, t: TagTarget): Id => {
  switch (t.kind) {
    case 'wall':
      return levelOfWall(m, t.id)?.id ?? LEVEL_0_ID;
    case 'opening': {
      const o = m.openings?.[t.id];
      return o ? openingTagLevelId(m, o) : LEVEL_0_ID;
    }
    case 'room': {
      const r = m.rooms?.[t.id];
      return r ? roomLevelId(r) : LEVEL_0_ID;
    }
    case 'roof': {
      const r = m.roofs?.[t.id];
      return (r && roofHomeLevel(m, r)?.id) || LEVEL_0_ID;
    }
    case 'stair':
      return m.stairs?.[t.id]?.levelId ?? LEVEL_0_ID;
    case 'structural':
      return m.structuralMembers?.[t.id]?.levelId ?? LEVEL_0_ID;
  }
};

/** Whether an element shows on the plan of storey `levelId`. */
export const tagTargetOnLevel = (m: SceneModel, t: TagTarget, levelId: Id): boolean => {
  switch (t.kind) {
    case 'wall':
    case 'opening': {
      const o = t.kind === 'opening' ? m.openings?.[t.id] : undefined;
      // A free opening (v118) shows on its home storey only.
      if (o && isFreeOpening(o)) return o.levelId === levelId;
      const w = m.walls[t.kind === 'wall' ? t.id : o?.wallId ?? ''];
      return !!w && isShownOnLevel(w, levelId, buildLevelIndex(m));
    }
    case 'stair': {
      const s = m.stairs?.[t.id];
      return !!s && stairStoreyRole(m, s, levelId) !== null;
    }
    case 'structural': {
      const x = m.structuralMembers?.[t.id];
      return !!x && structuralOnStorey(m, x, levelId);
    }
    case 'room':
    case 'roof':
      return tagTargetPresent(m, t) && tagTargetLevelId(m, t) === levelId;
  }
};

/**
 * The tags of moved elements go with them: `move` applies to every placed
 * point of each plan tag whose element `isMoved` names, but the ones in
 * `skip` (moved already). A tag in a section view lives in that view's plane.
 */
export const moveElementTags = (
  m: SceneModel,
  isMoved: (t: TagTarget) => boolean,
  move: (p: Vec2) => Vec2,
  skip?: ReadonlySet<Id>,
): void => {
  for (const [id, a] of Object.entries(readSnapshot(m).annotations))
    if (a.kind === 'elementTag' && !a.hostViewId && !skip?.has(id) && isMoved(a.target)) mapAnnoPoints(m.annotations[id], move);
};

/** {@link moveElementTags} for one element moved by (dx, dy). */
export const shiftTagsOf = (m: SceneModel, t: TagTarget, dx: number, dy: number): void =>
  moveElementTags(m, (x) => x.kind === t.kind && x.id === t.id, (p) => [p[0] + dx, p[1] + dy]);

/**
 * The element a Tag tool click at `p` on storey `levelId` names: an opening
 * first (it sits inside its wall), then a structural member, a stair, a wall,
 * a roof and a room. `tol` widens the opening, member and wall tests (mm).
 */
export const tagTargetAt = (m: SceneModel, p: Vec2, levelId: Id, tol = 0): TagTarget | null => {
  const near = (ring: Vec2[]): boolean => ring.length >= 3 && (pointInPolygon(p, ring) || ringDistance(p, ring) <= tol);
  for (const o of Object.values(m.openings ?? {})) {
    if (openingTagLevelId(m, o) !== levelId) continue;
    const quad = openingQuad(m, o);
    if (quad && near([...quad.corners])) return { kind: 'opening', id: o.id };
  }
  for (const x of structuralMembersOf(m)) {
    if (!structuralOnStorey(m, x, levelId)) continue;
    if (structuralHit(m, x, p, tol)) return { kind: 'structural', id: x.id };
  }
  for (const s of Object.values(m.stairs ?? {})) {
    if (stairStoreyRole(m, s, levelId) === null) continue;
    if (resolveStair(m, s).plan.footprint.some((ring) => near(ring))) return { kind: 'stair', id: s.id };
  }
  for (const w of Object.values(m.walls)) {
    if ((levelOfWall(m, w.id)?.id ?? LEVEL_0_ID) !== levelId) continue;
    if (near(wallOutline(m, w))) return { kind: 'wall', id: w.id };
  }
  for (const r of Object.values(m.roofs ?? {})) {
    if ((roofHomeLevel(m, r)?.id ?? LEVEL_0_ID) !== levelId) continue;
    if (pointInPolygon(p, roofPlanRing(resolveRoof(m, r), r))) return { kind: 'roof', id: r.id };
  }
  for (const r of roomsOf(m)) {
    if (roomLevelId(r) !== levelId) continue;
    if (pointInRoom(m, r, p)) return { kind: 'room', id: r.id };
  }
  return null;
};

const ringDistance = (p: Vec2, ring: Vec2[]): number => {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = dx * dx + dy * dy;
    const t = len > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy)));
  }
  return best;
};

/** Where "Tag all" puts an element's tag: an opening's mark clear of the wall on its left side. */
export const tagAllPoint = (m: SceneModel, t: TagTarget, scale: number): Vec2 | null => {
  const at = tagTargetPoint(m, t);
  if (!at) return null;
  if (t.kind === 'opening') {
    const o = m.openings?.[t.id];
    const quad = o ? openingQuad(m, o) : null;
    const thickness = o ? openingThickness(m, o) : null;
    if (!quad || thickness === null) return at;
    const off = thickness / 2 + 5 * scale;
    return [at[0] + quad.normal[0] * off, at[1] + quad.normal[1] * off];
  }
  return at;
};

/** The openings of storey `levelId`, the elements "Tag all" tags (a room draws its own label). */
export const tagAllTargets = (m: SceneModel, levelId: Id): TagTarget[] => {
  const out: TagTarget[] = [];
  for (const o of Object.values(m.openings ?? {}))
    if (openingTagLevelId(m, o) === levelId) out.push({ kind: 'opening', id: o.id });
  return out;
};

// ── Keynotes ──────────────────────────────────────────────────────────────────

/** Keynote order: by code, numbers by value ("2" before "10"). */
export const compareKeynoteCodes = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/**
 * The rows of the keynote legend: every keynote a keynote tag uses, by code.
 * With no keynote placed yet, the whole project list.
 */
export const keynoteLegendRows = (m: SceneModel): Keynote[] => {
  const all = Object.values(m.keynotes ?? {});
  const used = new Set(Object.values(m.annotations).flatMap((a) => (a.kind === 'keynote' ? [a.keynoteId] : [])));
  const rows = used.size ? all.filter((k) => used.has(k.id)) : all;
  return rows.sort((a, b) => compareKeynoteCodes(a.code, b.code));
};

/** The next free numeric keynote code ("1", "2" ...). */
export const nextKeynoteCode = (m: Pick<SceneModel, 'keynotes'>): string => {
  let top = 0;
  for (const k of Object.values(m.keynotes ?? {})) {
    const n = /^(\d+)$/.exec(k.code.trim());
    if (n) top = Math.max(top, Number(n[1]));
  }
  return `${top + 1}`;
};

// ── Legend ────────────────────────────────────────────────────────────────────

/** A legend row as drawn: the entry and the label it shows. */
export interface LegendRow {
  entry: LegendEntry;
  label: string;
}

const legendRefName = (m: SceneModel, e: LegendEntry): string | null => {
  if (e.kind === 'fill') return m.fills[e.ref]?.name ?? null;
  if (e.kind === 'lineType') return m.lineTypes[e.ref]?.name ?? null;
  return m.hatchPatterns[e.ref]?.name ?? (/^[a-z]\w*$/i.test(e.ref) ? e.ref : null);
};

/**
 * The fills and line types the elements of storey `levelId` use (walls,
 * solids, filled regions, closed polylines, edges), fills first, each by name.
 * The solid line type is left out.
 */
export const autoLegendEntries = (m: SceneModel, levelId: Id | undefined): LegendEntry[] => {
  const fills = new Set<Id>();
  const lines = new Set<Id>();
  const on = (lv: Id | undefined): boolean => !levelId || (lv ?? LEVEL_0_ID) === levelId;
  const use = (fillId?: Id, lineTypeId?: Id): void => {
    if (fillId && m.fills[fillId]) fills.add(fillId);
    if (lineTypeId && m.lineTypes[lineTypeId] && m.lineTypes[lineTypeId].segments.length > 0) lines.add(lineTypeId);
  };
  for (const w of Object.values(m.walls)) if (on(levelOfWall(m, w.id)?.id)) use(w.fillId, w.lineTypeId);
  for (const x of Object.values(m.extrusions)) if (on(levelOfExtrusion(m, x.id)?.id)) use(x.fillId, x.lineTypeId);
  for (const r of Object.values(m.filledRegions)) if (on(r.levelId)) use(r.fillId, r.lineTypeId);
  for (const p of Object.values(m.profiles)) use(p.fillId);
  for (const e of Object.values(m.edges)) use(undefined, e.lineTypeId);
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  return [
    ...[...fills].map((id) => m.fills[id]).sort(byName).map((f): LegendEntry => ({ kind: 'fill', ref: f.id })),
    ...[...lines].map((id) => m.lineTypes[id]).sort(byName).map((l): LegendEntry => ({ kind: 'lineType', ref: l.id })),
  ];
};

/** A legend's rows: its picked entries, else the storey's auto set; rows whose resource is gone are left out. */
export const legendRows = (m: SceneModel, a: LegendAnno): LegendRow[] => {
  const entries = a.entries ?? autoLegendEntries(m, a.hostViewId ? undefined : a.levelId);
  const out: LegendRow[] = [];
  for (const e of entries) {
    const name = legendRefName(m, e);
    if (name === null) continue;
    out.push({ entry: e, label: e.label?.trim() || name });
  }
  return out;
};

// ── Revision clouds ───────────────────────────────────────────────────────────

/** Twice the signed area: > 0 for a counter-clockwise ring. */
const signedArea2 = (ring: Vec2[]): number => {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s;
};

/**
 * A revision cloud's outline as a closed polyline of outward arcs: each side
 * is split into scallops of about `chord` (model mm), each drawn as an arc of
 * 6 segments bulging out of the ring. The first point is repeated at the end.
 */
export const revisionCloudPath = (ring: Vec2[], chord: number): Vec2[] => {
  if (ring.length < 3 || !(chord > 0)) return [];
  const ccw = signedArea2(ring) > 0;
  const out: Vec2[] = [[ring[0][0], ring[0][1]]];
  const STEPS = 6;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-9) continue;
    const ux = (b[0] - a[0]) / len;
    const uy = (b[1] - a[1]) / len;
    // Outward normal: right of the direction on a CCW ring, left on a CW one.
    const nx = ccw ? uy : -uy;
    const ny = ccw ? -ux : ux;
    const n = Math.max(1, Math.round(len / chord));
    const c = len / n;
    // A scallop is a 120 degree arc: radius c / (2 sin 60).
    const half = Math.PI / 3;
    const r = c / (2 * Math.sin(half));
    const back = r * Math.cos(half); // centre lies inside, `back` from the chord
    for (let k = 0; k < n; k++) {
      const mx = a[0] + ux * c * (k + 0.5);
      const my = a[1] + uy * c * (k + 0.5);
      const cx = mx - nx * back;
      const cy = my - ny * back;
      for (let j = 1; j <= STEPS; j++) {
        // From -half to +half around the outward normal, running a -> b.
        const t = -half + (2 * half * j) / STEPS;
        // Rotate the normal by t toward the run direction.
        const dx = nx * Math.cos(t) + ux * Math.sin(t);
        const dy = ny * Math.cos(t) + uy * Math.sin(t);
        out.push([cx + dx * r, cy + dy * r]);
      }
    }
  }
  return out;
};

/** Where a cloud's tag sits by default: off the top-right vertex. */
export const revisionTagPoint = (ring: Vec2[], scale: number): Vec2 => {
  let best = ring[0];
  for (const p of ring) if (p[0] + p[1] > best[0] + best[1]) best = p;
  return [best[0] + 6 * scale, best[1] + 6 * scale];
};

/** The revision codes the issue register has given out, oldest first, each once. */
export const registerRevisions = (issues: readonly { seq: number; revision: string }[]): string[] => {
  const out: string[] = [];
  for (const iss of [...issues].sort((a, b) => a.seq - b.seq)) if (iss.revision && !out.includes(iss.revision)) out.push(iss.revision);
  return out;
};

// ── Primitives ────────────────────────────────────────────────────────────────

const circle = (c: Vec2, r: number, n = 12): Vec2[] =>
  Array.from({ length: n }, (_, i): Vec2 => [c[0] + r * Math.cos((2 * Math.PI * i) / n), c[1] + r * Math.sin((2 * Math.PI * i) / n)]);

/** The paper-mm half extents of a label of `text` at glyph height `h`, padded. */
export const labelHalfExtents = (text: string, h: number): [number, number] => {
  const rows = text.split('\n');
  const longest = Math.max(1, ...rows.map((r) => r.length));
  return [(longest * h * KIT_CHAR_W) / 2 + BOX_PAD_MM, (rows.length * h * 1.2) / 2 + BOX_PAD_MM * 0.5];
};

/**
 * Push leader lines from a label at `origin` with half extents `half`
 * (model mm): each starts at the side of the label facing its first point
 * (above or below when that point is over the label), runs through its
 * points and ends in its mark at the last one.
 */
export const pushLeaders = (
  leaders: readonly Leader[] | undefined,
  origin: Vec2,
  half: [number, number],
  scale: number,
  color: string,
  out: AnnoPrintSet,
): void => {
  for (const l of leaders ?? []) {
    const pts = l.points;
    if (!pts.length) continue;
    const f = pts[0];
    const dx = f[0] - origin[0];
    const start: Vec2 =
      Math.abs(dx) > half[0]
        ? [origin[0] + Math.sign(dx) * half[0], origin[1]]
        : [origin[0], origin[1] + Math.sign(f[1] - origin[1] || 1) * half[1]];
    const chain: Vec2[] = [start, ...pts];
    for (let i = 0; i + 1 < chain.length; i++) out.lines.push({ a: chain[i], b: chain[i + 1], color, weight: LINE_MM });
    pushLeaderEnd(chain[chain.length - 2], chain[chain.length - 1], l.end ?? 'arrow', scale, color, out);
  }
};

const pushLeaderEnd = (from: Vec2, tip: Vec2, end: LeaderEnd, scale: number, color: string, out: AnnoPrintSet): void => {
  if (end === 'none') return;
  if (end === 'dot') {
    out.fills.push({ ring: circle(tip, DOT_MM * scale), color });
    return;
  }
  const len = Math.hypot(tip[0] - from[0], tip[1] - from[1]);
  if (len < 1e-9) return;
  const ux = (tip[0] - from[0]) / len;
  const uy = (tip[1] - from[1]) / len;
  const l = Math.min(ARROW_LEN_MM * scale, len);
  const w = ARROW_HALF_MM * scale;
  const base: Vec2 = [tip[0] - ux * l, tip[1] - uy * l];
  out.fills.push({ ring: [[tip[0], tip[1]], [base[0] - uy * w, base[1] + ux * w], [base[0] + uy * w, base[1] - ux * w]], color });
};

/** Push a boxed label (text centred in a rectangle) at `at`. */
const pushBoxedLabel = (at: Vec2, text: string, scale: number, color: string, out: AnnoPrintSet, square = false): [number, number] => {
  let [hw, hh] = labelHalfExtents(text, KIT_TEXT_MM);
  if (square) hw = hh = Math.max(hw, hh);
  const x0 = at[0] - hw * scale;
  const x1 = at[0] + hw * scale;
  const y0 = at[1] - hh * scale;
  const y1 = at[1] + hh * scale;
  const ring: Vec2[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  ring.forEach((p, i) => out.lines.push({ a: p, b: ring[(i + 1) % 4], color, weight: LINE_MM }));
  out.texts.push({ at: [at[0], at[1] - 0.35 * KIT_TEXT_MM * scale], text, height: KIT_TEXT_MM, color, anchor: 'middle' });
  return [hw * scale, hh * scale];
};

/** The swatch of one legend row: a fill or hatch painted into the box, or a line type drawn across it. */
const pushSwatch = (m: SceneModel, e: LegendEntry, x0: number, y0: number, scale: number, out: AnnoPrintSet): void => {
  const w = LEGEND_SWATCH[0] * scale;
  const h = LEGEND_SWATCH[1] * scale;
  const ring: Vec2[] = [[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0 + h]];
  if (e.kind === 'lineType') {
    const lt = m.lineTypes[e.ref];
    const pattern = lt ? modelDashPattern(lt, scale) : [];
    const a: Vec2 = [x0, y0 + h / 2];
    const b: Vec2 = [x0 + w, y0 + h / 2];
    const segs = pattern.length >= 2 ? dashSegmentsAlong(a, b, pattern) : [[a, b] as [Vec2, Vec2]];
    for (const [p, q] of segs) out.lines.push({ a: [p[0], p[1]], b: [q[0], q[1]], color: KIT_INK, weight: 0.35 });
    return;
  }
  const fill: Fill | undefined = e.kind === 'fill' ? m.fills[e.ref] : { id: e.ref, name: e.ref, pattern: e.ref, color: KIT_INK, spacing: 1.2 * scale };
  if (fill) {
    // A fill's spacing is model mm at 1:100; a swatch is drawn at the legend's scale.
    const paint = fillPaintOf(m, { id: e.ref, region: { outer: ring, holes: [] }, fill });
    if (paint.bgColor) out.fills.push({ ring, color: blendHexColors('#ffffff', paint.bgColor, Math.min(1, paint.opacity)) });
    const ink = blendHexColors('#ffffff', paint.hatchColor, Math.min(1, paint.opacity + 0.1));
    for (const [a, b] of paint.hatch) out.lines.push({ a, b, color: ink, weight: 0.13 });
  }
  ring.forEach((p, i) => out.lines.push({ a: p, b: ring[(i + 1) % 4], color: KIT_INK, weight: LINE_MM }));
};

/** The title a legend shows when it has none of its own. */
export const LEGEND_TITLE = 'Legend';
/** The title of the keynote legend table. */
export const KEYNOTE_LEGEND_TITLE = 'Keynotes';

/** Push a legend table laid out downward from `pos`. */
const pushLegend = (m: SceneModel, a: LegendAnno, scale: number, out: AnnoPrintSet): void => {
  const [x, top] = a.position;
  const rows = legendRows(m, a);
  let y = top;
  out.texts.push({ at: [x, y], text: a.title?.trim() || LEGEND_TITLE, height: 3.2, color: KIT_INK, anchor: 'start' });
  y -= 1.4 * scale;
  const width = 60 * scale;
  out.lines.push({ a: [x, y], b: [x + width, y], color: KIT_RULE_INK, weight: 0.25 });
  for (const r of rows) {
    y -= LEGEND_PITCH_MM * scale;
    pushSwatch(m, r.entry, x, y, scale, out);
    out.texts.push({ at: [x + LEGEND_LABEL_AT_MM * scale, y + 1.4 * scale], text: r.label, height: 2.6, color: KIT_INK, anchor: 'start' });
  }
  if (!rows.length) {
    y -= LEGEND_PITCH_MM * scale;
    out.texts.push({ at: [x, y + 1.4 * scale], text: 'no fills or line types', height: 2.6, color: KIT_LABEL_INK, anchor: 'start' });
  }
  y -= 2 * scale;
  out.lines.push({ a: [x, y], b: [x + width, y], color: KIT_RULE_INK, weight: 0.15 });
};

/** Push the keynote legend table (a schedule annotation, table 'keynotes') laid out downward from `pos`. */
export const pushKeynoteLegend = (m: SceneModel, pos: Vec2, title: string | undefined, scale: number, out: AnnoPrintSet): void => {
  const pitch = 4.2 * scale;
  const width = 80 * scale;
  let y = pos[1];
  out.texts.push({ at: [pos[0], y], text: title?.trim() || KEYNOTE_LEGEND_TITLE, height: 3.2, color: KIT_INK, anchor: 'start' });
  y -= 1.4 * scale;
  out.lines.push({ a: [pos[0], y], b: [pos[0] + width, y], color: KIT_RULE_INK, weight: 0.25 });
  const rows = keynoteLegendRows(m);
  for (const k of rows) {
    y -= pitch;
    out.texts.push({ at: [pos[0], y], text: k.code, height: 2.6, color: KIT_INK, anchor: 'start' });
    out.texts.push({ at: [pos[0] + 12 * scale, y], text: k.text, height: 2.6, color: KIT_INK, anchor: 'start' });
  }
  if (!rows.length) {
    y -= pitch;
    out.texts.push({ at: [pos[0], y], text: 'no keynotes yet', height: 2.6, color: KIT_LABEL_INK, anchor: 'start' });
  }
  y -= 1.4 * scale;
  out.lines.push({ a: [pos[0], y], b: [pos[0] + width, y], color: KIT_RULE_INK, weight: 0.15 });
};

/** The code a keynote tag shows ("?" when its keynote is gone). */
export const keynoteCodeOf = (m: SceneModel, a: KeynoteAnno): string => m.keynotes?.[a.keynoteId]?.code || '?';

/**
 * The primitives of one kit annotation at drawing scale `scale` (model mm
 * per paper mm), in `color` (absent = the kit ink). An element tag whose
 * element is gone draws nothing.
 */
export const kitAnnoPrintSet = (m: SceneModel, a: KitAnno, scale: number, color?: string): AnnoPrintSet => {
  const out: AnnoPrintSet = { lines: [], texts: [], fills: [] };
  const ink = color ?? KIT_INK;
  switch (a.kind) {
    case 'keynote': {
      const half = pushBoxedLabel(a.position, keynoteCodeOf(m, a), scale, ink, out, true);
      pushLeaders(a.leaders, a.position, half, scale, ink, out);
      break;
    }
    case 'elementTag': {
      const text = elementTagText(m, a.target);
      if (text === null) break;
      const half = pushBoxedLabel(a.position, text || ' ', scale, ink, out);
      pushLeaders(a.leaders, a.position, half, scale, ink, out);
      break;
    }
    case 'revisionCloud': {
      const path = revisionCloudPath(a.points, CLOUD_ARC_MM * scale);
      for (let i = 0; i + 1 < path.length; i++) out.lines.push({ a: path[i], b: path[i + 1], color: color ?? '#b91c1c', weight: CLOUD_MM });
      const t = a.position;
      const s = TRIANGLE_MM * scale;
      const r = s / Math.sqrt(3);
      const tri: Vec2[] = [0, 1, 2].map((k): Vec2 => [t[0] + r * Math.cos(Math.PI / 2 + (2 * Math.PI * k) / 3), t[1] + r * Math.sin(Math.PI / 2 + (2 * Math.PI * k) / 3)]);
      tri.forEach((p, i) => out.lines.push({ a: p, b: tri[(i + 1) % 3], color: color ?? '#b91c1c', weight: LINE_MM }));
      out.texts.push({ at: [t[0], t[1] - r * 0.5 - 0.1 * scale], text: a.revision || '?', height: KIT_TEXT_MM, color: color ?? '#b91c1c', anchor: 'middle' });
      break;
    }
    case 'legend':
      pushLegend(m, a, scale, out);
      if (color) {
        for (const l of out.lines) l.color = color;
        for (const t of out.texts) t.color = color;
      }
      break;
  }
  return out;
};

/** The leaders of a text note, from its estimated label box (print). */
export const textLeaderHalfExtents = (text: string, paperHeight: number, scale: number): [number, number] => {
  const [hw, hh] = labelHalfExtents(text, paperHeight);
  return [hw * scale, hh * scale];
};

/** Every point a kit annotation is placed by (for move, extents and marquee). */
export const kitAnnoPoints = (a: KitAnno): Vec2[] => {
  const pts: Vec2[] = [a.position];
  if (a.kind === 'revisionCloud') pts.push(...a.points);
  if (a.kind === 'keynote' || a.kind === 'elementTag') for (const l of a.leaders ?? []) pts.push(...l.points);
  return pts;
};

/** Apply `f` to every placed point of an annotation that carries leaders or an outline (move, rotate, mirror). A text box's outline is edges: they move with the edge set. */
export const mapAnnoPoints = (a: Annotation, f: (p: Vec2) => Vec2): void => {
  if ((a.kind === 'text' || a.kind === 'keynote' || a.kind === 'elementTag') && a.leaders)
    for (const l of a.leaders) l.points = l.points.map(f);
  if (isKitAnno(a)) a.position = f(a.position);
  if (a.kind === 'revisionCloud') a.points = a.points.map(f);
};

/** Whether `p` is a finite plan point. */
export const isPoint = (p: unknown): p is Vec2 => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** A leader list cleaned for load: points finite, an unknown end dropped, leaders without points left out. */
export const normalizeLeaders = (raw: unknown): Leader[] | undefined => {
  if (!Array.isArray(raw)) return undefined;
  const out: Leader[] = [];
  for (const l of raw as Partial<Leader>[]) {
    const pts = Array.isArray(l?.points) ? l.points.filter(isPoint).map((p): Vec2 => [p[0], p[1]]) : [];
    if (!pts.length) continue;
    const end = l.end === 'arrow' || l.end === 'dot' || l.end === 'none' ? l.end : undefined;
    out.push({ points: pts, ...(end && end !== 'arrow' ? { end } : {}) });
  }
  return out.length ? out : undefined;
};

/**
 * v97 load rules: leaders cleaned, keynote tags whose keynote is gone, element
 * tags whose element is gone and clouds under three points left out, an
 * unknown tag template kind dropped.
 */
export const normalizeKitAnnotations = (m: SceneModel): void => {
  if (m.keynotes) {
    const kn: Record<Id, Keynote> = {};
    for (const [id, k] of Object.entries(m.keynotes))
      if (k && typeof k.code === 'string') kn[id] = { id, code: k.code, text: typeof k.text === 'string' ? k.text : '' };
    m.keynotes = kn;
  }
  if (m.tagTemplates) {
    const tt: Partial<Record<TagTargetKind, string>> = {};
    for (const k of TAG_TARGET_KINDS) if (typeof m.tagTemplates[k] === 'string') tt[k] = m.tagTemplates[k];
    m.tagTemplates = tt;
  }
  for (const [id, a] of Object.entries(m.annotations)) {
    if (a.kind === 'text' || a.kind === 'keynote' || a.kind === 'elementTag') {
      const leaders = normalizeLeaders(a.leaders);
      if (leaders) a.leaders = leaders;
      else delete a.leaders;
    }
    // A storey id that names no storey (deleted before v97 repaired it) falls back to level-0, else every storey.
    if (isKitAnno(a) && a.levelId && m.levels && !m.levels[a.levelId]) {
      if (m.levels[LEVEL_0_ID]) a.levelId = LEVEL_0_ID;
      else delete a.levelId;
    }
    if (isKitAnno(a) && !isPoint(a.position)) delete m.annotations[id];
    else if (a.kind === 'keynote' && !m.keynotes?.[a.keynoteId]) delete m.annotations[id];
    else if (a.kind === 'elementTag' && !(a.target && TAG_TARGET_KINDS.includes(a.target.kind) && tagTargetPresent(m, a.target))) delete m.annotations[id];
    else if (a.kind === 'revisionCloud') {
      const pts = Array.isArray(a.points) ? a.points.filter(isPoint) : [];
      if (pts.length < 3) delete m.annotations[id];
      else {
        a.points = pts;
        if (typeof a.revision !== 'string') a.revision = '';
      }
    }
  }
};
