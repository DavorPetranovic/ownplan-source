// @vitest-environment jsdom
/**
 * Free form chrome (v119): the unit palette (Edit, the shared Move / Rotate /
 * Mirror pills, Delete), the face palette that gives way to the push/pull
 * controls, the tool card, Properties, the toolbox swap, the ContextBar crumb
 * and the status prompts.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { freeformFaceArea, type Freeform, type Ray3 } from '@core/index';
import { useStore } from '@state/store';
import { SELECTION_TABLE } from '@state/selectionTable';
import { renderPalette } from '@ui/selection/palettes';
import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { Toolbox, TOOLBOX_TOOL_IDS } from '@ui/Toolbox';
import { ContextBar } from '@ui/ContextBar';
import { PUSHPULL_HINT, VIEW3D_INPUT_HINT, VIEW3D_PUSHPULL_HINT, commandHint } from '@ui/StatusBar';
import { getCommand, isEnabled } from '@ui/commands';
import { VIEW3D_DRAW_REASON } from '@ui/commands/planTools';
import { TOOL_ENUMS, initialToolDefaults, toolDefaultsFromSaved } from '@state/slices/toolDefaults';
import { PushPullControls } from '@ui/palette/shared';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const down = (x: number, y: number): Ray3 => ({ origin: [x, y, 50000], dir: [0, 0, -1] });
const click = (x: number, y: number) => s().freeformToolClick({ ray: down(x, y) });
/** The click of "pick a plane" over empty space: the active storey's floor plane. */
const pickFloor = () => click(0, 0);
const only = (): Freeform => {
  const all = Object.values(s().model.freeforms ?? {});
  expect(all).toHaveLength(1);
  return all[0];
};

/** A 4 x 3 x 3 m box drawn with the tool, left at the top level with nothing selected. */
const box = (): Freeform => {
  s().startFreeformTool();
  pickFloor();
  click(0, 0);
  click(4000, 3000);
  const face = only();
  s().cancelFreeformTool();
  s().startPushPullFreeformFace(face.id, 0);
  s().setPushPullDistance(3000);
  s().commitPushPull();
  s().exitFreeformEdit();
  return only();
};

/** The tile showing a canvas of this kind. */
const tileOf = (kind: 'plan' | '3d'): string => Object.values(s().tiles.tiles).find((t) => t.item.kind === kind)!.id;

type Bags = Record<string, Record<string, unknown>>;

const Palette = () => {
  const palette = useStore((st) => st.palette);
  return palette ? <>{renderPalette(palette)}</> : null;
};

describe('free form palette', () => {
  it('a click on a free form opens its own palette: Edit, Move, Rotate, Mirror, Delete', () => {
    const ff = box();
    expect(SELECTION_TABLE.find((e) => e.kind === 'freeform')?.paletteKind).toBe('freeform');
    s().commitPick3d({ kind: 'freeform', id: ff.id }, false, 100, 100);
    expect(s().palette?.target).toEqual({ kind: 'freeform', id: ff.id });
    expect(s().selection).toEqual({ kind: 'freeform', id: ff.id });
    render(<Palette />);
    for (const name of ['Edit', 'Move', 'Rotate', 'Mirror', 'Delete free form']) expect(screen.getByRole('button', { name })).toBeInTheDocument();
  });

  it('Edit enters the edit mode and closes the palette', () => {
    const ff = box();
    s().openPalette({ kind: 'freeform', id: ff.id }, 100, 100);
    render(<Palette />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(s().freeformEditId).toBe(ff.id);
    expect(s().palette).toBeNull();
  });

  it('Move is the shared Move command: base point, destination, every vertex carried in one undo step', () => {
    const ff = box();
    s().openPalette({ kind: 'freeform', id: ff.id }, 100, 100);
    render(<Palette />);
    const before = s().history.past.length;
    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    expect(s().move?.target).toMatchObject({ kind: 'selection' });
    expect(s().move?.base).toBeNull();
    expect(commandHint(s())).toBe('Move: click a base point, then the destination');
    s().setMoveBase([0, 0]); // the base point
    expect(commandHint(s())).toBe('Move: click the destination');
    s().moveCursor([1000, 500]);
    s().commitMove(); // the destination
    expect(s().move).toBeNull();
    expect(s().history.past.length).toBe(before + 1);
    const moved = s().model.freeforms![ff.id];
    expect(moved.vertices).toEqual(ff.vertices.map(([x, y, z]) => [x + 1000, y + 500, z]));
    expect(moved.faces).toEqual(ff.faces);
    s().undo();
    expect(s().model.freeforms![ff.id].vertices).toEqual(ff.vertices);
  });

  it('Delete removes it in one undo step', () => {
    const ff = box();
    s().openPalette({ kind: 'freeform', id: ff.id }, 100, 100);
    render(<Palette />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete free form' }));
    expect(s().model.freeforms?.[ff.id]).toBeUndefined();
    expect(s().palette).toBeNull();
    s().undo();
    expect(s().model.freeforms?.[ff.id]).toBeDefined();
  });

  it('the face palette gives way to the push/pull controls while its push/pull runs', () => {
    s().setViewportLayout('3d');
    const ff = box();
    s().enterFreeformEdit(ff.id);
    s().pickFreeformFace(ff.id, 0, 120, 80);
    render(<Palette />);
    expect(screen.queryByLabelText('Push/pull distance')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Push/pull' }));
    expect(s().pushpull?.target).toEqual({ kind: 'freeformFace', id: ff.id, face: 0 });
    expect(screen.queryByRole('button', { name: 'Push/pull' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Apply/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Cancel/ })).toBeInTheDocument();
    expect(commandHint(s())).toBe(PUSHPULL_HINT);
    // The distance sits in the box on the canvas: the palette holds the verbs only.
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(document.querySelector('.palette-note')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Cancel/ }));
    expect(s().pushpull).toBeNull();
    expect(screen.getByRole('button', { name: 'Push/pull' })).toBeInTheDocument();
  });
});

describe('push/pull controls', () => {
  it('hold Apply and Cancel only, for a plan target too; Cancel ends the push/pull even with a reference set', () => {
    s().startPushPullFreeformFace('none', 0); // no free form in edit: nothing starts
    expect(s().pushpull).toBeNull();
    useStore.setState({
      pushpull: { target: { kind: 'edge', edgeId: 'e1' }, distance: 300, keyboard: false, snap: null, ref: { point: [0, 300, 0], along: 300, side: 1 } },
    });
    render(<PushPullControls label="edge" />);
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(
      expect.arrayContaining([expect.stringMatching(/Apply/), expect.stringMatching(/Cancel/)]),
    );
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Cancel/ }));
    expect(s().pushpull).toBeNull();
  });
});

describe('free form tool card', () => {
  // Review finding 21: a face drawn in edit mode joins the free form, so its layer and status are not asked.
  it('in edit mode it reads New face and shows Shape only', () => {
    const ff = box();
    s().enterFreeformEdit(ff.id);
    getCommand('model.freeform')!.run(s());
    expect(s().freeformEditId).toBe(ff.id);
    const { container } = render(<SelectionSettingsPanel />);
    const card = container.querySelector('.prop-card') as HTMLElement;
    expect(card.querySelector('.prop-card-title')).toHaveTextContent('New face');
    expect([...card.querySelectorAll('.settings-field > span:first-child')].map((n) => n.textContent)).toEqual(['Shape']);
    expect(within(card).queryByLabelText('Layer')).not.toBeInTheDocument();
    expect(within(card).queryByLabelText('Renovation')).not.toBeInTheDocument();
  });

  // Review finding 19: the Shape value was dropped on load (no plain string passed toolDefaultsFromSaved).
  it('Shape survives a project save and load; an unknown shape falls back', () => {
    expect(toolDefaultsFromSaved({ freeform: { shape: 'polygon' } }, s().model).freeform.shape).toBe('polygon');
    for (const bad of ['circle', '', 7, null, true]) expect(toolDefaultsFromSaved({ freeform: { shape: bad } }, s().model).freeform.shape).toBe('rectangle');
    s().setFreeformShape('polygon');
    const json = s().exportJson();
    s().setFreeformShape('rectangle');
    s().loadJson(json);
    expect(s().toolDefaults.freeform.shape).toBe('polygon');
  });

  it('every string-enum tool value loads only a listed value, and every string default is listed', () => {
    const fresh = initialToolDefaults() as unknown as Bags;
    for (const [kind, slot] of Object.entries(fresh)) {
      if (kind === 'stair' || kind === 'openingType') continue; // their own load paths
      for (const [k, v] of Object.entries(slot)) if (typeof v === 'string') expect(TOOL_ENUMS[kind + '.' + k], kind + '.' + k).toContain(v);
    }
    for (const [key, values] of Object.entries(TOOL_ENUMS)) {
      const [kind, k] = key.split('.');
      for (const v of values) expect((toolDefaultsFromSaved({ [kind]: { [k]: v } }, s().model) as unknown as Bags)[kind][k], key).toBe(v);
      for (const wrong of ['no-such-value', 7, true]) {
        const bad = toolDefaultsFromSaved({ [kind]: { [k]: wrong } }, s().model) as unknown as Bags;
        expect(bad[kind][k], key).toBe(fresh[kind][k]);
      }
    }
    // A string never lands on a numeric or boolean value.
    expect(toolDefaultsFromSaved({ wall: { thickness: 'thick' }, column: { mirrored: 'yes' } }, s().model)).toEqual(initialToolDefaults());
  });

  it('shows Shape, then Layer and Renovation; Shape writes the tool default', () => {
    getCommand('model.freeform')!.run(s());
    const { container } = render(<SelectionSettingsPanel />);
    const card = container.querySelector('.prop-card') as HTMLElement;
    expect(card.querySelector('.prop-card-title')).toHaveTextContent('New free form');
    expect([...card.querySelectorAll('.settings-field > span:first-child')].map((n) => n.textContent)).toEqual(['Shape', 'Layer', 'Renovation']);
    const shape = within(card).getByLabelText('Shape') as HTMLSelectElement;
    expect(shape.value).toBe('rectangle');
    fireEvent.change(shape, { target: { value: 'polygon' } });
    expect(s().toolDefaults.freeform.shape).toBe('polygon');
    expect(s().freeformTool?.shape).toBe('polygon');
  });
});

describe('free form Properties', () => {
  it('a selected free form shows its faces, Solid or Open, and Edit enters the mode', () => {
    const ff = box();
    s().select('freeform', ff.id);
    const { container } = render(<SelectionSettingsPanel />);
    const card = within(container).getByRole('region', { name: 'Free form' });
    expect(card).toHaveTextContent('Faces6');
    expect(card).toHaveTextContent('Solid');
    expect(within(container).getByLabelText('Layer')).toBeInTheDocument();
    expect(within(container).getByLabelText('Renovation')).toBeInTheDocument();
    expect(within(container).getByLabelText('Material')).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    expect(s().freeformEditId).toBe(ff.id);
  });

  it('a single face reads Open', () => {
    s().startFreeformTool();
    pickFloor();
    click(0, 0);
    click(4000, 3000);
    const ff = only();
    s().cancelFreeformTool();
    s().exitFreeformEdit();
    s().select('freeform', ff.id);
    const { container } = render(<SelectionSettingsPanel />);
    const card = within(container).getByRole('region', { name: 'Free form' });
    expect(card).toHaveTextContent('Faces1');
    expect(card).toHaveTextContent('Open');
  });

  it('a selected face shows its area and nothing else', () => {
    const ff = box();
    s().enterFreeformEdit(ff.id);
    s().pickFreeformFace(ff.id, 0, 120, 80);
    const { container } = render(<SelectionSettingsPanel />);
    expect([...container.querySelectorAll('.prop-card-title')].map((t) => t.textContent)).toEqual(['Face']);
    const area = freeformFaceArea(ff, 0);
    expect(area).toBeCloseTo(12e6, 3);
    expect(within(container).getByRole('region', { name: 'Face' })).toHaveTextContent('Area12.00 m²');
    expect(within(container).queryByLabelText('Layer')).not.toBeInTheDocument();
    expect(within(container).queryByRole('button', { name: 'Delete free form' })).not.toBeInTheDocument();
  });
});

describe('free form edit context chrome', () => {
  it('the toolbox lists Free Form at the top level and swaps to the free form tools in edit mode', () => {
    expect(TOOLBOX_TOOL_IDS).toEqual(expect.arrayContaining(['model.freeform', 'model.freeformPushPull']));
    const ff = box();
    const view = render(<Toolbox />);
    expect(screen.getByRole('button', { name: /Free Form/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Push\/Pull Face/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Wall/ })).toBeInTheDocument();
    view.unmount();
    s().enterFreeformEdit(ff.id);
    const { container } = render(<Toolbox />);
    expect([...container.querySelectorAll('.toolbox-group-title')].map((t) => t.textContent)).toEqual(['Select', 'Free form', 'Document']);
    expect(screen.getByRole('button', { name: /Free Form/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Push\/Pull Face/ })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /^Wall/ })).not.toBeInTheDocument();
  });

  it('the ContextBar shows the Free form crumb; its close button leaves the mode', () => {
    const ff = box();
    const { container } = render(<ContextBar />);
    expect(container).toBeEmptyDOMElement();
    cleanup();
    s().enterFreeformEdit(ff.id);
    render(<ContextBar />);
    expect(document.querySelector('.crumb.current')).toHaveTextContent('Free form');
    const close = screen.getByRole('button', { name: 'Close free form' });
    expect(close).toHaveAttribute('title', 'Close free form (Esc)');
    fireEvent.click(close);
    expect(s().freeformEditId).toBeNull();
  });

  // Review finding 18: the tool takes its clicks in a 3D view only, and nothing said so.
  it('with no 3D view open the status bar points to the 3D view, and arming opens no tile', () => {
    s().setViewportLayout('2d');
    const tiles = Object.keys(s().tiles.tiles);
    getCommand('model.freeform')!.run(s());
    expect(s().freeformTool).not.toBeNull();
    expect(Object.keys(s().tiles.tiles)).toEqual(tiles);
    expect(commandHint(s())).toBe(VIEW3D_INPUT_HINT);
    expect(VIEW3D_INPUT_HINT).toBe('Draw in the 3D view');
    s().cancelFreeformTool();
    const ff = box();
    s().enterFreeformEdit(ff.id);
    getCommand('model.freeformPushPull')!.run(s());
    expect(commandHint(s())).toBe(VIEW3D_PUSHPULL_HINT);
    s().startPushPullFreeformFace(ff.id, 0);
    expect(commandHint(s())).toBe(VIEW3D_PUSHPULL_HINT);
  });

  it('arming with a plan tile focused moves focus to the open 3D tile; over the plan tile the hint points back', () => {
    s().setViewportLayout('split-h');
    const plan = tileOf('plan');
    const three = tileOf('3d');
    s().focusTile(plan);
    getCommand('model.freeform')!.run(s());
    expect(s().tiles.focusedTileId).toBe(three);
    expect(commandHint(s())).toBe('Free form: pick a plane');
    s().setHoveredTile(plan);
    expect(commandHint(s())).toBe(VIEW3D_INPUT_HINT);
    s().setHoveredTile(three);
    expect(commandHint(s())).toBe('Free form: pick a plane');
    // The cursor over no tile: the focused tile speaks.
    s().setHoveredTile(null);
    s().focusTile(plan);
    expect(s().freeformTool).not.toBeNull();
    expect(commandHint(s())).toBe(VIEW3D_INPUT_HINT);
    s().cancelFreeformTool();
    const ff = box();
    s().enterFreeformEdit(ff.id);
    getCommand('model.freeformPushPull')!.run(s());
    expect(s().tiles.focusedTileId).toBe(three);
    expect(commandHint(s())).toBe('Push/pull: click a face');
  });

  it('on a sheet both tools grey out with a reason that names a 3D view', () => {
    s().setViewportLayout('2d');
    const ff = box();
    s().enterFreeformEdit(ff.id);
    s().showInTile(tileOf('plan'), { kind: 'sheet', refId: s().addSheet() });
    for (const id of ['model.freeform', 'model.freeformPushPull']) {
      const cmd = getCommand(id)!;
      expect(isEnabled(cmd, s()), id).toBe(false);
      expect(cmd.disabledReason?.(s()), id).toBe(VIEW3D_DRAW_REASON);
    }
    expect(VIEW3D_DRAW_REASON).toBe('Focus a 3D view to draw');
  });

  it('the status bar prompts each step of the tool and of the Push/pull tool', () => {
    s().setViewportLayout('3d');
    s().startFreeformTool();
    expect(commandHint(s())).toBe('Free form: pick a plane');
    pickFloor();
    expect(commandHint(s())).toBe('Free form: click the first corner');
    click(0, 0);
    expect(commandHint(s())).toBe('Free form: click the opposite corner');
    s().setFreeformShape('polygon');
    expect(commandHint(s())).toBe('Free form: click the first corner');
    click(0, 0);
    expect(commandHint(s())).toBe('Free form: click the next point, Enter to close');
    s().cancelFreeformTool();
    s().setFreeformShape('rectangle');
    const ff = box();
    s().enterFreeformEdit(ff.id);
    getCommand('model.freeformPushPull')!.run(s());
    expect(commandHint(s())).toBe('Push/pull: click a face');
  });
});
