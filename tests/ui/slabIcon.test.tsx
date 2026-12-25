// @vitest-environment jsdom
/**
 * Slab tool icon (slab-icon option 1, "thin box in axonometric"): the Slab draw
 * command shows the slab plate in the model and keeps the plain outline
 * (polygon) icon inside a revolve editor, where the same tool is labelled
 * "Region" and draws a lathe section.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import { getCommand } from '../../src/ui/commands';
import { CommandButton } from '../../src/ui/commands/CommandButton';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

const SLAB_TOP = 'M2 7.5l6-3 6 3-6 3z';
const POLYGON = 'M8 2l5 4-2 7H5L3 6z';
const paths = (el: HTMLElement) => [...el.querySelectorAll('svg path')].map((p) => p.getAttribute('d'));

describe('Slab tool icon', () => {
  it('uses the slab icon in the model and the polygon icon in a revolve editor', () => {
    const cmd = getCommand('draw.polygon')!;
    expect(cmd.icon).toBe('slab');
    expect(cmd.contextIcon?.(s())).toBeUndefined();
    s().addRevolveSpace();
    expect(cmd.contextIcon?.(s())).toBe('polygon');
  });

  it('the toolbar button draws the slab plate, then the outline in a revolve editor', () => {
    const { container } = render(<CommandButton commandId="draw.polygon" />);
    expect(container).toHaveTextContent('Slab');
    expect(paths(container)).toContain(SLAB_TOP);
    act(() => {
      s().addRevolveSpace();
    });
    expect(container).toHaveTextContent('Region');
    expect(paths(container)).toEqual([POLYGON]);
  });
});
