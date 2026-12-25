// @vitest-environment jsdom
/**
 * Vertex ← edge links (v50): a driven CORNER held at a distance from a
 * reference edge. Covers the offset math, the solver (corner slides along the
 * reference normal, every coincident endpoint travels with it), the creation
 * gesture's guards (no corner-touching reference, one driver per corner),
 * variable driving through the shared linkDistance plumbing, and carry through
 * revolve placement.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  emptyModel,
  createPolygonProfile,
  offsetVertexPoint,
  signedOffset,
  resolveModel,
  linkDistance,
  type RevolveSolid,
  type SceneModel,
} from '../src/core/index';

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

describe('offsetVertexPoint', () => {
  it('moves only the normal component; the tangential coordinate is kept', () => {
    // Vertical reference at x=500; point at (1500, 700).
    const ref = { start: [500, 0] as [number, number], end: [500, 2000] as [number, number] };
    const p: [number, number] = [1500, 700];
    const out = offsetVertexPoint(ref, p, 300, p[0] > 500 ? 'right' : 'left');
    // Whichever side label the convention gives, the result is 300 from the
    // line and keeps y = 700 — check via the other side too.
    const alt = offsetVertexPoint(ref, p, 300, 'left');
    const candidates = [out, alt];
    expect(candidates.some((c) => Math.abs(Math.abs(c[0] - 500) - 300) < 1e-9)).toBe(true);
    expect(out[1]).toBeCloseTo(700, 9);
  });
});

describe('solver: vertexOffset', () => {
  /** A square with its top-right corner driven from the left edge. */
  const cornerModel = (): { m: SceneModel; e1: string; e2: string; e3: string; lk: string } => {
    const m = emptyModel();
    const pid = createPolygonProfile(
      m,
      [
        [500, 0],
        [1500, 0],
        [1500, 2000],
        [500, 2000],
      ],
      'Box',
    );
    const [, e1, e2, e3] = m.profiles[pid].edgeIds; // e1 right, e2 top, e3 left
    m.links['lk'] = {
      id: 'lk',
      type: 'vertexOffset',
      referenceEdgeId: e3,
      dependentEdgeId: e2, // corner (1500,2000) = e2.start (= e1.end)
      dependentEnd: 'start',
      distance: 700,
      side: 'left', // seeded convention: signedOffset ≥ 0 → 'left'
    };
    return { m, e1, e2, e3, lk: 'lk' };
  };

  it('slides the corner to the driven distance and drags every coincident endpoint', () => {
    const { m, e1, e2 } = cornerModel();
    // Match the seeding convention: the side the corner currently sits on.
    const ref = m.edges[m.links['lk'].referenceEdgeId];
    const signed = signedOffset({ start: ref.start, end: ref.end }, [1500, 2000]);
    (m.links['lk'] as { side: string }).side = signed >= 0 ? 'left' : 'right';

    const out = resolveModel(m);
    // Corner lands 700 from the left edge line (x = 500), height untouched.
    expect(Math.abs(out.edges[e2].start[0] - 500)).toBeCloseTo(700, 6);
    expect(out.edges[e2].start[1]).toBeCloseTo(2000, 6);
    // The coincident endpoint on the right edge moved with it — no tearing.
    expect(out.edges[e1].end).toEqual(out.edges[e2].start);
    // The rest of the square is untouched.
    expect(out.edges[e1].start).toEqual([1500, 0]);
    expect(out.edges[e2].end).toEqual([500, 2000]);
  });
});

describe('vertex link gesture (real store)', () => {
  it('creates seeded (nothing moves), refuses a corner-touching reference and a second driver', () => {
    s().addRevolveSpace(); // fresh, empty model — the default space carries sample content
    const ex = drawRegion([
      [500, 0],
      [1500, 0],
      [1500, 2000],
      [500, 2000],
    ]);
    const m = s().model;
    const edges = m.profiles[m.extrusions[ex].outerProfileId].edgeIds.map((id) => m.edges[id]);
    const left = edges.find((e) => e.start[0] === 500 && e.end[0] === 500)!;
    const right = edges.find((e) => e.start[0] === 1500 && e.end[0] === 1500)!;

    // Arm from the corner, refuse a reference that meets it.
    s().beginVertexLink([1500, 2000]);
    expect(s().vertexLinkSource).toBeTruthy();
    s().createVertexLink(right.id); // the corner's own edge
    expect(Object.keys(s().model.links)).toHaveLength(0);
    expect(s().notice).toMatch(/does not meet/i);

    // A clear reference works, seeded with the current 1000mm — nothing moves.
    s().createVertexLink(left.id);
    const link = Object.values(s().model.links)[0];
    expect(link.type).toBe('vertexOffset');
    expect(linkDistance(s().model, link)).toBe(1000);
    const corner = s().model.edges[link.dependentEdgeId];
    const p = link.type === 'vertexOffset' && link.dependentEnd === 'start' ? corner.start : corner.end;
    expect(p).toEqual([1500, 2000]);

    // One driver per corner: arming again and completing is refused.
    s().beginVertexLink([1500, 2000]);
    s().createVertexLink(left.id);
    expect(Object.keys(s().model.links)).toHaveLength(1);
    expect(s().notice).toMatch(/already driven/i);
  });

  it('a variable drives the corner through the shared linkDistance plumbing', () => {
    s().addRevolveSpace(); // fresh, empty model
    const ex = drawRegion([
      [500, 0],
      [1500, 0],
      [1500, 2000],
      [500, 2000],
    ]);
    const m = s().model;
    const edges = m.profiles[m.extrusions[ex].outerProfileId].edgeIds.map((id) => m.edges[id]);
    const left = edges.find((e) => e.start[0] === 500 && e.end[0] === 500)!;
    s().beginVertexLink([1500, 2000]);
    s().createVertexLink(left.id);
    const link = Object.values(s().model.links)[0];

    const varId = s().addVariable({ kind: 'extrusion', id: ex }, { target: 'linkDistance', linkId: link.id }, 'Reach')!;
    expect(s().model.extrusions[ex].variables![varId].value).toBe(1000); // seeded
    s().setVariableValue({ kind: 'extrusion', id: ex }, varId, 600);
    const dep = s().model.edges[link.dependentEdgeId];
    const p = link.type === 'vertexOffset' && link.dependentEnd === 'start' ? dep.start : dep.end;
    expect(Math.abs(p[0] - 500)).toBeCloseTo(600, 3);
    expect(p[1]).toBeCloseTo(2000, 3);
  });
});

describe('vertex links carry through revolve placement (v50)', () => {
  it('a placed instance keeps the driven corner, re-homed to its own edges', () => {
    s().addRevolveSpace();
    drawRegion([
      [500, 0],
      [1500, 0],
      [1500, 2000],
      [500, 2000],
    ]);
    const m = s().model;
    const ex = Object.values(m.extrusions)[0];
    const edges = m.profiles[ex.outerProfileId].edgeIds.map((id) => m.edges[id]);
    const left = edges.find((e) => e.start[0] === 500 && e.end[0] === 500)!;
    s().beginVertexLink([1500, 2000]);
    s().createVertexLink(left.id);
    const srcLink = Object.values(s().model.links)[0];
    const varId = s().addVariable({ kind: 'model' }, { target: 'linkDistance', linkId: srcLink.id }, 'Crown reach')!;

    s().placeRevolve();
    const rev = Object.values(s().model.revolves)[0] as RevolveSolid;
    const placedVar = rev.variables![varId];
    expect(placedVar).toBeTruthy();
    const b = placedVar.bindings.find((x) => x.target === 'linkDistance')!;
    const placedLink = s().model.links[b.target === 'linkDistance' ? b.linkId : ''];
    expect(placedLink.type).toBe('vertexOffset');
    expect(placedLink.distanceVariable).toEqual({ ownerId: rev.id, varId });

    // Drive this instance's corner to 800 — the placed profile follows.
    s().setVariableValue({ kind: 'revolve', id: rev.id }, varId, 800);
    const dep = s().model.edges[placedLink.dependentEdgeId];
    const p = placedLink.type === 'vertexOffset' && placedLink.dependentEnd === 'start' ? dep.start : dep.end;
    expect(Math.abs(p[0] - 500)).toBeCloseTo(800, 3);
  });
});
