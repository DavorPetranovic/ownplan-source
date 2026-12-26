// @vitest-environment jsdom
/** What a visitor sees while a project, or the first picture of a 3D view, is on its way. */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { emptyModel, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import { useLight3dPrefs } from '@state/realLight';
import { awaitPicture, beginOpening, covered, nothingDrawn, tellBytes, tellStage, useOpening } from '@state/opening';
import { sayDemoUnread, tryDemoAgain, useDemoUnread } from '@state/demoUnread';
import { DemoUnread } from '@ui/DemoUnread';
import { OpeningCover } from '@ui/OpeningCover';
import { WelcomeOverlay } from '@ui/WelcomeOverlay';
import { ViewLoading } from '@ui/tiles/ViewLoading';
import { forgetCanvas, setBuilt, setPacks, setPlantsComing, setPreparing, setPrograms, setSeen, usePreparing } from '@state/preparing';
import { singleLayout } from '@state/tileLayout';
import { InTurn } from '../src/render/scene3d/InTurn';
import { inSlices } from '../src/render/slices';
import { onHeld, WarmView3D, warmViewOf } from '../src/render/WarmView3D';

vi.mock('../src/render/Viewport3D', () => ({ Viewport3D: () => <i>at work</i> }));

const INITIAL_STATE = useStore.getState();
const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useOpening.setState({ what: null });
  useStore.setState(INITIAL_STATE, true);
});

describe('a project on its way', () => {
  it('covers the canvas at once, says so a little later, and goes after the model is there', () => {
    const { container } = render(<OpeningCover />);
    expect(container.innerHTML).toBe('');
    let end = () => {};
    act(() => void (end = beginOpening('demo')));
    expect(container.firstChild).not.toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    pass(400);
    expect(screen.getByRole('status').textContent).toBe('Loading the demo');
    act(() => end());
    pass(100);
    expect(container.innerHTML).toBe('');
  });

  it('stays covered for the one asked for last', () => {
    const first = beginOpening('start');
    beginOpening('project');
    first();
    vi.advanceTimersByTime(100);
    expect(useOpening.getState().what).toBe('project');
  });

  it('speaks at once where the page itself was the first sign of loading', () => {
    useOpening.setState({ n: 0 });
    render(<OpeningCover />);
    act(() => void beginOpening('start'));
    expect(screen.getByRole('status').textContent).toBe('Loading');
  });

  it('gives a size only where the server says it, and reads out stages, not numbers', () => {
    const { container } = render(<OpeningCover />);
    act(() => void beginOpening('demo'));
    pass(400);
    const count = () => container.querySelector('.loading-count')?.textContent ?? null;
    act(() => tellBytes(3_140_000, null));
    expect(count()).toBeNull();
    act(() => tellBytes(3_140_000, 8_800_000));
    expect(count()).toBe('3.1 of 8.8 MB');
    expect(screen.getByRole('status').textContent).toBe('Loading the demo');
    const bar = () => Number(screen.getByRole('progressbar').getAttribute('aria-valuenow'));
    expect(bar()).toBe(10);
    act(() => tellStage('open'));
    expect(screen.getByRole('status').textContent).toBe('Opening the model');
    // From here on the number is that of the bar.
    expect(count()).toBe('30 %');
    expect(bar()).toBe(30);
  });

  it('shows the same display when a demo that did not load is tried again, at once', () => {
    const { container } = render(<><OpeningCover /><DemoUnread /></>);
    act(() => sayDemoUnread());
    expect(screen.getByRole('alert').textContent).toContain('Try again');
    act(() => {
      tryDemoAgain();
      beginOpening('demo');
    });
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => tellBytes(3_140_000, 8_800_000));
    expect(screen.getByRole('progressbar')).not.toBeNull();
    expect(container.querySelector('.loading-count')?.textContent).toBe('3.1 of 8.8 MB');
    act(() => sayDemoUnread());
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Try again');
    useDemoUnread.setState({ on: null, busy: false });
  });

  it('has a bar that is not full while a 3D view may still be prepared', () => {
    beginOpening('project');
    for (const stage of ['open', 'view'] as const) tellStage(stage);
    expect(useOpening.getState().bar.at).toBeLessThan(0.6);
  });

  it('stays until a 3D view it opens on has something to show', () => {
    const end = beginOpening('demo');
    const seen = awaitPicture();
    end();
    vi.advanceTimersByTime(1000);
    expect(useOpening.getState()).toMatchObject({ what: 'demo', stage: 'view' });
    seen();
    vi.advanceTimersByTime(200);
    expect(useOpening.getState().what).toBeNull();
  });

  it('does not wait for ever for a view that shows nothing', () => {
    const end = beginOpening('demo');
    const seen = awaitPicture();
    end();
    vi.advanceTimersByTime(60_000);
    expect(useOpening.getState().what).toBeNull();
    seen();
  });

  it('is uncovered when opening fails', async () => {
    await expect(covered('project', () => Promise.reject(new Error('no')))()).rejects.toThrow('no');
    vi.advanceTimersByTime(100);
    expect(useOpening.getState().what).toBeNull();
  });
});

describe('the welcome window', () => {
  const button = () => screen.getAllByRole('button').find((b) => b.className === 'welcome-cta')!.textContent;
  it('leads to what is open', () => {
    useStore.setState({ model: emptyModel(), currentProject: null });
    render(<WelcomeOverlay />);
    expect(button()).toBe('Start drawing');
    act(() => void beginOpening('demo'));
    expect(screen.getByText('Free for personal use and small and medium-sized businesses*')).toBeTruthy();
    const terms = screen.getByRole('link', { name: 'Licence terms' });
    expect(terms.getAttribute('href')).toBe('https://github.com/DavorPetranovic/ownplan-source/blob/main/LICENSE');
    expect(terms.parentElement?.textContent).toContain('fewer than 100 staff and less than USD 10 million in gross revenue over the past 12 months');
    expect(button()).toBe('See the demo');
    expect(screen.queryByText(/start drawing on the empty project/)).toBeNull();
    // What goes on behind it is told in it.
    expect(document.querySelector('.welcome-loading')?.textContent).toContain('Loading the demo');
    // Beside the way on, and neither scrolls out of sight or lies over the other.
    const foot = document.querySelector('.welcome-foot')!;
    expect([...foot.children].map((e) => e.className)).toEqual(['welcome-loading', 'welcome-cta']);
    expect(foot.closest('.welcome-scroll')).toBeNull();
  });
});

describe('the display over a 3D view', () => {
  it('speaks only when it takes a while, and only over its own view', () => {
    const { container } = render(
      <div>
        <canvas />
        <ViewLoading />
      </div>,
    );
    const canvas = container.querySelector('canvas')!;
    const says = () => screen.queryByRole('status')?.textContent ?? '';
    act(() => setSeen(canvas));
    act(() => setPreparing(document.createElement('canvas'), true));
    pass(1000);
    expect(says()).toBe('');
    act(() => setPreparing(canvas, true));
    pass(500);
    expect(says()).toBe('');
    pass(500);
    expect(says()).toBe('Preparing the 3D view');
    act(() => setPrograms(canvas, 45, 131));
    const shown = () => Number(/scaleX\((.*)\)/.exec(container.querySelector<HTMLElement>('.loading-fill')!.style.transform)![1]);
    const count = () => container.querySelector('.loading-count')?.textContent;
    expect(shown()).toBeGreaterThan(0);
    expect(count()).toBe(`${Math.round(shown() * 100)} %`);
    act(() => {
      setPlantsComing(canvas, true);
      setPacks(canvas, { ready: 2, all: 9 });
      setPreparing(canvas, false);
    });
    expect(says()).toBe('Loading the plants');
    expect(count()).toBe(`${Math.round(shown() * 100)} %`);
    const before = shown();
    act(() => setPacks(canvas, { ready: 9, all: 9 }));
    expect(says()).toBe('Preparing the plants');
    expect(shown()).toBeGreaterThan(before);
    const here = shown();
    act(() => setBuilt(canvas, 0.5));
    const packed = shown();
    expect(packed).toBeGreaterThan(here);
    // Their programs are asked for next: the bar goes on.
    act(() => setPrograms(canvas, 131, 140));
    expect(shown()).toBe(packed);
    act(() => setPrograms(canvas, 138, 140));
    expect(shown()).toBeGreaterThan(packed);
    expect(shown()).toBeLessThan(1);
  });

  it('is not full before the finished picture is on the screen, and then goes by itself', () => {
    let now = 0;
    let frame: (() => void) | null = null;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => ((frame = f), 1));
    vi.stubGlobal('cancelAnimationFrame', () => (frame = null));
    /** A frame that comes `ms` after the one before. */
    const draw = (ms: number) => act(() => {
      now += ms;
      const f = frame;
      frame = null;
      f?.();
    });
    try {
      const { container } = render(<div><canvas /><ViewLoading /></div>);
      const canvas = container.querySelector('canvas')!;
      act(() => (setSeen(canvas), setPreparing(canvas, true)));
      pass(800);
      act(() => setPreparing(canvas, false));
      const says = () => `${screen.queryByRole('status')?.textContent} ${container.querySelector('.loading-count')?.textContent}`;
      const waiting = says();
      // The work that the finished picture takes holds the page.
      draw(3000);
      draw(20);
      pass(5000);
      draw(900);
      draw(20);
      draw(20);
      expect(says()).toBe(waiting);
      draw(20);
      expect(says()).toBe('Preparing the 3D view 100 %');
      expect(container.querySelector('.loading.done')).not.toBeNull();
      pass(1000);
      expect(screen.queryByRole('status')).toBeNull();
      // A computer on which every frame is slow is not kept waiting for ever.
      act(() => setPreparing(canvas, true));
      pass(800);
      act(() => setPreparing(canvas, false));
      for (let i = 0; i < 25; i++) draw(300);
      expect(container.querySelector('.loading.done')).not.toBeNull();
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it('holds the cover of an opening project only where nothing but 3D is open', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(500);
    const opened = () => {
      const end = beginOpening('project');
      // Long enough for the cover to say so.
      useOpening.setState({ since: -Infinity });
      const { unmount } = render(<div><canvas /><ViewLoading /></div>);
      end();
      pass(100);
      const still = useOpening.getState().what !== null;
      // The view that has nothing to show yet says so at once, where it is not covered.
      expect(screen.queryByRole('status')?.textContent ?? null).toBe(still ? null : 'Preparing the 3D view');
      unmount();
      return still;
    };
    useStore.setState({ tiles: singleLayout('t', { kind: '3d', refId: null }) });
    expect(opened()).toBe(true);
    const { tiles } = useStore.getState();
    const [id, tile] = Object.entries(tiles.tiles)[0];
    useStore.setState({ tiles: { ...tiles, tiles: { [id]: tile, plan: { ...tile, id: 'plan', item: { kind: 'plan', refId: null } } } } as unknown as typeof tiles });
    expect(opened()).toBe(false);
    vi.restoreAllMocks();
  });

  it('remembers no canvas that has gone', () => {
    const canvas = document.createElement('canvas');
    setPreparing(canvas, true);
    setSeen(canvas);
    setPreparing(canvas, false);
    expect(usePreparing.getState().views.has(canvas)).toBe(true);
    forgetCanvas(canvas);
    // What else leaves with it has its last word.
    setPreparing(canvas, false);
    setPlantsComing(canvas, false);
    setPrograms(canvas, 3, 4);
    expect(usePreparing.getState().views.has(canvas)).toBe(false);
  });
});

describe('work in pieces', () => {
  it('mounts parts one after another, in their order', () => {
    const { container, rerender } = render(<InTurn><i>1</i><i>2</i><i>3</i></InTurn>);
    expect(container.textContent).toBe('1');
    pass(0);
    expect(container.textContent).toBe('12');
    pass(0);
    expect(container.textContent).toBe('123');
    rerender(<InTurn now><i>1</i><i>2</i></InTurn>);
    expect(container.textContent).toBe('12');
  });

  it('runs steps to the end, and stops when told', () => {
    const seen: number[] = [];
    const steps = function* () {
      for (let i = 0; i < 3; i++) {
        seen.push(i);
        vi.advanceTimersByTime(0);
        yield;
      }
    };
    const done = vi.fn();
    inSlices(steps(), done);
    expect(seen).toEqual([]);
    vi.runAllTimers();
    expect([seen, done.mock.calls.length]).toEqual([[0, 1, 2], 1]);
    inSlices(steps(), done)();
    vi.runAllTimers();
    expect(done).toHaveBeenCalledTimes(1);
  });
});

describe('what is known of a model before it is shown', () => {
  it('an empty one holds nothing and has no view to prepare', () => {
    expect(nothingDrawn(emptyModel())).toBe(true);
    expect(warmViewOf(emptyModel())).toBeNull();
  });
});

describe('the hidden canvas that gets the programs ready', () => {
  const litModel = (): SceneModel => {
    const m = emptyModel();
    const view = { id: 'lit', name: 'Lit', kind: '3d', camera3d: { position: [1, 1, 1], target: [0, 0, 0] } };
    return { ...m, views: { lit: view } } as unknown as SceneModel;
  };
  /** The page is held: the clock goes on and no timer runs. */
  const hold = (ms: number) => vi.setSystemTime(Date.now() + ms);
  const atWork = () => screen.queryByText('at work') !== null;
  beforeEach(() => {
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    useLight3dPrefs.setState((s) => ({ light: { ...s.light, on: true } }));
    useStore.setState({ model: litModel() });
  });
  afterEach(() => void vi.restoreAllMocks());

  it('goes at the first press or key, comes back after a pause, and not for ever', () => {
    render(<WarmView3D />);
    pass(1400);
    expect(atWork()).toBe(false);
    for (const type of ['pointerdown', 'keydown', 'wheel']) {
      pass(1600);
      expect(atWork()).toBe(true);
      act(() => void window.dispatchEvent(new Event(type)));
      expect(atWork()).toBe(false);
    }
    pass(60_000);
    expect(atWork()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not start where opening the model held the page', () => {
    act(() => void beginOpening('demo'));
    render(<WarmView3D />);
    hold(2000);
    pass(100);
    act(() => useOpening.setState({ what: null }));
    pass(10_000);
    expect(atWork()).toBe(false);
  });

  it('does not start where the first picture of the plan held the page', () => {
    render(<WarmView3D />);
    pass(100);
    hold(2000);
    pass(10_000);
    expect(atWork()).toBe(false);
  });

  it('stays away once it has held the page itself', () => {
    render(<WarmView3D />);
    pass(1600);
    expect(atWork()).toBe(true);
    hold(2000);
    pass(100);
    expect(atWork()).toBe(false);
    pass(10_000);
    expect(atWork()).toBe(false);
  });

  it('does not take a page in the background for a held one', () => {
    const then = vi.fn();
    const end = onHeld(then);
    const seen = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    pass(100);
    hold(60_000);
    pass(100);
    seen.mockReturnValue('visible');
    pass(100);
    expect(then).not.toHaveBeenCalled();
    hold(2000);
    pass(100);
    expect(then).toHaveBeenCalledTimes(1);
    end();
  });
});
