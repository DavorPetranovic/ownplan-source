// @vitest-environment jsdom
/**
 * Dev Note 7f422ecd: a left click on empty space in a 3D view clears the
 * selection like the plan's empty click (staying inside an open group), but
 * never cancels an armed command, draft or link gesture, and a right click
 * (R3F reports it as a miss too) changes nothing.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { onPointerMissed3d } from '../src/render/Viewport3D';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const selectSome = () =>
  useStore.setState({
    selectedStairId: 'st',
    multiSelection: [{ kind: 'roof', id: 'r' }],
    palette: { target: { kind: 'selection' }, x: 10, y: 10 },
  });

const click = (button: number) => onPointerMissed3d({ button } as MouseEvent);

describe('empty click in 3D', () => {
  it('a left click clears the selection and the palette', () => {
    selectSome();
    click(0);
    expect(s().selectedStairId).toBeNull();
    expect(s().multiSelection).toEqual([]);
    expect(s().palette).toBeNull();
  });

  it('a right click changes nothing', () => {
    selectSome();
    click(2);
    expect(s().selectedStairId).toBe('st');
    expect(s().multiSelection).toHaveLength(1);
  });

  it('inside an open group it clears the selection and keeps the group open', () => {
    useStore.setState({ activeGroupId: 'g', selectedExtrusionId: 'e' });
    click(0);
    expect(s().selectedExtrusionId).toBeNull();
    expect(s().activeGroupId).toBe('g');
  });

  it('is a no-op while a solid-op draft, a link source or a move is armed', () => {
    const draft = { op: 'subtract', targetIds: ['a'] } as never;
    for (const armed of [{ solidOpDraft: draft }, { linkSourceId: 'e1' }, { move: { anchor: null } as never }]) {
      useStore.setState(INITIAL_STATE, true);
      selectSome();
      useStore.setState(armed);
      click(0);
      expect(s().selectedStairId, JSON.stringify(Object.keys(armed))).toBe('st');
      const [k, v] = Object.entries(armed)[0];
      expect((s() as unknown as Record<string, unknown>)[k]).toBe(v);
    }
  });
});

describe('empty click in 3D: a free form in edit', () => {
  const editing = () => {
    const ff = { id: 'ff', vertices: [[0, 0, 0], [1000, 0, 0], [1000, 1000, 0], [0, 1000, 0]], faces: [{ loop: [0, 1, 2, 3] }] };
    useStore.setState({ model: { ...s().model, freeforms: { ff } } as never });
    s().enterFreeformEdit('ff');
    expect(s().freeformEditId).toBe('ff');
  };

  it('with a face selected the first click deselects, the next one leaves the edit mode', () => {
    editing();
    s().pickFreeformFace('ff', 0, 10, 10);
    click(0);
    expect(s().palette).toBeNull();
    expect(s().selection).toBeNull();
    expect(s().freeformEditId).toBe('ff');
    click(0);
    expect(s().freeformEditId).toBeNull();
  });

  it('stays in the mode while the Free form tool, the Push/pull tool or a face push/pull is armed', () => {
    for (const arm of [() => s().startFreeformTool(), () => s().startFreeformPushPull(), () => s().startPushPullFreeformFace('ff', 0)]) {
      useStore.setState(INITIAL_STATE, true);
      editing();
      arm();
      click(0);
      expect(s().freeformEditId).toBe('ff');
    }
  });
});
