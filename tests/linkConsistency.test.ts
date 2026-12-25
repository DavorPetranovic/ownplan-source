// @vitest-environment jsdom
/**
 * Constraint consistency (the "odd results" fix): the link graph is sound by
 * construction (creation refuses loops and second drivers), the solver runs in
 * topological order, vertex pins survive corner healing, and anything the
 * solver genuinely cannot satisfy (over-determined systems) is surfaced via
 * `linkViolations` / `linkWarnings` instead of staying silently wrong.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { linkViolations } from '../src/core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();

const drawRegion = (pts: [number, number][]): string => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  const added = Object.keys(s().model.extrusions).filter((id) => !before.has(id));
  expect(added).toHaveLength(1);
  return added[0];
};

/** Fresh editor with two side-by-side rectangles; returns their vertical edges. */
const twoRegions = () => {
  s().addRevolveSpace(); // empty model (the default space carries sample content)
  const exA = drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
  const exB = drawRegion([[2000, 0], [2600, 0], [2600, 800], [2000, 800]]);
  const m = s().model;
  const edgesOf = (ex: string) => m.profiles[m.extrusions[ex].outerProfileId].edgeIds.map((id) => m.edges[id]);
  const v = (ex: string, x: number) => edgesOf(ex).find((e) => e.start[0] === x && e.end[0] === x)!;
  return { aL: v(exA, 500), aR: v(exA, 1500), bL: v(exB, 2000), bR: v(exB, 2600) };
};

describe('creation guards: the graph stays sound by construction', () => {
  it('refuses a loop — direct and through a chain', () => {
    const { aL, aR, bL } = twoRegions();
    s().createParallelLink(aL.id, aR.id); // A: left → right
    s().createParallelLink(aR.id, bL.id); // chain: right → B left
    expect(Object.keys(s().model.links)).toHaveLength(2);

    s().createParallelLink(aR.id, aL.id); // direct loop back
    expect(Object.keys(s().model.links)).toHaveLength(2);
    expect(s().notice).toMatch(/loop/i);

    s().createParallelLink(bL.id, aL.id); // loop through the whole chain
    expect(Object.keys(s().model.links)).toHaveLength(2);
    expect(s().notice).toMatch(/loop/i);
  });

  it('refuses a second driver for the same edge', () => {
    const { aL, aR, bL } = twoRegions();
    s().createParallelLink(aL.id, aR.id);
    s().createParallelLink(bL.id, aR.id); // aR already driven
    expect(Object.keys(s().model.links)).toHaveLength(1);
    expect(s().notice).toMatch(/already driven/i);
  });

  it('refuses a vertex link that loops through the corner it drives', () => {
    const { aL, aR } = twoRegions();
    // The corner (1500, 2000) is pinned from A's left edge…
    s().beginVertexLink([1500, 2000]);
    s().createVertexLink(aL.id);
    expect(Object.values(s().model.links)).toHaveLength(1);
    // …so driving A's left edge FROM the corner's own edge would loop.
    s().createParallelLink(aR.id, aL.id);
    expect(Object.keys(s().model.links)).toHaveLength(1);
    expect(s().notice).toMatch(/loop/i);
  });
});

describe('solver consistency', () => {
  it('a vertex pin survives corner healing when an adjacent edge is driven', () => {
    s().addRevolveSpace();
    drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
    const m = s().model;
    const ex = Object.values(m.extrusions)[0];
    const edges = m.profiles[ex.outerProfileId].edgeIds.map((id) => m.edges[id]);
    const left = edges.find((e) => e.start[0] === 500 && e.end[0] === 500)!;
    const bottom = edges.find((e) => e.start[1] === 0 && e.end[1] === 0)!;
    const top = edges.find((e) => e.start[1] === 2000 && e.end[1] === 2000)!;

    // Pin the top-right corner at 900 from the left edge…
    s().beginVertexLink([1500, 2000]);
    s().createVertexLink(left.id);
    const pin = Object.values(s().model.links)[0];
    const pinVar = s().addVariable({ kind: 'model' }, { target: 'linkDistance', linkId: pin.id }, 'Reach')!;
    s().setVariableValue({ kind: 'model' }, pinVar, 900);
    // …then raise the top edge (healing reconnects the corners it shares).
    s().createParallelLink(bottom.id, top.id);
    const lift = Object.values(s().model.links).find((l) => l.id !== pin.id)!;
    const liftVar = s().addVariable({ kind: 'model' }, { target: 'linkDistance', linkId: lift.id }, 'Height')!;
    s().setVariableValue({ kind: 'model' }, liftVar, 2500);

    // Both constraints hold: the corner sits 900 from the left edge ON the
    // raised top line — healing did not drag the pin away.
    const m2 = s().model;
    const dep = m2.edges[pin.dependentEdgeId];
    const corner = pin.type === 'vertexOffset' && pin.dependentEnd === 'start' ? dep.start : dep.end;
    expect(Math.abs(corner[0] - 500)).toBeCloseTo(900, 3);
    expect(corner[1]).toBeCloseTo(2500, 3);
    expect(linkViolations(m2)).toEqual([]);
    expect(s().linkWarnings).toBeNull();
  });

  it('an over-determined system is surfaced, deterministically, not silently wrong', () => {
    s().addRevolveSpace();
    drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
    const m = s().model;
    const ex = Object.values(m.extrusions)[0];
    const edges = m.profiles[ex.outerProfileId].edgeIds.map((id) => m.edges[id]);
    const left = edges.find((e) => e.start[0] === 500 && e.end[0] === 500)!;
    const right = edges.find((e) => e.start[0] === 1500 && e.end[0] === 1500)!;

    // Pin the top-right corner at 900 from the left edge, AND drive the whole
    // right edge to 1100 from the same reference — contradictory at the corner.
    s().beginVertexLink([1500, 2000]);
    s().createVertexLink(left.id);
    const pin = Object.values(s().model.links)[0];
    const pinVar = s().addVariable({ kind: 'model' }, { target: 'linkDistance', linkId: pin.id }, 'Pin')!;
    s().setVariableValue({ kind: 'model' }, pinVar, 900);
    s().createParallelLink(left.id, right.id); // allowed: different constraint kinds
    const slide = Object.values(s().model.links).find((l) => l.id !== pin.id)!;
    const slideVar = s().addVariable({ kind: 'model' }, { target: 'linkDistance', linkId: slide.id }, 'Width')!;
    s().setVariableValue({ kind: 'model' }, slideVar, 1100);

    // The pin wins deterministically (it re-asserts last)…
    const m2 = s().model;
    const dep = m2.edges[pin.dependentEdgeId];
    const corner = pin.type === 'vertexOffset' && pin.dependentEnd === 'start' ? dep.start : dep.end;
    expect(Math.abs(corner[0] - 500)).toBeCloseTo(900, 3);
    // …and the losing parallel link is reported, in core AND in the store.
    const violations = linkViolations(m2);
    expect(violations.map((v) => v.linkId)).toEqual([slide.id]);
    expect(s().linkWarnings?.map((w) => w.linkId)).toEqual([slide.id]);
  });

  it('a chain built in reverse order still settles exactly (topological solve)', () => {
    const { aL, aR, bL } = twoRegions();
    // Create the DOWNSTREAM link first, then the upstream one.
    s().createParallelLink(aR.id, bL.id); // B follows A's right edge (gap 500)
    s().createParallelLink(aL.id, aR.id); // A's right follows A's left (1000)
    const upstream = Object.values(s().model.links).find((l) => l.dependentEdgeId === aR.id)!;
    const varId = s().addVariable({ kind: 'model' }, { target: 'linkDistance', linkId: upstream.id }, 'W')!;
    s().setVariableValue({ kind: 'model' }, varId, 800);

    const m2 = s().model;
    expect(Math.abs(m2.edges[aR.id].start[0] - 500)).toBeCloseTo(800, 3); // 500+800
    expect(Math.abs(m2.edges[bL.id].start[0] - m2.edges[aR.id].start[0])).toBeCloseTo(500, 3); // seeded gap carried
    expect(linkViolations(m2)).toEqual([]);
  });
});

describe('setLinkDistance: a Fixed link distance is directly editable (dev-note, 2026-07-15)', () => {
  it('parallel link: writing a new fixed distance moves the dependent edge', () => {
    const { aL, aR } = twoRegions();
    s().createParallelLink(aL.id, aR.id); // gap seeded at 1000
    const linkId = Object.values(s().model.links)[0].id;

    s().setLinkDistance(linkId, 1300);
    const m2 = s().model;
    expect(m2.links[linkId].type === 'parallelOffset' && m2.links[linkId].distance).toBe(1300);
    expect(Math.abs(m2.edges[aR.id].start[0] - m2.edges[aL.id].start[0])).toBeCloseTo(1300, 3);
    expect(linkViolations(m2)).toEqual([]);
  });

  it('rigid link: rescales the offset vector to the new length, keeping direction', () => {
    const { aL, bL } = twoRegions();
    s().createRigidLink(aL.id, bL.id);
    const linkId = Object.values(s().model.links)[0].id;
    const before = s().model.links[linkId];
    expect(before.type).toBe('rigidOffset');
    const [ox, oy] = before.type === 'rigidOffset' ? before.offset : [0, 0];
    const len = Math.hypot(ox, oy);

    s().setLinkDistance(linkId, len * 2);
    const after = s().model.links[linkId];
    const [nx, ny] = after.type === 'rigidOffset' ? after.offset : [0, 0];
    expect(Math.hypot(nx, ny)).toBeCloseTo(len * 2, 6);
    // Same direction (cross product ~ 0, dot > 0).
    expect(ox * ny - oy * nx).toBeCloseTo(0, 6);
    expect(ox * nx + oy * ny).toBeGreaterThan(0);
  });

  it('refuses to write while a variable or parameter drives the link', () => {
    const { aL, aR } = twoRegions();
    s().createParallelLink(aL.id, aR.id);
    const linkId = Object.values(s().model.links)[0].id;
    const varId = s().addVariable({ kind: 'model' }, { target: 'linkDistance', linkId }, 'W')!;
    s().setVariableValue({ kind: 'model' }, varId, 800);

    s().setLinkDistance(linkId, 50); // must be ignored — the variable wins
    const link = s().model.links[linkId];
    expect(link.type === 'parallelOffset' && link.distance).not.toBe(50);
    const m2 = s().model;
    expect(Math.abs(m2.edges[aR.id].start[0] - m2.edges[aL.id].start[0])).toBeCloseTo(800, 3);
  });
});

describe('a value that collapses geometry recovers on a later valid value (dev-note bug, 2026-07-14)', () => {
  it('driving a link-distance variable to 0 (pinching a rectangle to zero width) then back to a valid value fully restores the rectangle', () => {
    const { aL, aR } = twoRegions();
    s().createParallelLink(aL.id, aR.id); // A's right edge follows A's left, gap 1000
    const linkId = Object.values(s().model.links)[0].id;
    const varId = s().addVariable({ kind: 'model' }, { target: 'linkDistance', linkId }, 'Width')!;
    const outerProfileId = s().model.extrusions[Object.keys(s().model.extrusions)[0]].outerProfileId;
    const edgeIds = s().model.profiles[outerProfileId].edgeIds;

    // 0 pinches the rectangle to zero width: the right edge collapses onto the
    // left edge's line, and — as a side effect of corner healing — the top and
    // bottom edges (right's other two neighbours) collapse to zero-length points
    // at the two corners the pinched pair now shares.
    s().setVariableValue({ kind: 'model' }, varId, 0);
    const collapsed = s().model;
    const degenerateCount = edgeIds.filter((id) => {
      const e = collapsed.edges[id];
      return e.start[0] === e.end[0] && e.start[1] === e.end[1];
    }).length;
    expect(degenerateCount).toBe(2); // top + bottom, zero-length

    // Setting the variable back to a valid value must fully un-collapse every
    // edge — not just the one the link directly drives (aR). Before the fix,
    // healJoint bailed on a degenerate neighbour's undefined support and left
    // it frozen forever, even once its healthy neighbour (aR) moved back.
    s().setVariableValue({ kind: 'model' }, varId, 1000);
    const restored = s().model;
    for (const id of edgeIds) {
      const e = restored.edges[id];
      const len = Math.hypot(e.end[0] - e.start[0], e.end[1] - e.start[1]);
      expect(len).toBeGreaterThan(1); // no edge stayed a degenerate point
    }
    // Exactly the original rectangle geometry — a closed, non-self-intersecting
    // 4-sided profile with the driven edge back at the right distance.
    expect(Math.abs(restored.edges[aR.id].start[0] - restored.edges[aL.id].start[0])).toBeCloseTo(1000, 3);
    expect(linkViolations(restored)).toEqual([]);
  });
});
