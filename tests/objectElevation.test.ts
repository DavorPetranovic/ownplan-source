// @vitest-environment jsdom
/**
 * Object-editor elevation scene assembly (v57, stage 2): `buildElevationScene`
 * projects members into the Front (XZ) / Side (YZ) plane and turns reference
 * planes into datum lines with the right orientation per view. Pure — this is the
 * canvas-free half of the elevation overlay.
 */
import './ui/indexedDBStub';
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { buildElevationScene, elevationPickCandidates } from '@core/index';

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

describe('buildElevationScene', () => {
  it('is empty for the top (plan) plane', () => {
    s().addObjectSpace();
    drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    const scene = buildElevationScene(s().model, 'top');
    expect(scene.segments).toHaveLength(0);
    expect(scene.bounds).toBeNull();
  });

  it('projects an extrusion into the Front elevation (X horizontal, Z vertical)', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().setExtrusionHeight(ex, 500);
    const scene = buildElevationScene(s().model, 'front');
    expect(scene.segments.length).toBeGreaterThan(0);
    expect(scene.bounds).toEqual({ hMin: 0, hMax: 1000, zMin: 0, zMax: 500 });
    // A per-member pick box mirrors the extrusion's projected extent.
    expect(scene.members).toHaveLength(1);
    expect(scene.members[0]).toMatchObject({ id: ex, kind: 'extrusion', hMin: 0, hMax: 1000, zMin: 0, zMax: 500 });
  });

  it('reflects a member Z offset in the elevation', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().setExtrusionHeight(ex, 500);
    s().setMemberOffset(ex, 'z', 300);
    const scene = buildElevationScene(s().model, 'front');
    expect(scene.bounds).toEqual({ hMin: 0, hMax: 1000, zMin: 300, zMax: 800 });
  });

  it('shows a Z datum as a horizontal line in both elevations', () => {
    s().addObjectSpace();
    drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    const plane = s().addReferencePlane('z', 450)!;
    for (const view of ['front', 'side'] as const) {
      const d = buildElevationScene(s().model, view).datums;
      expect(d).toHaveLength(1);
      expect(d[0]).toMatchObject({ id: plane, orient: 'h', at: 450 });
    }
  });

  it('shows a face datum as a vertical line only in its perpendicular view', () => {
    s().addObjectSpace();
    drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().addReferencePlane('x', 200); // an X-normal face datum

    const front = buildElevationScene(s().model, 'front').datums;
    expect(front).toHaveLength(1);
    expect(front[0]).toMatchObject({ orient: 'v', at: 200 });

    // In the Side (YZ) view an X-normal plane is parallel to the view — not a line.
    expect(buildElevationScene(s().model, 'side').datums).toHaveLength(0);
  });
});

describe('elevationPickCandidates (elevation picker)', () => {
  it('ranks a datum line above a member, and tracks the hovered face', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().setExtrusionHeight(ex, 500);
    const plane = s().addReferencePlane('z', 250)!; // horizontal datum mid-member

    // Over the bottom half → a member candidate with face 'bottom'.
    let cands = elevationPickCandidates(s().model, 'front', [500, 100], 10);
    expect(cands[0].candidate).toMatchObject({ kind: 'elevMember', id: ex, face: 'bottom' });

    // Over the top half → face 'top'.
    cands = elevationPickCandidates(s().model, 'front', [500, 400], 10);
    expect(cands[0].candidate).toMatchObject({ kind: 'elevMember', id: ex, face: 'top' });

    // Right on the datum line (z≈250) → the datum out-ranks the member under it.
    cands = elevationPickCandidates(s().model, 'front', [500, 250], 10);
    expect(cands[0].candidate).toMatchObject({ kind: 'datum', id: plane });
    expect(cands.some((c) => c.candidate.kind === 'elevMember')).toBe(true);
  });
});

describe('datum "Link to member" gesture (commitPick)', () => {
  it('arms from the datum and links the picked member face', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().setExtrusionHeight(ex, 500);
    const plane = s().addReferencePlane('z', 700)!;

    s().beginDatumLink(plane);
    expect(s().datumLinkSource).toBe(plane);
    // Simulate the hover machine resolving a member top-face pick, then commit.
    useStore.setState({
      hover: { candidates: [{ kind: 'elevMember', id: ex, memberKind: 'extrusion', face: 'top' }], index: 0, screen: [0, 0], listVisible: false },
    });
    s().commitPick(false, 0, 0);
    expect(s().datumLinkSource).toBeNull();
    // Top face → the extrusion height is driven so its top reaches the datum.
    expect(s().model.extrusions[ex].height).toBe(700);
  });
});
