// @vitest-environment jsdom
/**
 * The plan and the action palette are live together (user bug: "when a wall
 * is selected, the action modal pops up and takes the focus"). The palette
 * used to lay a full-page transparent backdrop under itself: the first press
 * on the plan only closed the palette and never reached the plan, so every
 * plan action after a selection cost two clicks. Now:
 *  - opening the palette leaves keyboard focus where it was;
 *  - one press on the plan reaches the plan's own handler, and the palette
 *    closes (or follows the new pick) as a result of that same press;
 *  - one click on a palette button runs its action without taking focus;
 *  - a palette text field still takes focus, so typing goes to it.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';

import { ContextPalette } from '@ui/ContextPalette';
import { useStore } from '@state/store';
import { createWall, sampleModel, type SceneModel } from '@core/index';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

const buildModel = () => {
  const model: SceneModel = sampleModel();
  const wallId = createWall(model, [[0, -1000], [2000, -1000], [2000, -3000]], 'Wall 1', {
    wallId: 'wall1',
    thickness: 200,
  });
  const otherId = createWall(model, [[0, 5000], [3000, 5000]], 'Wall 2', {
    wallId: 'wall2',
    thickness: 200,
  });
  return { model, wallId, otherId };
};

let fx: ReturnType<typeof buildModel>;

beforeEach(() => {
  fx = buildModel();
  useStore.setState({ model: fx.model });
});

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

/** A stand-in for the plan canvas: focusable, with its own press handler. */
const Plan = ({ onDown }: { onDown: (e: React.PointerEvent) => void }) => (
  <div data-testid="plan" tabIndex={0} onPointerDown={onDown} style={{ width: 400, height: 300 }} />
);

describe('the action palette never takes focus or a click from the plan', () => {
  it('opening the palette does not move document.activeElement', () => {
    render(
      <>
        <Plan onDown={() => {}} />
        <ContextPalette />
      </>,
    );
    const plan = screen.getByTestId('plan');
    plan.focus();
    expect(document.activeElement).toBe(plan);
    act(() => s().openPalette({ kind: 'wall', id: fx.wallId }, 100, 100));
    expect(screen.getByRole('button', { name: 'Delete wall' })).toBeInTheDocument();
    expect(document.activeElement).toBe(plan);
    // Nothing full-page sits between the pointer and the plan.
    expect(document.querySelector('.palette-backdrop')).toBeNull();
  });

  it('one press on another wall reaches the plan and the palette follows it', () => {
    const onDown = vi.fn(() => s().openPalette({ kind: 'wall', id: fx.otherId }, 250, 200));
    render(
      <>
        <Plan onDown={onDown} />
        <ContextPalette />
      </>,
    );
    act(() => s().openPalette({ kind: 'wall', id: fx.wallId }, 100, 100));
    act(() => {
      fireEvent.pointerDown(screen.getByTestId('plan'), { button: 0, clientX: 250, clientY: 200 });
    });
    expect(onDown).toHaveBeenCalledTimes(1);
    expect(s().selectedWallId).toBe(fx.otherId);
    expect(s().palette?.target).toEqual({ kind: 'wall', id: fx.otherId });
  });

  it('one press on empty plan reaches the plan and closes the palette', () => {
    const onDown = vi.fn(() => s().clearSelection());
    render(
      <>
        <Plan onDown={onDown} />
        <ContextPalette />
      </>,
    );
    act(() => s().openPalette({ kind: 'wall', id: fx.wallId }, 100, 100));
    act(() => {
      fireEvent.pointerDown(screen.getByTestId('plan'), { button: 0, clientX: 300, clientY: 250 });
    });
    expect(onDown).toHaveBeenCalledTimes(1);
    expect(s().palette).toBeNull();
    expect(s().selectedWallId).toBeNull();
  });

  it('a press outside closes the palette even when the plan handler does nothing', () => {
    render(
      <>
        <Plan onDown={() => {}} />
        <ContextPalette />
      </>,
    );
    act(() => s().openPalette({ kind: 'wall', id: fx.wallId }, 100, 100));
    act(() => {
      fireEvent.pointerDown(screen.getByTestId('plan'), { button: 0 });
    });
    expect(s().palette).toBeNull();
  });

  it('a middle (pan) press on the plan keeps the palette open', () => {
    render(
      <>
        <Plan onDown={() => {}} />
        <ContextPalette />
      </>,
    );
    act(() => s().openPalette({ kind: 'wall', id: fx.wallId }, 100, 100));
    act(() => {
      fireEvent.pointerDown(screen.getByTestId('plan'), { button: 1 });
    });
    expect(s().palette).not.toBeNull();
  });

  it('one click on a palette button runs its action and leaves focus on the plan', async () => {
    const user = userEvent.setup();
    render(
      <>
        <Plan onDown={() => {}} />
        <ContextPalette />
      </>,
    );
    const plan = screen.getByTestId('plan');
    plan.focus();
    act(() => s().openPalette({ kind: 'wall', id: fx.wallId }, 100, 100));
    await user.click(screen.getByRole('button', { name: 'Delete wall' }));
    expect(s().model.walls[fx.wallId]).toBeUndefined();
    expect(document.activeElement).toBe(plan);
  });

  it('a press inside the palette does not close it', () => {
    render(<ContextPalette />);
    act(() => s().openPalette({ kind: 'wall', id: fx.wallId }, 100, 100));
    act(() => {
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Delete wall' }), { button: 0 });
    });
    expect(s().palette).not.toBeNull();
  });

  it('clicking a palette text field still focuses it for typing', async () => {
    const user = userEvent.setup();
    render(<ContextPalette />);
    act(() => s().openPalette({ kind: 'edge', id: 'edge_outer_01' }, 100, 100));
    const input = document.querySelector('.palette input[type="text"], .palette input:not([type])') as HTMLInputElement | null;
    expect(input).not.toBeNull();
    await user.click(input!);
    expect(document.activeElement).toBe(input);
  });

  // Review 2026-11-13: preventDefault on a button press left focus in the text
  // field typed in before, and the global keys (Escape, Delete) skip a focused
  // INPUT, so they stayed dead until a click on the plan.
  it('a button press after typing in a palette field takes focus out of the field', async () => {
    const user = userEvent.setup();
    render(<ContextPalette />);
    act(() => s().openPalette({ kind: 'edge', id: 'edge_outer_01' }, 100, 100));
    const input = document.querySelector('.palette input[type="text"], .palette input:not([type])') as HTMLInputElement;
    await user.click(input);
    expect(document.activeElement).toBe(input);
    const button = document.querySelector('.palette button') as HTMLButtonElement;
    expect(button).not.toBeNull();
    fireEvent.mouseDown(button);
    expect(document.activeElement).not.toBe(input);
    expect(document.activeElement instanceof HTMLInputElement).toBe(false);
  });

  // Review 2026-11-13: object tilt takes its pivot and angle from plan presses
  // while its HUD lives in the palette; a press outside must not close it.
  it('a plan press during object tilt keeps the palette open', () => {
    render(
      <>
        <Plan onDown={() => {}} />
        <ContextPalette />
      </>,
    );
    act(() => s().openPalette({ kind: 'wall', id: fx.wallId }, 100, 100));
    act(() =>
      useStore.setState({
        objectTilt: {
          extrusionId: 'x',
          plane: 'front',
          stage: 'pivot',
          pivot: null,
          cursor: null,
          keyboard: false,
          angleDeg: 0,
        } as unknown as NonNullable<ReturnType<typeof s>['objectTilt']>,
      }),
    );
    act(() => {
      fireEvent.pointerDown(screen.getByTestId('plan'), { button: 0 });
    });
    expect(s().palette).not.toBeNull();
  });
});
