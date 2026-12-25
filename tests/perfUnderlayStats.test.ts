/**
 * Guards the scene-composition accounting the perf monitor reports. The one that
 * matters: an *enabled trace underlay* pulls the referenced Space's DXF — text
 * meshes and all — into the active view, which is why "light" model space can lag
 * as much as the Space the DXF was added to. `underlayStats` must attribute that
 * cost to the active view with `source: 'trace'`, and must ignore references
 * whose bytes aren't parsed yet (nothing on screen → no cost).
 */

import { describe, it, expect } from 'vitest';
import { underlayStats } from '@render/perf/underlayStats';

/** Minimal PreparedDxf-shaped stub: only the fields underlayStats reads. */
const prepared = (texts: number, polylines: number[][][]) => ({
  polylines,
  textLabels: Array.from({ length: texts }, () => ({})),
});

// A survey-like underlay: many labels, a couple of segments.
const survey = prepared(248, [
  [
    [0, 0],
    [1, 0],
    [2, 0],
  ],
]); // 2 segments

// The active model's own small underlay.
const activeDxf = prepared(3, [
  [
    [0, 0],
    [1, 1],
  ],
]); // 1 segment

const dxfState = {
  entries: {
    ref_active: { status: 'ready', prepared: activeDxf },
    ref_survey: { status: 'ready', prepared: survey },
    ref_unparsed: { status: 'loading' }, // no `prepared` → not on screen
  },
} as never;

const baseStore = {
  activeSpaceId: 'space_model',
  spaces: { space_model: {}, space_reference: {} },
  model: {
    references: {
      ref_active: { id: 'ref_active', kind: 'dxf' },
      ref_unparsed: { id: 'ref_unparsed', kind: 'dxf' },
      ref_pdf: { id: 'ref_pdf', kind: 'pdf' }, // non-DXF → ignored
    },
  },
  inactiveSpaceData: {
    space_reference: { model: { references: { ref_survey: { id: 'ref_survey', kind: 'dxf' } } } },
  },
};

describe('underlayStats', () => {
  it('counts only the active Space underlays when no trace is enabled', () => {
    const store = {
      ...baseStore,
      workingTrace: { spaceId: 'space_reference', enabled: false },
    } as never;

    const { trace, underlays } = underlayStats(store, dxfState);
    expect(trace).toBe(false);
    expect(underlays).toEqual([{ id: 'ref_active', source: 'active', texts: 3, segments: 1 }]);
  });

  it('attributes the traced Space DXF (survey text included) to the active view', () => {
    const store = {
      ...baseStore,
      workingTrace: { spaceId: 'space_reference', enabled: true },
    } as never;

    const { trace, underlays } = underlayStats(store, dxfState);
    expect(trace).toBe(true);
    expect(underlays).toContainEqual({ id: 'ref_active', source: 'active', texts: 3, segments: 1 });
    // This is the model-space lag: 248 troika text meshes pulled in via the trace.
    expect(underlays).toContainEqual({ id: 'ref_survey', source: 'trace', texts: 248, segments: 2 });
  });

  it('ignores references whose bytes are not parsed (nothing rendered)', () => {
    const store = {
      ...baseStore,
      workingTrace: { spaceId: 'space_reference', enabled: false },
    } as never;

    const { underlays } = underlayStats(store, dxfState);
    expect(underlays.some((u) => u.id === 'ref_unparsed')).toBe(false);
    expect(underlays.some((u) => u.id === 'ref_pdf')).toBe(false);
  });
});
