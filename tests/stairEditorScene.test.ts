/**
 * The stair editor's drawing for builder 'basic': a pure scene in the stair
 * frame (plan in x, y; section and detail in x, z), read from the builder's own
 * plan and side view.
 */
import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../src/core/geometry/vec2';
import { basicStairBuilder, basicStairEndLimits, basicStairProfile, type BasicStairParams } from '../src/core/stairs/basic';
import { stairWithDraft } from '../src/core/stairs/edit';
import { stairEditor, type StairEditScene } from '../src/core/stairs/editors';
import type { StairSite } from '../src/core/stairs/types';
import type { Stair } from '../src/core/types';
import { fullBasic } from './helpers/basicParams';

/** A storey of 3040 above the stair: 17 risers of 178.8. */
const SITE: StairSite = { baseZ: 0, storeyRise: 3_040 };
const editor = stairEditor('basic')!;

const sceneOf = (over: Partial<BasicStairParams> = {}, site: StairSite = SITE): StairEditScene => {
  const s = editor.scene(fullBasic(over), site);
  if (!s) throw new Error('no scene');
  return s;
};
const ids = (list: { id: string }[]): string[] => list.map((d) => d.id);
const dim = (s: StairEditScene, id: string) => s.dims.find((d) => d.id === id)!;
const dist = (a: Vec2, b: Vec2): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

describe('stair editor registry', () => {
  it('has an editor for basic and none for an unknown or prototype id', () => {
    expect(stairEditor('basic')).toBeDefined();
    expect(stairEditor('spiral')).toBeUndefined();
    expect(stairEditor('constructor')).toBeUndefined();
  });

  it('gives no scene for unreadable or degenerate parameters', () => {
    expect(editor.scene({ width: 'wide' }, SITE)).toBeNull();
    expect(editor.scene(fullBasic({ risers: 1 }), SITE)).toBeNull();
    expect(editor.scene(fullBasic({ going: 0 }), SITE)).toBeNull();
  });
});

describe('stair editor scene (basic)', () => {
  it('dimension list per on/off state', () => {
    const always = ['width', 'run', 'going', 'rise'];
    expect(ids(sceneOf().dims)).toEqual([...always, 'waist', 'treadThickness', 'nosing', 'riserThickness']);
    expect(ids(sceneOf({ treadOn: false }).dims)).toEqual([...always, 'waist', 'riserThickness']);
    expect(ids(sceneOf({ riserOn: false }).dims)).toEqual([...always, 'waist', 'treadThickness', 'nosing']);
    expect(ids(sceneOf({ concreteOn: false }).dims)).toEqual([...always, 'treadThickness', 'nosing', 'riserThickness']);
    expect(ids(sceneOf({ treadOn: false, riserOn: false }).dims)).toEqual([...always, 'waist']);
    expect(ids(sceneOf({ treadOn: false, riserOn: false, concreteOn: false }).dims)).toEqual(always);
  });

  it('handle list per on/off state', () => {
    const plan = ['width+', 'width-', 'run'];
    expect(ids(sceneOf().handles)).toEqual([...plan, 'waist', 'treadThickness', 'nosing', 'riserThickness']);
    expect(ids(sceneOf({ treadOn: false }).handles)).toEqual([...plan, 'waist', 'riserThickness']);
    expect(ids(sceneOf({ riserOn: false, concreteOn: false }).handles)).toEqual([...plan, 'treadThickness', 'nosing']);
    expect(ids(sceneOf({ treadOn: false, riserOn: false, concreteOn: false }).handles)).toEqual(plan);
  });

  it('every dimension measures its value along its axis, and only rise is read-only', () => {
    for (const over of [{}, { nosing: 25 }, { treadOn: false }, { riserOn: false }, { risers: 3 }]) {
      const s = sceneOf(over);
      for (const d of s.dims) {
        expect(Math.hypot(d.axis[0], d.axis[1])).toBeCloseTo(1, 12);
        expect((d.b[0] - d.a[0]) * d.axis[0] + (d.b[1] - d.a[1]) * d.axis[1]).toBeCloseTo(d.value, 9);
        expect(dist(d.a, d.b)).toBeCloseTo(d.value, 9);
        expect(d.editable).toBe(d.id !== 'rise');
      }
      for (const h of s.handles) expect(Math.hypot(h.dir[0], h.dir[1])).toBeCloseTo(1, 12);
    }
  });

  it('dimension values are the drawn sizes', () => {
    const s = sceneOf({ nosing: 25 });
    expect(dim(s, 'width').value).toBe(900);
    expect(dim(s, 'run').value).toBe(4_000);
    expect(dim(s, 'going').value).toBe(250);
    expect(dim(s, 'rise').value).toBe(3_040);
    // The rise reads as its length: the riser count and height are in the controls, once.
    expect(dim(s, 'rise').label).toBeUndefined();
    expect(dim(s, 'waist').value).toBeCloseTo(150, 9);
    expect(dim(s, 'treadThickness').value).toBe(40);
    expect(dim(s, 'riserThickness').value).toBe(20);
    expect(dim(s, 'nosing').value).toBe(25);
    expect(s.readout.riserHeight).toBeCloseTo(3_040 / 17, 12);
    expect(s.readout.twoRPlusG).toBeCloseTo((2 * 3_040) / 17 + 250, 12);
  });

  it('a zero nosing still has its dimension, with a direction', () => {
    const d = dim(sceneOf(), 'nosing');
    expect(d.value).toBe(0);
    expect(d.a).toEqual(d.b);
    expect(d.axis).toEqual([1, 0]);
  });

  it('plan and section share x', () => {
    for (const nosing of [0, 25]) {
      const s = sceneOf({ nosing });
      const planXs = s.plan.outline.map((q) => q[0]);
      const sectionXs = s.section.shapes.flatMap((sh) => sh.rings.flat().map((q) => q[0]));
      // The foot (first tread front) and the arrival edge sit at the same x in both views.
      expect(Math.min(...sectionXs)).toBe(Math.min(...planXs));
      expect(Math.max(...sectionXs)).toBe(Math.max(...planXs));
      expect(Math.min(...planXs)).toBe(0 - nosing);
      expect(Math.max(...planXs)).toBe(4_000);
      // Every nosing line of the plan is the front of a tread plate in the section.
      const fronts = new Set(s.section.shapes.find((sh) => sh.part === 'tread')!.rings.map((r) => r[0][0]));
      for (const [a] of s.plan.treads) expect(fronts.has(a[0])).toBe(true);
      // One x extent frames both.
      for (const x of [...planXs, ...sectionXs, ...s.section.floors.flat().map((q) => q[0])]) {
        expect(x).toBeGreaterThanOrEqual(s.bounds.xMin);
        expect(x).toBeLessThanOrEqual(s.bounds.xMax);
      }
      expect(s.bounds.yMin).toBe(-450);
      expect(s.bounds.yMax).toBe(450);
      expect(s.bounds.zMin).toBe(0);
      expect(s.bounds.zMax).toBe(3_040);
    }
  });

  it('the plan is the builder plan and the section the builder profile', () => {
    const p = fullBasic({ nosing: 25 });
    const s = sceneOf({ nosing: 25 });
    const plan = basicStairBuilder.resolve(p, SITE).plan;
    const f = basicStairProfile(p, SITE)!;
    expect(s.plan.outline).toEqual(plan.outlines[0]);
    expect(s.plan.treads).toEqual(plan.treads);
    expect(s.plan.arrow).toEqual(plan.arrow);
    expect(s.section.shapes.map((sh) => sh.part)).toEqual(['concrete', 'tread', 'riser']);
    expect(s.section.shapes[0].rings).toEqual([f.concrete!.ring]);
    expect(s.section.shapes[1].rings).toEqual(f.treads);
    expect(s.section.shapes[2].rings).toEqual(f.risers);
    expect(sceneOf({ treadOn: false, riserOn: false, concreteOn: false }).section.shapes).toEqual([]);
    // Home floor under the whole flight, arrival floor from the top edge on.
    expect(s.section.floors[0][0][1]).toBe(0);
    expect(s.section.floors[1][0]).toEqual([4_000, 3_040]);
  });

  it('the waist is measured square to the pitch from a re-entrant concrete corner to the soffit', () => {
    const s = sceneOf();
    const f = basicStairProfile(fullBasic(), SITE)!;
    const d = dim(s, 'waist');
    // The start is a concrete corner: the back of one concrete top.
    expect(f.concrete!.ring.some((q) => q[0] === d.a[0] && q[1] === d.a[1])).toBe(true);
    // Square to the pitch (going, riser height).
    expect(d.axis[0] * 250 + d.axis[1] * f.rh).toBeCloseTo(0, 9);
    // The end is on the soffit line.
    expect(d.b[1]).toBeCloseTo((f.rh / 250) * (d.b[0] - f.a) - f.b - f.d, 9);
    expect(d.b[0]).toBeGreaterThan(f.xf!);
    expect(d.b[0]).toBeLessThanOrEqual(f.run);
    // Near mid flight, and the handle sits on its soffit end.
    expect(Math.abs(d.a[0] - f.run / 2)).toBeLessThanOrEqual(250);
    const h = s.handles.find((x) => x.id === 'waist')!;
    expect(h.at).toEqual(d.b);
    expect(h.dir).toEqual(d.axis);
    expect(h.view).toBe('section');
  });

  it('waist dimension hidden without a soffit', () => {
    // Two risers: the block under the single step never leaves the floor.
    const short = sceneOf({ risers: 2 }, { baseZ: 0, storeyRise: null });
    expect(basicStairProfile(fullBasic({ risers: 2 }), { baseZ: 0, storeyRise: null })!.xf).toBeNull();
    expect(ids(short.dims)).not.toContain('waist');
    expect(ids(short.handles)).not.toContain('waist');
    // A waist so deep that the soffit never clears the floor.
    const deep = sceneOf({ waist: 5_000 });
    expect(ids(deep.dims)).not.toContain('waist');
    expect(ids(deep.handles)).not.toContain('waist');
    // Concrete off.
    expect(ids(sceneOf({ concreteOn: false }).dims)).not.toContain('waist');
  });

  it('a single step with a soffit has its waist, measured at the middle of the soffit', () => {
    // Two risers with a thin waist: the soffit leaves the floor under the one step,
    // and the concrete has no re-entrant corner to measure from.
    const site: StairSite = { baseZ: 0, storeyRise: null };
    const over = { risers: 2, waist: 20, treadThickness: 5 };
    const f = basicStairProfile(fullBasic(over), site)!;
    expect(f.xf).not.toBeNull();
    expect(f.xf!).toBeLessThan(f.run);
    const s = sceneOf(over, site);
    const d = dim(s, 'waist');
    expect(d).toBeDefined();
    expect(d.editable).toBe(true);
    expect(d.value).toBeCloseTo(20, 9);
    expect(dist(d.a, d.b)).toBeCloseTo(20, 9);
    // Square to the pitch, ending on the soffit half way along it.
    expect(d.axis[0] * 250 + d.axis[1] * f.rh).toBeCloseTo(0, 9);
    expect(d.b[0]).toBeCloseTo((f.xf! + f.run) / 2, 9);
    expect(d.b[1]).toBeCloseTo((f.rh / 250) * (d.b[0] - f.a) - f.b - f.d, 9);
    // Both ends lie in the concrete: between its faces, above the floor, under its top.
    const xs = f.concrete!.ring.map((q) => q[0]);
    const zs = f.concrete!.ring.map((q) => q[1]);
    for (const q of [d.a, d.b]) {
      expect(q[0]).toBeGreaterThanOrEqual(Math.min(...xs));
      expect(q[0]).toBeLessThanOrEqual(Math.max(...xs));
      expect(q[1]).toBeGreaterThan(0);
      expect(q[1]).toBeLessThanOrEqual(Math.max(...zs));
    }
    // The handle sits on the soffit end and drags the waist.
    const h = s.handles.find((x) => x.id === 'waist')!;
    expect(h.at).toEqual(d.b);
    expect(h.dir).toEqual(d.axis);
    expect(editor.drag('waist', fullBasic(over), site, 10)).toEqual({ waist: 30 });
  });

  it('detail window frames step m', () => {
    const cases: [number, number][] = [[17, 2], [4, 2], [3, 1], [2, 0]];
    for (const [risers, m] of cases) {
      const p = fullBasic({ risers, nosing: 25 });
      const s = sceneOf({ risers, nosing: 25 });
      const f = basicStairProfile(p, SITE)!;
      const w = s.detail!;
      for (const q of [...f.treads[m], ...f.risers[m]]) {
        expect(q[0]).toBeGreaterThan(w.xMin);
        expect(q[0]).toBeLessThan(w.xMax);
        expect(q[1]).toBeGreaterThan(w.zMin);
        expect(q[1]).toBeLessThan(w.zMax);
      }
      // About one step: the window is under two goings wide and two risers high.
      expect(w.xMax - w.xMin).toBeLessThan(2 * 250);
      expect(w.zMax - w.zMin).toBeLessThan(2 * f.rh);
      // The detail dimensions and handles lie inside it.
      for (const d of s.dims.filter((x) => x.view === 'detail'))
        for (const q of [d.a, d.b]) {
          expect(q[0]).toBeGreaterThan(w.xMin);
          expect(q[0]).toBeLessThan(w.xMax);
          expect(q[1]).toBeGreaterThan(w.zMin);
          expect(q[1]).toBeLessThan(w.zMax);
        }
      for (const h of s.handles.filter((x) => x.view === 'detail')) {
        expect(h.at[0]).toBeGreaterThanOrEqual(w.xMin);
        expect(h.at[0]).toBeLessThanOrEqual(w.xMax);
      }
      // The going dimension is over the same step.
      expect(dim(s, 'going').a[0]).toBe(m * 250);
    }
  });

  it('no detail when both plates are off', () => {
    expect(sceneOf({ treadOn: false, riserOn: false }).detail).toBeNull();
    expect(sceneOf({ treadOn: false }).detail).not.toBeNull();
  });

  it('a stored thickness over the limit is dimensioned as drawn', () => {
    const s = sceneOf({ treadThickness: 500 });
    expect(dim(s, 'treadThickness').value).toBeCloseTo((0.8 * 3_040) / 17, 9);
  });
});

describe('stair editor scene (basic): connections', () => {
  const RECESS = { bottomType: 'recess' } as const;
  const SLAB = { topType: 'slab' } as const;
  const handle = (s: StairEditScene, id: string) => s.handles.find((h) => h.id === id)!;
  const along = (h: { at: Vec2; dir: Vec2 }): number => h.at[0] * h.dir[0] + h.at[1] * h.dir[1];
  const concrete = (over: Partial<BasicStairParams>, site: StairSite = SITE) => basicStairProfile(fullBasic(over), site)!;

  it('dimension and handle lists per connection type', () => {
    const always = ['width', 'run', 'going', 'rise'];
    const plan = ['width+', 'width-', 'run'];
    const detailDims = ['treadThickness', 'nosing', 'riserThickness'];
    const detailHandles = ['treadThickness', 'nosing', 'riserThickness'];
    expect(ids(sceneOf(RECESS).dims)).toEqual([...always, 'waist', 'bottomDrop', ...detailDims]);
    expect(ids(sceneOf(RECESS).handles)).toEqual([...plan, 'waist', 'bottomDrop', ...detailHandles]);
    // A slab piece at the arrival level (drop 0, the default) keeps its drop dimension, so a size can be typed.
    expect(ids(sceneOf(SLAB).dims)).toEqual([...always, 'waist', 'topDrop', 'topThickness', 'topLength', ...detailDims]);
    expect(ids(sceneOf(SLAB).handles)).toEqual([...plan, 'waist', 'topDrop', 'topThickness', 'topLength', ...detailHandles]);
    expect(ids(sceneOf({ ...SLAB, topDrop: 50 }).dims)).toEqual([...always, 'waist', 'topDrop', 'topThickness', 'topLength', ...detailDims]);
    const both = sceneOf({ ...RECESS, ...SLAB, topDrop: 50 });
    expect(ids(both.dims)).toEqual([...always, 'waist', 'bottomDrop', 'topDrop', 'topThickness', 'topLength', ...detailDims]);
    expect(ids(both.handles)).toEqual([...plan, 'waist', 'bottomDrop', 'topDrop', 'topThickness', 'topLength', ...detailHandles]);
    // A set-down of 0 keeps its dimension, so a size can be typed.
    expect(ids(sceneOf({ ...RECESS, bottomDrop: 0 }).dims)).toContain('bottomDrop');
  });

  it('connections show only while the concrete is on and the type acts', () => {
    const off = sceneOf({ ...RECESS, ...SLAB, concreteOn: false });
    expect(ids(off.dims)).toEqual(['width', 'run', 'going', 'rise', 'treadThickness', 'nosing', 'riserThickness']);
    expect(ids(off.handles)).toEqual(['width+', 'width-', 'run', 'treadThickness', 'nosing', 'riserThickness']);
    expect(off.bounds).toEqual(sceneOf({ concreteOn: false }).bounds);
    // The numbers alone change nothing while the default types are picked.
    expect(sceneOf({ bottomDrop: 120, topLength: 900, topThickness: 300, topDrop: 60 })).toEqual(sceneOf());
    // Two risers: no soffit at the arrival edge, so the slab piece is left out, with its handles.
    const site: StairSite = { baseZ: 0, storeyRise: null };
    expect(concrete({ ...SLAB, risers: 2 }, site).topSkipped).toBe(true);
    const short = sceneOf({ ...SLAB, risers: 2 }, site);
    expect(ids(short.handles).filter((id) => id.startsWith('top'))).toEqual([]);
    expect(short.bounds).toEqual(sceneOf({ risers: 2 }, site).bounds);
  });

  it('only the connection handles snap, and they sit in the section', () => {
    const s = sceneOf({ ...RECESS, ...SLAB });
    for (const h of s.handles) {
      const end = ['bottomDrop', 'topDrop', 'topThickness', 'topLength'].includes(h.id);
      expect(h.snap === true, h.id).toBe(end);
      if (end) expect(h.view).toBe('section');
    }
    for (const h of sceneOf().handles) expect(h.snap).toBeUndefined();
  });

  it('every connection dimension measures its value along its axis', () => {
    const cases: Partial<BasicStairParams>[] = [
      { ...RECESS, ...SLAB, topDrop: 50 },
      { ...RECESS, bottomDrop: 0 },
      { ...RECESS, bottomDrop: 5_000 },
      { ...SLAB, topThickness: 1 },
      { ...SLAB, topThickness: 600, topDrop: 5_000 },
      { ...RECESS, ...SLAB, treadOn: false, riserOn: false, topDrop: 30 },
    ];
    for (const over of cases) {
      const s = sceneOf(over);
      for (const d of s.dims) {
        expect(Math.hypot(d.axis[0], d.axis[1])).toBeCloseTo(1, 12);
        expect((d.b[0] - d.a[0]) * d.axis[0] + (d.b[1] - d.a[1]) * d.axis[1]).toBeCloseTo(d.value, 9);
        expect(dist(d.a, d.b)).toBeCloseTo(d.value, 9);
        expect(d.editable).toBe(d.id !== 'rise');
      }
      for (const h of s.handles) expect(Math.hypot(h.dir[0], h.dir[1])).toBeCloseTo(1, 12);
    }
  });

  it('connection dimensions read the drawn sizes', () => {
    const s = sceneOf({ ...RECESS, ...SLAB, bottomDrop: 80, topLength: 600, topThickness: 250, topDrop: 30 });
    expect(dim(s, 'bottomDrop').value).toBe(80);
    expect(dim(s, 'topLength').value).toBe(600);
    expect(dim(s, 'topThickness').value).toBe(250);
    expect(dim(s, 'topDrop').value).toBe(30);
    // Stored past a limit: dimensioned at the limit, as drawn.
    const lim = basicStairEndLimits(fullBasic(), SITE)!;
    const over = sceneOf({ ...RECESS, ...SLAB, bottomDrop: 5_000, topLength: 10, topThickness: 1, topDrop: 5_000 });
    expect(dim(over, 'bottomDrop').value).toBe(lim.bottomDrop);
    expect(dim(over, 'topLength').value).toBe(lim.topLengthMin);
    expect(dim(over, 'topDrop').value).toBe(lim.topDrop);
    const f = concrete({ ...RECESS, ...SLAB, bottomDrop: 5_000, topLength: 10, topThickness: 1, topDrop: 5_000 });
    expect(dim(over, 'topThickness').value).toBe(f.ends.top!.thickness);
    expect(f.ends.top!.thickness).toBeGreaterThan(1);
  });

  it('the set-down handle sits on the underside of the foot', () => {
    for (const over of [{ ...RECESS }, { ...RECESS, bottomDrop: 0 }, { ...RECESS, bottomDrop: 5_000 }, { ...RECESS, waist: 5_000 }]) {
      const s = sceneOf(over);
      const f = concrete(over);
      const ring = f.concrete!.ring;
      const h = handle(s, 'bottomDrop');
      expect(h.dir).toEqual([0, -1]);
      // The lowest concrete level, and the level the first ring vertex stands on.
      expect(h.at[1]).toBe(Math.min(...ring.map((q) => q[1])));
      expect(h.at[1]).toBe(ring[0][1]);
      expect(along(h)).toBeCloseTo(f.ends.drop, 12);
      // On the flat: between the front face and where the soffit leaves it.
      expect(h.at[0]).toBeGreaterThanOrEqual(f.a);
      expect(h.at[0]).toBeLessThanOrEqual(f.xf ?? f.run);
      const d = dim(s, 'bottomDrop');
      expect(d.a).toEqual([f.a, f.ends.zb]);
      expect(d.b).toEqual([f.a, 0]);
    }
    const f = concrete(RECESS);
    expect(handle(sceneOf(RECESS), 'bottomDrop').at).toEqual([(f.a + f.xf!) / 2, -50]);
  });

  it('the slab handles sit on the faces they move', () => {
    const cases: Partial<BasicStairParams>[] = [
      { ...SLAB }, // soffit kinks into the flat underside
      { ...SLAB, topThickness: 1 }, // thinnest: the soffit runs to the end face
      { ...SLAB, topThickness: 600 }, // thick: steps down at the riser line
      { ...SLAB, topDrop: 60, topLength: 900 },
      { ...SLAB, topDrop: 5_000, treadOn: false },
    ];
    for (const over of cases) {
      const s = sceneOf(over);
      const f = concrete(over);
      const top = f.ends.top!;
      const ring = f.concrete!.ring;
      const has = (x: number, z: number) => ring.some((q) => q[0] === x && q[1] === z);
      // The end face is in the ring.
      expect(has(top.xE, top.F)).toBe(true);
      expect(has(top.xE, top.zt)).toBe(true);
      expect(top.xE).toBe(Math.max(...ring.map((q) => q[0])));

      const drop = handle(s, 'topDrop');
      expect(drop.dir).toEqual([0, -1]);
      expect(drop.at).toEqual([(f.ends.xr + top.xE) / 2, top.zt]);

      const thick = handle(s, 'topThickness');
      expect(thick.dir).toEqual([0, -1]);
      expect(thick.at[1]).toBe(top.F);
      // At the start of the flat underside: on the riser line, or where the soffit reaches it.
      // That is as far from the length handle on the end face as the piece allows.
      const flatStart = Math.min(Math.max(top.xs, f.ends.xr), top.xE);
      expect(thick.at[0]).toBe(flatStart);
      expect(has(thick.at[0], thick.at[1]) || Math.abs(flatStart - top.xE) < 1e-6).toBe(true);
      // The thickness itself is measured at the middle of the flat, from the underside up: on the
      // line itself, so its value is written to the left of it, away from the length handle on the end face.
      const dT = dim(s, 'topThickness');
      expect(dT.a).toEqual([(flatStart + top.xE) / 2, top.F]);
      expect(dT.b).toEqual([(flatStart + top.xE) / 2, top.zt]);
      expect(dT.axis).toEqual([0, 1]);
      expect(dT.side).toBe(0);

      const len = handle(s, 'topLength');
      expect(len.dir).toEqual([1, 0]);
      expect(len.at).toEqual([top.xE, (top.zt + top.F) / 2]);
      const dL = dim(s, 'topLength');
      expect(dL.a).toEqual([f.run, f.rise]);
      expect(dL.b).toEqual([top.xE, f.rise]);
      expect(dL.side).toBe(1);
    }
    // The default piece: flat from the kink at about 4304 to the end face at 4400.
    const f = concrete(SLAB);
    expect(f.ends.top!.xs).toBeGreaterThan(f.ends.xr);
    expect(handle(sceneOf(SLAB), 'topThickness').at).toEqual([f.ends.top!.xs, 2_840]);
    // A thick piece: flat from the riser line.
    expect(handle(sceneOf({ ...SLAB, topThickness: 600 }), 'topThickness').at).toEqual([4_020, 2_440]);
    // The thickness and the length handle of an ordinary piece are farther apart than half its thickness.
    for (const topThickness of [200, 250, 300]) {
      const s = sceneOf({ ...SLAB, topThickness });
      expect(dist(handle(s, 'topThickness').at, handle(s, 'topLength').at)).toBeGreaterThan(0.65 * topThickness);
    }
  });

  it('the level handles cap the snap reach; the slab length keeps the app reach', () => {
    const s = sceneOf({ ...RECESS, ...SLAB });
    for (const id of ['bottomDrop', 'topDrop', 'topThickness']) expect(handle(s, id).snapReach).toBe(25);
    expect(handle(s, 'topLength').snapReach).toBeUndefined();
  });

  it('a slab drop of 0 keeps its dimension: a zero length at the handle, its value editable', () => {
    const s = sceneOf(SLAB);
    const d = dim(s, 'topDrop');
    expect(d.value).toBe(0);
    expect(d.editable).toBe(true);
    expect(d.a).toEqual(handle(s, 'topDrop').at);
    expect(d.b).toEqual(d.a);
    expect(d.a[1]).toBe(3_040);
    // Typed there, it is the drop.
    expect(editor.typed('topDrop', fullBasic(SLAB), SITE, 20)).toEqual({ topDrop: 20 });
  });

  it('the slab drop is dimensioned from the top of the piece up to the arrival level', () => {
    const s = sceneOf({ ...SLAB, topDrop: 60 });
    const d = dim(s, 'topDrop');
    const h = handle(s, 'topDrop');
    expect(d.a).toEqual(h.at);
    expect(d.b).toEqual([h.at[0], 3_040]);
    expect(d.axis).toEqual([0, 1]);
    expect(d.side).toBe(0);
    expect(d.value).toBe(60);
  });

  it('with a slab piece the rise stands at its end face and the drawing reaches past it', () => {
    const s = sceneOf({ ...SLAB });
    expect(dim(s, 'rise').a).toEqual([4_400, 0]);
    expect(dim(s, 'rise').b).toEqual([4_400, 3_040]);
    expect(dim(s, 'rise').side).toBe(-1);
    expect(dim(s, 'rise').value).toBe(3_040);
    expect(s.bounds.xMax).toBe(4_400 + 250);
    expect(s.bounds.xMin).toBe(sceneOf().bounds.xMin);
    expect(s.bounds.zMin).toBe(0);
    // Both floor lines run to the new end; the arrival floor still starts at the arrival edge.
    expect(s.section.floors).toEqual([
      [[-250, 0], [4_650, 0]],
      [[4_000, 3_040], [4_650, 3_040]],
    ]);
    const long = sceneOf({ ...SLAB, topLength: 1_500 });
    expect(long.bounds.xMax).toBe(4_000 + 1_500 + 250);
    // Every drawn point is inside the bounds.
    for (const q of [...long.section.shapes.flatMap((sh) => sh.rings.flat()), ...long.section.floors.flat(), ...long.handles.filter((h) => h.view === 'section').map((h) => h.at)]) {
      expect(q[0]).toBeGreaterThanOrEqual(long.bounds.xMin);
      expect(q[0]).toBeLessThanOrEqual(long.bounds.xMax);
      expect(q[1]).toBeGreaterThanOrEqual(long.bounds.zMin);
      expect(q[1]).toBeLessThanOrEqual(long.bounds.zMax);
    }
    // The plan does not change.
    expect(s.plan).toEqual(sceneOf().plan);
  });

  it('a set-down lowers the bounds to the foot, and nothing else', () => {
    const s = sceneOf({ ...RECESS, bottomDrop: 80 });
    expect(s.bounds).toEqual({ ...sceneOf().bounds, zMin: -80 });
    expect(sceneOf({ ...RECESS, bottomDrop: 0 }).bounds.zMin).toBe(0);
    expect(s.section.floors).toEqual(sceneOf().section.floors);
    expect(dim(s, 'rise').a).toEqual([4_000, 0]);
    expect(s.plan).toEqual(sceneOf().plan);
    for (const q of s.section.shapes.flatMap((sh) => sh.rings.flat())) expect(q[1]).toBeGreaterThanOrEqual(s.bounds.zMin);
  });

  it('the section is still the builder profile', () => {
    const over = { ...RECESS, ...SLAB, topDrop: 30 };
    const s = sceneOf(over);
    const f = concrete(over);
    expect(s.section.shapes[0].rings).toEqual([f.concrete!.ring]);
    expect(s.section.shapes[1].rings).toEqual(f.treads);
    expect(s.section.shapes[2].rings).toEqual(f.risers);
  });
});

/**
 * The end windows: the two parts of the section the editor draws enlarged, the
 * foot and the top. Sizes written out here are the scene's own margins.
 */
describe('stair editor scene (basic): end windows', () => {
  const RECESS = { bottomType: 'recess' } as const;
  const SLAB = { topType: 'slab' } as const;
  const profile = (over: Partial<BasicStairParams>, site: StairSite = SITE) => basicStairProfile(fullBasic(over), site)!;
  /** The underside of the concrete at the arrival edge: the soffit line there. */
  const underRun = (f: ReturnType<typeof profile>, going: number): number => (f.rh / going) * (f.run - f.a) - f.b - f.d;
  const inBox = (q: Vec2, w: { xMin: number; xMax: number; zMin: number; zMax: number }): boolean =>
    q[0] >= w.xMin && q[0] <= w.xMax && q[1] >= w.zMin && q[1] <= w.zMax;

  it('there are end windows while the concrete is on, whatever the connection types', () => {
    expect(sceneOf({ concreteOn: false }).ends).toBeNull();
    expect(sceneOf({ ...RECESS, ...SLAB, concreteOn: false }).ends).toBeNull();
    for (const over of [{}, RECESS, SLAB, { ...RECESS, ...SLAB }]) {
      const e = sceneOf(over).ends!;
      expect(Object.keys(e)).toEqual(['bottom', 'top']);
      for (const w of [e.bottom, e.top]) {
        expect(w.xMax).toBeGreaterThan(w.xMin);
        expect(w.zMax).toBeGreaterThan(w.zMin);
      }
    }
    // Plates off: still the concrete to connect.
    expect(sceneOf({ treadOn: false, riserOn: false }).ends).not.toBeNull();
  });

  it('the default flight: the foot with the floor around it, the arrival edge with what is past it', () => {
    for (const site of [SITE, { baseZ: 0, storeyRise: null }] as StairSite[]) {
      const f = profile({}, site);
      const e = sceneOf({}, site).ends!;
      // Bottom: 250 of floor before the first nosing, the foot flat (to where the soffit leaves the floor) plus 150,
      // 250 under the floor, the first step and 60 over it.
      expect(f.xf).toBeCloseTo(f.a + ((f.b + f.d) * 250) / f.rh, 9);
      expect(e.bottom).toEqual({ xMin: -250, xMax: f.a + ((f.b + f.d) * 250) / f.rh + 150, zMin: -250, zMax: f.rh + 60 });
      // Top: the top step and 100 before it, 400 past the arrival edge, 60 under the soffit there, 100 over the arrival level.
      expect(e.top).toEqual({ xMin: f.run - 250 - 100, xMax: f.run + 400, zMin: underRun(f, 250) - 60, zMax: f.rise + 100 });
    }
    // No storey above (17 risers of 175): the numbers of the design note.
    const e = sceneOf({}, { baseZ: 0, storeyRise: null }).ends!;
    expect(e.bottom.xMax).toBeCloseTo(488.7, 1);
    expect(e.bottom.zMax).toBe(235);
    expect(e.top.xMin).toBe(3_650);
    expect(e.top.xMax).toBe(4_400);
    expect(e.top.zMin).toBeCloseTo(2_502.9, 1);
    expect(e.top.zMax).toBe(3_075);
    // The stored sizes change nothing while the default types are picked.
    expect(sceneOf({ bottomDrop: 120, topLength: 900, topThickness: 300, topDrop: 60 }).ends).toEqual(sceneOf().ends);
  });

  it('the windows follow the connection', () => {
    const plain = sceneOf().ends!;
    // A set-down lowers the Bottom window by its depth, and nothing else.
    const down = sceneOf({ ...RECESS, bottomDrop: 80 }).ends!;
    expect(down.bottom).toEqual({ ...plain.bottom, zMin: plain.bottom.zMin - 80 });
    expect(down.top).toEqual(plain.top);
    expect(sceneOf({ ...RECESS, bottomDrop: 0 }).ends).toEqual(plain);

    // A slab piece: 250 past its end face, and 60 under its flat underside when that is the lowest concrete.
    for (const topLength of [400, 600, 1_000]) {
      const e = sceneOf({ ...SLAB, topLength }).ends!;
      expect(e.top.xMax).toBe(4_000 + topLength + 250);
      expect(e.top.xMin).toBe(plain.top.xMin);
      expect(e.top.zMax).toBe(plain.top.zMax);
      expect(e.bottom).toEqual(plain.bottom);
    }
    const thick = profile({ ...SLAB, topThickness: 600 });
    expect(thick.ends.top!.F).toBe(2_440);
    expect(sceneOf({ ...SLAB, topThickness: 600 }).ends!.top.zMin).toBe(2_440 - 60);
    // A thin piece: the soffit at the arrival edge is lower than its underside.
    const thin = profile(SLAB);
    expect(underRun(thin, 250)).toBeLessThan(thin.ends.top!.F);
    expect(sceneOf(SLAB).ends!.top.zMin).toBe(underRun(thin, 250) - 60);
    // A drop lowers the piece, and the window with it.
    const dropped = profile({ ...SLAB, topThickness: 600, topDrop: 60 });
    expect(sceneOf({ ...SLAB, topThickness: 600, topDrop: 60 }).ends!.top.zMin).toBe(dropped.ends.top!.F - 60);
    expect(dropped.ends.top!.F).toBe(2_380);
  });

  it('the connection sizes are tagged with their end, and stay in the section', () => {
    const s = sceneOf({ ...RECESS, ...SLAB, topDrop: 30 });
    const want: Record<string, string> = { bottomDrop: 'bottom', topDrop: 'top', topThickness: 'top', topLength: 'top' };
    for (const list of [s.dims, s.handles]) {
      for (const x of list) {
        expect(x.end, x.id).toBe(want[x.id]);
        if (x.end) expect(x.view).toBe('section');
      }
      expect(list.filter((x) => x.end).map((x) => x.id)).toEqual(['bottomDrop', 'topDrop', 'topThickness', 'topLength']);
    }
    // Without connections nothing is tagged.
    for (const x of [...sceneOf().dims, ...sceneOf().handles]) expect(x.end).toBeUndefined();
  });

  it('each window holds its handles and the measured points of its dimensions, at every size', () => {
    let scenes = 0;
    let large = 0;
    let points = 0;
    for (const site of [SITE, { baseZ: 0, storeyRise: null }] as StairSite[])
      for (const risers of [2, 3, 4, 6, 9, 13, 17, 22])
        for (const going of [200, 250, 280, 320])
          for (const waist of [80, 150, 220, 300])
            for (const bottomDrop of [0, 50, 150, 400])
              for (const topLength of [10, 400, 900, 1_250, 3_000])
                for (const [topThickness, topDrop] of [[1, 0], [200, 0], [200, 60], [400, 5_000], [900, 0], [900, 150], [2_000, 0]]) {
                  const over = { ...RECESS, ...SLAB, risers, going, waist, bottomDrop, topLength, topThickness, topDrop };
                  const s = editor.scene(fullBasic(over), site);
                  if (!s) continue;
                  const e = s.ends!;
                  const name = JSON.stringify({ ...over, rise: site.storeyRise });
                  // The windows had caps once (a foot flat of 1500 or 800 deep, a slab piece of 1500 or 1200 down):
                  // the flights past those are counted, to show the sweep reaches them.
                  const f = profile(over, site);
                  const top = f.ends.top;
                  const low = Math.min(top ? top.F : Infinity, f.xf === null ? f.ends.zb : underRun(f, going));
                  if (
                    f.a + ((f.b + f.d) * going) / f.rh > 1_500 ||
                    f.ends.zb < -800 ||
                    (top !== null && top.xE > f.run + 1_500) ||
                    low < f.rise - 1_200
                  )
                    large++;
                  scenes++;
                  for (const h of s.handles) {
                    if (!h.end) continue;
                    points++;
                    if (!inBox(h.at, e[h.end])) expect.fail(`${h.id} handle outside its window: ${name}`);
                  }
                  for (const d of s.dims) {
                    if (!d.end) continue;
                    points += 2;
                    if (!inBox(d.a, e[d.end]) || !inBox(d.b, e[d.end])) expect.fail(`${d.id} dimension outside its window: ${name}`);
                  }
                  // The windows frame the ends of the concrete: its foot and its top.
                  const ring = s.section.shapes[0].rings[0];
                  expect(inBox(ring[0], e.bottom), name).toBe(true);
                  expect(e.top.xMin).toBeLessThan(s.dims.find((d) => d.id === 'run')!.value);
                }
    expect(scenes).toBeGreaterThan(30_000);
    expect(points).toBeGreaterThan(300_000);
    expect(large).toBeGreaterThan(5_000);
  });

  it('a window grows with its connection without a cap: the margins are whole at any size', () => {
    // A slab piece 3000 long (the editor's own limit), and one stored longer: 250 past the end face.
    for (const topLength of [1_500, 3_000, 4_500]) {
      const long = sceneOf({ ...SLAB, topLength });
      expect(long.ends!.top.xMax).toBe(4_000 + topLength + 250);
      const length = long.handles.find((h) => h.id === 'topLength')!;
      expect(length.at[0]).toBe(4_000 + topLength);
      expect(inBox(length.at, long.ends!.top)).toBe(true);
      expect(inBox(dim(long, 'topLength').b, long.ends!.top)).toBe(true);
    }
    // A slab piece 2000 thick: 60 under its underside.
    const deep = sceneOf({ ...SLAB, topThickness: 2_000 });
    expect(profile({ ...SLAB, topThickness: 2_000 }).ends.top!.F).toBe(3_040 - 2_000);
    expect(deep.ends!.top.zMin).toBe(3_040 - 2_000 - 60);
    expect(inBox(deep.handles.find((h) => h.id === 'topThickness')!.at, deep.ends!.top)).toBe(true);
    // The foot: a flat of metres (a very deep waist) is whole, with 150 past it.
    const f = profile({ waist: 2_000 });
    const flat = sceneOf({ waist: 2_000 });
    expect(f.a + ((f.b + f.d) * 250) / f.rh).toBeGreaterThan(1_500);
    expect(flat.ends!.bottom.xMax).toBe(f.a + ((f.b + f.d) * 250) / f.rh + 150);
  });
});

describe('stairWithDraft', () => {
  const stair: Stair = { id: 's1', name: 'Stair', position: [0, 0], rotation: 0, builder: 'basic', params: fullBasic() };

  it('swaps the parameters for the drafted stair only', () => {
    const draft = { id: 's1', params: fullBasic({ width: 1_200 }) };
    const drawn = stairWithDraft(stair, draft);
    expect(drawn.params).toBe(draft.params);
    expect({ ...drawn, params: stair.params }).toEqual(stair);
    expect(stair.params.width).toBe(900); // the record is untouched
    expect(stairWithDraft(stair, null)).toBe(stair);
    expect(stairWithDraft(stair, { id: 'other', params: draft.params })).toBe(stair);
  });
});
