import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  resolveModel,
  detectOffset,
  offsetEdge,
  rigidOffsetEdge,
  linkDistance,
  axisRectCorners,
  rotatedRectCorners,
  translateEdgeShared,
  translateVertexShared,
  uniqueVertices,
  snapPoint,
  snapAmong,
  worldEdges,
  splitEdge,
  splitEdgeCascade,
  pushPullEdge,
  pointAlongEdge,
  projectPointToEdge,
  linkRolesForEdge,
  createPolygonProfile,
  buildExtrusionMesh,
  createGroup,
  ungroup,
  translateGroup,
  groupEdgeIds,
  extrusionEdgeIds,
  isGroupHidden,
  visibleWorldEdges,
  applyTransform,
  invertTransform,
  pickCandidatesAt,
  pointInPolygon,
  linkDimSegment,
  vec2,
  type SceneModel,
  type Id,
  type PickCandidate,
} from '@core/index';
import { sampleModel } from '@core/sampleModel';

describe('offset geometry', () => {
  it('offsets a dependent edge parallel at the given distance', () => {
    const ref = { start: [0, 0] as [number, number], end: [1000, 0] as [number, number] };
    const dep = { start: [0, 50] as [number, number], end: [1000, 50] as [number, number] };
    const out = offsetEdge(ref, dep, 300, 'left');
    expect(out.start[1]).toBeCloseTo(300);
    expect(out.end[1]).toBeCloseTo(300);
  });

  it('detects current distance and side between two edges', () => {
    const ref = { start: [0, 0] as [number, number], end: [1000, 0] as [number, number] };
    const dep = { start: [0, 300] as [number, number], end: [1000, 300] as [number, number] };
    const { distance, side } = detectOffset(ref, dep);
    expect(distance).toBeCloseTo(300);
    expect(side).toBe('left');
  });
});

describe('shared-vertex topology', () => {
  it('reshapes connected edges when a shared edge moves', () => {
    const m = emptyModel();
    m.edges['a'] = { id: 'a', start: [0, 0], end: [100, 0] };
    m.edges['b'] = { id: 'b', start: [100, 0], end: [100, 100] };

    translateEdgeShared(m, 'a', 0, 50);

    // Moved edge translates fully.
    expect(m.edges['a'].start).toEqual([0, 50]);
    expect(m.edges['a'].end).toEqual([100, 50]);
    // Connected edge: shared endpoint follows, far endpoint stays (reshaped).
    expect(m.edges['b'].start).toEqual([100, 50]);
    expect(m.edges['b'].end).toEqual([100, 100]);
  });

  it('keeps a closed profile connected after moving one edge', () => {
    const model = sampleModel();
    translateEdgeShared(model, 'edge_outer_01', 0, 500);

    const e1 = model.edges['edge_outer_01'];
    const e2 = model.edges['edge_outer_02'];
    const e4 = model.edges['edge_outer_04'];
    // Adjacent edges still meet the moved edge at the shared corners.
    expect(e2.start).toEqual(e1.end);
    expect(e4.end).toEqual(e1.start);
  });

  it('moves a shared vertex and reshapes only the edges meeting there', () => {
    const m = emptyModel();
    m.edges['a'] = { id: 'a', start: [0, 0], end: [100, 0] };
    m.edges['b'] = { id: 'b', start: [100, 0], end: [100, 100] };

    // The shared corner at (100, 0) moves; both edges keep their far endpoint.
    translateVertexShared(m, [100, 0], 40, 30);

    expect(m.edges['a'].start).toEqual([0, 0]);
    expect(m.edges['a'].end).toEqual([140, 30]);
    expect(m.edges['b'].start).toEqual([140, 30]);
    expect(m.edges['b'].end).toEqual([100, 100]);
  });

  it('collapses coincident endpoints into unique vertices', () => {
    const m = emptyModel();
    m.edges['a'] = { id: 'a', start: [0, 0], end: [100, 0] };
    m.edges['b'] = { id: 'b', start: [100, 0], end: [100, 100] };
    // 3 distinct corners: (0,0), (100,0) shared, (100,100).
    expect(uniqueVertices(m)).toHaveLength(3);
  });
});

describe('edge splitting', () => {
  it('splits an edge into two collinear halves sharing the new vertex', () => {
    const m = emptyModel();
    m.edges['a'] = { id: 'a', start: [0, 0], end: [1000, 0] };

    const res = splitEdge(m, 'a', [400, 0])!;
    expect(res.firstId).toBe('a');
    expect(m.edges['a'].start).toEqual([0, 0]);
    expect(m.edges['a'].end).toEqual([400, 0]);
    const second = m.edges[res.secondId];
    expect(second.start).toEqual([400, 0]);
    expect(second.end).toEqual([1000, 0]);
  });

  it('inserts the new edge right after the original in its profile loop', () => {
    const m = emptyModel();
    const pid = createPolygonProfile(
      m,
      [
        [0, 0],
        [1000, 0],
        [1000, 1000],
        [0, 1000],
      ],
      'R',
    );
    const first = m.profiles[pid].edgeIds[0];
    const res = splitEdge(m, first, [500, 0])!;
    const ids = m.profiles[pid].edgeIds;
    expect(ids).toHaveLength(5);
    expect(ids[0]).toBe(first);
    expect(ids[1]).toBe(res.secondId);
    expect(m.edges[res.secondId].profileId).toBe(pid);
  });

  it('measures distance along an edge from either end', () => {
    const edge = { id: 'a', start: [0, 0] as [number, number], end: [1000, 0] as [number, number] };
    expect(pointAlongEdge(edge, 300, 'start')).toEqual([300, 0]);
    expect(pointAlongEdge(edge, 300, 'end')).toEqual([700, 0]);
    // Clamped to the edge length.
    expect(pointAlongEdge(edge, 5000, 'start')).toEqual([1000, 0]);
  });

  it('projects a cursor onto an edge (clamped)', () => {
    const edge = { id: 'a', start: [0, 0] as [number, number], end: [1000, 0] as [number, number] };
    const proj = projectPointToEdge(edge, [250, 80]);
    expect(proj.point).toEqual([250, 0]);
    expect(proj.distanceFromStart).toBeCloseTo(250);
    expect(proj.length).toBeCloseTo(1000);
  });

  it('lists link roles that pointed at the split edge', () => {
    const m = emptyModel();
    m.edges['ref'] = { id: 'ref', start: [0, 0], end: [1000, 0] };
    m.edges['dep'] = { id: 'dep', start: [0, 300], end: [1000, 300] };
    m.links['L'] = {
      id: 'L',
      type: 'parallelOffset',
      referenceEdgeId: 'ref',
      dependentEdgeId: 'dep',
      distance: 300,
      side: 'left',
    };
    expect(linkRolesForEdge(m, 'ref')).toEqual([{ linkId: 'L', role: 'reference' }]);
    expect(linkRolesForEdge(m, 'dep')).toEqual([{ linkId: 'L', role: 'dependent' }]);
    expect(linkRolesForEdge(m, 'other')).toEqual([]);
  });
});

describe('cascading split (dependents)', () => {
  it('splits a reference edge and its dependent, linking matching halves', () => {
    const m = sampleModel();
    const before = Object.keys(m.links).length;

    // Cut well clear of either corner so the dependent split lands in-segment.
    const res = splitEdgeCascade(m, 'edge_outer_01', [4000, 0])!;
    expect(res.dependentSplits).toHaveLength(1);

    // Outer halves.
    expect(m.edges['edge_outer_01'].end).toEqual([4000, 0]);
    expect(m.edges[res.secondId].start).toEqual([4000, 0]);
    expect(m.edges[res.secondId].end).toEqual([8000, 0]);

    // Dependent split at the projected point (x = 4000 on the inner line).
    const dep = res.dependentSplits[0];
    expect(dep.firstId).toBe('edge_inner_01');
    expect(m.edges['edge_inner_01'].end[0]).toBeCloseTo(4000);
    expect(m.edges[dep.secondId].start[0]).toBeCloseTo(4000);
    expect(m.edges[dep.secondId].end[0]).toBeCloseTo(7700);

    // One new link; the two halves are paired by orientation.
    expect(Object.keys(m.links)).toHaveLength(before + 1);
    const links = Object.values(m.links);
    expect(
      links.some((l) => l.referenceEdgeId === 'edge_outer_01' && l.dependentEdgeId === 'edge_inner_01'),
    ).toBe(true);
    expect(
      links.some((l) => l.referenceEdgeId === res.secondId && l.dependentEdgeId === dep.secondId),
    ).toBe(true);
  });

  it('leaves the near-corner half unlinked when the dependent has no visible part there', () => {
    const m = sampleModel();
    const before = Object.keys(m.links).length;

    // Cut 150mm from the corner: less than the 300mm adjacent wall, so the
    // projected point falls in the consumed corner region (overhang).
    const res = splitEdgeCascade(m, 'edge_outer_01', [150, 0])!;
    expect(res.dependentSplits).toHaveLength(0);
    expect(Object.keys(m.links)).toHaveLength(before); // no fabricated dependent

    // The single link is repointed to the far half that overlaps the dependent;
    // the short near-corner half (edge_outer_01) is left with no dependent.
    const link = Object.values(m.links).find((l) => l.dependentEdgeId === 'edge_inner_01')!;
    expect(link.referenceEdgeId).toBe(res.secondId);
    expect(Object.values(m.links).some((l) => l.referenceEdgeId === 'edge_outer_01')).toBe(false);
  });

  it('keeps both halves linked to the same reference when a dependent is split', () => {
    const m = sampleModel();
    const before = Object.keys(m.links).length;

    const res = splitEdgeCascade(m, 'edge_inner_01', [4000, 300])!;
    expect(res.dependentSplits).toHaveLength(0);
    expect(Object.keys(m.links)).toHaveLength(before + 1);

    const drivenByOuter01 = Object.values(m.links).filter(
      (l) => l.referenceEdgeId === 'edge_outer_01',
    );
    expect(drivenByOuter01).toHaveLength(2);
    const deps = drivenByOuter01.map((l) => l.dependentEdgeId);
    expect(deps).toContain('edge_inner_01');
    expect(deps).toContain(res.secondId);
  });
});

describe('push-pull (connectors + dependents)', () => {
  /** Assert every consecutive edge pair in a closed loop shares its vertex. */
  const assertClosed = (m: SceneModel, ids: string[]) => {
    for (let i = 0; i < ids.length; i++) {
      const cur = m.edges[ids[i]];
      const nxt = m.edges[ids[(i + 1) % ids.length]];
      expect(vec2.equals(cur.end, nxt.start, 1e-3)).toBe(true);
    }
  };

  it('detaches a collinear sibling with a connector and follows on the dependent', () => {
    let m = sampleModel();
    // Split the bottom outer edge so its first half has a collinear sibling.
    splitEdgeCascade(m, 'edge_outer_01', [4000, 0]);
    m = resolveModel(m);
    const outerBefore = m.profiles['outer_profile'].edgeIds.length;

    const { model: out } = pushPullEdge(m, 'edge_outer_01', -200);

    // Pushed edge moved perpendicular (to y = -200).
    expect(out.edges['edge_outer_01'].start[1]).toBeCloseTo(-200);
    expect(out.edges['edge_outer_01'].end[1]).toBeCloseTo(-200);

    // Both profiles stay closed (connectors bridge the jog on each side).
    assertClosed(out, out.profiles['outer_profile'].edgeIds);
    assertClosed(out, out.profiles['inner_profile'].edgeIds);

    // A connector appeared where the pushed edge meets its collinear sibling.
    expect(out.profiles['outer_profile'].edgeIds.length).toBeGreaterThan(outerBefore);

    // No degenerate edges in either profile (extrusion-safety invariant).
    for (const pid of ['outer_profile', 'inner_profile']) {
      for (const id of out.profiles[pid].edgeIds) {
        const e = out.edges[id];
        expect(vec2.distance(e.start, e.end)).toBeGreaterThan(1e-6);
      }
    }
  });

  it('reshapes the corner (no connector) when pushing a full unsplit edge', () => {
    const m = sampleModel();
    const before = m.profiles['outer_profile'].edgeIds.length;
    const { model: out } = pushPullEdge(m, 'edge_outer_01', -200);

    // Both neighbours are perpendicular corners → they reshape, no connectors.
    expect(out.profiles['outer_profile'].edgeIds).toHaveLength(before);
    assertClosed(out, out.profiles['outer_profile'].edgeIds);
    assertClosed(out, out.profiles['inner_profile'].edgeIds);
  });

  it('auto-links the jog connector as an offset when neighbours share a parameter', () => {
    // Split the bottom outer edge into three collinear segments, push the middle.
    let m = sampleModel();
    splitEdgeCascade(m, 'edge_outer_01', [3000, 0]);
    m = resolveModel(m);
    const mid = Object.values(m.edges).find(
      (e) => e.profileId === 'outer_profile' && vec2.equals(e.start, [3000, 0], 1),
    )!;
    splitEdgeCascade(m, mid.id, [5000, 0]);
    m = resolveModel(m);

    const { model: out, pending } = pushPullEdge(m, mid.id, -1000);

    // Shared "External Wall Thickness" → auto-linked, nothing left to ask.
    expect(pending).toHaveLength(0);

    // The outer connector sits at x=3000; its inner counterpart is offset inward
    // by the 300mm thickness (x=3300) — a real return wall, not a flat overlap.
    const outerConn = Object.values(out.edges).find(
      (e) => e.profileId === 'outer_profile' && vec2.equals(e.start, [3000, 0], 1),
    )!;
    const link = Object.values(out.links).find((l) => l.referenceEdgeId === outerConn.id);
    expect(link).toBeTruthy();
    const innerConn = out.edges[link!.dependentEdgeId];
    expect(innerConn.start[0]).toBeCloseTo(3300);
    expect(innerConn.end[0]).toBeCloseTo(3300);

    // Wall thickness preserved across the jog and both profiles stay closed.
    assertClosed(out, out.profiles['outer_profile'].edgeIds);
    assertClosed(out, out.profiles['inner_profile'].edgeIds);
  });

  it('offsets the jog connector to the interior side at a reflex (concave) jog', () => {
    // Push a top-edge half inward against a perpendicular corner: this makes a
    // reflex jog where a local midpoint test flips the side. The winding-based
    // side must still offset the inner connector toward the interior, not across
    // the outer face.
    let m = sampleModel();
    splitEdgeCascade(m, 'edge_outer_03', [4000, 6000]); // top edge, split at x=4000
    m = resolveModel(m);

    const { model: out, pending } = pushPullEdge(m, 'edge_outer_03', 1000);
    expect(pending).toHaveLength(0);

    const outerConn = Object.values(out.edges).find(
      (e) => e.profileId === 'outer_profile' && vec2.equals(e.start, [4000, 5000], 1),
    )!;
    const link = Object.values(out.links).find((l) => l.referenceEdgeId === outerConn.id)!;
    expect(link).toBeTruthy();
    const innerConn = out.edges[link.dependentEdgeId];
    // Interior is the -x side here: inner connector at x≈3700, not x≈4300.
    expect(innerConn.start[0]).toBeCloseTo(3700);
    expect(innerConn.end[0]).toBeCloseTo(3700);

    assertClosed(out, out.profiles['outer_profile'].edgeIds);
    assertClosed(out, out.profiles['inner_profile'].edgeIds);
  });

  it('culls the inner notch when the pushed segment is narrower than 2x the offset', () => {
    // A 400mm-wide middle segment can't host a 300mm-thick return on both sides.
    let m = sampleModel();
    splitEdgeCascade(m, 'edge_outer_01', [3000, 0]);
    m = resolveModel(m);
    const mid = Object.values(m.edges).find(
      (e) => e.profileId === 'outer_profile' && vec2.equals(e.start, [3000, 0], 1),
    )!;
    splitEdgeCascade(m, mid.id, [3400, 0]);
    m = resolveModel(m);

    const { model: out } = pushPullEdge(m, mid.id, -1000);

    // No linked inner connector was fabricated; both profiles still close.
    assertClosed(out, out.profiles['outer_profile'].edgeIds);
    assertClosed(out, out.profiles['inner_profile'].edgeIds);
    for (const id of out.profiles['inner_profile'].edgeIds) {
      const e = out.edges[id];
      expect(vec2.distance(e.start, e.end)).toBeGreaterThan(1e-6);
    }
  });
});

describe('move snapping', () => {
  const model = () => {
    const m = emptyModel();
    m.edges['a'] = { id: 'a', start: [0, 0], end: [1000, 0] };
    m.edges['b'] = { id: 'b', start: [1000, 0], end: [1000, 1000] };
    return m;
  };

  it('snaps to a nearby vertex within tolerance', () => {
    const snap = snapPoint(model(), [960, 30], 150);
    expect(snap?.kind).toBe('vertex');
    expect(snap?.point).toEqual([1000, 0]);
  });

  it('falls back to the nearest point on an edge', () => {
    // Near the middle of edge "a" (y=0), away from either endpoint.
    const snap = snapPoint(model(), [500, 40], 150);
    expect(snap?.kind).toBe('edge');
    expect(snap?.point[0]).toBeCloseTo(500);
    expect(snap?.point[1]).toBeCloseTo(0);
  });

  it('returns null outside tolerance and when disabled', () => {
    expect(snapPoint(model(), [500, 400], 150)).toBeNull();
    expect(snapPoint(model(), [1000, 0], 0)).toBeNull();
  });

  it('excludes the moving geometry from snap candidates', () => {
    // Excluding the shared corner means it can't snap onto itself.
    const snap = snapPoint(model(), [990, 10], 150, [[1000, 0]]);
    expect(snap?.point).not.toEqual([1000, 0]);
  });
});

describe('solid extrusion mesh', () => {
  it('builds a watertight solid (caps + walls) for a polygon region', () => {
    const m = emptyModel();
    const outer = createPolygonProfile(
      m,
      [
        [0, 0],
        [1000, 0],
        [1000, 1000],
        [0, 1000],
      ],
      'Region',
    );
    m.extrusions['ex'] = {
      id: 'ex',
      name: 'Solid',
      type: 'extrudeRegion',
      outerProfileId: outer,
      holeProfileIds: [],
      height: 500,
    };

    const mesh = buildExtrusionMesh(m, m.extrusions['ex'])!;
    expect(mesh).not.toBeNull();
    // 2 cap triangles (top) + 2 (bottom) + 4 walls * 2 = 12 triangles.
    expect(mesh.indices.length / 3).toBe(12);
    // Positions span z = 0..height.
    const zs = [...mesh.positions].filter((_, i) => i % 3 === 2);
    expect(Math.min(...zs)).toBe(0);
    expect(Math.max(...zs)).toBe(500);
  });

  it('subtracts a hole from the cap triangulation', () => {
    const m = emptyModel();
    const outer = createPolygonProfile(
      m,
      [
        [0, 0],
        [1000, 0],
        [1000, 1000],
        [0, 1000],
      ],
      'Region',
    );
    const hole = createPolygonProfile(
      m,
      [
        [400, 400],
        [600, 400],
        [600, 600],
        [400, 600],
      ],
      'Hole',
    );
    m.extrusions['ex'] = {
      id: 'ex',
      name: 'Solid',
      type: 'extrudeRegion',
      outerProfileId: outer,
      holeProfileIds: [hole],
      height: 500,
    };

    const solid = buildExtrusionMesh(m, m.extrusions['ex'])!;
    const noHole = buildExtrusionMesh(m, { ...m.extrusions['ex'], holeProfileIds: [] })!;
    // Holes add inner walls + extra cap triangles around the cut-out.
    expect(solid.indices.length).toBeGreaterThan(noHole.indices.length);
  });
});

describe('parametric propagation', () => {
  it('moves dependent edges when a parameter changes', () => {
    const model = sampleModel();
    const before = structuredClone(model.edges['edge_inner_01']);

    // change External Wall Thickness 300 -> 250
    const changed: SceneModel = structuredClone(model);
    changed.parameters['param_ext_wall_thickness'].value = 250;
    const resolved = resolveModel(changed);

    const after = resolved.edges['edge_inner_01'];
    const moved = vec2.distance(before.start, after.start);
    expect(moved).toBeGreaterThan(0);
  });

  it('keeps the model stable on a no-op resolve', () => {
    const empty = resolveModel(emptyModel());
    expect(Object.keys(empty.edges)).toHaveLength(0);
  });
});

describe('2d transform', () => {
  it('applyTransform and invertTransform are inverses (incl. rotation)', () => {
    const t = { position: [1234, -567] as [number, number], rotation: 0.7 };
    const p: [number, number] = [400, 900];
    const round = invertTransform(t, applyTransform(t, p));
    expect(round[0]).toBeCloseTo(p[0]);
    expect(round[1]).toBeCloseTo(p[1]);
  });

  it('applies translation + rotation to a point', () => {
    // 90° about +Z then translate: local +x maps to world +y.
    const t = { position: [100, 200] as [number, number], rotation: Math.PI / 2 };
    const w = applyTransform(t, [10, 0]);
    expect(w[0]).toBeCloseTo(100);
    expect(w[1]).toBeCloseTo(210);
  });
});

describe('groups (organizational layer)', () => {
  /** A rectangular-region extrusion at the given min corner; returns its id. */
  const addRegion = (m: SceneModel, id: Id, x: number, y: number, w = 1000, h = 1000): Id => {
    const outer = createPolygonProfile(
      m,
      [
        [x, y],
        [x + w, y],
        [x + w, y + h],
        [x, y + h],
      ],
      `R_${id}`,
    );
    m.extrusions[id] = {
      id,
      name: `Solid ${id}`,
      type: 'extrudeRegion',
      outerProfileId: outer,
      holeProfileIds: [],
      height: 500,
    };
    return id;
  };

  it('bakes member geometry into the group local frame on create', () => {
    const m = emptyModel();
    addRegion(m, 'ex', 100, 200); // min corner (100, 200)
    const gid = createGroup(m, ['ex'], 'Group A');

    // Origin = bounding-box min corner; transform carries the placement.
    expect(m.groups[gid].transform.position).toEqual([100, 200]);
    // Every member edge is now stored relative to that origin.
    const edges = groupEdgeIds(m, gid).map((eid) => m.edges[eid]);
    const minX = Math.min(...edges.flatMap((e) => [e.start[0], e.end[0]]));
    const minY = Math.min(...edges.flatMap((e) => [e.start[1], e.end[1]]));
    expect(minX).toBeCloseTo(0);
    expect(minY).toBeCloseTo(0);
  });

  it('round-trips back to world coordinates on ungroup', () => {
    const m = emptyModel();
    addRegion(m, 'ex', 100, 200);
    const before = groupEdgeIds(m, 'noop').length; // 0 (no group yet)
    expect(before).toBe(0);

    const worldBefore = Object.values(m.edges).map((e) => ({
      id: e.id,
      start: [...e.start] as [number, number],
      end: [...e.end] as [number, number],
    }));

    const gid = createGroup(m, ['ex'], 'Group A');
    ungroup(m, gid);

    expect(m.groups[gid]).toBeUndefined();
    for (const w of worldBefore) {
      expect(vec2.equals(m.edges[w.id].start, w.start)).toBe(true);
      expect(vec2.equals(m.edges[w.id].end, w.end)).toBe(true);
    }
  });

  it('moves a group as a unit without touching member edge data', () => {
    const m = emptyModel();
    addRegion(m, 'ex', 100, 200);
    const gid = createGroup(m, ['ex'], 'Group A');

    const localBefore = groupEdgeIds(m, gid).map((eid) => ({
      start: [...m.edges[eid].start] as [number, number],
      end: [...m.edges[eid].end] as [number, number],
    }));
    const firstEid = groupEdgeIds(m, gid)[0];
    const worldBefore = applyTransform(m.groups[gid].transform, m.edges[firstEid].start);

    translateGroup(m, gid, 500, -50);

    // Local geometry is untouched; only the transform moved.
    expect(m.groups[gid].transform.position).toEqual([600, 150]);
    groupEdgeIds(m, gid).forEach((eid, i) => {
      expect(m.edges[eid].start).toEqual(localBefore[i].start);
      expect(m.edges[eid].end).toEqual(localBefore[i].end);
    });
    // World position of that vertex shifted by the move delta.
    const worldAfter = applyTransform(m.groups[gid].transform, m.edges[firstEid].start);
    expect(worldAfter[0]).toBeCloseTo(worldBefore[0] + 500);
    expect(worldAfter[1]).toBeCloseTo(worldBefore[1] - 50);
  });

  it('resolves a parallel-offset link whose edges live inside a group', () => {
    const m = emptyModel();
    // Two horizontal edges 300 apart, each owned by its own extrusion so they
    // can be grouped together. Offset everything off-origin so grouping shifts.
    const pA = createPolygonProfile(m, [[100, 200], [1100, 200]], 'A'); // degenerate path, fine for the link math
    const pB = createPolygonProfile(m, [[100, 500], [1100, 500]], 'B');
    const refId = m.profiles[pA].edgeIds[0];
    const depId = m.profiles[pB].edgeIds[0];
    m.extrusions['exA'] = {
      id: 'exA', name: 'A', type: 'extrudeRegion', outerProfileId: pA, holeProfileIds: [], height: 1,
    };
    m.extrusions['exB'] = {
      id: 'exB', name: 'B', type: 'extrudeRegion', outerProfileId: pB, holeProfileIds: [], height: 1,
    };
    m.links['lk'] = {
      id: 'lk', type: 'parallelOffset', referenceEdgeId: refId, dependentEdgeId: depId,
      distance: 300, side: 'left',
    };

    const gid = createGroup(m, ['exA', 'exB'], 'Walls');
    // Reference baked to local y=0, dependent to local y=300.
    expect(m.edges[refId].start[1]).toBeCloseTo(0);
    expect(m.edges[depId].start[1]).toBeCloseTo(300);

    const resolved = resolveModel(m);
    // The link is honoured in local space: dependent stays at the 300 offset.
    expect(resolved.edges[depId].start[1]).toBeCloseTo(300);
    expect(resolved.edges[depId].end[1]).toBeCloseTo(300);
    // Group transform is unchanged by resolve.
    expect(resolved.groups[gid].transform.position).toEqual([100, 200]);
  });

  it('bakes grouped edges to world coordinates (and excludes a group)', () => {
    const m = emptyModel();
    addRegion(m, 'exA', 100, 200); // becomes a group placed at (100,200)
    addRegion(m, 'exB', 900, 200); // a separate, ungrouped solid (stays world)
    const gid = createGroup(m, ['exA'], 'Group A');

    // The grouped edges are stored local (min corner 0,0) but worldEdges bakes
    // them back through the transform, so a vertex reappears at world (100,200).
    const world = worldEdges(m);
    const hasWorldCorner = world.some(
      (e) => vec2.equals(e.start, [100, 200]) || vec2.equals(e.end, [100, 200]),
    );
    expect(hasWorldCorner).toBe(true);
    // Ungrouped solid B is already world and present too.
    const hasB = world.some(
      (e) => vec2.equals(e.start, [900, 200]) || vec2.equals(e.end, [900, 200]),
    );
    expect(hasB).toBe(true);

    // Excluding the group drops all of its edges (so a moving group never snaps
    // onto itself); only B's edges remain.
    const excluded = worldEdges(m, [gid]);
    const groupEids = new Set(groupEdgeIds(m, gid));
    expect(excluded.every((e) => !groupEids.has(e.id))).toBe(true);
    expect(excluded.length).toBe(extrusionEdgeIds(m, 'exB').length);
  });

  it('visibleWorldEdges drops groups on a hidden layer (trace-reference visibility)', () => {
    const m = emptyModel();
    addRegion(m, 'exA', 0, 0); // grouped + put on a layer we can hide
    addRegion(m, 'exB', 5000, 0); // a separate ungrouped solid (always visible)
    const gid = createGroup(m, ['exA'], 'Group A');
    m.layers['lyr'] = { id: 'lyr', name: 'Survey' };
    m.groups[gid].layerId = 'lyr';

    const groupEids = new Set(groupEdgeIds(m, gid));
    // Layer visible: the group's edges are present (baked to world).
    const shown = visibleWorldEdges(m, {});
    expect(shown.some((e) => groupEids.has(e.id))).toBe(true);
    // Layer hidden: the group's edges drop out; the ungrouped solid stays.
    const hidden = visibleWorldEdges(m, { lyr: true });
    expect(hidden.some((e) => groupEids.has(e.id))).toBe(false);
    expect(hidden.length).toBe(extrusionEdgeIds(m, 'exB').length);
  });

  it('snaps a moving group onto geometry inside another group (cross-frame)', () => {
    const m = emptyModel();
    // Group A sits at the origin; group B is the one being "moved". Place B so a
    // small nudge lands one of its world vertices on a vertex of A.
    addRegion(m, 'exA', 0, 0); // square [0,0]..[1000,1000] world
    addRegion(m, 'exB', 1005, 0); // square offset +1005 in x — 5mm shy of A's right edge
    createGroup(m, ['exA'], 'A');
    const gidB = createGroup(m, ['exB'], 'B');

    // Candidates = everything except the moving group B (so A's edges, baked to
    // world, are valid targets even though they're stored in A's local frame).
    const candidates = worldEdges(m, [gidB]);
    const groupB = m.groups[gidB];

    // B's world vertices, probed with no extra delta: its left edge at x=1005 is
    // within 5mm of A's right edge at x=1000 — snapAmong should pull it on.
    const anchors = groupEdgeIds(m, gidB)
      .flatMap((id) => [m.edges[id].start, m.edges[id].end])
      .map((p) => applyTransform(groupB.transform, p));

    let snappedToA = false;
    for (const a of anchors) {
      const snap = snapAmong(candidates, a, 12); // 12mm tolerance > 5mm gap
      if (snap && Math.abs(snap.point[0] - 1000) < 1e-6) snappedToA = true;
    }
    expect(snappedToA).toBe(true);
  });

  it('in-group snap candidates exclude both the active group and any hidden-layer group', () => {
    // The candidate set the draw snap builds inside group "Active":
    // worldEdges(model, [activeGroupId, ...hiddenGroupIds]).
    const m = emptyModel();
    m.layers['lyr'] = { id: 'lyr', name: 'L' };
    addRegion(m, 'exTop', 0, 0); // ungrouped, always visible
    addRegion(m, 'exHidden', 2000, 0);
    addRegion(m, 'exActive', 4000, 0);
    const gidHidden = createGroup(m, ['exHidden'], 'Hidden');
    const gidActive = createGroup(m, ['exActive'], 'Active');
    m.groups[gidHidden].layerId = 'lyr';

    const hiddenLayerIds = { lyr: true };
    const hiddenGroupIds = Object.values(m.groups)
      .filter((g) => isGroupHidden(g, hiddenLayerIds))
      .map((g) => g.id);
    const ids = new Set(worldEdges(m, [gidActive, ...hiddenGroupIds]).map((e) => e.id));

    // Top-level edges remain snappable; hidden + active group edges are dropped.
    for (const id of extrusionEdgeIds(m, 'exTop')) expect(ids.has(id)).toBe(true);
    for (const id of groupEdgeIds(m, gidHidden)) expect(ids.has(id)).toBe(false);
    for (const id of groupEdgeIds(m, gidActive)) expect(ids.has(id)).toBe(false);
  });
});

describe('rigid offset links', () => {
  it('rigidOffsetEdge keeps the dependent direction and length', () => {
    const reference = { start: [0, 0] as [number, number], end: [100, 0] as [number, number] };
    // A diagonal dependent (not parallel to the reference).
    const dependent = { start: [0, 100] as [number, number], end: [100, 150] as [number, number] };
    // Offset captured at creation = dependentMid − referenceMid = (50,125) − (50,0).
    const next = rigidOffsetEdge(reference, dependent, [0, 125]);

    // At the creation offset the dependent already satisfies the link → unchanged.
    expect(vec2.equals(next.start, dependent.start, 1e-6)).toBe(true);
    expect(vec2.equals(next.end, dependent.end, 1e-6)).toBe(true);

    // Direction preserved (parallel to the original, not to the reference).
    const d0 = vec2.sub(dependent.end, dependent.start);
    const d1 = vec2.sub(next.end, next.start);
    expect(d0[0] * d1[1] - d0[1] * d1[0]).toBeCloseTo(0); // zero cross ⇒ same direction
    // Length preserved (rigid).
    expect(vec2.distance(next.start, next.end)).toBeCloseTo(vec2.distance(dependent.start, dependent.end));
  });

  it('a rigid-linked edge follows the reference and keeps its own angle (idempotent)', () => {
    const m = emptyModel();
    m.edges['ref'] = { id: 'ref', start: [0, 0], end: [100, 0] }; // horizontal, mid (50,0)
    m.edges['dep'] = { id: 'dep', start: [200, 0], end: [200, 100] }; // vertical, mid (200,50)
    m.links['lk'] = {
      id: 'lk',
      type: 'rigidOffset',
      referenceEdgeId: 'ref',
      dependentEdgeId: 'dep',
      offset: [150, 50], // depMid − refMid
    };

    // At rest the dependent stays put.
    const rest = resolveModel(m);
    expect(vec2.equals(rest.edges['dep'].start, [200, 0], 1e-6)).toBe(true);
    expect(vec2.equals(rest.edges['dep'].end, [200, 100], 1e-6)).toBe(true);

    // Translate the reference +60 in x (perpendicular to the vertical dependent):
    // the dependent follows by the same +60, keeping its vertical orientation.
    const moved = structuredClone(m);
    moved.edges['ref'].start = [60, 0];
    moved.edges['ref'].end = [160, 0];
    const r = resolveModel(moved);
    expect(r.edges['dep'].start[0]).toBeCloseTo(260);
    expect(r.edges['dep'].end[0]).toBeCloseTo(260);
    expect(r.edges['dep'].start[1]).toBeCloseTo(0);
    expect(r.edges['dep'].end[1]).toBeCloseTo(100);

    // Re-resolving a settled model changes nothing (idempotent).
    const again = resolveModel(r);
    expect(vec2.equals(again.edges['dep'].start, r.edges['dep'].start, 1e-6)).toBe(true);
    expect(vec2.equals(again.edges['dep'].end, r.edges['dep'].end, 1e-6)).toBe(true);
  });

  it('a parameter scales a rigid link offset, keeping its direction', () => {
    const m = emptyModel();
    m.parameters['p'] = { id: 'p', name: 'Gap', value: 250, unit: 'mm' };
    m.edges['ref'] = { id: 'ref', start: [0, 0], end: [100, 0] }; // horizontal, mid (50,0)
    m.edges['dep'] = { id: 'dep', start: [0, 100], end: [100, 100] }; // horizontal, mid (50,100)
    m.links['lk'] = {
      id: 'lk',
      type: 'rigidOffset',
      referenceEdgeId: 'ref',
      dependentEdgeId: 'dep',
      offset: [0, 100], // length 100, +y direction
      distanceParameterId: 'p',
    };

    const r = resolveModel(m);
    // Offset rescaled to the parameter value (250) along +y: dependent sits at y=250.
    expect(r.edges['dep'].start[1]).toBeCloseTo(250);
    expect(r.edges['dep'].end[1]).toBeCloseTo(250);
    // linkDistance reports the effective offset magnitude.
    expect(linkDistance(r, r.links['lk'])).toBeCloseTo(250);
  });
});

describe('rectangle corner builders', () => {
  it('axisRectCorners returns the four axis-aligned corners in loop order', () => {
    expect(axisRectCorners([10, 20], [40, 60])).toEqual([
      [10, 20],
      [40, 20],
      [40, 60],
      [10, 60],
    ]);
  });

  it('rotatedRectCorners builds a rectangle perpendicular to the base edge', () => {
    // Base +x from (0,0) to (100,0); height point 30 above (left normal +y).
    const c = rotatedRectCorners([0, 0], [100, 0], [100, 30]);
    expect(vec2.equals(c[0], [0, 0])).toBe(true);
    expect(vec2.equals(c[1], [100, 0])).toBe(true);
    expect(vec2.equals(c[2], [100, 30])).toBe(true);
    expect(vec2.equals(c[3], [0, 30])).toBe(true);
    // The offset sides are perpendicular to the base.
    const base = vec2.sub(c[1], c[0]);
    const side = vec2.sub(c[3], c[0]);
    expect(base[0] * side[0] + base[1] * side[1]).toBeCloseTo(0);
  });

  it('rotatedRectCorners uses only the perpendicular distance of the height point', () => {
    // The height point is also shifted +150 along the base — that part is ignored.
    const c = rotatedRectCorners([0, 0], [100, 0], [250, 30]);
    expect(vec2.equals(c[2], [100, 30])).toBe(true);
    expect(vec2.equals(c[3], [0, 30])).toBe(true);
  });

  it('rotatedRectCorners degrades gracefully on a zero-length base', () => {
    const c = rotatedRectCorners([5, 5], [5, 5], [9, 9]);
    expect(c).toHaveLength(4);
  });
});

describe('point in polygon', () => {
  const square: [number, number][] = [
    [0, 0],
    [1000, 0],
    [1000, 1000],
    [0, 1000],
  ];

  it('detects points inside and outside a convex ring', () => {
    expect(pointInPolygon([500, 500], square)).toBe(true);
    expect(pointInPolygon([-10, 500], square)).toBe(false);
    expect(pointInPolygon([1500, 500], square)).toBe(false);
  });

  it('returns false for a degenerate ring (< 3 points)', () => {
    expect(pointInPolygon([0, 0], [[0, 0], [1, 1]])).toBe(false);
  });
});

describe('entity picking (pickCandidatesAt)', () => {
  /**
   * Build a top-level model with: a 1000x1000 solid face, plus two parallel
   * standalone edges joined by a parallel-offset link whose dimension line runs
   * through the face. Mirrors the link-vs-volume overlap the picker must fix.
   */
  const buildModel = (): SceneModel => {
    const m = emptyModel();
    const pid = createPolygonProfile(
      m,
      [
        [0, 0],
        [1000, 0],
        [1000, 1000],
        [0, 1000],
      ],
      'Region',
    );
    m.extrusions['ex1'] = {
      id: 'ex1',
      name: 'Solid',
      type: 'extrudeRegion',
      outerProfileId: pid,
      holeProfileIds: [],
      height: 3000,
    };
    // Two standalone (no-profile) parallel edges + a parallel link between them.
    m.edges['ref'] = { id: 'ref', start: [0, 0], end: [1000, 0] };
    m.edges['dep'] = { id: 'dep', start: [0, 300], end: [1000, 300] };
    m.links['lk'] = {
      id: 'lk',
      type: 'parallelOffset',
      referenceEdgeId: 'ref',
      dependentEdgeId: 'dep',
      distance: 300,
      side: 'left',
    };
    return m;
  };

  const kinds = (cs: { candidate: PickCandidate }[]) => cs.map((c) => c.candidate.kind);

  it('orders the link before the face where both overlap (most-specific-first)', () => {
    const m = buildModel();
    // (500,150) lies on the link dimension line and inside the face; the
    // parallel edges sit 150mm away, outside the 40mm radius.
    const cs = pickCandidatesAt(m, [500, 150], 40, null);
    expect(kinds(cs)).toEqual(['link', 'face']);
  });

  it('ranks a vertex before an edge before a face at a corner', () => {
    const m = buildModel();
    // Near the (0,0) corner of the face: vertex, the two incident edges, face.
    const cs = pickCandidatesAt(m, [5, 5], 40, null);
    expect(cs[0].candidate.kind).toBe('vertex');
    const order = kinds(cs);
    expect(order.indexOf('edge')).toBeGreaterThan(order.indexOf('vertex'));
    expect(order.indexOf('face')).toBeGreaterThan(order.indexOf('edge'));
  });

  it('returns nothing when the cursor is far from all geometry', () => {
    const m = buildModel();
    expect(pickCandidatesAt(m, [5000, 5000], 40, null)).toEqual([]);
  });

  it('linkDimSegment matches the link dimension geometry', () => {
    const m = buildModel();
    const seg = linkDimSegment(m, m.links['lk'])!;
    expect(vec2.equals(seg.p1, [500, 0])).toBe(true);
    expect(vec2.equals(seg.p2, [500, 300])).toBe(true);
  });
});
