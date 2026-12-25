/**
 * Work-area split (Window ▸ Viewport) — a global view toggle plus the two pure
 * helpers that derive it. Kept in its own side-effect-free module (no store
 * singleton, no IndexedDB seeding) so it's independently unit-testable; the
 * store re-exports all three.
 */
import { itemHas3D, itemKindOfSpace } from '@core/doc/items';
import type { Space } from '@core/types';

/**
 * How the 2D plan and 3D preview share the work area. `split-h` stacks them with
 * a horizontal divider (plan over preview — the default); `split-v` places them
 * side by side; `2d`/`3d` show a single pane solo.
 */
export type ViewportLayout = '2d' | '3d' | 'split-h' | 'split-v';

/** The subset of app state the layout helpers read (kept structural on purpose). */
export interface ViewportLayoutContext {
  activeSpaceId: string;
  spaces: Record<string, Pick<Space, 'kind' | 'revolve' | 'object' | 'master'> | undefined>;
  viewportLayout: ViewportLayout;
}

/**
 * Whether the open item can present a 3D view (one-model lens): the model and
 * a definition can; a 2D drawing and a sheet template cannot.
 */
export const canShow3D = (s: ViewportLayoutContext): boolean =>
  itemHas3D(itemKindOfSpace(s.spaces[s.activeSpaceId]));

/**
 * The viewport layout actually in effect. A 3D-bearing layout (`3d`/`split-*`)
 * is forced down to `2d` in a Space with no 3D view, so the work area never
 * reserves space for a pane that can't render.
 */
export const effectiveViewportLayout = (s: ViewportLayoutContext): ViewportLayout =>
  canShow3D(s) ? s.viewportLayout : '2d';

/**
 * The first pane's share of the work area in each split, as a fraction (0..1)
 * of the split axis — `h` for the stacked (Split Horizontal) divider, `v` for
 * the side-by-side (Split Vertical) divider. The plan is always the first pane,
 * so this is the plan's share. Persisted across sessions (see the store).
 */
export interface SplitFraction {
  h: number; // stacked split: plan's share of the height
  v: number; // side-by-side split: plan's share of the width
}

export const DEFAULT_SPLIT_FRACTION: SplitFraction = { h: 0.5, v: 0.5 };

/** Clamp a divider fraction so neither pane can ever fully collapse. */
export const clampSplitFraction = (f: number): number =>
  Number.isFinite(f) ? Math.min(0.85, Math.max(0.15, f)) : 0.5;
