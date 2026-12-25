// @vitest-environment jsdom
/**
 * Component-level smoke + wiring tests for `ContextPalette` — the first UI-layer
 * tests in the repo. This is the safety net for the planned decomposition of
 * `src/ui/ContextPalette.tsx` into per-kind files under `src/ui/palette/`: every
 * `PaletteTarget` kind gets a smoke test (renders without throwing, shows a real
 * button/label read from the source), plus a handful of deeper tests that click a
 * button and assert the store actually changed — the wiring a botched extraction
 * would most likely break.
 *
 * Uses the REAL Zustand store (`useStore`), seeded via `useStore.setState` before
 * each render, and reset via the store's own initial snapshot afterward.
 */
import './indexedDBStub'; // must load before @state/store (see file docblock)
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';

import { ContextPalette } from '@ui/ContextPalette';
import { useStore } from '@state/store';
import type { PaletteTarget } from '@state/store';
import {
  sampleModel,
  createWall,
  createFilledRegion,
  createGroup,
  createOpenPathProfile,
  createPolygonProfile,
  DEFAULT_MATERIAL_ID,
  type SceneModel,
} from '@core/index';

// Captured once, before any test mutates the store — used to fully restore the
// store's initial shape between tests (every slice's default field, not just
// `model`/`palette`).
const INITIAL_STATE = useStore.getState();

/** Open the palette on `target` at a fixed screen position. */
const openPalette = (target: PaletteTarget) => {
  useStore.setState({ palette: { target, x: 100, y: 100 } });
};

/**
 * Build one model containing at least one instance of every PaletteTarget kind,
 * plus the ids needed to target each one.
 */
const buildFixture = () => {
  const model: SceneModel = sampleModel();
  // sampleModel() gives us (all in world coords, resolved):
  //  - edge_outer_01..04: plain (non-dependent) edges of the outer profile
  //  - edge_inner_01..04: dependent edges (driven by link_0N)
  //  - link_01..04: parallelOffset links
  //  - extrusion_001: a solid (the 'face' target)

  // openPath: a standalone polyline.
  const openPathId = createOpenPathProfile(model, [[2000, 7000], [3000, 7000], [3000, 8000]], 'Polyline');

  // filledRegion.
  const filledRegionId = createFilledRegion(
    model,
    [[9000, 0], [10000, 0], [10000, 1000], [9000, 1000]],
    'Region A',
    { id: 'fr1' },
  );

  // A second, standalone extrusion + group so 'group' has a real member.
  const groupProfile = createPolygonProfile(
    model,
    [[9000, 2000], [9800, 2000], [9800, 2800]],
    'GroupedSolid',
  );
  const groupedExtrusionId = 'ex_grouped';
  model.extrusions[groupedExtrusionId] = {
    id: groupedExtrusionId,
    name: 'Grouped Solid',
    type: 'extrudeRegion',
    outerProfileId: groupProfile,
    holeProfileIds: [],
    height: 3000,
  };
  const groupId = createGroup(model, [groupedExtrusionId], 'MyGroup', 'group1');

  // wall: 2 segments (3 baseline points) → also gives us a wallSegment + wallVertex.
  const wallId = createWall(model, [[0, -1000], [2000, -1000], [2000, -3000]], 'Wall 1', {
    wallId: 'wall1',
  });

  // terrain: plain object (no factory), one boundary + contour + spot + region.
  model.terrains['terrain1'] = {
    id: 'terrain1',
    name: 'Terrain 1',
    boundary: [
      [-5000, -5000, 0],
      [-1000, -5000, 0],
      [-1000, -1000, 0],
      [-5000, -1000, 0],
    ],
    points: { p0: { id: 'p0', position: [-3000, -3000, 0] } },
    contours: { c0: { id: 'c0', points: [[-4500, -4500, 500], [-1500, -4500, 500]] } },
    regions: {
      r0: {
        id: 'r0',
        outline: [[-4000, -4000], [-2000, -4000], [-2000, -2000], [-4000, -2000]],
        materialId: DEFAULT_MATERIAL_ID,
      },
    },
  };

  return {
    model,
    edgeId: 'edge_outer_01', // non-dependent
    dependentEdgeId: 'edge_inner_01',
    linkId: 'link_01',
    extrusionId: 'extrusion_001',
    openPathId,
    filledRegionId,
    groupId,
    wallId,
    terrainId: 'terrain1',
    vertexPoint: [0, 0] as [number, number],
  };
};

let fixture: ReturnType<typeof buildFixture>;

beforeEach(() => {
  fixture = buildFixture();
  useStore.setState({ model: fixture.model });
});

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('ContextPalette — smoke test per PaletteTarget kind', () => {
  it('selection', () => {
    useStore.setState({ selectedEdgeIds: [fixture.edgeId] });
    openPalette({ kind: 'selection' });
    expect(() => render(<ContextPalette />)).not.toThrow();
    expect(screen.getByText(/object.*selected/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
  });

  it('edge', () => {
    openPalette({ kind: 'edge', id: fixture.edgeId });
    render(<ContextPalette />);
    expect(screen.getByRole('button', { name: 'Delete edge' })).toBeInTheDocument();
  });

  it('edge (dependent)', () => {
    openPalette({ kind: 'edge', id: fixture.dependentEdgeId });
    render(<ContextPalette />);
    expect(screen.getByRole('button', { name: 'Break link' })).toBeInTheDocument();
    // A driven edge can still be a link/glue BASE (dev-note bug 2026-07-12): the
    // link/glue arming buttons render, while its own direct manipulators do not.
    expect(screen.getByRole('button', { name: 'Link to edge (parallel)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Glue to edge' })).toBeInTheDocument();
    expect(screen.queryByText('Move')).not.toBeInTheDocument();
    expect(screen.queryByText('Delete edge')).not.toBeInTheDocument();
  });

  it('openPath', () => {
    openPalette({ kind: 'openPath', id: fixture.openPathId });
    render(<ContextPalette />);
    expect(screen.getByRole('button', { name: 'Delete polyline' })).toBeInTheDocument();
  });

  it('vertex', () => {
    openPalette({ kind: 'vertex', point: fixture.vertexPoint });
    render(<ContextPalette />);
    expect(screen.getByRole('button', { name: 'Glue to vertex' })).toBeInTheDocument();
  });

  it('opening (v66) — renders and flips the hinge through the store', async () => {
    const user = userEvent.setup();
    const openingId = useStore
      .getState()
      .addOpening({ wallId: fixture.wallId, segIndex: 0, distance: 200, width: 900, kind: 'door' });
    expect(openingId).not.toBeNull();
    openPalette({ kind: 'opening', id: openingId! });
    render(<ContextPalette />);
    expect(screen.getByText('Door')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Flip hinge' }));
    expect(useStore.getState().model.openings![openingId!].flipHinge).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Delete door' }));
    expect(useStore.getState().model.openings![openingId!]).toBeUndefined();
  });

  it('group', () => {
    openPalette({ kind: 'group', id: fixture.groupId });
    render(<ContextPalette />);
    expect(screen.getByRole('button', { name: 'Ungroup' })).toBeInTheDocument();
  });

  it('face', () => {
    openPalette({ kind: 'face', id: fixture.extrusionId });
    render(<ContextPalette />);
    expect(screen.getByRole('button', { name: 'Delete solid' })).toBeInTheDocument();
  });

  it('filledRegion', () => {
    openPalette({ kind: 'filledRegion', id: fixture.filledRegionId });
    render(<ContextPalette />);
    expect(screen.getByRole('button', { name: 'Delete region' })).toBeInTheDocument();
  });

  it('wall', () => {
    openPalette({ kind: 'wall', id: fixture.wallId });
    render(<ContextPalette />);
    expect(screen.getByRole('button', { name: 'Delete wall' })).toBeInTheDocument();
  });

  it('wallSegment', () => {
    openPalette({ kind: 'wallSegment', wallId: fixture.wallId, segIndex: 0 });
    render(<ContextPalette />);
    expect(screen.getByRole('button', { name: 'Insert node' })).toBeInTheDocument();
  });

  it('wallVertex', () => {
    openPalette({ kind: 'wallVertex', wallId: fixture.wallId, index: 0 });
    render(<ContextPalette />);
    expect(screen.getByRole('button', { name: 'Delete node' })).toBeInTheDocument();
  });

  it('terrain', () => {
    openPalette({ kind: 'terrain', id: fixture.terrainId });
    render(<ContextPalette />);
    expect(screen.getByRole('button', { name: 'Delete terrain' })).toBeInTheDocument();
  });

  it('boundaryPoint', () => {
    openPalette({ kind: 'boundaryPoint', terrainId: fixture.terrainId, index: 0 });
    render(<ContextPalette />);
    expect(screen.getByText('Boundary point')).toBeInTheDocument();
  });

  it('boundaryEdge', () => {
    openPalette({ kind: 'boundaryEdge', terrainId: fixture.terrainId, index: 0 });
    render(<ContextPalette />);
    expect(screen.getByRole('button', { name: 'Push/pull' })).toBeInTheDocument();
  });

  it('contour', () => {
    openPalette({ kind: 'contour', terrainId: fixture.terrainId, id: 'c0' });
    render(<ContextPalette />);
    expect(screen.getByRole('button', { name: 'Delete contour' })).toBeInTheDocument();
  });

  it('contourVertex', () => {
    openPalette({ kind: 'contourVertex', terrainId: fixture.terrainId, contourId: 'c0', index: 0 });
    render(<ContextPalette />);
    expect(screen.getByRole('button', { name: 'Delete vertex' })).toBeInTheDocument();
  });

  it('spot', () => {
    openPalette({ kind: 'spot', terrainId: fixture.terrainId, id: 'p0' });
    render(<ContextPalette />);
    expect(screen.getByRole('button', { name: 'Delete point' })).toBeInTheDocument();
  });

  it('region', () => {
    openPalette({ kind: 'region', terrainId: fixture.terrainId, id: 'r0' });
    render(<ContextPalette />);
    expect(screen.getByRole('button', { name: 'Delete region' })).toBeInTheDocument();
  });

  it('link', () => {
    openPalette({ kind: 'link', id: fixture.linkId });
    render(<ContextPalette />);
    expect(screen.getByRole('button', { name: 'Break link' })).toBeInTheDocument();
  });
});

describe('ContextPalette — wiring: click an action, observe the store', () => {
  it('Delete edge removes the edge from model.edges', async () => {
    const user = userEvent.setup();
    openPalette({ kind: 'edge', id: fixture.edgeId });
    render(<ContextPalette />);
    expect(useStore.getState().model.edges[fixture.edgeId]).toBeDefined();

    await user.click(screen.getByRole('button', { name: 'Delete edge' }));

    expect(useStore.getState().model.edges[fixture.edgeId]).toBeUndefined();
  });

  it('Ungroup removes the group instance from model.groups', async () => {
    const user = userEvent.setup();
    openPalette({ kind: 'group', id: fixture.groupId });
    render(<ContextPalette />);
    expect(useStore.getState().model.groups[fixture.groupId]).toBeDefined();

    await user.click(screen.getByRole('button', { name: 'Ungroup' }));

    expect(useStore.getState().model.groups[fixture.groupId]).toBeUndefined();
  });

  it('Delete wall removes the wall from model.walls', async () => {
    const user = userEvent.setup();
    openPalette({ kind: 'wall', id: fixture.wallId });
    render(<ContextPalette />);
    expect(useStore.getState().model.walls[fixture.wallId]).toBeDefined();

    await user.click(screen.getByRole('button', { name: 'Delete wall' }));

    expect(useStore.getState().model.walls[fixture.wallId]).toBeUndefined();
  });

  it('Move on an edge starts a move command targeting that edge', async () => {
    const user = userEvent.setup();
    openPalette({ kind: 'edge', id: fixture.edgeId });
    render(<ContextPalette />);
    expect(useStore.getState().move).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Move' }));

    const move = useStore.getState().move;
    expect(move).not.toBeNull();
    expect(move?.target).toEqual({ kind: 'edge', edgeId: fixture.edgeId });
  });

  it('Delete region (filled region) removes it from model.filledRegions', async () => {
    const user = userEvent.setup();
    // FilledRegionActions' "Delete region" calls the generic deleteSelection(),
    // which acts on selectedFilledRegionId — mirrors how a real click-to-select
    // populates it (state/store.ts's palette.target.kind === 'filledRegion' branch).
    useStore.setState({ selectedFilledRegionId: fixture.filledRegionId });
    openPalette({ kind: 'filledRegion', id: fixture.filledRegionId });
    render(<ContextPalette />);
    expect(useStore.getState().model.filledRegions[fixture.filledRegionId]).toBeDefined();

    await user.click(screen.getByRole('button', { name: 'Delete region' }));

    expect(useStore.getState().model.filledRegions[fixture.filledRegionId]).toBeUndefined();
  });

  it('Delete point removes a terrain spot height from the terrain', async () => {
    const user = userEvent.setup();
    openPalette({ kind: 'spot', terrainId: fixture.terrainId, id: 'p0' });
    render(<ContextPalette />);
    expect(useStore.getState().model.terrains[fixture.terrainId].points['p0']).toBeDefined();

    await user.click(screen.getByRole('button', { name: 'Delete point' }));

    expect(useStore.getState().model.terrains[fixture.terrainId].points['p0']).toBeUndefined();
  });
});

describe('Wall palette: verbs only (design round 3, option 4)', () => {
  it('shows no value fields, and + / ++ start a copy / multi move', async () => {
    const user = userEvent.setup();
    useStore.getState().selectWall(fixture.wallId);
    openPalette({ kind: 'wall', id: fixture.wallId });
    render(<ContextPalette />);
    expect(screen.queryByText('Thickness')).toBeNull();
    expect(screen.queryByText('Justification')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Move copies' }));
    const move = useStore.getState().move;
    expect(move).not.toBeNull();
    expect(move?.copy).toBe(true);
  });

  it('the solid-op dropdown lists the five operations and arms one', async () => {
    const user = userEvent.setup();
    openPalette({ kind: 'wall', id: fixture.wallId });
    render(<ContextPalette />);
    await user.click(screen.getByRole('button', { name: 'Solid operations' }));
    expect(screen.getAllByRole('menuitem')).toHaveLength(5);
    await user.click(screen.getByRole('menuitem', { name: 'Union' }));
    expect(useStore.getState().solidOpDraft).not.toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Link starts the two-way glue from this wall', async () => {
    const user = userEvent.setup();
    openPalette({ kind: 'wall', id: fixture.wallId });
    render(<ContextPalette />);
    await user.click(screen.getByRole('button', { name: 'Link' }));
    expect(useStore.getState().glueSource).not.toBeNull();
  });
});
