// @vitest-environment jsdom
/**
 * Stage 17, tile heap: the 3D openings layer hands every part to one
 * `useBatchSync` (as walls do) instead of mounting a component per opening
 * and a SolidMesh per part.
 *
 * Oracle: what the old per-part SolidMesh handed the batcher. For every part
 * of every opening, the plan SolidMesh computes from the props the old
 * OpeningObject3D passed it (`solidBatchPlan` with SolidMesh's defaults) must
 * be what the batcher received, in every face style, with edges on and off;
 * a selected opening's parts draw as SolidMesh with `selected` (the rest stay
 * in the batch), and a deselect brings them back; each opening's pick
 * resolver is one function across renders.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { createOpening, createWall, emptyModel, projectOpeningLines, type SceneModel } from '@core/index';
import { COLORS } from '../src/render/edgeStyle';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { SolidBatcher, placementMatrix, type BatchEntrySpec } from '../src/render/scene3d/solidBatch';
import { solidBatchPlan, type PlanStyle } from '../src/render/scene3d/solidPlan';
import { SolidBatchContext } from '../src/render/scene3d/SolidBatchLayer';
import { openingItems3d } from '../src/render/scene3d/openingParts3d';
import { buildOpeningTypeFixture, type OpeningTypeFixture } from './helpers/openingTypeFixture';

const own: { selected?: boolean; pick?: unknown; color: string }[] = [];
vi.mock('../src/render/scene3d/SolidMesh', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/render/scene3d/SolidMesh')>();
  return {
    ...real,
    SolidMesh: (p: { selected?: boolean; pick?: unknown; color: string }) => {
      own.push(p);
      return null;
    },
  };
});
vi.mock('@react-three/drei', () => ({ Line: () => null }));
vi.mock('@react-three/fiber', () => ({ flushSync: <R,>(fn: () => R): R => fn(), useThree: () => ({}), useFrame: () => {} }));

const { OpeningObjects3D, openingPartBody } = await import('../src/render/scene3d/OpeningObjects3D');

let fx: OpeningTypeFixture;
beforeAll(() => {
  fx = buildOpeningTypeFixture();
});
const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
afterEach(() => {
  cleanup();
  own.length = 0;
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

const build = (): { m: SceneModel; doors: string[] } => {
  const m: SceneModel = emptyModel();
  m.openingTypes = { [fx.type.id]: fx.type };
  const doors: string[] = [];
  for (let w = 0; w < 3; w++) {
    const wall = createWall(m, [[0, w * 3000], [8000, w * 3000 + w * 500]], `W${w}`, { thickness: 110 });
    m.walls[wall].height = 2700;
    for (let k = 0; k < 2; k++) {
      const d = createOpening(m, { wallId: wall, segIndex: 0, distance: 1000 + k * 3000, width: 900 + w * 50, kind: 'door', headHeight: 2040 })!;
      m.openings![d].typeId = fx.type.id;
      if (k === 1) (m.openings![d] as { flipHinge?: boolean }).flipHinge = true;
      doors.push(d);
    }
  }
  return { m, doors };
};

/** What the old per-part SolidMesh handed the batcher: one spec per part (the plan with SolidMesh's defaults). */
const expectedSpecs = (m: SceneModel, style: PlanStyle, selectedId: string | null): BatchEntrySpec[] => {
  const out: BatchEntrySpec[] = [];
  for (const item of openingItems3d(m, null, {}, projectOpeningLines(m))) {
    // The opening's lines, as the old component registered them.
    const pts: [number, number, number][] = [];
    for (let i = 0; i + 2 < item.lines.length; i += 3) pts.push([item.lines[i], item.lines[i + 1], item.lines[i + 2]]);
    if (pts.length > 1) out.push({ geom: null, face: null, edgePoints: pts, edge: { color: COLORS.edge3d, width: 1 }, matrix: placementMatrix(item.position, item.rotation, item.scale) });
    for (const p of item.parts) {
      const plan = solidBatchPlan(
        {
          body: openingPartBody(p, useDisplayPrefs.getState().smoothAngle3d),
          color: p.color,
          metalness: p.metalness,
          roughness: p.roughness,
          position: item.position,
          rotation: item.rotation,
          scale: item.scale,
          opacity: p.opacity ?? 1,
          selected: item.id === selectedId,
          pick: () => null,
        },
        style,
        true,
        true,
      );
      if (plan.fullyBatched && plan.spec) out.push(plan.spec);
    }
  }
  return out;
};

const comparable = (s: BatchEntrySpec) => ({
  geom: s.geom?.uuid ?? null,
  face: s.face,
  edges: s.edgePoints ? JSON.stringify(Array.from(s.edgePoints as ArrayLike<unknown>)) : null,
  edge: s.edge,
  matrix: Array.from(s.matrix.elements),
  ghost: !!s.ghost,
});
const sortKey = (x: ReturnType<typeof comparable>) => JSON.stringify(x);

describe('3D openings through one batch sync (stage 17)', () => {
  for (const faceStyle of ['by-material', 'white', 'transparent', 'wireframe'] as const)
    for (const edges of [true, false])
      it(`${faceStyle}, edges ${edges ? 'on' : 'off'}: the batcher gets the specs the per-part SolidMesh gave; selection draws own and comes back`, async () => {
        const { m, doors } = build();
        useDisplayPrefs.setState({ faceStyle3d: faceStyle, edges3d: edges, shadows3d: false });
        useStore.setState({ model: m, selectedOpeningId: null, activeGroupId: null, multiSelection: [], hiddenLayerIds: {} });
        const style: PlanStyle = { faceStyle, edges, edgeWidth: useDisplayPrefs.getState().edgeWidth3d, shadows: false };
        const batcher = new SolidBatcher();
        const got = new Map<object, BatchEntrySpec>();
        const set = batcher.set.bind(batcher);
        batcher.set = (token, spec) => {
          got.set(token, spec);
          set(token, spec);
        };
        const park = batcher.park.bind(batcher);
        const parked = new Set<object>();
        batcher.park = (token) => {
          parked.add(token);
          park(token);
        };
        render(createElement(SolidBatchContext.Provider, { value: batcher }, createElement(OpeningObjects3D)));
        const want = expectedSpecs(m, style, null).map(comparable).map(sortKey).sort();
        const have = [...got.values()].map(comparable).map(sortKey).sort();
        expect(want.length).toBeGreaterThan(6);
        expect(have).toEqual(want);
        expect(own).toHaveLength(0);

        // A commit that leaves the openings alone sets nothing (each opening keeps its part items).
        got.clear();
        await act(async () => useStore.setState({ model: { ...m, extrusions: { ...m.extrusions } } }));
        expect(got.size).toBe(0);
        // Moving a wall re-places its openings only: their parts and lines are set again, the others not.
        const moved: SceneModel = { ...m, walls: { ...m.walls } };
        const w0 = Object.keys(moved.walls)[0];
        moved.walls[w0] = { ...moved.walls[w0], baseline: moved.walls[w0].baseline.map(([x, y]) => [x + 100, y] as [number, number]) };
        await act(async () => useStore.setState({ model: moved }));
        const onW0 = openingItems3d(moved, null, {}, projectOpeningLines(moved)).filter((i) => i.wallId === w0);
        expect(got.size).toBe(onW0.reduce((a, i) => a + i.parts.length + (i.lines.length >= 6 ? 1 : 0), 0));
        const want2 = expectedSpecs(moved, style, null).map(comparable).map(sortKey);
        for (const sp of got.values()) expect(want2).toContain(sortKey(comparable(sp)));
        await act(async () => useStore.setState({ model: m }));

        // Select one door: its parts draw as SolidMesh, selected; nothing else leaves the batch.
        const nParts = openingItems3d(m, null, {}, 'off').find((i) => i.id === doors[2])!.parts.length;
        await act(async () => useStore.setState({ selectedOpeningId: doors[2] }));
        expect(own.filter((p) => p.selected)).toHaveLength(nParts);
        expect(own.every((p) => p.selected)).toBe(true);
        expect(parked.size).toBe(nParts);
        // One pick resolver per opening, the same function as before the selection.
        const picks = new Set(own.map((p) => p.pick));
        expect(picks.size).toBe(1);
        const resolved = (own[0].pick as () => { kind: string; id: string } | null)();
        expect(resolved).toMatchObject({ kind: 'opening', id: doors[2] });

        // Deselect: the parts are batched again with their original specs.
        own.length = 0;
        got.clear();
        await act(async () => useStore.setState({ selectedOpeningId: null }));
        expect(own).toHaveLength(0);
        expect(got.size).toBe(nParts);
      });
});

it('a part draws with the finish of its material', () => {
  const { m } = build();
  const type = { ...structuredClone(fx.type), rev: fx.type.rev + 1 };
  for (const mat of Object.values(type.def.materials)) Object.assign(mat, { roughness: 0.2, metalness: 1 });
  m.openingTypes = { [type.id]: type };
  const parts = openingItems3d(m, null, {}, projectOpeningLines(m)).flatMap((i) => i.parts);
  expect(parts.length).toBeGreaterThan(0);
  for (const p of parts) expect([p.roughness, p.metalness]).toEqual([0.2, 1]);
});
