/**
 * Wall baseline-run editing: the `pushPullWallSegment` core op (translate one run
 * perpendicular, neighbours stretch) and the `wallSegment` pick candidate (the
 * run owning the cursor's slice of the band, a Tab drill-down under the whole
 * wall — which stays the no-Tab default).
 */
import { describe, it, expect } from 'vitest';
import { emptyModel, createWall, pushPullWallSegment, wallOutline, pickCandidatesAt } from '../src/core/index';

describe('pushPullWallSegment', () => {
  it('translates the run along its left normal; the run keeps its length', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [1000, 0]], 'W', { thickness: 200 });
    pushPullWallSegment(m, id, 0, 100); // +x run, left normal = +y
    expect(m.walls[id].baseline[0]).toEqual([0, 100]);
    expect(m.walls[id].baseline[1]).toEqual([1000, 100]);
    // The band re-derives off the moved baseline.
    expect(wallOutline(m, m.walls[id]).length).toBe(4);
  });

  it('moving a run drags only its two end vertices; the neighbour run stretches', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [1000, 0], [1000, 1000]], 'W', { thickness: 200 });
    pushPullWallSegment(m, id, 0, 100); // push run 0 (A→B) outward
    expect(m.walls[id].baseline[0]).toEqual([0, 100]); // A moved
    expect(m.walls[id].baseline[1]).toEqual([1000, 100]); // B moved
    expect(m.walls[id].baseline[2]).toEqual([1000, 1000]); // C fixed → run 1 stretches
  });

  it('a non-perpendicular neighbour keeps its direction; the shared end slides along it', () => {
    const m = emptyModel();
    // Run 0 climbs at 45° to (1000,1000); run 1 is horizontal to (2000,1000).
    const id = createWall(m, [[0, 0], [1000, 1000], [2000, 1000]], 'W', { thickness: 200 });
    pushPullWallSegment(m, id, 1, 100); // offset the horizontal run up by 100
    // The shared vertex slides UP THE 45° line (x grows with y), not straight up.
    expect(m.walls[id].baseline[1]).toEqual([1100, 1100]);
    // Run 0 still points at 45° (only longer), and the free end offsets perpendicular.
    const [s, mid] = m.walls[id].baseline;
    expect((mid[1] - s[1]) / (mid[0] - s[0])).toBeCloseTo(1); // slope still 1 (45°)
    expect(m.walls[id].baseline[2]).toEqual([2000, 1100]);
  });

  it('a node with a nearly in-line wall and a perpendicular one slides along the perpendicular one', () => {
    // Review finding 2026-11-13: H2 (0.1 degree off H1's line, older than P)
    // carried the node 300 m out along itself.
    const m = emptyModel();
    const h1 = createWall(m, [[0, 0], [3000, 0]], 'H1');
    const h2 = createWall(m, [[3000, 0], [6000, 5]], 'H2');
    const p = createWall(m, [[3000, 0], [3000, 3000]], 'P');
    pushPullWallSegment(m, h1, 0, 500);
    expect(m.walls[h1].baseline).toEqual([[0, 500], [3000, 500]]);
    expect(m.walls[h2].baseline[0]).toEqual([3000, 500]);
    expect(m.walls[p].baseline[0]).toEqual([3000, 500]);
  });

  it('a split wall nudged slightly off line: the node offsets straight, it does not shoot out', () => {
    const m = emptyModel();
    const a = createWall(m, [[0, 0], [3000, 0]], 'A');
    const b = createWall(m, [[3000, 0], [6000, 10]], 'B');
    pushPullWallSegment(m, a, 0, 200);
    expect(m.walls[a].baseline[1]).toEqual([3000, 200]);
    expect(m.walls[b].baseline[0]).toEqual([3000, 200]);
  });

  it('a negative distance flips the side', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [1000, 0]], 'W', { thickness: 200 });
    pushPullWallSegment(m, id, 0, -100);
    expect(m.walls[id].baseline[0]).toEqual([0, -100]);
  });

  it('a degenerate run (zero-length / missing) is a no-op', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [0, 0]], 'W', { thickness: 200 });
    pushPullWallSegment(m, id, 0, 100);
    expect(m.walls[id].baseline[0]).toEqual([0, 0]); // unchanged
    // Out-of-range segment index: nothing happens.
    const id2 = createWall(m, [[0, 0], [1000, 0]], 'W2', { thickness: 200 });
    pushPullWallSegment(m, id2, 5, 100);
    expect(m.walls[id2].baseline[1]).toEqual([1000, 0]);
  });
});

describe('wallSegment pick candidate', () => {
  it('hovering the band yields the whole wall (default) plus its run', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [1000, 0]], 'W', { thickness: 200 }); // band y∈[-100,100]
    const ranked = pickCandidatesAt(m, [500, 50], 60, null);
    // The whole wall is the resting default (index 0), pinned at dist 0 inside.
    expect(ranked[0].candidate).toEqual({ kind: 'wall', id });
    // ...and the run is reachable (a Tab drill-down).
    expect(ranked.some((r) => r.candidate.kind === 'wallSegment' && r.candidate.segIndex === 0)).toBe(true);
  });

  it('on a multi-run wall the nearest run owns the cursor slice', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [1000, 0], [1000, 1000]], 'W', { thickness: 200 });
    // Over the vertical arm → run 1 (baseline[1]→[2]) is nearest.
    const ranked = pickCandidatesAt(m, [1000, 500], 60, null);
    const seg = ranked.find((r) => r.candidate.kind === 'wallSegment');
    expect(seg?.candidate).toEqual({ kind: 'wallSegment', wallId: id, segIndex: 1 });
  });

  it('a cursor clear of the band yields no wall sub-parts', () => {
    const m = emptyModel();
    createWall(m, [[0, 0], [1000, 0]], 'W', { thickness: 200 });
    const ranked = pickCandidatesAt(m, [500, 5000], 60, null);
    expect(ranked.some((r) => r.candidate.kind === 'wallSegment')).toBe(false);
    expect(ranked.some((r) => r.candidate.kind === 'wall')).toBe(false);
  });
});
