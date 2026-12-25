/**
 * The end details of the stair editor (stairEditorLayout.ts): where the
 * enlarged foot ("Bottom") and top ("Top") of a concrete flight sit in the
 * tile, when one or both are left out, and which view draws a connection
 * dimension or a second grip. Pure layout, no React.
 *
 * The flight is the default one with no storey above (17 risers of 175), so
 * the sizes named here are the ones the editor has in a tile of that size.
 */
import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../src/core/geometry/vec2';
import { basicStairEditor, type BasicStairParams, type StairEditScene, type StairGhostBox } from '../src/core/index';
import type { StairSite } from '../src/core/stairs/types';
import {
  END_CELL_MIN,
  END_REACH,
  END_ROW_MIN,
  END_SHRINK_MIN,
  END_ZOOM_GOOD,
  END_ZOOM_MIN,
  STAIR_EDITOR_PAD,
  boxMeet,
  detailFor,
  dimDraw,
  dimPlace,
  endsInDetail,
  frameOf,
  ghostReachOf,
  ghostWindowOf,
  heldIn,
  layoutStairEditor,
  shownBox,
  toPx,
  type PxRect,
  type StairEditorLayout,
} from '../src/ui/stairs/stairEditorLayout';
import { fullBasic } from './helpers/basicParams';

const SITE: StairSite = { baseZ: 0, storeyRise: null };
/** A storey of 3040 above the stair: 17 risers of 178.8. */
const STOREY: StairSite = { baseZ: 0, storeyRise: 3_040 };
const sceneOf = (over: Partial<BasicStairParams> = {}, site: StairSite = SITE): StairEditScene => {
  const s = basicStairEditor.scene(fullBasic(over), site);
  if (!s) throw new Error('no scene');
  return s;
};
/** The same drawing with no end windows: what the editor laid out before it had end details. */
const plainOf = (scene: StairEditScene): StairEditScene => ({ ...scene, ends: null });
const fit = (scene: StairEditScene, w: number, h: number, extra: StairGhostBox | null = null): StairEditorLayout => {
  const l = layoutStairEditor(scene, w, h, extra);
  if (!l) throw new Error(`no layout at ${w} x ${h}`);
  return l;
};

const CONNECTED = { bottomType: 'recess', topType: 'slab' } as const;
const FLIGHTS: Partial<BasicStairParams>[] = [
  {},
  CONNECTED,
  { topType: 'slab', topLength: 1_200, topThickness: 300 },
  { risers: 9, going: 300 },
  { risers: 6, going: 250, bottomType: 'recess', bottomDrop: 150 },
  { risers: 22, going: 230, nosing: 25 },
];
/** Tile sizes from a sliver to a large screen, every 100 px. */
const SIZES: [number, number][] = [];
for (let w = 200; w <= 1_400; w += 100) for (let h = 200; h <= 1_100; h += 100) SIZES.push([w, h]);

/** The y of the section's foot in the drawing: the lowest fitted level. */
const sectionFoot = (l: StairEditorLayout, scene: StairEditScene, extra: StairGhostBox | null): number =>
  toPx(l.section, [0, extra ? Math.min(scene.bounds.zMin, extra.zMin) : scene.bounds.zMin])[1];
const right = (b: PxRect): number => b.x + b.w;
const foot = (b: PxRect): number => b.y + b.h;
/** Whether window `inner` lies in `outer`, to a thousandth of a micrometre (the boxes come from pixel arithmetic). */
const holds = (outer: StairGhostBox, inner: StairGhostBox): boolean =>
  inner.xMin >= outer.xMin - 1e-9 && inner.xMax <= outer.xMax + 1e-9 && inner.zMin >= outer.zMin - 1e-9 && inner.zMax <= outer.zMax + 1e-9;

describe('stair editor end details: when there are none', () => {
  it('with the concrete off the layout is the fit of the stair alone', () => {
    const scene = sceneOf({ concreteOn: false });
    expect(scene.ends).toBeNull();
    const b = scene.bounds;
    const pad = STAIR_EDITOR_PAD;
    for (const [w, h] of [[640, 480], [760, 900]] as const) {
      const l = fit(scene, w, h);
      const availW = w - pad.left - pad.right;
      const availH = h - pad.top - pad.gap - pad.bottom;
      const span = b.yMax - b.yMin + b.zMax - b.zMin;
      const k = Math.min(availW / (b.xMax - b.xMin), availH / span);
      const left = pad.left + (availW - (b.xMax - b.xMin) * k) / 2;
      const top = pad.top + (availH - span * k) / 2;
      expect(l.plan).toEqual({ ox: left, oy: top, x0: b.xMin, y0: b.yMax, k });
      expect(l.section).toEqual({ ox: left, oy: top + (b.yMax - b.yMin) * k + pad.gap, x0: b.xMin, y0: b.zMax, k });
      expect(l.ends).toEqual([]);
      // The step detail is where it was: in the corner of the section, unnamed.
      expect(l.detail!.box.x).toBe(left);
      expect(l.detail!.box.y).toBe(l.section.oy);
      expect(l.detail!.caption).toBe(false);
    }
  });

  it('a layout without end details is the layout of the stair without end windows, number for number', () => {
    let none = 0;
    let some = 0;
    for (const over of [...FLIGHTS, { concreteOn: false }, { treadOn: false, riserOn: false }]) {
      const scene = sceneOf(over);
      for (const extra of [null, ghostWindowOf(scene.bounds)])
        for (const [w, h] of SIZES) {
          const l = layoutStairEditor(scene, w, h, extra);
          const plain = layoutStairEditor(plainOf(scene), w, h, extra);
          if (!l) {
            expect(plain).toBeNull();
            continue;
          }
          if (l.ends.length) {
            some++;
            continue;
          }
          none++;
          expect(l, `${JSON.stringify(over)} ${w}x${h}`).toEqual(plain);
        }
    }
    expect(none).toBeGreaterThan(400);
    expect(some).toBeGreaterThan(400);
  });

  it('a wide, low tile, the unmeasured size and a small tile have none', () => {
    for (const scene of [sceneOf(), sceneOf(CONNECTED)])
      for (const extra of [null, ghostWindowOf(scene.bounds)])
        for (const [w, h] of [[640, 480], [1_200, 500], [260, 220]] as const) {
          const l = fit(scene, w, h, extra);
          expect(l.ends, `${w}x${h}`).toEqual([]);
          expect(l).toEqual(layoutStairEditor(plainOf(scene), w, h, extra));
        }
  });
});

describe('stair editor end details: where they go', () => {
  it('a tall tile: Bottom and Top share a row under the section, the step detail keeps its corner', () => {
    for (const scene of [sceneOf(), sceneOf(CONNECTED)])
      for (const extra of [null, ghostWindowOf(scene.bounds)]) {
        const [w, h] = [760, 900];
        const l = fit(scene, w, h, extra);
        const k0 = fit(plainOf(scene), w, h, extra).section.k;
        expect(l.ends.map((t) => t.id)).toEqual(['bottom', 'top']);
        const [bottom, top] = l.ends;
        // One row, under the section and the home storey's name.
        expect(top.box.y).toBe(bottom.box.y);
        expect(top.box.h).toBe(bottom.box.h);
        expect(bottom.box.y).toBeGreaterThanOrEqual(sectionFoot(l, scene, extra) + STAIR_EDITOR_PAD.bottom);
        // Half the band each: 8 in from each edge, 6 apart.
        expect(bottom.box.x).toBe(8);
        expect(right(top.box)).toBeCloseTo(w - 8, 9);
        expect(top.box.x - right(bottom.box)).toBeCloseTo(6, 9);
        expect(top.box.w).toBeCloseTo(bottom.box.w, 9);
        expect(bottom.box.w).toBeGreaterThanOrEqual(END_CELL_MIN);
        expect(bottom.box.h).toBeGreaterThanOrEqual(END_ROW_MIN);
        // Inside the tile, clear of its bottom edge.
        expect(foot(bottom.box)).toBeLessThanOrEqual(h - 8 + 1e-9);
        // The step detail is in the corner of the section, as without end details, and has no caption.
        expect(l.detail!.caption).toBe(false);
        expect(l.detail!.box.x).toBe(l.section.ox);
        expect(l.detail!.box.y).toBe(l.section.oy);
        // Each end detail is well larger than the section; this tile has the height, so plan and section gave up nothing.
        for (const t of l.ends) expect(t.frame.k).toBeGreaterThanOrEqual(END_ZOOM_MIN * k0);
        expect(bottom.frame.k / k0).toBeGreaterThan(2.5);
        expect(top.frame.k / k0).toBeGreaterThan(2.2);
        expect(l.section.k).toBe(k0);
        expect(l.section.k).toBe(l.plan.k);
        expect(l.section.ox).toBe(l.plan.ox);
        expect(l.section.x0).toBe(l.plan.x0);
      }
    // The slab piece of a connected stair (400 x 200): about 40 x 20 px in the section, over 130 x 65 px in its detail.
    const scene = sceneOf(CONNECTED);
    const l = fit(scene, 760, 900, ghostWindowOf(scene.bounds));
    expect(400 * l.section.k).toBeLessThan(50);
    expect(400 * l.ends[1].frame.k).toBeGreaterThan(130);
    expect(200 * l.ends[1].frame.k).toBeGreaterThan(65);
  });

  it('a narrow tile: the step detail takes a second row; a tile in between: one row of Bottom, Step, Top', () => {
    const scene = sceneOf();
    // Half a screen: no room in the corner, and three in a row would be too narrow.
    const n = fit(scene, 396, 712);
    expect(n.ends.map((t) => t.id)).toEqual(['bottom', 'top']);
    expect(n.ends[1].box.y).toBe(n.ends[0].box.y);
    expect(n.detail!.caption).toBe(true);
    expect(n.detail!.box.y).toBeCloseTo(foot(n.ends[0].box) + 6, 9);
    expect(n.detail!.box.x).toBe(8);
    expect(right(n.detail!.box)).toBeCloseTo(396 - 8, 9);
    expect(foot(n.detail!.box)).toBeLessThanOrEqual(712 - 8 + 1e-9);
    expect(n.detail!.frame.k).toBeGreaterThan(n.section.k);

    const m = fit(scene, 500, 560);
    expect(m.ends.map((t) => t.id)).toEqual(['bottom', 'top']);
    expect(m.detail!.caption).toBe(true);
    // One row, in the order Bottom, Step, Top.
    expect(m.detail!.box.y).toBe(m.ends[0].box.y);
    expect(m.ends[1].box.y).toBe(m.ends[0].box.y);
    expect(m.ends[0].box.x).toBe(8);
    expect(m.detail!.box.x).toBeCloseTo(right(m.ends[0].box) + 6, 9);
    expect(m.ends[1].box.x).toBeCloseTo(right(m.detail!.box) + 6, 9);
    expect(right(m.ends[1].box)).toBeCloseTo(500 - 8, 9);
    for (const box of [m.ends[0].box, m.detail!.box, m.ends[1].box]) expect(box.w).toBeGreaterThanOrEqual(END_CELL_MIN);
    // The step in the band is centred in its cell and still larger than the section.
    expect(m.detail!.frame.k).toBeGreaterThan(m.section.k);
  });

  it('free height is used first; then plan and section give way, down to their floor', () => {
    const scene = sceneOf();
    // 760 x 900 is fitted by width: the band takes the height left under the drawing.
    expect(fit(scene, 760, 900).section.k).toBe(fit(plainOf(scene), 760, 900).section.k);
    // 1300 x 900 is fitted by height: the drawing shrinks for the band, to its floor and no further.
    const l = fit(scene, 1_300, 900);
    const k0 = fit(plainOf(scene), 1_300, 900).section.k;
    expect(l.ends).toHaveLength(2);
    expect(l.section.k).toBeLessThan(k0);
    expect(l.section.k / k0).toBeGreaterThanOrEqual(END_SHRINK_MIN - 1e-9);
    expect(l.plan.k).toBe(l.section.k);
    expect(l.detail!.caption).toBe(false);
  });

  it('with the plates off there is no step detail, and the end details still show', () => {
    const scene = sceneOf({ treadOn: false, riserOn: false });
    expect(scene.detail).toBeNull();
    const l = fit(scene, 760, 900);
    expect(l.detail).toBeNull();
    expect(l.ends.map((t) => t.id)).toEqual(['bottom', 'top']);
    expect(frameOf(l, 'detail')).toBeNull();
  });

  it('at every size: useful or absent, inside the tile, the window whole, nothing of the section under them', () => {
    let shown = 0;
    const kinds = { corner: 0, three: 0, two: 0, noStep: 0, stacked: 0, one: 0, held: 0 };
    for (const over of [...FLIGHTS, { treadOn: false, riserOn: false }, { topType: 'slab', topLength: 2_400 } as const]) {
      const scene = sceneOf(over);
      for (const extra of [null, ghostWindowOf(scene.bounds)])
        for (const [w, h] of SIZES) {
          const l = layoutStairEditor(scene, w, h, extra);
          const plain = layoutStairEditor(plainOf(scene), w, h, extra);
          if (!l || !plain) continue;
          const name = `${JSON.stringify(over)} ${w}x${h}${extra ? ' ghost' : ''}`;
          // The end details never cost a step detail the stair has without them.
          if (plain.detail) expect(l.detail, name).not.toBeNull();
          if (!l.ends.length) continue;
          shown++;
          // In the order of the flight, each once.
          expect(['bottom,top', 'bottom', 'top']).toContain(l.ends.map((t) => t.id).join());
          if (l.ends.length === 1) kinds.one++;
          else if (l.ends[1].box.y > l.ends[0].box.y) kinds.stacked++;
          if (!l.detail) kinds.noStep++;
          else if (!l.detail.caption) kinds.corner++;
          else if (l.detail.box.y === l.ends[0].box.y) kinds.three++;
          else kinds.two++;

          // Plan and section keep 0.72 of the scale they have with nothing under them. (The stair's own
          // layout may have less: in a narrow tile its step detail takes a band of its own.)
          const k0 = layoutStairEditor({ ...scene, ends: null, detail: null }, w, h, extra)!.section.k;
          expect(l.section.k / k0, name).toBeGreaterThanOrEqual(END_SHRINK_MIN - 1e-9);
          expect(l.section.k, name).toBeLessThanOrEqual(k0 + 1e-12);
          const boxes = [...l.ends.map((t) => t.box), ...(l.detail?.caption ? [l.detail.box] : [])];
          for (const box of boxes) {
            expect(box.x, name).toBeGreaterThanOrEqual(0);
            expect(box.y, name).toBeGreaterThanOrEqual(0);
            expect(right(box), name).toBeLessThanOrEqual(w + 1e-9);
            expect(foot(box), name).toBeLessThanOrEqual(h + 1e-9);
            // Under the section, with its name line.
            expect(box.y, name).toBeGreaterThanOrEqual(sectionFoot(l, scene, extra) + STAIR_EDITOR_PAD.bottom);
          }
          // No two boxes of the band overlap.
          for (const a of boxes)
            for (const b of boxes)
              if (a !== b) expect(a.x >= right(b) - 1e-9 || b.x >= right(a) - 1e-9 || a.y >= foot(b) - 1e-9 || b.y >= foot(a) - 1e-9, name).toBe(true);
          if (l.detail?.caption) {
            expect(l.detail.box.w, name).toBeGreaterThanOrEqual(END_CELL_MIN);
            expect(l.detail.box.h, name).toBeGreaterThanOrEqual(END_ROW_MIN);
          }
          for (const t of l.ends) {
            // Against the section as it is drawn above the band.
            expect(t.frame.k, name).toBeGreaterThanOrEqual(END_ZOOM_MIN * l.section.k);
            // The scene's window is whole in the box: 8 in from its edges, 14 more under the caption.
            const win = scene.ends![t.id];
            const [x0, y0] = toPx(t.frame, [win.xMin, win.zMax]);
            const [x1, y1] = toPx(t.frame, [win.xMax, win.zMin]);
            expect(x0, name).toBeGreaterThanOrEqual(t.box.x + 8 - 1e-9);
            expect(y0, name).toBeGreaterThanOrEqual(t.box.y + 8 + 14 - 1e-9);
            expect(x1, name).toBeLessThanOrEqual(right(t.box) - 8 + 1e-9);
            expect(y1, name).toBeLessThanOrEqual(foot(t.box) - 8 + 1e-9);
            // `window` is the box itself, in section mm.
            expect(t.window).toEqual(shownBox(t.frame, t.box));
            expect(toPx(t.frame, [t.window.xMin, t.window.zMax])[0]).toBeCloseTo(t.box.x, 6);
            expect(toPx(t.frame, [t.window.xMax, t.window.zMin])[1]).toBeCloseTo(foot(t.box), 6);
            // It shows no more than the reach around the scene's window: nothing past what the ghost is cut in.
            const reach = ghostReachOf(scene);
            expect(t.window.xMin, name).toBeGreaterThanOrEqual(win.xMin - END_REACH - 1e-6);
            expect(t.window.xMax, name).toBeLessThanOrEqual(win.xMax + END_REACH + 1e-6);
            expect(t.window.zMin, name).toBeGreaterThanOrEqual(win.zMin - END_REACH - 1e-6);
            expect(t.window.zMax, name).toBeLessThanOrEqual(win.zMax + END_REACH + 1e-6);
            expect(holds(reach, t.window), name).toBe(true);
            // A box is its cell (at least 150 x 130), or smaller where it shows the whole reach on that axis.
            const heldX = t.window.xMin < win.xMin - END_REACH + 1e-6 && t.window.xMax > win.xMax + END_REACH - 1e-6;
            const heldZ = t.window.zMax > win.zMax + END_REACH - 1e-6;
            if (heldX || heldZ) kinds.held++;
            if (!heldX) expect(t.box.w, name).toBeGreaterThanOrEqual(END_CELL_MIN - 1e-9);
            if (!heldZ) expect(t.box.h, name).toBeGreaterThanOrEqual(END_ROW_MIN - 1e-9);
          }
          // Every connection size of a drawn end is in its detail: the window holds them all.
          expect(endsInDetail(l, scene), name).toEqual(l.ends.map((t) => t.id));
          // No corner of a stair part in the section lies under a box of the band.
          for (const shape of scene.section.shapes)
            for (const ring of shape.rings)
              for (const v of ring) {
                const [x, y] = toPx(l.section, v);
                for (const box of boxes) {
                  const under = x > box.x && x < right(box) && y > box.y && y < foot(box);
                  if (under) expect.fail(`${name}: ${shape.part} corner ${v} under a detail box`);
                }
              }
        }
    }
    expect(shown).toBeGreaterThan(400);
    // Every arrangement occurs in the grid.
    expect(kinds.corner).toBeGreaterThan(100);
    expect(kinds.three).toBeGreaterThan(5);
    expect(kinds.two).toBeGreaterThan(5);
    expect(kinds.noStep).toBeGreaterThan(20);
    // Also the two details in rows of their own, one detail alone, and a box held to the reach.
    expect(kinds.stacked).toBeGreaterThan(50);
    expect(kinds.one).toBeGreaterThan(50);
    expect(kinds.held).toBeGreaterThan(50);
  });
});

describe('stair editor end details: which view draws what', () => {
  const box = (xMin: number, xMax: number, zMin: number, zMax: number): StairGhostBox => ({ xMin, xMax, zMin, zMax });

  it('shownBox and boxMeet', () => {
    const f = { ox: 100, oy: 50, x0: 1_000, y0: 3_000, k: 0.5 };
    // The box starts 20 px left of and 10 px above the frame's origin point.
    expect(shownBox(f, { x: 80, y: 40, w: 200, h: 100 })).toEqual(box(960, 1_360, 2_820, 3_020));
    expect(boxMeet(box(0, 10, 0, 10), box(5, 20, -5, 4))).toEqual(box(5, 10, 0, 4));
    expect(boxMeet(box(0, 10, 0, 10), box(10, 20, 0, 10))).toEqual(box(10, 10, 0, 10));
    expect(boxMeet(box(0, 10, 0, 10), box(11, 20, 0, 10))).toBeNull();
    expect(boxMeet(box(0, 10, 0, 10), box(0, 10, 11, 12))).toBeNull();
  });

  it('a connection dimension is drawn in its end detail when that draws its end, else in the section', () => {
    const scene = sceneOf({ ...CONNECTED, topDrop: 30 });
    const l = fit(scene, 760, 900);
    const [bottom, top] = l.ends;
    const dim = (id: string) => scene.dims.find((d) => d.id === id)!;
    const both = endsInDetail(l, scene);
    expect(both).toEqual(['bottom', 'top']);
    // In its detail, as it is: both measured points are in the window.
    expect(dimPlace(l, dim('bottomDrop'), both)).toEqual({ frame: bottom.frame, tile: 'bottom', dim: dim('bottomDrop') });
    for (const id of ['topDrop', 'topThickness', 'topLength']) expect(dimPlace(l, dim(id), both), id).toEqual({ frame: top.frame, tile: 'top', dim: dim(id) });
    // The others are where their view is.
    expect(dimPlace(l, dim('going'), both)).toEqual({ frame: l.section, tile: null, dim: dim('going') });
    expect(dimPlace(l, dim('rise'), both)).toEqual({ frame: l.section, tile: null, dim: dim('rise') });
    expect(dimPlace(l, dim('width'), both)).toEqual({ frame: l.plan, tile: null, dim: dim('width') });
    expect(dimPlace(l, dim('nosing'), both)).toEqual({ frame: l.detail!.frame, tile: null, dim: dim('nosing') });
    // An end that is not drawn in its detail has all its sizes in the section.
    for (const id of ['topDrop', 'topThickness', 'topLength']) expect(dimPlace(l, dim(id), ['bottom']), id).toEqual({ frame: l.section, tile: null, dim: dim(id) });
    expect(dimPlace(l, dim('bottomDrop'), ['bottom'])!.tile).toBe('bottom');

    // No end details (the unmeasured size): everything in its own view, as before.
    const small = fit(scene, 640, 480);
    expect(endsInDetail(small, scene)).toEqual([]);
    for (const d of scene.dims) expect(dimPlace(small, d, [])).toEqual({ frame: frameOf(small, d.view), tile: null, dim: d });
    // An end named without its detail being drawn changes nothing.
    for (const d of scene.dims) expect(dimPlace(small, d, ['bottom', 'top'])).toEqual({ frame: frameOf(small, d.view), tile: null, dim: d });
    // A view that is not drawn draws no dimension.
    const tiny = fit(scene, 260, 220);
    expect(tiny.detail).toBeNull();
    expect(dimPlace(tiny, dim('nosing'), [])).toBeNull();
    expect(dimPlace(tiny, dim('topLength'), [])).toEqual({ frame: tiny.section, tile: null, dim: dim('topLength') });
  });

  it('endsInDetail and detailFor: the sizes of an end go together', () => {
    const scene = sceneOf(CONNECTED);
    const l = fit(scene, 760, 900);
    const [bottom, top] = l.ends;
    expect(endsInDetail(l, scene)).toEqual(['bottom', 'top']);
    expect(detailFor(l, 'bottom', ['bottom', 'top'])).toBe(bottom);
    expect(detailFor(l, 'top', ['bottom', 'top'])).toBe(top);
    // Only the ends named, only the end asked for, and nothing for what has no end.
    expect(detailFor(l, 'top', ['bottom'])).toBeNull();
    expect(detailFor(l, undefined, ['bottom', 'top'])).toBeNull();
    // No end details drawn: none.
    expect(endsInDetail(fit(scene, 640, 480), scene)).toEqual([]);
    expect(detailFor(fit(scene, 640, 480), 'top', ['top'])).toBeNull();
    // The default types have nothing tagged: both details count, and draw no sizes.
    expect(endsInDetail(fit(sceneOf(), 760, 900), sceneOf())).toEqual(['bottom', 'top']);

    // The same fit with a longer slab piece (the scene of a drag, the fit standing still): one point
    // of the Top end is past the window, so the whole end is out, the thickness and the drop with it.
    const longer = sceneOf({ ...CONNECTED, topLength: 1_200 });
    expect(longer.handles.find((h) => h.id === 'topLength')!.at[0]).toBeGreaterThan(top.window.xMax);
    expect(longer.handles.find((h) => h.id === 'topThickness')!.at[0]).toBeLessThan(top.window.xMax);
    expect(endsInDetail(l, longer)).toEqual(['bottom']);
    // On the border is in; a hair past it is out.
    const w = top.window;
    const probe = (at: Vec2) => endsInDetail(l, { dims: [], handles: [{ id: 'x', view: 'section', at, dir: [1, 0], end: 'top' }] });
    expect(probe([w.xMax, w.zMin])).toEqual(['bottom', 'top']);
    expect(probe([w.xMax + 0.01, w.zMin])).toEqual(['bottom']);
    expect(probe([w.xMin, w.zMax + 0.01])).toEqual(['bottom']);
  });

  it('heldIn, and a dimension kept in its detail past the border: its points are held to the window', () => {
    expect(heldIn(box(0, 10, 0, 10), [5, 5])).toEqual([5, 5]);
    expect(heldIn(box(0, 10, 0, 10), [12, 5])).toEqual([10, 5]);
    expect(heldIn(box(0, 10, 0, 10), [-3, 14])).toEqual([0, 10]);

    // The fit of a 400 slab piece, standing still while the piece is dragged to 1200 long and 700 thick.
    const l = fit(sceneOf(CONNECTED), 760, 900);
    const top = l.ends[1];
    const w = top.window;
    const dragged = sceneOf({ ...CONNECTED, topLength: 1_200, topThickness: 700 });
    const dim = (id: string) => dragged.dims.find((d) => d.id === id)!;
    const kept = ['bottom', 'top'] as const;
    // The slab length: from the arrival edge to the border, on its line.
    const length = dimPlace(l, dim('topLength'), kept)!;
    expect(length.tile).toBe('top');
    expect(length.frame).toBe(top.frame);
    expect(dim('topLength').b[0]).toBeGreaterThan(w.xMax);
    expect(length.dim.a).toEqual(dim('topLength').a);
    expect(length.dim.b).toEqual([w.xMax, dim('topLength').b[1]]);
    // It still reads the size, and everything of it is drawn inside the box.
    expect(length.dim.value).toBe(1_200);
    const g = dimDraw(length.frame, length.dim);
    for (const p of [g.a, g.b, g.la, g.lb, g.label]) {
      expect(p[0]).toBeGreaterThanOrEqual(top.box.x - 1e-9);
      expect(p[0]).toBeLessThanOrEqual(right(top.box) + 1e-9);
      expect(p[1]).toBeGreaterThanOrEqual(top.box.y - 1e-9);
      expect(p[1]).toBeLessThanOrEqual(foot(top.box) + 1e-9);
    }
    // The thickness: its underside is under the window, so its line ends on the lower border.
    const thick = dimPlace(l, dim('topThickness'), kept)!;
    expect(dim('topThickness').a[1]).toBeLessThan(w.zMin);
    expect(thick.dim.a).toEqual([dim('topThickness').a[0], w.zMin]);
    expect(thick.dim.b).toEqual(dim('topThickness').b);
    // What is not kept in a detail is not touched.
    expect(dimPlace(l, dim('topLength'), ['bottom'])!.dim).toBe(dim('topLength'));
  });

  it('the slab thickness is written away from the end face: its value is clear of the three grips in the Top detail', () => {
    for (const site of [SITE, STOREY])
      for (const extra of [false, true]) {
        const scene = sceneOf(CONNECTED, site);
        const l = fit(scene, 760, 900, extra ? ghostWindowOf(scene.bounds) : null);
        const top = l.ends[1];
        const d = scene.dims.find((x) => x.id === 'topThickness')!;
        const g = dimDraw(top.frame, d);
        // To the left of its line, read towards it; "200" at 11 px is about 19 px wide, and 3 more for its halo.
        expect(g.anchor).toBe('end');
        expect(g.baseline).toBe('central');
        const text = { x0: g.label[0] - 22, x1: g.label[0] + 1.5, y0: g.label[1] - 7.5, y1: g.label[1] + 7.5 };
        const end = toPx(top.frame, scene.handles.find((h) => h.id === 'topLength')!.at);
        expect(text.x1).toBeLessThan(g.a[0]);
        expect(g.a[0]).toBeLessThan(end[0]);
        // No grip's target (9 px around its mark) reaches the text.
        for (const id of ['topLength', 'topThickness', 'topDrop']) {
          const at = toPx(top.frame, scene.handles.find((h) => h.id === id)!.at);
          const dx = Math.max(text.x0 - at[0], 0, at[0] - text.x1);
          const dy = Math.max(text.y0 - at[1], 0, at[1] - text.y1);
          expect(Math.hypot(dx, dy), `${id} ${site.storeyRise} ${extra}`).toBeGreaterThan(9);
        }
      }
  });
});

describe('stair editor end details: each one judged on its own', () => {
  const zoom = (l: StairEditorLayout): number[] => l.ends.map((t) => t.frame.k / l.section.k);
  const ids = (l: StairEditorLayout): string => l.ends.map((t) => t.id).join();

  it('a wide tile fitted by height (1280 x 720) has both, with or without a ghost', () => {
    const flights: Partial<BasicStairParams>[] = [{}, { topType: 'slab' }, { bottomType: 'recess' }, CONNECTED];
    for (const site of [SITE, STOREY])
      for (const over of flights)
        for (const ghost of [false, true]) {
          const scene = sceneOf(over, site);
          const extra = ghost ? ghostWindowOf(scene.bounds) : null;
          const l = fit(scene, 1_280, 720, extra);
          const name = `${JSON.stringify(over)} ${site.storeyRise} ${ghost}`;
          expect(ids(l), name).toBe('bottom,top');
          // The tile has no free height: plan and section gave way, and each detail is near twice the section beside it.
          const k0 = fit(plainOf(scene), 1_280, 720, extra).section.k;
          expect(l.section.k / k0, name).toBeGreaterThanOrEqual(END_SHRINK_MIN - 1e-9);
          expect(l.section.k, name).toBeLessThan(k0);
          for (const z of zoom(l)) expect(z, name).toBeGreaterThan(1.85);
          // The 400 x 200 slab piece: about 63 x 32 px without the details, 88 x 44 px in its own.
          expect(400 * l.ends[1].frame.k, name).toBeGreaterThan(85);
        }
  });

  it('a thicker slab piece keeps both details; a very thick one costs the Top detail only', () => {
    let last = Infinity;
    for (let topThickness = 200; topThickness <= 700; topThickness += 50) {
      const scene = sceneOf({ topType: 'slab', topThickness }, STOREY);
      const l = fit(scene, 1_280, 720, ghostWindowOf(scene.bounds));
      expect(ids(l), `${topThickness}`).toBe('bottom,top');
      // The Bottom detail does not change with the top of the flight.
      expect(l.ends[0].frame.k).toBeCloseTo(0.2592, 4);
      // The Top detail follows the piece: smaller as its window grows, never larger.
      expect(l.ends[1].frame.k).toBeLessThanOrEqual(last + 1e-12);
      last = l.ends[1].frame.k;
      expect(zoom(l)[1], `${topThickness}`).toBeGreaterThanOrEqual(END_ZOOM_MIN);
    }
    // From two details never to none, however thick: here the row is too low for a useful Top detail.
    for (const topThickness of [800, 1_000, 1_500, 2_500]) {
      const scene = sceneOf({ topType: 'slab', topThickness }, STOREY);
      for (const [w, h] of [[1_280, 720], [1_000, 800], [760, 900], [640, 712]] as const) {
        const l = fit(scene, w, h, ghostWindowOf(scene.bounds));
        expect(l.ends.length, `${topThickness} ${w}x${h}`).toBeGreaterThanOrEqual(1);
      }
    }
    const thick = sceneOf({ topType: 'slab', topThickness: 1_500 }, STOREY);
    const l = fit(thick, 1_280, 720, ghostWindowOf(thick.bounds));
    expect(ids(l)).toBe('bottom');
    // Alone it stands in the middle of the band, showing 600 around its window and no more.
    const t = l.ends[0];
    expect(t.box.x + t.box.w / 2).toBeCloseTo(640, 6);
    expect(t.window.xMin).toBeCloseTo(thick.ends!.bottom.xMin - END_REACH, 6);
    expect(t.window.xMax).toBeCloseTo(thick.ends!.bottom.xMax + END_REACH, 6);
    // Its sizes: the Top end has no detail, so all three of its dimensions are in the section.
    expect(endsInDetail(l, thick)).toEqual(['bottom']);
    for (const d of thick.dims.filter((x) => x.end === 'top')) expect(dimPlace(l, d, endsInDetail(l, thick))!.frame).toBe(l.section);
  });

  it('details that fit in the free height but come out small give way to larger ones', () => {
    // 1000 x 1000 with a ghost: the free height gives rows of 160 px and a Top detail 1.4 times the section.
    const scene = sceneOf({ topType: 'slab' }, STOREY);
    const extra = ghostWindowOf(scene.bounds);
    const l = fit(scene, 1_000, 1_000, extra);
    const k0 = fit(plainOf(scene), 1_000, 1_000, extra).section.k;
    expect(ids(l)).toBe('bottom,top');
    // Plan and section give up about a tenth, and the details are the ones the stair has without a ghost.
    expect(l.section.k).toBeLessThan(k0);
    expect(l.section.k / k0).toBeGreaterThan(0.85);
    expect(l.ends[0].box.h).toBeCloseTo(240, 6);
    const bare = fit(scene, 1_000, 1_000);
    expect(l.ends.map((t) => t.frame.k)).toEqual(bare.ends.map((t) => t.frame.k));
    for (const z of zoom(l)) expect(z).toBeGreaterThan(2.5);
    // Details already at 1.8 times the section in the free height stay as they are.
    const tall = fit(scene, 760, 900, ghostWindowOf(scene.bounds));
    expect(tall.section.k).toBe(fit(plainOf(scene), 760, 900, ghostWindowOf(scene.bounds)).section.k);
    for (const z of zoom(tall)) expect(z).toBeGreaterThanOrEqual(END_ZOOM_GOOD);
  });

  it('a slab piece of 2000 x 400 has its Top detail with all three handles and sizes, well inside the box', () => {
    for (const [w, h] of [[640, 712], [760, 900], [396, 712], [1_280, 720]] as const)
      for (const site of [SITE, STOREY])
        for (const ghost of [false, true]) {
          const scene = sceneOf({ topType: 'slab', topLength: 2_000, topThickness: 400 }, site);
          const l = fit(scene, w, h, ghost ? ghostWindowOf(scene.bounds) : null);
          const name = `${w}x${h} ${site.storeyRise} ${ghost}`;
          expect(ids(l), name).toBe('bottom,top');
          const top = l.ends[1];
          expect(endsInDetail(l, scene), name).toEqual(['bottom', 'top']);
          for (const d of scene.dims.filter((x) => x.end === 'top')) expect(dimPlace(l, d, ['bottom', 'top'])!.tile, name).toBe('top');
          // Each grip of the piece stands clear of the border: the slab's end face has 250 mm and the inset past it.
          for (const hd of scene.handles.filter((x) => x.end === 'top')) {
            const [x, y] = toPx(top.frame, hd.at);
            expect(Math.min(x - top.box.x, right(top.box) - x, y - top.box.y, foot(top.box) - y), `${name} ${hd.id}`).toBeGreaterThan(20);
          }
        }
  });

  it('a slab piece of metres: Bottom and Top each take a row; where that has no room, Top is left out and its sizes stay in the section', () => {
    const scene = sceneOf({ ...CONNECTED, topLength: 3_000 });
    // 760 x 900: half the band would draw the Top detail hardly larger than the section.
    const l = fit(scene, 760, 900, ghostWindowOf(scene.bounds));
    expect(ids(l)).toBe('bottom,top');
    const [bottom, top] = l.ends;
    expect(top.box.y).toBeCloseTo(foot(bottom.box) + 6, 6);
    expect(top.box.x).toBe(8);
    expect(right(top.box)).toBeCloseTo(760 - 8, 6);
    expect(foot(top.box)).toBeLessThanOrEqual(900 - 8 + 1e-9);
    for (const z of zoom(l)) expect(z).toBeGreaterThan(2);
    expect(endsInDetail(l, scene)).toEqual(['bottom', 'top']);
    // The step detail keeps its corner.
    expect(l.detail!.caption).toBe(false);

    // Half a screen: no height for two rows, and no useful Top detail in half the band or in all of it.
    const n = fit(scene, 396, 712, ghostWindowOf(scene.bounds));
    expect(ids(n)).toBe('bottom');
    expect(endsInDetail(n, scene)).toEqual(['bottom']);
    for (const d of scene.dims.filter((x) => x.end === 'top')) expect(dimPlace(n, d, ['bottom'])).toEqual({ frame: n.section, tile: null, dim: d });
    expect(detailFor(n, 'top', endsInDetail(n, scene))).toBeNull();
    expect(dimPlace(n, scene.dims.find((d) => d.id === 'bottomDrop')!, ['bottom'])!.tile).toBe('bottom');
  });

  it('a tile too narrow for two cells: the details stack, or the one with more handles shows alone', () => {
    // 300 px: two cells would be 139 px each.
    const scene = sceneOf(CONNECTED);
    const tall = fit(scene, 300, 900);
    expect(ids(tall)).toBe('bottom,top');
    expect(tall.ends[1].box.y).toBeGreaterThan(foot(tall.ends[0].box));
    for (const t of tall.ends) expect(t.box.w).toBeCloseTo(300 - 16, 6);
    // Less height: one row. The slab piece has three handles, the set-down one.
    const short = fit(scene, 300, 560);
    expect(ids(short)).toBe('top');
    expect(ids(fit(sceneOf({ bottomType: 'recess' }), 300, 560))).toBe('bottom');
    // A tie (the default types have no handles): the foot.
    expect(ids(fit(sceneOf(), 300, 560))).toBe('bottom');
  });

  it('the ghost is cut as far as any detail may show: the section window, and 600 around each end window', () => {
    const scene = sceneOf({ ...CONNECTED, bottomDrop: 80, topLength: 700 }, STOREY);
    const e = scene.ends!;
    const win = ghostWindowOf(scene.bounds);
    const reach = ghostReachOf(scene);
    expect(reach.xMin).toBeCloseTo(e.bottom.xMin - 600, 9);
    expect(reach.xMax).toBeCloseTo(e.top.xMax + 600, 9);
    expect(reach.zMin).toBeCloseTo(e.bottom.zMin - 600, 9);
    expect(reach.zMax).toBeCloseTo(e.top.zMax + 600, 9);
    expect(boxMeet(reach, win)).toEqual(win);
    // Without end windows it is the section's window.
    const off = sceneOf({ concreteOn: false });
    expect(ghostReachOf(off)).toEqual(ghostWindowOf(off.bounds));
    // A detail in a wide cell shows more than the section's ghost window holds, and never more than the reach.
    const l = fit(scene, 1_300, 900, win);
    const [bottom, top] = l.ends;
    expect(bottom.window.xMin).toBeLessThan(win.xMin);
    expect(top.window.zMax).toBeGreaterThan(win.zMax);
    for (const t of l.ends) expect(holds(reach, t.window)).toBe(true);
  });
});
