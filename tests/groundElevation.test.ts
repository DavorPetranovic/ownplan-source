/**
 * Natural ground (v69, visual finding V11 + ledger L12): terrain elevation
 * sampling, the elevation ground line, and terrain-relative building height —
 * the quantity an LEP height limit actually controls, as opposed to the
 * slab-relative RL the model counts in.
 */
import { describe, expect, it } from 'vitest';
import { emptyModel, groundProfileAtElevation, groundProfileElevation, maxHeightAboveGroundMm, terrainElevationAt } from '../src/core/index';
import { authorRegion, authorSiteTerrain, rect } from '../scripts/repro/kit';

/** Flat site at Z = `z`, 20 × 30 m. */
const flatSite = (z: number) => {
  const m = emptyModel();
  const id = authorSiteTerrain(m, rect(0, 0, 20_000, 30_000), 'Site');
  for (const p of m.terrains[id].boundary) p[2] = z;
  return m;
};

describe('terrainElevationAt', () => {
  it('reads the surface level under a plan point', () => {
    const m = flatSite(10_450);
    expect(terrainElevationAt(m, [10_000, 15_000])).toBeCloseTo(10_450, 3);
  });

  it('returns null off the terrain (no silently assumed datum)', () => {
    const m = flatSite(0);
    expect(terrainElevationAt(m, [999_000, 999_000])).toBeNull();
  });

  it('interpolates a sloping surface', () => {
    const m = flatSite(0);
    const t = Object.values(m.terrains)[0];
    // Tilt the site: Z rises with X (0 at x=0, 2000 at x=20 000).
    for (const p of t.boundary) p[2] = (p[0] / 20_000) * 2_000;
    const mid = terrainElevationAt(m, [10_000, 15_000]);
    expect(mid).not.toBeNull();
    expect(mid!).toBeGreaterThan(500);
    expect(mid!).toBeLessThan(1_500);
  });
});

describe('groundProfileElevation', () => {
  it('draws a flat ground line at the surface level', () => {
    const m = flatSite(10_450);
    const segs = groundProfileElevation(m, 'x');
    expect(segs.length).toBeGreaterThan(10);
    for (const [a, b] of segs) {
      expect(a[1]).toBeCloseTo(10_450, 3);
      expect(b[1]).toBeCloseTo(10_450, 3);
    }
  });

  it('follows a slope across the elevation axis', () => {
    const m = flatSite(0);
    const t = Object.values(m.terrains)[0];
    for (const p of t.boundary) p[2] = (p[0] / 20_000) * 2_000;
    const segs = groundProfileElevation(m, 'x');
    const first = segs[0][0];
    const last = segs[segs.length - 1][1];
    expect(last[1] - first[1]).toBeGreaterThan(1_500); // rises across the site
  });

  it('is empty with no terrain', () => {
    expect(groundProfileElevation(emptyModel(), 'x')).toEqual([]);
  });
});

describe('groundProfileAtElevation (v70, V13)', () => {
  it('reads the ground AT a face plane, not the site maximum', () => {
    const m = flatSite(0);
    const t = Object.values(m.terrains)[0];
    // Cross-fall in Y: high (2 000) at y=0, low (0) at y=30 000. The whole-site
    // silhouette for an x-elevation reads the y=0 maximum everywhere; the
    // profile at the face plane y=15 000 must read the mid-slope value.
    for (const p of t.boundary) p[2] = 2_000 - (p[1] / 30_000) * 2_000;
    const silhouette = groundProfileElevation(m, 'x');
    const atFace = groundProfileAtElevation(m, 'x', 15_000);
    expect(atFace.length).toBeGreaterThan(10);
    const zOf = (segs: typeof atFace): number => segs[Math.floor(segs.length / 2)][0][1];
    expect(zOf(silhouette)).toBeCloseTo(2_000, 0);
    expect(zOf(atFace)).toBeCloseTo(1_000, 0);
  });

  it('breaks the line where the plane leaves the terrain', () => {
    const m = flatSite(500);
    // A plane outside the site's y-range has no ground under it at all.
    expect(groundProfileAtElevation(m, 'x', 99_000)).toEqual([]);
  });
});

describe('maxHeightAboveGroundMm', () => {
  it('measures from natural ground, not from project zero', () => {
    const m = flatSite(10_450);
    // A 6 m solid whose base sits on the slab datum at RL 10 760 (FFL).
    const id = authorRegion(m, rect(2_000, 2_000, 9_000, 9_000), 'House', { height: 6_000 });
    m.extrusions[id].baseOffset = 10_760;
    // Slab-relative RL would read 16 760; above ground it is 6 310.
    expect(maxHeightAboveGroundMm(m)).toBeCloseTo(16_760 - 10_450, 3);
  });

  it('falls back to the slab RL where no terrain covers the element', () => {
    const m = emptyModel();
    authorRegion(m, rect(0, 0, 5_000, 5_000), 'Solid', { height: 2_700 });
    expect(maxHeightAboveGroundMm(m)).toBeCloseTo(2_700, 3);
  });
});
