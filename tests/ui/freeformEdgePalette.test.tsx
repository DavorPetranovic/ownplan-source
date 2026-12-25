// @vitest-environment jsdom
/**
 * Chrome of the edge move and split of a free form: the edge palette that gives way to
 * the Move controls (one distance field for the 3D view) or the split verbs, the Edge card in
 * Properties, the Move Edge toolbox entry and the status prompts.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { Freeform, Ray3 } from '@core/index';
import type { Vec3 } from '@core/geometry/vec3';
import { useStore } from '@state/store';
import { freeformEdgeMoveDelta } from '@state/slices/freeformEdge';
import { renderPalette } from '@ui/selection/palettes';
import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { Toolbox, TOOLBOX_TOOL_IDS } from '@ui/Toolbox';
import { VIEW3D_EDGE_MOVE_HINT, commandHint } from '@ui/StatusBar';
import { getCommand, isEnabled } from '@ui/commands';
import { VIEW3D_DRAW_REASON } from '@ui/commands/planTools';
import { MoveControls } from '@ui/palette/shared';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const down = (x: number, y: number): Ray3 => ({ origin: [x, y, 50000], dir: [0, 0, -1] });
/** A level ray from the east that meets the plane x = const at (y, z). */
const east = (y: number, z: number): Ray3 => ({ origin: [20000, y, z], dir: [-1, 0, 0] });
const click = (x: number, y: number) => s().freeformToolClick({ ray: down(x, y) });
const only = (): Freeform => {
  const all = Object.values(s().model.freeforms ?? {});
  expect(all).toHaveLength(1);
  return all[0];
};

/** A 4 x 3 x 3 m box drawn with the tool, left in edit with nothing selected. */
const box = (): Freeform => {
  s().startFreeformTool();
  click(0, 0);
  click(0, 0);
  click(4000, 3000);
  const face = only();
  s().cancelFreeformTool();
  s().startPushPullFreeformFace(face.id, 0);
  s().setPushPullDistance(3000);
  s().commitPushPull();
  return only();
};

/** The top edge of the box's front (y = 0), 4 m long: it may move in the plane x = const. */
const frontTop = (ff: Freeform): [number, number] => {
  const index = (at: Vec3) => ff.vertices.findIndex((v) => v.every((c, i) => Math.abs(c - at[i]) < 1e-6));
  const i = index([0, 0, 3000]);
  const j = index([4000, 0, 3000]);
  expect(Math.min(i, j)).toBeGreaterThanOrEqual(0);
  return [Math.min(i, j), Math.max(i, j)];
};

const Palette = () => {
  const palette = useStore((st) => st.palette);
  return palette ? <>{renderPalette(palette)}</> : null;
};

const notes = (): string[] => [...document.querySelectorAll('.palette-note')].map((n) => n.textContent ?? '');

describe('free form edge palette', () => {
  it('a click on an edge opens the Edge palette with Move, Add vertex and Divide', () => {
    const ff = box();
    const [a, b] = frontTop(ff);
    s().commitPick3d({ kind: 'freeformEdge', id: ff.id, a, b }, false, 120, 80);
    render(<Palette />);
    expect(document.querySelector('.palette-title')).toHaveTextContent('Edge');
    expect(screen.getAllByRole('button').map((n) => n.getAttribute('aria-label') ?? n.textContent)).toEqual(['Move', 'Add vertex', 'Divide']);
    expect(screen.getByRole('button', { name: 'Move' })).toHaveAttribute('title', 'Move: pick a base point, then the destination');
  });

  it('Add vertex and Divide give way to the split verbs; the boxes sit on the canvas, so the palette holds no field', () => {
    const ff = box();
    const [a, b] = frontTop(ff);
    s().pickFreeformEdge(ff.id, a, b, 120, 80);
    render(<Palette />);
    fireEvent.click(screen.getByRole('button', { name: 'Add vertex' }));
    expect(s().split).toMatchObject({ target: { kind: 'freeformEdge', id: ff.id, a, b } });
    expect(document.querySelector('.palette-title')).toHaveTextContent('Add vertex · edge');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(s().split).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Divide' }));
    expect(s().split).toMatchObject({ parts: 2 });
    expect(document.querySelector('.palette-title')).toHaveTextContent('Divide · edge');
    act(() => s().setDivideParts(3));
    const before = s().history.past.length;
    fireEvent.click(screen.getByRole('button', { name: 'Divide' }));
    expect(s().history.past.length).toBe(before + 1);
    expect(s().split).toBeNull();
    expect(Object.values(s().model.freeforms!)[0].vertices).toHaveLength(ff.vertices.length + 2);
  });

  it('Move asks for a base point in the 3D view, then shows one distance field; Apply commits in one undo step and the edge stays selected', () => {
    s().setViewportLayout('3d');
    const ff = box();
    const [a, b] = frontTop(ff);
    s().pickFreeformEdge(ff.id, a, b, 120, 80);
    render(<Palette />);
    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    expect(s().move).toMatchObject({ target: { kind: 'freeformEdge', id: ff.id, a, b }, base3: null });
    expect(document.querySelector('.palette-title')).toHaveTextContent('Move · edge');
    expect(notes()).toEqual(['Click a base point in the 3D view…']);
    expect(screen.queryByLabelText('Move distance')).not.toBeInTheDocument();
    expect(commandHint(s())).toBe('Move edge: click a base point');

    act(() => s().setMoveBase3d({ ray: down(2000, 0) }));
    expect(commandHint(s())).toBe('Move edge: click the destination, or type a distance');
    const field = screen.getByLabelText('Move distance') as HTMLInputElement;
    expect(document.querySelectorAll('.move-fields input')).toHaveLength(1);
    expect(notes()).toEqual(['Arrows lock a direction', 'mm · click the 3D view or Enter to apply']);
    // The cursor drives the field.
    act(() => s().moveCursor3d({ ray: east(0, 3400) }));
    expect(field.value).toBe('400');

    const before = s().history.past.length;
    fireEvent.click(screen.getByRole('button', { name: 'Apply move' }));
    expect(s().move).toBeNull();
    expect(s().history.past.length).toBe(before + 1);
    expect(only().vertices[a]).toEqual([0, 0, 3400]);
    expect(s().palette?.target).toEqual({ kind: 'freeformEdge', id: ff.id, a, b });
    expect(screen.getByRole('button', { name: 'Move' })).toBeInTheDocument();
  });

  it('a typed distance runs along the direction the edge is moving in and freezes the cursor; Enter applies it', () => {
    const ff = box();
    const [a, b] = frontTop(ff);
    s().pickFreeformEdge(ff.id, a, b, 120, 80);
    s().startMoveFreeformEdge(ff.id, a, b);
    s().setMoveBase3d({ ray: down(2000, 0) });
    s().moveCursor3d({ ray: east(0, 3400) });
    render(<Palette />);
    const field = screen.getByLabelText('Move distance') as HTMLInputElement;
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(field);
    // Focus alone leaves the cursor and the arrow lock working; the first number takes over.
    expect(s().move?.keyboard).toBe(false);
    fireEvent.change(field, { target: { value: '250' } });
    expect(s().move?.keyboard).toBe(true);
    expect(freeformEdgeMoveDelta(s().move!)).toEqual([0, 0, 250]);
    act(() => s().moveCursor3d({ ray: east(0, 3900) }));
    expect(freeformEdgeMoveDelta(s().move!)).toEqual([0, 0, 250]);
    expect(field.value).toBe('250');
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(s().move).toBeNull();
    expect(only().vertices[a]).toEqual([0, 0, 3250]);
  });

  it('an arrow lock shows in the palette; Cancel ends the move and gives the palette back', () => {
    const ff = box();
    const [a, b] = frontTop(ff);
    s().pickFreeformEdge(ff.id, a, b, 120, 80);
    s().startMoveFreeformEdge(ff.id, a, b);
    s().setMoveBase3d({ ray: down(2000, 0) });
    render(<Palette />);
    act(() => s().toggleMoveAxisLock('y'));
    expect(notes()[0]).toBe('Direction locked · tap ↑/↓ again to free');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(s().move).toBeNull();
    expect(only()).toBe(ff);
    expect(screen.getByRole('button', { name: 'Move' })).toBeInTheDocument();
  });
});

describe('move controls wording', () => {
  it('any other target keeps the plan wording and its X / Y fields', () => {
    useStore.setState({ move: { target: { kind: 'vertex', point: [1, 2] }, base: null, dx: 0, dy: 0, keyboard: false } });
    const view = render(<MoveControls label="vertex" />);
    expect(notes()).toEqual(['Click a base point in the plan…']);
    view.unmount();
    useStore.setState({ move: { target: { kind: 'vertex', point: [1, 2] }, base: [1, 2], dx: 0, dy: 0, keyboard: false } });
    render(<MoveControls label="vertex" />);
    expect(document.querySelectorAll('.move-fields input')).toHaveLength(2);
    expect(screen.queryByLabelText('Move distance')).not.toBeInTheDocument();
  });
});

describe('free form edge Properties', () => {
  it('a selected edge shows its length and nothing else; letting it go brings the free form back', () => {
    const ff = box();
    const [a, b] = frontTop(ff);
    s().pickFreeformEdge(ff.id, a, b, 120, 80);
    const { container } = render(<SelectionSettingsPanel />);
    expect([...container.querySelectorAll('.prop-card-title')].map((t) => t.textContent)).toEqual(['Edge']);
    expect(within(container).getByRole('region', { name: 'Edge' })).toHaveTextContent('Length4.00 m');
    expect(within(container).queryByLabelText('Layer')).not.toBeInTheDocument();
    cleanup();
    s().closePalette();
    const again = render(<SelectionSettingsPanel />);
    expect(within(again.container).getByRole('region', { name: 'Free form' })).toBeInTheDocument();
  });
});

describe('Move Edge tool chrome', () => {
  it('the toolbox lists Move Edge beside Push/Pull Face in the edit mode only', () => {
    expect(TOOLBOX_TOOL_IDS).toContain('model.freeformMoveEdge');
    const ff = box();
    s().exitFreeformEdit();
    const view = render(<Toolbox />);
    expect(screen.queryByRole('button', { name: /Move Edge/ })).not.toBeInTheDocument();
    view.unmount();
    s().enterFreeformEdit(ff.id);
    render(<Toolbox />);
    const names = screen.getAllByRole('button').map((n) => n.getAttribute('aria-label') ?? n.textContent ?? '');
    const at = (re: RegExp) => names.findIndex((n) => re.test(n));
    expect(at(/^To Distance/)).toBe(at(/Push\/Pull Face/) + 1);
    expect(at(/Move Edge/)).toBe(at(/Push\/Pull Face/) + 2);
    expect(screen.getByRole('button', { name: /Move Edge/ })).toBeEnabled();
  });

  it('the status bar prompts each step of the tool, and points to the 3D view from any other tile', () => {
    s().setViewportLayout('3d');
    const ff = box();
    const [a, b] = frontTop(ff);
    getCommand('model.freeformMoveEdge')!.run(s());
    expect(commandHint(s())).toBe('Move edge: click an edge');
    s().setFreeformHoverEdge({ a, b, at: [2000, 0, 3000] });
    s().pickFreeformEdge(ff.id, a, b, 10, 10);
    expect(commandHint(s())).toBe('Move edge: click the destination, or type a distance');
    s().cancelFreeformEdgeMove();

    s().setViewportLayout('2d');
    getCommand('model.freeformMoveEdge')!.run(s());
    expect(commandHint(s())).toBe(VIEW3D_EDGE_MOVE_HINT);
    expect(VIEW3D_EDGE_MOVE_HINT).toBe('Move the edge in the 3D view');
    s().pickFreeformEdge(ff.id, a, b, 10, 10);
    expect(commandHint(s())).toBe(VIEW3D_EDGE_MOVE_HINT);
  });

  it('on a sheet the tool greys out with a reason that names a 3D view', () => {
    s().setViewportLayout('2d');
    box();
    const plan = Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;
    s().showInTile(plan, { kind: 'sheet', refId: s().addSheet() });
    const cmd = getCommand('model.freeformMoveEdge')!;
    expect(isEnabled(cmd, s())).toBe(false);
    expect(cmd.disabledReason?.(s())).toBe(VIEW3D_DRAW_REASON);
  });
});
