/**
 * A stair hides the floor under it in plan (stairCover.ts): the lines of what
 * lies at or below its foot stop at its outline, on paper and on the canvas.
 */
import { describe, it, expect } from 'vitest';
import { LEVEL_0_ID, beamUnderStairs, createPolygonProfile, createStructuralMember, structuralPlan, type Beam, createStair, emptyModel, type MeshData, type SceneModel, type View } from '../src/core/index';
import type { Vec2 } from '../src/core/geometry/vec2';
import { edgesUnderStairs, projectionUnderStairs, stairCovers } from '../src/core/view/stairCover';
import { sheetToSvg, structuralPrint } from '../src/core/export/svg';
import { sheetsToPdf } from '../src/core/export/pdf';
import { sheetToDxf } from '../src/core/export/dxf';
import { planPrintEdges } from '../src/core/export/planPrint';
import { resolveStair } from '../src/core/stairs/resolve';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/** A low flight (two thirds of the cut height at most) standing on z = 0, its foot at the origin, climbing +x. */
const withStair = (totalRise = 600): SceneModel => {
  const m = emptyModel();
  createStair(m, { position: [0, 0], width: 1000, risers: Math.round(totalRise / 170), topLinked: false, height: totalRise, levelId: LEVEL_0_ID });
  return m;
};
const stairOf = (m: SceneModel) => Object.values(m.stairs!)[0];
const outlineBox = (m: SceneModel) => {
  const r = resolveStair(m, stairOf(m)).plan.outlines.flat();
  return [Math.min(...r.map((p) => p[0])), Math.min(...r.map((p) => p[1])), Math.max(...r.map((p) => p[0])), Math.max(...r.map((p) => p[1]))];
};
const slab = (top: number): MeshData => ({ positions: Float32Array.from([-9000, -9000, top - 50, 9000, -9000, top, 0, 9000, top]), indices: Uint32Array.from([0, 1, 2]) });
const length = (s: Float32Array): number => {
  let t = 0;
  for (let i = 0; i < s.length; i += 4) t += Math.hypot(s[i + 2] - s[i], s[i + 3] - s[i + 1]);
  return t;
};

describe('a stair over a floor', () => {
  it('cuts a joint of the floor out of its plan shape', () => {
    const m = withStair();
    const covers = stairCovers(m, LEVEL_0_ID);
    expect(covers).toHaveLength(1);
    const [x0, y0, x1, y1] = outlineBox(m);
    const my = (y0 + y1) / 2 + 7;
    const joint = Float32Array.from([x0 - 1000, my, x1 + 1000, my]);
    const out = projectionUnderStairs(joint, [slab(0)], covers);
    expect(out).toHaveLength(8);
    expect(length(out)).toBeCloseTo(2000, 0);
  });

  it('leaves alone what reaches above its foot, what is beside it, and a plan with no stair', () => {
    const m = withStair();
    const covers = stairCovers(m, LEVEL_0_ID);
    const [x0, y0, x1, y1] = outlineBox(m);
    const across = Float32Array.from([x0 - 1000, (y0 + y1) / 2 + 7, x1 + 1000, (y0 + y1) / 2 + 7]);
    const beside = Float32Array.from([x0 - 1000, y1 + 500, x1 + 1000, y1 + 500]);
    expect(projectionUnderStairs(across, [slab(400)], covers)).toBe(across);
    expect(projectionUnderStairs(beside, [slab(0)], covers)).toBe(beside);
    expect(projectionUnderStairs(across, [slab(0)], [])).toBe(across);
    expect(stairCovers(emptyModel(), LEVEL_0_ID)).toEqual([]);
  });

  it('covers the foot side only when the cut breaks the flight, and nothing when it hangs above the cut', () => {
    const m = withStair(2800);
    const [c] = stairCovers(m, LEVEL_0_ID, { cutHeight: 1200 });
    expect(c.side?.keep).toBe('inside');
    const [x0, y0, x1, y1] = outlineBox(m);
    const my = (y0 + y1) / 2 + 7;
    const left = length(projectionUnderStairs(Float32Array.from([x0, my, x1, my]), [slab(0)], [c]));
    expect(left).toBeGreaterThan((x1 - x0) * 0.3);
    expect(left).toBeLessThan((x1 - x0) * 0.8);
    stairOf(m).baseOffset = 1500;
    expect(stairCovers(m, LEVEL_0_ID, { cutHeight: 1200 })).toEqual([]);
  });

  it('stops a beam under the floor at its outline, in every format, and leaves a higher one whole', () => {
    const beam = (z: number, stair = true) => {
      const m = withStair();
      const [x0, y0, x1, y1] = outlineBox(m);
      if (!stair) m.stairs = {};
      const my = (y0 + y1) / 2 + 7;
      const id = createStructuralMember(m, { kind: 'beam', start: [x0 - 2000, my], end: [x1 + 2000, my], startZ: z, endZ: z, anchor: 8, levelId: LEVEL_0_ID });
      m.views.p = { id: 'p', name: 'P', kind: 'plan', levelId: LEVEL_0_ID, scale: 50 };
      m.sheets.s = { id: 's', name: 'S', size: 'A1', viewports: { vp: { id: 'vp', viewId: 'p', sheetRect: { x: 20, y: 20, w: 400, h: 300 } } } };
      const x = m.structuralMembers![id] as Beam;
      const cut = beamUnderStairs(m, x, structuralPlan(m, x)!, stairCovers(m, LEVEL_0_ID));
      return { m, x, cut, texts: [sheetToSvg(m, 's'), new TextDecoder('latin1').decode(sheetsToPdf(m, ['s'])), sheetToDxf(m, 's')] };
    };
    const low = beam(-20);
    expect(low.cut!.axis).toHaveLength(2);
    expect(low.cut!.axis.reduce((s, [a, b]) => s + Math.abs(b[0] - a[0]), 0)).toBeCloseTo(4000, 0);
    const high = beam(900);
    expect(high.cut).toBeNull();
    expect(structuralPrint(high.m, high.x, null, stairCovers(high.m, LEVEL_0_ID))).toEqual(structuralPrint(high.m, high.x, null));
    // The cut beam and the whole one differ in each format; a plan with no stair does not depend on the beam's height.
    low.texts.forEach((t, i) => expect(t).not.toBe(high.texts[i]));
    expect(beam(-20, false).texts[0]).toBe(beam(900, false).texts[0]);
  });

  it('honours a hidden layer', () => {
    const m = withStair();
    stairOf(m).layerId = 'x';
    expect(stairCovers(m, LEVEL_0_ID, { hidden: { x: true } })).toEqual([]);
  });

  it('reads a body placed in its own frame', () => {
    const m = withStair();
    const covers = stairCovers(m, LEVEL_0_ID);
    const [x0, y0, x1, y1] = outlineBox(m);
    const my = (y0 + y1) / 2 + 7;
    const place = { position: [5000, 300] as Vec2, rotation: Math.PI / 2, baseZ: -100 };
    // The world segment (x0 - 1000, my) to (x1 + 1000, my) in that frame.
    const local = (x: number, y: number): number[] => [y - 300, -(x - 5000)];
    const segs = Float32Array.from([...local(x0 - 1000, my), ...local(x1 + 1000, my)]);
    expect(length(projectionUnderStairs(segs, [slab(100)], covers, place))).toBeCloseTo(2000, 0);
  });

  it('cuts the outline of a slab that ends under it, in the printed plan', () => {
    const m = withStair();
    const [x0, y0, x1, y1] = outlineBox(m);
    const mx = (x0 + x1) / 2 + 3;
    const id = 'slab';
    const outerProfileId = createPolygonProfile(m, rect(x0 - 3000, y0 - 2000, mx, y1 + 2000), id);
    m.extrusions[id] = { id, name: id, type: 'extrudeRegion', outerProfileId, holeProfileIds: [], height: 100, levelId: LEVEL_0_ID };
    const view: View = { id: 'p', name: 'P', kind: 'plan', levelId: LEVEL_0_ID, scale: 50 };
    const along = (): number =>
      planPrintEdges(m, view, LEVEL_0_ID, null)
        .filter(({ edge }) => Math.abs(edge.start[0] - mx) < 1 && Math.abs(edge.end[0] - mx) < 1)
        .reduce((s, { edge }) => s + Math.abs(edge.end[1] - edge.start[1]), 0);
    m.extrusions[id].baseOffset = -100;
    expect(along()).toBeCloseTo(4000, 0);
    m.extrusions[id].baseOffset = 50; // it now stands over the stair's foot
    expect(along()).toBeCloseTo(4000 + y1 - y0, 0);
    const edges = Object.values(m.edges);
    expect(edgesUnderStairs(m, edges, stairCovers(m, LEVEL_0_ID))).toBe(edges);
  });
});
