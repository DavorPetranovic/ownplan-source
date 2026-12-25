// @vitest-environment jsdom
/**
 * Stair styles, the picker side (plan 261117 Stair styles and plan display):
 *  - a selected stair picks its plan style in Properties, beside its layer;
 *    "Default" stores nothing;
 *  - the armed Stair tool keeps a style of its own, and the next stair takes it;
 *  - "Edit stair styles…" opens the Stair Styles window;
 *  - two stairs on one style follow an edit of that style together.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { emptyModel, resolveStairStyle, DEFAULT_STAIR_STYLE_ID, LEVEL_0_ID } from '@core/index';
import { useStore } from '@state/store';
import { StairProperties, ToolProperties } from '../src/ui/panels/ToolProperties';
import { fullBasic } from './helpers/basicParams';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

const fresh = (): void => useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });

/** A stair on the storey in hand, placed without the tool. */
const addStair = (x = 0): string => s().addStair({ position: [x, 0], rotation: 0, builder: 'basic', params: fullBasic() });

const styleSelect = () => screen.getByLabelText('Plan style') as HTMLSelectElement;
const optionTexts = (el: HTMLSelectElement) => Array.from(el.options).map((o) => o.textContent);

describe('a selected stair picks its plan style', () => {
  it('lists Default and every custom style, the built-in one once', () => {
    fresh();
    const a = s().addStairStyle('Fine');
    const b = s().addStairStyle('Heavy');
    const id = addStair();
    render(<StairProperties stairId={id} />);
    const el = styleSelect();
    expect(optionTexts(el)).toEqual(['Default', 'Fine', 'Heavy']);
    expect(Array.from(el.options).map((o) => o.value)).toEqual(['', a, b]);
    expect(el.value).toBe('');
  });

  it('writes the picked style to the stair and clears it on Default', () => {
    fresh();
    const styleId = s().addStairStyle('Fine');
    const id = addStair();
    render(<StairProperties stairId={id} />);
    fireEvent.change(styleSelect(), { target: { value: styleId } });
    expect(s().model.stairs![id].styleId).toBe(styleId);
    expect(styleSelect().value).toBe(styleId);
    fireEvent.change(styleSelect(), { target: { value: '' } });
    expect('styleId' in s().model.stairs![id]).toBe(false);
    expect(styleSelect().value).toBe('');
  });

  it('a stair whose style was deleted reads Default', () => {
    fresh();
    const styleId = s().addStairStyle('Fine');
    const id = addStair();
    s().updateStair(id, { styleId });
    s().deleteStairStyle(styleId);
    render(<StairProperties stairId={id} />);
    expect(styleSelect().value).toBe('');
    expect(optionTexts(styleSelect())).toEqual(['Default']);
  });

  it('one pick is one undo step', () => {
    fresh();
    const styleId = s().addStairStyle('Fine');
    const id = addStair();
    render(<StairProperties stairId={id} />);
    fireEvent.change(styleSelect(), { target: { value: styleId } });
    s().undo();
    expect(s().model.stairs![id].styleId).toBeUndefined();
  });

  it('"Edit stair styles…" opens the Stair Styles window', () => {
    fresh();
    const id = addStair();
    render(<StairProperties stairId={id} />);
    expect(s().resourceWindows.stairStyles).toBe(false);
    fireEvent.click(screen.getByText('Edit stair styles…'));
    expect(s().resourceWindows.stairStyles).toBe(true);
  });

  it('"Edit stair styles…" asks for the style of this stair and never closes an open window', () => {
    fresh();
    const styleId = s().addStairStyle('Fine');
    const id = addStair();
    s().updateStair(id, { styleId });
    render(<StairProperties stairId={id} />);
    fireEvent.click(screen.getByText('Edit stair styles…'));
    expect(s().resourceWindows.stairStyles).toBe(true);
    expect(s().stairStylesFocus).toEqual({ id: styleId });
    // A second click with the window open asks again (a fresh request), it does not toggle.
    const first = s().stairStylesFocus;
    fireEvent.click(screen.getByText('Edit stair styles…'));
    expect(s().resourceWindows.stairStyles).toBe(true);
    expect(s().stairStylesFocus).toEqual({ id: styleId });
    expect(s().stairStylesFocus).not.toBe(first);
    // A stair on the default, and one whose style was deleted, ask for the default.
    cleanup();
    const plain = addStair(5000);
    render(<StairProperties stairId={plain} />);
    fireEvent.click(screen.getByText('Edit stair styles…'));
    expect(s().stairStylesFocus).toEqual({ id: DEFAULT_STAIR_STYLE_ID });
    cleanup();
    s().deleteStairStyle(styleId);
    render(<StairProperties stairId={id} />);
    fireEvent.click(screen.getByText('Edit stair styles…'));
    expect(s().stairStylesFocus).toEqual({ id: DEFAULT_STAIR_STYLE_ID });
  });

  it('the built-in style reads under the name it was given in the Stair Styles window', () => {
    fresh();
    s().addStairStyle('Fine');
    s().updateStairStyle(DEFAULT_STAIR_STYLE_ID, { name: 'House standard' });
    const id = addStair();
    render(<StairProperties stairId={id} />);
    expect(optionTexts(styleSelect())).toEqual(['House standard', 'Fine']);
    expect(styleSelect().value).toBe('');
    cleanup();
    s().startStairTool();
    render(<ToolProperties />);
    expect(optionTexts(styleSelect())).toEqual(['House standard', 'Fine']);
  });

  it('two stairs on one style follow an edit of that style together', () => {
    fresh();
    const styleId = s().addStairStyle('Fine');
    const a = addStair(0);
    const b = addStair(5000);
    const c = addStair(10000); // stays on the default
    s().updateStair(a, { styleId });
    s().updateStair(b, { styleId });
    const st = s().model.stairStyles[styleId];
    s().updateStairStyle(styleId, { showAbove: true, home: { ...st.home, breakLine: false } });
    const m = s().model;
    for (const id of [a, b]) {
      const r = resolveStairStyle(m, m.stairs![id]);
      expect(r.showAbove).toBe(true);
      expect(r.home.breakLine).toBe(false);
    }
    const d = resolveStairStyle(m, m.stairs![c]);
    expect(d.id).toBe(DEFAULT_STAIR_STYLE_ID);
    expect(d.showAbove).toBe(false);
    expect(d.home.breakLine).toBe(true);
  });
});

describe('the Stair tool card sets the style of the next stair', () => {
  it('shows the picker on the armed tool and writes the tool value', () => {
    fresh();
    const styleId = s().addStairStyle('Fine');
    s().startStairTool();
    render(<ToolProperties />);
    expect(optionTexts(styleSelect())).toEqual(['Default', 'Fine']);
    expect(styleSelect().value).toBe('');
    fireEvent.change(styleSelect(), { target: { value: styleId } });
    expect(s().toolDefaults.stairDisplay.styleId).toBe(styleId);
    expect(styleSelect().value).toBe(styleId);
    // The card holds the picker only: the window opens from a placed stair or the Options menu.
    expect(screen.queryByText('Edit stair styles…')).toBeNull();
  });

  it('a stair placed by the tool takes the card style', () => {
    fresh();
    const styleId = s().addStairStyle('Fine');
    s().startStairTool();
    render(<ToolProperties />);
    fireEvent.change(styleSelect(), { target: { value: styleId } });
    s().clickStairTool([0, 0]);
    const id = s().clickStairTool([1000, 0]);
    expect(id).toBeTruthy();
    expect(s().model.stairs![id!].styleId).toBe(styleId);
  });

  it('back on Default, the next stair carries no style', () => {
    fresh();
    const styleId = s().addStairStyle('Fine');
    s().startStairTool();
    render(<ToolProperties />);
    fireEvent.change(styleSelect(), { target: { value: styleId } });
    fireEvent.change(styleSelect(), { target: { value: '' } });
    expect(s().toolDefaults.stairDisplay.styleId).toBeNull();
    s().clickStairTool([0, 0]);
    const id = s().clickStairTool([1000, 0]);
    expect('styleId' in s().model.stairs![id!]).toBe(false);
  });

  it('a card style deleted before the click leaves the stair on the default', () => {
    fresh();
    const styleId = s().addStairStyle('Fine');
    s().setToolDefaults('stairDisplay', { styleId });
    s().deleteStairStyle(styleId);
    s().startStairTool();
    render(<ToolProperties />);
    expect(styleSelect().value).toBe('');
    s().clickStairTool([0, 0]);
    const id = s().clickStairTool([1000, 0]);
    expect('styleId' in s().model.stairs![id!]).toBe(false);
  });
});
