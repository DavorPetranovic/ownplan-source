// @vitest-environment jsdom
/**
 * Constructive fillet links (v52): a live rounded corner whose radius is
 * drivable (variable > parameter > fixed) and which re-derives *tangent* as the
 * radius or the neighbour walls change — the tangent points slide along the
 * walls (unlike an arcRadius-driven arc, which holds its chord and only
 * re-bulges). Covers the geometry helper, the solver pass, persistence, and
 * carry-through revolve placement so each placed instance owns its corner radius.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  emptyModel,
  createPolygonProfile,
  filletProfileVertex,
  refilletArc,
  resolveModel,
  arcRadius,
  isArc,
  serializeModel,
  deserializeModel,
  profileEdges,
  type FilletLink,
  type RevolveSolid,
  type SceneModel,
} from '../src/core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const dist = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const chordOf = (m: SceneModel, arcId: string) => {
  const e = m.edges[arcId];
  return dist(e.start, e.end);
};

/**
 * A unit CCW square [0,0]→[1000,0]→[1000,1000]→[0,1000] with its TOP-RIGHT
 * corner (1000,1000) filleted at `radius`, plus the constructive fillet link.
 * Returns the ids the tests assert on.
 */
const filletedSquare = (radius: number) => {
  const m = emptyModel();
  const pid = createPolygonProfile(
    m,
    [[0, 0], [1000, 0], [1000, 1000], [0, 1000]],
    'Square',
  );
  const r = filletProfileVertex(m, pid, [1000, 1000], radius);
  expect(r.ok).toBe(true);
  const link: FilletLink = {
    id: 'fl',
    type: 'fillet',
    arcEdgeId: r.arcEdgeId!,
    edge1Id: r.incomingId!, // right edge, shares its END with arc.start
    end1: 'end',
    edge2Id: r.outgoingId!, // top edge, shares its START with arc.end
    end2: 'start',
    radius,
  };
  m.filletLinks[link.id] = link;
  return { m, pid, arcId: r.arcEdgeId!, rightId: r.incomingId!, topId: r.outgoingId!, link };
};

describe('refilletArc (geometry)', () => {
  it('rounds a 90° corner: tangent points at distance r, quarter-circle radius r', () => {
    // Right edge far→near: (1000,0)→(1000,1000); top edge near→far: (1000,1000)→(0,1000).
    const res = refilletArc([1000, 0], [1000, 1000], [1000, 1000], [0, 1000], 200);
    expect(res).not.toBeNull();
    const { t1, t2, sweep } = res!;
    expect(t1[0]).toBeCloseTo(1000, 6); // slid down the right wall
    expect(t1[1]).toBeCloseTo(800, 6);
    expect(t2[0]).toBeCloseTo(800, 6); // slid along the top wall
    expect(t2[1]).toBeCloseTo(1000, 6);
    expect(Math.abs(sweep)).toBeCloseTo(Math.PI / 2, 6); // quarter circle
    expect(arcRadius(dist(t1, t2), sweep)).toBeCloseTo(200, 6);
  });

  it('returns null for parallel neighbours (no corner)', () => {
    expect(refilletArc([0, 0], [1000, 0], [0, 500], [1000, 500], 100)).toBeNull();
  });
});

describe('solver: fillet link re-derives tangent', () => {
  it('is idempotent when nothing moved', () => {
    const { m, arcId } = filletedSquare(200);
    const out = resolveModel(m);
    expect(arcRadius(chordOf(out, arcId), out.edges[arcId].sweep!)).toBeCloseTo(200, 3);
    expect(out.edges[arcId].start[1]).toBeCloseTo(800, 3);
    expect(out.edges[arcId].end[0]).toBeCloseTo(800, 3);
  });

  it('slides the tangent points when the radius changes (not a fixed-chord re-bulge)', () => {
    const { m, arcId, rightId, topId } = filletedSquare(200);
    const chord0 = chordOf(resolveModel(m), arcId);

    m.filletLinks['fl'].radius = 350;
    const out = resolveModel(m);

    // Radius honoured, and tangency preserved (arc radius == driven radius).
    expect(arcRadius(chordOf(out, arcId), out.edges[arcId].sweep!)).toBeCloseTo(350, 3);
    // The KEY difference from arcRadius: the tangent points slid along the walls
    // to distance 350 from the corner, so the CHORD grew (a re-bulge would keep it).
    expect(chordOf(out, arcId)).toBeGreaterThan(chord0 + 100);
    expect(chordOf(out, arcId)).toBeCloseTo(350 * Math.SQRT2, 2);
    // The neighbour walls were trimmed back to the new tangent points.
    expect(out.edges[rightId].end).toEqual(out.edges[arcId].start);
    expect(out.edges[topId].start).toEqual(out.edges[arcId].end);
    expect(dist(out.edges[rightId].end, [1000, 1000])).toBeCloseTo(350, 3);
  });

  it('stays tangent to a wall that moved (radius unchanged)', () => {
    const { m, arcId, rightId } = filletedSquare(200);
    // Slide the right wall out to x = 1300 (both endpoints), as an offset link would.
    const re = m.edges[rightId];
    re.start = [1300, re.start[1]];
    re.end = [1300, re.end[1]];
    const out = resolveModel(m);

    // Corner is now (1300,1000); the r=200 fillet re-derives against it.
    expect(arcRadius(chordOf(out, arcId), out.edges[arcId].sweep!)).toBeCloseTo(200, 3);
    expect(out.edges[arcId].start[0]).toBeCloseTo(1300, 3); // tangent on the moved wall
    expect(out.edges[arcId].start[1]).toBeCloseTo(800, 3);
    expect(out.edges[arcId].end[0]).toBeCloseTo(1100, 3); // tangent on the top wall
    expect(out.edges[arcId].end[1]).toBeCloseTo(1000, 3);
  });

  it('drives the radius through a filletRadius variable (variable > fixed)', () => {
    const { m } = filletedSquare(200);
    // Put the driving variable on a model-scoped table with a filletRadius binding.
    m.variables = { v: { id: 'v', name: 'Corner', value: 300, unit: 'mm', bindings: [{ target: 'filletRadius', filletId: 'fl' }] } };
    m.filletLinks['fl'].radiusVariable = { varId: 'v' };
    const out = resolveModel(m);
    const arcId = m.filletLinks['fl'].arcEdgeId;
    expect(arcRadius(chordOf(out, arcId), out.edges[arcId].sweep!)).toBeCloseTo(300, 3);
  });
});

describe('persistence', () => {
  it('round-trips fillet links', () => {
    const { m } = filletedSquare(200);
    const back = deserializeModel(serializeModel(m));
    expect(back.filletLinks['fl']).toEqual(m.filletLinks['fl']);
  });

  it('defaults filletLinks to empty for a pre-v52 file', () => {
    const raw = emptyModel() as Partial<SceneModel>;
    delete (raw as { filletLinks?: unknown }).filletLinks;
    const back = deserializeModel(JSON.stringify(raw));
    expect(back.filletLinks).toEqual({});
  });
});

describe('revolve placement: each instance owns its corner radius', () => {
  const drawRegion = (pts: [number, number][]): string => {
    const before = new Set(Object.keys(s().model.extrusions));
    s().startDrawRegion('polygon');
    pts.forEach((p) => s().addDrawPoint(p));
    s().closeDraw();
    return Object.keys(s().model.extrusions).find((id) => !before.has(id))!;
  };

  it('carries a variable-driven fillet onto the placed solid and drives it live', () => {
    s().addRevolveSpace();
    // A rectangle on the +x side of the axis; round its top-right corner.
    drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
    s().filletVertex([1500, 2000], 200);

    // One fillet link exists in the editor; bind its radius to a model variable.
    const fid = Object.keys(s().model.filletLinks)[0];
    expect(fid).toBeTruthy();
    const varId = s().addVariable({ kind: 'model' }, { target: 'filletRadius', filletId: fid }, 'Corner radius')!;
    expect(s().model.variables![varId].value).toBeCloseTo(200, 0); // seeded from current
    expect(s().model.filletLinks[fid].radiusVariable).toEqual({ varId });

    s().placeRevolve();
    const rev = Object.values(s().model.revolves)[0] as RevolveSolid;
    // The fillet link carried onto the placed solid, pointing at placed edges,
    // with the radius variable re-homed to the instance.
    const placedFillet = Object.values(s().model.filletLinks).find((f) => f.arcEdgeId !== s().model.filletLinks[fid]?.arcEdgeId);
    expect(placedFillet).toBeTruthy();
    const placedEdges = new Set(profileEdges(s().model, rev.sections[0].profileId).map((e) => e.id));
    expect(placedEdges.has(placedFillet!.arcEdgeId)).toBe(true);
    expect(placedFillet!.radiusVariable?.ownerId).toBe(rev.id);

    const placedVar = rev.variables![placedFillet!.radiusVariable!.varId];
    expect(placedVar.bindings.some((b) => b.target === 'filletRadius')).toBe(true);

    // The money shot: drive the instance's variable — the placed arc's radius
    // follows, staying tangent (the arc is a real arc with the new radius).
    s().setVariableValue({ kind: 'revolve', id: rev.id }, placedVar.id, 400);
    const arc = s().model.edges[placedFillet!.arcEdgeId];
    expect(isArc(arc.sweep)).toBe(true);
    expect(arcRadius(dist(arc.start, arc.end), arc.sweep!)).toBeCloseTo(400, 2);
  });
});
