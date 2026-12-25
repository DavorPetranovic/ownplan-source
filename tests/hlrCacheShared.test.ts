// @vitest-environment jsdom
/**
 * Stage 17: the HLR scheduler runs one task per content key. Ids asking for
 * content already being computed join that task (a heavily furnished load ran one HLR
 * per placement of each def side by side). Oracle: every id's segments equal
 * a direct hlrPlanSegments of its meshes; an id that leaves (unmounts or
 * changes geometry) does not stop the run the others wait on; the last one
 * out stops it.
 */
import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { extrudeOutline, type MeshData } from '../src/core/index';
import { hlrPlanSegments } from '../src/render/projection/hlr';
import { hlrScheduleStats, pruneHlrCache, resetHlrCache, useHlrPlanSegments } from '../src/render/projection/hlrCache';

const segmentSet = (a: Float32Array | null): string[] => {
  const out: string[] = [];
  if (a) for (let i = 0; i < a.length; i += 4) out.push(Array.from(a.subarray(i, i + 4)).join(','));
  return out.sort();
};
const frame = () => act(async () => new Promise<void>((r) => requestAnimationFrame(() => r())));
const until = async (done: () => boolean, frames = 400) => {
  for (let i = 0; i < frames && !done(); i++) await frame();
};

const mesh = (dx: number): MeshData[] => [
  extrudeOutline([[dx, 0], [dx + 1000, 0], [dx + 1000, 2000], [dx, 2000]], [], 0, 3000)!,
  extrudeOutline([[dx - 500, -500], [dx + 1500, -500], [dx + 1500, 600], [dx - 500, 600]], [], 3500, 200)!,
];

describe('hlrCache: clearing what the model no longer has', () => {
  it('leaves the lines of a section on a sheet alone while its view is there', async () => {
    resetHlrCache();
    const h = renderHook(() => useHlrPlanSegments('sheet:view_a', mesh(0)));
    pruneHlrCache(new Set(['view_a']));
    await until(() => h.result.current !== null, 60);
    expect(h.result.current?.length).toBeGreaterThan(0);
    h.unmount();
    resetHlrCache();
  });
});

describe('hlrCache: a drawing on screen', () => {
  it('gets its lines although a clean-up for another model ran while they were worked out', async () => {
    resetHlrCache();
    const h = renderHook(() => useHlrPlanSegments('view_3d', mesh(0)));
    // A 2D drawing opened in another tile knows none of the model's views.
    pruneHlrCache(new Set());
    await until(() => h.result.current !== null, 60);
    expect(h.result.current?.length).toBeGreaterThan(0);
    h.unmount();
    pruneHlrCache(new Set());
    const again = renderHook(() => useHlrPlanSegments('view_3d', [mesh(90_000)[0]]));
    expect(again.result.current).toBeNull();
    again.unmount();
    resetHlrCache();
  });
});

describe('hlrCache: one task per content', () => {
  it('twelve ids of one content share one task and each gets the direct result', async () => {
    resetHlrCache();
    const shared = mesh(0);
    const s0 = { ...hlrScheduleStats };
    const hooks = Array.from({ length: 12 }, (_, i) => renderHook(() => useHlrPlanSegments(`shared-${i}`, shared)));
    await until(() => hooks.every((h) => h.result.current !== null));
    expect(hlrScheduleStats.started - s0.started).toBe(1);
    expect(hlrScheduleStats.joined - s0.joined).toBe(11);
    const direct = segmentSet(hlrPlanSegments(shared));
    for (const h of hooks) expect(segmentSet(h.result.current)).toEqual(direct);
    for (const h of hooks) h.unmount();
    resetHlrCache();
  });

  it('an id that changes geometry mid-run leaves the shared run; the others still land, and it gets its own', async () => {
    resetHlrCache();
    const a = mesh(0);
    const b = mesh(5000);
    const h1 = renderHook(({ m }) => useHlrPlanSegments('leave-1', m), { initialProps: { m: a } });
    const h2 = renderHook(() => useHlrPlanSegments('leave-2', a));
    h1.rerender({ m: b });
    await until(() => h1.result.current !== null && h2.result.current !== null);
    expect(segmentSet(h2.result.current)).toEqual(segmentSet(hlrPlanSegments(a)));
    expect(segmentSet(h1.result.current)).toEqual(segmentSet(hlrPlanSegments(b)));
    h1.unmount();
    h2.unmount();
    resetHlrCache();
  });
});
