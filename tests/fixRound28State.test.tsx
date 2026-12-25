// @vitest-environment jsdom
/**
 * Browser-test round 28, group state:
 * 1. Leaving a view for a plain storey (status bar, Storey Up / Down, the
 *    Storeys window, all through chooseEditStorey) drops every working
 *    setting the view applied: scale, works status, layers and layer
 *    combination go back to the plain-storey defaults (D9 A, OQ-22 A), and
 *    unsaved changes are announced as dropped. A plan view never set the 3D
 *    style, so the 3D tiles keep theirs.
 * 2. The Selection panel counts the single-pick slots too (a wall, a terrain,
 *    an annotation, a section line), so it never says "Nothing selected."
 *    while one is selected.
 * 3. Move to sheet: a sheet that already shows the drawing's view is listed
 *    disabled ("On that sheet") and the op refuses the move.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { chooseEditStorey } from '@state/slices/levels';
import { clearedSelection } from '@state/slices/clearTransient';
import { getCommand } from '@ui/commands';
import { docOps, emptyModel, type SceneModel } from '@core/index';
import { SelectionPanel, selectionCounts } from '@ui/panels/SelectionPanel';
import { DrawingActions, ON_THAT_SHEET, ON_THAT_SHEET_TITLE } from '@ui/palette/DrawingActions';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
const ordered = () => Object.values(s().model.levels).sort((a, b) => a.elevation - b.elevation || a.id.localeCompare(b.id));

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('1. a storey change leaves the view and its settings', () => {
  /** View A on the ground storey, saved with works status, a hidden layer and 1:100. */
  const setup = () => {
    loadDemo();
    s().setViewportLayout('split-h');
    const [ground, upper] = ordered();
    chooseEditStorey(s(), ground.id);
    const filter = s().addRenovationFilter('Existing Plan');
    const layer = Object.keys(s().model.layers)[0];
    const viewId = s().addView('plan', 'Plan A', { levelId: ground.id });
    s().updateView(viewId, { renovationFilterId: filter, hiddenLayers: [layer], scale: 100 });
    s().setActiveView(viewId);
    expect(s().workingScale).toBe(100);
    return { ground, upper, viewId, filter, layer };
  };

  it('status bar storey change: every working setting back to the plain-storey defaults', () => {
    const { upper, viewId } = setup();
    expect(s().settingsViewId).toBe(viewId);
    expect(s().activeRenovationFilterId).not.toBeNull();
    expect(Object.values(s().hiddenLayerIds).some(Boolean)).toBe(true);
    const style3d = s().activeStyle3dId;
    chooseEditStorey(s(), upper.id);
    expect(s().activeViewId).toBeNull();
    expect(s().settingsViewId).toBeNull();
    expect(s().workingScale).toBeNull();
    expect(s().activeRenovationFilterId).toBeNull();
    expect(Object.values(s().hiddenLayerIds).some(Boolean)).toBe(false);
    expect(s().workingLayerPresetId).toBeNull();
    // A plan view never set the 3D style (K-24): the 3D tiles keep theirs.
    expect(s().activeStyle3dId).toBe(style3d);
  });

  it('Storey Down / Up go the same way', () => {
    const { ground } = setup();
    // Ground is the lowest storey: go up first, so a view of ground is left.
    getCommand('view.levelUp')!.run(s(), {});
    expect(s().activeLevelId).not.toBe(ground.id);
    expect(s().activeRenovationFilterId).toBeNull();
    expect(Object.values(s().hiddenLayerIds).some(Boolean)).toBe(false);
  });

  it('a plain-storey change with unsaved changes says they were dropped', () => {
    const { upper, viewId } = setup();
    // A works status the view does not hold: drift.
    useStore.setState({ activeRenovationFilterId: null });
    s().setActiveRenovationFilter(s().addRenovationFilter('Other'));
    expect(s().model.views[viewId].renovationFilterId ?? null).not.toBe(s().activeRenovationFilterId);
    chooseEditStorey(s(), upper.id);
    expect(s().notice).toMatch(/Unsaved changes to Plan A dropped/);
  });

  it('another tile still showing the view keeps the link and the settings', () => {
    const { upper, viewId, filter } = setup();
    const plan = Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!;
    const other = s().splitTile(plan.id, 'right')!;
    s().showInTile(other, { kind: 'plan', refId: viewId, levelId: s().model.views[viewId].levelId });
    s().focusTile(plan.id);
    chooseEditStorey(s(), upper.id);
    expect(s().settingsViewId).toBe(viewId);
    expect(s().activeRenovationFilterId).toBe(filter);
  });
});

describe('2. the Selection panel counts every selection slot', () => {
  const none = () => ({ ...clearedSelection() });

  it.each([
    ['selectedWallId', 'Walls'],
    ['selectedTerrainId', 'Terrains'],
    ['selectedAnnotationId', 'Annotations'],
    ['selectedSectionLineId', 'Section lines'],
    ['selectedRevolveId', 'Solids'],
    ['selectedFilledRegionId', 'Fills'],
    ['selectedImportedModelId', 'Imported models'],
  ] as const)('%s alone counts as one %s', (slot, label) => {
    expect(selectionCounts({ ...none(), [slot]: 'x1' })).toEqual([[label, 1]]);
  });

  it('a marquee adds to the single pick of the same kind', () => {
    expect(selectionCounts({ ...none(), selectedWallId: 'w1', multiSelection: [{ kind: 'wall', id: 'w2' }] })).toEqual([['Walls', 2]]);
  });

  it('the panel shows "1" for a single wall, never "Nothing selected."', () => {
    useStore.setState({ ...clearedSelection(), selectedWallId: 'w1' });
    render(<SelectionPanel />);
    expect(screen.queryByText('Nothing selected.')).toBeNull();
    expect(screen.getByText('Walls')).toBeInTheDocument();
  });
});

describe('3. Move to sheet refuses a sheet that already shows the view', () => {
  const fixture = (): SceneModel => {
    const m = emptyModel();
    m.views.v1 = { id: 'v1', name: 'Ground floor', kind: 'plan', levelId: 'level-0', scale: 100 };
    m.views.v2 = { id: 'v2', name: 'Site', kind: 'plan', levelId: 'level-0', scale: 200 };
    m.sheets.s1 = { id: 's1', name: 'Plans', number: '1', size: 'A3', viewports: {} };
    m.sheets.s2 = { id: 's2', name: 'More', number: '2', size: 'A3', viewports: {} };
    m.sheets.s3 = { id: 's3', name: 'Other', number: '3', size: 'A3', viewports: {} };
    m.sheetOrder = ['s1', 's2', 's3'];
    return m;
  };
  const load = () => useStore.setState({ model: fixture(), history: { past: [], future: [] } });

  it('the op refuses the move and leaves the model as it was', () => {
    load();
    const a = s().addDrawing('s1', 'v1')!;
    s().addDrawing('s2', 'v1');
    const m = s().model;
    expect(docOps.drawingViewOnSheet(m, 's1', a, 's2')).toBe(true);
    expect(docOps.drawingViewOnSheet(m, 's1', a, 's3')).toBe(false);
    const copy = structuredClone(m);
    expect(docOps.moveDrawingToSheet(copy, 's1', a, 's2', { width: 420, height: 297 }, { width: 420, height: 297 })).toBe(false);
    expect(copy).toEqual(m);
    const past = s().history.past.length;
    expect(s().moveDrawingToSheet('s1', a, 's2')).toBe(false);
    expect(s().history.past.length).toBe(past);
    expect(s().model.sheets.s1.viewports[a]).toBeDefined();
    // Another view's drawing on the target does not block.
    s().addDrawing('s3', 'v2');
    expect(s().moveDrawingToSheet('s1', a, 's3')).toBe(true);
  });

  it('the menu lists that sheet disabled, "On that sheet"', () => {
    load();
    const a = s().addDrawing('s1', 'v1')!;
    s().addDrawing('s2', 'v1');
    render(<DrawingActions palette={{ target: { kind: 'drawing', sheetId: 's1', id: a }, x: 0, y: 0 }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Move to sheet' }));
    const items = screen.getAllByRole('menuitem');
    expect(items.map((b) => b.textContent)).toEqual([`2 More · ${ON_THAT_SHEET}`, '3 Other']);
    expect(items[0]).toBeDisabled();
    expect(items[0]).toHaveAttribute('title', ON_THAT_SHEET_TITLE);
    expect(items[1]).toBeEnabled();
    fireEvent.click(items[0]);
    expect(s().model.sheets.s1.viewports[a]).toBeDefined();
  });
});
