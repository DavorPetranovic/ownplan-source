// @vitest-environment jsdom
/**
 * A 3D view printed as lines on the open sheet: it says that its lines are
 * being worked out, then shows them, and says so when they cannot be had.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { createPolygonProfile, emptyModel, PAPER_SIZES_MM, type SceneModel } from '@core/index';
import { hiddenLineProjection } from '@render/blocks/hidden-line-projection';
import { resetHlrCache } from '@render/projection/hlrCache';
import { SheetDrawing } from '@ui/sheetDrawing';

const model = (): SceneModel => {
  const m = emptyModel();
  const outerProfileId = createPolygonProfile(m, [[0, 0], [8000, 0], [8000, 5000], [0, 5000]], 'Plinth');
  m.extrusions.box = { id: 'box', name: 'Plinth', type: 'extrudeRegion', outerProfileId, holeProfileIds: [], height: 3000 };
  m.views.v3 = { id: 'v3', name: 'Garden side', kind: '3d', scale: 100, camera3d: { position: [-9000, -12_000, 5000], target: [4000, 2500, 1500] } };
  m.sheets.s1 = { id: 's1', name: 'Views', size: 'A3', viewports: { a: { id: 'a', viewId: 'v3', sheetRect: { x: 20, y: 60, w: 180, h: 120 }, number: '1' } } };
  return m;
};
const show = (m: SceneModel) =>
  render(
    <svg>
      <SheetDrawing model={m} sheet={m.sheets.s1} vp={m.sheets.s1.viewports.a} pageH={PAPER_SIZES_MM.A3.height} items={undefined} />
    </svg>,
  ).container;
const until = async (done: () => boolean) => {
  for (let i = 0; i < 400 && !done(); i++) await act(async () => new Promise<void>((r) => requestAnimationFrame(() => r())));
};

beforeEach(() => resetHlrCache());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetHlrCache();
});

describe('the lines of a 3D view on a sheet', () => {
  it('are announced, then drawn', async () => {
    const c = show(model());
    expect(c.textContent).toContain('Working out the lines');
    await until(() => !!c.querySelector('path[d^="M"]') && !c.textContent!.includes('Working out'));
    expect(c.textContent).not.toContain('Working out');
    expect(c.querySelectorAll('[data-drawing] path[d^="M"]').length).toBeGreaterThan(0);
  });

  it('are given up with a word when no engine can work them out', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(hiddenLineProjection.get(), 'task').mockImplementation(function* () {
      return { ok: false, reason: 'engine-error', detail: 'bad mesh' };
    });
    const c = show(model());
    await until(() => c.textContent!.includes('could not'));
    expect(c.textContent).toContain('The lines could not be worked out');
  });
});
