// @vitest-environment jsdom
/**
 * Browser-test round 28, review:
 * 1. A storey row in the Navigator leaves a view the way the status bar does:
 *    the tile change that already unlinks the view must not keep its layers
 *    and works status on the plain storey (K-23 "Collision", OQ-22 A).
 * 2. A scale-only change to the view left is announced as dropped too: the
 *    drift is read before the scale goes back to the browser default.
 * 3. A drawing dropped on a sheet that already shows its view (the Navigator
 *    drop) is refused with a notice, never silently.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { chooseEditStorey } from '@state/slices/levels';
import { dropOnSheet, openTarget } from '@ui/navigator/navActions';
import { docOps, emptyModel } from '@core/index';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
const ordered = () => Object.values(s().model.levels).sort((a, b) => a.elevation - b.elevation || a.id.localeCompare(b.id));

afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
});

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
  return { ground, upper, viewId, filter, layer };
};

describe('1. a Navigator storey row drops the view settings', () => {
  it('layers, works status and scale go back to the plain-storey defaults', () => {
    const { upper, viewId } = setup();
    expect(s().settingsViewId).toBe(viewId);
    expect(s().activeRenovationFilterId).not.toBeNull();
    openTarget({ t: 'storey', id: upper.id } as Parameters<typeof openTarget>[0]);
    expect(s().activeLevelId).toBe(upper.id);
    expect(s().settingsViewId).toBeNull();
    expect(s().activeRenovationFilterId).toBeNull();
    expect(Object.values(s().hiddenLayerIds).some(Boolean)).toBe(false);
    expect(s().workingScale).toBeNull();
  });
});

describe('2. a scale-only change is announced as dropped', () => {
  it('status bar storey change after a scale edit', () => {
    const { upper } = setup();
    s().setWorkingScale(50);
    chooseEditStorey(s(), upper.id);
    expect(s().notice).toMatch(/Unsaved changes to Plan A dropped/);
  });

  it('no notice when nothing changed (scale reset alone is not a change)', () => {
    const { upper } = setup();
    useStore.setState({ notice: null });
    chooseEditStorey(s(), upper.id);
    expect(s().notice ?? '').not.toMatch(/dropped/);
  });
});

describe('3. a refused drawing move says why', () => {
  it('a Navigator drop on a sheet showing the view leaves a notice', () => {
    const m = emptyModel();
    m.views.v1 = { id: 'v1', name: 'Ground floor', kind: 'plan', levelId: 'level-0', scale: 100 };
    m.sheets.s1 = { id: 's1', name: 'Plans', number: '1', size: 'A3', viewports: {} };
    m.sheets.s2 = { id: 's2', name: 'More', number: '2', size: 'A3', viewports: {} };
    m.sheetOrder = ['s1', 's2'];
    useStore.setState({ model: m, history: { past: [], future: [] }, notice: null });
    const a = s().addDrawing('s1', 'v1')!;
    s().addDrawing('s2', 'v1');
    expect(dropOnSheet('s2', { kind: 'drawing', id: a, sheetId: 's1' } as Parameters<typeof dropOnSheet>[1])).toBe(false);
    expect(s().notice).toBe(docOps.ALREADY_ON_THAT_SHEET);
    expect(s().model.sheets.s1.viewports[a]).toBeDefined();
  });
});
