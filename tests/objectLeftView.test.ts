// @vitest-environment jsdom
/**
 * The object editor's Left elevation (seen from -X looking toward +X: screen
 * right = world -Y, up = +Z) is the mirror of the Right ('side') view. These
 * tests pin the mirror end to end:
 * 1. draw: a member at +Y sits on the LEFT of a Left view and on the RIGHT of a
 *    Right view; a Y datum mirrors with it;
 * 2. pick: hovering where a Left tile draws a member finds that member;
 * 3. edit: a tilt dragged toward screen-right in a Left tile leans the body
 *    toward screen-right there (world -Y), the pivot lands at the clicked world
 *    Y, and a datum link made in a Left tile picks the face under the cursor.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { tileOrder } from '@state/tileLayout';
import { tileSketchPlane, tileViewpoint } from '@state/slices/tiles';
import {
  buildElevationScene,
  elevationPickCandidates,
  elevationTiltSpec,
  projectExtrusionElevation,
  type MemberElevationBox,
} from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();
const ordered = () => tileOrder(s().tiles.tree).map((id) => s().tiles.tiles[id]);

const drawRegion = (pts: [number, number][]): string => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  return Object.keys(s().model.extrusions).filter((id) => !before.has(id))[0];
};

/** One member at +Y (y 5000..6000) and one at -Y (y -6000..-5000), both x 0..1000. */
const twoMembers = () => {
  s().addObjectSpace();
  const plusY = drawRegion([[0, 5000], [1000, 5000], [1000, 6000], [0, 6000]]);
  const minusY = drawRegion([[0, -6000], [1000, -6000], [1000, -5000], [0, -5000]]);
  s().setExtrusionHeight(plusY, 500);
  s().setExtrusionHeight(minusY, 500);
  return { plusY, minusY };
};

const box = (plane: 'left' | 'side', id: string): MemberElevationBox =>
  buildElevationScene(s().model, plane).members.find((mb) => mb.id === id)!;

const centre = (b: MemberElevationBox): [number, number] => [(b.hMin + b.hMax) / 2, (b.zMin + b.zMax) / 2];

describe('1. Left draws the mirror of Right', () => {
  it('a member at +Y is on the left of a Left view and on the right of a Right view', () => {
    const { plusY, minusY } = twoMembers();
    const leftPlus = box('left', plusY);
    const leftMinus = box('left', minusY);
    expect(leftPlus.hMax).toBeLessThan(leftMinus.hMin);
    expect([leftPlus.hMin, leftPlus.hMax]).toEqual([-6000, -5000]);

    const rightPlus = box('side', plusY);
    const rightMinus = box('side', minusY);
    expect(rightPlus.hMin).toBeGreaterThan(rightMinus.hMax);
    expect([rightPlus.hMin, rightPlus.hMax]).toEqual([5000, 6000]);

    // Up stays world Z in both.
    expect([leftPlus.zMin, leftPlus.zMax]).toEqual([rightPlus.zMin, rightPlus.zMax]);
  });

  it('a Y datum mirrors with the members; a Z datum and an X datum do not change', () => {
    s().addObjectSpace();
    drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().addReferencePlane('y', 700);
    s().addReferencePlane('z', 450);
    s().addReferencePlane('x', 200);
    const left = buildElevationScene(s().model, 'left').datums;
    const right = buildElevationScene(s().model, 'side').datums;
    expect(left.find((d) => d.orient === 'v')!.at).toBe(-700);
    expect(right.find((d) => d.orient === 'v')!.at).toBe(700);
    expect(left.find((d) => d.orient === 'h')!.at).toBe(450);
    // The X datum is parallel to both side views: not a line in either.
    expect(left).toHaveLength(2);
    expect(right).toHaveLength(2);
  });
});

describe('2. picking in a Left tile finds the member drawn there', () => {
  it('the pick at each drawn box centre finds that box, not its mirror twin', () => {
    const { plusY, minusY } = twoMembers();
    for (const id of [plusY, minusY]) {
      const top = elevationPickCandidates(s().model, 'left', centre(box('left', id)), 5)[0];
      expect(top.candidate).toMatchObject({ kind: 'elevMember', id });
    }
  });

  it('hover through the Left tile of a new object editor', () => {
    const { plusY, minusY } = twoMembers();
    const leftTile = ordered().find((t) => tileSketchPlane(s(), t.id) === 'left')!;
    expect(leftTile).toBeDefined();
    const vp = tileViewpoint(s(), leftTile.id);
    const at = { levelId: vp.levelId, viewId: vp.viewId, plane: 'left' as const };
    // Screen-left (h < 0) is world +Y.
    s().updateHoverAt([-5500, 250], 5, [0, 0], at);
    expect(s().hover?.candidates[s().hover!.index]).toMatchObject({ kind: 'elevMember', id: plusY });
    s().updateHoverAt([5500, 250], 5, [0, 0], at);
    expect(s().hover?.candidates[s().hover!.index]).toMatchObject({ kind: 'elevMember', id: minusY });
  });
});

describe('3. edit gestures in a Left tile follow the cursor', () => {
  it('the tilt pivot lands at the clicked world Y and the hinge runs along +X', () => {
    const { plusY } = twoMembers();
    const spec = elevationTiltSpec(s().model, plusY, 'left', [-5000, 0], 0.3)!;
    expect(spec.pivot).toEqual([500, 5000]);
    expect(spec.axisDir).toEqual([1, 0]);
  });

  it('dragging toward screen-right leans the body toward screen-right (world -Y)', () => {
    const { plusY } = twoMembers();
    s().setObjectSketchPlane('left');
    const before = box('left', plusY);
    s().startObjectTilt(plusY);
    expect(s().objectTilt).toMatchObject({ plane: 'left', stage: 'pivot' });
    s().addObjectTiltPoint([before.hMin, before.zMin]); // the base corner on screen-left
    s().addObjectTiltPoint([before.hMin + 100, before.zMin + 100]); // drag up-right: +45 degrees
    const tilt = s().model.extrusions[plusY].tilt!;
    expect(tilt.angle).toBeCloseTo(Math.PI / 4, 6);

    // On screen the corner straight above the hinge swings to the RIGHT (toward
    // the cursor) by height * sin 45, while the hinge corner stays put.
    const lean = 500 * Math.SQRT1_2;
    const near = (pts: [number, number][], at: [number, number]) =>
      pts.some((p) => Math.hypot(p[0] - at[0], p[1] - at[1]) < 1e-6);
    const screen = buildElevationScene(s().model, 'left').segments.flatMap(([a, b]) => [a, b]);
    expect(near(screen, [before.hMin + lean, lean])).toBe(true);
    expect(box('left', plusY).hMin).toBeCloseTo(before.hMin, 6);
    // In the world that corner (y 6000) moved toward -Y.
    const world = projectExtrusionElevation(s().model, plusY, 'y').flatMap(([a, b]) => [a, b]);
    expect(near(world, [6000 - lean, lean])).toBe(true);
    expect(Math.max(...world.map((p) => p[0]))).toBeCloseTo(6000, 6);
  });

  it('a Right tile leans the other way in the world for the same screen drag', () => {
    const { plusY } = twoMembers();
    s().setObjectSketchPlane('side');
    const before = box('side', plusY);
    s().startObjectTilt(plusY);
    s().addObjectTiltPoint([before.hMax, before.zMin]);
    s().addObjectTiltPoint([before.hMax + 100, before.zMin + 100]);
    const after = box('side', plusY);
    expect(after.hMax).toBeGreaterThan(before.hMax + 100);
  });

  it("a datum link made in a Left tile links the face under the cursor", () => {
    const { plusY } = twoMembers();
    const plane = s().addReferencePlane('z', 900)!;
    s().beginDatumLink(plane);
    const b = box('left', plusY);
    // The top half of the +Y member as the Left tile draws it.
    s().updateHoverAt([(b.hMin + b.hMax) / 2, b.zMax - 50], 5, [0, 0], {
      levelId: s().activeLevelId,
      viewId: null,
      plane: 'left',
    });
    expect(s().hover?.candidates[s().hover!.index]).toMatchObject({ kind: 'elevMember', id: plusY, face: 'top' });
    s().commitPick(false, 0, 0);
    const bound = Object.values(s().model.variables ?? {}).flatMap((v) => v.bindings);
    expect(bound).toContainEqual({ target: 'memberHeight', memberId: plusY });
    expect(box('left', plusY).zMax).toBeCloseTo(900, 6);
  });
});
