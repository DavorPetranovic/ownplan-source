/**
 * G13 plan print parity, render side: the export commands precompute the
 * hidden-line projections the pure emitters cannot (precomputePlanProjections)
 * and read the plan cut switch from the display (planPrintOptionsFor).
 */
import { describe, it, expect } from 'vitest';
import { emptyModel, createPolygonProfile, makeId, sheetToSvg, sheetsToPdf, PROJECTION_INK, type SceneModel, type Id } from '../src/core/index';
import { precomputePlanProjections, planPrintOptionsFor, issuePlanPrintOptions } from '@render/projection/planExport';
import { useDisplayPrefs } from '@state/displayPrefs';

const tiltedModel = (): { m: SceneModel; ex: Id; sheetId: Id } => {
  const m = emptyModel();
  const pid = createPolygonProfile(m, [[0, 0], [2000, 0], [2000, 1000], [0, 1000]], 'P');
  const ex = makeId('extrusion');
  m.extrusions[ex] = {
    id: ex,
    name: 'Tilted',
    type: 'extrudeRegion',
    outerProfileId: pid,
    holeProfileIds: [],
    height: 2000,
    tilt: { pivot: [0, 0], pivotZ: 0, axisDir: [1, 0], angle: 0.3 },
  };
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 50 };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = {
    id: sheetId,
    name: 'A-101',
    size: 'A1',
    viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 500, h: 350 } } },
    titleBlock: { project: 'Test', drawingNo: 'A-101' },
  };
  return { m, ex, sheetId };
};

describe('precomputePlanProjections', () => {
  it('projects each projected solid of the placed plan views once, by job id', () => {
    const { m, ex, sheetId } = tiltedModel();
    const segs = precomputePlanProjections(m, [sheetId]);
    expect(Object.keys(segs)).toEqual([ex]);
    expect(segs[ex].length).toBeGreaterThanOrEqual(4 * 4); // at least the four sides
    // Fed to both emitters, the projection prints.
    const svg = sheetToSvg(m, sheetId, undefined, undefined, { planProjections: segs });
    expect(svg).toContain(`<g stroke="${PROJECTION_INK}" stroke-width="0.18"`);
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId], undefined, undefined, { planProjections: segs }));
    expect(pdf).toContain('0.278 0.333 0.412 RG');
  });

  it('a sheet without plan views projects nothing', () => {
    const { m, sheetId } = tiltedModel();
    m.sheets[sheetId].viewports = {};
    expect(precomputePlanProjections(m, [sheetId])).toEqual({});
  });
});

describe('planPrintOptionsFor', () => {
  it("follows the display's plan cut switch", () => {
    const { m, sheetId } = tiltedModel();
    const before = useDisplayPrefs.getState().planCut;
    try {
      useDisplayPrefs.setState({ planCut: true });
      expect(planPrintOptionsFor(m, [sheetId]).planCut).toBe(true);
      useDisplayPrefs.setState({ planCut: false });
      expect(planPrintOptionsFor(m, [sheetId]).planCut).toBe(false);
    } finally {
      useDisplayPrefs.setState({ planCut: before });
    }
  });
});

describe('issuePlanPrintOptions', () => {
  it('publishes without the plan cut whatever the display shows (review 5)', () => {
    const { m, ex, sheetId } = tiltedModel();
    const before = useDisplayPrefs.getState().planCut;
    try {
      useDisplayPrefs.setState({ planCut: true });
      const opts = issuePlanPrintOptions(m, [sheetId]);
      expect(opts.planCut).toBe(false);
      expect(Object.keys(opts.planProjections ?? {})).toEqual([ex]);
    } finally {
      useDisplayPrefs.setState({ planCut: before });
    }
  });
});
