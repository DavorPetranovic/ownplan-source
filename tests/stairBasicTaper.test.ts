/**
 * Builder 'basic', top joint 'taper' ("Taper to slab", v80): the waist runs on
 * past the top riser until its soffit meets the underside of the arrival slab,
 * where the concrete ends in a vertical face of the slab thickness. The length
 * is derived (topLength is ignored). A slab too thick for that falls back to
 * the shortest 'slab' piece; only one whose soffit lies below the soffit at the
 * top riser steps down there, and that reports 'basic.topStepped'.
 *
 * Side view: x up the flight from the bottom riser face, z up from the home level.
 */
import { describe, expect, it } from 'vitest';
import {
  BASIC_CONNECTION_LABELS,
  BASIC_TOP_TYPES,
  basicStairBuilder,
  basicStairEditor,
  basicStairEndLimits,
  basicStairProfile,
  type BasicProfile,
  type BasicStairParams,
  type StairSite,
} from '../src/core/index';
import type { Vec2 } from '../src/core/geometry/vec2';
import { loopArea } from '../src/core/geometry/meshSection';
import { fullBasic } from './helpers/basicParams';

/** A storey of 3040 above the stair: 17 risers of 178.8. */
const SITE: StairSite = { baseZ: 0, storeyRise: 3_040 };
const siteOf = (storeyRise: number | null): StairSite => ({ baseZ: 0, storeyRise });

type Over = Partial<BasicStairParams>;
const TAPER = { topType: 'taper' } as const;
const profileOf = (over: Over = {}, site: StairSite = SITE): BasicProfile => basicStairProfile(fullBasic(over), site)!;
const rulesOf = (over: Over = {}, site: StairSite = SITE): string[] =>
  (basicStairBuilder.resolve(fullBasic(over), site).diagnostics ?? []).map((d) => d.rule);
const bodyOf = (over: Over = {}, site: StairSite = SITE) => basicStairBuilder.resolve(fullBasic(over), site).body();

/** The soffit line of a profile at x. */
const soffit = (p: BasicProfile, going: number, x: number): number => (p.rh / going) * (x - p.a) - p.b - p.d;

describe("basic stair, top joint 'taper'", () => {
  it('is a known top type with its label', () => {
    expect(BASIC_TOP_TYPES).toContain('taper');
    expect(BASIC_CONNECTION_LABELS.taper).toBe('Taper to slab');
  });

  it('ends where the soffit line reaches the slab soffit, in a face of the slab thickness', () => {
    for (const over of [{}, { topThickness: 120 }, { topThickness: 300 }, { waist: 200 }, { going: 280, risers: 15 }] as Over[]) {
      const q = { ...TAPER, ...over };
      const p = profileOf(q);
      const going = fullBasic(q).going;
      const top = p.ends.top!;
      const T = fullBasic(q).topThickness;
      expect(top, JSON.stringify(over)).not.toBeNull();
      expect(top.xs).toBe(top.xE);
      expect(top.thickness).toBe(T);
      expect(top.zt).toBe(3_040);
      expect(top.F).toBeCloseTo(top.zt - T, 9);
      expect(soffit(p, going, top.xE)).toBeCloseTo(top.zt - T, 6);
      expect(top.length).toBeCloseTo(top.xE - p.run, 9);
      expect(top.length).toBeGreaterThan(p.a + 50);
    }
    // The default flight: rh = 3040 / 17, waist depth 150 * hypot / going.
    const rh = 3_040 / 17;
    const d = (150 * Math.hypot(250, rh)) / 250;
    const xMeet = 20 + ((3_040 - 200 + 40 + d) * 250) / rh;
    expect(profileOf(TAPER).ends.top!.xE).toBeCloseTo(xMeet, 9);
  });

  it('ignores topLength', () => {
    const base = profileOf({ ...TAPER, topLength: 400 });
    for (const topLength of [1, 70, 999, 3_000, 30_000, -5]) {
      expect(profileOf({ ...TAPER, topLength }), `topLength ${topLength}`).toEqual(base);
      expect(bodyOf({ ...TAPER, topLength })).toEqual(bodyOf({ ...TAPER, topLength: 400 }));
      expect(rulesOf({ ...TAPER, topLength })).toEqual([]);
    }
  });

  it('a thicker slab gives a shorter piece, monotone', () => {
    let last = Infinity;
    for (let t = 20; t <= 360; t += 20) {
      const top = profileOf({ ...TAPER, topThickness: t }).ends.top!;
      expect(top.xs).toBe(top.xE);
      expect(top.length, `thickness ${t}`).toBeLessThan(last);
      last = top.length;
    }
  });

  it('a slab too thick to taper into falls back to the shortest slab piece; a step there is reported', () => {
    // At 3040 / 17 the default waist meets a 368 mm slab before the shortest piece (70).
    // From 368 to about 400 it still meets it past the top riser (xr = 4020): a short flat tail, nothing to report.
    for (const topThickness of [380, 400]) {
      const taper = profileOf({ ...TAPER, topThickness });
      const top = taper.ends.top!;
      expect(top.length).toBe(70);
      expect(top.xs).toBeGreaterThan(taper.ends.xr);
      expect(top.xs).toBeLessThan(top.xE);
      expect(taper).toEqual(profileOf({ topType: 'slab', topThickness, topLength: 70 }));
      expect(rulesOf({ ...TAPER, topThickness }), `${topThickness}`).toEqual([]);
    }
    for (const topThickness of [405, 600, 1_200]) {
      const taper = profileOf({ ...TAPER, topThickness });
      const lengthMin = basicStairEndLimits(fullBasic({ topType: 'slab', topThickness }), SITE)!.topLengthMin;
      const slab = profileOf({ topType: 'slab', topThickness, topLength: lengthMin });
      expect(lengthMin).toBe(70);
      expect(taper).toEqual(slab);
      expect(taper.ends.top!.length).toBe(70);
      // The soffit reaches the slab soffit before the top riser: a step at the riser line.
      expect(taper.ends.top!.xs).toBeLessThan(taper.ends.xr);
      expect(bodyOf({ ...TAPER, topThickness })).toEqual(bodyOf({ topType: 'slab', topThickness, topLength: lengthMin }));
      expect(rulesOf({ ...TAPER, topThickness })).toEqual(['basic.topStepped']);
      expect(rulesOf({ topType: 'slab', topThickness, topLength: lengthMin })).toEqual([]);
    }
    for (const topThickness of [1, 50, 200, 360]) expect(rulesOf({ ...TAPER, topThickness }), `${topThickness}`).toEqual([]);
  });

  it('topDrop lowers the slab and moves the end face down the pitch', () => {
    const rh = 3_040 / 17;
    const up = profileOf(TAPER).ends.top!;
    const down = profileOf({ ...TAPER, topDrop: 100 }).ends.top!;
    expect(down.zt).toBeCloseTo(2_940, 9);
    expect(down.drop).toBe(100);
    expect(down.F).toBeCloseTo(2_940 - 200, 9);
    expect(down.xE).toBeCloseTo(up.xE - (100 * 250) / rh, 6);
    expect(down.xs).toBe(down.xE);
    // Past one riser it is drawn at its limit.
    const over = profileOf({ ...TAPER, topDrop: 5_000 });
    expect(over.ends.top!.zt).toBeCloseTo(3_040 - rh, 9);
    expect(over.topClamped).toBe(true);
    // Dropped a whole riser the 200 slab is met one going earlier (304 - 250 = 54 < 70): still past
    // the top riser (a = 20), so a short flat tail and no step; a 400 slab dropped so steps.
    expect(rulesOf({ ...TAPER, topDrop: 5_000 })).toEqual(['basic.topClamped']);
    expect(rulesOf({ ...TAPER, topDrop: 5_000, topThickness: 100 })).toEqual(['basic.topClamped']);
    expect(rulesOf({ ...TAPER, topDrop: 5_000, topThickness: 400 })).toEqual(['basic.topClamped', 'basic.topStepped']);
  });

  it('with the concrete off there is no piece and nothing to report', () => {
    const off = profileOf({ ...TAPER, concreteOn: false });
    expect(off.ends.top).toBeNull();
    expect(off.concrete).toBeNull();
    expect(off).toEqual(profileOf({ concreteOn: false }));
    expect(rulesOf({ ...TAPER, concreteOn: false })).toEqual([]);
  });

  it('a flight with no soffit at the arrival edge is drawn as edge and reported, as for slab', () => {
    const site = siteOf(null);
    const edge = profileOf({ risers: 2 }, site);
    const p = profileOf({ risers: 2, ...TAPER }, site);
    expect(edge.xf).toBeNull();
    expect(p.topSkipped).toBe(true);
    expect({ ...p, topSkipped: false }).toEqual(edge);
    expect(p).toEqual(profileOf({ risers: 2, topType: 'slab' }, site));
    expect(rulesOf({ risers: 2, ...TAPER }, site)).toEqual(['basic.topSkipped']);
  });

  it('the concrete ring has area and its triangles cover it exactly', () => {
    const CASES: Over[] = [
      {},
      { topThickness: 1 },
      { topThickness: 50 },
      { topThickness: 360 },
      { topThickness: 367 },
      { topThickness: 368 },
      { topThickness: 800 },
      { topDrop: 100 },
      { topDrop: 5_000 },
      { riserOn: false },
      { treadOn: false },
      { riserOn: false, treadOn: false },
      { riserOn: false, treadOn: false, topThickness: 600 },
      { nosing: 25 },
      { nosing: 25, topThickness: 500, topDrop: 60 },
      { bottomType: 'recess', bottomDrop: 120 },
      { waist: 300, topThickness: 250 },
      { risers: 3, topThickness: 100 },
    ];
    for (const over of CASES) {
      const label = JSON.stringify(over);
      const p = profileOf({ ...TAPER, ...over });
      expect(p.ends.top, label).not.toBeNull();
      const { ring, tris } = p.concrete!;
      const area = loopArea(ring);
      expect(area, label).toBeGreaterThan(0);
      expect(tris.length, label).toBe((ring.length - 2) * 3);
      let sum = 0;
      for (let k = 0; k < tris.length; k += 3) {
        const tri: Vec2[] = [ring[tris[k]], ring[tris[k + 1]], ring[tris[k + 2]]];
        const one = loopArea(tri);
        expect(one, `${label} | triangle ${k / 3}`).toBeGreaterThan(1e-9);
        sum += one;
      }
      expect(sum / area, label).toBeCloseTo(1, 9);
      // The end face is a vertical edge of the ring from F to zt.
      const top = p.ends.top!;
      const onFace = ring.filter((q) => Math.abs(q[0] - top.xE) < 1e-9);
      expect(onFace.map((q) => q[1]).sort((u, v) => u - v), label).toEqual([top.F, top.zt].sort((u, v) => u - v));
    }
  });

  it('the end limits accept any slab thickness from 1 mm', () => {
    for (const over of [{}, { topLength: 1 }, { topLength: 3_000 }, { topThickness: 900 }, { topDrop: 100 }] as Over[]) {
      expect(basicStairEndLimits(fullBasic({ ...TAPER, ...over }), SITE)!.topThicknessMin, JSON.stringify(over)).toBe(1);
    }
    // 'slab' keeps its own limit: a short piece needs a thick slab.
    expect(basicStairEndLimits(fullBasic({ topType: 'slab', topLength: 100 }), SITE)!.topThicknessMin).toBeGreaterThan(1);
  });

  describe('editor', () => {
    const sceneOf = (over: Over) => {
      const s = basicStairEditor.scene(fullBasic(over), SITE);
      if (!s) throw new Error('no scene');
      return s;
    };

    it('shows the length read-only with no handle', () => {
      const s = sceneOf(TAPER);
      const len = s.dims.find((d) => d.id === 'topLength');
      expect(len).toBeDefined();
      expect(len!.editable).toBe(false);
      expect(len!.value).toBeCloseTo(profileOf(TAPER).ends.top!.length, 9);
      expect(s.handles.some((h) => h.id === 'topLength')).toBe(false);
      expect(s.dims.find((d) => d.id === 'topThickness')?.editable).toBe(true);
      expect(s.handles.some((h) => h.id === 'topThickness')).toBe(true);
      // 'slab' keeps both.
      const slab = sceneOf({ topType: 'slab' });
      expect(slab.dims.find((d) => d.id === 'topLength')!.editable).toBe(true);
      expect(slab.handles.some((h) => h.id === 'topLength')).toBe(true);
    });

    it('a drag or a typed length writes nothing; the thickness still edits', () => {
      const p = fullBasic(TAPER);
      expect(basicStairEditor.drag('topLength', p, SITE, 100)).toEqual({});
      expect(basicStairEditor.drag('topLength', p, SITE, 100, { exact: true })).toEqual({});
      expect(basicStairEditor.typed('topLength', p, SITE, 800)).toBeNull();
      expect(basicStairEditor.drag('topThickness', p, SITE, 50)).toEqual({ topThickness: 250 });
      expect(basicStairEditor.drag('topThickness', p, SITE, -195)).toEqual({ topThickness: 5 });
      expect(basicStairEditor.typed('topThickness', p, SITE, 320)).toEqual({ topThickness: 320 });
      expect(basicStairEditor.typed('topThickness', p, SITE, 1_000)).toEqual({ topThickness: 1_000 });
      // 'slab' still edits its length.
      expect(basicStairEditor.drag('topLength', fullBasic({ topType: 'slab' }), SITE, 100)).toEqual({ topLength: 500 });
    });
  });

  it("parse reads 'taper' and refuses an unknown spelling", () => {
    const b = basicStairBuilder;
    expect(b.parse({ topType: 'taper', topThickness: 250, topDrop: 20 })).toEqual(
      fullBasic({ topType: 'taper', topThickness: 250, topDrop: 20 }),
    );
    expect(b.parse({ topType: 'tapered' })).toBeNull();
    expect(b.parse({ topType: 'Taper' })).toBeNull();
    expect(b.parse({ bottomType: 'taper' })).toBeNull();
    expect(b.valid(fullBasic(TAPER))).toBe(true);
  });
});
