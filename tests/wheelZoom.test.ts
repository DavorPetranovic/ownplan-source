/**
 * The 3D wheel zoom to the cursor and past it (wheelZoom.ts): the pace toward
 * a surface, the steady crawl before it, the pass through, open space, bare
 * ground, the far slip and zoom out, on analytic planes x = const.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ViewCamera3D } from '@core/index';
import { wheelNotches, zoomStep, type V3, type ZoomCast } from '../src/render/wheelZoom';

const X: V3 = [1, 0, 0];
const A: ViewCamera3D = { position: [0, 0, 1600], target: [10000, 0, 1600] };
/** A camera on A's height looking along +x. */
const at = (x: number, targetX: number): ViewCamera3D => ({ position: [x, 0, 1600], target: [targetX, 0, 1600] });
/** The nearest of the planes x = const ahead of the eye. */
const planes = (...xs: number[]): ZoomCast => (eye, dir) => {
  let best: number | null = null;
  for (const x of xs) {
    const t = (x - eye[0]) / dir[0];
    if (t > 0 && (best === null || t < best)) best = t;
  }
  return best;
};
const nothing: ZoomCast = () => null;
const dist = (cam: ViewCamera3D): number => Math.hypot(cam.target[0] - cam.position[0], cam.target[1] - cam.position[1], cam.target[2] - cam.position[2]);
const expectV3 = (got: readonly number[], want: readonly number[], digits = 3) => want.forEach((v, i) => expect(got[i]).toBeCloseTo(v, digits));
const step = (cam: ViewCamera3D, n: number, cast: ZoomCast, ray: V3 = X, times = 1): ViewCamera3D => {
  let c = cam;
  for (let i = 0; i < times; i++) c = zoomStep(c, ray, n, cast)!;
  return c;
};

describe('zoomStep toward a surface', () => {
  it('one notch covers a tenth of the distance to the surface, and the target goes to it', () => {
    const c = step(A, 1, planes(4000));
    expectV3(c.position, [400, 0, 1600]);
    expectV3(c.target, [4000, 0, 1600]);
  });

  it('one notch out undoes one notch in and reads no geometry', () => {
    const cast = vi.fn(planes(4000));
    const c = step(step(A, 1, planes(4000)), -1, cast);
    expectV3(c.position, [0, 0, 1600]);
    expectV3(c.target, [4000, 0, 1600]);
    expect(cast).not.toHaveBeenCalled();
  });

  it('ten notches leave 0.9^10 of the distance, from a target nearer than the surface', () => {
    const c = step(at(0, 1000), 1, planes(5000), X, 10);
    expect(c.position[0]).toBeCloseTo(3256.608, 3);
    expect(c.target[0]).toBeCloseTo(5000, 3);
  });

  it('near a surface a notch is 50 mm', () => {
    const c = step(at(0, 300), 1, planes(300));
    expect(c.position[0]).toBeCloseTo(50, 3);
    expect(c.target[0]).toBeCloseTo(300, 3);
  });

  it('the target stays 250 mm ahead of the eye', () => {
    const c = step(at(0, 120), 1, planes(120));
    expect(c.position[0]).toBeCloseTo(50, 3);
    expect(c.target[0]).toBeCloseTo(300, 3);
  });

  it('a notch through a surface puts the target on the next one', () => {
    const c = step(at(-40, 210), 1, planes(0, 300, 5300));
    expect(c.position[0]).toBeCloseTo(10, 3);
    expect(c.target[0]).toBeCloseTo(300, 3);
  });

  it('through the last surface the target goes out to the open reach', () => {
    const c = step(at(-40, 210), 1, planes(0));
    expect(c.position[0]).toBeCloseTo(10, 3);
    expect(c.target[0]).toBeCloseTo(3010, 3);
  });

  it('a far surface raises the pace by at most twice per notch', () => {
    const one = step(at(0, 1000), 1, planes(100000));
    expect(one.position[0]).toBeCloseTo(600, 3);
    expect(one.target[0]).toBeCloseTo(6000, 3);
    const two = step(one, 1, planes(100000));
    expect(two.position[0]).toBeCloseTo(1680, 3);
    expect(two.target[0]).toBeCloseTo(11400, 3);
  });

  it('off the view axis the eye moves along the cursor ray and the view keeps its direction', () => {
    const ray: V3 = [0.8, 0.6, 0];
    const c = step(A, 1, planes(4000), ray);
    expectV3(c.position, [400, 300, 1600]);
    expectV3(c.target, [4000, 300, 1600]);
    const back = step(c, -1, nothing, ray);
    expectV3(back.position, [0, 0, 1600]);
    expectV3(back.target, [4000, 0, 1600]);
  });

  it('a hundred hundredths of a notch are one notch', () => {
    const c = step(A, 0.01, planes(4000), X, 100);
    expect(Math.abs(c.position[0] - 400)).toBeLessThan(1e-6);
  });

  it('four notches at once leave 0.9^4', () => {
    const c = step(A, 4, planes(4000));
    expect(c.position[0]).toBeCloseTo(1375.6, 3);
    expect(c.target[0]).toBeCloseTo(4000, 3);
  });

  it('a count of any size is four notches', () => {
    for (const n of [Infinity, 1e6]) {
      const c = step(A, n, planes(4000));
      expect(c.position[0]).toBeCloseTo(1375.6, 3);
      expect(c.target[0]).toBeCloseTo(4000, 3);
    }
    // 10000 / 0.9^4 = 15241.579.
    expectV3(step(A, -Infinity, nothing).position, [-5241.579, 0, 1600]);
  });
});

describe('zoomStep with the cursor off the view axis', () => {
  const OFF: V3 = [0.8, 0.6, 0];

  it('open space: the pace is taken along the view, the eye moves along the ray', () => {
    const c = step(A, 1, nothing, OFF);
    expectV3(c.position, [1000, 750, 1600]);
    expectV3(c.target, [11000, 750, 1600]);
  });

  it('a far surface: the most the pace may grow is taken along the view', () => {
    // 2 * 3000 / 0.8 = 7500 along the ray: a tenth is 750.
    const c = step(at(0, 1000), 1, planes(100000), OFF);
    expectV3(c.position, [600, 450, 1600]);
    expectV3(c.target, [6000, 450, 1600]);
  });

  it('through a surface: the target goes to the depth of the next one', () => {
    // 25 along the ray to the first plane, a 50 mm notch, then 4975 to the next: 3980 along the view.
    const c = step(at(-20, 230), 1, planes(0, 4000), OFF);
    expectV3(c.position, [20, 30, 1600]);
    expectV3(c.target, [4000, 30, 1600]);
  });

  it('through a surface with the next one far away: the target stops where the pace may grow to', () => {
    const c = step(at(-20, 230), 1, planes(0, 100000), OFF);
    expectV3(c.position, [20, 30, 1600]);
    expectV3(c.target, [6020, 30, 1600]);
  });

  it('bare ground brakes where the ray reaches it within the open pace along the ray', () => {
    // 12500 along the ray to the ground, between 11000 and 11000 / 0.8.
    const c = step({ position: [0, 0, 10000], target: [0, 0, -1000] }, 1, nothing, [0.6, 0, -0.8]);
    expectV3(c.position, [750, 0, 9000]);
    expectV3(c.target, [750, 0, 0]);
  });
});

describe('zoomStep in open space and over bare ground', () => {
  it('with nothing ahead every notch is a tenth of the orbit distance, the target carried along', () => {
    const c = step(A, 1, nothing);
    expect(c.position[0]).toBeCloseTo(1000, 3);
    expect(c.target[0]).toBeCloseTo(11000, 3);
    expect(step(c, 1, nothing, X, 29).position[0]).toBeCloseTo(30000, 3);
  });

  it('after a close-up a notch is 300 mm and the target goes to 3000', () => {
    const c = step(at(0, 300), 1, nothing);
    expect(c.position[0]).toBeCloseTo(300, 3);
    expect(c.target[0]).toBeCloseTo(3300, 3);
  });

  it('bare ground nearer than the orbit distance brakes like a surface', () => {
    const c = step({ position: [0, 0, 10000], target: [0, 0, -5000] }, 1, nothing, [0, 0, -1]);
    expect(c.position[2]).toBeCloseTo(9000, 3);
    expect(c.target[2]).toBeCloseTo(0, 3);
  });

  it('bare ground farther than the orbit distance is open space', () => {
    const c = step({ position: [0, 0, 10000], target: [0, 0, 6000] }, 1, nothing, [0, 0, -1]);
    expect(c.position[2]).toBeCloseTo(9600, 3);
    expect(c.target[2]).toBeCloseTo(5600, 3);
  });

  it('two notches in open space, in and out', () => {
    expect(step(A, 2, nothing).position[0]).toBeCloseTo(1900, 3);
    expect(step(A, -2, nothing).position[0]).toBeCloseTo(-2345.679, 3);
  });

  it('a notch out after a notch in over open space ends behind the start, the target a notch farther', () => {
    // In keeps the orbit distance (10000) and carries the target; out divides it by 0.9 from there.
    const c = step(step(A, 1, nothing), -1, nothing);
    expectV3(c.position, [-111.111, 0, 1600]);
    expectV3(c.target, [11000, 0, 1600]);
  });

  it('an orbit distance past the farthest is brought back to it', () => {
    const c = step(at(0, 5_000_000), 1, nothing);
    expectV3(c.position, [200_000, 0, 1600]);
    expectV3(c.target, [2_200_000, 0, 1600]);
    // Through a surface with nothing behind it, too.
    expect(dist(step(at(-20, 5_000_000), 1, planes(0)))).toBeCloseTo(2_000_000, 3);
  });

  it('through the ground the eye is in open space, and stays there', () => {
    const c = step({ position: [0, 0, 40], target: [0, 0, -210] }, 1, nothing, [0, 0, -1]);
    expectV3(c.position, [0, 0, -10]);
    expectV3(c.target, [0, 0, -3010]);
    expectV3(step(c, 1, nothing, [0, 0, -1]).position, [0, 0, -310]);
  });

  it('a cast that answers 0 is no surface', () => {
    expectV3(step(A, 1, () => 0).position, [1000, 0, 1600]);
  });
});

describe('zoomStep out', () => {
  it('one notch out divides the orbit distance by 0.9 and keeps the target', () => {
    const c = step(A, -1, nothing);
    expect(c.position[0]).toBeCloseTo(-1111.111, 3);
    expect(c.target[0]).toBeCloseTo(10000, 3);
  });

  it('a notch out is at least 50 mm', () => {
    const c = step(at(0, 300), -1, nothing);
    expect(c.position[0]).toBeCloseTo(-50, 3);
    expect(c.target[0]).toBeCloseTo(300, 3);
  });

  it('from nearer than 250 mm the first notch out backs away to 250, the target kept', () => {
    const c = step(at(0, 20), -1, nothing);
    expectV3(c.position, [-230, 0, 1600]);
    expectV3(c.target, [20, 0, 1600]);
    expectV3(step(c, -1, nothing).position, [-280, 0, 1600]);
  });

  it('zoom out stops at the farthest orbit distance', () => {
    expect(zoomStep(at(0, 2_000_000), X, -1, nothing)).toBeNull();
    const c = step(at(0, 1_900_000), -1, nothing);
    expect(c.position[0]).toBeCloseTo(-100000, 3);
    expect(c.target[0]).toBeCloseTo(1_900_000, 3);
  });
});

describe('zoomStep on what it cannot move', () => {
  it('no orbit distance, no notch, a notch that is no number, a ray against the view', () => {
    expect(zoomStep({ position: [5, 5, 5], target: [5, 5, 5] }, X, 1, nothing)).toBeNull();
    expect(zoomStep(A, X, 0, nothing)).toBeNull();
    expect(zoomStep(A, X, NaN, nothing)).toBeNull();
    expect(zoomStep(A, [-1, 0, 0], 1, nothing)).toBeNull();
  });

  it('a ray nearly across the view moves nothing', () => {
    expect(zoomStep(A, [0.05, Math.sqrt(1 - 0.05 ** 2), 0], 1, nothing)).toBeNull();
  });

  it('the lens of the camera is kept', () => {
    const c = step({ ...A, fov: 30, shift: 0.1 }, 1, planes(4000));
    expect(c.fov).toBe(30);
    expect(c.shift).toBe(0.1);
  });
});

describe('a walk through a 250 mm wall and on to the next', () => {
  it('slows to the crawl, passes both faces, picks the pace up again, and backs out freely', () => {
    const cast = vi.fn(planes(0, 250, 4250, 4500));
    let cam = at(-5000, 0);
    const xs: number[] = [];
    const ds: number[] = [];
    for (let k = 1; k <= 40; k++) {
      const before = cam.position[0];
      cam = zoomStep(cam, X, 1, cast)!;
      expect(cam.position[0] - before).toBeGreaterThanOrEqual(50 - 1e-9);
      xs[k] = cam.position[0];
      ds[k] = dist(cam);
    }
    expect(xs[22]).toBeCloseTo(-492.39, 2);
    expect(xs[22]).toBeCloseTo(-5000 * 0.9 ** 22, 6);
    // The first face is passed on notch 32, the far face of the wall on notch 37.
    expect(xs.findIndex((x) => x > 0)).toBe(32);
    expect(xs[32]).toBeCloseTo(7.61, 2);
    expect(xs.findIndex((x) => x > 250)).toBe(37);
    expect(xs[37]).toBeCloseTo(257.61, 2);
    expect(ds[37]).toBeCloseTo(3992.39, 2);
    expect(xs[40]).toBeCloseTo(1339.55, 2);
    expect(ds[40]).toBeCloseTo(2910.45, 2);
    // The orbit distance is never under 250, and is 250 from notch 27 to 36.
    expect(Math.min(...ds.slice(1))).toBeCloseTo(250, 9);
    const least = ds.map((d, k) => (Math.abs(d - 250) < 1e-9 ? k : 0)).filter((k) => k > 0);
    expect(least).toEqual([27, 28, 29, 30, 31, 32, 33, 34, 35, 36]);
    expect(cast).toHaveBeenCalledTimes(42);

    for (let k = 1; k <= 60; k++) {
      const next = zoomStep(cam, X, -1, cast)!;
      expect(next.position[0]).toBeLessThan(cam.position[0]);
      expect(dist(next)).toBeGreaterThan(dist(cam));
      cam = next;
    }
    expect(cast).toHaveBeenCalledTimes(42);
    expect(cam.position[0]).toBeCloseTo(-1_615_356.18, 2);
  });
});

describe('wheelNotches', () => {
  const notches = (e: Partial<Pick<WheelEvent, 'deltaY' | 'deltaMode' | 'ctrlKey'>>): number => wheelNotches({ deltaY: 0, deltaMode: 0, ctrlKey: false, ...e });

  it('counts a wheel notch, lines and pages', () => {
    expect(notches({ deltaY: -100 })).toBe(1);
    expect(notches({ deltaY: 100 })).toBe(-1);
    expect(notches({ deltaY: -3, deltaMode: 1 })).toBeCloseTo(1, 12);
    expect(notches({ deltaY: 1, deltaMode: 2 })).toBe(-1);
  });

  it('counts a pinch ten times and leaves a real notch with Ctrl as one', () => {
    expect(notches({ deltaY: -4, ctrlKey: true })).toBeCloseTo(0.4, 12);
    expect(notches({ deltaY: -100, ctrlKey: true })).toBe(1);
    // A ctrl wheel that counts lines is no pinch.
    expect(notches({ deltaY: -1, deltaMode: 1, ctrlKey: true })).toBeCloseTo(1 / 3, 12);
  });

  it('reads the mode before the scroll: Firefox answers a line wheel in pixels once a delta was read first', () => {
    /** Three lines of 16 px, as Firefox answers them. */
    const firefox = (ctrlKey: boolean): Pick<WheelEvent, 'deltaY' | 'deltaMode' | 'ctrlKey'> => {
      let first: 'delta' | 'mode' | null = null;
      return {
        get deltaY() {
          first ??= 'delta';
          return first === 'delta' ? -48 : -3;
        },
        get deltaMode() {
          first ??= 'mode';
          return first === 'delta' ? 0 : 1;
        },
        ctrlKey,
      };
    };
    expect(wheelNotches(firefox(false))).toBeCloseTo(1, 12);
    expect(wheelNotches(firefox(true))).toBeCloseTo(1, 12);
  });

  it('caps one event at four notches and scales a trackpad scroll', () => {
    expect(notches({ deltaY: -1200 })).toBe(4);
    expect(notches({ deltaY: -1 })).toBeCloseTo(0.01, 12);
  });

  it('gives a plain 0 for no scroll', () => {
    expect(Object.is(notches({ deltaY: 0 }), 0)).toBe(true);
  });
});
