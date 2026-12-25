// @vitest-environment jsdom
/**
 * The stair editor (StairEditorView + StairEditorCanvas): the body of a 'stair'
 * tile. The palette's Edit verb opens it; a dimension is typed on its label and
 * commits one undo step; a value the builder refuses puts the old one back.
 * The build values (part switches in front of their sizes, the concrete
 * joints) sit in the stair's Properties card while the editor is open, and
 * write their keys from there. The drawing itself
 * (plan over section on one x, the step detail, the part colours) is read from
 * the SVG. jsdom measures nothing, so the drawing has its unmeasured size.
 * A handle drag shows a draft on every move and commits one undo step on
 * release; Escape mid-drag commits nothing. The end details (the foot and the
 * top enlarged under the section) need a tall tile, so their tests give the
 * drawing a measured size.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { StairActions } from '@ui/palette/StairActions';
import { StairEditorView } from '@ui/stairs/StairEditorView';
import { StairProperties } from '@ui/panels/ToolProperties';
import {
  DETAIL_MIN_PX,
  STAIR_EDITOR_PAD,
  STAIR_FIELD_PX,
  dimDraw,
  fieldBox,
  formatMm,
  frameOf,
  ghostReachOf,
  ghostWindowOf,
  layoutStairEditor,
  parseMm,
  pickGrip,
  toPx,
} from '@ui/stairs/stairEditorLayout';
import { handleGlobalKey, tabStaysInside } from '@ui/globalKeys';
import { STAIR_PART_COLORS } from '@render/scene3d/stairParts3d';
import { useStore } from '@state/store';
import {
  LEVEL_0_ID,
  basicStairBuilder,
  basicStairEditor,
  basicStairEndLimits,
  createPolygonProfile,
  createStair,
  stairSite,
  type Stair,
} from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const s = () => useStore.getState();
/**
 * The stair's Properties card, where the build values sit while the editor is
 * open. A test that rendered the drawing alone gets the card on first use: the
 * editor opens on the (last added) stair and its card is rendered beside it.
 */
const card = (): HTMLElement => {
  const sel = '.prop-card[aria-label="Stair"]';
  const shown = document.querySelector<HTMLElement>(sel);
  if (shown) return shown;
  const ids = Object.keys(s().model.stairs ?? {});
  const id = ids[ids.length - 1];
  act(() => s().openStairEditor(id));
  render(<StairProperties stairId={id} />);
  return document.querySelector<HTMLElement>(sel)!;
};
const panel = () => within(card());
/** A part's switch in the card's Build group. */
const partSwitch = (name: 'Tread' | 'Riser' | 'Concrete') => panel().getByRole('checkbox', { name });
/** The editor as the app shows it: open on the stair, its drawing and the stair's card with the Build group. */
const renderEditor = (id: string) => {
  s().openStairEditor(id);
  const out = render(<StairEditorView stairId={id} />);
  render(<StairProperties stairId={id} />);
  return out;
};
const params = (id: string) => s().model.stairs![id].params as Record<string, unknown>;
const past = () => s().history.past.length;

const seedStair = (): string => {
  const model = structuredClone(s().model);
  const id = createStair(model, { position: [0, 0] });
  useStore.setState({ model });
  return id;
};

/** Open the field of a dimension by its label and return it. */
const openField = (name: string): HTMLInputElement => {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${name} `) }));
  return screen.getByRole('textbox', { name }) as HTMLInputElement;
};
const type = (field: HTMLInputElement, text: string, key = 'Enter', init: KeyboardEventInit = {}) => {
  fireEvent.change(field, { target: { value: text } });
  fireEvent.keyDown(field, { key, ...init });
};

describe('stair editor: entry', () => {
  it('Edit opens the editor', () => {
    const id = seedStair();
    render(<StairActions stairId={id} />);
    const edit = screen.getByRole('button', { name: 'Edit' });
    expect(edit).toBeEnabled();
    fireEvent.click(edit);

    // The editor takes over the work area: one tile, on the stair.
    const tiles = Object.values(s().tiles.tiles);
    expect(tiles).toHaveLength(1);
    expect(s().tiles.tiles[s().tiles.focusedTileId].item).toEqual({ kind: 'stair', refId: id });
    expect(s().selectedStairId).toBe(id);
    expect(s().palette).toBeNull();
  });

  it('Edit is off for a stair this build cannot read', () => {
    const model = structuredClone(s().model);
    const future = { id: 'stair_future', name: 'Spiral', position: [0, 0], rotation: 0, builder: 'spiral', params: { radius: 900 } };
    model.stairs = { ...(model.stairs ?? {}), [future.id]: future as unknown as Stair };
    useStore.setState({ model });
    render(<StairActions stairId={future.id} />);
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
  });
});

describe('stair editor: the drawing', () => {
  it('draws the plan, the section parts in their 3D colours, the step detail and the read-out', () => {
    const id = seedStair();
    const { container } = render(<StairEditorView stairId={id} />);

    expect(container.querySelector('[data-view="plan"] polygon.se-outline')).toBeInTheDocument();
    expect(container.querySelectorAll('[data-view="plan"] line.se-line')).toHaveLength(15);
    const section = container.querySelector('[data-view="section"]')!;
    expect(section.querySelectorAll('polygon[data-part="concrete"]')).toHaveLength(1);
    expect(section.querySelectorAll('polygon[data-part="tread"]')).toHaveLength(16);
    expect(section.querySelectorAll('polygon[data-part="riser"]')).toHaveLength(16);
    for (const part of ['concrete', 'tread', 'riser'] as const) {
      expect(section.querySelector(`polygon[data-part="${part}"]`)).toHaveAttribute('fill', STAIR_PART_COLORS[part]);
    }
    // The detail repeats the section, clipped to its box; the section marks the step it enlarges.
    expect(container.querySelector('[data-view="detail"] polygon[data-part="tread"]')).toBeInTheDocument();
    expect(section.querySelector('rect.se-marker')).toBeInTheDocument();
    // The home storey is named at its floor line.
    expect(section.querySelector('text.se-level')).toHaveTextContent(s().model.levels[s().activeLevelId].name);

    // No values panel in the tile: no stepper, no Auto, no close button of its own.
    expect(screen.queryByRole('complementary')).toBeNull();
    for (const name of ['Fewer risers', 'More risers', 'Auto', 'Close stair editor', 'Hide stair values']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    // Every dimension of the scene is on the drawing; the rise is read only.
    for (const name of ['Width', 'Run', 'Going', 'Waist', 'Tread thickness', 'Riser thickness', 'Nosing']) {
      expect(screen.getByRole('button', { name: new RegExp(`^${name} `) })).toBeInTheDocument();
    }
    expect(screen.queryByRole('button', { name: /^Rise / })).toBeNull();
    // It reads as the floor to floor length. The riser count and height stand in Properties, once.
    const rise = stairSite(s().model, s().model.stairs![id]).storeyRise ?? 17 * 175;
    expect(container.querySelector('text[data-dim="rise"]')).toHaveTextContent(`Rise${formatMm(rise)}`);
    expect(container.querySelector('.se-svg')).not.toHaveTextContent(/17 x/);
    // No hint lines and no legend: the only words are the storey name and the values.
    expect(container.querySelectorAll('p, legend, .muted.small')).toHaveLength(0);
  });

  it('plan and section share x and the scale; the detail is larger and sits above the flight', () => {
    const id = seedStair();
    const stair = s().model.stairs![id];
    const scene = basicStairEditor.scene(stair.params, stairSite(s().model, stair))!;
    const l = layoutStairEditor(scene, 640, 480)!;

    expect(l.section.ox).toBe(l.plan.ox);
    expect(l.section.x0).toBe(l.plan.x0);
    expect(l.section.k).toBe(l.plan.k);
    expect(toPx(l.plan, [1_000, 0])[0]).toBeCloseTo(toPx(l.section, [1_000, 0])[0], 9);
    // The section is under the plan.
    expect(toPx(l.section, [0, scene.bounds.zMax])[1]).toBeGreaterThan(toPx(l.plan, [0, scene.bounds.yMin])[1]);
    // Everything stays inside the box.
    const [x1, y1] = toPx(l.section, [scene.bounds.xMax, scene.bounds.zMin]);
    expect(x1).toBeLessThanOrEqual(640);
    expect(y1).toBeLessThanOrEqual(480);

    const d = l.detail!;
    expect(d.frame.k).toBeGreaterThan(l.section.k);
    expect(d.box.w).toBeGreaterThanOrEqual(DETAIL_MIN_PX);
    // The box's lower right corner is above the tread under it.
    const cornerX = l.section.x0 + (d.box.x + d.box.w - l.section.ox) / l.section.k;
    const cornerZ = l.section.y0 - (d.box.y + d.box.h - l.section.oy) / l.section.k;
    const going = 250;
    const rh = scene.readout.riserHeight;
    expect(cornerZ).toBeGreaterThan((Math.floor(cornerX / going) + 1) * rh);

    // A narrow, tall tile (half a screen) has no room in the corner: the detail
    // takes a band under the section, inside the box and clear of the section.
    const n = layoutStairEditor(scene, 396, 712)!;
    const nd = n.detail!;
    expect(nd.frame.k).toBeGreaterThan(n.section.k);
    expect(nd.box.w).toBeGreaterThanOrEqual(DETAIL_MIN_PX);
    expect(nd.box.y).toBeGreaterThan(toPx(n.section, [0, scene.bounds.zMin])[1]);
    expect(nd.box.x).toBeGreaterThanOrEqual(0);
    expect(nd.box.x + nd.box.w).toBeLessThanOrEqual(396);
    expect(nd.box.y + nd.box.h).toBeLessThanOrEqual(712);
    expect(n.section.k).toBe(n.plan.k);

    // In a tile too small for it the detail is left out, and so are its dimensions.
    expect(layoutStairEditor(scene, 260, 220)!.detail).toBeNull();
    expect(layoutStairEditor(scene, 90, 60)).toBeNull();
  });

  it('a dimension line sits on the side the scene names', () => {
    const id = seedStair();
    const stair = s().model.stairs![id];
    const scene = basicStairEditor.scene(stair.params, stairSite(s().model, stair))!;
    const l = layoutStairEditor(scene, 640, 480)!;
    const dim = (name: string) => scene.dims.find((d) => d.id === name)!;

    // Width: left of the foot, read from the right.
    const width = dimDraw(l.plan, dim('width'));
    expect(width.la[0]).toBeLessThan(width.a[0]);
    expect(width.anchor).toBe('end');
    // Run: above the plan.
    const run = dimDraw(l.plan, dim('run'));
    expect(run.la[1]).toBeLessThan(run.a[1]);
    expect(run.baseline).toBe('auto');
    // Rise: right of the arrival edge.
    const rise = dimDraw(l.section, dim('rise'));
    expect(rise.la[0]).toBeGreaterThan(rise.a[0]);
    expect(rise.anchor).toBe('start');
    // Waist: on the measured line itself.
    const waist = dimDraw(l.section, dim('waist'));
    expect(waist.la).toEqual(waist.a);
    expect(waist.lb).toEqual(waist.b);
  });

  it('the drawing is a group, so its dimension buttons are exposed; the pure drawings are hidden', () => {
    const id = seedStair();
    const { container } = render(<StairEditorView stairId={id} />);
    const svg = container.querySelector('svg.se-svg')!;
    // An image would hide the buttons inside it from assistive technology.
    expect(svg).toHaveAttribute('role', 'group');
    expect(svg).toHaveAttribute('aria-label', 'Stair plan, section and step detail');
    expect(container.querySelector('[data-view="plan"]')).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelector('[data-view="detail"]')).toHaveAttribute('aria-hidden', 'true');
    for (const label of container.querySelectorAll('text.se-val.edit')) expect(label.closest('[aria-hidden]')).toBeNull();
    expect(within(svg as unknown as HTMLElement).getAllByRole('button')).toHaveLength(7);
  });
});

describe('stair editor: the typed field', () => {
  const sceneOf = (id: string) => {
    const stair = s().model.stairs![id];
    return basicStairEditor.scene(stair.params, stairSite(s().model, stair))!;
  };

  it('stays inside the drawing at every tile shape, also for a label at the edge', () => {
    const scene = sceneOf(seedStair());
    // Wide and low tiles fit by height (the Run label is at the top edge), tall and
    // narrow ones by width (the Width label is at the left edge): 640 x 480 is the unmeasured size.
    const sizes: [number, number][] = [[640, 480], [1200, 500], [900, 300], [400, 600], [300, 300], [200, 200], [420, 700], [500, 900]];
    let moved = 0;
    for (const [w, h] of sizes) {
      const l = layoutStairEditor(scene, w, h)!;
      for (const d of scene.dims.filter((x) => x.editable)) {
        const f = frameOf(l, d.view);
        if (!f) continue;
        const g = dimDraw(f, d);
        const box = fieldBox(g, w, h);
        expect(box.left, `${d.id} ${w}x${h}`).toBeGreaterThanOrEqual(0);
        expect(box.left + STAIR_FIELD_PX.w, `${d.id} ${w}x${h}`).toBeLessThanOrEqual(w);
        expect(box.top, `${d.id} ${w}x${h}`).toBeGreaterThanOrEqual(0);
        expect(box.top + STAIR_FIELD_PX.h, `${d.id} ${w}x${h}`).toBeLessThanOrEqual(h);
        // The field as the label alone would place it.
        const left = g.label[0] - (g.anchor === 'end' ? 64 : g.anchor === 'start' ? 0 : 32);
        const top = g.label[1] - (g.baseline === 'auto' ? 22 : g.baseline === 'hanging' ? 0 : 11);
        if (left < 0 || top < 0) moved++;
        // A field with room keeps that place.
        if (left >= 0 && left + 64 <= w && top >= 0 && top + 22 <= h) expect(box).toEqual({ left, top });
      }
    }
    // The cases this guards are in the list: Run cut at the top, Width cut at the left.
    expect(moved).toBeGreaterThanOrEqual(8);
  });

  it('is placed by its box in the rendered drawing', () => {
    const id = seedStair();
    render(<StairEditorView stairId={id} />);
    // Unmeasured (640 x 480): the Run label sits 14 px under the top edge, less than the field's height.
    const run = openField('Run');
    expect(run.style.top).toBe('0px');
    expect(run.style.transform).toBe('');
    fireEvent.keyDown(run, { key: 'Escape' });
    const scene = sceneOf(id);
    const l = layoutStairEditor(scene, 640, 480)!;
    const g = dimDraw(l.section, scene.dims.find((d) => d.id === 'going')!);
    const going = openField('Going');
    expect(Number.parseFloat(going.style.left)).toBeCloseTo(g.label[0] - 32, 3);
    expect(Number.parseFloat(going.style.top)).toBeCloseTo(g.label[1] - 22, 3);
  });

  it('reads one plain number and nothing else', () => {
    expect(parseMm('900')).toBe(900);
    expect(parseMm(' 262.5 ')).toBe(262.5);
    expect(parseMm('262,5')).toBe(262.5);
    expect(parseMm('0,25')).toBe(0.25);
    expect(parseMm('.5')).toBe(0.5);
    expect(parseMm('12.')).toBe(12);
    expect(parseMm('-5')).toBe(-5);
    // A comma before three digits could be a thousands mark: 1200 or 1.2.
    for (const bad of ['1,200', '1,200.5', '1.200,5', '12abc', '2500/2', 'wide', '', ' ', '1e3', '0x10', '1 200', '1,', ',5', 'Infinity', '--5']) {
      expect(parseMm(bad), bad).toBeNull();
    }
  });

  it('text that is not one plain number is refused, with nothing written', () => {
    const id = seedStair();
    render(<StairEditorView stairId={id} />);
    const before = past();
    const field = openField('Width');
    for (const bad of ['1,200', '12abc', '2500/2']) {
      type(field, bad);
      expect(params(id).width).toBe(900);
      expect(field).toHaveValue('900');
      expect(field).toHaveClass('refused');
    }
    expect(past()).toBe(before);
    type(field, '1100,5');
    expect(params(id).width).toBe(1_100.5);
    expect(past()).toBe(before + 1);
  });
});

describe('stair editor: keyboard', () => {
  const label = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name} `) });

  it('Enter or Space on a focused value opens its field', () => {
    const id = seedStair();
    render(<StairEditorView stairId={id} />);
    for (const key of ['Enter', ' ']) {
      const going = label('Going');
      going.focus();
      expect(going).toHaveFocus();
      fireEvent.keyDown(going, { key });
      const field = screen.getByRole('textbox', { name: 'Going' });
      expect(field).toHaveFocus();
      fireEvent.keyDown(field, { key: 'Escape' });
    }
    expect(params(id).going).toBe(250);
  });

  it('focus goes back to the value when its field closes by Enter or Escape', () => {
    const id = seedStair();
    render(<StairEditorView stairId={id} />);
    type(openField('Width'), '1000');
    expect(params(id).width).toBe(1_000);
    expect(screen.getByRole('button', { name: 'Width 1000' })).toHaveFocus();

    type(openField('Going'), '300', 'Escape');
    expect(params(id).going).toBe(250);
    expect(label('Going')).toHaveFocus();
    // The value in hand is not in a text field: the app keys see it as the drawing.
    expect(document.activeElement).not.toBeInstanceOf(HTMLInputElement);

    // Leaving a field for another control does not pull focus back.
    const waist = openField('Waist');
    fireEvent.change(waist, { target: { value: '180' } });
    render(<button type="button">elsewhere</button>);
    const other = screen.getByRole('button', { name: 'elsewhere' });
    other.focus();
    expect(params(id).waist).toBe(180);
    expect(other).toHaveFocus();
  });

  it('Tab is the editor\'s own while focus is inside it, and stays in the tile', () => {
    const id = seedStair();
    const { container } = render(<StairEditorView stairId={id} />);
    expect(tabStaysInside(document.body)).toBe(false);
    expect(tabStaysInside(null)).toBe(false);
    label('Width').focus();
    expect(tabStaysInside(document.activeElement)).toBe(true);

    // Past the last stop Tab starts again at the first; Shift+Tab the other way round.
    const stops = [...container.querySelectorAll<HTMLElement>('.se-tile button:not(:disabled), .se-tile input, .se-tile [tabindex="0"]')];
    const first = stops[0];
    const last = stops[stops.length - 1];
    const chip = first;
    expect(first.getAttribute('data-dim')).not.toBeNull();
    expect(stops.length).toBeGreaterThan(2);
    expect(last.getAttribute('data-dim')).not.toBeNull();
    last.focus();
    expect(fireEvent.keyDown(last, { key: 'Tab' })).toBe(false); // default prevented
    expect(first).toHaveFocus();
    expect(fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })).toBe(false);
    expect(last).toHaveFocus();
    // Between stops the browser's own Tab order applies.
    expect(fireEvent.keyDown(last, { key: 'Tab', shiftKey: true })).toBe(true);
    chip.focus();
    expect(fireEvent.keyDown(chip, { key: 'Tab' })).toBe(true);
  });

  it('Backspace after a typed value does not delete the stair', () => {
    const id = seedStair();
    s().openStairEditor(id);
    render(<StairEditorView stairId={id} />);
    const onKey = (e: KeyboardEvent) => handleGlobalKey(s(), e);
    window.addEventListener('keydown', onKey);
    try {
      type(openField('Width'), '1000');
      // The field is gone; focus is on the value, outside any text field.
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Backspace' });
      fireEvent.keyDown(document.body, { key: 'Delete' });
      expect(s().model.stairs?.[id]).toBeDefined();
      expect(params(id).width).toBe(1_000);
      expect(Object.values(s().tiles.tiles).some((t) => t.item.kind === 'stair')).toBe(true);
    } finally {
      window.removeEventListener('keydown', onKey);
    }
  });
});

describe('stair editor: typed dimensions', () => {
  it('typing a dimension commits one undo step', () => {
    const id = seedStair();
    render(<StairEditorView stairId={id} />);
    const before = past();

    const field = openField('Width');
    expect(field).toHaveValue('900');
    expect(field).toHaveFocus();
    type(field, '1000');

    expect(params(id).width).toBe(1_000);
    expect(past()).toBe(before + 1);
    expect(screen.queryByRole('textbox', { name: 'Width' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Width 1000' })).toBeInTheDocument();

    s().undo();
    expect(params(id).width).toBe(900);
    expect(past()).toBe(before);
  });

  it('a typed run sets the going; Enter on an unchanged value writes nothing', () => {
    const id = seedStair();
    render(<StairEditorView stairId={id} />);
    type(openField('Run'), '4800');
    expect(params(id).going).toBe(300);

    const before = past();
    type(openField('Going'), '300');
    expect(past()).toBe(before);
    expect(screen.queryByRole('textbox', { name: 'Going' })).toBeNull();
  });

  it('a refused value restores', () => {
    const id = seedStair();
    render(<StairEditorView stairId={id} />);
    const before = past();

    // A going under the riser plate is refused by the builder.
    const field = openField('Going');
    type(field, '10');
    expect(params(id).going).toBe(250);
    expect(past()).toBe(before);
    expect(field).toBeInTheDocument();
    expect(field).toHaveValue('250');
    expect(field).toHaveClass('refused');

    // Not a number: the same.
    type(field, 'wide');
    expect(field).toHaveValue('250');
    expect(field).toHaveClass('refused');
    expect(past()).toBe(before);

    // Typing again clears the flash; a good value is then taken.
    fireEvent.change(field, { target: { value: '26' } });
    expect(field).not.toHaveClass('refused');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(params(id).going).toBe(26);
    expect(past()).toBe(before + 1);
  });

  it('Escape cancels the field and leaves the editor open', () => {
    const id = seedStair();
    s().openStairEditor(id);
    render(<StairEditorView stairId={id} />);
    const onKey = (e: KeyboardEvent) => handleGlobalKey(s(), e);
    window.addEventListener('keydown', onKey);
    try {
      const before = past();
      type(openField('Width'), '1500', 'Escape');
      expect(screen.queryByRole('textbox', { name: 'Width' })).toBeNull();
      expect(params(id).width).toBe(900);
      expect(past()).toBe(before);
      expect(Object.values(s().tiles.tiles).some((t) => t.item.kind === 'stair')).toBe(true);

      // With no field open, Escape closes the editor.
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(Object.values(s().tiles.tiles).some((t) => t.item.kind === 'stair')).toBe(false);
    } finally {
      window.removeEventListener('keydown', onKey);
    }
  });

  it('Tab commits and moves to the next dimension, with its fresh value', () => {
    const id = seedStair();
    render(<StairEditorView stairId={id} />);
    type(openField('Going'), '300', 'Tab');
    expect(params(id).going).toBe(300);
    // After Going comes Waist; Shift+Tab goes back through Going to Run, which the new going moved.
    const waist = screen.getByRole('textbox', { name: 'Waist' });
    expect(waist).toHaveValue('150');
    fireEvent.keyDown(waist, { key: 'Tab', shiftKey: true });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Going' }), { key: 'Tab', shiftKey: true });
    expect(screen.getByRole('textbox', { name: 'Run' })).toHaveValue('4800');
  });

  it('leaving a field takes a good value and drops a refused one', () => {
    const id = seedStair();
    render(<StairEditorView stairId={id} />);
    const waist = openField('Waist');
    fireEvent.change(waist, { target: { value: '180' } });
    fireEvent.blur(waist);
    expect(params(id).waist).toBe(180);
    expect(screen.queryByRole('textbox', { name: 'Waist' })).toBeNull();

    const nosing = openField('Nosing');
    fireEvent.change(nosing, { target: { value: '-5' } });
    fireEvent.blur(nosing);
    expect(params(id).nosing).toBe(0);
    expect(screen.queryByRole('textbox', { name: 'Nosing' })).toBeNull();
  });
});

describe('stair editor: controls', () => {
  it('part switches write their key; a part switched off keeps its size, greyed', () => {
    const id = seedStair();
    const { container } = renderEditor(id);
    const before = past();

    for (const [label, key, size] of [
      ['Tread', 'treadOn', 'Tread thickness'],
      ['Riser', 'riserOn', 'Riser thickness'],
      ['Concrete', 'concreteOn', 'Waist'],
    ] as const) {
      const sw = partSwitch(label);
      expect(sw).toBeChecked();
      expect(panel().getByRole('spinbutton', { name: size })).toBeEnabled();
      fireEvent.click(sw);
      expect(params(id)[key]).toBe(false);
      expect(sw).not.toBeChecked();
      expect(panel().getByRole('spinbutton', { name: size })).toBeDisabled();
    }
    expect(past()).toBe(before + 3);
    // Every part off: the plan stays, the section has no bodies and no plate dimensions.
    expect(container.querySelectorAll('polygon.se-part')).toHaveLength(0);
    expect(container.querySelector('[data-view="plan"] polygon.se-outline')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Tread thickness / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Waist / })).toBeNull();

    fireEvent.click(partSwitch('Tread'));
    expect(params(id).treadOn).toBe(true);
    expect(screen.getByRole('button', { name: /^Tread thickness / })).toBeInTheDocument();
  });

  it('a field closes when its part is switched off', () => {
    const id = seedStair();
    renderEditor(id);
    openField('Riser thickness');
    fireEvent.click(partSwitch('Riser'));
    expect(screen.queryByRole('textbox', { name: 'Riser thickness' })).toBeNull();
  });

  it('Close in Properties closes the editor; the view draws nothing once its stair is gone', () => {
    const id = seedStair();
    const { container } = renderEditor(id);
    fireEvent.click(panel().getByRole('button', { name: 'Close stair editor' }));
    expect(Object.values(s().tiles.tiles).some((t) => t.item.kind === 'stair')).toBe(false);
    expect(s().selectedStairId).toBe(id);
    // Closed, the card offers to open it again and has no Build group.
    expect(panel().getByRole('button', { name: 'Open stair editor' })).toBeEnabled();
    expect(panel().queryByRole('checkbox', { name: 'Concrete' })).toBeNull();

    act(() => s().deleteStair(id));
    expect(container.querySelector('.se-tile')).toBeNull();
  });

  it('shows the drag draft in place of the stored parameters', () => {
    const id = seedStair();
    render(<StairEditorView stairId={id} />);
    act(() => s().setStairDraft(id, { width: 1_200 }));
    expect(screen.getByRole('button', { name: 'Width 1200' })).toBeInTheDocument();
    expect(params(id).width).toBe(900);
  });
});

describe('stair editor: handles', () => {
  /** The editor on a fresh stair, with what the drawing is laid out from (jsdom: the unmeasured 640 x 480). */
  const open = () => {
    const id = seedStair();
    const { container } = render(<StairEditorView stairId={id} />);
    const stair = s().model.stairs![id];
    const site = stairSite(s().model, stair);
    const scene = basicStairEditor.scene(stair.params, site)!;
    const layout = layoutStairEditor(scene, 640, 480)!;
    const svg = container.querySelector('svg.se-svg')!;
    const grip = (handle: string) => container.querySelector(`[data-handle="${handle}"]`);
    const gripAt = (handle: string): [number, number] => {
      const m = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(grip(handle)!.getAttribute('transform')!)!;
      return [Number(m[1]), Number(m[2])];
    };
    /** Press a handle at (300, 200) and move the pointer through the given offsets from there. */
    const press = (handle: string, init: PointerEventInit = {}) =>
      fireEvent.pointerDown(grip(handle)!, { button: 0, clientX: 300, clientY: 200, pointerId: 1, ...init });
    const moveBy = (dx: number, dy: number) => fireEvent.pointerMove(svg, { clientX: 300 + dx, clientY: 200 + dy, pointerId: 1 });
    const release = () => fireEvent.pointerUp(svg, { button: 0, pointerId: 1 });
    return { id, container, stair, site, scene, layout, svg, grip, gripAt, press, moveBy, release };
  };

  it('draws a handle on every edge the scene names, at its place', () => {
    const { container, scene, layout, grip, gripAt } = open();
    const drawn = [...container.querySelectorAll('[data-handle]')].map((g) => g.getAttribute('data-handle'));
    expect(drawn).toEqual(['width+', 'width-', 'run', 'waist', 'treadThickness', 'nosing', 'riserThickness']);
    expect(drawn).toEqual(scene.handles.map((h) => h.id));
    for (const h of scene.handles) {
      const at = toPx(frameOf(layout, h.view)!, h.at);
      expect(gripAt(h.id)[0]).toBeCloseTo(at[0], 1);
      expect(gripAt(h.id)[1]).toBeCloseTo(at[1], 1);
    }
    // Each one names what it moves and shows the cursor of its direction.
    expect(grip('width+')!.querySelector('title')).toHaveTextContent('Width');
    expect(grip('nosing')!.querySelector('title')).toHaveTextContent('Nosing');
    expect(grip('run')).toHaveStyle({ cursor: 'ew-resize' });
    expect(grip('width-')).toHaveStyle({ cursor: 'ns-resize' });
    expect(grip('waist')).toHaveStyle({ cursor: 'nwse-resize' });
  });

  it('a drag of many moves commits one history step', () => {
    const { id, stair, site, layout, container, press, moveBy, release } = open();
    const before = past();
    // The pointer goes up the screen by 40 px: the plan's far edge moves out by that much.
    const want = basicStairEditor.drag('width+', stair.params, site, 40 / layout.plan.k).width as number;
    expect(want).toBeGreaterThan(1_600);
    expect(want % 10).toBe(0);

    press('width+');
    expect(container.querySelector('.se-grip.on')).toHaveAttribute('data-handle', 'width+');
    for (const dy of [-4, -11, -19, -33, -40]) {
      moveBy(3, dy);
      expect(s().stairDraft!.id).toBe(id);
      expect(params(id).width).toBe(900);
      expect(past()).toBe(before);
    }
    expect(s().stairDraft!.params).toEqual({ ...stair.params, width: want });
    expect(screen.getByRole('button', { name: `Width ${want}` })).toBeInTheDocument();

    release();
    expect(s().stairDraft).toBeNull();
    expect(params(id).width).toBe(want);
    expect(past()).toBe(before + 1);
    expect(container.querySelector('.se-grip.on')).toBeNull();

    s().undo();
    expect(params(id).width).toBe(900);
    expect(past()).toBe(before);
  });

  it('the fit is frozen while a drag runs, so the edge stays under the pointer', () => {
    const { id, container, gripAt, press, moveBy, release } = open();
    const outlineLeft = () =>
      Number(container.querySelector('[data-view="plan"] polygon.se-outline')!.getAttribute('points')!.split(/[ ,]/)[0]);
    const [x0, y0] = gripAt('width+');
    const left0 = outlineLeft();
    const run0 = gripAt('run');

    press('width+');
    moveBy(0, -40);
    // The width is on a 10 mm grid, so the edge is within a quarter pixel of the pointer.
    expect(gripAt('width+')[0]).toBeCloseTo(x0, 1);
    expect(Math.abs(gripAt('width+')[1] - (y0 - 40))).toBeLessThan(0.3);
    // Nothing else has moved: same origin, same scale.
    expect(outlineLeft()).toBe(left0);
    expect(gripAt('run')).toEqual(run0);

    release();
    // Released: the drawing is fitted again, to the wider stair.
    const stair = s().model.stairs![id];
    const scene = basicStairEditor.scene(stair.params, stairSite(s().model, stair))!;
    const fitted = toPx(layoutStairEditor(scene, 640, 480)!.plan, scene.handles.find((h) => h.id === 'width+')!.at);
    expect(gripAt('width+')[1]).toBeCloseTo(fitted[1], 1);
    expect(outlineLeft()).not.toBe(left0);
  });

  it('a detail handle is measured at the detail scale', () => {
    const { id, stair, site, layout, press, moveBy, release } = open();
    const kd = layout.detail!.frame.k;
    expect(kd).toBeGreaterThan(layout.section.k);
    // The nosing handle goes left: 20 px in the enlarged detail.
    const want = basicStairEditor.drag('nosing', stair.params, site, 20 / kd).nosing as number;
    expect(want).toBeGreaterThan(0);
    expect(want % 5).toBe(0);
    press('nosing');
    moveBy(-20, 6);
    release();
    expect(params(id).nosing).toBe(want);
  });

  it('Esc mid-drag commits nothing', () => {
    const id = seedStair();
    s().openStairEditor(id);
    const { container } = render(<StairEditorView stairId={id} />);
    const svg = container.querySelector('svg.se-svg')!;
    const onKey = (e: KeyboardEvent) => handleGlobalKey(s(), e);
    window.addEventListener('keydown', onKey);
    try {
      const before = past();
      const stored = s().model.stairs![id].params;
      fireEvent.pointerDown(container.querySelector('[data-handle="run"]')!, { button: 0, clientX: 300, clientY: 200, pointerId: 1 });
      fireEvent.pointerMove(svg, { clientX: 360, clientY: 200, pointerId: 1 });
      expect(s().stairDraft!.params.going).toBeGreaterThan(250);

      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(s().stairDraft).toBeNull();
      expect(s().model.stairs![id].params).toBe(stored);
      expect(past()).toBe(before);
      expect(container.querySelector('.se-grip.on')).toBeNull();
      expect(screen.getByRole('button', { name: 'Run 4000' })).toBeInTheDocument();
      // The editor is still open and the stair still selected.
      expect(Object.values(s().tiles.tiles).some((t) => t.item.kind === 'stair')).toBe(true);
      expect(s().selectedStairId).toBe(id);

      // The pointer is still down: its moves and its release do nothing more.
      fireEvent.pointerMove(svg, { clientX: 420, clientY: 200, pointerId: 1 });
      expect(s().stairDraft).toBeNull();
      fireEvent.pointerUp(svg, { button: 0, pointerId: 1 });
      expect(s().model.stairs![id].params).toBe(stored);
      expect(past()).toBe(before);

      // With no drag running, Escape closes the editor.
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(Object.values(s().tiles.tiles).some((t) => t.item.kind === 'stair')).toBe(false);
    } finally {
      window.removeEventListener('keydown', onKey);
    }
  });

  it('a refused draft keeps the last valid one', () => {
    const { id, press, moveBy, release } = open();
    const before = past();
    press('width+');
    moveBy(0, -40);
    const held = s().stairDraft!.params.width as number;

    // A patch the builder refuses leaves the draft, and the drawing, as they were.
    act(() => s().setStairDraft(id, { going: -5 }));
    expect(s().stairDraft!.params).toMatchObject({ width: held, going: 250 });
    expect(screen.getByRole('button', { name: `Width ${held}` })).toBeInTheDocument();

    release();
    expect(params(id)).toMatchObject({ width: held, going: 250 });
    expect(past()).toBe(before + 1);
  });

  it('a stair whose stored values the builder refuses takes no drag', () => {
    const id = seedStair();
    // A nosing longer than the going is drawn at its limit; while it is stored the builder refuses every patch on another key.
    const model = structuredClone(s().model);
    model.stairs![id] = { ...model.stairs![id], params: { ...model.stairs![id].params, nosing: 300 } };
    useStore.setState({ model });
    const { container } = render(<StairEditorView stairId={id} />);
    const before = past();
    fireEvent.pointerDown(container.querySelector('[data-handle="width+"]')!, { button: 0, clientX: 300, clientY: 200, pointerId: 1 });
    fireEvent.pointerMove(container.querySelector('svg.se-svg')!, { clientX: 300, clientY: 150, pointerId: 1 });
    expect(s().stairDraft).toBeNull();
    fireEvent.pointerUp(container.querySelector('svg.se-svg')!, { button: 0, pointerId: 1 });
    expect(params(id)).toMatchObject({ width: 900, nosing: 300 });
    expect(past()).toBe(before);
  });

  it('a press and release without a move, and a press of another button, write nothing', () => {
    const { id, container, press, moveBy, release } = open();
    const before = past();
    press('waist');
    release();
    expect(s().stairDraft).toBeNull();
    expect(past()).toBe(before);

    press('waist', { button: 2 });
    expect(container.querySelector('.se-grip.on')).toBeNull();
    moveBy(20, 20);
    expect(s().stairDraft).toBeNull();
    release();
    expect(params(id).waist).toBe(150);
    expect(past()).toBe(before);
  });

  it('a drag starts from the value of a field that was open', () => {
    const { id, press, moveBy, release } = open();
    const waist = openField('Waist');
    fireEvent.change(waist, { target: { value: '180' } });
    press('width+');
    expect(params(id).waist).toBe(180);
    expect(screen.queryByRole('textbox', { name: 'Waist' })).toBeNull();
    moveBy(0, -40);
    release();
    expect(params(id).waist).toBe(180);
    expect(params(id).width).toBeGreaterThan(900);
  });

  it('the handles of a part go with it', () => {
    const { grip } = open();
    fireEvent.click(partSwitch('Tread'));
    expect(grip('treadThickness')).toBeNull();
    expect(grip('nosing')).toBeNull();
    expect(grip('riserThickness')).toBeInTheDocument();
    fireEvent.click(partSwitch('Concrete'));
    expect(grip('waist')).toBeNull();
    expect(grip('width+')).toBeInTheDocument();
    expect(grip('run')).toBeInTheDocument();
  });
});

/**
 * Connections of the concrete (bottom 'recess', top 'slab'), the ghost of the
 * model around the stair in the section, and the snap of a connection handle
 * to that ghost. The stair stands at the origin, unturned, on level 0, so a
 * block given by x and z is at those numbers in the section.
 */
describe('stair editor: connections, ghost and snap', () => {
  /** A block 2 m wide across the flight: x0..x1 along it, z0..z1 above level 0. */
  type Block = { x: [number, number]; z: [number, number] };

  /** A fresh stair with `patch` over its parameters and the blocks around it, in the store. */
  const seed = (patch: Record<string, unknown>, blocks: (rise: number) => Block[] = () => []): string => {
    const model = structuredClone(s().model);
    const id = createStair(model, { position: [0, 0] });
    model.stairs![id].params = { ...model.stairs![id].params, ...patch };
    const rise = basicStairEditor.scene(model.stairs![id].params, stairSite(model, model.stairs![id]))!.bounds.zMax;
    blocks(rise).forEach(({ x, z }, i) => {
      const pid = createPolygonProfile(model, [[x[0], -1_000], [x[1], -1_000], [x[1], 1_000], [x[0], 1_000]], `ghost ${i}`);
      const bid = `ghost-${i}`;
      model.extrusions[bid] = {
        id: bid,
        name: bid,
        type: 'extrudeRegion',
        outerProfileId: pid,
        holeProfileIds: [],
        height: z[1] - z[0],
        levelId: LEVEL_0_ID,
        baseOffset: z[0],
      };
    });
    useStore.setState({ model });
    return id;
  };

  /** The editor on that stair, with the fit the drawing uses (the ghost window when there is a ghost). */
  const open = (patch: Record<string, unknown>, blocks?: (rise: number) => Block[]) => {
    const id = seed(patch, blocks);
    const { container } = render(<StairEditorView stairId={id} />);
    const sceneNow = () => {
      const stair = s().model.stairs![id];
      return basicStairEditor.scene(stair.params, stairSite(s().model, stair))!;
    };
    const scene = sceneNow();
    const ghosted = container.querySelector('[data-ghost]') !== null;
    const layout = layoutStairEditor(scene, 640, 480, ghosted ? ghostWindowOf(scene.bounds) : null)!;
    const svg = container.querySelector('svg.se-svg')!;
    const grip = (handle: string) => container.querySelector(`[data-handle="${handle}"]`);
    const gripAt = (handle: string): [number, number] => {
      const m = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(grip(handle)!.getAttribute('transform')!)!;
      return [Number(m[1]), Number(m[2])];
    };
    const press = (handle: string) => fireEvent.pointerDown(grip(handle)!, { button: 0, clientX: 300, clientY: 200, pointerId: 1 });
    const moveBy = (dx: number, dy: number, init: PointerEventInit = {}) =>
      fireEvent.pointerMove(svg, { clientX: 300 + dx, clientY: 200 + dy, pointerId: 1, ...init });
    const release = () => fireEvent.pointerUp(svg, { button: 0, pointerId: 1 });
    const mark = () => container.querySelector('.se-snap');
    const draft = (key: string) => s().stairDraft?.params[key] as number | undefined;
    return { id, container, scene, sceneNow, layout, svg, grip, gripAt, press, moveBy, release, mark, draft };
  };

  const RUN = 4_000; // 16 goings of 250
  /** A floor slab from 300 past the arrival edge on, `t` thick, its top on the arrival level. */
  const slabPast = (t: number) => (rise: number): Block[] => [{ x: [RUN + 300, 6_000], z: [rise - t, rise] }];

  it('the pickers write their type in one step each and bring their handles; they go with the concrete', () => {
    const id = seedStair();
    const { container } = render(<StairEditorView stairId={id} />);
    const bottom = panel().getByRole('combobox', { name: 'Foot joint' }) as HTMLSelectElement;
    const top = panel().getByRole('combobox', { name: 'Top joint' }) as HTMLSelectElement;
    expect([...bottom.options].map((o) => o.textContent)).toEqual(['On floor', 'Set down']);
    expect([...top.options].map((o) => o.textContent)).toEqual(['To edge', 'Into slab', 'Taper to slab']);
    expect(bottom).toHaveValue('floor');
    expect(top).toHaveValue('edge');
    const grip = (handle: string) => container.querySelector(`[data-handle="${handle}"]`);
    const before = past();

    fireEvent.change(bottom, { target: { value: 'recess' } });
    expect(params(id).bottomType).toBe('recess');
    expect(past()).toBe(before + 1);
    expect(grip('bottomDrop')).toBeInTheDocument();
    expect(grip('bottomDrop')!.querySelector('title')).toHaveTextContent('Set-down depth');
    expect(screen.getByRole('button', { name: 'Set-down depth 50' })).toBeInTheDocument();

    fireEvent.change(top, { target: { value: 'slab' } });
    expect(params(id).topType).toBe('slab');
    expect(past()).toBe(before + 2);
    for (const handle of ['topDrop', 'topThickness', 'topLength']) expect(grip(handle)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Slab length 400' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Slab thickness 200' })).toBeInTheDocument();
    // A slab piece on the arrival level reads a drop of 0 beside its handle: the size can be typed there.
    expect(screen.getByRole('button', { name: 'Slab drop 0' })).toBeInTheDocument();

    // A typed size is one more step; the other end is untouched.
    type(openField('Slab length'), '600');
    expect(params(id)).toMatchObject({ topLength: 600, bottomType: 'recess', bottomDrop: 50 });
    expect(past()).toBe(before + 3);
    type(openField('Slab drop'), '20');
    expect(params(id)).toMatchObject({ topDrop: 20, topLength: 600 });
    expect(past()).toBe(before + 4);
    expect(screen.getByRole('button', { name: 'Slab drop 20' })).toBeInTheDocument();

    act(() => {
      s().undo();
      s().undo();
      s().undo();
    });
    expect(params(id).topType).toBe('edge');
    expect(top).toHaveValue('edge');
    expect(grip('topLength')).toBeNull();
    expect(grip('bottomDrop')).toBeInTheDocument();
    fireEvent.change(bottom, { target: { value: 'floor' } });
    expect(grip('bottomDrop')).toBeNull();

    // Concrete off: nothing to connect. The picked types stay stored.
    fireEvent.change(top, { target: { value: 'slab' } });
    fireEvent.click(partSwitch('Concrete'));
    expect(panel().queryByRole('combobox', { name: 'Foot joint' })).toBeNull();
    expect(panel().queryByRole('combobox', { name: 'Top joint' })).toBeNull();
    expect(grip('topLength')).toBeNull();
    expect(params(id).topType).toBe('slab');
    fireEvent.click(partSwitch('Concrete'));
    expect(panel().getByRole('combobox', { name: 'Top joint' })).toHaveValue('slab');
  });

  it('the Tab round of the tile is the drawing\'s values; the joint pickers sit in Properties', () => {
    const id = seedStair();
    const { container } = render(<StairEditorView stairId={id} />);
    const stops = [...container.querySelectorAll<HTMLElement>('.se-tile button:not(:disabled), .se-tile input, .se-tile select, .se-tile [tabindex="0"]')];
    expect(stops.length).toBeGreaterThan(0);
    for (const el of stops) expect(el.getAttribute('data-dim')).not.toBeNull();
    expect(container.querySelector('.se-tile select')).toBeNull();
    // The pickers are in the card, in reading order after the parts.
    const names = [...card().querySelectorAll<HTMLElement>('input, select')].map((el) => el.getAttribute('aria-label'));
    const at = (n: string) => names.indexOf(n);
    expect(at('Waist')).toBeGreaterThan(at('Concrete'));
    expect(at('Foot joint')).toBeGreaterThan(at('Waist'));
    expect(at('Top joint')).toBeGreaterThan(at('Foot joint'));
    expect(params(id).topType).toBe('edge');
  });

  it('the ghost is drawn grey behind the parts of the section, clipped to its window, and not in the detail', () => {
    const { container, scene, layout } = open({}, (rise) => [
      { x: [RUN, 6_000], z: [rise - 200, rise] }, // the arrival slab, past the window
      { x: [-400, -200], z: [0, rise] }, // a wall across the foot
    ]);
    const section = container.querySelector('[data-view="section"]')!;
    const ghost = section.firstElementChild!;
    expect(ghost).toHaveAttribute('data-ghost');
    expect(ghost).toHaveAttribute('aria-hidden', 'true');
    // One path per cut solid, so two solids that cross do not cancel each other.
    const paths = [...ghost.querySelectorAll('path.se-ghost')];
    expect(paths).toHaveLength(2);
    for (const p of paths) expect(p).toHaveAttribute('fill-rule', 'evenodd');
    // Before the parts: they are drawn over it.
    const part = section.querySelector('polygon.se-part')!;
    expect(ghost.compareDocumentPosition(part) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector('[data-view="detail"] .se-ghost')).toBeNull();
    expect(container.querySelector('[data-view="plan"] .se-ghost')).toBeNull();

    // The slab's corner under the arrival edge is where the section puts it.
    const rise = scene.bounds.zMax;
    const corner = toPx(layout.section, [RUN, rise - 200]);
    const points = paths.flatMap((p) => [...p.getAttribute('d')!.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]));
    expect(points.some(([x, y]) => Math.abs(x - corner[0]) < 0.02 && Math.abs(y - corner[1]) < 0.02)).toBe(true);
    // The slab runs on to x = 6000; the clip stops it at the window.
    const win = ghostWindowOf(scene.bounds);
    const clip = ghost.querySelector('clipPath rect')!;
    const [cx, cy] = toPx(layout.section, [win.xMin, win.zMax]);
    expect(Number(clip.getAttribute('x'))).toBeCloseTo(cx, 6);
    expect(Number(clip.getAttribute('y'))).toBeCloseTo(cy, 6);
    expect(Number(clip.getAttribute('width'))).toBeCloseTo((win.xMax - win.xMin) * layout.section.k, 6);
    expect(Math.max(...points.map((p) => p[0]))).toBeGreaterThan(cx + Number(clip.getAttribute('width')));
    expect(ghost.querySelector('g[clip-path]')!.getAttribute('clip-path')).toBe(`url(#${clip.parentElement!.id})`);
    // It takes no pointer: there is no handler and no title in it.
    expect(ghost.querySelectorAll('title')).toHaveLength(0);
  });

  it('a stair with nothing around it has no ghost, and one on a hidden layer gives none', () => {
    const alone = open({ topType: 'slab' });
    expect(alone.container.querySelector('[data-ghost]')).toBeNull();
    cleanup();
    useStore.setState(INITIAL_STATE, true);

    const { id, container } = open({ topType: 'slab' }, slabPast(200));
    expect(container.querySelectorAll('path.se-ghost')).toHaveLength(1);
    // The stair itself is never in its own ghost.
    expect(container.querySelectorAll('[data-ghost] path')).toHaveLength(1);
    act(() => {
      const model = structuredClone(s().model);
      model.layers.g = { id: 'g', name: 'Ghost' };
      model.extrusions['ghost-0'].layerId = 'g';
      useStore.setState({ model, hiddenLayerIds: { g: true } });
    });
    expect(container.querySelector('[data-ghost]')).toBeNull();
    expect(s().model.stairs![id]).toBeDefined();
  });

  it('without a ghost window the fit is the one of the stair alone; with it plan and section still share x and the scale', () => {
    const id = seedStair();
    const stair = s().model.stairs![id];
    const scene = basicStairEditor.scene(stair.params, stairSite(s().model, stair))!;
    const b = scene.bounds;
    const pad = STAIR_EDITOR_PAD;

    // The fit of the stair alone, from its own numbers.
    const alone = layoutStairEditor(scene, 640, 480)!;
    const availW = 640 - pad.left - pad.right;
    const availH = 480 - pad.top - pad.gap - pad.bottom;
    const k = Math.min(availW / (b.xMax - b.xMin), availH / (b.yMax - b.yMin + b.zMax - b.zMin));
    const left = pad.left + (availW - (b.xMax - b.xMin) * k) / 2;
    const top = pad.top + (availH - (b.yMax - b.yMin + b.zMax - b.zMin) * k) / 2;
    expect(alone.plan).toEqual({ ox: left, oy: top, x0: b.xMin, y0: b.yMax, k });
    expect(alone.section).toEqual({ ox: left, oy: top + (b.yMax - b.yMin) * k + pad.gap, x0: b.xMin, y0: b.zMax, k });
    for (const [w, h] of [[640, 480], [396, 712], [260, 220], [1_200, 500]] as const) {
      const base = layoutStairEditor(scene, w, h);
      expect(layoutStairEditor(scene, w, h, null)).toEqual(base);
      // A window inside the stair's own drawing adds nothing.
      expect(layoutStairEditor(scene, w, h, { xMin: 0, xMax: 100, zMin: 0, zMax: 100 })).toEqual(base);
    }

    const win = ghostWindowOf(b);
    expect(win).toEqual({ xMin: b.xMin - 350, xMax: b.xMax + 350, zMin: b.zMin - 450, zMax: b.zMax + 150 });
    for (const [w, h] of [[640, 480], [396, 712], [1_200, 500]] as const) {
      const l = layoutStairEditor(scene, w, h, win)!;
      expect(l.section.ox).toBe(l.plan.ox);
      expect(l.section.x0).toBe(l.plan.x0);
      expect(l.section.k).toBe(l.plan.k);
      expect(l.plan.x0).toBe(win.xMin);
      expect(l.section.y0).toBe(win.zMax);
      // The drawing is smaller, by a fifth or so.
      const k0 = layoutStairEditor(scene, w, h)!.section.k;
      expect(l.section.k).toBeLessThan(k0);
      expect(l.section.k).toBeGreaterThan(0.72 * k0);
      // The whole window is inside the box, under the plan.
      const [x0, y0] = toPx(l.section, [win.xMin, win.zMax]);
      const [x1, y1] = toPx(l.section, [win.xMax, win.zMin]);
      expect(x0).toBeGreaterThanOrEqual(0);
      expect(x1).toBeLessThanOrEqual(w);
      expect(y1).toBeLessThanOrEqual(h);
      expect(y0).toBeGreaterThan(toPx(l.plan, [0, b.yMin])[1]);
    }
  });

  it('the detail box does not cover a stair part with a ghost present', () => {
    const flights: Record<string, unknown>[] = [
      {},
      { bottomType: 'recess', topType: 'slab' },
      { topType: 'slab', topLength: 1_200, topThickness: 300 },
      { risers: 9, going: 300 },
      { risers: 6, going: 250, bottomType: 'recess', bottomDrop: 150 },
      { risers: 22, going: 230, nosing: 25 },
    ];
    let corner = 0;
    for (const patch of flights) {
      const id = seed(patch);
      const stair = s().model.stairs![id];
      const p = basicStairBuilder.parse(stair.params)!;
      const scene = basicStairEditor.scene(stair.params, stairSite(s().model, stair))!;
      const rh = scene.readout.riserHeight;
      for (const [w, h] of [[640, 480], [900, 700], [1_200, 500], [500, 420]] as const) {
        const l = layoutStairEditor(scene, w, h, ghostWindowOf(scene.bounds))!;
        const d = l.detail;
        if (!d) continue;
        const name = `${JSON.stringify(patch)} ${w}x${h}`;
        expect(d.frame.k, name).toBeGreaterThan(l.section.k);
        // No corner of a part is under the box.
        for (const shape of scene.section.shapes) {
          for (const ring of shape.rings) {
            for (const v of ring) {
              const [x, y] = toPx(l.section, v);
              const inside = x > d.box.x + 0.01 && x < d.box.x + d.box.w - 0.01 && y > d.box.y + 0.01 && y < d.box.y + d.box.h - 0.01;
              expect(inside, `${name} ${shape.part} ${v}`).toBe(false);
            }
          }
        }
        // In the corner above the flight (not in a band under the section) the box's
        // lower right corner is above the tread under it.
        if (d.box.y > toPx(l.section, [0, scene.bounds.zMin])[1]) continue;
        corner++;
        expect(d.box.x, name).toBeCloseTo(l.section.ox, 9);
        expect(d.box.y, name).toBeCloseTo(l.section.oy, 9);
        const cornerX = l.section.x0 + (d.box.x + d.box.w - l.section.ox) / l.section.k;
        const cornerZ = l.section.y0 - (d.box.y + d.box.h - l.section.oy) / l.section.k;
        const step = Math.min(Math.max(Math.floor((cornerX + p.nosing) / p.going), -1), p.risers - 2);
        expect(cornerZ, name).toBeGreaterThan((step + 1) * rh);
      }
      useStore.setState(INITIAL_STATE, true);
    }
    expect(corner).toBeGreaterThanOrEqual(8);
  });

  it('draws a handle on every edge of a connected stair, at its place in the fit with the ghost', () => {
    const { container, scene, layout, grip, gripAt } = open({ bottomType: 'recess', topType: 'slab', topDrop: 40 }, slabPast(200));
    const drawn = [...container.querySelectorAll('[data-handle]')].map((g) => g.getAttribute('data-handle'));
    expect(drawn).toEqual(scene.handles.map((h) => h.id));
    expect(drawn).toEqual(
      ['width+', 'width-', 'run', 'waist', 'bottomDrop', 'topDrop', 'topThickness', 'topLength', 'treadThickness', 'nosing', 'riserThickness'],
    );
    for (const h of scene.handles) {
      const at = toPx(frameOf(layout, h.view)!, h.at);
      expect(gripAt(h.id)[0], h.id).toBeCloseTo(at[0], 1);
      expect(gripAt(h.id)[1], h.id).toBeCloseTo(at[1], 1);
    }
    expect(grip('topLength')).toHaveStyle({ cursor: 'ew-resize' });
    expect(grip('topThickness')).toHaveStyle({ cursor: 'ns-resize' });
    expect(grip('topDrop')!.querySelector('title')).toHaveTextContent('Slab drop');
    expect(screen.getByRole('button', { name: 'Slab drop 40' })).toBeInTheDocument();
  });

  it('the arrival storey is named past the end of its line when the slab length is measured on it', () => {
    const withLevel = (patch: Record<string, unknown>, name = 'Level 1') => {
      const id = seed(patch);
      const model = structuredClone(s().model);
      model.levels['level-1'] = { id: 'level-1', name, elevation: 3_040 };
      useStore.setState({ model });
      const { container } = render(<StairEditorView stairId={id} />);
      const stair = s().model.stairs![id];
      const scene = basicStairEditor.scene(stair.params, stairSite(s().model, stair))!;
      const end = toPx(layoutStairEditor(scene, 640, 480)!.section, scene.section.floors[1][1]);
      const label = [...container.querySelectorAll('[data-view="section"] text.se-level')].find((t) => t.textContent === name)!;
      return { label, end };
    };
    // To edge: over the line, read back from its end, as before.
    const edge = withLevel({});
    expect(edge.label).toHaveAttribute('text-anchor', 'end');
    expect(Number(edge.label.getAttribute('x'))).toBeCloseTo(edge.end[0], 6);
    cleanup();
    useStore.setState(INITIAL_STATE, true);

    // Into slab: the slab length stands over the line, so the name starts after it.
    const slab = withLevel({ topType: 'slab' });
    expect(slab.label).toHaveAttribute('text-anchor', 'start');
    expect(Number(slab.label.getAttribute('x'))).toBeCloseTo(slab.end[0] + 4, 6);
    expect(Number(slab.label.getAttribute('y'))).toBeCloseTo(slab.end[1] - 5, 6);
    cleanup();
    useStore.setState(INITIAL_STATE, true);

    // A name too long for the room past the line stays where it was: never cut off at the edge.
    const long = withLevel({ topType: 'slab' }, 'Upper ground floor mezzanine');
    expect(long.label).toHaveAttribute('text-anchor', 'end');
    expect(Number(long.label.getAttribute('x'))).toBeCloseTo(long.end[0], 6);
  });

  it('a drag ending near a ghost soffit commits exactly its thickness, in one step, and shows the snap mark', () => {
    // A slab 187.3 thick: no free drag on the 5 mm grid gives that.
    const { id, layout, press, moveBy, release, mark, draft, gripAt } = open({ topType: 'slab' }, slabPast(187.3));
    const before = past();
    const mmPerPx = 1 / layout.section.k;
    // The app's reach of 12 px is over 100 mm here; the handle holds it to 25 mm,
    // still well over the 12.7 mm between the two soffits.
    expect(s().snapTolerance * mmPerPx).toBeGreaterThan(100);

    press('topThickness');
    expect(mark()).toBeNull();
    // A press that has not left the dead zone moves nothing and snaps nothing.
    moveBy(0, -1);
    expect(s().stairDraft).toBeNull();
    expect(mark()).toBeNull();
    for (const [dx, dy] of [[3, -2], [1, 0], [-2, -1], [0, -1]]) {
      moveBy(dx, dy);
      expect(draft('topThickness')).toBe(187.3);
      expect(params(id).topThickness).toBe(200);
      expect(past()).toBe(before);
      expect(mark()).toHaveAttribute('data-snap', 'edge');
    }
    // The mark is a cross on the handle, and takes no part in the keyboard round.
    const [hx, hy] = gripAt('topThickness');
    expect(mark()!.querySelector('path')!.getAttribute('d')).toMatch(new RegExp(`^M${(hx - 7).toFixed(2)},${(hy - 7).toFixed(2)}l14,14m`));
    expect(mark()).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByRole('button', { name: 'Slab thickness 187.3' })).toBeInTheDocument();

    // Out of reach the handle is on its grid again.
    moveBy(0, 14);
    expect(draft('topThickness')! % 5).toBe(0);
    expect(draft('topThickness')).toBeGreaterThan(330);
    expect(mark()).toBeNull();

    moveBy(0, -1);
    release();
    expect(s().stairDraft).toBeNull();
    expect(params(id).topThickness).toBe(187.3);
    expect(past()).toBe(before + 1);
    expect(mark()).toBeNull();
    s().undo();
    expect(params(id).topThickness).toBe(200);
  });

  it('with Ctrl held the same drag moves on the grid and shows no mark; the key works with the pointer at rest', () => {
    const { id, layout, press, moveBy, release, mark, draft } = open({ topType: 'slab' }, slabPast(187.3));
    const before = past();
    const free = Math.round((200 - 1 / layout.section.k) / 5) * 5;
    expect(free).toBe(190);

    press('topThickness');
    // Four pixels sideways take the press out of the dead zone; the handle travels in z only.
    moveBy(4, -1, { ctrlKey: true });
    expect(draft('topThickness')).toBe(free);
    expect(mark()).toBeNull();
    // Cmd is the same key on a Mac.
    moveBy(4, -1, { metaKey: true });
    expect(draft('topThickness')).toBe(free);
    expect(mark()).toBeNull();

    // Letting go of the key catches the handle at once; pressing it frees it again.
    fireEvent.keyUp(document.body, { key: 'Control' });
    expect(draft('topThickness')).toBe(187.3);
    expect(mark()).not.toBeNull();
    fireEvent.keyDown(document.body, { key: 'Control', ctrlKey: true });
    expect(draft('topThickness')).toBe(free);
    expect(mark()).toBeNull();

    moveBy(4, -1, { ctrlKey: true });
    release();
    expect(params(id).topThickness).toBe(free);
    expect(past()).toBe(before + 1);

    // Before the first move the key has nothing to move: a press and a release write nothing.
    press('topThickness');
    fireEvent.keyDown(document.body, { key: 'Control', ctrlKey: true });
    fireEvent.keyUp(document.body, { key: 'Control' });
    expect(s().stairDraft).toBeNull();
    release();
    expect(past()).toBe(before + 1);
  });

  it('a corner beside the handle catches it too: the slab length goes to the stairwell edge', () => {
    // A thin slab whose edge is 437.3 past the arrival edge; the length handle travels under it.
    const { id, scene, layout, press, moveBy, release, mark, draft } = open(
      { topType: 'slab' },
      (rise) => [{ x: [RUN + 437.3, 6_000], z: [rise - 80, rise] }],
    );
    const before = past();
    press('topLength');
    moveBy(3, 0);
    expect(draft('topLength')).toBe(437.3);
    expect(mark()).toHaveAttribute('data-snap', 'vertex');
    // A square on the corner the handle lines up with, and a dashed guide to it.
    const rise = scene.bounds.zMax;
    const [vx, vy] = toPx(layout.section, [RUN + 437.3, rise - 80]);
    const square = mark()!.querySelector('rect')!;
    expect(Number(square.getAttribute('x')) + 3.5).toBeCloseTo(vx, 1);
    expect(Number(square.getAttribute('y')) + 3.5).toBeCloseTo(vy, 1);
    expect(Number(square.getAttribute('width'))).toBe(7);
    const guide = mark()!.querySelector('line.se-snap-guide')!;
    expect(Number(guide.getAttribute('x2'))).toBeCloseTo(vx, 1);
    expect(Number(guide.getAttribute('x1'))).toBeCloseTo(vx, 1);
    release();
    expect(params(id).topLength).toBe(437.3);
    expect(past()).toBe(before + 1);
  });

  it('a snap stopped by a limit shows no mark', () => {
    // A slab 100 thick: thinner than the slab piece can be drawn.
    const { id, layout, press, moveBy, release, mark, draft } = open({ topType: 'slab' }, slabPast(100));
    const stair = s().model.stairs![id];
    const min = basicStairEndLimits(basicStairBuilder.parse(stair.params)!, stairSite(s().model, stair))!.topThicknessMin;
    expect(min).toBeGreaterThan(101);
    expect(min).toBeLessThan(200);

    press('topThickness');
    // The pointer is within reach of the ghost soffit, 100 under the arrival level.
    const px = Math.round(100 * layout.section.k);
    moveBy(0, -px);
    expect(Math.abs(100 - px / layout.section.k)).toBeLessThan(s().snapTolerance / layout.section.k);
    expect(draft('topThickness')).toBeCloseTo(min, 9);
    expect(mark()).toBeNull();
    release();
    expect(params(id).topThickness).toBeCloseTo(min, 9);
  });

  it('a handle that does not snap, a reach of 0 and a stair without a ghost move on the grid', () => {
    // The waist handle crosses nothing it could be caught by: it has no snap.
    const first = open({ topType: 'slab' }, slabPast(187.3));
    first.press('waist');
    first.moveBy(4, 7);
    expect(first.draft('waist')! % 5).toBe(0);
    expect(first.draft('waist')).toBeGreaterThan(150);
    expect(first.mark()).toBeNull();
    // Dropped: a deeper waist would raise the smallest thickness of the slab piece.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(s().stairDraft).toBeNull();

    // Snap switched off in the app.
    act(() => useStore.setState({ snapTolerance: 0 }));
    first.press('topThickness');
    first.moveBy(4, -1);
    expect(first.draft('topThickness')).toBe(190);
    expect(first.mark()).toBeNull();
    first.release();
    cleanup();
    useStore.setState(INITIAL_STATE, true);

    const alone = open({ topType: 'slab' });
    alone.press('topThickness');
    alone.moveBy(4, -1);
    expect(alone.draft('topThickness')! % 5).toBe(0);
    expect(alone.mark()).toBeNull();
    alone.release();
  });

  it('Esc mid-drag drops the snapped draft and clears the mark', () => {
    const id = seed({ topType: 'slab' }, slabPast(187.3));
    s().openStairEditor(id);
    const { container } = render(<StairEditorView stairId={id} />);
    const svg = container.querySelector('svg.se-svg')!;
    const onKey = (e: KeyboardEvent) => handleGlobalKey(s(), e);
    window.addEventListener('keydown', onKey);
    try {
      const before = past();
      fireEvent.pointerDown(container.querySelector('[data-handle="topThickness"]')!, { button: 0, clientX: 300, clientY: 200, pointerId: 1 });
      fireEvent.pointerMove(svg, { clientX: 304, clientY: 199, pointerId: 1 });
      expect(s().stairDraft!.params.topThickness).toBe(187.3);
      expect(container.querySelector('.se-snap')).not.toBeNull();

      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(s().stairDraft).toBeNull();
      expect(container.querySelector('.se-snap')).toBeNull();
      expect(container.querySelector('.se-grip.on')).toBeNull();
      expect(params(id).topThickness).toBe(200);
      expect(past()).toBe(before);
      expect(Object.values(s().tiles.tiles).some((t) => t.item.kind === 'stair')).toBe(true);

      // The pointer is still down: its moves, the suspend key and its release do nothing more.
      fireEvent.pointerMove(svg, { clientX: 300, clientY: 198, pointerId: 1 });
      fireEvent.keyDown(document.body, { key: 'Control', ctrlKey: true });
      expect(s().stairDraft).toBeNull();
      expect(container.querySelector('.se-snap')).toBeNull();
      fireEvent.pointerUp(svg, { button: 0, pointerId: 1 });
      expect(past()).toBe(before);
    } finally {
      window.removeEventListener('keydown', onKey);
    }
  });

  it('the fit is frozen while a drag runs, the ghost with it', () => {
    const { id, container, layout, sceneNow, gripAt, press, moveBy, release } = open({ topType: 'slab' }, slabPast(200));
    const ghostPath = () => container.querySelector('path.se-ghost')!.getAttribute('d');
    const d0 = ghostPath();
    const run0 = gripAt('run');
    const [x0, y0] = gripAt('topLength');

    // The slab piece grows past its own drawing: unfrozen, the fit would shrink.
    press('topLength');
    moveBy(60, 2, { ctrlKey: true });
    const length = s().stairDraft!.params.topLength as number;
    expect(length).toBeGreaterThan(1_000);
    expect(length % 5).toBe(0);
    expect(ghostPath()).toBe(d0);
    expect(gripAt('run')).toEqual(run0);
    // The end face is under the pointer, within its 5 mm grid.
    expect(Math.abs(gripAt('topLength')[0] - (x0 + 60))).toBeLessThan(2.5 * layout.section.k + 0.01);
    expect(gripAt('topLength')[1]).toBeCloseTo(y0, 1);

    release();
    expect(params(id).topLength).toBe(length);
    // Released: fitted again, to the longer piece and its wider ghost window.
    const scene = sceneNow();
    const fitted = layoutStairEditor(scene, 640, 480, ghostWindowOf(scene.bounds))!;
    expect(fitted.section.k).toBeLessThan(layout.section.k);
    const at = toPx(fitted.section, scene.handles.find((h) => h.id === 'topLength')!.at);
    expect(gripAt('topLength')[0]).toBeCloseTo(at[0], 1);
    expect(ghostPath()).not.toBe(d0);
    expect(gripAt('run')).not.toEqual(run0);
  });

  /** A floor slab 200 thick under the foot: its top on the home level, its soffit 200 under it. */
  const floorSlab = (): Block[] => [{ x: [-1_500, 2_500], z: [-200, 0] }];

  it('a click on a connection handle changes nothing, also with a ghost edge a few pixels away', () => {
    // The set-down is 50 deep: the slab top is 50 mm above the handle, well inside the reach.
    const { id, layout, press, moveBy, release, mark } = open({ bottomType: 'recess' }, floorSlab);
    expect(50 * layout.section.k).toBeLessThan(s().snapTolerance);
    const before = past();
    press('bottomDrop');
    // The jitter of a hand: a pixel or two, in any direction.
    for (const [dx, dy] of [[0, 1], [1, -1], [-2, 0], [0, -2], [2, 2]]) {
      moveBy(dx, dy);
      expect(s().stairDraft).toBeNull();
      expect(mark()).toBeNull();
    }
    release();
    expect(params(id).bottomDrop).toBe(50);
    expect(past()).toBe(before);
  });

  it('between two ghost edges the set-down drags to free values; it is caught only near an edge', () => {
    const { id, layout, press, moveBy, release, mark, draft } = open({ bottomType: 'recess' }, floorSlab);
    const stair = s().model.stairs![id];
    const site = stairSite(s().model, stair);
    const k = layout.section.k;
    // The app's reach alone would cover everything between the slab top (0) and its soffit (200).
    expect(s().snapTolerance / k).toBeGreaterThan(100);
    const free = (dy: number) => basicStairEditor.drag('bottomDrop', stair.params, site, dy / k).bottomDrop as number;

    press('bottomDrop');
    // Down the screen: deeper. No Ctrl held. Every stop here is more than 30 mm from the soffit (150 mm of travel).
    const stops = [4, 5, 6, 7, 8, 9, 10].filter((dy) => Math.abs(150 - dy / k) > 30);
    expect(stops.length).toBeGreaterThanOrEqual(4);
    for (const dy of stops) {
      moveBy(0, dy);
      expect(draft('bottomDrop'), `${dy} px`).toBe(free(dy));
      expect(draft('bottomDrop')! % 5).toBe(0);
      expect(draft('bottomDrop')).toBeGreaterThan(50);
      expect(draft('bottomDrop')).toBeLessThan(200);
      expect(mark()).toBeNull();
    }
    // Up towards the slab top, still free of it.
    moveBy(3, -2);
    expect(draft('bottomDrop')).toBe(free(-2));
    expect(draft('bottomDrop')).toBeGreaterThan(0);
    expect(mark()).toBeNull();

    // Within 25 mm of the soffit the handle goes onto it; likewise onto the slab top.
    const toSoffit = Math.round(150 * k);
    expect(Math.abs(150 - toSoffit / k)).toBeLessThan(25);
    moveBy(0, toSoffit);
    expect(draft('bottomDrop')).toBe(200);
    expect(mark()).toHaveAttribute('data-snap', 'edge');
    const toTop = Math.round(50 * k);
    moveBy(0, -toTop);
    expect(draft('bottomDrop')).toBe(0);
    expect(mark()).toHaveAttribute('data-snap', 'edge');

    moveBy(0, 6);
    release();
    expect(params(id).bottomDrop).toBe(free(6));
  });

  it('where two targets overlap, a press on a mark drags that mark, whichever target is on top', () => {
    let overlapping = 0;
    for (const topThickness of [140, 150, 200]) {
      const { container, grip, gripAt, svg, draft } = open({ topType: 'slab', topThickness });
      const thick = gripAt('topThickness');
      const length = gripAt('topLength');
      const gap = Math.hypot(thick[0] - length[0], thick[1] - length[1]);
      // The length handle is drawn last: inside its 9 px target it is the element under the pointer.
      const top = gap <= 9 ? 'topLength' : 'topThickness';
      if (gap <= 9) overlapping++;
      fireEvent.pointerDown(grip(top)!, { button: 0, clientX: thick[0], clientY: thick[1], pointerId: 1 });
      expect(container.querySelector('.se-grip.on'), `${topThickness}`).toHaveAttribute('data-handle', 'topThickness');
      fireEvent.pointerMove(svg, { clientX: thick[0] + 4, clientY: thick[1] + 6, pointerId: 1 });
      expect(draft('topThickness'), `${topThickness}`).toBeGreaterThan(topThickness);
      expect(draft('topLength')).toBe(400);
      fireEvent.keyDown(document.body, { key: 'Escape' });

      // A press on the length mark is still the length.
      fireEvent.pointerDown(grip('topLength')!, { button: 0, clientX: length[0], clientY: length[1], pointerId: 1 });
      expect(container.querySelector('.se-grip.on')).toHaveAttribute('data-handle', 'topLength');
      fireEvent.keyDown(document.body, { key: 'Escape' });
      cleanup();
      useStore.setState(INITIAL_STATE, true);
    }
    expect(overlapping).toBeGreaterThanOrEqual(1);

    // The rule on its own: the nearest mark inside the pressed target; a press outside it (no place given) keeps the target.
    const at: [number, number][] = [[100, 100], [106, 100], [300, 300]];
    expect(pickGrip(1, at, 101, 100, 9)).toBe(0);
    expect(pickGrip(1, at, 104, 100, 9)).toBe(1);
    expect(pickGrip(0, at, 103, 100, 9)).toBe(0); // a tie stays with the pressed one
    expect(pickGrip(1, at, 300, 200, 9)).toBe(1);
    expect(pickGrip(2, at, 101, 100, 9)).toBe(2);
  });
});

/**
 * The end details: with the concrete on, the foot and the top of the flight are
 * drawn again, enlarged, in a band under the section ("Bottom" and "Top"). They
 * need a tall tile, so the drawing is given a measured size here: 760 x 900,
 * where the two share one row and the step detail keeps its corner.
 */
describe('stair editor: end details', () => {
  const W = 760;
  const H = 900;
  /** jsdom lays nothing out: the drawing's box reports this size (it is measured once, there is no ResizeObserver). */
  const measured = (w: number, h: number) =>
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const on = this.classList.contains('se-canvas');
      return { x: 0, y: 0, left: 0, top: 0, right: on ? w : 0, bottom: on ? h : 0, width: on ? w : 0, height: on ? h : 0, toJSON: () => ({}) } as DOMRect;
    });
  afterEach(() => vi.restoreAllMocks());

  type Block = { x: [number, number]; z: [number, number] };
  const RUN = 4_000;
  const CONNECTED = { bottomType: 'recess', topType: 'slab' };

  /** A fresh stair with `patch` over its parameters and blocks 2 m wide across the flight around it; `storey` = a level that high above it. */
  const seed = (patch: Record<string, unknown>, blocks: (rise: number) => Block[] = () => [], storey?: number): string => {
    const model = structuredClone(s().model);
    const id = createStair(model, { position: [0, 0] });
    if (storey !== undefined) model.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: storey };
    model.stairs![id].params = { ...model.stairs![id].params, ...patch };
    const rise = basicStairEditor.scene(model.stairs![id].params, stairSite(model, model.stairs![id]))!.bounds.zMax;
    blocks(rise).forEach(({ x, z }, i) => {
      const pid = createPolygonProfile(model, [[x[0], -1_000], [x[1], -1_000], [x[1], 1_000], [x[0], 1_000]], `ghost ${i}`);
      const bid = `ghost-${i}`;
      model.extrusions[bid] = { id: bid, name: bid, type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: z[1] - z[0], levelId: LEVEL_0_ID, baseOffset: z[0] };
    });
    useStore.setState({ model });
    return id;
  };

  /** The editor on that stair in a `w` x `h` drawing, with the fit the drawing uses. */
  const open = (patch: Record<string, unknown> = {}, blocks?: (rise: number) => Block[], w = W, h = H, storey?: number) => {
    measured(w, h);
    const id = seed(patch, blocks, storey);
    const { container } = render(<StairEditorView stairId={id} />);
    const stair = s().model.stairs![id];
    const site = stairSite(s().model, stair);
    const sceneNow = () => basicStairEditor.scene(s().model.stairs![id].params, site)!;
    /** The handle `handle` as it is drawn: with the draft of a running drag. */
    const drawn = (handle: string) =>
      basicStairEditor.scene(s().stairDraft?.params ?? s().model.stairs![id].params, site)!.handles.find((h) => h.id === handle)!;
    const scene = sceneNow();
    // The fit takes the ghost window when the section has a ghost (an end detail may have one without it).
    const ghosted = container.querySelector('[data-view="section"] [data-ghost]') !== null;
    const layoutNow = () => {
      const now = sceneNow();
      return layoutStairEditor(now, w, h, ghosted ? ghostWindowOf(now.bounds) : null)!;
    };
    const layout = layoutNow();
    const svg = container.querySelector('svg.se-svg')!;
    const tile = (end: 'bottom' | 'top') => layout.ends.find((t) => t.id === end)!;
    const view = (name: string) => container.querySelector(`[data-view="${name}"]`);
    const grip = (handle: string) => container.querySelector(`[data-handle="${handle}"]`);
    const copy = (handle: string) => container.querySelector(`[data-handle-copy="${handle}"]`);
    const placeOf = (el: Element): [number, number] => {
      const m = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(el.getAttribute('transform')!)!;
      return [Number(m[1]), Number(m[2])];
    };
    // A press on the mark itself, and moves measured from there.
    let from: [number, number] = [0, 0];
    const press = (el: Element) => {
      from = placeOf(el);
      fireEvent.pointerDown(el, { button: 0, clientX: from[0], clientY: from[1], pointerId: 1 });
    };
    const moveBy = (dx: number, dy: number, init: PointerEventInit = {}) =>
      fireEvent.pointerMove(svg, { clientX: from[0] + dx, clientY: from[1] + dy, pointerId: 1, ...init });
    const release = () => fireEvent.pointerUp(svg, { button: 0, pointerId: 1 });
    const mark = () => container.querySelector('.se-snap');
    const draft = (key: string) => s().stairDraft?.params[key] as number | undefined;
    return { id, container, stair, site, scene, sceneNow, drawn, layout, layoutNow, svg, tile, view, grip, copy, placeOf, press, moveBy, release, mark, draft };
  };

  it('the default stair has Bottom and Top under the section: the same parts, no handles, nothing more to tab to', () => {
    const { container, layout, tile, view, svg } = open();
    expect(layout.ends.map((t) => t.id)).toEqual(['bottom', 'top']);
    for (const [end, name] of [['bottom', 'Bottom'], ['top', 'Top']] as const) {
      const g = view(end)!;
      expect(g).toBeInTheDocument();
      expect(g).toHaveAttribute('aria-hidden', 'true');
      expect(g.querySelector('text.se-cap')).toHaveTextContent(name);
      // Its box, where the layout puts it, and the section's parts in it.
      const box = g.querySelector('rect.se-detail')!;
      expect(Number(box.getAttribute('x'))).toBeCloseTo(tile(end).box.x, 6);
      expect(Number(box.getAttribute('y'))).toBeCloseTo(tile(end).box.y, 6);
      expect(Number(box.getAttribute('width'))).toBeCloseTo(tile(end).box.w, 6);
      expect(Number(box.getAttribute('height'))).toBeCloseTo(tile(end).box.h, 6);
      expect(g.querySelectorAll('polygon[data-part="concrete"]')).toHaveLength(1);
      expect(g.querySelectorAll('polygon[data-part="tread"]')).toHaveLength(16);
      expect(g.querySelectorAll('line.se-floor')).toHaveLength(2);
      // The drawing is cut to the box.
      const clip = g.querySelector('clipPath')!;
      expect(Number(clip.querySelector('rect')!.getAttribute('width'))).toBeCloseTo(tile(end).box.w, 6);
      expect(g.querySelector('g[clip-path]')!.getAttribute('clip-path')).toBe(`url(#${clip.id})`);
      expect(g.querySelectorAll('[tabindex], title')).toHaveLength(0);
    }
    // The default types have no connection sizes: no second grips, and the seven values as before.
    expect(container.querySelectorAll('[data-handle-copy]')).toHaveLength(0);
    expect(within(svg as unknown as HTMLElement).getAllByRole('button')).toHaveLength(7);
    // The step detail is in its corner, unnamed; the section still marks it.
    expect(view('detail')!.querySelector('text.se-cap')).toBeNull();
    expect(view('section')!.querySelectorAll('rect.se-marker')).toHaveLength(1);
    expect(svg).toHaveAttribute('aria-label', 'Stair plan, section and step detail');

    // Concrete off: nothing to connect, no end details.
    fireEvent.click(partSwitch('Concrete'));
    expect(view('bottom')).toBeNull();
    expect(view('top')).toBeNull();
    expect(view('detail')).toBeInTheDocument();
  });

  it('in a narrow tile the step detail joins the band, and is named', () => {
    const { layout, view } = open({}, undefined, 396, 712);
    expect(layout.detail!.caption).toBe(true);
    expect(view('detail')!.querySelector('text.se-cap')).toHaveTextContent('Step');
    expect(view('bottom')!.querySelector('text.se-cap')).toHaveTextContent('Bottom');
    expect(view('top')).toBeInTheDocument();
  });

  it('a connected stair: a second grip for each connection handle in its detail, and each size stated once, there', () => {
    const { container, scene, layout, tile, copy, placeOf } = open({ ...CONNECTED, topDrop: 40 });
    // Every handle still has one grip of its own.
    expect([...container.querySelectorAll('[data-handle]')].map((g) => g.getAttribute('data-handle'))).toEqual(scene.handles.map((h) => h.id));
    for (const h of scene.handles) {
      const at = toPx(frameOf(layout, h.view)!, h.at);
      const own = placeOf(container.querySelector(`[data-handle="${h.id}"]`)!);
      expect(own[0], h.id).toBeCloseTo(at[0], 1);
      expect(own[1], h.id).toBeCloseTo(at[1], 1);
    }
    // The second grips: the four connection handles, each in its end detail, at the detail's scale.
    const copies = [...container.querySelectorAll('[data-handle-copy]')];
    expect(copies.map((g) => [g.getAttribute('data-handle-copy'), g.getAttribute('data-tile')])).toEqual([
      ['bottomDrop', 'bottom'],
      ['topDrop', 'top'],
      ['topThickness', 'top'],
      ['topLength', 'top'],
    ]);
    for (const g of copies) {
      expect(g).not.toHaveAttribute('data-handle');
      const h = scene.handles.find((x) => x.id === g.getAttribute('data-handle-copy'))!;
      const t = tile(h.end!);
      const at = toPx(t.frame, h.at);
      expect(placeOf(g)[0], h.id).toBeCloseTo(at[0], 1);
      expect(placeOf(g)[1], h.id).toBeCloseTo(at[1], 1);
      // Inside its box.
      expect(at[0]).toBeGreaterThan(t.box.x);
      expect(at[0]).toBeLessThan(t.box.x + t.box.w);
      expect(at[1]).toBeGreaterThan(t.box.y);
      expect(at[1]).toBeLessThan(t.box.y + t.box.h);
    }
    expect(copy('topLength')!.querySelector('title')).toHaveTextContent('Slab length');
    expect(copy('topLength')).toHaveStyle({ cursor: 'ew-resize' });
    expect(copy('bottomDrop')).toHaveStyle({ cursor: 'ns-resize' });
    // The grips of the two views are farther apart in the detail: the slab's three no longer touch.
    const gap = (a: Element, b: Element) => Math.hypot(placeOf(a)[0] - placeOf(b)[0], placeOf(a)[1] - placeOf(b)[1]);
    expect(gap(copy('topThickness')!, copy('topLength')!)).toBeGreaterThan(2.5 * gap(container.querySelector('[data-handle="topThickness"]')!, container.querySelector('[data-handle="topLength"]')!));
    expect(gap(copy('topThickness')!, copy('topLength')!)).toBeGreaterThan(40);

    // Each connection size is on the drawing once, at its label in the detail.
    for (const id of ['bottomDrop', 'topDrop', 'topThickness', 'topLength']) {
      const d = scene.dims.find((x) => x.id === id)!;
      const labels = container.querySelectorAll(`text[data-dim="${id}"]`);
      expect(labels, id).toHaveLength(1);
      const g = dimDraw(tile(d.end!).frame, d);
      expect(Number(labels[0].getAttribute('x')), id).toBeCloseTo(g.label[0], 6);
      expect(Number(labels[0].getAttribute('y')), id).toBeCloseTo(g.label[1], 6);
    }
    expect(screen.getByRole('button', { name: 'Slab length 400' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Slab drop 40' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set-down depth 50' })).toBeInTheDocument();
    // The other sizes are where they were.
    const going = scene.dims.find((x) => x.id === 'going')!;
    expect(Number(container.querySelector('text[data-dim="going"]')!.getAttribute('x'))).toBeCloseTo(dimDraw(layout.section, going).label[0], 6);
  });

  it('the ghost is in both details, cut to the box alone, and not in the step detail', () => {
    const { container, scene, tile, view } = open(CONNECTED, (rise) => [
      { x: [RUN + 300, 6_000], z: [rise - 200, rise] }, // the arrival slab
      { x: [-1_500, 2_500], z: [-200, 0] }, // the floor slab under the foot
    ]);
    expect(container.querySelectorAll('[data-view="section"] path.se-ghost')).toHaveLength(2);
    // The section's ghost is cut to its window, as before.
    const win = ghostWindowOf(scene.bounds);
    const sectionClip = view('section')!.querySelector('[data-ghost] clipPath rect')!;
    expect(Number(sectionClip.getAttribute('width'))).toBeCloseTo((win.xMax - win.xMin) * layoutStairEditor(scene, W, H, win)!.section.k, 6);
    for (const end of ['bottom', 'top'] as const) {
      const g = view(end)!;
      const ghost = g.querySelector('[data-ghost]')!;
      expect(ghost.querySelectorAll('path.se-ghost')).toHaveLength(2);
      // Behind the parts, inside the group that is cut to the box.
      expect(ghost.parentElement).toBe(g.querySelector(':scope > g[clip-path]'));
      expect(ghost.compareDocumentPosition(g.querySelector('polygon.se-part')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // No clip of its own: the section's ghost window is no border inside a detail.
      expect(ghost.querySelector('clipPath')).toBeNull();
      expect(ghost.querySelector('[clip-path]')).toBeNull();
    }
    // Every clip of the drawing has its own id: the section's ghost, the step detail and the two end details.
    const clipIds = [...container.querySelectorAll('clipPath')].map((c) => c.id);
    expect(new Set(clipIds).size).toBe(clipIds.length);
    expect(clipIds).toHaveLength(4);
    // The arrival slab's corner is where the Top detail puts it.
    const rise = scene.bounds.zMax;
    const corner = toPx(tile('top').frame, [RUN + 300, rise - 200]);
    const points = [...view('top')!.querySelectorAll('path.se-ghost')].flatMap((p) =>
      [...p.getAttribute('d')!.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]),
    );
    expect(points.some(([x, y]) => Math.abs(x - corner[0]) < 0.02 && Math.abs(y - corner[1]) < 0.02)).toBe(true);
    expect(view('detail')!.querySelector('.se-ghost')).toBeNull();
  });

  it('a detail that shows more than the section\'s ghost window has the model there too, with no edge on that window', () => {
    // A wide tile: the details are fitted by height, so each shows more to its sides than its window.
    const { container, scene, tile, view } = open(
      CONNECTED,
      (rise) => [
        { x: [RUN + 300, 6_000], z: [rise - 200, rise] }, // the arrival slab, running on past everything
        { x: [-1_500, 2_500], z: [-200, 0] }, // the floor slab under the foot
        { x: [5_040, 5_160], z: [rise, rise + 60] }, // a kerb on the arrival slab, past the section's ghost window
        { x: [9_000, 9_500], z: [rise, rise + 60] }, // far past the flight: in no window
      ],
      1_300,
      900,
    );
    const rise = scene.bounds.zMax;
    const win = ghostWindowOf(scene.bounds);
    const reach = ghostReachOf(scene);
    const [bottom, top] = [tile('bottom'), tile('top')];
    // Each detail shows past the section's ghost window (to its side, and above the arrival level), inside what is cut.
    expect(win.xMax).toBe(5_000);
    expect(top.window.xMax).toBeGreaterThan(5_160);
    expect(top.window.zMax).toBeGreaterThan(win.zMax);
    expect(bottom.window.xMin).toBeLessThan(win.xMin - 200);
    for (const t of [bottom, top]) {
      expect(t.window.xMin).toBeGreaterThanOrEqual(reach.xMin - 1e-9);
      expect(t.window.xMax).toBeLessThanOrEqual(reach.xMax + 1e-9);
      expect(t.window.zMin).toBeGreaterThanOrEqual(reach.zMin - 1e-9);
      expect(t.window.zMax).toBeLessThanOrEqual(reach.zMax + 1e-9);
    }
    // The section draws what is in its window: the two slabs. The kerb is past it.
    expect(container.querySelectorAll('[data-view="section"] path.se-ghost')).toHaveLength(2);
    // The details draw the kerb too, and nothing has a clip at the section's window.
    const pointsOf = (end: string) =>
      [...view(end)!.querySelectorAll('path.se-ghost')].map((p) =>
        [...p.getAttribute('d')!.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]),
      );
    expect(pointsOf('top')).toHaveLength(3);
    expect(view('top')!.querySelector('[data-ghost] clipPath')).toBeNull();
    const kerb = toPx(top.frame, [5_040, rise + 60]);
    expect(pointsOf('top').flat().some(([x, y]) => Math.abs(x - kerb[0]) < 0.02 && Math.abs(y - kerb[1]) < 0.02)).toBe(true);
    // Inside the Top box, on the far side of where the section's window ends.
    expect(kerb[0]).toBeGreaterThan(toPx(top.frame, [win.xMax, rise])[0]);
    expect(kerb[0]).toBeLessThan(top.box.x + top.box.w);
    expect(kerb[1]).toBeGreaterThan(top.box.y);
    // The arrival slab runs on to the box's border: its outline has no point where the section's window ends.
    const edge = toPx(top.frame, [win.xMax, rise])[0];
    expect(pointsOf('top').flat().some(([x]) => Math.abs(x - edge) < 0.5)).toBe(false);
    expect(Math.max(...pointsOf('top').flat().map(([x]) => x))).toBeGreaterThan(top.box.x + top.box.w);
    // The floor slab likewise in the Bottom detail, past its left border.
    expect(Math.min(...pointsOf('bottom').flat().map(([x]) => x))).toBeLessThan(bottom.box.x);
  });

  it('a model that lies only around an end window shows in the details and leaves the section and its fit alone', () => {
    // A kerb past the section's ghost window and nothing else around the stair.
    const { container, scene, layout, view } = open({ topType: 'slab' }, (rise) => [{ x: [5_040, 5_160], z: [rise, rise + 60] }], 1_300, 900);
    expect(view('section')!.querySelector('[data-ghost]')).toBeNull();
    expect(view('top')!.querySelectorAll('path.se-ghost')).toHaveLength(1);
    // The fit is the one of the stair alone.
    expect(layout).toEqual(layoutStairEditor(scene, 1_300, 900, null));
    const tread = view('section')!.querySelector('polygon[data-part="tread"]')!.getAttribute('points')!;
    expect(Number(tread.split(/[ ,]/)[0])).toBeCloseTo(toPx(layout.section, scene.section.shapes[1].rings[0][0])[0], 1);
    expect(container.querySelectorAll('clipPath')).toHaveLength(3);
  });

  it('a drag in a detail is measured at its scale, lights both grips and commits one step', () => {
    const { id, container, stair, site, layout, tile, grip, copy, placeOf, press, moveBy, release } = open(CONNECTED);
    const before = past();
    const k = tile('top').frame.k;
    expect(k).toBeGreaterThan(2.5 * layout.section.k);
    const want = basicStairEditor.drag('topLength', stair.params, site, 30 / k).topLength as number;
    // 30 px are 85 mm here, and over 200 mm in the section.
    expect(want).toBe(485);
    expect(basicStairEditor.drag('topLength', stair.params, site, 30 / layout.section.k).topLength as number).toBeGreaterThan(600);

    const [x0, y0] = placeOf(copy('topLength')!);
    press(copy('topLength')!);
    const lit = container.querySelectorAll('.se-grip.on');
    expect(lit).toHaveLength(2);
    expect(lit[0]).toHaveAttribute('data-handle', 'topLength');
    expect(lit[1]).toHaveAttribute('data-handle-copy', 'topLength');
    // A press that stays in the dead zone moves nothing.
    moveBy(2, 0, { ctrlKey: true });
    expect(s().stairDraft).toBeNull();
    for (const dx of [8, 19, 30]) {
      moveBy(dx, 2, { ctrlKey: true });
      expect(s().stairDraft!.id).toBe(id);
      expect(past()).toBe(before);
    }
    expect(s().stairDraft!.params.topLength).toBe(want);
    // The end face is under the pointer in the detail, within its 5 mm grid, and the section's grip follows at its own scale.
    expect(Math.abs(placeOf(copy('topLength')!)[0] - (x0 + 30))).toBeLessThan(2.5 * k + 0.01);
    expect(placeOf(copy('topLength')!)[1]).toBeCloseTo(y0, 1);
    expect(screen.getByRole('button', { name: `Slab length ${want}` })).toBeInTheDocument();

    release();
    expect(s().stairDraft).toBeNull();
    expect(params(id).topLength).toBe(want);
    expect(past()).toBe(before + 1);
    expect(container.querySelector('.se-grip.on')).toBeNull();
    expect(grip('topLength')).toBeInTheDocument();
    s().undo();
    expect(params(id).topLength).toBe(400);
  });

  it('a grip in a detail snaps to the ghost that detail shows; Ctrl lets it move on the grid', () => {
    // A slab 187.3 thick, from 300 past the arrival edge on.
    const { id, tile, copy, placeOf, press, moveBy, release, mark, draft } = open({ topType: 'slab' }, (rise) => [{ x: [RUN + 300, 6_000], z: [rise - 187.3, rise] }]);
    const before = past();
    const k = tile('top').frame.k;
    // The app's reach of 12 px is about 35 mm at this scale; the handle still holds it to 25 mm.
    expect(s().snapTolerance / k).toBeGreaterThan(25);
    expect(s().snapTolerance / k).toBeLessThan(45);

    press(copy('topThickness')!);
    expect(mark()).toBeNull();
    for (const [dx, dy] of [[3, -2], [1, -3], [-2, -4], [0, -5]]) {
      moveBy(dx, dy);
      expect(draft('topThickness')).toBe(187.3);
      expect(params(id).topThickness).toBe(200);
      expect(mark()).toHaveAttribute('data-snap', 'edge');
    }
    // The mark is a cross on the grip in hand: the one in the detail.
    const [hx, hy] = placeOf(copy('topThickness')!);
    expect(mark()!.querySelector('path')!.getAttribute('d')).toMatch(new RegExp(`^M${(hx - 7).toFixed(2)},${(hy - 7).toFixed(2)}l14,14m`));
    const t = tile('top');
    expect(hx).toBeGreaterThan(t.box.x);
    expect(hy).toBeGreaterThan(t.box.y);
    expect(hy).toBeLessThan(t.box.y + t.box.h);

    // With Ctrl the same pointer gives the grid value at the detail's scale.
    const free = Math.round((200 - 5 / k) / 5) * 5;
    expect(free).toBe(185);
    moveBy(0, -5, { ctrlKey: true });
    expect(draft('topThickness')).toBe(free);
    expect(mark()).toBeNull();
    // Out of the 25 mm reach the handle is free again without the key: 12 px down are over 30 mm.
    moveBy(0, 12);
    expect(draft('topThickness')! % 5).toBe(0);
    expect(draft('topThickness')).toBeGreaterThan(230);
    expect(mark()).toBeNull();

    moveBy(0, -4);
    release();
    expect(params(id).topThickness).toBe(187.3);
    expect(past()).toBe(before + 1);
    expect(mark()).toBeNull();
  });

  it('a ghost corner the detail does not show does not catch its grip; the section grip is caught by it', () => {
    // A thin slab whose edge is 903.7 past the arrival edge: in the ghost window, outside the Top detail.
    const { id, scene, layout, tile, grip, copy, press, moveBy, release, mark, draft } = open({ topType: 'slab' }, (rise) => [{ x: [RUN + 903.7, 6_000], z: [rise - 80, rise] }]);
    const t = tile('top');
    expect(RUN + 903.7).toBeGreaterThan(t.window.xMax);
    expect(RUN + 903.7).toBeLessThan(ghostWindowOf(scene.bounds).xMax);
    // In the detail: the pointer brings the end face to within 2 mm of the corner, well inside the reach.
    const px = Math.round(503.7 * t.frame.k);
    expect(Math.abs(px / t.frame.k - 503.7)).toBeLessThan(2);
    press(copy('topLength')!);
    moveBy(px, 0);
    expect(draft('topLength')! % 5).toBe(0);
    expect(Math.abs(draft('topLength')! - 903.7)).toBeLessThan(5);
    expect(mark()).toBeNull();
    // The grip in hand stays drawn although it has left its window.
    expect(copy('topLength')).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(s().stairDraft).toBeNull();

    // In the section the same handle goes onto the corner.
    press(grip('topLength')!);
    moveBy(Math.round(503.7 * layout.section.k), 0);
    expect(draft('topLength')).toBe(903.7);
    expect(mark()).toHaveAttribute('data-snap', 'vertex');
    release();
    expect(params(id).topLength).toBe(903.7);
  });

  it('the details stand still while a drag runs, and are fitted again on release', () => {
    const { id, layout, layoutNow, tile, view, copy, press, moveBy, release } = open(CONNECTED);
    const boxOf = (end: string) => {
      const r = view(end)!.querySelector('rect.se-detail')!;
      return ['x', 'y', 'width', 'height'].map((a) => r.getAttribute(a)).join(' ');
    };
    const treadOf = (end: string) => view(end)!.querySelector('polygon[data-part="tread"]')!.getAttribute('points');
    const before = { top: [boxOf('top'), treadOf('top')], bottom: [boxOf('bottom'), treadOf('bottom')], section: treadOf('section') };

    // The slab piece grows by some 280 mm: unfrozen, the Top window would grow with it.
    press(copy('topLength')!);
    moveBy(100, 0, { ctrlKey: true });
    expect(s().stairDraft!.params.topLength as number).toBeGreaterThan(650);
    expect([boxOf('top'), treadOf('top')]).toEqual(before.top);
    expect([boxOf('bottom'), treadOf('bottom')]).toEqual(before.bottom);
    expect(treadOf('section')).toBe(before.section);

    release();
    expect(params(id).topLength as number).toBeGreaterThan(650);
    // Released: the Top window frames the longer piece, so its detail is drawn smaller.
    const fitted = layoutNow();
    expect(fitted.ends[1].frame.k).toBeLessThan(tile('top').frame.k);
    expect(treadOf('top')).not.toBe(before.top[1]);
    expect(fitted.ends[1].window.xMax).toBeGreaterThan(layout.ends[1].window.xMax + 200);
    // The second grip is at its place in the new fit.
    const m = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(copy('topLength')!.getAttribute('transform')!)!;
    const at = toPx(fitted.ends[1].frame, basicStairEditor.scene(params(id), stairSite(s().model, s().model.stairs![id]))!.handles.find((h) => h.id === 'topLength')!.at);
    expect(Number(m[1])).toBeCloseTo(at[0], 1);
    expect(Number(m[2])).toBeCloseTo(at[1], 1);
  });

  it('a size in a detail is typed there, and Tab goes on through the connection sizes', () => {
    const { id, scene, tile } = open(CONNECTED);
    const before = past();
    const d = scene.dims.find((x) => x.id === 'topThickness')!;
    const box = fieldBox(dimDraw(tile('top').frame, d), W, H);
    const field = openField('Slab thickness');
    expect(Number.parseFloat(field.style.left)).toBeCloseTo(box.left, 3);
    expect(Number.parseFloat(field.style.top)).toBeCloseTo(box.top, 3);
    // Inside the Top detail.
    expect(box.left).toBeGreaterThan(tile('top').box.x);
    expect(box.top).toBeGreaterThan(tile('top').box.y);
    type(field, '260');
    expect(params(id).topThickness).toBe(260);
    expect(past()).toBe(before + 1);
    expect(screen.getByRole('button', { name: 'Slab thickness 260' })).toHaveFocus();

    // Tab: from the set-down in the Bottom detail to the slab drop in the Top detail, in the scene's order.
    type(openField('Set-down depth'), '80', 'Tab');
    expect(params(id).bottomDrop).toBe(80);
    const drop = screen.getByRole('textbox', { name: 'Slab drop' }) as HTMLInputElement;
    expect(drop).toHaveValue('0');
    type(drop, '20', 'Tab');
    expect(params(id).topDrop).toBe(20);
    expect(screen.getByRole('textbox', { name: 'Slab thickness' })).toHaveValue('260');
    // A refused value stays refused: the slab cannot be thinner than its limit.
    const thick = screen.getByRole('textbox', { name: 'Slab thickness' }) as HTMLInputElement;
    type(thick, '1');
    expect(thick).toHaveClass('refused');
    expect(params(id).topThickness).toBe(260);
  });

  it('the arrival storey is named over its line again when the slab length is drawn in the Top detail', () => {
    measured(W, H);
    const id = seed({ topType: 'slab' });
    const model = structuredClone(s().model);
    model.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_040 };
    useStore.setState({ model });
    const { container } = render(<StairEditorView stairId={id} />);
    const stair = s().model.stairs![id];
    const scene = basicStairEditor.scene(stair.params, stairSite(s().model, stair))!;
    const layout = layoutStairEditor(scene, W, H)!;
    expect(layout.ends).toHaveLength(2);
    // The slab length is in the detail, not on the arrival floor line of the section.
    const length = container.querySelector('text[data-dim="topLength"]')!;
    expect(Number(length.getAttribute('x'))).toBeCloseTo(dimDraw(layout.ends[1].frame, scene.dims.find((d) => d.id === 'topLength')!).label[0], 6);
    const end = toPx(layout.section, scene.section.floors[1][1]);
    const label = [...container.querySelectorAll('[data-view="section"] text.se-level')].find((t) => t.textContent === 'Level 1')!;
    expect(label).toHaveAttribute('text-anchor', 'end');
    expect(Number(label.getAttribute('x'))).toBeCloseTo(end[0], 6);
    // No storey names in the details.
    expect(container.querySelectorAll('[data-view="top"] text.se-level, [data-view="bottom"] text.se-level')).toHaveLength(0);
  });

  it('a slab piece of 3 m: the Top detail takes a row of its own and still has all three handles and sizes', () => {
    const { container, scene, layout, tile, grip, copy, placeOf } = open({ ...CONNECTED, topLength: 3_000 });
    expect(layout.ends.map((t) => t.id)).toEqual(['bottom', 'top']);
    const [bottom, top] = [tile('bottom'), tile('top')];
    // Bottom over Top, each the band's width.
    expect(top.box.y).toBeGreaterThan(bottom.box.y + bottom.box.h);
    expect(top.box.w).toBeCloseTo(W - 16, 6);
    expect(top.frame.k).toBeGreaterThan(2 * layout.section.k);
    // The window holds the whole piece: the length handle has its second grip, well inside the box.
    const length = scene.handles.find((h) => h.id === 'topLength')!;
    expect(length.at[0]).toBe(7_000);
    expect(length.at[0]).toBeLessThan(top.window.xMax);
    for (const id of ['topDrop', 'topThickness', 'topLength']) {
      expect(copy(id), id).toHaveAttribute('data-tile', 'top');
      const [x, y] = placeOf(copy(id)!);
      expect(x, id).toBeGreaterThan(top.box.x + 20);
      expect(x, id).toBeLessThan(top.box.x + top.box.w - 20);
      expect(y, id).toBeGreaterThan(top.box.y + 20);
      expect(y, id).toBeLessThan(top.box.y + top.box.h - 20);
      expect(grip(id), id).toBeInTheDocument();
      // Its size is stated once, in the detail.
      const labels = container.querySelectorAll(`text[data-dim="${id}"]`);
      expect(labels, id).toHaveLength(1);
      const g = dimDraw(top.frame, scene.dims.find((d) => d.id === id)!);
      expect(Number(labels[0].getAttribute('x')), id).toBeCloseTo(g.label[0], 6);
      expect(Number(labels[0].getAttribute('y')), id).toBeCloseTo(g.label[1], 6);
    }
    expect(screen.getByRole('button', { name: 'Slab length 3000' })).toBeInTheDocument();
    expect(copy('bottomDrop')).toHaveAttribute('data-tile', 'bottom');
  });

  it('where the Top detail would be hardly enlarged it is left out: Bottom stays, and the slab sizes are all in the section', () => {
    // Half a screen, a slab piece of 3 m.
    const { container, scene, layout, view, grip, copy } = open({ ...CONNECTED, topLength: 3_000 }, undefined, 396, 712);
    expect(layout.ends.map((t) => t.id)).toEqual(['bottom']);
    expect(view('bottom')).toBeInTheDocument();
    expect(view('top')).toBeNull();
    expect(copy('bottomDrop')).toHaveAttribute('data-tile', 'bottom');
    for (const id of ['topDrop', 'topThickness', 'topLength']) {
      expect(copy(id), id).toBeNull();
      expect(grip(id), id).toBeInTheDocument();
      const labels = container.querySelectorAll(`text[data-dim="${id}"]`);
      expect(labels, id).toHaveLength(1);
      const g = dimDraw(layout.section, scene.dims.find((d) => d.id === id)!);
      expect(Number(labels[0].getAttribute('x')), id).toBeCloseTo(g.label[0], 6);
      expect(Number(labels[0].getAttribute('y')), id).toBeCloseTo(g.label[1], 6);
    }
    // The set-down is in the Bottom detail.
    const down = scene.dims.find((d) => d.id === 'bottomDrop')!;
    expect(Number(container.querySelector('text[data-dim="bottomDrop"]')!.getAttribute('x'))).toBeCloseTo(dimDraw(layout.ends[0].frame, down).label[0], 6);
  });

  describe('a size dragged past the border of its detail', () => {
    /** The label of a dimension and where it is written. */
    const labelOf = (container: HTMLElement, id: string) => {
      const all = container.querySelectorAll(`text[data-dim="${id}"]`);
      expect(all, id).toHaveLength(1);
      return { el: all[0], x: Number(all[0].getAttribute('x')), y: Number(all[0].getAttribute('y')) };
    };
    const level = (container: HTMLElement) => [...container.querySelectorAll('[data-view="section"] text.se-level')].find((t) => t.textContent === 'Level 1')!;
    const inBox = (p: { x: number; y: number }, b: { x: number; y: number; w: number; h: number }) =>
      p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h;

    it('the slab length keeps its place in the Top detail: the grip stops on the border, the value goes on reading', () => {
      const { id, container, layout, tile, sceneNow, drawn, grip, copy, placeOf, press, moveBy, release } = open({ topType: 'slab' }, undefined, W, H, 3_040);
      const top = tile('top');
      const right = top.box.x + top.box.w;
      expect(inBox(labelOf(container, 'topLength'), top.box)).toBe(true);
      expect(level(container).getAttribute('text-anchor')).toBe('end');
      const copies = () => [...container.querySelectorAll('[data-handle-copy]')].map((g) => g.getAttribute('data-handle-copy'));
      expect(copies()).toEqual(['topDrop', 'topThickness', 'topLength']);
      const [, y0] = placeOf(copy('topLength')!);

      press(copy('topLength')!);
      // Step by step past the border: 250 mm of margin and the box's slack are about 130 px.
      let last = 400;
      for (const dx of [60, 120, 126, 132, 140, 180, 250, 330]) {
        moveBy(dx, 0, { ctrlKey: true });
        const len = s().stairDraft!.params.topLength as number;
        expect(len).toBeGreaterThan(last);
        last = len;
        const name = `${dx} px, ${len} mm`;
        // Stated once, in the Top detail, and it reads the size.
        const label = labelOf(container, 'topLength');
        expect(inBox(label, top.box), name).toBe(true);
        expect(label.el).toHaveAttribute('aria-label', `Slab length ${len}`);
        // The second grip: under the pointer while the end face is in the window, then on the border. Never past the box.
        const at = toPx(top.frame, drawn('topLength').at);
        const [gx, gy] = placeOf(copy('topLength')!);
        expect(gx, name).toBeCloseTo(Math.min(at[0], right), 1);
        expect(gy, name).toBeCloseTo(y0, 1);
        expect(gx, name).toBeLessThanOrEqual(W);
        // No grip comes or goes, and the storey's name stays over its line, at the line's end.
        expect(copies(), name).toEqual(['topDrop', 'topThickness', 'topLength']);
        expect(level(container).getAttribute('text-anchor'), name).toBe('end');
        expect(Number(level(container).getAttribute('x')), name).toBeCloseTo(toPx(layout.section, [RUN + len + 250, 3_040])[0], 1);
        // The section's own grip goes on with the end face.
        expect(placeOf(grip('topLength')!)[0], name).toBeCloseTo(toPx(layout.section, drawn('topLength').at)[0], 1);
      }
      // 330 px at this scale: the piece is over 1300 long, its end face 290 px past the box.
      expect(last).toBeGreaterThan(1_300);
      expect(toPx(top.frame, drawn('topLength').at)[0]).toBeGreaterThan(right + 200);
      expect(placeOf(copy('topLength')!)[0]).toBeCloseTo(right, 1);
      // Its dimension line ends on the border, and the value is half way along it.
      const from = toPx(top.frame, [RUN, 3_040])[0];
      expect(labelOf(container, 'topLength').x).toBeCloseTo((from + right) / 2, 1);

      release();
      expect(params(id).topLength).toBe(last);
      // Fitted again: the window frames the longer piece, and the grip is at the end face inside it.
      const fitted = layoutStairEditor(sceneNow(), W, H)!;
      const now = fitted.ends.find((t) => t.id === 'top')!;
      expect(placeOf(copy('topLength')!)[0]).toBeCloseTo(toPx(now.frame, drawn('topLength').at)[0], 1);
      expect(placeOf(copy('topLength')!)[0]).toBeLessThan(now.box.x + now.box.w - 20);
    });

    it('the slab thickness likewise, downwards: the grip stops on the lower border', () => {
      const { container, tile, drawn, copy, placeOf, press, moveBy } = open({ topType: 'slab' }, undefined, W, H, 3_040);
      const top = tile('top');
      const foot = top.box.y + top.box.h;
      press(copy('topThickness')!);
      for (const dy of [40, 100, 160, 240]) {
        moveBy(0, dy, { ctrlKey: true });
        const thick = s().stairDraft!.params.topThickness as number;
        const at = toPx(top.frame, drawn('topThickness').at);
        const [, gy] = placeOf(copy('topThickness')!);
        expect(gy, `${dy}`).toBeCloseTo(Math.min(at[1], foot), 1);
        expect(gy, `${dy}`).toBeLessThanOrEqual(H);
        const label = labelOf(container, 'topThickness');
        expect(inBox(label, top.box), `${dy}`).toBe(true);
        expect(label.el).toHaveAttribute('aria-label', `Slab thickness ${thick}`);
      }
      // 240 px: the piece is over 800 thick, its underside under the drawing.
      expect(s().stairDraft!.params.topThickness as number).toBeGreaterThan(800);
      expect(toPx(top.frame, drawn('topThickness').at)[1]).toBeGreaterThan(H);
      expect(placeOf(copy('topThickness')!)[1]).toBeCloseTo(foot, 1);
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(s().stairDraft).toBeNull();
    });

    it('a drag of the section\'s own grip leaves the sizes in the detail, too', () => {
      const { container, layout, tile, drawn, grip, copy, placeOf, press, moveBy } = open({ topType: 'slab' }, undefined, W, H, 3_040);
      const top = tile('top');
      const right = top.box.x + top.box.w;
      const named = level(container).getAttribute('text-anchor');
      press(grip('topLength')!);
      // 90 px in the section are some 700 mm.
      moveBy(90, 0, { ctrlKey: true });
      const len = s().stairDraft!.params.topLength as number;
      expect(len).toBeGreaterThan(1_000);
      expect(drawn('topLength').at[0]).toBeGreaterThan(top.window.xMax);
      for (const dim of ['topLength', 'topThickness', 'topDrop']) expect(inBox(labelOf(container, dim), top.box), dim).toBe(true);
      expect(labelOf(container, 'topLength').el).toHaveAttribute('aria-label', `Slab length ${len}`);
      expect(placeOf(copy('topLength')!)[0]).toBeCloseTo(right, 1);
      expect(level(container).getAttribute('text-anchor')).toBe(named);
      // The grip in hand is under the pointer in the section.
      expect(placeOf(grip('topLength')!)[0]).toBeCloseTo(toPx(layout.section, drawn('topLength').at)[0], 1);
    });
  });
});
