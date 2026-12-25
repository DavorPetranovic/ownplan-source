// @vitest-environment jsdom
/**
 * Browser-test round 7, documents group:
 * 1. a saved view is named after its storey (3D: View 3D) and never repeats a name;
 * 2. a dropped drawing keeps the 10 mm margin, and a full sheet places the next
 *    drawing beside the others instead of on top of them;
 * 3. the Wall tool never commits a zero-length wall (double-click, duplicate points);
 * 4. the purge confirm stays open while In Purge ticks change (inline bar since round 9);
 * 5. text in a sheet group's Digits / Start / Step field that is not a number
 *    changes nothing; only an empty Digits field clears the padding;
 * 6. the Text tool HUD repeats no click instruction outside editing;
 * 7. the sheet tile's bottom bar never wraps its buttons.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { dropRectAt, freeDrawingRect } from '@core/index';
import { PurgeBar } from '@ui/navigator/PurgeBar';
import { isPurgeTick } from '@ui/navigator/DocNavigator';
import { numberingEdit } from '@ui/panels/DocRail';
import { TextControls } from '@ui/TextControls';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));

describe('1. saved view names', () => {
  it('a plan view takes its storey name and stays unique after a delete', () => {
    loadDemo();
    const storey = s().model.levels[s().activeLevelId].name;
    const a = s().saveCurrentView(null);
    const b = s().saveCurrentView(null);
    expect(s().model.views[a].name).toBe(storey);
    expect(s().model.views[b].name).toBe(`${storey} 2`);
    s().deleteView(a);
    const c = s().saveCurrentView(null);
    const names = Object.values(s().model.views).map((v) => v.name);
    expect(new Set(names).size).toBe(names.length);
    expect(s().model.views[c].name).toBe(storey);
  });

  it('a 3D view is View 3D, then View 3D 2', () => {
    loadDemo();
    const a = s().saveCurrentView3d(null);
    const b = s().saveCurrentView3d(null);
    const base = s().model.views[a].name;
    expect(base.startsWith('View 3D')).toBe(true);
    expect(s().model.views[b].name).not.toBe(base);
  });
});

describe('2. drawing placement', () => {
  const page = { width: 841, height: 594 };
  it('a drop near the paper edge keeps the 10 mm margin when the frame fits', () => {
    expect(dropRectAt([5, 590], { w: 100, h: 60 }, page)).toEqual({ x: 10, y: 524, w: 100, h: 60 });
    // A frame wider than the margins allow still clamps onto the bare page.
    expect(dropRectAt([5, 300], { w: 830, h: 60 }, page).x).toBe(0);
  });

  it('a full sheet places the next drawing beside the others, never on top', () => {
    const size = { w: 450, h: 534 };
    const first = freeDrawingRect([], size, page);
    const second = freeDrawingRect([first], size, page);
    const overlap =
      second.x < first.x + first.w && first.x < second.x + second.w && second.y < first.y + first.h && first.y < second.y + second.h;
    expect(overlap).toBe(false);
    expect(second.x).toBeGreaterThanOrEqual(first.x + first.w);
  });
});

describe('3. zero-length wall', () => {
  it('a double-click adds one point and Enter commits no wall', () => {
    loadDemo();
    const before = Object.keys(s().model.walls).length;
    s().startDrawWall();
    s().addDrawPoint([1000, 1000]);
    s().addDrawPoint([1000, 1000]);
    expect(s().draw?.points).toHaveLength(1);
    s().closeDraw();
    expect(Object.keys(s().model.walls).length).toBe(before);
  });

  it('finalize drops consecutive duplicates and refuses a run with one distinct point', () => {
    loadDemo();
    const before = Object.keys(s().model.walls).length;
    s().startDrawWall();
    s().closeDraw([
      [0, 0],
      [0, 0],
    ]);
    expect(Object.keys(s().model.walls).length).toBe(before);
    s().startDrawWall();
    s().closeDraw([
      [0, 0],
      [0, 0],
      [2000, 0],
    ]);
    const walls = Object.values(s().model.walls);
    expect(walls.length).toBe(before + 1);
    expect(walls[walls.length - 1].baseline).toEqual([
      [0, 0],
      [2000, 0],
    ]);
  });
});

describe('4. purge confirm stays open on a tick', () => {
  it('a press on an In Purge tick leaves the confirm open; elsewhere closes it', () => {
    const onClose = vi.fn();
    const toggleRef = { current: null };
    const { container } = render(
      <div>
        <span className="dn-pk" data-testid="tick">
          <i />
        </span>
        <span data-testid="other" />
        <PurgeBar summary="Remove 1 view" onPurge={() => {}} onClose={onClose} toggleRef={toggleRef} keepOpenOn={isPurgeTick} />
      </div>,
    );
    fireEvent.mouseDown(container.querySelector('.dn-pk i')!);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(container.querySelector('[data-testid="other"]')!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('5. sheet group numbering input', () => {
  const own = { mode: 'own' as const, start: 100, step: 10, digits: 3 };
  it('text that is not a number changes nothing', () => {
    expect(numberingEdit(own, 'digits', 'Draft')).toBeNull();
    expect(numberingEdit(own, 'step', 'abc')).toBeNull();
    expect(numberingEdit(own, 'start', 'x')).toBeNull();
    expect(numberingEdit(own, 'start', '')).toBeNull();
    expect(numberingEdit(own, 'step', '0')).toBeNull();
  });
  it('an empty Digits field clears the padding; numbers apply', () => {
    expect(numberingEdit(own, 'digits', '  ')).toEqual({ ...own, digits: undefined });
    expect(numberingEdit(own, 'digits', '4')).toEqual({ ...own, digits: 4 });
    expect(numberingEdit(own, 'start', '0')).toEqual({ ...own, start: 0 });
    expect(numberingEdit(own, 'step', '5')).toEqual({ ...own, step: 5 });
  });
});

describe('6. Text tool HUD', () => {
  it('names no surface to click on in a sheet template', () => {
    s().addMasterSpace();
    s().startTextTool();
    const { container } = render(<TextControls />);
    expect(container.textContent).not.toMatch(/click the plan/i);
  });
});

describe('7. sheet tile bottom bar', () => {
  it('sizes to its content so its buttons never wrap', () => {
    const src = readFileSync(join(ROOT, 'src', 'ui', 'SheetView.tsx'), 'utf8');
    const at = src.indexOf('Paper size + view reset chip');
    expect(at).toBeGreaterThan(0);
    const bar = src.slice(at, src.indexOf('</span>', at));
    expect(bar).toContain("whiteSpace: 'nowrap'");
    expect(bar).toContain("width: 'max-content'");
  });
});
