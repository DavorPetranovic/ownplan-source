/**
 * Selection transform engine: a rigid translate / rotate applied across a mixed
 * selection (loose edge, solid, wall, group, text) moves every member as one body.
 * Covers the round-trip invariants (translate↔inverse, 360° ≈ identity), a known
 * 90°-about-origin rotation, and text glyph-angle accumulation.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  createRevolve,
  revolveFootprint,
  makeId,
  transformSelection,
  reflectPoint,
  arrayAdditionalOps,
  cloneAndTransform,
  selectionBounds,
  selectionSegments,
  allSnapCandidates,
  isEmptySelection,
  LEVEL_0_ID,
  type SceneModel,
  type SelectionRefs,
  type Id,
} from '../src/core/index';

const EMPTY: SelectionRefs = {
  edgeIds: [],
  extrusionIds: [],
  revolveIds: [],
  wallIds: [],
  terrainIds: [],
  groupIds: [],
  annotationIds: [],
  filledRegionIds: [],
};

/** A model with one square solid (0,0)->(1000,1000), a wall, and a text note. */
const fixture = (): { m: SceneModel; refs: SelectionRefs; exId: Id; wallId: Id; textId: Id } => {
  const m = emptyModel();
  const profileId = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'P');
  const exId = makeId('extrusion');
  m.extrusions[exId] = {
    id: exId,
    name: 'S',
    type: 'extrudeRegion',
    outerProfileId: profileId,
    holeProfileIds: [],
    height: 3000,
  };
  const wallId = makeId('wall');
  m.walls[wallId] = { id: wallId, name: 'W', baseline: [[0, 0], [2000, 0]], justification: 'center' };
  const textId = makeId('text');
  m.annotations[textId] = { id: textId, kind: 'text', position: [500, 500], text: 'hi' };
  const refs: SelectionRefs = { ...EMPTY, extrusionIds: [exId], wallIds: [wallId], annotationIds: [textId] };
  return { m, refs, exId, wallId, textId };
};

const approx = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

describe('transformSelection — translate', () => {
  it('slides every member by (dx, dy)', () => {
    const { m, refs, wallId, textId } = fixture();
    transformSelection(m, refs, { kind: 'translate', dx: 100, dy: -50 });
    expect(m.walls[wallId].baseline[1]).toEqual([2100, -50]);
    expect(m.annotations[textId].kind === 'text' && m.annotations[textId].position).toEqual([600, 450]);
  });

  it('translate then inverse restores the geometry', () => {
    const { m, refs, wallId } = fixture();
    const before = JSON.stringify(m.walls[wallId].baseline);
    transformSelection(m, refs, { kind: 'translate', dx: 321, dy: 654 });
    transformSelection(m, refs, { kind: 'translate', dx: -321, dy: -654 });
    expect(JSON.stringify(m.walls[wallId].baseline)).toBe(before);
  });
});

describe('transformSelection — rotate', () => {
  it('rotates 90° CCW about the origin (a wall endpoint (2000,0) → (0,2000))', () => {
    const { m, refs, wallId } = fixture();
    transformSelection(m, refs, { kind: 'rotate', pivot: [0, 0], deg: 90 });
    const end = m.walls[wallId].baseline[1];
    expect(approx(end[0], 0)).toBe(true);
    expect(approx(end[1], 2000)).toBe(true);
  });

  it('a full 360° turn is ≈ identity', () => {
    const { m, refs } = fixture();
    const b0 = selectionBounds(m, refs)!;
    transformSelection(m, refs, { kind: 'rotate', pivot: [123, 456], deg: 360 });
    const b1 = selectionBounds(m, refs)!;
    expect(approx(b0.min[0], b1.min[0], 1e-6)).toBe(true);
    expect(approx(b0.min[1], b1.min[1], 1e-6)).toBe(true);
    expect(approx(b0.max[0], b1.max[0], 1e-6)).toBe(true);
    expect(approx(b0.max[1], b1.max[1], 1e-6)).toBe(true);
  });

  it('accumulates the text glyph angle (radians) on rotate, not on translate', () => {
    const { m, refs, textId } = fixture();
    transformSelection(m, refs, { kind: 'rotate', pivot: [0, 0], deg: 90 });
    const a = m.annotations[textId];
    expect(a.kind === 'text' && approx(a.rotation ?? 0, Math.PI / 2)).toBe(true);
    transformSelection(m, refs, { kind: 'translate', dx: 10, dy: 10 });
    const b = m.annotations[textId];
    expect(b.kind === 'text' && approx(b.rotation ?? 0, Math.PI / 2)).toBe(true); // unchanged by a move
  });
});

describe('transformSelection — groups', () => {
  it('translates a group via its transform (members untouched)', () => {
    const m = emptyModel();
    const profileId = createPolygonProfile(m, [[0, 0], [100, 0], [100, 100], [0, 100]], 'GP');
    const exId = makeId('extrusion');
    m.extrusions[exId] = {
      id: exId, name: 'GS', type: 'extrudeRegion', outerProfileId: profileId, holeProfileIds: [], height: 1000,
    };
    const gid = makeId('group');
    m.componentDefs['d1'] = { id: 'd1', name: 'G', memberIds: [exId] };
    m.groups[gid] = { id: gid, name: 'G', transform: { position: [10, 20], rotation: 0 }, defId: 'd1' };
    const refs: SelectionRefs = { ...EMPTY, groupIds: [gid] };
    transformSelection(m, refs, { kind: 'translate', dx: 5, dy: 7 });
    expect(m.groups[gid].transform.position).toEqual([15, 27]);
  });
});

describe('reflectPoint', () => {
  it('reflects across a vertical axis (x=0)', () => {
    expect(reflectPoint([300, 40], [0, 0], [0, 100])).toEqual([-300, 40]);
  });
  it('reflects across a horizontal axis (y=0)', () => {
    expect(reflectPoint([300, 40], [0, 0], [100, 0])).toEqual([300, -40]);
  });
  it('is an involution (reflecting twice restores the point)', () => {
    const a: [number, number] = [10, 20];
    const b: [number, number] = [35, -8];
    const once = reflectPoint([123, 456], a, b);
    const twice = reflectPoint(once, a, b);
    expect(approx(twice[0], 123)).toBe(true);
    expect(approx(twice[1], 456)).toBe(true);
  });
  it('returns the point unchanged for a degenerate axis', () => {
    expect(reflectPoint([5, 6], [1, 1], [1, 1])).toEqual([5, 6]);
  });
});

describe('transformSelection — mirror', () => {
  it('reflects across a vertical axis: wall end (2000,0) → (-2000,0)', () => {
    const { m, refs, wallId } = fixture();
    transformSelection(m, refs, { kind: 'mirror', a: [0, 0], b: [0, 1000] });
    const end = m.walls[wallId].baseline[1];
    expect(approx(end[0], -2000)).toBe(true);
    expect(approx(end[1], 0)).toBe(true);
  });

  it('reflects the text anchor across a horizontal axis (y=0)', () => {
    const { m, refs, textId } = fixture();
    transformSelection(m, refs, { kind: 'mirror', a: [0, 0], b: [1000, 0] });
    const a = m.annotations[textId];
    expect(a.kind === 'text' && a.position).toEqual([500, -500]);
  });

  it('swaps wall justification left↔right so the band stays on the same side', () => {
    const { m, refs, wallId } = fixture();
    m.walls[wallId].justification = 'left';
    transformSelection(m, refs, { kind: 'mirror', a: [0, 0], b: [1000, 0] });
    expect(m.walls[wallId].justification).toBe('right');
  });

  it('mirroring twice across the same axis restores the geometry (involution)', () => {
    const { m, refs, wallId } = fixture();
    const b0 = m.walls[wallId].baseline.map((p) => [...p]);
    transformSelection(m, refs, { kind: 'mirror', a: [10, 20], b: [30, -5] });
    transformSelection(m, refs, { kind: 'mirror', a: [10, 20], b: [30, -5] });
    const b1 = m.walls[wallId].baseline;
    expect(approx(b1[1][0], b0[1][0])).toBe(true);
    expect(approx(b1[1][1], b0[1][1])).toBe(true);
    expect(m.walls[wallId].justification).toBe('center'); // 'center' is unaffected
  });

  it('leaves a group instance in place (group flip is a later milestone)', () => {
    const m = emptyModel();
    const gid = makeId('group');
    m.componentDefs['d1'] = { id: 'd1', name: 'G', memberIds: [] };
    m.groups[gid] = { id: gid, name: 'G', transform: { position: [10, 20], rotation: 0 }, defId: 'd1' };
    transformSelection(m, { ...EMPTY, groupIds: [gid] }, { kind: 'mirror', a: [0, 0], b: [0, 1] });
    expect(m.groups[gid].transform.position).toEqual([10, 20]);
  });
});

describe('arrayAdditionalOps — SketchUp *n / /n', () => {
  it('*n spaces by the offset (adds k·op for k = 2…n)', () => {
    expect(arrayAdditionalOps({ kind: 'translate', dx: 1000, dy: 0 }, '*', 3)).toEqual([
      { kind: 'translate', dx: 2000, dy: 0 },
      { kind: 'translate', dx: 3000, dy: 0 },
    ]);
  });
  it('/n subdivides the offset (adds (k/n)·op for k = 1…n−1)', () => {
    expect(arrayAdditionalOps({ kind: 'translate', dx: 900, dy: 0 }, '/', 3)).toEqual([
      { kind: 'translate', dx: 300, dy: 0 },
      { kind: 'translate', dx: 600, dy: 0 },
    ]);
  });
  it('n < 2 adds nothing (the single copy already fills the array)', () => {
    expect(arrayAdditionalOps({ kind: 'translate', dx: 1000, dy: 0 }, '*', 1)).toEqual([]);
    expect(arrayAdditionalOps({ kind: 'translate', dx: 1000, dy: 0 }, '/', 0)).toEqual([]);
  });
  it('scales a rotation about the same pivot', () => {
    expect(arrayAdditionalOps({ kind: 'rotate', pivot: [0, 0], deg: 30 }, '*', 3)).toEqual([
      { kind: 'rotate', pivot: [0, 0], deg: 60 },
      { kind: 'rotate', pivot: [0, 0], deg: 90 },
    ]);
  });
});

describe('cloneAndTransform — the "+ Copy" engine', () => {
  it('leaves the original in place and adds a transformed clone', () => {
    const { m, wallId } = fixture();
    const before = JSON.stringify(m.walls[wallId].baseline);
    const wallCountBefore = Object.keys(m.walls).length;
    const pasted = cloneAndTransform(
      m,
      { ...EMPTY, wallIds: [wallId] },
      { kind: 'translate', dx: 100, dy: 0 },
      LEVEL_0_ID,
    );
    // Original untouched.
    expect(JSON.stringify(m.walls[wallId].baseline)).toBe(before);
    // A fresh wall was added, offset by (100, 0), with a new id.
    expect(Object.keys(m.walls).length).toBe(wallCountBefore + 1);
    expect(pasted.wallIds).toHaveLength(1);
    expect(pasted.wallIds[0]).not.toBe(wallId);
    expect(m.walls[pasted.wallIds[0]].baseline[1]).toEqual([2100, 0]);
  });
});

describe('selectionSegments — detailed ghost geometry', () => {
  it('returns a solid profile loop as its edge segments', () => {
    const { m, exId } = fixture();
    const segs = selectionSegments(m, { ...EMPTY, extrusionIds: [exId] });
    expect(segs.length).toBe(4); // a 4-sided square footprint
  });

  it('includes wall outline segments (not empty)', () => {
    const { m, wallId } = fixture();
    const segs = selectionSegments(m, { ...EMPTY, wallIds: [wallId] });
    expect(segs.length).toBeGreaterThan(0);
  });
});

describe('allSnapCandidates — every element is a snap target', () => {
  it('omits the selected geometry (so a move never snaps to itself) but keeps others', () => {
    const { m, exId, wallId } = fixture();
    const withWall = allSnapCandidates(m, { ...EMPTY, extrusionIds: [exId] });
    // The wall (not excluded) contributes segments; the origin is always present.
    expect(withWall.some((s) => s.start[0] === 0 && s.start[1] === 0 && s.end[0] === 0 && s.end[1] === 0)).toBe(true);
    const excludeBoth = allSnapCandidates(m, { ...EMPTY, extrusionIds: [exId], wallIds: [wallId] });
    // Excluding both leaves fewer candidates than excluding only the solid.
    expect(excludeBoth.length).toBeLessThan(withWall.length);
  });
});

describe('isEmptySelection', () => {
  it('is true only for an all-empty bundle', () => {
    expect(isEmptySelection(EMPTY)).toBe(true);
    expect(isEmptySelection({ ...EMPTY, wallIds: ['w'] })).toBe(false);
    expect(isEmptySelection({ ...EMPTY, revolveIds: ['r'] })).toBe(false);
  });
});

// A placed revolve moves/rotates by transforming its section profile edges plus
// its axis (origin as a point, direction rotated/reflected).
describe('transformSelection — revolve', () => {
  const shoelace = (ring: [number, number][] | ReturnType<typeof revolveFootprint>) => {
    let a = 0;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % ring.length];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return Math.abs(a) / 2;
  };
  const revolveModel = () => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, [[100, 100], [300, 100], [300, 300], [100, 300]], 'sec');
    const id = createRevolve(m, [{ profileId: pid }], { axisOrigin: [0, 0], axisDir: [0, 1], upright: true });
    return { m, id, pid };
  };

  it('translate shifts the axis origin and every profile edge; axisDir is unchanged', () => {
    const { m, id, pid } = revolveModel();
    const e0 = m.profiles[pid].edgeIds[0];
    const startBefore = [...m.edges[e0].start];
    transformSelection(m, { ...EMPTY, revolveIds: [id] }, { kind: 'translate', dx: 500, dy: -200 });
    expect(m.revolves[id].axisOrigin).toEqual([500, -200]);
    expect(m.edges[e0].start).toEqual([startBefore[0] + 500, startBefore[1] - 200]);
    expect(m.revolves[id].axisDir).toEqual([0, 1]);
  });

  it('rotate 90° about the origin spins axisDir and preserves the (symmetric) footprint area', () => {
    const { m, id } = revolveModel();
    const areaBefore = shoelace(revolveFootprint(m, m.revolves[id]));
    transformSelection(m, { ...EMPTY, revolveIds: [id] }, { kind: 'rotate', pivot: [0, 0], deg: 90 });
    const d = m.revolves[id].axisDir; // [0,1] rotated 90° CCW → [-1,0]
    expect(approx(d[0], -1, 1e-9) && approx(d[1], 0, 1e-9)).toBe(true);
    const areaAfter = shoelace(revolveFootprint(m, m.revolves[id]));
    expect(Math.abs(areaAfter - areaBefore)).toBeLessThan(areaBefore * 0.02);
  });

  it('mirror flips the sweep sign (handedness preserved on the reflected side)', () => {
    const { m, id } = revolveModel();
    const sweepBefore = m.revolves[id].sweepAngle;
    transformSelection(m, { ...EMPTY, revolveIds: [id] }, { kind: 'mirror', a: [0, 0], b: [0, 1000] });
    expect(m.revolves[id].sweepAngle).toBeCloseTo(-sweepBefore, 9);
  });

  it('selectionSegments outlines a selected revolve (ghost geometry)', () => {
    const { m, id } = revolveModel();
    const segs = selectionSegments(m, { ...EMPTY, revolveIds: [id] });
    expect(segs.length).toBeGreaterThan(2);
  });
});
