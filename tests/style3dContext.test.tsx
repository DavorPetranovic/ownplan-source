// @vitest-environment jsdom
/**
 * Stage 17, tile heap: a 3D canvas resolves its style once (Style3dProvider)
 * and the solids under it read it from context instead of subscribing to the
 * store and the display prefs each (eight subscriptions per SolidMesh were
 * the largest part of what a 3D tile added to the JS heap).
 *
 * Oracle: the self-subscribing hook (`useStyle3dLive`), rendered beside the
 * provider's consumers through every display-pref and style change.
 *
 * Also: a body from `buildSolidBody` keeps its crease edges flat and builds
 * the tuple list on first read; both equal `buildEdgePoints`.
 */
import './ui/indexedDBStub';
import { describe, expect, it } from 'vitest';
import { act, render } from '@testing-library/react';
import { createElement } from 'react';
import { extrudeOutline } from '../src/core/index';
import { useDisplayPrefs } from '../src/state/displayPrefs';
import { Style3dProvider, useStyle3d, useStyle3dLive, type ResolvedStyle3D } from '../src/render/useStyle3d';
import { buildEdgePoints, buildSolidBody } from '../src/render/scene3d/solidBody';
import { bodyEdges } from '../src/render/scene3d/solidPlan';

const seen: Record<string, ResolvedStyle3D> = {};
const renders: Record<string, number> = {};
const Consumer = ({ id }: { id: string }) => {
  seen[id] = useStyle3d();
  renders[id] = (renders[id] ?? 0) + 1;
  return null;
};
const Live = () => {
  seen.live = useStyle3dLive();
  return null;
};

describe('Style3dProvider (stage 17)', () => {
  it('consumers under the provider read the self-subscribing value through every change, from one shared object', () => {
    const ids = Array.from({ length: 40 }, (_, i) => `c${i}`);
    const tree = () =>
      createElement(
        'div',
        null,
        createElement(Live),
        createElement(Style3dProvider, null, ...ids.map((id) => createElement(Consumer, { key: id, id }))),
        createElement(Consumer, { id: 'outside' }),
      );
    const view = render(tree());
    const check = () => {
      for (const id of [...ids, 'outside']) expect(seen[id]).toEqual(seen.live);
      // Every consumer under the provider holds the provider's one object (read from context);
      // the consumer outside resolves its own.
      for (const id of ids) expect(seen[id]).toBe(seen.c0);
      expect(seen.outside).not.toBe(seen.c0);
    };
    check();
    const p = useDisplayPrefs.getState();
    const before = { ...p };
    const r0 = renders.c0;
    act(() => p.setFaceStyle3d(p.faceStyle3d === 'white' ? 'by-material' : 'white'));
    check();
    expect(renders.c0).toBe(r0 + 1);
    act(() => p.setEdges3d(!useDisplayPrefs.getState().edges3d));
    check();
    act(() => p.setSmoothAngle3d(useDisplayPrefs.getState().smoothAngle3d + 7));
    check();
    act(() => useDisplayPrefs.setState({ shadows3d: true, shadowsAutoOff: true }));
    check();
    expect(seen.c0.shadows).toBe(false);
    act(() => useDisplayPrefs.setState({ shadowsAutoOff: false }));
    check();
    // A change no style field reads leaves the consumers alone.
    const r1 = renders.c5;
    act(() => useDisplayPrefs.setState({ shadowsAutoOff: false }));
    expect(renders.c5).toBe(r1);
    act(() => useDisplayPrefs.setState({ faceStyle3d: before.faceStyle3d, edges3d: before.edges3d, smoothAngle3d: before.smoothAngle3d, shadows3d: before.shadows3d, shadowsAutoOff: before.shadowsAutoOff }));
    check();
    view.unmount();
  });
});

describe('buildSolidBody keeps flat edges (stage 17)', () => {
  it('edges and the lazy tuple list equal buildEdgePoints, at two angles', () => {
    const mesh = extrudeOutline([[0, 0], [1000, 0], [1400, 600], [700, 1500], [0, 900]], [[[200, 200], [400, 200], [400, 400], [200, 400]]], 0, 2400)!;
    for (const angle of [20, 60]) {
      const ref = buildEdgePoints(mesh, angle);
      const body = buildSolidBody(mesh, angle);
      const flat = bodyEdges(body) as Float32Array;
      expect(flat).toBeInstanceOf(Float32Array);
      expect(Array.from(flat)).toEqual(ref.flat());
      expect(body.edgePoints).toEqual(ref);
      expect(body.edgePoints).toBe(body.edgePoints); // built once
    }
  });
});
