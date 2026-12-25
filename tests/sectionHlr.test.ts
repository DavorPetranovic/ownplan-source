/**
 * Sections stage 3 — the HLR beyond pass. `sectionBeyondHlrMeshes` feeds the
 * slab-clipped beyond bodies (section-frame h,v,w) into the SAME vendored
 * hidden-line-removal engine the plan view uses (render/projection/hlr.ts,
 * unchanged), with `w` negated so "nearer to the viewer" reads as "closer to
 * the camera" in the generator's own convention (see the doc comment on
 * `sectionBeyondHlrMeshes`). Feeding every solid's body into ONE `meshes`
 * array resolves occlusion ACROSS solids (a near wall hides a farther one),
 * not just each body's own self-occlusion — that's the actual deliverable
 * this suite proves.
 */
import { describe, it, expect } from 'vitest';
import { extrudeOutline, clipMeshToSectionSlab, sectionBeyondHlrMeshes, type SectionPlane } from '../src/core/index';
import { hlrPlanSegments } from '../src/render/projection/hlr';

describe('sectionBeyondHlrMeshes', () => {
  it('negates the depth (w) component, leaving (h, v) unchanged', () => {
    const body = { positions: new Float32Array([10, 20, 30, 40, 50, 60]), indices: new Uint32Array([0, 1, 0]) };
    const [mesh] = sectionBeyondHlrMeshes([{ solidId: 'x', body }]);
    expect([...mesh.positions]).toEqual([10, 20, -30, 40, 50, -60]);
    expect([...mesh.indices]).toEqual([0, 1, 0]);
  });

  it('returns one mesh per body, in order', () => {
    const a = { positions: new Float32Array([0, 0, 1]), indices: new Uint32Array([0, 0, 0]) };
    const b = { positions: new Float32Array([0, 0, 2]), indices: new Uint32Array([0, 0, 0]) };
    const out = sectionBeyondHlrMeshes([{ solidId: 'a', body: a }, { solidId: 'b', body: b }]);
    expect(out).toHaveLength(2);
    expect(out[0].positions[2]).toBe(-1);
    expect(out[1].positions[2]).toBe(-2);
  });
});

// A west→east section line at y=1500, viewer looking +y (side 1): plane
// h = world x, w = world y − 1500 (depth in front of the cut).
const plane: SectionPlane = { origin: [0, 1500], h: [1, 0], n: [0, 1] };

/** Total plan-frame length of segments whose (h, v) midpoint lies in a box. */
const lengthInWindow = (segs: Float32Array, hMin: number, hMax: number, vMin: number, vMax: number): number => {
  let len = 0;
  for (let i = 0; i < segs.length; i += 4) {
    const midH = (segs[i] + segs[i + 2]) / 2;
    const midV = (segs[i + 1] + segs[i + 3]) / 2;
    if (midH < hMin || midH > hMax || midV < vMin || midV > vMax) continue;
    len += Math.hypot(segs[i + 2] - segs[i], segs[i + 3] - segs[i + 1]);
  }
  return len;
};

describe('section beyond pass — cross-solid hidden-line removal', () => {
  it('a near wall hides a farther wall standing directly behind it', () => {
    // Near wall: BIG, close to the cut (w 100..200) — h 0..4000, v −500..3500.
    const nearMesh = extrudeOutline([[0, 1600], [4000, 1600], [4000, 1700], [0, 1700]], [], -500, 4000)!;
    // Far wall: SMALLER, far back (w 2500..2600) — h 1000..3000, v 0..3000,
    // entirely inside the near wall's h/v footprint (a flat face has no
    // interior edges, so "alone" the far wall's own rim is what shows).
    const farMesh = extrudeOutline([[1000, 4000], [3000, 4000], [3000, 4100], [1000, 4100]], [], 0, 3000)!;

    const nearBody = clipMeshToSectionSlab(nearMesh, plane)!;
    const farBody = clipMeshToSectionSlab(farMesh, plane)!;
    expect(nearBody).not.toBeNull();
    expect(farBody).not.toBeNull();

    // Alone, the far wall's rim (its own h 1000/3000, v 0/3000 boundary) is
    // fully visible — plenty of edge length in its own bounding box.
    const farAlone = hlrPlanSegments(sectionBeyondHlrMeshes([{ solidId: 'far', body: farBody }]));
    expect(lengthInWindow(farAlone, 900, 3100, -100, 3100)).toBeGreaterThan(1000);

    // Combined: the far wall's ENTIRE footprint sits inside the near wall's
    // larger, nearer, opaque front face — every one of the far wall's rim
    // edges must vanish. The check window is the far wall's own bounding
    // box, which is strictly inside the near wall's (h 0..4000, v
    // −500..3500), so nothing of the near wall's OWN rim falls in it either
    // — any edge found here can only be the (now occluded) far wall.
    const combined = hlrPlanSegments(
      sectionBeyondHlrMeshes([
        { solidId: 'near', body: nearBody },
        { solidId: 'far', body: farBody },
      ]),
    );
    expect(lengthInWindow(combined, 900, 3100, -100, 3100)).toBeLessThan(1);
    // The near wall's own rim (outside the far wall's box) still draws —
    // nothing occludes IT.
    expect(lengthInWindow(combined, -100, 100, -600, 3600)).toBeGreaterThan(1000);
  });

  it('two side-by-side walls with no shared h-range both stay fully visible', () => {
    const leftMesh = extrudeOutline([[0, 1600], [1000, 1600], [1000, 1700], [0, 1700]], [], 0, 2000)!;
    const rightMesh = extrudeOutline([[2000, 1600], [3000, 1600], [3000, 1700], [2000, 1700]], [], 0, 2000)!;
    const leftBody = clipMeshToSectionSlab(leftMesh, plane)!;
    const rightBody = clipMeshToSectionSlab(rightMesh, plane)!;

    const combined = hlrPlanSegments(
      sectionBeyondHlrMeshes([
        { solidId: 'left', body: leftBody },
        { solidId: 'right', body: rightBody },
      ]),
    );
    // Both silhouettes are present — disjoint h-ranges can't occlude each other.
    expect(lengthInWindow(combined, -50, 1050, -50, 2050)).toBeGreaterThan(500);
    expect(lengthInWindow(combined, 1950, 3050, -50, 2050)).toBeGreaterThan(500);
  });
});
