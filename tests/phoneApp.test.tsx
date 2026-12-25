// @vitest-environment jsdom
/** Ownplan on a phone: the drawer, what opens, and that nothing can be picked or changed. */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@state/phone', () => ({ PHONE: true, PHONE_DPR_3D: [1, 1.5], isPhone: () => true }));
vi.mock('@render/Viewport2D', () => ({ Viewport2D: () => <i>a plan</i> }));
vi.mock('@render/Viewport3D', () => ({ Viewport3D: () => <i>a 3D view</i> }));

import { emptyModel, type SceneModel } from '@core/index';
import { registerCamera3dGetter, registerCamera3dTaker, registerCameraGetter, registerCameraTaker, registerHome } from '@render/cameraBridge';
import { useStore } from '@state/store';
import { useOpening } from '@state/opening';
import { fromMark, MARK_KEY, stop3d, usePhone3d } from '@state/phone3d';
import { quality3dOf } from '@state/realLight';
import { DEFAULT_TEXTURE_BUDGET } from '@render/scene3d/textureStore';
import '@ui/commands';
import { PhoneApp } from '@ui/phone/PhoneApp';
import { byHand } from '@ui/phone/TouchPlane';
import { drawerSections, firstToShow } from '@ui/phone/drawerRows';
import { useNavInput } from '@ui/navigator/useNavRows';
import type { NavInput } from '@ui/navigator/navModel';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const SEEN = 'cadd.whatsnew.lastSeen';

const model = (): SceneModel => {
  const m = emptyModel();
  m.views.gf = { id: 'gf', name: 'Ground floor', kind: 'plan', levelId: 'level-0', scale: 100 };
  m.views.ff = { id: 'ff', name: 'Garden', kind: 'plan', levelId: 'level-0', scale: 100 };
  m.views.v3 = { id: 'v3', name: 'From the street', kind: '3d', scale: 100, camera3d: { position: [9000, 0, 2000], target: [0, 0, 0] } } as never;
  m.sheets.s1 = { id: 's1', name: 'A100 Plans', number: 'A100', size: 'A3', viewports: {} } as never;
  return m;
};
const row = (name: string) => screen.getByRole('button', { name: new RegExp(name) });
const openDrawer = () => fireEvent.click(screen.getByRole('button', { name: 'Views and sheets' }));
const title = () => document.querySelector('.ph-title')!.textContent;
const focused = () => s().tiles.tiles[s().tiles.focusedTileId]!;

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  // A browser that draws; jsdom has no canvas.
  HTMLCanvasElement.prototype.getContext = (() => ({ getExtension: () => null })) as never;
});
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(SEEN, '2099-01-01');
  usePhone3d.setState(fromMark(null));
  useStore.setState({ model: model() });
});
afterEach(() => {
  cleanup();
  useOpening.setState({ what: null });
  useStore.setState(INITIAL_STATE, true);
});

const inputOf = (m: SceneModel): NavInput => {
  useStore.setState({ model: m });
  let input!: NavInput;
  const Read = () => ((input = useNavInput()), null);
  render(<Read />).unmount();
  return input;
};
const listed = (m: SceneModel) =>
  drawerSections(inputOf(m), new Set()).map((x) => [x.label, ...x.rows.filter((r) => !r.node.children).map((r) => r.node.label)]);

describe('the drawer', () => {
  it('lists saved views and sheets, and nothing of the model behind them', () => {
    const [views, sheets] = listed(model());
    expect(views).toEqual(['Views', 'Ground floor', 'Garden', 'From the street']);
    expect(sheets[0]).toBe('Sheets');
    expect(sheets).toHaveLength(2);
  });

  it('lists the storeys of a project without saved plans', () => {
    const m = model();
    m.views = {};
    const [views] = listed(m);
    expect(views).toContain(Object.values(m.levels)[0].name);
  });

  it('opens a view at a tap, and closes', () => {
    render(<PhoneApp />);
    openDrawer();
    fireEvent.click(row('Garden'));
    expect(document.querySelector('.ph-drawer')).toBeNull();
    expect(s().activeViewId).toBe('ff');
    expect(title()).toBe('Garden');
    openDrawer();
    expect(row('Garden').getAttribute('aria-current')).toBe('true');
    fireEvent.click(row('From the street'));
    expect(focused().item.kind).toBe('3d');
    expect(screen.getByText('a 3D view')).toBeTruthy();
    openDrawer();
    fireEvent.click(row('A100'));
    expect(focused().item).toMatchObject({ kind: 'sheet', refId: 's1' });
  });

  it('closes in a browser whose scrollIntoView returns a promise', () => {
    // Chrome's does: an effect that hands that promise back to React stops the app when the drawer closes.
    const had = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    const scroll = vi.fn(() => Promise.resolve());
    Object.defineProperty(Element.prototype, 'scrollIntoView', { value: scroll, configurable: true, writable: true });
    try {
      render(<PhoneApp />);
      openDrawer();
      fireEvent.click(row('Garden'));
      expect(title()).toBe('Garden');
      openDrawer(); // now with a current row to scroll to
      expect(scroll).toHaveBeenCalled();
      fireEvent.click(row('A100'));
      expect(document.querySelector('.ph-drawer')).toBeNull();
      expect(focused().item).toMatchObject({ kind: 'sheet', refId: 's1' });
    } finally {
      if (had) Object.defineProperty(Element.prototype, 'scrollIntoView', had);
      else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('takes the open view back to how it was saved', () => {
    render(<PhoneApp />);
    openDrawer();
    fireEvent.click(row('Garden'));
    const home = vi.fn();
    registerHome(home, focused().id);
    openDrawer();
    fireEvent.click(row('Garden'));
    expect(home).toHaveBeenCalledTimes(1);
    expect(s().activeViewId).toBe('ff');
    registerHome(null, focused().id);
  });
});

describe('what a phone opens on', () => {
  const on3d = () => {
    render(<PhoneApp />);
    openDrawer();
    fireEvent.click(row('From the street'));
    cleanup();
  };

  it('is a sheet after a 3D view it was lost in, with 3D still in the drawer', () => {
    on3d();
    usePhone3d.setState(fromMark('opening'));
    render(<PhoneApp />);
    expect(focused().item.kind).toBe('sheet');
    openDrawer();
    fireEvent.click(row('From the street'));
    expect(screen.getByText('a 3D view')).toBeTruthy();
    expect(localStorage.getItem(MARK_KEY)).toBe('opening');
  });

  it('leaves its mark anew for every 3D view', () => {
    const m = model();
    m.views.v4 = { ...m.views.v3, id: 'v4', name: 'From the garden' } as never;
    useStore.setState({ model: m });
    render(<PhoneApp />);
    openDrawer();
    fireEvent.click(row('From the street'));
    localStorage.removeItem(MARK_KEY);
    openDrawer();
    fireEvent.click(row('From the garden'));
    expect(localStorage.getItem(MARK_KEY)).toBe('opening');
  });

  it('says so where a 3D view has stopped, and goes to a sheet in the next project', () => {
    on3d();
    useStore.setState({ currentProject: { kind: 'project', id: 1, name: 'One' } });
    render(<PhoneApp />);
    act(() => stop3d(true, `project,1,${focused().item.refId}`));
    expect(document.querySelector('.ph-cannot')).not.toBeNull();
    act(() => useStore.setState({ currentProject: { kind: 'project', id: 2, name: 'Two' } }));
    expect(document.querySelector('.ph-cannot')).toBeNull();
    expect(focused().item.kind).toBe('sheet');
  });

  it('waits for the graphics a phone took in the back until it is in front again', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const state = (v: string) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: v });
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
    };
    render(<PhoneApp />);
    openDrawer();
    fireEvent.click(row('From the street'));
    state('hidden');
    document.querySelector('.ph-view')!.dispatchEvent(new Event('webglcontextlost'));
    act(() => void vi.advanceTimersByTime(60_000));
    expect(document.querySelector('.ph-cannot')).toBeNull();
    state('visible');
    document.querySelector('.ph-view')!.dispatchEvent(new Event('webglcontextrestored'));
    act(() => void vi.advanceTimersByTime(60_000));
    expect(document.querySelector('.ph-cannot')).toBeNull();
    document.querySelector('.ph-view')!.dispatchEvent(new Event('webglcontextlost'));
    act(() => void vi.advanceTimersByTime(60_000));
    expect(document.querySelector('.ph-cannot')).not.toBeNull();
    expect(localStorage.getItem(MARK_KEY)).toBe('lost');
    vi.useRealTimers();
  });

  it('is a sheet, else a plan', () => {
    expect(firstToShow(inputOf(model()))!.target).toMatchObject({ t: 'sheet', id: 's1' });
    const m = model();
    m.sheets = {};
    expect(firstToShow(inputOf(m))!.target).toMatchObject({ t: 'view', id: 'gf' });
  });

  it('is one picture where the project was saved with several', () => {
    act(() => void s().splitTile(s().tiles.focusedTileId, 'right'));
    render(<PhoneApp />);
    expect(Object.keys(s().tiles.tiles)).toHaveLength(1);
  });
});

describe('touch', () => {
  const cams = () => {
    const id = focused().id;
    const take = vi.fn();
    const take3d = vi.fn();
    registerCameraGetter(() => ({ x: 0, y: 0, zoom: 0.1 }), id);
    registerCameraTaker(take, id);
    registerCamera3dGetter(() => ({ position: [0, -9000, 2000], target: [0, 0, 0] }), id);
    registerCamera3dTaker(take3d, id);
    return { take, take3d };
  };
  const finger = (type: 'Down' | 'Move' | 'Up', id: number, x: number, y: number) => {
    const e = new MouseEvent(`pointer${type.toLowerCase()}`, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.assign(e, { pointerId: id, pointerType: 'touch' });
    act(() => void document.querySelector('.ph-touch')!.dispatchEvent(e));
  };

  it('a tap, a long press and a key change nothing', () => {
    render(<PhoneApp />);
    const { take } = cams();
    const before = s();
    finger('Down', 1, 100, 100);
    finger('Move', 1, 103, 102);
    finger('Up', 1, 103, 102);
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    document.querySelector('.ph-touch')!.dispatchEvent(menu);
    expect(menu.defaultPrevented).toBe(true);
    const heard = vi.fn();
    window.addEventListener('keydown', heard);
    for (const key of ['Delete', 'w', 'Escape', 'z']) fireEvent.keyDown(document.body, { key, ctrlKey: key === 'z' });
    window.removeEventListener('keydown', heard);
    expect(heard).not.toHaveBeenCalled();
    expect(take).not.toHaveBeenCalled();
    expect(s().model).toBe(before.model);
    expect(s().selection).toBe(before.selection);
    expect(s().tiles).toBe(before.tiles);
  });

  it('one finger moves a plan and two zoom it', () => {
    render(<PhoneApp />);
    openDrawer();
    fireEvent.click(row('Garden'));
    expect(screen.queryByRole('group', { name: 'One-finger swipe' })).toBeNull();
    const { take, take3d } = cams();
    finger('Down', 1, 100, 100);
    finger('Move', 1, 120, 100);
    finger('Move', 1, 170, 100);
    finger('Up', 1, 170, 100);
    expect(take.mock.calls.at(-1)![0].x).toBeCloseTo(-500);
    expect(take.mock.calls.at(-1)![0].zoom).toBe(0.1);
    take.mockClear();
    byHand.moved = false;
    finger('Down', 1, 100, 100);
    finger('Down', 2, 200, 100);
    finger('Move', 2, 300, 100);
    finger('Up', 2, 300, 100);
    finger('Up', 1, 100, 100);
    expect(take.mock.calls.at(-1)![0].zoom).toBeCloseTo(0.2);
    // So it stays there when the phone is turned.
    expect(byHand.moved).toBe(true);
    expect(take3d).not.toHaveBeenCalled();
  });

  it('one finger orbits by default and can turn in place instead', () => {
    render(<PhoneApp />);
    openDrawer();
    fireEvent.click(row('From the street'));
    const { take3d } = cams();
    document.querySelector('.ph-touch')!.getBoundingClientRect = () => new DOMRect(0, 0, 390, 800);
    const swipe = () => {
      finger('Down', 1, 100, 100);
      finger('Move', 1, 120, 100);
      finger('Move', 1, 180, 100);
      finger('Up', 1, 180, 100);
    };
    expect(row('Orbit').getAttribute('aria-pressed')).toBe('true');
    swipe();
    const orbit = take3d.mock.calls.at(-1)![0];
    expect(orbit.target).toEqual([0, 0, 0]);
    expect(orbit.position[0]).not.toBe(0);
    fireEvent.click(row('Look around'));
    expect(row('Look around').getAttribute('aria-pressed')).toBe('true');
    swipe();
    const cam = take3d.mock.calls.at(-1)![0];
    expect(cam.position).toEqual([0, -9000, 2000]);
    expect(cam.target[0]).toBeLessThan(0);
  });
});

describe('the first visit', () => {
  it('has a short welcome with one button, once, and nothing about what is new', () => {
    localStorage.removeItem(SEEN);
    render(<PhoneApp />);
    const card = screen.getByRole('dialog');
    expect(card.textContent).toContain('Drawing needs a computer.');
    expect(card.querySelectorAll('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Look around' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    cleanup();
    render(<PhoneApp />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says nothing to somebody who was here before', () => {
    localStorage.setItem(SEEN, '2020-01-01');
    render(<PhoneApp />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('what a phone spends', () => {
  it('is the lighter 3D, whatever the card or the setting says', () => {
    expect(quality3dOf({ quality: 'high', gpu: null })).toBe('laptop');
    expect(quality3dOf({ quality: 'auto', gpu: 'GeForce RTX 4080' })).toBe('laptop');
    expect(DEFAULT_TEXTURE_BUDGET).toBe(192 * 1024 * 1024);
  });
});
