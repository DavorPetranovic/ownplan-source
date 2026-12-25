// @vitest-environment jsdom
/**
 * The arrow-key axis lock and Shift while a running command's own X / Y field
 * has the focus (request 73671c50). Other fields keep their arrow keys.
 */
import './indexedDBStub'; // must load before @state/store
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emptyModel } from '@core/index';
import { useStore } from '@state/store';
import { DrawControls } from '@ui/DrawControls';
import { handleGlobalKey } from '@ui/globalKeys';
import { MoveControls } from '@ui/palette/shared';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const onKey = (e: KeyboardEvent): void => handleGlobalKey(s(), e);
beforeEach(() => {
  useStore.setState({ model: emptyModel() });
  window.addEventListener('keydown', onKey);
});
afterEach(() => {
  window.removeEventListener('keydown', onKey);
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const fields = () => [...document.querySelectorAll<HTMLInputElement>('.move-fields input')];
/** A key pressed where the focus is; true when the app took it. */
const press = (key: string, init: KeyboardEventInit = {}): boolean => !fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init });

describe('Move: the X / Y fields', () => {
  const startMove = (): void => {
    useStore.setState({ move: { target: { kind: 'vertex', point: [0, 0] }, base: [0, 0], dx: 0, dy: 0, keyboard: false } });
    render(<MoveControls label="vertex" />);
  };

  it('the cursor and Shift keep driving the move after Tab, until a number is typed', () => {
    startMove();
    press('Tab');
    const [x, y] = fields();
    expect(document.activeElement).toBe(x);
    act(() => s().moveCursor([300, 100], true, 0));
    expect(s().move).toMatchObject({ dx: 300, dy: 0 });
    expect(x.value).toBe('300');
    fireEvent.change(x, { target: { value: '750' } });
    act(() => s().moveCursor([900, 100], false, 0));
    expect(s().move).toMatchObject({ dx: 750, dy: 0 });
    press('Tab');
    expect(document.activeElement).toBe(y);
  });

  it('an arrow in a field locks the axis and takes the focus to its field', () => {
    startMove();
    press('Tab');
    expect(press('ArrowUp')).toBe(true);
    expect(s().move?.axisLock).toBe('y');
    expect(document.activeElement).toBe(fields()[1]);
    act(() => s().moveCursor([300, 250], false, 0));
    expect(s().move).toMatchObject({ dx: 0, dy: 250 });
    press('ArrowDown');
    expect(s().move?.axisLock ?? null).toBeNull();
  });

  it('a typed distance survives a lock on its axis, and typing across the lock frees it', () => {
    startMove();
    act(() => s().moveCursor([300, 120], false, 0));
    press('Tab');
    fireEvent.change(fields()[0], { target: { value: '750' } });
    press('ArrowRight');
    expect(s().move).toMatchObject({ dx: 750, dy: 0, axisLock: 'x', keyboard: true });
    expect(fields().map((f) => f.value)).toEqual(['750', '0']);
    fireEvent.change(fields()[1], { target: { value: '40' } });
    expect(s().move).toMatchObject({ dx: 750, dy: 40, axisLock: null });
  });

  it('a negative distance keeps its sign, also when the cursor moves in between', () => {
    startMove();
    act(() => s().moveCursor([300, 120], false, 0));
    press('Tab');
    const [x] = fields();
    fireEvent.change(x, { target: { value: '-' } });
    expect(x.selectionStart).toBe(x.selectionEnd);
    act(() => s().moveCursor([310, 120], false, 0));
    expect(x.value).toBe('-');
    fireEvent.change(x, { target: { value: '-500' } });
    expect(s().move).toMatchObject({ dx: -500 });
  });

  it('+ Multi: a placed copy ends its typed distance, and the cursor places the next', () => {
    s().startDrawWall();
    s().addDrawPoint([0, 0]);
    s().addDrawPoint([3000, 0]);
    s().closeDraw();
    const [wallId] = Object.keys(s().model.walls);
    act(() => s().selectWall(wallId));
    s().startSelectionMove(undefined, true, true);
    s().setMoveBase([0, 0]);
    s().setMoveDelta('x', 750);
    s().commitMove();
    expect(s().move).toMatchObject({ multiCount: 1, keyboard: false });
    s().toggleMoveAxisLock('x');
    s().moveCursor([2000, 90], false, 0);
    expect(s().move).toMatchObject({ dx: 2000, dy: 0 });
  });

  it('a field that is not the command’s keeps its arrows, and Shift+arrow still selects text', () => {
    startMove();
    render(<input aria-label="Name" />);
    const name = document.querySelector<HTMLInputElement>('[aria-label="Name"]')!;
    name.focus();
    expect(press('ArrowUp')).toBe(false);
    fields()[0].focus();
    expect(press('ArrowRight', { shiftKey: true })).toBe(false);
    expect(s().move?.axisLock ?? null).toBeNull();
  });
});

describe('Drawing: the X / Y fields', () => {
  const startWall = (): void => {
    s().startDrawWall();
    s().addDrawPoint([0, 0]);
    render(<DrawControls />);
  };

  it('an arrow in a field locks the segment, and the typed length lands on the axis', () => {
    startWall();
    act(() => s().setDrawCursor([900, 200]));
    press('Tab');
    expect(press('ArrowRight')).toBe(true);
    expect(s().axisLock).toBe('x');
    expect(s().draw).toMatchObject({ dx: 900, dy: 0 });
    fireEvent.change(fields()[0], { target: { value: '2400' } });
    expect(s().draw).toMatchObject({ dx: 2400, dy: 0 });
    expect(s().axisLock).toBe('x');
  });

  it('a negative length keeps its sign', () => {
    startWall();
    act(() => s().setDrawCursor([900, 200]));
    press('Tab');
    const [x] = fields();
    fireEvent.change(x, { target: { value: '-' } });
    expect(x.selectionStart).toBe(x.selectionEnd);
    fireEvent.change(x, { target: { value: '-5' } });
    expect(s().draw).toMatchObject({ dx: -5 });
  });

  it('typing across the lock frees it', () => {
    startWall();
    act(() => s().setDrawCursor([900, 200]));
    press('ArrowRight');
    press('Tab');
    press('Tab');
    expect(document.activeElement).toBe(fields()[1]);
    fireEvent.change(fields()[1], { target: { value: '600' } });
    expect(s().axisLock).toBeNull();
    expect(s().draw).toMatchObject({ dy: 600 });
  });

  it('nothing placed yet: the arrows are not taken in a field', () => {
    s().startDrawWall();
    render(<DrawControls />);
    fields()[0]?.focus();
    if (fields()[0]) expect(press('ArrowUp')).toBe(false);
    expect(s().axisLock).toBeNull();
  });
});
