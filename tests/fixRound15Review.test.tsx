// @vitest-environment jsdom
/**
 * Browser-test round 15, review:
 * 1. A storey opened from the Navigator leaves the view the way the status
 *    bar storey choice does: the settings unlink when no tile shows the view
 *    any more, and a tile still showing it keeps the link.
 * 2. Opening the view again from the Navigator relinks it, and the Changed
 *    dot, Update view and Restore work on it as before.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { chooseEditStorey } from '@state/slices/levels';
import { hasDrift } from '@state/workingCopy';
import { openTarget } from '@ui/navigator/navActions';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
const ordered = () => Object.values(s().model.levels).sort((a, b) => a.elevation - b.elevation || a.id.localeCompare(b.id));
const planTile = () => Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!;
type Target = Parameters<typeof openTarget>[0];

afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
});

const setup = () => {
  loadDemo();
  s().setViewportLayout('2d');
  const [ground, upper] = ordered();
  chooseEditStorey(s(), ground.id);
  const viewId = s().addView('plan', 'Plan A', { levelId: ground.id });
  openTarget({ t: 'view', id: viewId } as Target);
  expect(s().activeViewId).toBe(viewId);
  expect(s().settingsViewId).toBe(viewId);
  return { ground, upper, viewId };
};

describe('1. a Navigator storey leaves the view like the status bar storey choice', () => {
  it('unlinks the settings when no tile shows the view, working settings kept', () => {
    const { upper } = setup();
    s().setWorkingScale(200);
    openTarget({ t: 'storey', id: upper.id } as Target);
    expect(s().activeViewId).toBeNull();
    expect(planTile().item).toMatchObject({ refId: null, levelId: upper.id });
    expect(s().settingsViewId).toBeNull();
  });

  it('a tile still showing the view keeps the link', () => {
    const { upper, viewId } = setup();
    const plan = planTile();
    const other = s().splitTile(plan.id, 'right')!;
    s().showInTile(other, { kind: 'plan', refId: viewId, levelId: s().model.views[viewId].levelId });
    s().focusTile(plan.id);
    openTarget({ t: 'storey', id: upper.id } as Target);
    expect(s().tiles.tiles[other].item.refId).toBe(viewId);
    expect(s().settingsViewId).toBe(viewId);
  });
});

describe('2. reopening the view relinks it; drift, Update view and Restore still work', () => {
  it('relinks from the Navigator and keeps the working-copy commands', () => {
    const { upper, viewId } = setup();
    openTarget({ t: 'storey', id: upper.id } as Target);
    expect(s().settingsViewId).toBeNull();
    openTarget({ t: 'view', id: viewId } as Target);
    expect(s().activeViewId).toBe(viewId);
    expect(s().settingsViewId).toBe(viewId);
    expect(hasDrift(s())).toBe(false);

    s().setWorkingScale(200);
    expect(hasDrift(s())).toBe(true);
    s().restoreView();
    expect(hasDrift(s())).toBe(false);

    s().setWorkingScale(200);
    expect(s().updateViewFromWorking()).toBe(true);
    expect(hasDrift(s())).toBe(false);
    expect(s().settingsViewId).toBe(viewId);
  });
});
