/**
 * P3-T3/T8 — appearance resolution: each precedence tier (view ▸ entity ▸ layer
 * ▸ pen-table default), entity inheritance (edge → profile → extrusion), and the
 * v6→v7 migration round-trip.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  makeId,
  resolveAppearance,
  resolveMaterial,
  deserializeModel,
  serializeModel,
  modelDashPattern,
  dashSegmentsAlong,
  type SceneModel,
  type Id,
} from '../src/core/index';

/** A model with one square extrusion; returns its ids. */
const withSolid = (): { m: SceneModel; exId: Id; profileId: Id; edge: Id } => {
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
  return { m, exId, profileId, edge: m.profiles[profileId].edgeIds[0] };
};

describe('resolveAppearance precedence (P3-T3)', () => {
  it('tier 4: a ByLayer edge falls back to the pen-table default (medium)', () => {
    const { m, edge } = withSolid();
    const a = resolveAppearance(m, edge);
    expect(a.weight).toBe(m.pens['pen-medium'].weight);
    expect(a.color).toBe(m.pens['pen-medium'].color);
  });

  it('tier 2: extrusion penId < profile penId < edge penId', () => {
    const { m, exId, profileId, edge } = withSolid();
    m.extrusions[exId].penId = 'pen-heavy';
    expect(resolveAppearance(m, edge).weight).toBe(m.pens['pen-heavy'].weight);

    m.profiles[profileId].penId = 'pen-fine';
    expect(resolveAppearance(m, edge).weight).toBe(m.pens['pen-fine'].weight); // profile beats extrusion

    m.edges[edge].penId = 'pen-extra';
    expect(resolveAppearance(m, edge).weight).toBe(m.pens['pen-extra'].weight); // edge beats profile
  });

  it('tier 1: a view override beats entity assignment (same edge, two looks)', () => {
    const { m, edge } = withSolid();
    m.edges[edge].penId = 'pen-fine';
    const plan = resolveAppearance(m, edge, null);
    const section = resolveAppearance(m, edge, {
      overrides: { byEntity: { [edge]: { penId: 'pen-heavy' } } },
    });
    expect(plan.weight).toBe(m.pens['pen-fine'].weight);
    expect(section.weight).toBe(m.pens['pen-heavy'].weight);
    expect(plan.weight).not.toBe(section.weight); // the requirement: differs per view
  });

  it('a view delta can override individual attributes + hide', () => {
    const { m, edge } = withSolid();
    const a = resolveAppearance(m, edge, {
      overrides: { byEntity: { [edge]: { weight: 1.2, color: '#ff0000', hidden: true } } },
    });
    expect(a.weight).toBe(1.2);
    expect(a.color).toBe('#ff0000');
    expect(a.hidden).toBe(true);
  });

  it('line type is a separate element attribute (edge ▸ profile ▸ extrusion), default solid', () => {
    const { m, exId, profileId, edge } = withSolid();
    expect(resolveAppearance(m, edge).lineType.id).toBe('line-solid'); // no override → solid

    m.extrusions[exId].lineTypeId = 'line-dashed';
    expect(resolveAppearance(m, edge).lineType.id).toBe('line-dashed'); // inherits the solid

    m.profiles[profileId].lineTypeId = 'line-dotted';
    expect(resolveAppearance(m, edge).lineType.id).toBe('line-dotted'); // profile beats extrusion

    m.edges[edge].lineTypeId = 'line-center';
    const resolved = resolveAppearance(m, edge).lineType;
    expect(resolved.id).toBe('line-center'); // edge beats profile
    expect(resolved.segments.length).toBe(2); // centre line = long + short (multi-segment)

    // …and it's independent of the pen (pen sets only colour + weight).
    m.edges[edge].penId = 'pen-heavy';
    const a = resolveAppearance(m, edge);
    expect(a.weight).toBe(m.pens['pen-heavy'].weight);
    expect(a.lineType.id).toBe('line-center');
  });

  it('v13→v14 migration strips the legacy lineType off a saved pen', () => {
    const { m } = withSolid();
    // Simulate an old file whose pens still carry a lineType field.
    const legacy = JSON.parse(serializeModel(m));
    legacy.pens['pen-medium'].lineType = 'dashed';
    const loaded = deserializeModel(JSON.stringify(legacy));
    expect('lineType' in loaded.pens['pen-medium']).toBe(false);
  });

  it('v14→v15 migration maps an element lineType enum onto a seeded lineTypeId', () => {
    const { m, edge } = withSolid();
    const legacy = JSON.parse(serializeModel(m));
    legacy.version = 14;
    legacy.edges[edge].lineType = 'dashed'; // old v14 element-level enum
    delete legacy.lineTypes; // pre-v15 files have no line-type table
    const loaded = deserializeModel(JSON.stringify(legacy));
    expect(loaded.lineTypes['line-dashed']).toBeDefined(); // seeded table
    expect(loaded.edges[edge].lineTypeId).toBe('line-dashed'); // enum → id
    expect('lineType' in loaded.edges[edge]).toBe(false); // stale field dropped
    expect(resolveAppearance(loaded, edge).lineType.id).toBe('line-dashed');
  });

  it('resolveMaterial falls back to the default material', () => {
    const { m, exId } = withSolid();
    expect(resolveMaterial(m, exId).id).toBe('mat-default');
    m.extrusions[exId].materialId = 'mat-default';
    expect(resolveMaterial(m, exId).color).toBe(m.materials['mat-default'].color);
  });

  it('modelDashPattern returns the full multi-segment pattern (model-mm)', () => {
    const { m } = withSolid();
    // The seeded centre line has two segments (long + short); the screen pattern
    // keeps all of them, unlike the single-dash modelDash approximation.
    const center = m.lineTypes['line-center'];
    const pattern = modelDashPattern(center);
    expect(pattern.length).toBe(center.segments.length * 2); // dash+gap per segment
    expect(pattern.length).toBeGreaterThan(2); // genuinely multi-segment
    expect(modelDashPattern(m.lineTypes['line-solid'])).toEqual([]); // solid → no pattern
  });

  it('modelDashPattern scales a paper line type by the drawing scale, leaving model lengths alone (P7-T25)', () => {
    const { m } = withSolid();
    // `line-dashed` is paper-scale (1.5 mm dash / 1 mm gap). On screen the dash
    // rhythm must be paper-true: paper-mm × drawing scale = model-mm, exactly like
    // the pen weight. So it tracks the scale instead of a hardcoded 100.
    const paper = m.lineTypes['line-dashed'];
    expect(modelDashPattern(paper)).toEqual([150, 100]); // default scale-less fallback (1:100)
    expect(modelDashPattern(paper, 50)).toEqual([75, 50]); // 1:50 → thinner rhythm
    expect(modelDashPattern(paper, 200)).toEqual([300, 200]); // 1:200 → coarser rhythm

    // A model-scale line type's dash lengths are real model-mm — invariant to the
    // drawing scale (only the paper branch scales).
    const modelLine = { segments: [{ dash: 300, gap: 200 }], scale: 'model' as const, round: 0 };
    expect(modelDashPattern(modelLine, 50)).toEqual([300, 200]);
    expect(modelDashPattern(modelLine, 200)).toEqual([300, 200]);
  });

  describe('dashSegmentsAlong (P7-T7 CPU dash tessellation)', () => {
    it('a solid (empty) pattern yields the single original segment', () => {
      expect(dashSegmentsAlong([0, 0], [100, 0], [])).toEqual([[[0, 0], [100, 0]]]);
    });

    it('splits a horizontal edge into the on-dashes of the pattern', () => {
      // pattern: 10 on, 10 off → dashes at [0,10], [20,30], [40,50] over a 50-long edge.
      const segs = dashSegmentsAlong([0, 0], [50, 0], [10, 10]);
      expect(segs).toEqual([
        [[0, 0], [10, 0]],
        [[20, 0], [30, 0]],
        [[40, 0], [50, 0]],
      ]);
    });

    it('clips the final dash to the edge end (partial last dash)', () => {
      const segs = dashSegmentsAlong([0, 0], [25, 0], [10, 10]);
      // 0–10 on, 10–20 off, 20–25 on (clipped from 30).
      expect(segs[segs.length - 1]).toEqual([[20, 0], [25, 0]]);
    });

    it('respects the cap and draws the tail solid so no length is lost', () => {
      const segs = dashSegmentsAlong([0, 0], [1000, 0], [1, 1], 4);
      expect(segs.length).toBeLessThanOrEqual(5); // capped (+ at most one tail)
      const last = segs[segs.length - 1];
      expect(last[1]).toEqual([1000, 0]); // the tail reaches the edge end
    });

    it('a zero-length edge produces nothing', () => {
      expect(dashSegmentsAlong([5, 5], [5, 5], [10, 10])).toEqual([]);
    });
  });

  it('migration v6→v7: a file with no pens loads the seeded set + round-trips', () => {
    const v6 = JSON.stringify({
      version: 6,
      edges: {},
      profiles: {},
      parameters: {},
      links: {},
      extrusions: {},
      groups: {},
      layers: {},
      levels: { 'level-0': { id: 'level-0', name: 'Level 0', elevation: 0 } },
      references: {},
      terrains: {},
    });
    const loaded = deserializeModel(v6);
    expect(loaded.pens['pen-medium']).toBeDefined();
    expect(loaded.materials['mat-default']).toBeDefined();
    const round = deserializeModel(serializeModel(loaded));
    expect(round.pens).toEqual(loaded.pens);
  });
});
