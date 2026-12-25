// @vitest-environment jsdom
/**
 * Revolve-editor linking between two solid regions (dev-note bugs, 2026-07-12):
 *
 *  - "Edge to edge glue between two solid regions in revolve editor not linking":
 *    the glue gesture (arm a source edge → pick a partner edge on the OTHER
 *    region) must create a cross-region line glue, using the REAL store gesture
 *    (beginGlueEdge → hover candidate → commitPick).
 *  - "An edge of a solid region, when driven by a link, can't be set as base edge
 *    for another edge link": a driven edge must still be armable as a link BASE —
 *    a chain A→B→C is acyclic and resolves in topological order.
 *
 * Uses the same real-store pattern as revolveSpace.test.ts (draw through the
 * actual pipeline, drive picks through hover + commitPick).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { profileEdges } from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();

/** Draw a closed region through the real draw pipeline; returns its extrusion id. */
const drawRegion = (pts: [number, number][]): string => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  const added = Object.keys(s().model.extrusions).filter((id) => !before.has(id));
  expect(added).toHaveLength(1);
  return added[0];
};

const edgesOf = (exId: string) => profileEdges(s().model, s().model.extrusions[exId].outerProfileId);
/** Vertical edge of a region at the given x (both endpoints share that x). */
const verticalEdgeAt = (exId: string, x: number) =>
  edgesOf(exId).find((e) => e.start[0] === x && e.end[0] === x)!;

/** Arm a pick candidate under the (unused) cursor, then commit it. */
const pick = (candidate: { kind: 'edge'; id: string }) => {
  useStore.setState({ hover: { candidates: [candidate], index: 0, screen: [0, 0], listVisible: false } });
  s().commitPick(false, 0, 0);
};

describe('revolve editor: edge-to-edge glue between two solid regions', () => {
  it('the glue gesture couples an edge on one region to an edge on another', () => {
    s().addRevolveSpace();
    const exA = drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
    const exB = drawRegion([[2000, 0], [2600, 0], [2600, 800], [2000, 800]]);
    const rightA = verticalEdgeAt(exA, 1500); // A's outer edge
    const leftB = verticalEdgeAt(exB, 2000); //  B's inner edge (500 to the right)

    // Arm the glue on A's edge, then pick B's edge (the second region).
    s().beginGlueEdge(rightA.id);
    pick({ kind: 'edge', id: leftB.id });

    const glues = Object.values(s().model.glues);
    expect(glues).toHaveLength(1);
    const g = glues[0];
    expect(g.type).toBe('line');
    // The glue anchors the two edges — one on each region.
    const edgeIds = [g.a, g.b].map((a) => (a.kind === 'edge' ? a.edgeId : ''));
    expect(edgeIds).toContain(rightA.id);
    expect(edgeIds).toContain(leftB.id);
    if (g.type === 'line') expect(g.gap).toBeCloseTo(500); // 2000 − 1500
    expect(s().glueSource).toBeNull(); // gesture consumed
  });
});

describe('revolve editor: chaining a link off a driven edge', () => {
  it('an edge driven by one link can be the reference (base) of another', () => {
    s().addRevolveSpace();
    // One region with 4 edges. Link1 drives the RIGHT edge from the LEFT edge;
    // then the (now driven) right edge drives the TOP edge via link2.
    const ex = drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
    const left = verticalEdgeAt(ex, 500);
    const right = verticalEdgeAt(ex, 1500);
    const top = edgesOf(ex).find((e) => e.start[1] === 2000 && e.end[1] === 2000)!;

    // Link1: left → right (right becomes driven).
    s().createParallelLink(left.id, right.id);
    expect(Object.values(s().model.links)).toHaveLength(1);

    // Link2: arm the DRIVEN right edge as the base, pick the top edge.
    s().beginLink(right.id);
    pick({ kind: 'edge', id: top.id });

    const links = Object.values(s().model.links);
    expect(links).toHaveLength(2);
    const chained = links.find((l) => l.referenceEdgeId === right.id);
    expect(chained).toBeDefined();
    expect(chained!.dependentEdgeId).toBe(top.id);
  });
});
