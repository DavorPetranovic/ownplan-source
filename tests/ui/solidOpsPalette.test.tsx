// @vitest-environment jsdom
/**
 * Revolves, sweeps and lofts are Solid-op operands (isSolidOperand), so their
 * palettes offer the shared Solid operations pill exactly as a slab's does
 * (FaceActions): picking an operation arms `solidOpDraft` on that solid, and an
 * existing op on it is listed below the verbs. Beams and columns
 * (StructuralActions) offer the same pill and list.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import { renderPalette } from '@ui/selection/palettes';
import {
  createLoft,
  createOpenPathProfile,
  createPolygonProfile,
  createRevolve,
  createSolidOp,
  createStructuralMember,
  createSweep,
  emptyModel,
  LEVEL_0_ID,
  type SceneModel,
} from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

const rect = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

const fixture = () => {
  const m = emptyModel();
  const rp = createPolygonProfile(m, rect(500, 0, 900, 1200), 'revolve section');
  const revolveId = createRevolve(m, [{ profileId: rp }], { name: 'Revolve' });
  const section = createPolygonProfile(m, rect(-100, -100, 100, 100), 'sweep section');
  const rail = createOpenPathProfile(m, [[0, 6000], [2000, 6000], [3000, 7500]], 'rail', LEVEL_0_ID);
  const sweepId = createSweep(m, section, rail, { name: 'Sweep' });
  const l0 = createPolygonProfile(m, rect(8000, 0, 9000, 1000), 'loft base');
  const l1 = createPolygonProfile(m, rect(8200, 200, 8700, 700), 'loft top');
  const loftId = createLoft(m, [l0, l1], { name: 'Loft' });
  return { m, revolveId, sweepId, loftId };
};

const show = (m: SceneModel) => {
  useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
};
const renderOpen = () => render(<>{renderPalette(s().palette!)}</>);

/** Open the Solid operations menu and arm Subtract; the draft targets `id`. */
const armSubtract = (id: string) => {
  fireEvent.click(screen.getByRole('button', { name: 'Solid operations' }));
  expect(screen.getAllByRole('menuitem')).toHaveLength(5);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Subtract' }));
  expect(s().solidOpDraft?.operation).toBe('subtract');
  expect(s().solidOpDraft?.targetId).toBe(id);
};

describe('Solid operations on revolves, sweeps and lofts', () => {
  it('a sweep palette arms a solid op on the sweep', () => {
    const { m, sweepId } = fixture();
    show(m);
    s().openPalette({ kind: 'sweep', id: sweepId }, 0, 0);
    renderOpen();
    armSubtract(sweepId);
  });

  it('a loft palette arms a solid op on the loft', () => {
    const { m, loftId } = fixture();
    show(m);
    s().openPalette({ kind: 'loft', id: loftId }, 0, 0);
    renderOpen();
    armSubtract(loftId);
  });

  it('a sole selected revolve arms a solid op on the revolve', () => {
    const { m, revolveId } = fixture();
    show(m);
    s().selectRevolve(revolveId);
    s().openSelectionPalette(0, 0);
    renderOpen();
    armSubtract(revolveId);
  });

  it('lists an existing op on the target, as the slab palette does', () => {
    const { m, sweepId, loftId } = fixture();
    createSolidOp(m, 'subtract', sweepId, [loftId]);
    show(m);
    s().openPalette({ kind: 'sweep', id: sweepId }, 0, 0);
    renderOpen();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument();
  });

  it('a revolve in a multi-selection shows no Solid operations', () => {
    const { m, revolveId } = fixture();
    const rp2 = createPolygonProfile(m, rect(3000, 0, 3400, 1200), 'second section');
    const second = createRevolve(m, [{ profileId: rp2 }], { name: 'Revolve 2' });
    show(m);
    s().selectRevolve(revolveId);
    useStore.setState({ multiSelection: [{ kind: 'revolve', id: revolveId }, { kind: 'revolve', id: second }] });
    s().openSelectionPalette(0, 0);
    renderOpen();
    expect(screen.queryByRole('button', { name: 'Solid operations' })).toBeNull();
  });
});

describe('Solid operations on beams and columns', () => {
  const members = () => {
    const { m } = fixture();
    const column = createStructuralMember(m, { kind: 'column', position: [0, 0], levelId: LEVEL_0_ID, name: 'C1' });
    const beam = createStructuralMember(m, { kind: 'beam', start: [0, 3000], end: [4000, 3000], levelId: LEVEL_0_ID, name: 'B1' });
    return { m, column, beam };
  };

  it('a column palette arms a solid op on the column', () => {
    const { m, column } = members();
    show(m);
    s().openPalette({ kind: 'structural', id: column }, 0, 0);
    renderOpen();
    armSubtract(column);
  });

  it('a beam palette arms a solid op on the beam', () => {
    const { m, beam } = members();
    show(m);
    s().openPalette({ kind: 'structural', id: beam }, 0, 0);
    renderOpen();
    armSubtract(beam);
  });

  it('lists an existing op on a column with Remove, operator named by member name', () => {
    const { m, column, beam } = members();
    createSolidOp(m, 'subtract', column, [beam]);
    show(m);
    s().openPalette({ kind: 'structural', id: column }, 0, 0);
    renderOpen();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument();
    expect(screen.getByText(/B1/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(Object.keys(s().model.solidOps)).toHaveLength(0);
  });
});
