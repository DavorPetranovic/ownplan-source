// @vitest-environment jsdom
/**
 * Browser-test round 6:
 * 1. the shared plan camera of a save (`session.camera`) only ever comes from
 *    a plan tile, never from a focused cut tile, and on load only a plan tile
 *    takes it;
 * 2. a click on a group row in the Navigator (a kind group such as Plans, a
 *    folder, a sheet group) selects it, empties the rail when the row has no
 *    editor, and never folds it (chevron, double-click and Enter do);
 * 3. opening the Sheets window opens no sheet and leaves the open item alone;
 *    a row's open button opens the sheet.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore, isHostActive } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { captureSessionCameras } from '@state/slices/spaces';
import { planTile, primaryTile } from '@state/tileLayout';
import { registerCameraGetter, setCameraPreference } from '@render/cameraBridge';
import { initialPlanCamera } from '@render/scene2d/CameraSync';
import { DocNavigator } from '@ui/navigator/DocNavigator';
import { updateViewCamera } from '@ui/navigator/navActions';
import { getCommand } from '@ui/commands';
import { SheetsWindow, SHEETS_ON_MODEL_ONLY } from '@ui/panels/SheetsWindow';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
const registered: string[] = [];
beforeEach(() => {
  useDisplayPrefs.setState({ navTab: 'views', navOpen: {}, inheritanceMarks: 'both' });
});
afterEach(() => {
  cleanup();
  for (const id of registered.splice(0)) registerCameraGetter(null, id);
  setCameraPreference(null, null);
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));

const SECTION_CAM = { x: -16631.45, y: 25380, zoom: 0.005202 };
const PLAN_CAM = { x: 15343.3, y: 566.7, zoom: 0.006145 };

/** The demo with a plan tile and a focused cut tile beside it; returns both tile ids. */
const planAndFocusedCut = (): { plan: string; cut: string } => {
  loadDemo();
  s().startSectionLine();
  s().placeSectionPoint([0, 2000]);
  s().placeSectionPoint([8000, 2000]);
  const viewId = Object.values(s().model.sectionLines).pop()!.viewId!;
  const plan = Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;
  const cut = s().splitTile(plan, 'right')!;
  s().showInTile(cut, { kind: 'cut', refId: viewId });
  expect(s().tiles.focusedTileId).toBe(cut);
  return { plan, cut };
};

describe('1. the shared plan camera comes from a plan tile only', () => {
  it('a save with a focused cut tile records the plan tile camera as session.camera', () => {
    const { plan, cut } = planAndFocusedCut();
    registerCameraGetter(() => PLAN_CAM, plan);
    registerCameraGetter(() => SECTION_CAM, cut);
    registered.push(plan, cut);
    // The store prefers the focused 2D tile (the cut) for plain captures.
    setCameraPreference(primaryTile(s().tiles, '2d'), null);
    expect(primaryTile(s().tiles, '2d')).toBe(cut);
    expect(planTile(s().tiles)).toBe(plan);
    expect(captureSessionCameras(s()).camera2d).toEqual(PLAN_CAM);
    const saved = JSON.parse(s().exportJson());
    expect(saved.session.camera).toEqual(PLAN_CAM);
    expect(saved.session.tiles.cameras[cut]).toEqual({ camera: SECTION_CAM });
  });

  it('with no plan tile live, the plan camera still parked is kept, never the cut one', () => {
    const { cut } = planAndFocusedCut();
    registerCameraGetter(() => SECTION_CAM, cut);
    registered.push(cut);
    setCameraPreference(cut, null);
    useStore.setState({ pendingCamera2d: PLAN_CAM });
    expect(captureSessionCameras(s()).camera2d).toEqual(PLAN_CAM);
  });

  it('Update view writes each view the camera of its own coordinate space', () => {
    const { plan, cut } = planAndFocusedCut();
    registerCameraGetter(() => PLAN_CAM, plan);
    registerCameraGetter(() => SECTION_CAM, cut);
    registered.push(plan, cut);
    setCameraPreference(primaryTile(s().tiles, '2d'), null);
    const p = s().addView('plan', 'P-01', { levelId: s().activeLevelId });
    expect(updateViewCamera(p)).toBe(true);
    expect(s().model.views[p].camera).toEqual(PLAN_CAM);
    // The section view takes its cut tile's camera, also with the plan in focus.
    const sectionId = s().tiles.tiles[cut].item.refId!;
    s().focusTile(plan);
    setCameraPreference(primaryTile(s().tiles, '2d'), null);
    expect(updateViewCamera(sectionId)).toBe(true);
    expect(s().model.views[sectionId].camera).toEqual(SECTION_CAM);
  });

  it('on load only the plan tile takes the shared plan camera', () => {
    const { plan, cut } = planAndFocusedCut();
    useStore.setState({ pendingCamera2d: PLAN_CAM, pendingTileCameras: {} });
    expect(initialPlanCamera(s(), plan)).toEqual(PLAN_CAM);
    expect(initialPlanCamera(s(), cut)).not.toEqual(PLAN_CAM);
  });
});

describe('2. a click on a group row selects it and never folds it', () => {
  const row = (key: string) => document.querySelector(`[data-key="${key}"]`)!;

  it('the Plans group row empties the rail and stays open; double-click folds it', () => {
    const v = s().addView('plan', 'P-01', { levelId: s().activeLevelId });
    s().setRailItem({ kind: 'view', id: v });
    render(<DocNavigator />);
    expect(row(`view:${v}`)).toBeTruthy();
    fireEvent.click(row('vk:plans'));
    expect(s().railItem).toBeNull();
    expect(row('vk:plans').className).toContain('sel');
    expect(row('vk:plans')).toHaveAttribute('aria-expanded', 'true');
    expect(row(`view:${v}`)).toBeTruthy();
    fireEvent.doubleClick(row('vk:plans'));
    expect(row('vk:plans')).toHaveAttribute('aria-expanded', 'false');
  });

  it('the Sections and elevations group row empties the rail too', () => {
    const v = s().addView('section', 'S-01');
    const p = s().addView('plan', 'P-01', { levelId: s().activeLevelId });
    s().setRailItem({ kind: 'view', id: p });
    render(<DocNavigator />);
    fireEvent.click(row('vk:sections'));
    expect(s().railItem).toBeNull();
    expect(row(`view:${v}`)).toBeTruthy();
  });

  it('a folder row stays open on a click, like a sheet group row', () => {
    const f = s().addViewFolder('Folder 1')!;
    const v = s().addView('plan', 'P-01', { levelId: s().activeLevelId });
    s().moveViewToFolder(v, f);
    render(<DocNavigator />);
    fireEvent.click(row(`folder:${f}`));
    expect(row(`folder:${f}`)).toHaveAttribute('aria-expanded', 'true');
    expect(row(`view:${v}`)).toBeTruthy();
    fireEvent.doubleClick(row(`folder:${f}`));
    expect(row(`folder:${f}`)).toHaveAttribute('aria-expanded', 'false');
  });

  it('a sheet group row stays open on a click', () => {
    const g = s().addSheetGroup('DA')!;
    const sh = s().addSheet('A1', 'Plans', { groupId: g });
    useDisplayPrefs.setState({ navTab: 'sheets' });
    render(<DocNavigator />);
    fireEvent.click(row(`sgroup:${g}`));
    expect(s().railItem).toEqual({ kind: 'sheetGroup', id: g });
    expect(row(`sheet:${sh}`)).toBeTruthy();
  });
});

describe('3. opening the Sheets window opens no sheet', () => {
  /** A sheet open on the model, then a new sheet template open over it. */
  const templateOverSheet = () => {
    loadDemo();
    const sh = s().addSheet('A1', 'Plans');
    s().openSheet(sh);
    const tpl = s().addItem('sheet-template');
    expect(s().activeSpaceId).toBe(tpl);
    return { sh, tpl };
  };

  it('the command leaves the open sheet template in its tile', () => {
    const { tpl } = templateOverSheet();
    const before = s().tiles.tiles[s().tiles.focusedTileId].item;
    getCommand('document.sheetSettings')!.run(s());
    expect(s().resourceWindows.sheetSettings).toBe(true);
    expect(s().activeSpaceId).toBe(tpl);
    expect(s().tiles.tiles[s().tiles.focusedTileId].item).toEqual(before);
    expect(s().activeSheetId).toBeNull();
  });

  it("while an item is open it lists the model's sheets; a row's open button opens one", () => {
    const { sh } = templateOverSheet();
    render(<SheetsWindow onClose={() => {}} />);
    expect(screen.getByText(SHEETS_ON_MODEL_ONLY)).toBeInTheDocument();
    expect(screen.getByText('Plans')).toBeInTheDocument();
    expect(isHostActive(s())).toBe(false);
    fireEvent.click(screen.getByTitle('Open this sheet'));
    expect(isHostActive(s())).toBe(true);
    const f = s().tiles.tiles[s().tiles.focusedTileId].item;
    expect(f).toEqual({ kind: 'sheet', refId: sh });
  });

  it('on the model, opening the window keeps a plan tile on its plan', () => {
    loadDemo();
    s().addSheet('A1', 'Plans');
    const before = s().tiles.tiles[s().tiles.focusedTileId].item;
    getCommand('document.sheetSettings')!.run(s());
    render(<SheetsWindow onClose={() => {}} />);
    expect(s().tiles.tiles[s().tiles.focusedTileId].item).toEqual(before);
  });
});
