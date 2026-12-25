// @vitest-environment jsdom
/**
 * Stair Styles window: the preview sample, and the window's controls writing
 * the store with the preview tiles following.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { DEFAULT_STAIR_STYLE_ID, defaultStairStyle, emptyModel, type StairStyle } from '@core/index';
import { StairStylesWindow } from '@ui/panels/StairStylesWindow';
import { StairSymbolSvg } from '@ui/panels/StairSymbolSvg';
import { previewHeadSizeCap, previewStairSymbols } from '@ui/panels/stairStylePreview';

/** Types a value into a number field and leaves it: the field commits on blur. */
const commitNum = (el: HTMLElement, value: string) => {
  fireEvent.change(el, { target: { value } });
  fireEvent.blur(el);
};

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const style = (id: string = DEFAULT_STAIR_STYLE_ID): StairStyle => s().model.stairStyles[id];

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const open = () => render(<StairStylesWindow onClose={() => {}} />);
const tile = (storey: 'home' | 'above') => document.querySelector(`.stair-style-tile[data-storey="${storey}"]`)!;
const paths = (storey: 'home' | 'above', role: string) => [...tile(storey).querySelectorAll(`path[data-role="${role}"]`)];
const rows = (storey: 'home' | 'above') => [
  ...document.querySelectorAll(`.stair-style-col[data-storey="${storey}"] .stair-style-row`),
];

describe('preview sample', () => {
  it('default style: a break on the home storey, no storey above until it is switched on', () => {
    const def = defaultStairStyle();
    const p = previewStairSymbols(def);
    expect(p.home.strokes.map((k) => k.role)).toEqual(['lower', 'upper', 'break', 'walk', 'head']);
    expect(p.above).toBeNull();
    const on = previewStairSymbols({ ...def, showAbove: true });
    expect(on.above).not.toBeNull();
    expect(on.above!.strokes.map((k) => k.role)).toEqual(['upper', 'break', 'walk', 'head']);
    // Both tiles frame the whole flight.
    expect(on.bounds[2] - on.bounds[0]).toBeGreaterThan(3000);
    expect(on.bounds[3] - on.bounds[1]).toBeCloseTo(900, 6);
  });

  it('draws a stroke with its pen weight and its line type in paper mm', () => {
    const m = emptyModel();
    const p = previewStairSymbols(defaultStairStyle());
    const { container } = render(<StairSymbolSvg symbol={p.home} model={m} planScale={100} highlight={['break']} bounds={p.bounds} />);
    const lower = container.querySelector('path[data-role="lower"]')!;
    const upper = container.querySelector('path[data-role="upper"]')!;
    expect(lower.getAttribute('stroke-width')).toBe('0.25');
    expect(lower.getAttribute('stroke-dasharray')).toBeNull();
    expect(upper.getAttribute('stroke-width')).toBe('0.13');
    expect(upper.getAttribute('stroke-dasharray')).toBe('1.5 1');
    expect(container.querySelector('path[data-role="break"]')).toHaveClass('stair-symbol-lit');
    expect(lower).not.toHaveClass('stair-symbol-lit');
    // 3 mm margin on each side of a 900 mm wide flight at 1:100.
    expect(container.querySelector('svg')!.getAttribute('viewBox')!.split(' ')[3]).toBe('15');
  });

  it('a filled head is one filled path', () => {
    const def = defaultStairStyle();
    const p = previewStairSymbols({ ...def, arrow: { ...def.arrow, head: 'filled' } });
    const { container } = render(<StairSymbolSvg symbol={p.home} model={emptyModel()} planScale={100} />);
    const fills = container.querySelectorAll('path[data-fill]');
    expect(fills).toHaveLength(1);
    expect(fills[0].getAttribute('fill')).not.toBe('none');
  });
});

describe('Stair Styles window', () => {
  it('shows the home tile with a break line and "Off" for the storey above', () => {
    open();
    expect(paths('home', 'break')).toHaveLength(1);
    expect(tile('above').textContent).toBe('Off');
    expect(tile('above').querySelector('svg')).toBeNull();
    expect(rows('home').map((r) => r.getAttribute('data-part'))).toEqual(['lower', 'upper']);
    expect(rows('above')).toHaveLength(0);
  });

  it('"Above break" line type writes the store and the tile dashes follow', () => {
    open();
    expect(paths('home', 'upper')[0].getAttribute('stroke-dasharray')).toBe('1.5 1');
    fireEvent.change(screen.getByLabelText('Home storey above break line type'), { target: { value: '' } });
    expect(style().home.upper.lineTypeId).toBeUndefined();
    expect(style().home.upper.visible).toBe(true);
    expect(paths('home', 'upper')[0].getAttribute('stroke-dasharray')).toBeNull();
    fireEvent.change(screen.getByLabelText('Home storey above break line type'), { target: { value: 'line-hidden' } });
    expect(style().home.upper.lineTypeId).toBe('line-hidden');
    expect(paths('home', 'upper')[0].getAttribute('stroke-dasharray')).toBe('0.8 0.7');
  });

  it('a pen change restrokes the part; hiding a part removes it from the tile', () => {
    open();
    fireEvent.change(screen.getByLabelText('Home storey below break pen'), { target: { value: 'pen-heavy' } });
    expect(style().home.lower.penId).toBe('pen-heavy');
    expect(paths('home', 'lower')[0].getAttribute('stroke-width')).toBe('0.5');
    fireEvent.click(screen.getByLabelText('Home storey below break shown'));
    expect(style().home.lower.visible).toBe(false);
    expect(style().home.lower.penId).toBe('pen-heavy');
    expect(paths('home', 'lower')).toHaveLength(0);
  });

  it('"Break line" off leaves one row and one whole path', () => {
    open();
    fireEvent.click(screen.getByLabelText('Home storey break line'));
    expect(style().home.breakLine).toBe(false);
    expect(rows('home').map((r) => r.getAttribute('data-part'))).toEqual(['whole']);
    expect(paths('home', 'whole')).toHaveLength(1);
    expect(paths('home', 'break')).toHaveLength(0);
    expect(paths('home', 'lower')).toHaveLength(0);
    // No shown storey has a break: the shared break stroke row goes away.
    expect(document.querySelector('.stair-style-row[data-part="break"]')).toBeNull();
  });

  it('"Show" reveals the second tile and its rows', () => {
    open();
    fireEvent.click(screen.getByLabelText('Storey above show'));
    expect(style().showAbove).toBe(true);
    expect(tile('above').querySelector('svg')).not.toBeNull();
    expect(paths('above', 'upper')).toHaveLength(1);
    expect(paths('above', 'lower')).toHaveLength(0);
    expect(rows('above').map((r) => r.getAttribute('data-part'))).toEqual(['lower', 'upper']);
    // Both tiles share one frame.
    expect(tile('above').querySelector('svg')!.getAttribute('viewBox')).toBe(tile('home').querySelector('svg')!.getAttribute('viewBox'));
  });

  it('arrow controls: head, size and start', () => {
    open();
    expect(paths('home', 'head')).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Arrow head'), { target: { value: 'filled' } });
    expect(style().arrow.head).toBe('filled');
    expect(tile('home').querySelectorAll('path[data-fill]')).toHaveLength(1);
    commitNum(screen.getByLabelText('Arrow head size'), '25');
    expect(style().arrow.headSize).toBe(10);
    fireEvent.change(screen.getByLabelText('Arrow start'), { target: { value: 'tick' } });
    expect(style().arrow.start).toBe('tick');
    fireEvent.click(screen.getByLabelText('Arrow shown'));
    expect(style().arrow.visible).toBe(false);
    expect(paths('home', 'walk')).toHaveLength(0);
    expect(screen.queryByLabelText('Arrow head')).toBeNull();
  });

  it('pointing at a row lights its part in that storey only', () => {
    open();
    fireEvent.click(screen.getByLabelText('Storey above show'));
    const upperRow = rows('home').find((r) => r.getAttribute('data-part') === 'upper')!;
    fireEvent.mouseEnter(upperRow);
    expect(paths('home', 'upper')[0]).toHaveClass('stair-symbol-lit');
    expect(paths('above', 'upper')[0]).not.toHaveClass('stair-symbol-lit');
    fireEvent.mouseLeave(upperRow);
    expect(paths('home', 'upper')[0]).not.toHaveClass('stair-symbol-lit');
    fireEvent.mouseEnter(document.querySelector('.stair-style-row[data-part="break"]')!);
    expect(paths('home', 'break')[0]).toHaveClass('stair-symbol-lit');
    expect(paths('above', 'break')[0]).toHaveClass('stair-symbol-lit');
  });

  it('Delete is disabled for the default; Duplicate and + Style add and select a style', () => {
    open();
    expect(screen.getByText('Delete')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Home storey below break pen'), { target: { value: 'pen-heavy' } });
    fireEvent.click(screen.getByText('Duplicate'));
    const ids = Object.keys(s().model.stairStyles);
    expect(ids).toHaveLength(2);
    const copyId = ids.find((id) => id !== DEFAULT_STAIR_STYLE_ID)!;
    expect(style(copyId).home.lower.penId).toBe('pen-heavy');
    expect(document.querySelector('.lines-list-item.active')!.textContent).toBe(style(copyId).name);
    // The copy is selected and can be deleted; the selection falls back to the default.
    expect(screen.getByText('Delete')).not.toBeDisabled();
    fireEvent.click(screen.getByText('Delete'));
    expect(Object.keys(s().model.stairStyles)).toEqual([DEFAULT_STAIR_STYLE_ID]);
    expect(document.querySelector('.lines-list-item.active')!.textContent).toBe('Default');
    fireEvent.click(screen.getByText('+ Style'));
    expect(Object.keys(s().model.stairStyles)).toHaveLength(2);
    expect(document.querySelectorAll('.lines-list-item')).toHaveLength(2);
  });

  it('renames on blur', () => {
    open();
    const name = document.querySelector('.lines-detail input[type="text"]') as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'Timber stair' } });
    fireEvent.blur(name);
    expect(style().name).toBe('Timber stair');
  });

  it('after an undo the name field shows the stored name and a blur writes nothing back', () => {
    open();
    const field = () => document.querySelector('.lines-detail input[type="text"]') as HTMLInputElement;
    fireEvent.change(field(), { target: { value: 'Timber stair' } });
    fireEvent.blur(field());
    expect(style().name).toBe('Timber stair');
    const steps = s().history.past.length;
    act(() => s().undo());
    expect(style().name).toBe('Default');
    expect(field().value).toBe('Default');
    // Clicking into the field and out again is not an edit.
    fireEvent.focus(field());
    fireEvent.blur(field());
    expect(style().name).toBe('Default');
    expect(s().history.past.length).toBe(steps - 1);
    act(() => s().redo());
    expect(field().value).toBe('Timber stair');
  });

  it('opens on the style it is asked for, and follows a second request while open', () => {
    const fine = s().addStairStyle('Fine');
    const heavy = s().addStairStyle('Heavy');
    const active = () => document.querySelector('.lines-list-item.active')!.textContent;
    act(() => s().openStairStyles(fine));
    expect(s().resourceWindows.stairStyles).toBe(true);
    open();
    expect(active()).toBe('Fine');
    // An edit goes to that style, not to the default.
    fireEvent.change(screen.getByLabelText('Home storey below break pen'), { target: { value: 'pen-heavy' } });
    expect(style(fine).home.lower.penId).toBe('pen-heavy');
    expect(style().home.lower.penId).toBe('pen-medium');

    // Asked again with the window open: it stays open and shows the other style.
    act(() => s().openStairStyles(heavy));
    expect(s().resourceWindows.stairStyles).toBe(true);
    expect(active()).toBe('Heavy');
    // The user picks another style in the list; asking for the same one again brings it back.
    fireEvent.click(screen.getByText('Default'));
    expect(active()).toBe('Default');
    act(() => s().openStairStyles(heavy));
    expect(active()).toBe('Heavy');
    // A style that is gone leaves the selection alone.
    act(() => s().openStairStyles('no-such-style'));
    expect(active()).toBe('Heavy');
  });

  it('opened from the menu it shows the first style', () => {
    s().addStairStyle('Fine');
    open();
    expect(document.querySelector('.lines-list-item.active')!.textContent).toBe('Default');
  });

  it('says so when the head size is over what the sample can draw, and only then', () => {
    open();
    const size = () => screen.getByLabelText('Arrow head size') as HTMLInputElement;
    const cap = () => document.querySelector('.stair-style-cap');
    // 40% of the 900 mm sample flight at 1:100.
    expect(previewHeadSizeCap()).toBeCloseTo(3.6, 9);
    /** Length of the first stroke of the open head (tip to wing), paper mm. */
    const wing = (): number => {
      const [x0, y0, x1, y1] = /M([\d.]+) ([\d.]+)L([\d.]+) ([\d.]+)/.exec(paths('home', 'head')[0].getAttribute('d')!)!.slice(1).map(Number);
      return Math.hypot(x1 - x0, y1 - y0);
    };
    // The default size (3) draws as set: no note.
    expect(cap()).toBeNull();
    expect(size().title).toBe('Head length, mm on paper');
    const at3 = wing();
    commitNum(size(), '3.5');
    expect(cap()).toBeNull();
    expect(wing()).toBeGreaterThan(at3);

    // Past the cap the tile stops following; the field says what is drawn.
    commitNum(size(), '5');
    expect(style().arrow.headSize).toBe(5);
    const at5 = wing();
    expect(cap()).toHaveTextContent('max 3.6');
    expect(size().title).toContain('Limited to 40% of the flight width');
    commitNum(size(), '8');
    expect(wing()).toBeCloseTo(at5, 9);
    expect(cap()).toHaveTextContent('max 3.6');

    // Nothing is drawn at that size with no head and no start mark: nothing to say.
    fireEvent.change(screen.getByLabelText('Arrow head'), { target: { value: 'none' } });
    expect(cap()).toBeNull();
    fireEvent.change(screen.getByLabelText('Arrow start'), { target: { value: 'tick' } });
    expect(cap()).not.toBeNull();
    commitNum(size(), '3.5');
    expect(cap()).toBeNull();
  });

  it('a pen reads by its name; its weight is in the tooltip', () => {
    open();
    const pen = screen.getByLabelText('Home storey below break pen') as HTMLSelectElement;
    const texts = Array.from(pen.options).map((o) => o.textContent);
    expect(texts[0]).toBe('Default pen');
    expect(texts).toContain('Medium');
    for (const t of texts) expect(t).not.toMatch(/mm/);
    expect(pen.title).toBe('Pen: Medium, 0.25 mm');
    fireEvent.change(pen, { target: { value: '' } });
    expect(pen.title).toBe('Pen');
  });

  it('each storey is one band: its tile and, beside it, its rows; the window opens wide enough for both', () => {
    open();
    fireEvent.click(screen.getByLabelText('Storey above show'));
    for (const storey of ['home', 'above'] as const) {
      const band = document.querySelector(`.stair-style-col[data-storey="${storey}"]`)!;
      expect([...band.children].map((c) => c.className)).toEqual(['lines-preview stair-style-preview', 'stair-style-rows']);
      expect(band.querySelector('.stair-style-preview .stair-style-tile')).toBe(tile(storey));
      expect(band.querySelectorAll('.stair-style-rows .stair-style-row')).toHaveLength(2);
    }
    // The rows shared by both storeys sit in the same right-hand column.
    const shared = document.querySelector('.stair-style-shared')!;
    expect([...shared.children].map((c) => c.className)).toEqual(['stair-style-caption', 'stair-style-rows']);
    expect([...shared.querySelectorAll('.stair-style-row[data-part]')].map((r) => r.getAttribute('data-part'))).toEqual(['break', 'arrow']);
    // The arrow's head and start rows use the grid of the stroke rows, so their controls line up under the pens.
    const arrow = shared.querySelector('.stair-style-rows .stair-style-arrow')!;
    expect([...arrow.children].map((c) => c.className)).toEqual(['stair-style-row', 'stair-style-row']);
    expect(arrow.children[0].querySelector('.stair-style-size input')).toBe(screen.getByLabelText('Arrow head size'));
    expect(arrow.children[0].querySelector('.stair-style-unit')).toHaveTextContent('mm');
    const dialog = screen.getByRole('dialog', { name: 'Stair Styles' });
    expect(dialog.style.width).toBe('800px');
    expect(dialog.style.height).toBe('600px');
  });

  it('a window size saved from the narrow layout is widened to the new minimum', () => {
    localStorage.setItem('cadd.stairStylesWindow.rect', JSON.stringify({ x: 10, y: 20, w: 520, h: 400 }));
    try {
      open();
      const dialog = screen.getByRole('dialog', { name: 'Stair Styles' });
      expect(dialog.style.width).toBe('680px');
      expect(dialog.style.left).toBe('10px');
    } finally {
      localStorage.removeItem('cadd.stairStylesWindow.rect');
    }
  });
});
