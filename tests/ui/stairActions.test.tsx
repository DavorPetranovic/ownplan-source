// @vitest-environment jsdom
/**
 * The stair palette (StairActions): verbs only (the shared Move / Rotate / Mirror,
 * Edit, Move anchor, Railings, Delete). A quarter turn is the shared Rotate. The
 * stair's values moved to Properties (tests/ui/stairProperties.test.tsx), where
 * its builder's panel edits the seed. The verbs write the common fields, so the
 * seed (builder + params, v78) rides along, also for a stair made with a builder
 * this build does not have.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { StairActions } from '@ui/palette/StairActions';
import { useStore } from '@state/store';
import { createStair, type Stair } from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const s = () => useStore.getState();

/** The shared Rotate from the palette, about the stair's position, with 90 typed. */
const quarterTurn = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'Rotate' }));
  s().addRotatePoint([0, 0]);
  s().setRotateAngle(90);
  s().commitRotate();
};

const seedBasic = (): string => {
  const model = structuredClone(s().model);
  const id = createStair(model, { position: [0, 0] });
  useStore.setState({ model });
  return id;
};

const seedRecord = (record: Record<string, unknown>): string => {
  const model = structuredClone(s().model);
  model.stairs = { ...(model.stairs ?? {}), [record.id as string]: record as unknown as Stair };
  useStore.setState({ model });
  return record.id as string;
};

describe('StairActions: builder basic', () => {
  it('shows the name and the verbs, and no value fields', () => {
    const id = seedBasic();
    const { container } = render(<StairActions stairId={id} />);
    expect(container.querySelector('.palette-title')).toHaveTextContent(s().model.stairs![id].name);
    expect(screen.getByRole('button', { name: 'Move' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rotate' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rotate 90°' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete stair' })).toBeInTheDocument();
    expect(screen.queryAllByRole('spinbutton')).toHaveLength(0);
    expect(container.querySelectorAll('.settings-field')).toHaveLength(0);
  });

  it('Rotate with 90 typed turns the stair and keeps its seed; Delete removes it', () => {
    const id = seedBasic();
    s().openPalette({ kind: 'stair', id }, 0, 0);
    render(<StairActions stairId={id} />);
    quarterTurn();
    expect(s().model.stairs![id].rotation).toBeCloseTo(Math.PI / 2, 12);
    expect(s().model.stairs![id]).toMatchObject({ builder: 'basic', params: { width: 900, going: 250, risers: 17 } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete stair' }));
    expect(s().model.stairs![id]).toBeUndefined();
  });

  it('Move starts the Move command on the stair: a base point, then the destination', () => {
    const model = structuredClone(s().model);
    const id = createStair(model, { position: [1_200, 800] });
    useStore.setState({ model });
    s().openPalette({ kind: 'stair', id }, 0, 0);
    render(<StairActions stairId={id} />);
    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    expect(s().move).toMatchObject({ target: { kind: 'selection', refs: { stairIds: [id] } }, base: null });
    s().setMoveBase([1_200, 800]);
    s().moveCursor([2_000, 900], false, 0, []);
    s().commitMove();
    expect(s().model.stairs![id]).toMatchObject({
      position: [2_000, 900],
      builder: 'basic',
      params: { width: 900, going: 250, risers: 17 },
    });
  });
});

describe('StairActions: a seed this build cannot read', () => {
  const FUTURE = {
    id: 'stair_future_1',
    name: 'Spiral stair',
    position: [0, 0],
    rotation: 0,
    builder: 'spiral',
    params: { radius: 900 },
  };

  it('an unknown builder still shows its name, rotates and deletes, seed kept', () => {
    const id = seedRecord({ ...FUTURE });
    s().openPalette({ kind: 'stair', id }, 0, 0);
    const { container } = render(<StairActions stairId={id} />);
    expect(container.querySelector('.palette-title')).toHaveTextContent('Spiral stair');
    expect(screen.queryAllByRole('spinbutton')).toHaveLength(0);
    expect(container.querySelectorAll('.settings-field')).toHaveLength(0);

    quarterTurn();
    expect(s().model.stairs![id].rotation).toBeCloseTo(Math.PI / 2, 12);
    expect(s().model.stairs![id]).toMatchObject({ builder: 'spiral', params: { radius: 900 } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete stair' }));
    expect(s().model.stairs![id]).toBeUndefined();
  });

  it('a known builder with unreadable params keeps them and still has its verbs', () => {
    const id = seedRecord({ ...FUTURE, builder: 'basic', params: { width: 'wide' } });
    s().openPalette({ kind: 'stair', id }, 0, 0);
    render(<StairActions stairId={id} />);
    expect(screen.getByRole('button', { name: 'Move' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rotate' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete stair' })).toBeInTheDocument();
    quarterTurn();
    expect(s().model.stairs![id].params).toEqual({ width: 'wide' });
  });
});
