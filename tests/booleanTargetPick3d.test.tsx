// @vitest-environment jsdom
/**
 * Stage 1 review fix (decision 6): a wall or extrusion that is a boolean
 * target is drawn by BooleanSolids3D from its cut body, and it selects in 3D
 * with the plan's rules like a plain one. Before the fix the cut body got no
 * `pick` and no `selected`, so a cut wall selected in the plan and was dead in
 * 3D. SolidMesh is replaced by a prop recorder: the test reads what the
 * component hands each target.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import {
  booleanTarget3d,
  createLoft,
  createOpenPathProfile,
  createPolygonProfile,
  createRevolve,
  createSweep,
  DEFAULT_MATERIAL_ID,
  createSolidOp,
  createStructuralMember,
  createWall,
  emptyModel,
  LEVEL_0_ID,
  makeId,
  pickCandidate3d,
  pickCandidatesAt,
  type Id,
  type PickCandidate,
  type SceneModel,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { useStore } from '@state/store';

const seen = new Map<string, { pick: PickCandidate | null | undefined; selected: boolean | undefined }>();
const colors = new Map<string, string | undefined>();

vi.mock('../src/render/scene3d/SolidMesh', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/render/scene3d/SolidMesh')>();
  return {
    ...real,
    SolidMesh: (p: { body: { geom: { uuid: string } }; color?: string; pick?: PickCandidate | null; selected?: boolean }) => {
      // One entry per target: keyed by the pick id, or the body when none.
      const key = (p.pick && 'id' in p.pick ? p.pick.id : null) ?? p.body.geom.uuid;
      seen.set(key, { pick: p.pick, selected: p.selected });
      colors.set(key, p.color);
      return null;
    },
  };
});

const { BooleanSolids3D } = await import('../src/render/scene3d/BooleanSolids3D');

const solid = (m: SceneModel, pts: Vec2[], height = 3000): Id => {
  const profileId = createPolygonProfile(m, pts, 'P');
  const id = makeId('extrusion');
  m.extrusions[id] = { id, name: 'S', type: 'extrudeRegion', outerProfileId: profileId, holeProfileIds: [], height };
  return id;
};

const build = () => {
  const m: SceneModel = emptyModel();
  const wall = createWall(
    m,
    [
      [0, 0],
      [5000, 0],
    ],
    'W',
  );
  // A small cutter through the middle of the wall.
  const wallCutter = solid(m, [
    [2000, -500],
    [2400, -500],
    [2400, 500],
    [2000, 500],
  ]);
  const slab = solid(m, [
    [0, 2000],
    [3000, 2000],
    [3000, 4000],
    [0, 4000],
  ]);
  const slabCutter = solid(m, [
    [1000, 2500],
    [1500, 2500],
    [1500, 3000],
    [1000, 3000],
  ]);
  // Cutters on a hidden layer: the cut stays, the ghost (a plain three mesh
  // react-dom cannot draw) is skipped.
  m.extrusions[wallCutter].layerId = 'cutters';
  m.extrusions[slabCutter].layerId = 'cutters';
  expect(createSolidOp(m, 'subtract', wall, [wallCutter])).toBeTruthy();
  expect(createSolidOp(m, 'subtract', slab, [slabCutter])).toBeTruthy();
  return { m, wall, slab };
};

afterEach(() => {
  cleanup();
  seen.clear();
  colors.clear();
});

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

/** A cut revolve, sweep and loft, each in its own material, cut by a hidden extrusion. */
const buildCurved = () => {
  const m: SceneModel = emptyModel();
  const base = m.materials[DEFAULT_MATERIAL_ID];
  const material = (id: string, color: string) => {
    m.materials[id] = { ...base, id, name: id, color };
    return id;
  };
  const revolve = createRevolve(m, [{ profileId: createPolygonProfile(m, rect(500, 0, 900, 1200), 'R') }], {
    materialId: material('mat-revolve', '#aa0000'),
  });
  const rail = createOpenPathProfile(m, [[0, 6000], [2000, 6000], [3000, 7500]], 'rail', LEVEL_0_ID);
  const sweep = createSweep(m, createPolygonProfile(m, rect(-100, -100, 100, 100), 'S'), rail);
  m.sweeps[sweep].materialId = material('mat-sweep', '#00aa00');
  const loft = createLoft(m, [createPolygonProfile(m, rect(8000, 0, 9000, 1000), 'L0'), createPolygonProfile(m, rect(8200, 200, 8700, 700), 'L1')]);
  m.lofts[loft].materialId = material('mat-loft', '#0000aa');
  for (const target of [revolve, sweep, loft]) {
    const cutter = solid(m, rect(0, 0, 100, 100));
    m.extrusions[cutter].layerId = 'cutters';
    expect(createSolidOp(m, 'subtract', target, [cutter])).toBeTruthy();
  }
  return { m, revolve, sweep, loft };
};

/** A cut column and a cut beam, each in its own material, cut by a hidden extrusion. */
const buildMembers = () => {
  const m: SceneModel = emptyModel();
  const base = m.materials[DEFAULT_MATERIAL_ID];
  m.materials['mat-column'] = { ...base, id: 'mat-column', name: 'mat-column', color: '#aa5500' };
  m.materials['mat-beam'] = { ...base, id: 'mat-beam', name: 'mat-beam', color: '#0055aa' };
  const column = createStructuralMember(m, { kind: 'column', position: [2000, 1000], materialId: 'mat-column' });
  const beam = createStructuralMember(m, { kind: 'beam', start: [0, 5000], end: [4000, 5000], materialId: 'mat-beam' });
  const colCutter = solid(m, rect(1800, 800, 2200, 1200), 1000);
  const beamCutter = solid(m, rect(1000, 4000, 1500, 6000), 5000);
  for (const [target, cutter] of [
    [column, colCutter],
    [beam, beamCutter],
  ]) {
    m.extrusions[cutter].layerId = 'cutters';
    expect(createSolidOp(m, 'subtract', target, [cutter])).toBeTruthy();
  }
  return { m, column, beam };
};

describe('boolean targets select in 3D (decision 6)', () => {
  it('a cut wall and a cut extrusion carry the plan kind', () => {
    const { m, wall, slab } = build();
    const top = { activeGroupId: null, activeTerrainId: null, focusMemberId: null, lockedLayerIds: {} };
    expect(pickCandidate3d(m, booleanTarget3d(m, wall)!, top)).toEqual({ kind: 'wall', id: wall });
    expect(pickCandidate3d(m, booleanTarget3d(m, slab)!, top)).toEqual({ kind: 'face', id: slab });
    // The plan reaches both, cut or not.
    const plan = (p: Vec2) => pickCandidatesAt(m, p, 10, null).map((r) => r.candidate);
    expect(plan([1000, 0])).toContainEqual({ kind: 'wall', id: wall });
    expect(plan([500, 3500])).toContainEqual({ kind: 'face', id: slab });
  });

  it('BooleanSolids3D hands each target its pick and the selection highlight', () => {
    const { m, wall, slab } = build();
    useStore.setState({ model: m, selectedWallId: wall, selectedExtrusionId: null, multiSelection: [], hiddenLayerIds: { cutters: true } });
    render(<BooleanSolids3D />);
    expect(seen.get(wall)).toEqual({ pick: { kind: 'wall', id: wall }, selected: true });
    expect(seen.get(slab)).toEqual({ pick: { kind: 'face', id: slab }, selected: false });
    cleanup();
    seen.clear();

    useStore.setState({ selectedWallId: null, multiSelection: [{ kind: 'extrusion', id: slab }] });
    render(<BooleanSolids3D />);
    expect(seen.get(wall)?.selected).toBe(false);
    expect(seen.get(slab)?.selected).toBe(true);
    cleanup();
    seen.clear();

    // Inside an open group a cut wall selects nothing, as in the plan.
    useStore.setState({ activeGroupId: 'some-group', multiSelection: [] });
    render(<BooleanSolids3D />);
    expect([...seen.values()].every((v) => v.pick === null)).toBe(true);
    useStore.setState({ activeGroupId: null });
  });

  it('a cut revolve, sweep and loft keep their material, pick and selection', () => {
    const { m, revolve, sweep, loft } = buildCurved();
    const top = { activeGroupId: null, activeTerrainId: null, focusMemberId: null, lockedLayerIds: {} };
    expect(pickCandidate3d(m, booleanTarget3d(m, revolve)!, top)).toEqual({ kind: 'revolve', id: revolve });
    expect(pickCandidate3d(m, booleanTarget3d(m, sweep)!, top)).toEqual({ kind: 'sweep', id: sweep });
    expect(pickCandidate3d(m, booleanTarget3d(m, loft)!, top)).toEqual({ kind: 'loft', id: loft });

    useStore.setState({
      model: m,
      selectedWallId: null,
      selectedExtrusionId: null,
      selectedRevolveId: null,
      selectedSweepId: sweep,
      selectedLoftId: null,
      multiSelection: [{ kind: 'revolve', id: revolve }],
      hiddenLayerIds: { cutters: true },
    });
    render(<BooleanSolids3D />);
    expect(seen.get(revolve)).toEqual({ pick: { kind: 'revolve', id: revolve }, selected: true });
    expect(seen.get(sweep)).toEqual({ pick: { kind: 'sweep', id: sweep }, selected: true });
    expect(seen.get(loft)).toEqual({ pick: { kind: 'loft', id: loft }, selected: false });
    expect(colors.get(revolve)).toBe('#aa0000');
    expect(colors.get(sweep)).toBe('#00aa00');
    expect(colors.get(loft)).toBe('#0000aa');
    useStore.setState({ selectedSweepId: null, multiSelection: [] });
  });

  it('a cut column and a cut beam keep their material, pick and selection', () => {
    const { m, column, beam } = buildMembers();
    const top = { activeGroupId: null, activeTerrainId: null, focusMemberId: null, lockedLayerIds: {} };
    expect(booleanTarget3d(m, column)).toEqual({ kind: 'structural', id: column });
    expect(pickCandidate3d(m, booleanTarget3d(m, column)!, top)).toEqual({ kind: 'structural', id: column });
    expect(pickCandidate3d(m, booleanTarget3d(m, beam)!, top)).toEqual({ kind: 'structural', id: beam });

    useStore.setState({
      model: m,
      selectedWallId: null,
      selectedExtrusionId: null,
      selectedRevolveId: null,
      selectedSweepId: null,
      selectedLoftId: null,
      selectedStructuralId: column,
      multiSelection: [],
      hiddenLayerIds: { cutters: true },
    });
    render(<BooleanSolids3D />);
    expect(seen.get(column)).toEqual({ pick: { kind: 'structural', id: column }, selected: true });
    expect(seen.get(beam)).toEqual({ pick: { kind: 'structural', id: beam }, selected: false });
    expect(colors.get(column)).toBe('#aa5500');
    expect(colors.get(beam)).toBe('#0055aa');
    cleanup();
    seen.clear();

    // A Shift-built selection highlights a cut member too.
    useStore.setState({ selectedStructuralId: null, multiSelection: [{ kind: 'structural', id: beam }] });
    render(<BooleanSolids3D />);
    expect(seen.get(column)?.selected).toBe(false);
    expect(seen.get(beam)?.selected).toBe(true);
    useStore.setState({ multiSelection: [] });
  });

  it('a column that cuts a slab draws as the cutter ghost, never as a solid', () => {
    const m: SceneModel = emptyModel();
    const slab = solid(m, rect(0, 0, 4000, 2000), 200);
    const column = createStructuralMember(m, { kind: 'column', position: [2000, 1000], layerId: 'cutters' });
    expect(createSolidOp(m, 'subtract', slab, [column])).toBeTruthy();
    useStore.setState({ model: m, selectedStructuralId: column, multiSelection: [], hiddenLayerIds: {} });
    // react-dom warns about the three.js tags of the ghost; the test reads the DOM.
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = render(<BooleanSolids3D />);
    quiet.mockRestore();
    expect(seen.get(slab)).toEqual({ pick: { kind: 'face', id: slab }, selected: false });
    expect(seen.has(column)).toBe(false);
    expect(seen.size).toBe(1);
    expect(container.querySelectorAll('mesh')).toHaveLength(1);

    // Its layer hidden: no ghost at all, the slab keeps the hole.
    cleanup();
    seen.clear();
    useStore.setState({ hiddenLayerIds: { cutters: true } });
    const again = render(<BooleanSolids3D />);
    expect(again.container.querySelectorAll('mesh')).toHaveLength(0);
    expect(seen.has(slab)).toBe(true);
    useStore.setState({ selectedStructuralId: null });
  });
});
