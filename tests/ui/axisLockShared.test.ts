// @vitest-environment jsdom
import './indexedDBStub'; // must load before @state/store
/**
 * The shared arrow-key axis lock (Dev Notes 37b6becd): every drafting command
 * and handle drag takes it, measured from the command's last placed point.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '@state/store';
import { arrowAxis, axisLockAnchorOf, axisLockRunning, lockToAxis } from '@state/axisLock';
import { handleGlobalKey } from '@ui/globalKeys';
import { hintWithLock } from '@ui/StatusBar';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const key = (k: string, mods: Partial<KeyboardEvent> = {}) =>
  ({ key: k, ctrlKey: false, metaKey: false, altKey: false, preventDefault: vi.fn(), ...mods }) as unknown as KeyboardEvent;

describe('shared axis lock', () => {
  it('lockToAxis holds a point to the axis through the anchor', () => {
    expect(lockToAxis([500, 300], [100, 100], 'x')).toEqual([500, 100]);
    expect(lockToAxis([500, 300], [100, 100], 'y')).toEqual([100, 300]);
    expect(lockToAxis([500, 300], null, 'x')).toEqual([500, 300]);
    expect(lockToAxis([500, 300], [100, 100], null)).toEqual([500, 300]);
  });

  it('plain arrows name an axis; modified arrows and other keys do not', () => {
    expect(arrowAxis(key('ArrowLeft'))).toBe('x');
    expect(arrowAxis(key('ArrowUp'))).toBe('y');
    expect(arrowAxis(key('ArrowUp', { ctrlKey: true }))).toBeNull();
    expect(arrowAxis(key('a'))).toBeNull();
  });

  it('a draw locks from its last placed point; a rectangle has no anchor', () => {
    s().startDrawRegion('polygon');
    expect(axisLockRunning(s())).toBe(true);
    expect(axisLockAnchorOf(s())).toBeNull();
    s().addDrawPoint([1000, 2000]);
    expect(axisLockAnchorOf(s())).toEqual([1000, 2000]);
    s().cancelDraw();
    s().startDrawRegion('rectangle');
    s().addDrawPoint([1000, 2000]);
    expect(axisLockAnchorOf(s())).toBeNull();
  });

  it('arrows toggle the lock while a draw runs, the hint names it, and it ends with the command', () => {
    handleGlobalKey(s(), key('ArrowLeft'));
    expect(s().axisLock).toBeNull(); // nothing running: the arrows are not taken

    s().startDrawRegion('polygon');
    s().addDrawPoint([0, 0]);
    const e = key('ArrowLeft');
    handleGlobalKey(s(), e);
    expect(s().axisLock).toBe('x');
    expect(e.preventDefault).toHaveBeenCalled();
    expect(hintWithLock(s())).toMatch(/locked to X/);
    handleGlobalKey(s(), key('ArrowUp'));
    expect(s().axisLock).toBe('y');
    handleGlobalKey(s(), key('ArrowDown'));
    expect(s().axisLock).toBeNull();

    handleGlobalKey(s(), key('ArrowRight'));
    expect(s().axisLock).toBe('x');
    s().cancelDraw();
    expect(s().axisLock).toBeNull();
  });

  it('a dragged handle is the anchor while it is held', () => {
    s().setAxisLockAnchor([300, 400]);
    expect(axisLockRunning(s())).toBe(true);
    handleGlobalKey(s(), key('ArrowUp'));
    expect(lockToAxis([900, 900], axisLockAnchorOf(s()), s().axisLock)).toEqual([300, 900]);
    s().setAxisLockAnchor(null);
    expect(s().axisLock).toBeNull();
  });

  it('toggles the Move lock with no Move controls on screen (object and revolve editors)', () => {
    useStore.setState({ move: { target: { kind: 'vertex', point: [0, 0] }, base: [0, 0], dx: 0, dy: 0, keyboard: false } });
    handleGlobalKey(s(), key('ArrowLeft'));
    expect(s().move?.axisLock).toBe('x');
    expect(s().axisLock).toBeNull(); // Move keeps its own lock
    handleGlobalKey(s(), key('ArrowUp'));
    expect(s().move?.axisLock).toBe('y');
    handleGlobalKey(s(), key('ArrowDown'));
    expect(s().move?.axisLock ?? null).toBeNull();
  });
});
