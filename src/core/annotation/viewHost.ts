/**
 * Annotations hosted on section and elevation views (v86, gap G15).
 *
 * A dimension or text note with `hostViewId` lives in that view's drawing
 * plane: its points are section-frame (h, v) coordinates, the same frame the
 * section engine draws in (`sectionPlaneOf`: h along the view, v = height).
 * It shows and prints only in that view; every plan consumer leaves it out
 * (`isPlanAnnotation`).
 *
 * The section tools snap to what the view draws: corners of the cut poché
 * and of the hidden-line linework, points along those lines, and the storey
 * datums ({@link snapSectionPoint}).
 */
import type { AnchorRef, Annotation, Id, Leader, SceneModel, SectionLine } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { sectionDir } from '../view/sectionLine';
import { DIMENSION_DEFAULT_OFFSET } from './measure';

/** The host view id of an annotation, or undefined for a plan annotation. */
export const hostOf = (a: Annotation | null | undefined): Id | undefined =>
  a && 'hostViewId' in a ? a.hostViewId : undefined;

/**
 * Whether a plan annotation shows in plan view `viewId`: one bound to a view
 * (its stored `viewId`) shows and prints in that view only; one without shows
 * in every plan. With no view open (`viewId` null or empty) every annotation shows.
 */
export const annoShownInView = (a: Annotation, viewId: Id | null | undefined): boolean => {
  const bound = 'viewId' in a ? a.viewId : undefined;
  return !bound || !viewId || bound === viewId;
};

/** True for an annotation that belongs to the plan (no host view). */
export const isPlanAnnotation = (a: Annotation | null | undefined): boolean => !hostOf(a);

/**
 * True when `viewId` can host annotations: the view exists and draws a
 * section line that exists. A hosted annotation on any other id shows nowhere.
 */
export const isHostView = (
  m: Pick<SceneModel, 'views' | 'sectionLines'>,
  viewId: Id | undefined,
): boolean => {
  const lineId = viewId ? m.views[viewId]?.sectionLineId : undefined;
  return !!lineId && !!m.sectionLines?.[lineId];
};

/** The annotations hosted on `viewId`. */
export const hostedAnnotations = (m: SceneModel, viewId: Id): Annotation[] =>
  Object.values(m.annotations).filter((a) => hostOf(a) === viewId);

/** An annotation kind that can live in a section or elevation view. */
type HostableAnno = Extract<Annotation, { hostViewId?: Id }>;

/** How a view's h axis changes: the new h of a point is `k * h + d`. */
interface FrameShift {
  k: 1 | -1;
  d: number;
}

/** A hosted annotation in its changed frame. Glyphs never mirror: only points, angles and offsets change. */
const shiftHosted = (anno: HostableAnno, { k, d }: FrameShift): HostableAnno => {
  const h = (x: number): number => (k === 1 ? x + d : d - x);
  const pt = (p: Vec2): Vec2 => [h(p[0]), p[1]];
  const leaders = <T extends { leaders?: Leader[] }>(a: T): Pick<T, 'leaders'> | object =>
    a.leaders ? { leaders: a.leaders.map((l) => ({ ...l, points: l.points.map(pt) })) } : {};
  switch (anno.kind) {
    case 'dimension': {
      const at = (r: AnchorRef): AnchorRef => (r.point ? { ...r, point: pt(r.point) } : r);
      const a = at(anno.a);
      const b = at(anno.b);
      if (k === 1) return { ...anno, a, b };
      // Mirrored, an aligned dimension run the other way keeps its line on the same side.
      if (anno.direction === undefined) return { ...anno, a: b, b: a };
      // A set direction leans the other way. One that would point down turns round, and its offset side with it.
      const direction = 0 - anno.direction;
      if (direction > -Math.PI / 2 + 1e-9) return { ...anno, a, b, direction };
      return { ...anno, a, b, direction: direction + Math.PI, offset: 0 - (anno.offset ?? DIMENSION_DEFAULT_OFFSET) };
    }
    case 'text': {
      // Turned text keeps lying along the same line; a vertical note reads as before.
      const turned = k === -1 && anno.rotation && Math.abs(Math.cos(anno.rotation)) > 1e-9;
      return { ...anno, position: pt(anno.position), ...leaders(anno), ...(turned ? { rotation: 0 - anno.rotation! } : {}) };
    }
    case 'keynote':
    case 'elementTag':
      return { ...anno, position: pt(anno.position), ...leaders(anno) };
    case 'legend':
    case 'levelMarker':
      return { ...anno, position: pt(anno.position) };
    case 'revisionCloud':
      return { ...anno, position: pt(anno.position), points: anno.points.map(pt) };
    case 'angleDim':
      return { ...anno, vertex: pt(anno.vertex), a: pt(anno.a), b: pt(anno.b) };
    case 'levelDim':
      return { ...anno, h: h(anno.h) };
    default: {
      const missing: never = anno; // a new hosted kind needs its case here
      return missing;
    }
  }
};

/**
 * A section line flipped or slid (`before` to `after`): every annotation on a
 * view of that line keeps its world point, since its stored h is measured from
 * the line's start along the viewer's right. Call it inside the commit that
 * changes the line. A change that turns the line is left alone (no h maps it).
 */
export const keepHostedInPlace = (
  m: SceneModel,
  lineId: Id,
  before: Pick<SectionLine, 'a' | 'b' | 'side'>,
  after: Pick<SectionLine, 'a' | 'b' | 'side'>,
): void => {
  const u0 = sectionDir(before);
  const u1 = sectionDir(after);
  if (!u0 || !u1) return;
  const dot = (u0[0] * u1[0] + u0[1] * u1[1]) * before.side * after.side;
  if (Math.abs(Math.abs(dot) - 1) > 1e-9) return;
  const k = dot > 0 ? 1 : -1;
  const raw = ((before.a[0] - after.a[0]) * u1[0] + (before.a[1] - after.a[1]) * u1[1]) * after.side;
  const d = Math.abs(raw) < 1e-9 ? 0 : raw;
  if (k === 1 && d === 0) return;
  for (const [id, anno] of Object.entries(m.annotations)) {
    const host = hostOf(anno);
    if (host && m.views[host]?.sectionLineId === lineId) m.annotations[id] = shiftHosted(anno as HostableAnno, { k, d });
  }
};

/** What a section view offers the annotation tools to snap to, in (h, v). */
export interface SectionSnapGeometry {
  /** Line work drawn in the view: cut outlines, beyond lines, ground line. */
  segments: [Vec2, Vec2][];
  /** Storey datum heights (v). */
  datums: number[];
}

export type SectionSnapKind = 'end' | 'mid' | 'line' | 'datum';

export interface SectionSnap {
  point: Vec2;
  kind: SectionSnapKind | null;
}

const distSq = (a: Vec2, b: Vec2): number => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

const closestOnSegment = (p: Vec2, a: Vec2, b: Vec2): Vec2 => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return [a[0] + t * dx, a[1] + t * dy];
};

/**
 * Snap a cursor point in a section view: a line end (corner) within `radius`
 * wins, then a line midpoint, then the nearest point on a line, then a
 * storey datum (the height snaps, h stays). Nothing near: the point as given.
 */
export const snapSectionPoint = (p: Vec2, geo: SectionSnapGeometry, radius: number): SectionSnap => {
  const r2 = radius * radius;
  let best: Vec2 | null = null;
  let bestD = r2;
  for (const [a, b] of geo.segments) {
    for (const q of [a, b]) {
      const d = distSq(p, q);
      if (d <= bestD) {
        bestD = d;
        best = q;
      }
    }
  }
  if (best) return { point: [best[0], best[1]], kind: 'end' };
  bestD = r2;
  for (const [a, b] of geo.segments) {
    const q: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const d = distSq(p, q);
    if (d <= bestD) {
      bestD = d;
      best = q;
    }
  }
  if (best) return { point: best, kind: 'mid' };
  bestD = r2;
  for (const [a, b] of geo.segments) {
    const q = closestOnSegment(p, a, b);
    const d = distSq(p, q);
    if (d <= bestD) {
      bestD = d;
      best = q;
    }
  }
  if (best) return { point: best, kind: 'line' };
  let datum: number | null = null;
  let dv = radius;
  for (const z of geo.datums) {
    if (Math.abs(p[1] - z) <= dv) {
      dv = Math.abs(p[1] - z);
      datum = z;
    }
  }
  if (datum !== null) return { point: [p[0], datum], kind: 'datum' };
  return { point: [p[0], p[1]], kind: null };
};

/**
 * The dimension direction for two picked points in a section view: level
 * (0) when the run is wider than tall, plumb (pi/2) otherwise. Elevations are
 * dimensioned horizontally and vertically.
 */
export const sectionDimDirection = (a: Vec2, b: Vec2): number =>
  Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]) ? 0 : Math.PI / 2;
