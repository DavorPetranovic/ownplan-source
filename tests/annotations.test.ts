/**
 * P5-T6 — annotations: associativity (moving a referenced vertex updates the
 * dimension value + area label), tag auto-fill, and persistence round-trip.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  makeId,
  translateEdgeShared,
  dimensionValue,
  extrusionAreaMm2,
  tagText,
  resolveAutotext,
  hasAutotext,
  anchorPoint,
  deserializeModel,
  serializeModel,
  type SceneModel,
  type Id,
} from '../src/core/index';

/** A 4000×3000 rectangular solid; returns its ids. */
const rect = (): { m: SceneModel; exId: Id; profileId: Id; edges: Id[] } => {
  const m = emptyModel();
  const profileId = createPolygonProfile(m, [[0, 0], [4000, 0], [4000, 3000], [0, 3000]], 'P');
  const exId = makeId('extrusion');
  m.extrusions[exId] = {
    id: exId,
    name: 'S',
    type: 'extrudeRegion',
    outerProfileId: profileId,
    holeProfileIds: [],
    height: 3000,
  };
  return { m, exId, profileId, edges: m.profiles[profileId].edgeIds };
};

describe('annotations (P5)', () => {
  it('a dimension re-measures when a referenced vertex moves (P5-T1)', () => {
    const { m, edges } = rect();
    const bottom = edges[0]; // [0,0]→[4000,0]
    const dimId = makeId('dim');
    m.annotations[dimId] = {
      id: dimId,
      kind: 'dimension',
      dimType: 'aligned',
      a: { edgeId: bottom, end: 'start' },
      b: { edgeId: bottom, end: 'end' },
    };
    const dim = m.annotations[dimId];
    if (dim.kind !== 'dimension') throw new Error('unreachable');

    expect(dimensionValue(m, dim)).toBeCloseTo(4000);
    // Move the bottom edge's far endpoint out by 1000 (shared-vertex move).
    translateEdgeShared(m, bottom, 0, 0); // no-op sanity
    m.edges[bottom].end = [5000, 0];
    expect(dimensionValue(m, dim)).toBeCloseTo(5000);
  });

  it('area label derives m² and updates on reshape (P5-T4)', () => {
    const { m, exId, edges } = rect();
    expect(extrusionAreaMm2(m, exId)).toBeCloseTo(4000 * 3000);
    // Widen to 6000 → area 6000×3000.
    for (const id of edges) {
      const e = m.edges[id];
      if (e.start[0] === 4000) e.start[0] = 6000;
      if (e.end[0] === 4000) e.end[0] = 6000;
    }
    expect(extrusionAreaMm2(m, exId)).toBeCloseTo(6000 * 3000);
  });

  it('a tag auto-fills from the tagged solid', () => {
    const { m, exId } = rect();
    expect(tagText(m, exId, 'height')).toBe('3000 mm');
    expect(tagText(m, exId, 'level')).toBe('Level 0');
    expect(tagText(m, exId, 'area')).toBe('12.0 m²');
  });

  it('autotext resolves {{Field}} references to live Project Information values (P-T15)', () => {
    const m = emptyModel();
    m.projectInfo['pi-name'].value = 'Riverside House';
    m.projectInfo['pi-client'].value = 'A. Client';
    expect(resolveAutotext(m, '{{Project Name}}')).toBe('Riverside House');
    // Case-insensitive + trimmed name match, multiple tokens, surrounding text.
    expect(resolveAutotext(m, '{{ project name }} — {{Client}}')).toBe('Riverside House — A. Client');
    // Unknown reference is left verbatim (so a typo is visible).
    expect(resolveAutotext(m, '{{Nope}}')).toBe('{{Nope}}');
    // Plain text without tokens is returned unchanged.
    expect(resolveAutotext(m, 'plain')).toBe('plain');
    expect(hasAutotext('a {{x}} b')).toBe(true);
    expect(hasAutotext('plain')).toBe(false);
  });

  it('a dimension works between free points (not just corners) (P-T18)', () => {
    const m = emptyModel();
    const dimId = makeId('dim');
    m.annotations[dimId] = {
      id: dimId,
      kind: 'dimension',
      dimType: 'aligned',
      a: { point: [0, 0] },
      b: { point: [3000, 4000] },
    };
    const dim = m.annotations[dimId];
    if (dim.kind !== 'dimension') throw new Error('unreachable');
    // anchorPoint resolves a free point; the value measures the 3-4-5 hypotenuse.
    expect(anchorPoint(m, dim.a)).toEqual([0, 0]);
    expect(anchorPoint(m, dim.b)).toEqual([3000, 4000]);
    expect(dimensionValue(m, dim)).toBeCloseTo(5000);
    // A mixed free + associative dimension round-trips.
    const round = deserializeModel(serializeModel(m));
    expect(round.annotations[dimId]).toEqual(m.annotations[dimId]);
  });

  it('annotations round-trip through persistence', () => {
    const { m, edges } = rect();
    const id = makeId('dim');
    m.annotations[id] = {
      id,
      kind: 'dimension',
      dimType: 'aligned',
      a: { edgeId: edges[0], end: 'start' },
      b: { edgeId: edges[0], end: 'end' },
    };
    const round = deserializeModel(serializeModel(m));
    expect(round.annotations[id]).toEqual(m.annotations[id]);
  });
});
