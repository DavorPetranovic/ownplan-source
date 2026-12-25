/**
 * A door object type built through the store, the way a user builds one in the
 * Object Editor (same route as tests/objectSync.test.ts). Two linked boxes:
 *
 *  - Lining: drawn far from the origin and brought home by member offsets;
 *    its width link is driven by Width, its depth link by WallThickness, its
 *    height by Height, and its Y offset by a calculated -WallThickness / 2, so
 *    it fills the hole exactly (mid wall, sill to head, jamb to jamb).
 *  - Leaf: drawn with its hinge corner at the editor origin, 40 mm deep on the
 *    swing side (+Y); width link driven by a calculated Width - 3 * Leaf Inset,
 *    height by Height - Leaf Inset, Leaf Inset in from the hinge jamb (so it is
 *    asymmetric in X and Y and a flip shows), rotation bound to OpenAngle.
 *
 * Requires the jsdom environment and tests/ui/indexedDBStub (the store).
 */
import { useStore } from '@state/store';
import { snapshotObjectType } from '@state/slices/objectSpace';
import { profileEdges, type Id, type OpeningObjectType } from '@core/index';
import type { VariableOwner } from '@state/slices/variables';

const s = () => useStore.getState();
const MODEL: VariableOwner = { kind: 'model' };

const drawRegion = (pts: [number, number][]): Id => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  return Object.keys(s().model.extrusions).filter((id) => !before.has(id))[0];
};

/** The edges of an extrusion's outer profile, found by a predicate. */
const edgeOf = (ex: Id, pred: (a: [number, number], b: [number, number]) => boolean): Id => {
  const e = profileEdges(s().model, s().model.extrusions[ex].outerProfileId).find((e) => pred(e.start, e.end));
  if (!e) throw new Error('fixture edge not found');
  return e.id;
};

const linkBetween = (ref: Id, dep: Id): Id => {
  const before = new Set(Object.keys(s().model.links));
  s().createParallelLink(ref, dep);
  const id = Object.keys(s().model.links).find((l) => !before.has(l));
  if (!id) throw new Error('fixture link not created');
  return id;
};

/**
 * An optional third member (stage 6 review): a "kicker" drawn on the leaf's
 * footprint, turning with OpenAngle, whose height comes straight from project
 * parameter `heightParameterId` (no height variable, so it is read only when
 * its mesh is built) and whose array count is `min(1, abs(OpenAngle - hiddenAt))`.
 * At OpenAngle = `hiddenAt` the count is 0, the member is not built and nothing
 * reads the parameter; closed (0) and turned (the motion probe) it does. So an opening
 * drawn at `hiddenAt` has open parts that ignore the parameter while its
 * motion analysis, and through the panel face its opening lines, depend on it.
 */
export interface KickerOptions {
  heightParameterId: Id;
  hiddenAt: number;
}

export interface OpeningTypeFixture {
  type: OpeningObjectType;
  /** Variable ids of the object (also the keys of `WallOpening.values`). */
  vars: { width: Id; height: Id; thickness: Id; openAngle: Id; leafInset: Id };
  /** Editor member ids (the snapshot remints them). */
  lining: Id;
  leaf: Id;
  /** The editor Space id and the Space the store was in before. */
  spaceId: Id;
  homeSpaceId: Id;
}

/** Build the fixture type, then switch the store back to the starting Space. */
export const buildOpeningTypeFixture = (name = 'Door - Fixture', kicker?: KickerOptions): OpeningTypeFixture => {
  const homeSpaceId = s().activeSpaceId;
  const spaceId = s().addObjectSpace();
  s().renameSpace(spaceId, name);

  const plain = (label: string, value: number): Id => {
    const id = s().addVariable(MODEL, null, label)!;
    s().setVariableValue(MODEL, id, value);
    return id;
  };
  const width = plain('Width', 920);
  const height = plain('Height', 2040);
  const thickness = plain('Wall Thickness', 110);
  const openAngle = plain('OpenAngle', 0);
  const leafInset = plain('Leaf Inset', 50);

  // Lining, drawn away from the origin.
  const lining = drawRegion([[3000, 3000], [3900, 3000], [3900, 3100], [3000, 3100]]);
  const lLeft = edgeOf(lining, (a, b) => a[0] === 3000 && b[0] === 3000);
  const lRight = edgeOf(lining, (a, b) => a[0] === 3900 && b[0] === 3900);
  const lBottom = edgeOf(lining, (a, b) => a[1] === 3000 && b[1] === 3000);
  const lTop = edgeOf(lining, (a, b) => a[1] === 3100 && b[1] === 3100);
  s().bindVariable(MODEL, width, { target: 'linkDistance', linkId: linkBetween(lLeft, lRight) });
  s().bindVariable(MODEL, thickness, { target: 'linkDistance', linkId: linkBetween(lBottom, lTop) });
  s().bindVariable(MODEL, height, { target: 'memberHeight', memberId: lining });
  s().setMemberOffset(lining, 'x', -3000);
  const liningY = s().addVariable(MODEL, { target: 'memberOffsetY', memberId: lining }, 'Lining Y')!;
  s().setVariableExpr(MODEL, liningY, '-3000 - [Wall Thickness] / 2');

  // Leaf, hinge corner at the origin.
  const leaf = drawRegion([[0, 0], [800, 0], [800, 40], [0, 40]]);
  const fLeft = edgeOf(leaf, (a, b) => a[0] === 0 && b[0] === 0);
  const fRight = edgeOf(leaf, (a, b) => a[0] === 800 && b[0] === 800);
  const leafW = s().addVariable(MODEL, { target: 'linkDistance', linkId: linkBetween(fLeft, fRight) }, 'Leaf Width')!;
  s().setVariableExpr(MODEL, leafW, 'Width - 3 * [Leaf Inset]');
  const leafH = s().addVariable(MODEL, { target: 'memberHeight', memberId: leaf }, 'Leaf Height')!;
  s().setVariableExpr(MODEL, leafH, 'Height - [Leaf Inset]');
  const leafX = s().addVariable(MODEL, { target: 'memberOffsetX', memberId: leaf }, 'Leaf X')!;
  s().setVariableExpr(MODEL, leafX, '[Leaf Inset]');
  s().bindVariable(MODEL, openAngle, { target: 'memberRotation', memberId: leaf });

  if (kicker) {
    const k = drawRegion([[0, 0], [800, 0], [800, 40], [0, 40]]);
    s().setMemberArray(k, { axis: 'z', spacing: 0 });
    const kN = s().addVariable(MODEL, { target: 'memberArrayCount', memberId: k }, 'Kickers')!;
    s().setVariableExpr(MODEL, kN, `min(1, abs([OpenAngle] - ${kicker.hiddenAt}))`);
    const kX = s().addVariable(MODEL, { target: 'memberOffsetX', memberId: k }, 'Kicker X')!;
    s().setVariableExpr(MODEL, kX, '[Leaf Inset]');
    s().bindVariable(MODEL, openAngle, { target: 'memberRotation', memberId: k });
    // No store action assigns a height parameter: set it on the editor model before the snapshot.
    const m = s().model;
    useStore.setState({ model: { ...m, extrusions: { ...m.extrusions, [k]: { ...m.extrusions[k], heightParameterId: kicker.heightParameterId } } } });
  }

  const snap = snapshotObjectType(s().model, name);
  if (!snap) throw new Error('fixture object has nothing placeable');
  s().switchSpace(homeSpaceId);
  return {
    type: { id: spaceId, name, kind: 'door', rev: snap.rev, operation: 'hinged', def: snap.def },
    vars: { width, height, thickness, openAngle, leafInset },
    lining,
    leaf,
    spaceId,
    homeSpaceId,
  };
};
