// @vitest-environment jsdom
/**
 * The push/pull distance box (the split's box on the canvas, PushPullBox.tsx)
 * and the keys the app handler gives a push/pull: the box shows the signed
 * distance and follows the cursor, Tab focuses it, typing sets the distance,
 * Enter applies. A click on a snap sets the reference: the box becomes the
 * distance from it, focused and holding 0, and Escape steps back the
 * reference, then the pull. The keys reach the handler as App.tsx installs it.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { sampleModel } from '@core/sampleModel';
import { useStore } from '@state/store';
import { handleGlobalKey } from '@ui/globalKeys';
import { PUSHPULL_BOX_LABEL, PUSHPULL_REF_BOX_LABEL, PushPullBoxField } from '@render/PushPullBox';
import { PushPullControls } from '@ui/palette/shared';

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

const box = () => screen.getByRole('textbox') as HTMLInputElement;
const key = (k: string) => act(() => void fireEvent.keyDown(document.activeElement ?? document.body, { key: k }));
/** A line 1500 mm over the bottom outer edge (0, 0) -> (8000, 0), which the pull snaps to. */
const LINE = [{ start: [-1000, 1500] as [number, number], end: [9000, 1500] as [number, number] }];

describe('the push/pull distance box', () => {
  it('shows the signed distance and follows the cursor; Tab focuses it; typing sets the distance; Enter applies', () => {
    load();
    s().startPushPull('edge_outer_01');
    render(<PushPullBoxField />);
    act(() => s().pushPullCursor([3000, -420]));
    expect(box()).toHaveAccessibleName(PUSHPULL_BOX_LABEL);
    expect(box().value).toBe('-420');
    expect(document.activeElement).not.toBe(box());
    key('Tab');
    expect(document.activeElement).toBe(box());
    expect(s().pushpull).toMatchObject({ focus: true, keyboard: true });
    fireEvent.change(box(), { target: { value: '750' } });
    expect(s().pushpull?.distance).toBe(750);
    key('Enter');
    expect(s().pushpull).toBeNull();
    expect(s().history.past).toHaveLength(1);
  });

  it('a click on a snap turns it into the distance from the reference, focused at 0; Escape steps back the reference, then the pull', () => {
    load();
    s().startPushPull('edge_outer_01');
    s().markPushPullToDistance();
    render(<PushPullBoxField />);
    act(() => s().pushPullCursor([3000, 1500], 50, LINE));
    act(() => s().pushPullClick());
    expect(box()).toHaveAccessibleName(PUSHPULL_REF_BOX_LABEL);
    expect(document.activeElement).toBe(box());
    expect(box().value).toBe('0');
    act(() => s().pushPullCursor([3000, 900], 50));
    expect(box().value).toBe('600'); // the cursor drives D until typing
    expect(box().selectionStart).toBe(0);
    expect(box().selectionEnd).toBe(3); // still selected: typing replaces it
    fireEvent.change(box(), { target: { value: '400' } });
    expect(s().pushpull?.distance).toBe(1100);
    key('Escape');
    expect(s().pushpull?.ref).toBeUndefined();
    expect(box()).toHaveAccessibleName(PUSHPULL_BOX_LABEL);
    key('Escape');
    expect(s().pushpull).toBeNull();
    expect(s().history.past).toHaveLength(0);
  });

  it('the palette holds the verbs only: Apply applies the typed distance', () => {
    load();
    s().startPushPull('edge_outer_01');
    render(
      <>
        <PushPullControls label="edge" />
        <PushPullBoxField />
      </>,
    );
    expect(screen.getAllByRole('textbox')).toHaveLength(1); // the box on the canvas only
    key('Tab');
    fireEvent.change(box(), { target: { value: '300' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply/ }));
    expect(s().pushpull).toBeNull();
    expect(s().history.past).toHaveLength(1);
  });
});
