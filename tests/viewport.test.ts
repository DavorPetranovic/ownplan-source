/**
 * Window ▸ Viewport layout helpers. The work-area split is a global view toggle
 * (`viewportLayout`), but a 3D-bearing layout is only meaningful in a Space that
 * has a 3D view: `effectiveViewportLayout` forces `3d`/`split-*` down to `2d` in
 * a 2D-only Space so the layout never reserves space for a pane that can't draw.
 */
import { describe, it, expect } from 'vitest';
import {
  canShow3D,
  effectiveViewportLayout,
  clampSplitFraction,
  type ViewportLayout,
  type ViewportLayoutContext,
} from '@state/viewportLayout';

/** Minimal state slice the helpers actually read. */
const stateWith = (kind: '2d' | '2d3d', viewportLayout: ViewportLayout): ViewportLayoutContext => ({
  activeSpaceId: 'space-0',
  spaces: { 'space-0': { kind } },
  viewportLayout,
});

describe('viewport layout helpers', () => {
  it('canShow3D follows the active Space kind', () => {
    expect(canShow3D(stateWith('2d3d', 'split-h'))).toBe(true);
    expect(canShow3D(stateWith('2d', 'split-h'))).toBe(false);
  });

  it('a 2D+3D Space honours the chosen layout', () => {
    for (const l of ['2d', '3d', 'split-h', 'split-v'] as ViewportLayout[]) {
      expect(effectiveViewportLayout(stateWith('2d3d', l))).toBe(l);
    }
  });

  it('a 2D-only Space forces every 3D-bearing layout down to 2D', () => {
    for (const l of ['3d', 'split-h', 'split-v'] as ViewportLayout[]) {
      expect(effectiveViewportLayout(stateWith('2d', l))).toBe('2d');
    }
    expect(effectiveViewportLayout(stateWith('2d', '2d'))).toBe('2d');
  });

  it('clampSplitFraction keeps the divider within range and rejects junk', () => {
    expect(clampSplitFraction(0.5)).toBe(0.5);
    expect(clampSplitFraction(0)).toBe(0.15); // a pane can never fully collapse
    expect(clampSplitFraction(1)).toBe(0.85);
    expect(clampSplitFraction(-3)).toBe(0.15);
    expect(clampSplitFraction(NaN)).toBe(0.5); // falls back to centre
  });
});
