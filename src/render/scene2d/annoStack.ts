/**
 * Display order on the canvas (v106, Dev Note 78e75d34): where each stacked
 * element's pieces draw. Core (`annoStack`) says the order; this turns an
 * element's tier, slot and sub-layer into a three.js renderOrder and z.
 *
 * Every stacked piece is transparent, writes no depth and keeps the depth
 * test, with its z on the object:
 * - **behind the model** (tier -1): renderOrder exactly -2 and z in
 *   (-0.598, -0.552), rising with slot and sub-layer. three sorts the
 *   transparent pass by renderOrder, then far to near, so these draw after
 *   the plain fills (-2, z -0.6) and the terrain surface (-2, z -0.7) and
 *   before the room tints (-2, z -0.55); the cut poché (-1.8), the wall and
 *   solid washes (-1) and the opaque model lines (z 0) draw over them.
 * - **over the model** (tier 1): renderOrder 1 + slot / 20 + sub / 100 and z
 *   in [0.16, 0.19): over every model line (z <= 0.15) and wash, under the
 *   link markers (0.2), the vertex handles (0.25) and the tool overlays.
 *
 * A slot groups elements that do not overlap an area of each other, so the
 * canvas keeps one batch per slot instead of one per element.
 */
import { useMemo } from 'react';
import * as THREE from 'three';
import { annoStack, annoStackOn, stackRefKey, STACK_MAX_SLOT, type RenoContext, type SceneModel, type StackItem } from '@core/index';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { useTileLevelId, useTileReveal } from '../tileContext';
import { useRenoContext } from '../useRenoContext';

/** Sub-layers of one element, bottom to top. */
export const STACK_SUB = {
  /** A fill's background or a text background. */
  area: 0,
  /** A fill's hatch, a note's leaders, a dimension's lines. */
  lines: 1,
  /** An outline, a note's glyphs, a dimension's number. */
  top: 2,
  /** A filled region's pick body and selection tint (FilledRegions2D), over the rest of the unit. */
  body: 3,
} as const;

const SUBS = 4;
const STEPS = (STACK_MAX_SLOT + 1) * SUBS;

/** Where one piece of a stacked element draws. */
export interface StackPlacement {
  z: number;
  renderOrder: number;
  /** -1 behind the model, 1 over it. */
  tier: -1 | 1;
}

/** The placement of sub-layer `sub` of an element in `tier`, `slot` (monotonic in slot, then sub). */
export const stackPlacement = (tier: -1 | 1, slot: number, sub: number): StackPlacement => {
  const s = Math.min(STACK_MAX_SLOT, Math.max(0, Math.floor(slot)));
  const k = s * SUBS + Math.min(SUBS - 1, Math.max(0, sub));
  if (tier < 0) return { tier, renderOrder: -2, z: -0.598 + (k * 0.046) / STEPS };
  return { tier, renderOrder: 1 + s / 20 + Math.min(SUBS - 1, Math.max(0, sub)) / 100, z: 0.16 + (k * 0.03) / STEPS };
};

/** The placement of an element's sub-layer, from its stack item. */
export const itemPlacement = (item: Pick<StackItem, 'tier' | 'slot'>, sub: number): StackPlacement => stackPlacement(item.tier, item.slot, sub);

/** z of a selection highlight of a stacked element's outline: just over its own tier. */
export const stackHighlightZ = (tier: -1 | 1): number => (tier < 0 ? 0.02 : 0.195);

/** Base material for a stacked text: troika derives its glyph material from it, with no depth write. */
export const STACK_TEXT_MATERIAL = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, depthWrite: false });

type StackMap = Map<string, StackItem>;

/**
 * The last stacks built per model: Fills2D, Edges2D, FilledRegions2D and
 * Annotations2D each ask for the tile's stack after a commit, and build it
 * once between them. Items keep their object while their tier and slot do,
 * so a memoised note or dimension view is not re-rendered by an unrelated edit.
 */
const stackCache = new WeakMap<object, { levelId: string; reno: unknown; hidden: unknown; scale: number; map: StackMap }[]>();
let lastMaps: StackMap[] = [];

/** Each renderer's useRenoContext builds its own object: equal by what it holds. */
const sameReno = (a: RenoContext | null, b: RenoContext | null): boolean => {
  if (a === b) return true;
  if (!a || !b || a.filter !== b.filter || a.styles !== b.styles) return false;
  const x = a.hiddenIds;
  const y = b.hiddenIds;
  if (!x || !y) return x === y;
  if (x.size !== y.size) return false;
  for (const id of x) if (!y.has(id)) return false;
  return true;
};

const buildStack = (model: SceneModel, levelId: string, reno: RenoContext | null, hidden: Record<string, boolean>, scale: number): StackMap => {
  const list = stackCache.get(model) ?? [];
  const hit = list.find((e) => e.levelId === levelId && sameReno(e.reno as RenoContext | null, reno) && e.hidden === hidden && e.scale === scale);
  if (hit) return hit.map;
  const map: StackMap = new Map();
  for (const it of annoStack(model, levelId, reno, hidden, scale)) {
    const k = stackRefKey(it.ref);
    // Reuse an equal item of a stack built before, so its identity stays.
    let prev: StackItem | undefined;
    for (const old of lastMaps) {
      const o = old.get(k);
      if (o && o.tier === it.tier && o.slot === it.slot) {
        prev = o;
        break;
      }
    }
    map.set(k, prev ?? it);
  }
  list.push({ levelId, reno, hidden, scale, map });
  if (list.length > 8) list.shift();
  stackCache.set(model, list);
  lastMaps = [map, ...lastMaps.filter((x) => x !== map)].slice(0, 4);
  return map;
};

/**
 * The active tile's stack by element key ({@link stackRefKey}), or null when
 * the plan has no display order (every renderer then draws as before v106)
 * or a group, terrain or reveal context is open. An item keeps its object
 * while its tier and slot stay the same (only those place it on the canvas).
 */
export const useAnnoStack = (): Map<string, StackItem> | null => {
  const model = useStore((s) => s.model);
  const contextOpen = useStore((s) => s.activeGroupId !== null || s.activeTerrainId !== null);
  const reveal = useTileReveal();
  const levelId = useTileLevelId();
  const hidden = useStore((s) => s.hiddenLayerIds);
  const scale = useDisplayPrefs((s) => s.planScale);
  const reno = useRenoContext(contextOpen || reveal);
  return useMemo(() => {
    if (contextOpen || reveal || !annoStackOn(model)) return null;
    return buildStack(model, levelId, reno, hidden, scale);
  }, [model, contextOpen, reveal, levelId, reno, hidden, scale]);
};
