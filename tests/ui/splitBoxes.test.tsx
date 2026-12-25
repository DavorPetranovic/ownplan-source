// @vitest-environment jsdom
/**
 * The boxes of Add vertex and Divide (the inputs SplitBoxes draws on the
 * edge) and the palette that holds the verbs: the boxes show the distance to
 * each end, Tab focuses start then end, typing in B sets the vertex from the
 * end and A follows, Enter commits. The keys reach the app handler the way
 * App.tsx installs it.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { sampleModel } from '@core/sampleModel';
import { useStore } from '@state/store';
import { SPLIT_INSIDE_NOTICE, splitBoxValues } from '@state/slices/split';
import { handleGlobalKey } from '@ui/globalKeys';
import { SplitBoxField } from '@render/SplitBoxField';
import { SplitControls } from '@ui/palette/EdgeActions';
import { commandHint } from '@ui/StatusBar';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const onKey = (e: KeyboardEvent) => handleGlobalKey(useStore.getState(), e);

beforeEach(() => window.addEventListener('keydown', onKey));
afterEach(() => {
  window.removeEventListener('keydown', onKey);
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const load = () =>
  useStore.setState({ model: sampleModel(), history: { past: [], future: [] }, linkWarnings: null, glueWarnings: null, notice: null });

/** The two distance boxes as SplitBoxes mounts them, fed from the store. */
const Boxes = () => {
  const split = useStore((st) => st.split);
  if (!split) return null;
  const v = splitBoxValues(split, 8000);
  return (
    <>
      <SplitBoxField box="start" value={v.start} />
      <SplitBoxField box="end" value={v.end} />
    </>
  );
};

const boxA = () => screen.getByRole('textbox', { name: 'Distance to start' }) as HTMLInputElement;
const boxB = () => screen.getByRole('textbox', { name: 'Distance to end' }) as HTMLInputElement;
const key = (k: string, shiftKey = false) => act(() => void fireEvent.keyDown(document.activeElement ?? document.body, { key: k, shiftKey }));

describe('the distance boxes', () => {
  it('show both distances and follow the cursor', () => {
    load();
    s().startSplit('edge_outer_01');
    render(<Boxes />);
    act(() => s().splitCursor([3000, 40]));
    expect(boxA().value).toBe('3000');
    expect(boxB().value).toBe('5000');
    expect(commandHint(s())).toBe('Add vertex: click the edge, or Tab to type a distance to either end');
  });

  it('Tab focuses start, then end; typing B sets the vertex from the end; Enter commits one undo step', () => {
    load();
    s().startSplit('edge_outer_01');
    render(<Boxes />);
    key('Tab');
    expect(document.activeElement).toBe(boxA());
    key('Tab');
    expect(document.activeElement).toBe(boxB());
    fireEvent.change(boxB(), { target: { value: '2000' } });
    expect(s().split).toMatchObject({ fromEnd: 'end', distance: 2000, keyboard: true });
    expect(boxB().value).toBe('2000');
    expect(boxA().value).toBe('6000');
    key('Tab', true);
    expect(document.activeElement).toBe(boxA());
    expect(boxB().value).toBe('2000'); // the typed value stays
    key('Enter');
    expect(s().split).toBeNull();
    expect(s().history.past).toHaveLength(1);
    const xs = s().model.profiles.outer_profile.edgeIds.map((id) => s().model.edges[id].start[0]);
    expect(xs).toContain(6000);
  });

  it('an emptied box shows empty while the cursor drives the other', () => {
    load();
    s().startSplit('edge_outer_01');
    render(<Boxes />);
    key('Tab');
    fireEvent.change(boxA(), { target: { value: '' } });
    expect(s().split?.keyboard).toBe(false);
    act(() => s().splitCursor([1000, 40]));
    expect(boxA().value).toBe('');
    expect(boxB().value).toBe('7000');
  });

  it('a press, move or click on a box never reaches the canvas behind it', () => {
    load();
    s().startSplit('edge_outer_01');
    render(<Boxes />);
    // The canvas's event source is an ancestor of the box (drei Html mounts into it).
    const reached: string[] = [];
    const types = ['pointerdown', 'pointermove', 'pointerup', 'click', 'dblclick', 'contextmenu'];
    const note = (e: Event) => reached.push(e.type);
    types.forEach((t) => document.body.addEventListener(t, note));
    try {
      fireEvent.pointerMove(boxB());
      fireEvent.pointerDown(boxB());
      fireEvent.pointerUp(boxB());
      fireEvent.click(boxB());
      fireEvent.doubleClick(boxB());
      fireEvent.contextMenu(boxB());
    } finally {
      types.forEach((t) => document.body.removeEventListener(t, note));
    }
    expect(reached).toEqual([]);
    expect(s().split).not.toBeNull();
    expect(s().history.past).toHaveLength(0);
  });

  it('Tab focuses a box without scrolling the canvas container', () => {
    load();
    s().startSplit('edge_outer_01');
    render(<Boxes />);
    const calls: unknown[] = [];
    const focus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
      calls.push(options);
      focus.call(this, options);
    };
    try {
      key('Tab');
    } finally {
      HTMLElement.prototype.focus = focus;
    }
    expect(document.activeElement).toBe(boxA());
    expect(calls).toEqual([{ preventScroll: true }]);
  });

  it('a value with a unit reads as its number; text with no number holds the vertex and Enter refuses', () => {
    load();
    s().startSplit('edge_outer_01');
    render(<Boxes />);
    key('Tab');
    key('Tab');
    fireEvent.change(boxB(), { target: { value: '1500mm' } });
    expect(s().split).toMatchObject({ fromEnd: 'end', distance: 1500, keyboard: true });
    fireEvent.change(boxB(), { target: { value: 'abc' } });
    expect(s().split?.keyboard).toBe(true);
    act(() => s().splitCursor([1000, 40])); // the cursor no longer drives the vertex
    expect(s().split?.keyboard).toBe(true);
    expect(boxB().value).toBe('abc');
    const before = s().model;
    key('Enter');
    expect(s().split).not.toBeNull();
    expect(s().model).toBe(before);
    expect(s().notice).toBe(SPLIT_INSIDE_NOTICE);
  });

  it('Escape cancels from a box', () => {
    load();
    const before = s().model;
    s().startSplit('edge_outer_01');
    render(<Boxes />);
    key('Tab');
    fireEvent.change(boxA(), { target: { value: '1200' } });
    key('Escape');
    expect(s().split).toBeNull();
    expect(s().model).toBe(before);
  });
});

describe('the Divide box and the palette', () => {
  it('the parts box takes the count; the palette holds the verbs only', () => {
    load();
    s().startDivide({ kind: 'edge', edgeId: 'edge_outer_01' });
    render(
      <>
        <SplitControls label="edge_outer_01" />
        <SplitBoxField box="parts" value={s().split!.parts!} />
      </>,
    );
    expect(screen.getByText('Divide · edge_outer_01')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Divide' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /Distance/ })).toBeNull();
    expect(commandHint(s())).toBe('Divide: Tab to type the number of parts, Enter to apply');
    const parts = screen.getByRole('textbox', { name: 'Number of parts' }) as HTMLInputElement;
    expect(parts.value).toBe('2');
    key('Tab');
    expect(document.activeElement).toBe(parts);
    fireEvent.change(parts, { target: { value: '5' } });
    expect(s().split?.parts).toBe(5);
    fireEvent.click(screen.getByRole('button', { name: 'Divide' }));
    expect(s().split).toBeNull();
    expect(s().model.profiles.outer_profile.edgeIds).toHaveLength(8);
  });

  it('Add vertex: the palette has no distance field and no end toggle', () => {
    load();
    s().startSplit('edge_outer_01');
    render(<SplitControls label="edge_outer_01" />);
    expect(screen.getByText('Add vertex · edge_outer_01')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Measure from other end' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add vertex' })).toBeInTheDocument();
  });
});
