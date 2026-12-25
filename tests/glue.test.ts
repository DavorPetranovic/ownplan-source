/**
 * Glue links: bidirectional, edit-time-master coupling.
 *
 * Two shapes:
 *  - line glue (edge↔edge, wall↔edge): keep parallel at a gap; move either side
 *    and the other follows, side/gap preserved even when the master moves past.
 *  - point glue (vertex↔vertex): keep a fixed offset; move either vertex and the
 *    other follows.
 * Plus the guards (no-op when nothing relevant moved; skip when both move; chains
 * propagate) and the line↔point mismatch rejection.
 */
import { describe, it, expect } from 'vitest';
import {
  type SceneModel,
  type Anchor,
  emptyModel,
  createWall,
  createOpenPathProfile,
  createGlue,
  resolveGlue,
  nearestWallSegmentIndex,
} from '../src/core/index';

/** Build a single straight edge (one-segment open path); return its edge id. */
const makeEdge = (m: SceneModel, p0: [number, number], p1: [number, number], name: string): string => {
  const pid = createOpenPathProfile(m, [p0, p1], name);
  return m.profiles[pid].edgeIds[0];
};

const edgeAnchor = (edgeId: string): Anchor => ({ kind: 'edge', edgeId });
const wallAnchor = (wallId: string, segIndex = 0): Anchor => ({ kind: 'wall', wallId, segIndex });
const vertexAnchor = (edgeId: string, field: 'start' | 'end'): Anchor => ({ kind: 'vertex', edgeId, field });

/** Apply `mutate` to a fresh copy, then resolve glue against the original. */
const simulate = (model: SceneModel, mutate: (m: SceneModel) => void): SceneModel => {
  const prev = structuredClone(model);
  const next = structuredClone(model);
  mutate(next);
  return resolveGlue(prev, next);
};

const moveEdge = (m: SceneModel, edgeId: string, dx: number, dy: number): void => {
  const e = m.edges[edgeId];
  e.start = [e.start[0] + dx, e.start[1] + dy];
  e.end = [e.end[0] + dx, e.end[1] + dy];
};
const moveWall = (m: SceneModel, wallId: string, dx: number, dy: number): void => {
  m.walls[wallId].baseline = m.walls[wallId].baseline.map(([x, y]) => [x + dx, y + dy]);
};
const moveVertexEnd = (m: SceneModel, edgeId: string, field: 'start' | 'end', dx: number, dy: number): void => {
  const e = m.edges[edgeId];
  e[field] = [e[field][0] + dx, e[field][1] + dy];
};
const edgeY = (m: SceneModel, edgeId: string): number => m.edges[edgeId].start[1];

describe('createGlue', () => {
  it('captures a line glue with the current gap + sides', () => {
    const m = emptyModel();
    const a = makeEdge(m, [0, 0], [100, 0], 'A');
    const b = makeEdge(m, [0, 30], [100, 30], 'B'); // 30 above a (a's left normal is +y)
    const id = createGlue(m, edgeAnchor(a), edgeAnchor(b));
    expect(id).not.toBeNull();
    const g = m.glues[id!];
    expect(g.type).toBe('line');
    if (g.type === 'line') {
      expect(g.gap).toBeCloseTo(30);
      expect(g.sideA).toBe('left');
      expect(g.sideB).toBe('right');
    }
  });

  it('captures a point glue with the current offset', () => {
    const m = emptyModel();
    const a = makeEdge(m, [0, 0], [100, 0], 'A');
    const b = makeEdge(m, [50, 0], [150, 0], 'B');
    const id = createGlue(m, vertexAnchor(a, 'start'), vertexAnchor(b, 'start'));
    expect(id).not.toBeNull();
    const g = m.glues[id!];
    expect(g.type).toBe('point');
    if (g.type === 'point') expect(g.offset).toEqual([50, 0]); // b.start - a.start
  });

  it('rejects a mixed line↔point glue', () => {
    const m = emptyModel();
    const a = makeEdge(m, [0, 0], [100, 0], 'A');
    const b = makeEdge(m, [0, 0], [100, 0], 'B');
    const id = createGlue(m, edgeAnchor(a), vertexAnchor(b, 'start'));
    expect(id).toBeNull();
    expect(Object.keys(m.glues)).toHaveLength(0);
  });
});

describe('line glue: edge ↔ edge', () => {
  it('moving either side drags the other (coincident, bidirectional)', () => {
    const m = emptyModel();
    const a = makeEdge(m, [0, 0], [100, 0], 'A');
    const b = makeEdge(m, [0, 0], [100, 0], 'B');
    createGlue(m, edgeAnchor(a), edgeAnchor(b));
    expect(edgeY(simulate(m, (n) => moveEdge(n, a, 0, 50)), b)).toBeCloseTo(50);
    expect(edgeY(simulate(m, (n) => moveEdge(n, b, 0, 70)), a)).toBeCloseTo(70);
  });

  it('keeps the follower on its side at the gap when the master moves past it', () => {
    const m = emptyModel();
    const a = makeEdge(m, [0, 0], [100, 0], 'A');
    const b = makeEdge(m, [0, 30], [100, 30], 'B'); // 30 above
    createGlue(m, edgeAnchor(a), edgeAnchor(b));
    expect(edgeY(simulate(m, (n) => moveEdge(n, a, 0, 50)), b)).toBeCloseTo(80); // stays 30 above
    expect(edgeY(simulate(m, (n) => moveEdge(n, b, 0, 50)), a)).toBeCloseTo(50); // stays 30 below
  });
});

describe('line glue: wall ↔ edge', () => {
  const build = () => {
    const m = emptyModel();
    const w = createWall(m, [[0, 0], [1000, 0]], 'Wall');
    const slab = makeEdge(m, [0, 0], [1000, 0], 'SlabEdge');
    createGlue(m, wallAnchor(w), edgeAnchor(slab));
    return { m, w, slab };
  };

  it('moving the wall baseline drags the slab edge', () => {
    const { m, w, slab } = build();
    expect(edgeY(simulate(m, (n) => moveWall(n, w, 0, 200)), slab)).toBeCloseTo(200);
  });

  it('moving the slab edge drives the wall baseline (write-back)', () => {
    const { m, w, slab } = build();
    const out = simulate(m, (n) => moveEdge(n, slab, 0, 150));
    expect(out.walls[w].baseline[0][1]).toBeCloseTo(150);
    expect(out.walls[w].baseline[1][1]).toBeCloseTo(150);
  });
});

describe('wall segment selection', () => {
  it('nearestWallSegmentIndex picks the baseline run closest to a reference line', () => {
    const m = emptyModel();
    // L-shaped wall: seg 0 horizontal (0,0)→(1000,0), seg 1 vertical (1000,0)→(1000,1000).
    const w = createWall(m, [[0, 0], [1000, 0], [1000, 1000]], 'L');
    expect(nearestWallSegmentIndex(m, w, { start: [200, 100], end: [800, 100] })).toBe(0);
    expect(nearestWallSegmentIndex(m, w, { start: [1100, 200], end: [1100, 800] })).toBe(1);
  });

  it('a chosen wall segment glues to an edge and drags it when the wall moves', () => {
    const m = emptyModel();
    const w = createWall(m, [[0, 0], [1000, 0], [1000, 1000]], 'L');
    const e = makeEdge(m, [0, 50], [1000, 50], 'E'); // 50 above seg 0
    createGlue(m, { kind: 'wall', wallId: w, segIndex: 0 }, edgeAnchor(e));
    const out = simulate(m, (n) => {
      n.walls[w].baseline = n.walls[w].baseline.map(([x, y]) => [x, y + 100]);
    });
    expect(edgeY(out, e)).toBeCloseTo(150); // stays 50 above the moved seg 0
  });
});

describe('point glue: wall vertex ↔ model vertex', () => {
  const build = () => {
    const m = emptyModel();
    const w = createWall(m, [[0, 0], [1000, 0]], 'Wall');
    const e = makeEdge(m, [0, 50], [200, 50], 'E'); // e.start 50 above wall node 0
    createGlue(m, { kind: 'wallVertex', wallId: w, index: 0 }, vertexAnchor(e, 'start'));
    return { m, w, e };
  };

  it('moving the wall node drags the model vertex (offset kept)', () => {
    const { m, w, e } = build();
    const out = simulate(m, (n) => {
      n.walls[w].baseline[0] = [10, -10];
    });
    expect(out.edges[e].start[0]).toBeCloseTo(10); // (10,-10) + offset (0,50)
    expect(out.edges[e].start[1]).toBeCloseTo(40);
  });

  it('moving the model vertex drags the wall node (bidirectional)', () => {
    const { m, w, e } = build();
    const out = simulate(m, (n) => {
      const ed = n.edges[e];
      ed.start = [ed.start[0] + 30, ed.start[1] + 30]; // (0,50) → (30,80)
    });
    expect(out.walls[w].baseline[0][0]).toBeCloseTo(30); // (30,80) − offset (0,50)
    expect(out.walls[w].baseline[0][1]).toBeCloseTo(30);
  });
});

describe('point glue: vertex ↔ vertex', () => {
  const build = () => {
    const m = emptyModel();
    const a = makeEdge(m, [0, 0], [100, 0], 'A');
    const b = makeEdge(m, [50, 0], [150, 0], 'B'); // b.start is 50 right of a.start
    createGlue(m, vertexAnchor(a, 'start'), vertexAnchor(b, 'start'));
    return { m, a, b };
  };

  it('moving vertex A drags vertex B, preserving the offset', () => {
    const { m, a, b } = build();
    const out = simulate(m, (n) => moveVertexEnd(n, a, 'start', 0, 30));
    expect(out.edges[b].start[0]).toBeCloseTo(50); // a.start (0,30) + offset (50,0)
    expect(out.edges[b].start[1]).toBeCloseTo(30);
  });

  it('moving vertex B drags vertex A (bidirectional)', () => {
    const { m, a, b } = build();
    const out = simulate(m, (n) => moveVertexEnd(n, b, 'start', 0, 40));
    expect(out.edges[a].start[0]).toBeCloseTo(0); // b.start (50,40) - offset (50,0)
    expect(out.edges[a].start[1]).toBeCloseTo(40);
  });
});

describe('propagation guards', () => {
  it('chains: A–B–C, moving A drags both B and C', () => {
    const m = emptyModel();
    const a = makeEdge(m, [0, 0], [100, 0], 'A');
    const b = makeEdge(m, [0, 0], [100, 0], 'B');
    const c = makeEdge(m, [0, 0], [100, 0], 'C');
    createGlue(m, edgeAnchor(a), edgeAnchor(b));
    createGlue(m, edgeAnchor(b), edgeAnchor(c));
    const out = simulate(m, (n) => moveEdge(n, a, 0, 40));
    expect(edgeY(out, b)).toBeCloseTo(40);
    expect(edgeY(out, c)).toBeCloseTo(40);
  });

  it('does nothing when neither glued side moved', () => {
    const m = emptyModel();
    const a = makeEdge(m, [0, 0], [100, 0], 'A');
    const b = makeEdge(m, [0, 30], [100, 30], 'B');
    createGlue(m, edgeAnchor(a), edgeAnchor(b));
    const out = simulate(m, () => {});
    expect(edgeY(out, a)).toBeCloseTo(0);
    expect(edgeY(out, b)).toBeCloseTo(30);
  });

  it('leaves both sides as the user set them when both move (no fighting)', () => {
    const m = emptyModel();
    const a = makeEdge(m, [0, 0], [100, 0], 'A');
    const b = makeEdge(m, [0, 0], [100, 0], 'B');
    createGlue(m, edgeAnchor(a), edgeAnchor(b));
    const out = simulate(m, (n) => {
      moveEdge(n, a, 0, 50);
      moveEdge(n, b, 0, 80);
    });
    expect(edgeY(out, a)).toBeCloseTo(50);
    expect(edgeY(out, b)).toBeCloseTo(80);
  });

  it('is a no-op for a model with no glues', () => {
    const m = emptyModel();
    const a = makeEdge(m, [0, 0], [100, 0], 'A');
    expect(edgeY(simulate(m, (n) => moveEdge(n, a, 0, 25)), a)).toBeCloseTo(25);
  });
});
