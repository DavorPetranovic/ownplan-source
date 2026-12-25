/**
 * Snap of a stair editor handle to the ghost context: a 1-D snap along the
 * handle's travel line. Candidates are crossings of that line with ghost
 * segments ("edge") and ghost vertices projected onto it ("vertex"); points
 * outside the ghost window never count.
 */
import { describe, expect, it } from 'vitest';
import { type Vec2 } from '../src/core/geometry/vec2';
import { type StairGhost, type StairGhostBox } from '../src/core/view/stairContext';
import { STAIR_SNAP_VERTEX_REACH, snapStairHandle } from '../src/core/view/stairGhostSnap';

/** The window of a default flight (run 4000, rise 3040). */
const WINDOW: StairGhostBox = { xMin: -800, xMax: 4_750, zMin: -450, zMax: 3_190 };

const ghostOf = (loops: Vec2[][], chains: Vec2[][] = [], window = WINDOW): StairGhost => ({
  solids: [{ id: 'slab', loops, chains }],
  window,
});

const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];

const DOWN: Vec2 = [0, -1];
const ALONG: Vec2 = [1, 0];

describe('snapStairHandle', () => {
  it('a horizontal edge snaps a [0,-1] handle through a crossing, both edge ends outside the window', () => {
    // An arrival slab running through the whole window: no vertex inside it.
    const ghost = ghostOf([rect(-5_000, 2_840, 9_000, 3_040)]);
    const hit = snapStairHandle([4_200, 2_700], DOWN, -135, ghost, 10);
    expect(hit).toEqual({ travel: -140, kind: 'edge', point: [4_200, 2_840] });
    // The handle lands on the edge: at + travel * dir.
    expect(2_700 + hit!.travel * DOWN[1]).toBe(2_840);
    // The other face of the slab, from its side.
    expect(snapStairHandle([4_200, 2_700], DOWN, -338, ghost, 10)).toEqual({
      travel: -340,
      kind: 'edge',
      point: [4_200, 3_040],
    });
  });

  it('a vertical edge off the travel line snaps a [1,0] handle through its vertex', () => {
    // The stairwell edge of a slab above the handle: the travel line z = 2500 does not cross it.
    const ghost = ghostOf([rect(4_600, 2_840, 9_000, 3_040)]);
    const hit = snapStairHandle([4_390, 2_500], ALONG, 205, ghost, 10);
    // Two vertices share x = 4600: the one nearer to the travel line is the target.
    expect(hit).toEqual({ travel: 210, kind: 'vertex', point: [4_600, 2_840] });
  });

  it('a vertex farther than the reach from the travel line is no target', () => {
    const ghost = ghostOf([rect(4_600, 2_840, 9_000, 3_040)]);
    expect(STAIR_SNAP_VERTEX_REACH).toBe(1_500);
    expect(snapStairHandle([4_390, 2_840 - 1_500], ALONG, 205, ghost, 10)?.kind).toBe('vertex');
    expect(snapStairHandle([4_390, 2_840 - 1_501], ALONG, 205, ghost, 10)).toBeNull();
  });

  it('the nearest candidate wins', () => {
    // Slab top at 3040, soffit at 2840, and a beam soffit at 2810.
    const ghost: StairGhost = {
      solids: [
        { id: 'slab', loops: [rect(-5_000, 2_840, 9_000, 3_040)], chains: [] },
        { id: 'beam', loops: [rect(4_000, 2_810, 4_400, 2_840)], chains: [] },
      ],
      window: WINDOW,
    };
    const travelAt = (raw: number): number | undefined => snapStairHandle([4_200, 2_700], DOWN, raw, ghost, 40)?.travel;
    expect(travelAt(-120)).toBe(-110); // 10 from the beam soffit, 20 from the slab soffit
    expect(travelAt(-130)).toBe(-140); // 20 from the beam soffit, 10 from the slab soffit
    expect(travelAt(-320)).toBe(-340);
  });

  it('an edge beats a vertex on a tie, whatever the order of the solids', () => {
    const edge = { id: 'slab', loops: [rect(-5_000, 2_840, 9_000, 3_040)], chains: [] };
    // A vertex at the same level, beside the travel line; its own edges do not cross the line.
    const vertex = { id: 'wall', loops: [rect(4_500, 2_840, 4_700, 5_000)], chains: [] };
    for (const solids of [[edge, vertex], [vertex, edge]]) {
      const hit = snapStairHandle([4_200, 2_700], DOWN, -138, { solids, window: WINDOW }, 10);
      expect(hit).toEqual({ travel: -140, kind: 'edge', point: [4_200, 2_840] });
    }
    // Alone, the vertex is the target.
    expect(snapStairHandle([4_200, 2_700], DOWN, -138, { solids: [vertex], window: WINDOW }, 10)).toEqual({
      travel: -140,
      kind: 'vertex',
      point: [4_500, 2_840],
    });
  });

  it('the closing edge of a loop counts; a chain has none', () => {
    // Listed so that the soffit (z = 2840) is the closing edge.
    const pts: Vec2[] = [[4_000, 2_840], [4_000, 3_040], [4_400, 3_040], [4_400, 2_840]];
    expect(snapStairHandle([4_200, 2_700], DOWN, -138, ghostOf([pts]), 10)).toMatchObject({ travel: -140, kind: 'edge' });
    // The same points as an open chain: only its end vertices are at that level.
    expect(snapStairHandle([4_200, 2_700], DOWN, -138, ghostOf([], [pts]), 10)).toMatchObject({
      travel: -140,
      kind: 'vertex',
    });
    // A chain edge crossing the travel line snaps as an edge (terrain under the foot).
    const ground: Vec2[] = [[-5_000, -100], [9_000, -100]];
    expect(snapStairHandle([120, 0], DOWN, 95, ghostOf([], [ground]), 10)).toEqual({
      travel: 100,
      kind: 'edge',
      point: [120, -100],
    });
  });

  it('a sloped edge snaps where the travel line meets it', () => {
    // Soffit of another flight: z = 1000 + x / 2.
    const ghost = ghostOf([[[0, 1_000], [4_000, 3_000], [4_000, 3_100], [0, 1_100]]]);
    const hit = snapStairHandle([2_000, 1_500], [0, 1], 495, ghost, 10);
    expect(hit!.kind).toBe('edge');
    expect(hit!.travel).toBeCloseTo(500, 9);
    expect(hit!.point[0]).toBeCloseTo(2_000, 9);
    expect(hit!.point[1]).toBeCloseTo(2_000, 9);
  });

  it('an edge parallel to the travel line gives its ends as vertices only', () => {
    // An open face on the travel line itself.
    const ghost = ghostOf([], [[[4_200, 1_000], [4_200, 2_000]]]);
    const hit = snapStairHandle([4_200, 2_700], DOWN, 695, ghost, 10);
    expect(hit).toEqual({ travel: 700, kind: 'vertex', point: [4_200, 2_000] });
    // A loop corner on the travel line is the end of a crossing edge too: an edge target.
    const corner = ghostOf([rect(4_200, 1_000, 4_400, 2_000)]);
    expect(snapStairHandle([4_200, 2_700], DOWN, 695, corner, 10)).toEqual({
      travel: 700,
      kind: 'edge',
      point: [4_200, 2_000],
    });
  });

  it('a target behind the handle is not taken while the handle is pulled the other way', () => {
    // A set-down 20 deep under a slab top: the edge is 20 mm above the handle (travel -20).
    const ghost = ghostOf([rect(-5_000, -200, 9_000, 0)]);
    const at: Vec2 = [600, -20];
    // Pulled down by 3 mm: the slab top is inside the reach, but on the other side.
    expect(snapStairHandle(at, DOWN, 3, ghost, 30)).toBeNull();
    // Pulled up towards it: caught.
    expect(snapStairHandle(at, DOWN, -3, ghost, 30)).toEqual({ travel: -20, kind: 'edge', point: [600, 0] });
    // No travel yet: either side counts.
    expect(snapStairHandle(at, DOWN, 0, ghost, 30)?.travel).toBe(-20);
    // A handle standing on its target stays caught whichever way it is nudged.
    expect(snapStairHandle([600, 0], DOWN, 3, ghost, 30)?.travel).toBeCloseTo(0, 12);
    expect(snapStairHandle([600, 0], DOWN, -3, ghost, 30)?.travel).toBeCloseTo(0, 12);
  });

  it('outside the tolerance: null', () => {
    const ghost = ghostOf([rect(-5_000, 2_840, 9_000, 3_040)]);
    expect(snapStairHandle([4_200, 2_700], DOWN, -129, ghost, 10)).toBeNull();
    expect(snapStairHandle([4_200, 2_700], DOWN, -130, ghost, 10)?.travel).toBe(-140);
    expect(snapStairHandle([4_200, 2_700], DOWN, -151, ghost, 10)).toBeNull();
  });

  it('outside the window: null', () => {
    // A crossing above the window, and vertices beside it.
    const high = ghostOf([rect(-5_000, 3_300, 9_000, 3_500)]);
    expect(snapStairHandle([4_200, 3_000], DOWN, -298, high, 10)).toBeNull();
    const beside = ghostOf([rect(4_800, 2_840, 9_000, 3_040)]);
    expect(snapStairHandle([4_390, 2_900], ALONG, 408, beside, 10)).toBeNull();
    // The same targets inside a wider window do snap.
    const wide: StairGhostBox = { xMin: -800, xMax: 5_000, zMin: -450, zMax: 3_600 };
    expect(snapStairHandle([4_200, 3_000], DOWN, -298, { ...high, window: wide }, 10)?.travel).toBe(-300);
    expect(snapStairHandle([4_390, 2_900], ALONG, 408, { ...beside, window: wide }, 10)?.travel).toBe(410);
  });

  it('tolerance 0 (snap off) or below: null, even on a target', () => {
    const ghost = ghostOf([rect(-5_000, 2_840, 9_000, 3_040)]);
    expect(snapStairHandle([4_200, 2_700], DOWN, -140, ghost, 0)).toBeNull();
    expect(snapStairHandle([4_200, 2_700], DOWN, -140, ghost, -5)).toBeNull();
    expect(snapStairHandle([4_200, 2_700], DOWN, -140, ghost, Number.NaN)).toBeNull();
    expect(snapStairHandle([4_200, 2_700], DOWN, -140, ghost, 0.5)?.travel).toBe(-140);
  });

  it('an empty ghost gives null and the inputs are not changed', () => {
    expect(snapStairHandle([0, 0], DOWN, 0, { solids: [], window: WINDOW }, 10)).toBeNull();
    const ghost = ghostOf([rect(-5_000, 2_840, 9_000, 3_040)]);
    const before = structuredClone(ghost);
    const at: Vec2 = [4_200, 2_700];
    snapStairHandle(at, DOWN, -135, ghost, 10);
    expect(ghost).toEqual(before);
    expect(at).toEqual([4_200, 2_700]);
    expect(DOWN).toEqual([0, -1]);
  });
});
