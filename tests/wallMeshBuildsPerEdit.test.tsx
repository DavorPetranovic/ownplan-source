// @vitest-environment jsdom
/**
 * Review 2026-11-21 item 38: with a 3D view open, every edit rebuilt every
 * wall body five times. This mounts the layers of the 3D pane that read wall
 * bodies (Walls3D and BooleanSolids3D, SolidMesh replaced by a stub) on the
 * medium stress model, edits one plain wall's height through the store, and
 * counts the wall bodies built (`wallMeshBuildCount`, every route).
 *
 * Without solid ops an edit rebuilds only the walls whose inputs changed (the
 * edited wall and the neighbours whose junction layers follow its height).
 * With walls cut by solid ops, the boolean chain read each operand body
 * through `buildWallMesh` three times per commit (two seam passes and the
 * boolean layer), so every cut wall was rebuilt three times per edit,
 * whatever the edit touched. The chain now reads a store model's operands from
 * the shared 3D body cache, so a changed cut wall is built once, not once per
 * cache (review 2026-11-28).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { act, cleanup, render } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Module from 'manifold-3d';
import {
  buildWallMesh,
  createPolygonProfile,
  createSolidOp,
  makeId,
  setBooleanEngine,
  solidOperandMesh,
  type Id,
  type SceneModel,
} from '@core/index';
import { wallMeshBuildCount } from '@core/wall/mesh';
import { sameSignature, wallSignature } from '@core/mesh/elementMeshCache';
import { sharedElementMeshes } from '@core/mesh/sharedElementMeshes';
import { meshBoolean3D } from '../src/core/blocks/mesh-boolean-3d';
import { useStore } from '@state/store';
import { generateStressProject } from '@state/stress/catalog';

const three = { invalidate: () => {} };
vi.mock('@react-three/fiber', () => ({
  useFrame: () => {},
  flushSync: <R,>(fn: () => R): R => fn(),
  useThree: <T,>(sel: (s: typeof three) => T): T => sel(three),
}));
vi.mock('../src/render/scene3d/SolidMesh', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/render/scene3d/SolidMesh')>()),
  SolidMesh: () => null,
}));
const { Walls3D } = await import('../src/render/scene3d/Walls3D');
const { BooleanSolids3D } = await import('../src/render/scene3d/BooleanSolids3D');

const INITIAL_STATE = useStore.getState();
const engineBefore = meshBoolean3D.current();
beforeAll(async () => {
  const wasm = await Module();
  wasm.setup();
  setBooleanEngine(wasm);
});
afterAll(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  if (engineBefore) meshBoolean3D.install(engineBefore);
});

/** Medium, plus `cuts` walls each cut by a small box on a hidden layer (no ghost to draw). */
const fixture = (cuts: number): { m: SceneModel; cut: Id[] } => {
  const m = generateStressProject('medium', 1);
  const cut: Id[] = [];
  for (const w of Object.values(m.walls).slice(0, cuts)) {
    const [a] = w.baseline;
    const profileId = createPolygonProfile(
      m,
      [
        [a[0] - 100, a[1] - 100],
        [a[0] + 100, a[1] - 100],
        [a[0] + 100, a[1] + 100],
        [a[0] - 100, a[1] + 100],
      ],
      'C',
    );
    const id = makeId('extrusion');
    m.extrusions[id] = { id, name: 'C', type: 'extrudeRegion', outerProfileId: profileId, holeProfileIds: [], height: 1000, layerId: 'cutters' };
    expect(createSolidOp(m, 'subtract', w.id, [id])).toBeTruthy();
    cut.push(w.id);
  }
  return { m, cut };
};

/** Wall bodies built for one height edit of a plain wall, with the 3D layers mounted. */
const buildsPerEdit = (cuts: number) => {
  const { m, cut } = fixture(cuts);
  act(() => useStore.setState({ model: m, hiddenLayerIds: { cutters: true } } as never));
  render(
    <>
      <Walls3D />
      <BooleanSolids3D />
    </>,
  );
  const wallId = Object.keys(m.walls).find((id) => !cut.includes(id) && !m.walls[id].topRoofId)!;
  const start = wallMeshBuildCount();
  act(() => useStore.getState().setWallHeight(wallId, 2777));
  expect(useStore.getState().model.walls[wallId].height).toBe(2777);
  const n = wallMeshBuildCount() - start;
  cleanup();
  return { n, walls: Object.keys(m.walls).length };
};

describe('wall bodies built per edit with the 3D layers mounted (review item 38)', () => {
  it('no solid op: the edited wall and its junction neighbours, once each', () => {
    const { n, walls } = buildsPerEdit(0);
    expect(walls).toBe(40);
    // wall_se and the five walls whose junction layers follow its height.
    expect(n).toBe(6);
  });

  it('cut walls the edit does not touch are not rebuilt', () => {
    // The edited wall only (it has no taller or shorter neighbour here); before
    // the fix, plus 3 builds of each of the 5 cut walls (16).
    expect(buildsPerEdit(5).n).toBe(1);
  });

  it('an edit of a cut wall builds each changed wall once (3D cache and boolean chain share it)', () => {
    const { m, cut } = fixture(5);
    act(() => useStore.setState({ model: m, hiddenLayerIds: { cutters: true } } as never));
    render(
      <>
        <Walls3D />
        <BooleanSolids3D />
      </>,
    );
    const before = useStore.getState().model;
    const sigs = new Map(Object.keys(before.walls).map((id) => [id, wallSignature(before, id)?.sig]));
    const start = wallMeshBuildCount();
    act(() => useStore.getState().setWallHeight(cut[0], 2777));
    const after = useStore.getState().model;
    expect(after.walls[cut[0]].height).toBe(2777);
    const n = wallMeshBuildCount() - start;
    cleanup();
    const changed = Object.keys(after.walls).filter((id) => {
      const s = wallSignature(after, id)?.sig;
      const b = sigs.get(id);
      return !s || !b || !sameSignature(b, s);
    });
    expect(changed).toContain(cut[0]);
    expect(changed.filter((id) => cut.includes(id)).length).toBeGreaterThan(1);
    expect(n).toBe(changed.length);
  });

  it('solidOperandMesh on a store model shares the 3D bodies; buildWallMesh stays uncached', () => {
    const { m, cut } = fixture(1);
    act(() => useStore.setState({ model: m } as never));
    const sealed = useStore.getState().model;
    const id = cut[0];
    const cutter = Object.keys(sealed.extrusions).find((k) => sealed.extrusions[k].layerId === 'cutters')!;
    const other = Object.keys(sealed.walls).find((k) => k !== id && !sealed.walls[k].topRoofId)!;
    const body = solidOperandMesh(sealed, id);
    const cutterBody = solidOperandMesh(sealed, cutter);
    expect(body).toBeTruthy();
    expect(cutterBody).toBeTruthy();
    const start = wallMeshBuildCount();
    // The same objects the 3D layers draw.
    expect(sharedElementMeshes.wallMesh(sealed, id)).toBe(body);
    expect(sharedElementMeshes.extrusionMesh(sealed, cutter)).toBe(cutterBody);
    // A commit that leaves the operands alone keeps their bodies.
    act(() => useStore.getState().renameWall(other, 'Renamed'));
    const next = useStore.getState().model;
    expect(next.walls[other].name).toBe('Renamed');
    expect(solidOperandMesh(next, id)).toBe(body);
    expect(solidOperandMesh(next, cutter)).toBe(cutterBody);
    expect(wallMeshBuildCount() - start).toBe(0);
    // An unsealed model, and buildWallMesh itself, build afresh.
    const loose = structuredClone(next);
    expect(solidOperandMesh(loose, id)).not.toBe(body);
    expect(buildWallMesh(next, id)).not.toBe(body);
    expect(wallMeshBuildCount() - start).toBe(2);
  });
});
