/** The haze of the realistic light over a model seen from far off (render/scene3d/daySky.ts hazeAt). */
import './ui/indexedDBStub'; // must load before @state/store
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { HAZE_DENSITY, hazeAt } from '../src/render/scene3d/daySky';
import { fitSphere } from '../src/render/scene3d/ZoomExtents3D';

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
/** The share of its own colour that a thing keeps. */
const kept = (density: number, distance: number): number => Math.exp(-((density * distance) ** 2));

describe('haze', () => {
  const site = new THREE.Box3(v(-600_000, -600_000, -5_000), v(600_000, 600_000, 25_000));

  it('is that of the air for every eye on or close over the site', () => {
    for (const eye of [v(0, 0, 1_500), v(63_000, 58_000, 38_000), v(590_000, -590_000, 100_000)]) expect(hazeAt(eye, site)).toBe(HAZE_DENSITY);
    expect(hazeAt(v(0, 0, 0), new THREE.Box3())).toBe(HAZE_DENSITY);
  });

  it('lets a wide site be seen from where a view fitted to it stands', () => {
    const r = site.getBoundingSphere(new THREE.Sphere());
    const far = fitSphere(r.radius, 45, 1.6, 0).ahead;
    const eye = r.center.clone().addScaledVector(v(1, -1, 1).normalize(), far);
    expect(kept(HAZE_DENSITY, far)).toBeLessThan(0.05);
    expect(kept(hazeAt(eye, site), far)).toBeGreaterThan(0.8);
    expect(kept(hazeAt(eye, site), far + r.radius)).toBeGreaterThan(0.7);
  });

  it('leaves a house alone, and changes without a jump on the way out', () => {
    const house = new THREE.Box3(v(0, 0, 0), v(20_000, 10_000, 6_000));
    expect(hazeAt(v(60_000, -50_000, 30_000), house)).toBe(HAZE_DENSITY);
    let was = HAZE_DENSITY;
    for (let z = 0; z < 4_000_000; z += 5_000) {
      const now = hazeAt(v(0, 0, z), site);
      expect(now).toBeLessThanOrEqual(was * (1 + 1e-12));
      expect(was - now).toBeLessThan(HAZE_DENSITY * 0.05);
      was = now;
    }
  });
});
