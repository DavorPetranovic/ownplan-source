// @vitest-environment jsdom
/** The rules of the phone: what counts as one, when it opens 3D, and where fingers take a camera. */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewCamera, ViewCamera3D } from '@core/index';
import { isPhone } from '@state/phone';
import { fromMark, MARK_KEY, opens3d, usePhone3d, begin3d, ask3d, stop3d } from '@state/phone3d';
import { hoverBy, lookBy, movePlan, onSmallScreen, orbitBy, pinchBy, stands, uprightFov, walkBy } from '../src/render/phoneCamera';
import { moveViewBy } from '@ui/SheetView';

const away = (...a: readonly (readonly number[])[]): number => Math.hypot(...a[0].map((v, i) => v - a[1][i]));

describe('what counts as a phone', () => {
  it.each([
    ['a small phone', true, 360, 640, true],
    ['a large phone', true, 430, 932, true],
    ['a phone held sideways', true, 932, 430, true],
    ['a tablet', true, 768, 1024, false],
    ['a small tablet', true, 600, 960, false],
    ['a laptop with a mouse', false, 1440, 900, false],
    ['a small screen with a mouse', false, 480, 800, false],
  ])('%s', (_, coarse, w, h, is) => expect(isPhone(coarse, w, h)).toBe(is));
});

describe('a 3D view the phone does not get through', () => {
  const mark = () => localStorage.getItem(MARK_KEY);
  const visit = () => usePhone3d.setState(fromMark(mark()));
  const state = (v: string) => Object.defineProperty(document, 'visibilityState', { configurable: true, value: v });
  beforeEach(() => {
    localStorage.clear();
    visit();
  });
  afterEach(() => state('visible'));

  it('leaves no mark after the first complete picture', () => {
    const b = begin3d();
    expect(mark()).toBe('opening');
    b.done();
    expect(mark()).toBeNull();
    visit();
    expect(opens3d(usePhone3d.getState())).toBe(true);
  });

  it('opens on something else at the next visit, until one is picked and comes through', () => {
    begin3d();
    // The tab is gone here.
    visit();
    expect(opens3d(usePhone3d.getState())).toBe(false);
    ask3d();
    expect(opens3d(usePhone3d.getState())).toBe(true);
    begin3d().done();
    expect(mark()).toBeNull();
    expect(usePhone3d.getState().lost).toBe(false);
  });

  it('keeps the mark of an earlier visit when another view is left half way', () => {
    begin3d();
    visit();
    ask3d();
    begin3d().leave();
    expect(mark()).toBe('lost');
  });

  it('does not blame a view that was left, or a page that was closed or put to the back', () => {
    begin3d().leave();
    expect(mark()).toBeNull();
    const b = begin3d();
    state('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(mark()).toBeNull();
    state('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(mark()).toBe('opening');
    window.dispatchEvent(new Event('pagehide'));
    expect(mark()).toBeNull();
    b.leave();
  });

  it('remembers a picture that stopped in front of the visitor, not one the phone stopped in the back', () => {
    stop3d(false, 'a');
    expect(mark()).toBeNull();
    expect(usePhone3d.getState().stopped).toBe('a');
    expect(opens3d(usePhone3d.getState())).toBe(true);
    ask3d();
    expect(usePhone3d.getState().stopped).toBeNull();
    stop3d(true, 'a');
    expect(mark()).toBe('lost');
    expect(opens3d(usePhone3d.getState())).toBe(false);
  });

  it('works where the browser keeps nothing', () => {
    const no = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => begin3d().done()).not.toThrow();
    no.mockRestore();
  });
});

describe('a view framed on a large screen', () => {
  it('keeps its lens on a wide screen and widens it on an upright one, within reason', () => {
    expect(uprightFov(45, 1.6)).toBe(45);
    expect(uprightFov(45, 0)).toBe(45);
    const upright = uprightFov(45, 0.48);
    expect(upright).toBeGreaterThan(60);
    expect(uprightFov(70, 0.4)).toBe(78);
    expect(uprightFov(90, 0.4)).toBe(90);
    // As much to the sides as a picture of 0.8 has.
    const side = (fov: number, aspect: number) => Math.tan((fov * Math.PI) / 360) * aspect;
    expect(side(upright, 0.48)).toBeCloseTo(side(45, 0.8), 6);
  });

  it('shows the whole drawing where the saved camera nearly did, and the saved part where it was close up', () => {
    const size = { width: 390, height: 800 };
    const fit: ViewCamera = { x: 0, y: 0, zoom: 0.01 };
    expect(onSmallScreen({ x: 5, y: 5, zoom: 0.04 }, size, fit)).toBe(fit);
    expect(onSmallScreen({ x: 5, y: 5, zoom: 0.4 }, size, fit)).toEqual({ x: 5, y: 5, zoom: 0.4 * (390 / 1500) });
    expect(onSmallScreen({ x: 5, y: 5, zoom: 0.4 }, { width: 0, height: 0 }, fit).zoom).toBe(0.4);
  });
});

describe('fingers', () => {
  it('keep the point of a plan they hold, through a move and a pinch', () => {
    const cam: ViewCamera = { x: 1000, y: 2000, zoom: 0.05 };
    const under = (c: ViewCamera, [px, py]: readonly [number, number]) => [c.x + px / c.zoom, c.y - py / c.zoom];
    for (const grow of [1, 1.7, 0.4]) {
      const next = movePlan(cam, [40, -30], [-60, 80], grow);
      expect(next.zoom).toBeCloseTo(0.05 * grow);
      expect(away(under(cam, [40, -30]), under(next, [-60, 80]))).toBeLessThan(1e-6);
    }
    expect(movePlan(cam, [0, 0], [0, 0], 1e9).zoom).toBe(100);
  });

  it('keep the point of a sheet they hold', () => {
    const v = { k: 2, x: 10, y: 20 };
    const next = moveViewBy(v, [100, 50], [130, 90], 1.5);
    expect(next.k).toBe(3);
    expect((130 - next.x) / next.k).toBeCloseTo((100 - v.x) / v.k);
    expect((90 - next.y) / next.k).toBeCloseTo((50 - v.y) / v.k);
  });

  const cam: ViewCamera3D = { position: [0, -10000, 3000], target: [0, 0, 1000], fov: 50 };
  const far = (c: ViewCamera3D) => away(c.position, c.target);

  it('turn a 3D view about what it looks at and never over the top', () => {
    const next = orbitBy(cam, 100, 0, 800);
    expect(next.target).toEqual(cam.target);
    expect(far(next)).toBeCloseTo(far(cam), 3);
    expect(next.position[2]).toBeCloseTo(cam.position[2], 3);
    // The picture goes along with the finger: to the right, so the eye goes to the left.
    expect(next.position[0]).toBeLessThan(0);
    expect(orbitBy(cam, 0, 100, 800).position[2]).toBeGreaterThan(cam.position[2]);
    const top = orbitBy(cam, 0, 5000, 800);
    expect(top.position[2]).toBeGreaterThan(cam.target[2]);
    expect(Math.abs(top.position[1])).toBeGreaterThan(0);
  });

  it('come nearer with a pinch and walk on past what the view looks at', () => {
    const near = pinchBy(cam, [0, 0], [0, 0], 2, 800);
    expect(far(near)).toBeCloseTo(far(cam) / 2, 3);
    expect(away(near.target, cam.target)).toBeLessThan(1e-6);
    let c = cam;
    for (let i = 0; i < 12; i++) c = pinchBy(c, [0, 0], [0, 0], 1.5, 800);
    expect(far(c)).toBeGreaterThanOrEqual(1500 - 1e-6);
    expect(c.position[1]).toBeGreaterThan(0);
    expect(pinchBy(cam, [0, 0], [50, 0], 1, 800).position[0]).toBeLessThan(0);
    expect(pinchBy(cam, [0, 0], [0, 50], 1, 800).position[2]).toBeGreaterThan(cam.position[2]);
  });
});

describe('fingers where somebody stands', () => {
  const eye = 1600;
  const cam: ViewCamera3D = { position: [0, -10000, eye], target: [0, 0, 1000], fov: 50 };

  it('orbits back to the original eye level without sinking below it', () => {
    const high = orbitBy(cam, 0, 125, 800, cam);
    expect(high.position[2]).toBeGreaterThan(eye);
    const back = orbitBy(high, 0, -500, 800, cam);
    expect(back.position[2]).toBeCloseTo(eye, 6);
    expect(back.target).toEqual(cam.target);
  });

  it('is a view that does not look down from above', () => {
    expect(stands(cam)).toBe(true);
    expect(stands({ position: [0, 0, 1600], target: [0, 5000, 4000] })).toBe(true);
    expect(stands({ position: [0, -10000, 9000], target: [0, 0, 0] })).toBe(false);
  });

  it('one turns the head: the eye stays and the picture goes along', () => {
    const next = lookBy(cam, 100, 60, 800);
    expect(next.position).toEqual(cam.position);
    expect(away(next.position, next.target)).toBeCloseTo(away(cam.position, cam.target), 3);
    expect(next.target[0]).toBeLessThan(0);
    expect(next.target[2]).toBeGreaterThan(cam.target[2]);
    expect(lookBy(cam, 0, -1e5, 800).target[2]).toBeGreaterThan(eye - 10100);
  });

  it('two walk at the height of the eyes and never go under it', () => {
    let c = cam;
    for (let i = 0; i < 12; i++) c = walkBy(c, [0, 0], [0, 0], 1.5, 800, cam);
    expect(c.position[2]).toBeCloseTo(eye, 6);
    expect(walkBy(cam, [0, 0], [0, 80], 1, 800, cam).position[2]).toBeGreaterThan(eye);
    expect(walkBy(cam, [0, 0], [0, -80], 1, 800, cam).position[2]).toBeCloseTo(eye, 6);
  });

  it('two never take it through what it looked at, nor far from where it stood', () => {
    let on = cam;
    let back = cam;
    for (let i = 0; i < 30; i++) {
      on = walkBy(on, [0, 0], [0, 0], 2, 800, cam);
      back = walkBy(back, [0, 0], [0, 0], 0.5, 800, cam);
    }
    expect(on.position[1]).toBeCloseTo(-1200, 3);
    expect(away(back.position, cam.position)).toBeCloseTo(away(cam.position, cam.target), 3);
    let aside = lookBy(cam, 900, 0, 800);
    for (let i = 0; i < 30; i++) aside = walkBy(aside, [0, 0], [0, 0], 2, 800, cam);
    expect(away(aside.position, cam.position)).toBeLessThanOrEqual(away(cam.position, cam.target) + 1e-6);
  });

  it('a view from above never goes under the ground', () => {
    const above: ViewCamera3D = { position: [0, -10000, 9000], target: [0, 0, 0] };
    expect(orbitBy(above, 0, -5000, 800).position[2]).toBeGreaterThan(0);
    let on = above;
    let back = above;
    for (let i = 0; i < 30; i++) {
      on = hoverBy(on, [0, 0], [0, -60], 2, 800, above);
      back = hoverBy(back, [0, 0], [0, 0], 0.3, 800, above);
    }
    expect(on.position[2]).toBeGreaterThanOrEqual(500 - 1e-6);
    expect(away(back.position, back.target)).toBeCloseTo(5 * away(above.position, above.target), 3);
  });
});
