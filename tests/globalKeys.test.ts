// @vitest-environment jsdom
/**
 * App-level Escape routing (`handleGlobalKey`) — the dev-note bug (2026-07-16):
 * "Rotate copy multiple in object editor — can't escape/finish, stuck in place
 * state". Rotate/mirror's Escape→cancel lived only in the selection palette's
 * HUD; in the object editor member picks route to face/datum palettes where
 * that HUD never mounts, so Escape closed the palette and left the command
 * armed. The handler now cancels an armed rotate/mirror itself, before any
 * selection clearing.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { handleGlobalKey } from '@ui/globalKeys';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();

const pressEscape = (): KeyboardEvent => {
  const e = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
  handleGlobalKey(s(), e);
  return e;
};

/** Draw a small region in a fresh editor space and select one of its edges. */
const regionWithSelectedEdge = () => {
  s().addRevolveSpace(); // empty model
  s().startDrawRegion('polygon');
  ([[0, 0], [1000, 0], [1000, 1000], [0, 1000]] as [number, number][]).forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  const edgeId = Object.keys(s().model.edges)[0];
  s().selectEdge(edgeId, false);
  return edgeId;
};

describe('Escape cancels an armed rotate/mirror even without the selection HUD', () => {
  it('rotate "+ Multi": first Escape disarms the command, second clears the selection', () => {
    const edgeId = regionWithSelectedEdge();
    s().startSelectionRotate(undefined, true, true); // copy + multi, from the current selection
    expect(s().rotate).not.toBeNull();
    // Simulate the object-editor situation: the palette is NOT showing the
    // selection kind (member picks route to face/datum palettes), so
    // RotateControls — the only Escape handler before the fix — is unmounted.
    useStore.setState({ palette: null });

    const e1 = pressEscape();
    expect(e1.defaultPrevented).toBe(true);
    expect(s().rotate).toBeNull(); // no longer stuck
    expect(s().selectedEdgeIds).toContain(edgeId); // selection survives the cancel

    pressEscape();
    expect(s().selectedEdgeIds).toHaveLength(0); // second press clears as before
  });

  it('mirror: same fallback', () => {
    regionWithSelectedEdge();
    s().startSelectionMirror(undefined, true);
    expect(s().mirror).not.toBeNull();
    useStore.setState({ palette: null });

    pressEscape();
    expect(s().mirror).toBeNull();
  });

  it('rotate stays armed on non-Escape keys (Enter belongs to the HUD)', () => {
    regionWithSelectedEdge();
    s().startSelectionRotate(undefined, true, true);
    const e = new KeyboardEvent('keydown', { key: 'Delete', cancelable: true });
    handleGlobalKey(s(), e);
    expect(s().rotate).not.toBeNull(); // command still owns the keyboard
    expect(e.defaultPrevented).toBe(false); // and nothing was deleted
  });
});

describe('Add vertex owns the keys with no palette open', () => {
  const press = (key: string, shiftKey = false): KeyboardEvent => {
    const e = new KeyboardEvent('keydown', { key, shiftKey, cancelable: true });
    handleGlobalKey(s(), e);
    return e;
  };

  it('Tab and Shift+Tab move between the boxes, Enter commits, Escape cancels; each takes the key', () => {
    const edgeId = regionWithSelectedEdge();
    s().startSplit(edgeId);
    useStore.setState({ palette: null });
    expect(press('Tab').defaultPrevented).toBe(true);
    expect(s().split?.focus).toBe('start');
    expect(press('Tab', true).defaultPrevented).toBe(true);
    expect(s().split?.focus).toBe('end');
    s().setSplitBox('start', 400);
    const edges = Object.keys(s().model.edges).length;
    expect(press('Enter').defaultPrevented).toBe(true);
    expect(s().split).toBeNull();
    expect(Object.keys(s().model.edges)).toHaveLength(edges + 1);

    s().startSplit(edgeId);
    expect(press('Escape').defaultPrevented).toBe(true);
    expect(s().split).toBeNull();
    expect(Object.keys(s().model.edges)).toHaveLength(edges + 1);
  });

  it('Delete while splitting deletes nothing', () => {
    const edgeId = regionWithSelectedEdge();
    s().startSplit(edgeId);
    const before = s().model;
    const e = press('Delete');
    expect(e.defaultPrevented).toBe(false);
    expect(s().model).toBe(before);
    expect(s().split).not.toBeNull();
  });
});
