// @vitest-environment jsdom
/**
 * Revolve spaces — the plan-identical sweep editor. Uses the REAL store (the
 * ContextPalette-test pattern): regions are drawn with the actual draw actions,
 * filleted with the actual vertex fillet, and materialed with the actual
 * appearance action, then `placeRevolve()` must land one multi-section upright
 * RevolveSolid in the target Space's model — sections in creation order, per-
 * section materials carried across models, fillet arcs preserved, straddling
 * regions skipped, and a friendly notice when nothing is placeable.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { profileEdges, isArc, type RevolveSolid } from '@core/index';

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

describe('addRevolveSpace', () => {
  it('creates + switches to a 2d3d revolve space targeting the source space', () => {
    const source = s().activeSpaceId;
    const rid = s().addRevolveSpace();
    expect(s().activeSpaceId).toBe(rid);
    const space = s().spaces[rid];
    expect(space.kind).toBe('2d3d');
    expect(space.revolve).toEqual({ targetSpaceId: source, sweepAngleDeg: 360 });
    expect(space.name).toBe('Revolve 1');
  });
});

describe('placeRevolve', () => {
  it('lands one multi-section upright revolve in the target: order, materials, fillet arcs', () => {
    const source = s().activeSpaceId;
    const rid = s().addRevolveSpace();

    // Section 1: a rectangle right of the axis, with one corner filleted (real
    // vertex fillet → an arc edge in the profile).
    drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
    s().filletVertex([1500, 2000], 200);

    // Section 2: a second ring with its own material (real appearance action).
    const exB = drawRegion([[2000, 0], [2600, 0], [2600, 800], [2000, 800]]);
    const matId = s().addMaterial('Steel');
    s().setExtrusionMaterial(exB, matId);

    s().setSpaceRevolveAngle(rid, 270);
    s().placeRevolve();

    // We are back in the source space, with the new solid selected.
    expect(s().activeSpaceId).toBe(source);
    const revolves = Object.values(s().model.revolves) as RevolveSolid[];
    expect(revolves).toHaveLength(1);
    const rev = revolves[0];
    expect(s().selectedRevolveId).toBe(rev.id);
    expect(rev.upright).toBe(true);
    expect(rev.axisOrigin).toEqual([0, 0]);
    expect(rev.sweepAngle).toBeCloseTo((270 * Math.PI) / 180, 9);
    expect(rev.sections).toHaveLength(2);

    // Section order = creation order; the fillet arc survived the copy.
    const edgesA = profileEdges(s().model, rev.sections[0].profileId);
    expect(edgesA.length).toBe(5); // 4 sides → 2 trimmed + arc inserted
    expect(edgesA.some((e) => isArc(e.sweep))).toBe(true);
    expect(rev.sections[0].materialId).toBeUndefined();

    // Per-section material carried over, record copied into the target model.
    expect(rev.sections[1].materialId).toBe(matId);
    expect(s().model.materials[matId]?.name).toBe('Steel');
  });

  it('carries model-scoped variables onto the placed solid, rebinding section indices (v48)', () => {
    s().addRevolveSpace();
    // Two regions; ONE (legacy, hoisted) editor variable drives both regions'
    // radii — after placement it must bind to section indices 1 AND 0.
    // regionRadius is no longer authorable, so the variable is hand-inserted
    // the way the v47→v48 migration leaves it.
    const exA = drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
    const exB = drawRegion([[2000, 0], [2600, 0], [2600, 800], [2000, 800]]);
    const m0 = structuredClone(s().model);
    m0.variables = {
      cv: {
        id: 'cv',
        name: 'Canopy radius',
        value: 2600,
        unit: 'mm',
        bindings: [
          { target: 'regionRadius', regionId: exB },
          { target: 'regionRadius', regionId: exA },
        ],
      },
    };
    useStore.setState({ model: m0 });

    s().placeRevolve();
    const rev = Object.values(s().model.revolves)[0] as RevolveSolid;
    const placed = Object.values(rev.variables ?? {});
    expect(placed).toHaveLength(1);
    expect(placed[0].name).toBe('Canopy radius');
    expect(placed[0].value).toBeCloseTo(2600, 2);
    expect(placed[0].bindings).toEqual(
      expect.arrayContaining([
        { target: 'sectionRadius', sectionIndex: 1 },
        { target: 'sectionRadius', sectionIndex: 0 },
      ]),
    );
    expect(placed[0].bindings).toHaveLength(2);
  });

  it('carries a variable-driven parallel link — each placed instance is parametric (v47)', () => {
    s().addRevolveSpace();
    // A vertical trunk rectangle: left edge at x=500 (reference), right at
    // x=1500 (dependent) — "link to edge" distance = the trunk's radial extent.
    const ex = drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
    const edges = profileEdges(s().model, s().model.extrusions[ex].outerProfileId);
    const left = edges.find((e) => e.start[0] === 500 && e.end[0] === 500)!;
    const right = edges.find((e) => e.start[0] === 1500 && e.end[0] === 1500)!;
    const m0 = structuredClone(s().model);
    m0.links['lk-src'] = {
      id: 'lk-src',
      type: 'parallelOffset',
      referenceEdgeId: left.id,
      dependentEdgeId: right.id,
      distance: 1000,
      side: 'left',
    };
    useStore.setState({ model: m0 });

    const varId = s().addVariable(
      { kind: 'model' },
      { target: 'linkDistance', linkId: 'lk-src' },
      'Trunk diameter',
    )!;
    expect(s().model.variables![varId].value).toBe(1000); // seeded
    expect(s().model.links['lk-src'].distanceVariable).toEqual({ varId }); // model scope: no ownerId

    s().placeRevolve();
    const rev = Object.values(s().model.revolves)[0] as RevolveSolid;
    const placedVar = Object.values(rev.variables ?? {}).find((v) =>
      v.bindings.some((b) => b.target === 'linkDistance'),
    )!;
    expect(placedVar).toBeTruthy();
    const placedBinding = placedVar.bindings.find((b) => b.target === 'linkDistance')!;
    expect(placedBinding.target === 'linkDistance' && placedBinding.linkId).not.toBe('lk-src');

    // The carried link lives in the TARGET model, pointing at placed profile
    // edges, with the back-ref re-homed to the placed solid.
    const linkId = placedBinding.target === 'linkDistance' ? placedBinding.linkId : '';
    const placedLink = s().model.links[linkId];
    expect(placedLink).toBeTruthy();
    expect(placedLink.distanceVariable).toEqual({ ownerId: rev.id, varId: placedVar.id });
    const placedEdgeIds = new Set(s().model.profiles[rev.sections[0].profileId].edgeIds);
    expect(placedEdgeIds.has(placedLink.referenceEdgeId)).toBe(true);
    expect(placedEdgeIds.has(placedLink.dependentEdgeId)).toBe(true);

    // The money shot: driving the variable moves the placed profile edge — the
    // solver holds the dependent at the variable's distance from the reference.
    s().setVariableValue({ kind: 'revolve', id: rev.id }, placedVar.id, 800);
    const dep = s().model.edges[placedLink.dependentEdgeId];
    expect(Math.abs(dep.start[0] - 500)).toBeCloseTo(800, 3);
    expect(Math.abs(dep.end[0] - 500)).toBeCloseTo(800, 3);
  });

  it('skips a region that straddles the axis', () => {
    s().addRevolveSpace();
    drawRegion([[-400, 3000], [400, 3000], [400, 4000], [-400, 4000]]); // crosses x = 0
    drawRegion([[500, 0], [1500, 0], [1500, 1000], [500, 1000]]); // valid
    s().placeRevolve();
    const revolves = Object.values(s().model.revolves) as RevolveSolid[];
    expect(revolves).toHaveLength(1);
    expect(revolves[0].sections).toHaveLength(1);
  });

  it('does nothing but notify when no region is placeable', () => {
    const source = s().activeSpaceId;
    const rid = s().addRevolveSpace();
    drawRegion([[-400, 0], [400, 0], [400, 1000], [-400, 1000]]); // straddler only
    s().placeRevolve();
    expect(s().activeSpaceId).toBe(rid); // stayed in the revolve space
    expect(s().notice).toMatch(/axis/i);
    expect(Object.keys(s().inactiveSpaceData[source].model.revolves)).toHaveLength(0);
  });
});

describe('live instances (v49): editor edits propagate on space switch', () => {
  /** Editor with a linked trunk (left edge reference, right edge dependent) + a distance variable. */
  const editorWithLinkedTrunk = () => {
    const rid = s().addRevolveSpace();
    const ex = drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
    const edges = profileEdges(s().model, s().model.extrusions[ex].outerProfileId);
    const left = edges.find((e) => e.start[0] === 500 && e.end[0] === 500)!;
    const right = edges.find((e) => e.start[0] === 1500 && e.end[0] === 1500)!;
    const m0 = structuredClone(s().model);
    m0.links['lk-src'] = {
      id: 'lk-src',
      type: 'parallelOffset',
      referenceEdgeId: left.id,
      dependentEdgeId: right.id,
      distance: 1000,
      side: 'left',
    };
    useStore.setState({ model: m0 });
    const varId = s().addVariable({ kind: 'model' }, { target: 'linkDistance', linkId: 'lk-src' }, 'Trunk diameter')!;
    return { rid, varId };
  };

  it('adding a region / deleting a variable in the editor rebuilds the instance', () => {
    const source = s().activeSpaceId;
    const { rid, varId } = editorWithLinkedTrunk();
    s().placeRevolve();
    expect(s().activeSpaceId).toBe(source);
    const rev = Object.values(s().model.revolves)[0] as RevolveSolid;
    expect(rev.source).toEqual({ spaceId: rid, rev: expect.any(String) });
    const rev0 = rev.source!.rev;
    const edgeCount0 = Object.keys(s().model.edges).length;

    // Editor: one more region + the variable removed.
    s().switchSpace(rid);
    drawRegion([[200, 2000], [900, 2000], [900, 2600], [200, 2600]]);
    s().deleteVariable({ kind: 'model' }, varId);
    s().switchSpace(source); // ← sync runs here

    const synced = s().model.revolves[rev.id];
    expect(synced.sections).toHaveLength(2); // the new region arrived
    expect(synced.variables).toBeUndefined(); // the deleted variable is gone everywhere
    expect(synced.source!.rev).not.toBe(rev0);
    expect(synced.axisOrigin).toEqual([0, 0]); // instance transform untouched
    // Old profiles/edges were torn out, not leaked: net growth = the new
    // section's 4 edges only.
    expect(Object.keys(s().model.edges).length).toBe(edgeCount0 + 4);
    for (const sec of synced.sections) expect(s().model.profiles[sec.profileId]).toBeTruthy();
  });

  it('a definition change keeps each instance\'s own variable values', () => {
    const source = s().activeSpaceId;
    const { rid, varId } = editorWithLinkedTrunk();
    s().placeRevolve();
    const rev = Object.values(s().model.revolves)[0] as RevolveSolid;
    s().setVariableValue({ kind: 'revolve', id: rev.id }, varId, 800); // this copy's own trunk

    // Editor: change the sweep — a definition-level property.
    s().switchSpace(rid);
    s().setSpaceRevolveAngle(rid, 270);
    s().switchSpace(source); // ← sync

    const synced = s().model.revolves[rev.id];
    expect(synced.sweepAngle).toBeCloseTo((270 * Math.PI) / 180, 9); // definition sweep applied
    const v = synced.variables![varId];
    expect(v.value).toBe(800); // the instance's own value survived the rebuild
    // ...and still drives the rebuilt link/edge through the solver.
    const b = v.bindings.find((x) => x.target === 'linkDistance')!;
    const link = s().model.links[b.target === 'linkDistance' ? b.linkId : ''];
    expect(link.distanceVariable).toEqual({ ownerId: rev.id, varId });
    const dep = s().model.edges[link.dependentEdgeId];
    expect(Math.abs(dep.start[0] - 500)).toBeCloseTo(800, 3);
  });

  it('a rebuild keeps a MOVED instance aligned with its axis (no off-axis ring)', () => {
    // Regression: syncPlacedRevolves rebuilds the profile in the editor's
    // canonical frame (axis at x=0). A moved instance carries its transform on
    // axisOrigin/axisDir — the rebuild must re-place the fresh profile there, or
    // it revolves an off-axis profile and collapses to a thin ring.
    const source = s().activeSpaceId;
    const { rid } = editorWithLinkedTrunk();
    s().placeRevolve();
    const rev0 = Object.values(s().model.revolves)[0] as RevolveSolid;
    // Radial offsets (horizontal distance to the axis) BEFORE the move — the
    // trunk profile sits at x[500,1500], axis x=0 → radial 500..1500.
    const radialOf = (r: RevolveSolid) =>
      profileEdges(s().model, r.sections[0].profileId)
        .flatMap((e) => [e.start[0], e.end[0]])
        .map((x) => Math.abs(x - r.axisOrigin[0]));
    const before = radialOf(rev0);
    expect(Math.min(...before)).toBeCloseTo(500, 3);
    expect(Math.max(...before)).toBeCloseTo(1500, 3);

    // Simulate a move: translate the instance (axisOrigin + its profile edges
    // travel together, exactly as transformSelection does for a translate).
    const delta = [10000, 5000];
    const m1 = structuredClone(s().model);
    const r1 = m1.revolves[rev0.id];
    r1.axisOrigin = [r1.axisOrigin[0] + delta[0], r1.axisOrigin[1] + delta[1]];
    for (const eid of m1.profiles[r1.sections[0].profileId].edgeIds) {
      const e = m1.edges[eid];
      e.start = [e.start[0] + delta[0], e.start[1] + delta[1]];
      e.end = [e.end[0] + delta[0], e.end[1] + delta[1]];
    }
    useStore.setState({ model: m1 });

    // Edit the editor to force a rebuild, then sync.
    s().switchSpace(rid);
    s().setSpaceRevolveAngle(rid, 270);
    s().switchSpace(source);

    const synced = s().model.revolves[rev0.id];
    const after = radialOf(synced);
    // The rebuilt profile keeps the SAME radial offsets from its moved axis —
    // NOT flung out to ~8500..9500 (canonical profile vs moved axis = the ring).
    expect(Math.min(...after)).toBeCloseTo(500, 2);
    expect(Math.max(...after)).toBeCloseTo(1500, 2);
  });

  it('a matching definition does not rebuild (hash short-circuit)', () => {
    const source = s().activeSpaceId;
    const { rid } = editorWithLinkedTrunk();
    s().placeRevolve();
    const rev = Object.values(s().model.revolves)[0] as RevolveSolid;
    const profileIds0 = rev.sections.map((x) => x.profileId);
    s().switchSpace(rid); // editor untouched
    s().switchSpace(source);
    const synced = s().model.revolves[rev.id];
    expect(synced.sections.map((x) => x.profileId)).toEqual(profileIds0); // no churn
  });
});
