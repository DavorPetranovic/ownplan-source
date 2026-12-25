// @vitest-environment jsdom
/**
 * hlrCache keys carry the hidden-line-projection slot key (design 4.1 and 9,
 * commit 12): the production output is unchanged, and an engine installed in
 * the slot (a lab candidate in a Node run) is never served another engine's
 * cached segments, neither through the per-id entry nor the byContent LRU.
 */
import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { extrudeOutline, type MeshData } from '../src/core/index';
import { ok } from '../src/core/blocks/port';
import type { HiddenLineProjection } from '../src/core/blocks/hidden-line-projection/port';
import { hlrPlanSegments } from '../src/render/projection/hlr';
import { resetHlrCache, useHlrPlanSegments } from '../src/render/projection/hlrCache';
import { hiddenLineProjection } from '../src/render/blocks/hidden-line-projection';

const segmentSet = (a: Float32Array | null): string[] => {
  const out: string[] = [];
  if (a) for (let i = 0; i < a.length; i += 4) out.push(Array.from(a.subarray(i, i + 4)).join(','));
  return out.sort();
};
const frame = () => act(async () => new Promise<void>((r) => requestAnimationFrame(() => r())));
const until = async (done: () => boolean, frames = 300) => {
  for (let i = 0; i < frames && !done(); i++) await frame();
};

describe('hlrCache: the slot key is part of the cache keys', () => {
  it('keeps the production output and recomputes for a swapped engine', async () => {
    resetHlrCache();
    const meshes: MeshData[] = [
      extrudeOutline([[0, 0], [1000, 0], [1000, 2000], [0, 2000]], [], 0, 3000)!,
      extrudeOutline([[-500, -500], [1500, -500], [1500, 600], [-500, 600]], [], 3500, 200)!,
    ];
    const a = renderHook(({ id, m }) => useHlrPlanSegments(id, m), { initialProps: { id: 'slot-key-a', m: meshes } });
    await until(() => a.result.current !== null);
    expect(segmentSet(a.result.current)).toEqual(segmentSet(hlrPlanSegments(meshes)));

    const prod = hiddenLineProjection.peek() as HiddenLineProjection;
    const stub: HiddenLineProjection = {
      ...prod,
      id: 'test-stub@1',
      *task() {
        return ok({ stride: 4 as const, visible: new Float32Array([1, 2, 3, 4]) });
      },
    };
    hiddenLineProjection.install(stub);
    try {
      // Same content under another id: the byContent LRU must not donate the production segments.
      const b = renderHook(({ id, m }) => useHlrPlanSegments(id, m), { initialProps: { id: 'slot-key-b', m: meshes } });
      await until(() => b.result.current !== null && b.result.current.length === 4);
      expect(Array.from(b.result.current ?? [])).toEqual([1, 2, 3, 4]);
      // The first id with fresh arrays of the same content: its per-id entry is keyed by the old engine.
      a.rerender({ id: 'slot-key-a', m: meshes.map((x) => ({ positions: x.positions.slice(), indices: x.indices.slice() })) });
      await until(() => a.result.current?.length === 4);
      expect(Array.from(a.result.current ?? [])).toEqual([1, 2, 3, 4]);
    } finally {
      hiddenLineProjection.install(prod);
      resetHlrCache();
    }
  });
});
