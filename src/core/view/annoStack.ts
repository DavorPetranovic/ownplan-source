/**
 * Display order of the plan's annotation elements (v106, Dev Note 78e75d34).
 *
 * Polylines, filled regions, text notes and dimensions (top level, not group
 * members, not construction lines, not hosted on a section) share one stack.
 * The building model's output (cut poché, walls, solids, rooms, model fills)
 * is a fixed plane at key 0 in it: an element with a negative key draws
 * behind the model and over the ground (the **below tier**), one with a
 * positive key over everything the model draws (the **above tier**).
 *
 * The key is `drawOrder ?? the kind's default`, ties broken by kind and then
 * by record order. The defaults reproduce the plan's order before v106:
 * filled polylines then filled regions under the model, outlines over it,
 * then dimensions, then text on top.
 *
 * Until one element carries a `drawOrder` ({@link annoStackOn} false), every
 * renderer and print emitter draws as before v106, so plans that never use
 * the commands keep their output byte for byte. Once on, each stacked element
 * draws as one unit (its background, then its hatch or leaders, then its
 * outline or glyphs) at its place in the stack, on screen and in print.
 *
 * Pure: no store, no Three.js. The canvas, the sheet print and the hover pick
 * all read the order from here.
 */
import type { Fill, Id, SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { buildLevelIndex, isLayerHidden, isShownOnLevel, isTextOnLevel } from '../model';
import { isRenoHidden, renoStyle, statusOf, type RenoContext } from '../renovation';
import { defMemberIds } from '../group';
import { tessellateEdgePoints } from '../geometry/arc';
import { dimensionGeometry, resolveTextStyle } from '../annotation/measure';
import { resolveAutotext } from '../annotation/autotext';
import { hostOf } from '../annotation/viewHost';
import { textHalfExtents, textPaperHeight, textBackgroundPadding, textHasBackground, textStyleFace } from '../annotation/textBackground';
import { hasRuns, layoutNote } from '../text/richText';
import { hasBox, noteFrameBoundary, textBoxRing } from '../text/textBox';
import { isSealedTable } from '../deps/depsIndex';

/** The kinds of element the stack orders. */
export type StackKind = 'polyline' | 'region' | 'dimension' | 'text';

/** One stacked element: a polyline (openPath profile), a filled region, a dimension or a text note. */
export interface StackRef {
  kind: StackKind;
  id: Id;
}

/** The map key of a {@link StackRef}. */
export const stackRefKey = (r: StackRef): string => `${r.kind}:${r.id}`;

/** Axis-aligned box `[minX, minY, maxX, maxY]` in model mm. */
export type StackBox = [number, number, number, number];

/** One element of a storey's stack, back to front. */
export interface StackItem {
  ref: StackRef;
  /** Effective key (`drawOrder ?? default`). */
  key: number;
  /** -1 = behind the model, 1 = over it. */
  tier: -1 | 1;
  /** Whether it paints an area that hides what is under it (a fill background, a text background). */
  area: boolean;
  bbox: StackBox;
  /**
   * Painter slot inside its tier ({@link stackSlots}): elements that overlap
   * an area of another draw in a higher slot; the rest share slot 0, so the
   * canvas can keep them in one batch.
   */
  slot: number;
}

/** Default keys (see the module doc). */
export const STACK_DEFAULT_KEY = {
  filled: -0.5,
  line: 0.5,
  dimension: 1e6 - 1,
  text: 1e6,
} as const;

const KIND_RANK: Record<StackKind, number> = { polyline: 0, region: 1, dimension: 2, text: 3 };

/** The highest slot a tier uses; a deeper chain of overlapping areas shares it. */
export const STACK_MAX_SLOT = 19;

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** Whether a fill paints a background (solid, percent blend or a backdrop colour). */
const fillPaintsArea = (fill: Fill | undefined): boolean =>
  !!fill && (fill.pattern === 'solid' || fill.pattern === 'percentBlend' || fill.background != null);

// ------------------------------------------------------------------ membership

/** Ids of every group member (they draw in their group's frame and are not stacked). */
const groupedMembers = (m: SceneModel): Set<Id> => {
  const out = new Set<Id>();
  for (const g of Object.values(m.groups ?? {})) for (const id of defMemberIds(m, g)) out.add(id);
  return out;
};

interface RawEntry {
  ref: StackRef;
  key: number;
  rank: number;
  index: number;
  filled: boolean;
}

/** Every stackable element of the model (any storey), with its key, in table order. */
const rawEntries = (m: SceneModel): RawEntry[] => {
  const grouped = groupedMembers(m);
  const out: RawEntry[] = [];
  let index = 0;
  for (const p of Object.values(m.profiles ?? {})) {
    if (p.type !== 'openPath' || p.construction || grouped.has(p.id)) continue;
    const filled = !!p.closed && !!p.fillId && !!m.fills?.[p.fillId];
    const key = finite(p.drawOrder) ? p.drawOrder : filled ? STACK_DEFAULT_KEY.filled : STACK_DEFAULT_KEY.line;
    out.push({ ref: { kind: 'polyline', id: p.id }, key, rank: KIND_RANK.polyline, index: index++, filled });
  }
  for (const r of Object.values(m.filledRegions ?? {})) {
    if (grouped.has(r.id)) continue;
    const filled = !!r.fillId && !!m.fills?.[r.fillId];
    const key = finite(r.drawOrder) ? r.drawOrder : filled ? STACK_DEFAULT_KEY.filled : STACK_DEFAULT_KEY.line;
    out.push({ ref: { kind: 'region', id: r.id }, key, rank: KIND_RANK.region, index: index++, filled });
  }
  for (const a of Object.values(m.annotations ?? {})) {
    if (!a || hostOf(a)) continue;
    if (a.kind === 'dimension') {
      const key = finite(a.drawOrder) ? a.drawOrder : STACK_DEFAULT_KEY.dimension;
      out.push({ ref: { kind: 'dimension', id: a.id }, key, rank: KIND_RANK.dimension, index: index++, filled: false });
    } else if (a.kind === 'text') {
      const key = finite(a.drawOrder) ? a.drawOrder : STACK_DEFAULT_KEY.text;
      out.push({ ref: { kind: 'text', id: a.id }, key, rank: KIND_RANK.text, index: index++, filled: false });
    }
  }
  out.sort((x, y) => x.key - y.key || x.rank - y.rank || x.index - y.index);
  return out;
};

// ------------------------------------------------------------------ the switch

const onCache = new WeakMap<object, { profiles: object; regions: object; on: boolean }>();

/**
 * Whether the plan has a display order: some polyline, filled region, text
 * note or dimension carries a finite `drawOrder`. Off = every renderer and
 * emitter draws as before v106.
 */
export const annoStackOn = (m: SceneModel): boolean => {
  const sealed = isSealedTable(m.annotations) && isSealedTable(m.profiles) && isSealedTable(m.filledRegions);
  if (sealed) {
    const hit = onCache.get(m.annotations);
    if (hit && hit.profiles === m.profiles && hit.regions === m.filledRegions) return hit.on;
  }
  let on = false;
  for (const p of Object.values(m.profiles ?? {}))
    if (p.type === 'openPath' && finite(p.drawOrder)) {
      on = true;
      break;
    }
  if (!on)
    for (const r of Object.values(m.filledRegions ?? {}))
      if (finite(r.drawOrder)) {
        on = true;
        break;
      }
  if (!on)
    for (const a of Object.values(m.annotations ?? {}))
      if (a && (a.kind === 'text' || a.kind === 'dimension') && finite(a.drawOrder)) {
        on = true;
        break;
      }
  if (sealed) onCache.set(m.annotations, { profiles: m.profiles, regions: m.filledRegions, on });
  return on;
};

// ------------------------------------------------------------------ positions

const posCache = new WeakMap<object, { tables: readonly object[]; pos: Map<string, number> }>();

/**
 * Every stackable element's position in the whole model's stack, the model
 * plane at 0: the topmost element behind the model is -1, the one under it
 * -2, ...; the lowest element over the model is 1, the next 2, ... The hover
 * pick breaks ties with it (front first).
 */
export const stackPosOf = (m: SceneModel): Map<string, number> => {
  const tables = [m.annotations, m.profiles, m.filledRegions, m.fills, m.groups, m.componentDefs] as const;
  const sealed = tables.every((t) => isSealedTable(t));
  if (sealed) {
    const hit = posCache.get(m.annotations);
    if (hit && hit.tables.every((t, i) => t === tables[i])) return hit.pos;
  }
  const entries = rawEntries(m);
  const below = entries.filter((e) => e.key < 0).length;
  const pos = new Map<string, number>();
  entries.forEach((e, i) => pos.set(stackRefKey(e.ref), i < below ? i - below : i - below + 1));
  if (sealed) posCache.set(m.annotations, { tables: [...tables], pos });
  return pos;
};

const elementsCache = new WeakMap<object, { tables: readonly object[]; value: { owners: Set<Id>; edges: Set<Id> } }>();

/**
 * The stacked polylines and filled regions (`owners`, by element id) and
 * their outline edges (`edges`), any storey; also the outline edges of the
 * stacked text boxes (v112). With a display order on, the plain fill and edge
 * passes leave these out: they draw in their stack units.
 */
export const stackedElements = (m: SceneModel): { owners: Set<Id>; edges: Set<Id> } => {
  const tables = [m.profiles, m.filledRegions, m.groups, m.componentDefs, m.fills, m.annotations] as const;
  const sealed = tables.every((t) => isSealedTable(t));
  if (sealed) {
    const hit = elementsCache.get(m.profiles);
    if (hit && hit.tables.every((t, i) => t === tables[i])) return hit.value;
  }
  const owners = new Set<Id>();
  const edges = new Set<Id>();
  for (const e of rawEntries(m)) {
    if (e.ref.kind === 'polyline') {
      owners.add(e.ref.id);
      for (const id of m.profiles[e.ref.id]?.edgeIds ?? []) edges.add(id);
    } else if (e.ref.kind === 'region') {
      owners.add(e.ref.id);
      const r = m.filledRegions[e.ref.id];
      for (const pid of r ? [r.outerProfileId, ...r.holeProfileIds] : []) for (const id of m.profiles[pid]?.edgeIds ?? []) edges.add(id);
    } else if (e.ref.kind === 'text') {
      const a = m.annotations[e.ref.id];
      const pid = a?.kind === 'text' ? a.boxProfileId : undefined;
      for (const id of (pid && m.profiles[pid]?.edgeIds) || []) edges.add(id);
    }
  }
  const value = { owners, edges };
  if (sealed) elementsCache.set(m.profiles, { tables: [...tables], value });
  return value;
};

// ------------------------------------------------------------------ boxes

const boxOf = (pts: readonly Vec2[], pad = 0): StackBox | null => {
  if (pts.length === 0) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
};

const profilePoints = (m: SceneModel, profileId: Id | undefined): Vec2[] => {
  const pts: Vec2[] = [];
  for (const eid of (profileId && m.profiles[profileId]?.edgeIds) || []) {
    const e = m.edges[eid];
    if (e) pts.push(...tessellateEdgePoints(e));
  }
  return pts;
};

/** The model-mm box an element can paint into at plot scale `scale` (generous for text). */
const itemBox = (m: SceneModel, ref: StackRef, scale: number): StackBox | null => {
  if (ref.kind === 'polyline') return boxOf(profilePoints(m, ref.id));
  if (ref.kind === 'region') return boxOf(profilePoints(m, m.filledRegions[ref.id]?.outerProfileId));
  const a = m.annotations[ref.id];
  if (!a) return null;
  if (a.kind === 'text') {
    const st = resolveTextStyle(m, a);
    const hModel = textPaperHeight(st.height, a.space, scale) * scale;
    // A note with styled runs (Dev Note c99c9f83) measures its laid-out block.
    // A text box (v112) lays out inside its ring (layout units = model mm here).
    const lay =
      hasRuns(a) || hasBox(m, a)
        ? layoutNote(m, a, (h) => textPaperHeight(h, a.space, scale) * scale, undefined, { boundary: noteFrameBoundary(m, a, 1) })
        : null;
    const [hw, hh] = lay ? lay.half : textHalfExtents(resolveAutotext(m, a.text), hModel, textStyleFace(st));
    const [lx, ly] = lay ? lay.centre : [0, 0];
    const rot = a.rotation ?? 0;
    const cx = a.position[0] + lx * Math.cos(rot) - ly * Math.sin(rot);
    const cy = a.position[1] + lx * Math.sin(rot) + ly * Math.cos(rot);
    // Screen glyphs can run wider than the print estimate, and a turned note
    // reaches its corners: a circle of 1.5 x the half diagonal, plus the padding.
    const r = Math.hypot(hw, hh) * 1.5 + (textHasBackground(a) ? textBackgroundPadding(a) * scale : 0);
    const pts: Vec2[] = [
      [cx - r, cy - r],
      [cx + r, cy + r],
      ...(textBoxRing(m, a) ?? []),
    ];
    for (const l of a.leaders ?? []) pts.push(...l.points);
    return boxOf(pts);
  }
  if (a.kind === 'dimension') {
    const geo = dimensionGeometry(m, a);
    if (!geo) return null;
    const pts: Vec2[] = [geo.a, geo.b, geo.a2, geo.b2];
    if (a.dimType === 'radius') {
      const off = a.offset ?? 600;
      pts.push([geo.b[0] + geo.n[0] * off, geo.b[1] + geo.n[1] * off]);
    }
    // The number and its background stand off the line by about two text heights.
    return boxOf(pts, 8 * scale);
  }
  return null;
};

const overlaps = (a: StackBox, b: StackBox): boolean => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

// ------------------------------------------------------------------ a storey's stack

/**
 * The stack of storey `levelId`, back to front, with each element's tier,
 * area flag, box and slot. Elements a hidden layer or the renovation filter
 * hides are left out, as the plan leaves them out. `scale` (the plot scale)
 * sizes text boxes.
 */
export const annoStack = (
  m: SceneModel,
  levelId: Id,
  reno: RenoContext | null,
  hidden: Record<Id, boolean>,
  scale: number,
): StackItem[] => {
  const levelIndex = buildLevelIndex(m);
  const items: StackItem[] = [];
  for (const e of rawEntries(m)) {
    const { ref } = e;
    let area = false;
    if (ref.kind === 'polyline') {
      const p = m.profiles[ref.id];
      if (!p || !isShownOnLevel(p, levelId, levelIndex) || isRenoHidden(p, reno) || isLayerHidden(p.layerId, hidden)) continue;
      area = e.filled && (fillPaintsArea(m.fills[p.fillId!]) || !!renoStyle(statusOf(p), reno)?.fillColor);
    } else if (ref.kind === 'region') {
      const r = m.filledRegions[ref.id];
      if (!r || !isShownOnLevel(r, levelId, levelIndex) || isRenoHidden(r, reno) || isLayerHidden(r.layerId, hidden)) continue;
      area = e.filled && (fillPaintsArea(m.fills[r.fillId!]) || !!renoStyle(statusOf(r), reno)?.fillColor);
    } else {
      const a = m.annotations[ref.id];
      if (!a || (a.kind !== 'text' && a.kind !== 'dimension') || isRenoHidden(a, reno) || isLayerHidden(a.layerId, hidden)) continue;
      if (a.kind === 'text') {
        if (!isTextOnLevel(a, levelId, levelIndex)) continue;
        area = textHasBackground(a);
      } else if (a.kind === 'dimension') area = a.textBackground === true;
    }
    const bbox = itemBox(m, ref, scale);
    if (!bbox) continue;
    items.push({ ref, key: e.key, tier: e.key < 0 ? -1 : 1, area, bbox, slot: 0 });
  }
  stackSlots(items);
  return items;
};

/**
 * Assign painter slots in place (and return the items): per tier, an element
 * takes 1 + the highest slot of the earlier elements it overlaps where either
 * paints an area, else slot 0. Line against line is not ordered (the plan
 * never ordered it), so non-overlapping and line-only elements share slots.
 * Capped at {@link STACK_MAX_SLOT}.
 */
export const stackSlots = (items: StackItem[]): StackItem[] => {
  for (const tier of [-1, 1] as const) {
    const list = items.filter((i) => i.tier === tier);
    const areas: StackItem[] = [];
    const all: StackItem[] = [];
    for (const it of list) {
      let slot = 0;
      for (const f of it.area ? all : areas) if (f.slot + 1 > slot && overlaps(f.bbox, it.bbox)) slot = f.slot + 1;
      it.slot = Math.min(STACK_MAX_SLOT, slot);
      all.push(it);
      if (it.area) areas.push(it);
    }
  }
  return items;
};

// ------------------------------------------------------------------ reordering

/** A display-order command. */
export type StackOp = 'front' | 'back' | 'forward' | 'backward';

const PLANE = '__plane__';

/**
 * The `drawOrder` values a display-order command writes: `refs` move as a
 * block keeping their order. Front and Back cross the model plane (Front over
 * every model line, Back behind the walls); Forward and Backward step each
 * moved element past the next element it overlaps (the model plane counts as
 * one, overlapping everything). The whole stack is then renumbered to
 * -k..-1 behind the model and 1..n over it, and only the values that change
 * are returned, keyed by {@link stackRefKey}. Boxes for the overlap test come
 * from storey `opts.levelId` (elements off it are never a step's neighbour).
 */
export const reorderStack = (
  m: SceneModel,
  refs: readonly StackRef[],
  op: StackOp,
  opts: { levelId?: Id; scale?: number } = {},
): Record<string, number> => {
  const entries = rawEntries(m);
  const moving = new Set(refs.map(stackRefKey));
  const keys = entries.map((e) => stackRefKey(e.ref));
  if (!keys.some((k) => moving.has(k))) return {};
  const below = entries.filter((e) => e.key < 0).length;
  let seq: string[] = [...keys.slice(0, below), PLANE, ...keys.slice(below)];
  if (op === 'front' || op === 'back') {
    const moved = seq.filter((k) => moving.has(k));
    const rest = seq.filter((k) => !moving.has(k));
    seq = op === 'front' ? [...rest, ...moved] : [...moved, ...rest];
  } else {
    const scale = opts.scale ?? 100;
    const boxes = new Map<string, StackBox>();
    const levelIndex = opts.levelId ? buildLevelIndex(m) : null;
    for (const e of entries) {
      const k = stackRefKey(e.ref);
      if (opts.levelId && levelIndex && !onLevel(m, e.ref, opts.levelId, levelIndex)) continue;
      const b = itemBox(m, e.ref, scale);
      if (b) boxes.set(k, b);
    }
    const meets = (a: string, b: string): boolean => {
      if (a === PLANE || b === PLANE) return true;
      const ba = boxes.get(a);
      const bb = boxes.get(b);
      return !!ba && !!bb && overlaps(ba, bb);
    };
    const order = seq.filter((k) => moving.has(k));
    if (op === 'forward') order.reverse(); // the top one steps first, so the block keeps its order
    for (const k of order) {
      const i = seq.indexOf(k);
      if (op === 'forward') {
        let j = i + 1;
        while (j < seq.length && (moving.has(seq[j]) || !meets(k, seq[j]))) j++;
        if (j >= seq.length) continue;
        seq.splice(i, 1);
        seq.splice(j, 0, k); // j is now the slot just after the neighbour
      } else {
        let j = i - 1;
        while (j >= 0 && (moving.has(seq[j]) || !meets(k, seq[j]))) j--;
        if (j < 0) continue;
        seq.splice(i, 1);
        seq.splice(j, 0, k);
      }
    }
  }
  const plane = seq.indexOf(PLANE);
  const current = new Map(entries.map((e) => [stackRefKey(e.ref), e]));
  const out: Record<string, number> = {};
  seq.forEach((k, i) => {
    if (k === PLANE) return;
    const next = i - plane; // -k..-1 behind the plane, 1..n over it
    const e = current.get(k)!;
    const stored = storedOrder(m, e.ref);
    if (stored !== next) out[k] = next;
  });
  return out;
};

const storedOrder = (m: SceneModel, ref: StackRef): number | undefined => {
  if (ref.kind === 'polyline') return m.profiles[ref.id]?.drawOrder;
  if (ref.kind === 'region') return m.filledRegions[ref.id]?.drawOrder;
  const a = m.annotations[ref.id];
  return a && (a.kind === 'text' || a.kind === 'dimension') ? a.drawOrder : undefined;
};

const onLevel = (m: SceneModel, ref: StackRef, levelId: Id, levelIndex: Map<Id, number>): boolean => {
  if (ref.kind === 'polyline') {
    const p = m.profiles[ref.id];
    return !!p && isShownOnLevel(p, levelId, levelIndex);
  }
  if (ref.kind === 'region') {
    const r = m.filledRegions[ref.id];
    return !!r && isShownOnLevel(r, levelId, levelIndex);
  }
  const a = m.annotations[ref.id];
  if (a?.kind === 'text') return isTextOnLevel(a, levelId, levelIndex);
  return !!a;
};

/** Whether a stacked element paints an area that hides what is under it (a fill background, a text background). */
export const stackRefPaintsArea = (m: SceneModel, ref: StackRef): boolean => {
  if (ref.kind === 'region') {
    const r = m.filledRegions[ref.id];
    return !!r?.fillId && fillPaintsArea(m.fills[r.fillId]);
  }
  if (ref.kind === 'polyline') {
    const p = m.profiles[ref.id];
    return !!p?.closed && !!p.fillId && fillPaintsArea(m.fills[p.fillId]);
  }
  const a = m.annotations[ref.id];
  if (a?.kind === 'text') return textHasBackground(a);
  return a?.kind === 'dimension' && a.textBackground === true;
};

/** Apply a {@link reorderStack} result to a model in place (the store commits through this). */
export const applyStackOrder = (m: SceneModel, keys: Record<string, number>): void => {
  for (const [k, v] of Object.entries(keys)) {
    const at = k.indexOf(':');
    const kind = k.slice(0, at) as StackKind;
    const id = k.slice(at + 1);
    if (kind === 'polyline') {
      const p = m.profiles[id];
      if (p) p.drawOrder = v;
    } else if (kind === 'region') {
      const r = m.filledRegions[id];
      if (r) r.drawOrder = v;
    } else {
      const a = m.annotations[id];
      if (a && (a.kind === 'text' || a.kind === 'dimension')) a.drawOrder = v;
    }
  }
};

/**
 * The stackable element a selection names, or null: a top-level polyline,
 * filled region, plan text note or plan dimension. Group members,
 * construction lines and annotations hosted on a section are not stacked.
 */
export const stackRefOf = (m: SceneModel, kind: 'polyline' | 'region' | 'annotation', id: Id): StackRef | null => {
  const entries = stackPosOf(m);
  if (kind === 'polyline') return entries.has(`polyline:${id}`) ? { kind: 'polyline', id } : null;
  if (kind === 'region') return entries.has(`region:${id}`) ? { kind: 'region', id } : null;
  const a = m.annotations[id];
  if (a?.kind === 'text' && entries.has(`text:${id}`)) return { kind: 'text', id };
  if (a?.kind === 'dimension' && entries.has(`dimension:${id}`)) return { kind: 'dimension', id };
  return null;
};
