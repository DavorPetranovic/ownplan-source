/**
 * A plan sheet with one wall holding every legacy opening symbol (hinged both
 * handings, sliding, sectional, windows before and after the doors), for the
 * plan symbol tests. Ids are fixed so two builds print byte-identical output.
 */
import { createOpening, createWall, emptyModel, type DoorStyle, type Id, type SceneModel } from '../../src/core/index';

export interface SymbolFixture {
  m: SceneModel;
  sheetId: Id;
  wallId: Id;
  /** Opening ids in creation order. */
  ids: Id[];
}

/** One opening of the fixture: kind, place along the wall, width and the legacy fields. */
interface Spec {
  kind: 'door' | 'window';
  distance: number;
  width: number;
  style?: DoorStyle;
  flipHinge?: boolean;
  flipSwing?: boolean;
}

export const LEGACY_SPECS: Spec[] = [
  { kind: 'window', distance: 300, width: 900 },
  { kind: 'door', distance: 1_500, width: 920 },
  { kind: 'door', distance: 3_000, width: 820, flipHinge: true, flipSwing: true },
  { kind: 'door', distance: 4_500, width: 2_400, style: 'sliding' },
  { kind: 'window', distance: 7_400, width: 1_200 },
  { kind: 'door', distance: 9_000, width: 2_400, style: 'sectional' },
  { kind: 'door', distance: 12_000, width: 1_000, style: 'hinged', flipSwing: true },
];

/** Build the fixture from `specs` (the legacy set by default). */
export const symbolModel = (specs: Spec[] = LEGACY_SPECS): SymbolFixture => {
  const m = emptyModel();
  const wallId = createWall(m, [[0, 0], [14_000, 0]], 'W', { thickness: 200 });
  const ids: Id[] = [];
  for (const s of specs) {
    const id = createOpening(m, { wallId, segIndex: 0, distance: s.distance, width: s.width, kind: s.kind });
    if (!id) throw new Error(`fixture opening at ${s.distance} did not fit`);
    const o = m.openings![id];
    if (s.style) o.doorStyle = s.style;
    if (s.flipHinge) o.flipHinge = true;
    if (s.flipSwing) o.flipSwing = true;
    ids.push(id);
  }
  const viewId = 'view-fixture';
  m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
  const sheetId = 'sheet-fixture';
  m.sheets[sheetId] = {
    id: sheetId,
    name: 'A-101',
    size: 'A1',
    // Scale bar and north point off (G20): the fixture pins plan linework only.
    viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 760, h: 350 }, scaleBar: false, northPoint: false } },
    titleBlock: { project: 'Symbols', drawingNo: 'A-101' },
  };
  return { m, sheetId, wallId, ids };
};

export const legacySymbolModel = (): SymbolFixture => symbolModel();
