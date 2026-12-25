// @vitest-environment jsdom
/**
 * Stage 1 on the palette renderer (merge of lane B): an opening's 3D pick is
 * read from the store at click time, so a change of editing context (member
 * focus, an open group, a lock) re-renders no opening. Before the merge fix
 * every OpeningObject3D re-rendered on such a change (on large, entering and
 * leaving member focus took about 150 ms instead of about 35 ms).
 * SolidMesh is replaced by a prop recorder.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { createGroup, createOpening, createPolygonProfile, createWall, emptyModel, makeId, type PickCandidate, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import { buildOpeningTypeFixture, type OpeningTypeFixture } from './helpers/openingTypeFixture';

type PickProp = PickCandidate | null | (() => PickCandidate | null) | undefined;
const seen: PickProp[] = [];

vi.mock('../src/render/scene3d/SolidMesh', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/render/scene3d/SolidMesh')>();
  return {
    ...real,
    SolidMesh: (p: { pick?: PickProp }) => {
      seen.push(p.pick);
      return null;
    },
  };
});

// The opening lines draw a fat line, which needs a canvas.
vi.mock('@react-three/drei', () => ({ Line: () => null }));

const { OpeningObjects3D } = await import('../src/render/scene3d/OpeningObjects3D');

let fx: OpeningTypeFixture;
beforeAll(() => {
  fx = buildOpeningTypeFixture();
});

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  seen.length = 0;
  useStore.setState(INITIAL_STATE, true);
});

const build = () => {
  const m: SceneModel = emptyModel();
  const wall = createWall(m, [[0, 0], [6000, 0]], 'A', { thickness: 110 });
  m.walls[wall].height = 2700;
  const door = createOpening(m, { wallId: wall, segIndex: 0, distance: 1200, width: 920, kind: 'door', headHeight: 2040 })!;
  m.openings![door].typeId = fx.type.id;
  m.openingTypes = { [fx.type.id]: fx.type };
  const profile = createPolygonProfile(m, [[3000, 1000], [4000, 1000], [4000, 2000], [3000, 2000]], 'P');
  const member = makeId('extrusion');
  m.extrusions[member] = { id: member, name: 'S', type: 'extrudeRegion', outerProfileId: profile, holeProfileIds: [], height: 1000 };
  const group = createGroup(m, [member], 'G');
  return { m, wall, door, group };
};

const resolveAll = (): (PickCandidate | null)[] => seen.map((p) => (typeof p === 'function' ? p() : (p ?? null)));

describe('opening picks (decision 6) follow the context at click time', () => {
  it('selects the opening at top level, nothing in an open group or on a locked layer, without re-rendering', async () => {
    const { m, wall, door, group } = build();
    useStore.setState({ model: m, activeGroupId: null, multiSelection: [], hiddenLayerIds: {} });
    render(<OpeningObjects3D />);
    expect(seen.length).toBeGreaterThan(0);
    const drawn = seen.length;
    expect(seen.every((p) => typeof p === 'function')).toBe(true);
    expect(resolveAll().every((c) => c && c.kind === 'opening' && c.id === door)).toBe(true);

    // An open group: no opening selects, and no opening re-rendered.
    await act(async () => useStore.setState({ activeGroupId: group }));
    expect(seen.length).toBe(drawn);
    expect(resolveAll().every((c) => c === null)).toBe(true);

    // Back at top level, then the wall's layer locked.
    await act(async () => useStore.setState({ activeGroupId: null }));
    expect(resolveAll().every((c) => c?.kind === 'opening')).toBe(true);
    const locked: SceneModel = { ...useStore.getState().model, walls: { ...useStore.getState().model.walls } };
    locked.walls[wall] = { ...locked.walls[wall], layerId: 'L1' };
    locked.layers = { ...locked.layers, L1: { id: 'L1', name: 'L1', visible: true, locked: true } as never };
    useStore.setState({ model: locked });
    expect(resolveAll().every((c) => c === null)).toBe(true);
  });
});
