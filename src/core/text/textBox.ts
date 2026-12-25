import type { Id, SceneModel, TextAnno } from '../types';
import { equals, type Vec2 } from '../geometry/vec2';
import { profileEdges, profileRing } from '../model';
import { isSealedTable } from '../deps/depsIndex';

/**
 * Text boxes (Dev Note 6097d693, v112): a note whose words wrap inside a
 * closed outline. The outline is a profile of real plan edges
 * (`TextAnno.boxProfileId`), edited with the vertex and edge palettes as a
 * filled region's outline is. The layout works in the note frame (origin at
 * the note's position, before its rotation); these helpers carry the ring
 * there and ask it how wide a row is.
 */

/** Inner margin of a box as a share of the note style's glyph height. */
export const TEXT_BOX_INSET = 0.25;

/** A drawn text box: its corners and, per side, the arc sweep (absent or 0 = straight), as the draw tool hands them over. */
export interface TextBoxShape {
  points: Vec2[];
  sweeps?: number[];
}

/** Ends of neighbouring outline edges closer than this (mm) are joined. */
const JOIN_MM = 1e-3;

/**
 * A note's box outline in plan mm (arcs tessellated), or undefined for a free
 * note. An outline that no longer closes (an edge deleted) or has fewer than
 * three corners is no box: the note lays out as a free note until it closes.
 */
export const textBoxRing = (m: SceneModel, a: Pick<TextAnno, 'boxProfileId'>): Vec2[] | undefined => {
  const pid = a.boxProfileId;
  if (!pid || !m.profiles[pid]) return undefined;
  const edges = profileEdges(m, pid);
  if (edges.length < 2) return undefined;
  for (let i = 0; i < edges.length; i++) if (!equals(edges[i].end, edges[(i + 1) % edges.length].start, JOIN_MM)) return undefined;
  const ring = profileRing(m, pid);
  return ring.length >= 3 ? ring : undefined;
};

/** Whether a note is a text box (its outline closes round >= 3 corners). */
export const hasBox = (m: SceneModel, a: Pick<TextAnno, 'boxProfileId'>): boolean => !!textBoxRing(m, a);

/**
 * The note's box outline in the note frame: relative to `position`, un-rotated
 * by the note's rotation, scaled by `unitsPerMm` (layout units per model mm).
 */
export const noteFrameBoundary = (
  m: SceneModel,
  a: Pick<TextAnno, 'position' | 'rotation' | 'boxProfileId'>,
  unitsPerMm: number,
): Vec2[] | undefined => {
  const ring = textBoxRing(m, a);
  if (!ring) return undefined;
  const r = -(a.rotation ?? 0);
  const c = Math.cos(r);
  const s = Math.sin(r);
  const [px, py] = a.position;
  return ring.map(([x, y]) => {
    const dx = x - px;
    const dy = y - py;
    return [(dx * c - dy * s) * unitsPerMm, (dx * s + dy * c) * unitsPerMm];
  });
};

/** What is selected now, for {@link hiddenTextBoxEdgeIds}: notes, edges and a corner. */
export interface TextBoxFocus {
  annotationIds?: readonly Id[];
  edgeIds?: readonly Id[];
  vertex?: Vec2 | null;
  /**
   * A link or glue gesture awaits its partner edge: every unframed box is in
   * focus, so its outline can be that partner, as a fill's outline can.
   */
  all?: boolean;
}

const unframedCache = new WeakMap<object, { profiles: object; edges: object; ids: Set<Id> }>();

/**
 * The outline edges of the unframed text boxes (`frame` off) that are off now:
 * not drawn at rest, never printed, not snapped to and not picked. The one
 * rule for the canvas edges and corners, the hover pick, the marquee and the
 * print. A box in `focus` (its note, one of its edges or one of its corners
 * selected, or any box while a link or glue gesture is armed) is left out, so
 * its outline draws as active edges and edits like a fill's. With no focus,
 * every unframed box edge. Callers only read the set.
 */
export const hiddenTextBoxEdgeIds = (m: SceneModel, focus?: TextBoxFocus | null): Set<Id> => {
  if (focus?.all) return new Set();
  // Kept per sealed model while nothing is in focus (the print and the resting canvas ask for it).
  const plain =
    (!focus || (!focus.annotationIds?.length && !focus.edgeIds?.length && !focus.vertex)) &&
    [m.annotations, m.profiles, m.edges].every((t) => isSealedTable(t));
  if (plain) {
    const hit = unframedCache.get(m.annotations);
    if (hit && hit.profiles === m.profiles && hit.edges === m.edges) return hit.ids;
  }
  const notes = new Set(focus?.annotationIds ?? []);
  const edges = new Set(focus?.edgeIds ?? []);
  const v = focus?.vertex;
  const out = new Set<Id>();
  for (const a of Object.values(m.annotations)) {
    if (a.kind !== 'text' || !a.boxProfileId || a.frame) continue;
    const ids = m.profiles[a.boxProfileId]?.edgeIds ?? [];
    const inFocus =
      notes.has(a.id) ||
      ids.some((id) => edges.has(id)) ||
      (!!v && ids.some((id) => {
        const e = m.edges[id];
        return !!e && (equals(e.start, v) || equals(e.end, v));
      }));
    if (!inFocus) for (const id of ids) out.add(id);
  }
  if (plain) unframedCache.set(m.annotations, { profiles: m.profiles, edges: m.edges, ids: out });
  return out;
};

/**
 * Every text box outline edge (v112), framed or not. They draw and print with
 * their note, over its background: the plan linework passes leave them out.
 */
export const textBoxOutlineEdgeIds = (m: SceneModel): Set<Id> => {
  const out = new Set<Id>();
  for (const a of Object.values(m.annotations))
    if (a.kind === 'text' && a.boxProfileId) for (const id of m.profiles[a.boxProfileId]?.edgeIds ?? []) out.add(id);
  return out;
};

/** Centre of the ring's bounding box (where a new box note sits). */
export const boundaryCentre = (ring: readonly Vec2[]): Vec2 => {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of ring) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return [(x0 + x1) / 2, (y0 + y1) / 2];
};

/** Inside intervals of the ring along the horizontal line y (even-odd), sorted. */
const scanline = (ring: readonly Vec2[], y: number): [number, number][] => {
  const xs: number[] = [];
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[(i + 1) % ring.length];
    if (ay === by) continue;
    // Half-open in y so a vertex shared by two edges counts once.
    if ((y >= ay && y < by) || (y >= by && y < ay)) xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
  }
  xs.sort((p, q) => p - q);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] > xs[i]) out.push([xs[i], xs[i + 1]]);
  return out;
};

/** Intersection of two sorted interval lists. */
const intersect = (a: [number, number][], b: [number, number][]): [number, number][] => {
  const out: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const lo = Math.max(a[i][0], b[j][0]);
    const hi = Math.min(a[i][1], b[j][1]);
    if (hi > lo) out.push([lo, hi]);
    if (a[i][1] < b[j][1]) i++;
    else j++;
  }
  return out;
};

/**
 * The widest x interval that lies inside the ring over the whole band
 * [bottom, top] (note frame), or null when no part of the band is inside.
 * Sampled at the band's ends, just inside them, and at every ring vertex
 * between, so a notch or a slope inside the band narrows the row.
 */
export const rowInterval = (ring: readonly Vec2[], top: number, bottom: number): [number, number] | null => {
  if (ring.length < 3) return null;
  const lo = Math.min(top, bottom);
  const hi = Math.max(top, bottom);
  const eps = Math.max(1e-9, (hi - lo) * 1e-6);
  const ys = [lo + eps, hi - eps, (lo + hi) / 2];
  for (const [, y] of ring) if (y > lo && y < hi) ys.push(y - eps, y + eps);
  let acc: [number, number][] | null = null;
  for (const y of ys) {
    const iv = scanline(ring, y);
    acc = acc ? intersect(acc, iv) : iv;
    if (!acc.length) return null;
  }
  let best: [number, number] | null = null;
  for (const iv of acc!) if (!best || iv[1] - iv[0] > best[1] - best[0]) best = iv;
  return best;
};
