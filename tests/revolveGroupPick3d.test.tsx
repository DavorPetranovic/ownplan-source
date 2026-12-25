// @vitest-environment jsdom
/**
 * Stage 1 review fix (decision 6): a revolve member of a group shows the
 * group's selection in 3D and picks as that group, like the group's extrusion
 * members (Extrusions3D). Before the fix Revolves3D highlighted only
 * `selectedRevolveId` and gave no `pick`, so a group mixing extrusions and
 * revolves highlighted partly and a click on its revolve selected nothing,
 * while the plan selects the group from that revolve's footprint.
 * SolidMesh is replaced by a prop recorder.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { createGroup, createPolygonProfile, createRevolve, emptyModel, makeId, type PickCandidate, type SceneModel } from '@core/index';
import { useStore } from '@state/store';

const seen: { pick: PickCandidate | null | undefined; selected: boolean | undefined }[] = [];

vi.mock('../src/render/scene3d/SolidMesh', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/render/scene3d/SolidMesh')>();
  return {
    ...real,
    SolidMesh: (p: { pick?: PickCandidate | null; selected?: boolean }) => {
      seen.push({ pick: p.pick, selected: p.selected });
      return null;
    },
  };
});

const { Revolves3D } = await import('../src/render/scene3d/Revolves3D');

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  seen.length = 0;
  useStore.setState(INITIAL_STATE, true);
});

const build = () => {
  const m: SceneModel = emptyModel();
  const boxProfile = createPolygonProfile(
    m,
    [
      [3000, 3000],
      [4000, 3000],
      [4000, 4000],
      [3000, 4000],
    ],
    'B',
  );
  const box = makeId('extrusion');
  m.extrusions[box] = { id: box, name: 'B', type: 'extrudeRegion', outerProfileId: boxProfile, holeProfileIds: [], height: 1000 };
  const sec = createPolygonProfile(
    m,
    [
      [600, 600],
      [800, 600],
      [800, 800],
      [600, 800],
    ],
    'sec',
  );
  const rev = createRevolve(m, [{ profileId: sec }], { axisOrigin: [500, 500], axisDir: [0, 1], upright: true });
  const group = createGroup(m, [box, rev], 'G');
  return { m, rev, group };
};

const renderOnce = () => {
  seen.length = 0;
  render(<Revolves3D />);
  const out = [...seen];
  cleanup();
  return out;
};

describe('grouped revolves select in 3D (decision 6)', () => {
  it('a revolve member carries its group pick and the group highlight', () => {
    const { m, group } = build();
    useStore.setState({ model: m, selectedGroupId: null, selectedRevolveId: null, multiSelection: [], hiddenLayerIds: {} });
    let drawn = renderOnce();
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.every((d) => d.selected === false)).toBe(true);
    expect(drawn.every((d) => JSON.stringify(d.pick) === JSON.stringify({ kind: 'group', id: group }))).toBe(true);

    useStore.setState({ selectedGroupId: group });
    drawn = renderOnce();
    expect(drawn.every((d) => d.selected === true)).toBe(true);

    useStore.setState({ selectedGroupId: null, multiSelection: [{ kind: 'group', id: group }] });
    drawn = renderOnce();
    expect(drawn.every((d) => d.selected === true)).toBe(true);

    // Inside the open group the member selects nothing (no 3D revolve rule yet).
    useStore.setState({ multiSelection: [], activeGroupId: group });
    drawn = renderOnce();
    expect(drawn.every((d) => d.pick === null)).toBe(true);
  });

  it('an ungrouped revolve keeps its own selection and picks as itself', () => {
    const m: SceneModel = emptyModel();
    const sec = createPolygonProfile(
      m,
      [
        [600, 600],
        [800, 600],
        [800, 800],
      ],
      'sec',
    );
    const rev = createRevolve(m, [{ profileId: sec }]);
    useStore.setState({ model: m, selectedRevolveId: rev, selectedGroupId: null, multiSelection: [], hiddenLayerIds: {} });
    const drawn = renderOnce();
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.every((d) => d.selected === true && JSON.stringify(d.pick) === JSON.stringify({ kind: 'revolve', id: rev }))).toBe(true);
    // A Shift-built selection highlights it too.
    useStore.setState({ selectedRevolveId: null, multiSelection: [{ kind: 'revolve', id: rev }] });
    expect(renderOnce().every((d) => d.selected === true)).toBe(true);
  });
});
