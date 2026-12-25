/**
 * Custom hatch patterns (schema v23): user-defined poché built from straight line
 * **families** (angle + spacing + offset + dash) that extend the six built-ins and
 * are referenced by a fill's `pattern` id. Covers the geometry generators, the
 * store CRUD (delete reverts referencing fills to Solid), and persistence.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  customHatchLines,
  customHatchLinesForFace,
  isBuiltinHatch,
  BUILTIN_HATCH_PATTERNS,
  serializeModel,
  deserializeModel,
  type ClipRegion,
  type SceneModel,
} from '../src/core/index';
import { createAppearanceSlice } from '../src/state/slices/appearance';

/** A minimal store harness (mirrors tests/fills.test.ts). */
const harness = (model: SceneModel = emptyModel()) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let state: any = { model, history: { past: [], future: [] } };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const set = (patch: any) =>
    (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
  const get = () => state;
  const commit = (fn: (m: SceneModel) => SceneModel) => {
    state.model = fn(structuredClone(state.model));
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const install = (...slices: any[]) => {
    for (const slice of slices) Object.assign(state, slice(set, get, commit));
  };
  return { get, state: () => state, install };
};

const bounds = { minX: 0, minY: 0, maxX: 1000, maxY: 1000 };

describe('custom hatch patterns — geometry', () => {
  it('isBuiltinHatch distinguishes built-ins from custom ids', () => {
    expect(BUILTIN_HATCH_PATTERNS).toContain('hatch45');
    expect(isBuiltinHatch('hatch45')).toBe(true);
    expect(isBuiltinHatch('hp-grid')).toBe(false);
  });

  it('a two-family grid generates horizontal + vertical lines', () => {
    const lines = customHatchLines(bounds, [
      { angle: 0, spacing: 250 },
      { angle: 90, spacing: 250 },
    ]);
    expect(lines.length).toBeGreaterThan(4);
    expect(lines.some(([a, b]) => Math.abs(a[1] - b[1]) < 1e-6)).toBe(true); // horizontal
    expect(lines.some(([a, b]) => Math.abs(a[0] - b[0]) < 1e-6)).toBe(true); // vertical
  });

  it('a dashed family breaks each line into multiple drawn runs', () => {
    const solid = customHatchLines(bounds, [{ angle: 0, spacing: 1000 }]);
    const dashed = customHatchLines(bounds, [{ angle: 0, spacing: 1000, dash: [100, 100] }]);
    expect(dashed.length).toBeGreaterThan(solid.length);
  });

  it('a family with non-positive spacing yields nothing', () => {
    expect(customHatchLines(bounds, [{ angle: 30, spacing: 0 }])).toHaveLength(0);
  });

  it('customHatchLinesForFace clips the families to the region', () => {
    const region: ClipRegion = {
      outer: [
        [0, 0],
        [1000, 0],
        [1000, 1000],
        [0, 1000],
      ],
      holes: [],
    };
    const lines = customHatchLinesForFace([{ angle: 45, spacing: 200 }], region, bounds);
    expect(lines.length).toBeGreaterThan(0);
    for (const [a, b] of lines) {
      for (const p of [a, b]) {
        expect(p[0]).toBeGreaterThanOrEqual(-1e-6);
        expect(p[0]).toBeLessThanOrEqual(1000 + 1e-6);
        expect(p[1]).toBeGreaterThanOrEqual(-1e-6);
        expect(p[1]).toBeLessThanOrEqual(1000 + 1e-6);
      }
    }
  });
});

describe('custom hatch patterns — store + persistence', () => {
  it('every model seeds a default custom-pattern set', () => {
    const m = emptyModel();
    expect(Object.keys(m.hatchPatterns).length).toBeGreaterThan(0);
    expect(m.hatchPatterns['hp-grid'].families).toHaveLength(2);
  });

  it('add / update / delete (delete reverts referencing fills to Solid)', () => {
    const h = harness();
    h.install(createAppearanceSlice);
    const id = h.get().addHatchPattern('Reinforcement');
    expect(h.state().model.hatchPatterns[id].name).toBe('Reinforcement');

    h.get().updateHatchPattern(id, {
      families: [
        { angle: 30, spacing: 120 },
        { angle: -30, spacing: 120 },
      ],
    });
    expect(h.state().model.hatchPatterns[id].families).toHaveLength(2);

    // Point a seeded fill at the custom pattern, then delete it → fill reverts.
    h.get().updateFill('fill-hatch', { pattern: id });
    expect(h.state().model.fills['fill-hatch'].pattern).toBe(id);
    h.get().deleteHatchPattern(id);
    expect(h.state().model.hatchPatterns[id]).toBeUndefined();
    expect(h.state().model.fills['fill-hatch'].pattern).toBe('solid');
  });

  it('hatchPatterns survive a serialize round-trip', () => {
    const back = deserializeModel(serializeModel(emptyModel()));
    expect(back.hatchPatterns['hp-timber'].families[0].angle).toBe(45);
  });

  it('a pre-v23 file (no hatchPatterns) loads with the seeded set', () => {
    const raw = JSON.parse(serializeModel(emptyModel())) as Record<string, unknown>;
    delete raw.hatchPatterns; // simulate an older file
    const back = deserializeModel(JSON.stringify(raw));
    expect(Object.keys(back.hatchPatterns).length).toBeGreaterThan(0);
  });
});
