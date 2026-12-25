// @vitest-environment jsdom
/**
 * Browser-test round 30, group b:
 * 1. A folder View preset picked in the row options: the cell shows the
 *    pending choice while the Keep / Apply prompt is open, the prompt sits
 *    below every value row, and when every manual view already matches the
 *    preset is applied without a prompt.
 * 2. A drawing's palette keeps the drawing itself clear: it opens just
 *    outside the drawing's screen rect, on the side nearest the click, and
 *    falls back to the old rules when no side has room.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { emptyModel, makeId, type Id, type SceneModel, type View } from '@core/index';
import { useStore } from '@state/store';
import { FolderOptionsBlock, pickFolderPreset, type PickOption } from '@ui/navigator/ViewOptionsBlock';
import {
  drawingPaperBounds,
  paperRectToScreen,
  placePalette,
  PALETTE_OFFSET,
  type Rect,
} from '@ui/ContextPalette';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

/** Folder 'plans' with manual views; vg differs from preset p, v1 already matches it. */
const folderModel = (withDiffering: boolean): SceneModel => {
  const m = emptyModel();
  for (const id of ['A', 'B']) m.layers[id] = { id, name: `Layer ${id}` };
  const plan = (id: string, extra: Partial<View> = {}): View => ({ id, name: id, kind: 'plan', levelId: 'level-0', scale: 100, ...extra });
  m.views.v1 = plan('v1', { hiddenLayers: ['A'], scale: 200 });
  m.views.v2 = plan('v2', { hiddenLayers: ['A'], scale: 200 });
  if (withDiffering) m.views.vg = plan('vg', { hiddenLayers: ['B'] });
  m.viewPresets.p = { id: 'p', name: 'Plans 1:200', settings: { hiddenLayers: ['A'], scale: 200 } };
  m.viewFolders.plans = { id: 'plans', name: 'Plans', order: 0, items: withDiffering ? ['vg', 'v1', 'v2'] : ['v1', 'v2'] };
  return m;
};

const block = (m: SceneModel, pending: Parameters<typeof FolderOptionsBlock>[0]['pending'], openPicker = vi.fn()) =>
  render(
    <FolderOptionsBlock
      host={m}
      folderId="plans"
      pad={0}
      marks={[]}
      openCell={null}
      openPicker={openPicker}
      pending={pending}
      onPreset={vi.fn()}
      onResolvePending={vi.fn()}
    />,
  );

describe('1. folder View preset prompt', () => {
  it('the cell shows the pending choice, not the stored None, while the prompt is open', () => {
    const m = folderModel(true);
    const openPicker = vi.fn();
    block(m, { folderId: 'plans', presetId: 'p', viewIds: ['vg'], manualIds: ['vg', 'v1', 'v2'] }, openPicker);
    const cell = screen.getAllByRole('button', { name: /Plans 1:200/ })[0];
    expect(cell).toBeInTheDocument();
    expect(screen.queryByText('None')).toBeNull();
    // Its picker ticks the pending choice too.
    cell.click();
    const options = openPicker.mock.calls[0][2] as PickOption[];
    expect(options.find((o) => o.checked)?.value).toBe('p');
  });

  it('the prompt sits below the Sort row, so it never covers a value', () => {
    const m = folderModel(true);
    const { container } = block(m, { folderId: 'plans', presetId: 'p', viewIds: ['vg'], manualIds: ['vg', 'v1', 'v2'] });
    const opts = container.querySelector('.dn-opts')!;
    const kids = [...opts.children].filter((el) => !el.classList.contains('dn-ln'));
    expect(kids[kids.length - 1]).toHaveClass('dn-pend');
    expect(screen.getByText('As placed')).toBeInTheDocument();
  });

  it('when every manual view already matches, the preset is applied without a prompt', () => {
    const m = folderModel(false);
    useStore.setState({ model: m });
    const onPreset = vi.fn();
    const onResolvePending = vi.fn();
    pickFolderPreset(useStore.getState().model, 'plans', 'p', false, onPreset, onResolvePending);
    expect(onPreset).not.toHaveBeenCalled();
    const after = useStore.getState().model;
    expect(after.viewFolders.plans.viewPresetId).toBe('p');
    // Nothing is asked, so no Manual view is switched to Inherit behind the user's back.
    expect(after.views.v1.settingsMode ?? 'manual').toBe('manual');
    expect(after.views.v2.settingsMode ?? 'manual').toBe('manual');
  });

  it('when a manual view would change, the prompt still asks', () => {
    const m = folderModel(true);
    useStore.setState({ model: m });
    const onPreset = vi.fn();
    pickFolderPreset(useStore.getState().model, 'plans', 'p', false, onPreset, vi.fn());
    expect(onPreset).toHaveBeenCalledWith('p');
    expect(useStore.getState().model.viewFolders.plans.viewPresetId).toBeUndefined();
  });
});

const overlaps = (a: Rect, b: Rect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const paletteRect = (p: { x: number; y: number }, size: { w: number; h: number }): Rect => ({
  left: p.x + PALETTE_OFFSET,
  top: p.y + PALETTE_OFFSET,
  right: p.x + PALETTE_OFFSET + size.w,
  bottom: p.y + PALETTE_OFFSET + size.h,
});

describe('2. a drawing palette keeps the drawing clear', () => {
  const size = { w: 180, h: 120 };
  const vp = { w: 1400, h: 900 };

  it('a click near the drawing top-right puts the palette just past the right side', () => {
    const drawing: Rect = { left: 300, top: 100, right: 800, bottom: 500 };
    const anchor = { x: 760, y: 140 };
    const p = placePalette(anchor, size, vp, [], drawing);
    const r = paletteRect(p, size);
    expect(overlaps(r, drawing)).toBe(false);
    expect(r.left).toBeGreaterThanOrEqual(drawing.right);
    expect(r.left - drawing.right).toBeLessThan(12);
  });

  it('a click near the bottom of the drawing puts the palette below it', () => {
    const drawing: Rect = { left: 100, top: 100, right: 1300, bottom: 600 };
    const p = placePalette({ x: 700, y: 580 }, size, vp, [], drawing);
    const r = paletteRect(p, size);
    expect(overlaps(r, drawing)).toBe(false);
    expect(r.top).toBeGreaterThanOrEqual(drawing.bottom);
  });

  it('a side with a tile control on it is skipped for the next nearest side', () => {
    const drawing: Rect = { left: 300, top: 100, right: 800, bottom: 500 };
    const bar: Rect = { left: 790, top: 0, right: 1400, bottom: 900 };
    const p = placePalette({ x: 760, y: 140 }, size, vp, [bar], drawing);
    const r = paletteRect(p, size);
    expect(overlaps(r, drawing)).toBe(false);
    expect(overlaps(r, bar)).toBe(false);
  });

  it('a tile control beside the anchor slides the palette along the same side', () => {
    const drawing: Rect = { left: 300, top: 100, right: 800, bottom: 500 };
    const bar: Rect = { left: 800, top: 280, right: 1400, bottom: 520 };
    const p = placePalette({ x: 760, y: 300 }, size, vp, [bar], drawing);
    const r = paletteRect(p, size);
    expect(overlaps(r, drawing)).toBe(false);
    expect(overlaps(r, bar)).toBe(false);
    expect(r.left).toBeGreaterThanOrEqual(drawing.right);
    expect(r.bottom).toBeLessThanOrEqual(bar.top);
  });

  it('a drawing filling the window falls back to the rules without it', () => {
    const drawing: Rect = { left: 0, top: 0, right: 1400, bottom: 900 };
    const anchor = { x: 400, y: 300 };
    expect(placePalette(anchor, size, vp, [], drawing)).toEqual(placePalette(anchor, size, vp, []));
  });

  it('the drawing rect covers its frame and the title line below it, mapped to the screen', () => {
    const m = emptyModel();
    const viewId = makeId('view');
    m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
    const sheetId: Id = makeId('sheet');
    m.sheets[sheetId] = {
      id: sheetId,
      name: 'A-101',
      size: 'A1',
      viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 500, h: 350 } } },
      titleBlock: {},
    };
    const paper = drawingPaperBounds(m, m.sheets[sheetId], 'vp1')!;
    expect(paper.left).toBe(20);
    expect(paper.right).toBe(520);
    expect(paper.top).toBe(410);
    expect(paper.bottom).toBeLessThan(60); // the title line below the frame
    // Page 594 mm high, 2 px per mm, offset (10, 20): y flips (paper y-up, screen y-down).
    const s = paperRectToScreen(paper, 594, { a: 2, b: 0, c: 0, d: 2, e: 10, f: 20 });
    expect(s.left).toBe(50);
    expect(s.right).toBe(1050);
    expect(s.top).toBe(2 * (594 - 410) + 20);
    expect(s.bottom).toBeGreaterThan(2 * (594 - 60) + 20);
  });
});
