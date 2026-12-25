// @vitest-environment jsdom
/**
 * Object Editor elevation tilt gesture (v59, stage 3): the pure
 * pivot+angle → `Extrusion.tilt` conversion (`elevationTiltSpec`), the
 * corner/datum snap helper (`snapElevationPoint`), and the 2-click
 * store-level gesture (pivot → angle) driven through the real assembled
 * store, mirroring tests/objectElevation.test.ts's pattern.
 */
import './ui/indexedDBStub';
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  emptyModel,
  createPolygonProfile,
  elevationTiltSpec,
  snapElevationPoint,
  buildElevationScene,
  type SceneModel,
} from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();

const drawRegion = (pts: [number, number][]): string => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  return Object.keys(s().model.extrusions).filter((id) => !before.has(id))[0];
};

const fixture = (): { m: SceneModel; exId: string } => {
  const m = emptyModel();
  const outer = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'Solid');
  m.extrusions['ex'] = {
    id: 'ex',
    name: 'Solid',
    type: 'extrudeRegion',
    outerProfileId: outer,
    holeProfileIds: [],
    height: 500,
  };
  return { m, exId: 'ex' };
};

describe('elevationTiltSpec', () => {
  it('front: pivot h becomes world X, missing Y defaults to the profile centroid', () => {
    const { m, exId } = fixture();
    const spec = elevationTiltSpec(m, exId, 'front', [200, 150], Math.PI / 6)!;
    expect(spec.pivot).toEqual([200, 500]); // centroid Y of the 1000x1000 square
    expect(spec.pivotZ).toBe(150); // baseZ 0 → pivotZ = z - baseZ
    expect(spec.axisDir).toEqual([0, 1]);
    expect(spec.angle).toBeCloseTo(Math.PI / 6, 9);
  });

  it('side: pivot h becomes world Y, missing X defaults to the profile centroid, axis is negated-X', () => {
    const { m, exId } = fixture();
    const spec = elevationTiltSpec(m, exId, 'side', [300, 150], 0.2)!;
    expect(spec.pivot).toEqual([500, 300]); // centroid X, then the clicked h as Y
    expect(spec.axisDir).toEqual([-1, 0]);
  });

  it('pivotZ is relative to the base plane (storey elevation + baseOffset)', () => {
    const { m, exId } = fixture();
    m.extrusions[exId].baseOffset = 1000;
    const spec = elevationTiltSpec(m, exId, 'front', [0, 1150], 0.1)!;
    expect(spec.pivotZ).toBe(150); // z(1150) - baseZ(1000)
  });

  it('returns null for a missing extrusion', () => {
    const m = emptyModel();
    expect(elevationTiltSpec(m, 'nope', 'front', [0, 0], 0.1)).toBeNull();
  });
});

describe('snapElevationPoint', () => {
  const scene = () => {
    const { m, exId } = fixture();
    return { scene: buildElevationScene(m, 'front'), exId, m };
  };

  it('snaps onto the target member\'s nearest corner within tolerance', () => {
    const { scene: sc, exId } = scene();
    // Member box is [0,1000] x [0,500] (h x z) at this height.
    const snapped = snapElevationPoint(sc, exId, [995, 490], 50);
    expect(snapped).toEqual([1000, 500]);
  });

  it('snaps onto a datum line, projecting only the perpendicular coordinate', () => {
    const { m, exId } = fixture();
    m.referencePlanes = { d1: { id: 'd1', name: 'D', normal: 'z', offset: 260 } };
    const sc = buildElevationScene(m, 'front');
    void exId;
    const snapped = snapElevationPoint(sc, exId, [123, 270], 20);
    expect(snapped).toEqual([123, 260]); // h unchanged, z snapped to the datum
  });

  it('falls back to the raw point when nothing is within tolerance', () => {
    const { scene: sc, exId } = scene();
    const far: [number, number] = [5000, 5000];
    expect(snapElevationPoint(sc, exId, far, 50)).toEqual(far);
  });
});

describe('objectTilt store gesture (2-click: pivot -> angle)', () => {
  it('is a no-op in the top (plan) plane', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().startObjectTilt(ex);
    expect(s().objectTilt).toBeNull();
  });

  it('pivot click then a drag-angle click writes Extrusion.tilt', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().setExtrusionHeight(ex, 500);
    s().setObjectSketchPlane('front');

    s().startObjectTilt(ex);
    expect(s().objectTilt).toMatchObject({ extrusionId: ex, plane: 'front', stage: 'pivot' });

    s().addObjectTiltPoint([0, 0]); // pivot at the base-left corner
    expect(s().objectTilt).toMatchObject({ stage: 'angle', pivot: [0, 0] });

    // Drag to (100, 100): atan2(100, 100) = 45°.
    s().addObjectTiltPoint([100, 100]);
    expect(s().objectTilt).toBeNull(); // command ends on the 2nd (angle) click

    const tilt = s().model.extrusions[ex].tilt!;
    expect(tilt).toBeDefined();
    expect(tilt.angle).toBeCloseTo(Math.PI / 4, 6);
    expect(tilt.axisDir).toEqual([0, 1]);
  });

  it('typed angle (keyboard) overrides the live drag, unbounded', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().setObjectSketchPlane('front');
    s().startObjectTilt(ex);
    s().addObjectTiltPoint([0, 0]);
    s().setObjectTiltAngle(150); // past 90° — a solid leaning onto its back is valid
    s().commitObjectTilt();
    expect(s().model.extrusions[ex].tilt!.angle).toBeCloseTo((150 * Math.PI) / 180, 6);
  });

  it('typing 0° clears the tilt (stays plumb / removes an existing one)', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().setObjectSketchPlane('front');
    s().setExtrusionTilt(ex, { pivot: [500, 500], pivotZ: 0, axisDir: [0, 1], angle: 0.5 });

    s().startObjectTilt(ex);
    s().addObjectTiltPoint([0, 0]);
    s().setObjectTiltAngle(0);
    s().commitObjectTilt();
    expect(s().model.extrusions[ex].tilt).toBeUndefined();
  });

  it('cancelObjectTilt leaves the model untouched', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().setObjectSketchPlane('front');
    s().startObjectTilt(ex);
    s().addObjectTiltPoint([0, 0]);
    s().cancelObjectTilt();
    expect(s().objectTilt).toBeNull();
    expect(s().model.extrusions[ex].tilt).toBeUndefined();
  });
});
