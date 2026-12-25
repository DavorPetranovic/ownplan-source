/**
 * Opening records with unusable numbers: the one check refuses them, and a
 * record that is already in a file never takes its wall (or the app) down.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildWallMesh,
  createOpening,
  createWall,
  deserializeModel,
  emptyModel,
  exportIfc,
  openingDocRows,
  openingPlanSymbol,
  openingQuad,
  openingJambSegments,
  projectModelElevation,
  reprojectOpenings,
  serializeModel,
  subtractOpeningsFromStrokes,
  validateOpening,
  wallMeshes,
  type SceneModel,
  type WallOpening,
} from '@core/index';
import { openingHostFrame } from '@core/openingObjects/hostFrame';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const oneWall = (): { m: SceneModel; wallId: string } => {
  const m = emptyModel();
  const wallId = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
  m.walls[wallId].height = 2700;
  return { m, wallId };
};

const spec = (wallId: string, patch: object = {}) => ({ wallId, segIndex: 0, distance: 1000, width: 900, kind: 'window' as const, sillHeight: 900, headHeight: 2100, ...patch });

/** Records a hand-edited or older file can hold. JSON writes NaN as null. */
const BAD: [string, Record<string, unknown>][] = [
  ['NaN offset', { distance: NaN }],
  ['missing offset', { distance: undefined }],
  ['null offset', { distance: null }],
  ['infinite offset', { distance: Infinity }],
  ['NaN width', { width: NaN }],
  ['missing width', { width: undefined }],
  ['infinite width', { width: Infinity }],
  ['zero width', { width: 0 }],
  ['negative width', { width: -300 }],
  ['NaN sill', { sillHeight: NaN }],
  ['NaN head', { headHeight: NaN }],
  ['text sill', { sillHeight: 'low' }],
  ['text offset', { distance: 'mid' }],
];

describe('validateOpening', () => {
  it.each([...BAD, ['negative sill', { sillHeight: -500 }], ['head below sill', { headHeight: 800 }], ['head at sill', { headHeight: 900 }], ['head 0, no sill', { sillHeight: undefined, headHeight: 0 }]] as [string, object][])('refuses a %s', (_name, patch) => {
    const { m, wallId } = oneWall();
    expect(validateOpening(m, spec(wallId, patch) as never)).not.toBeNull();
    expect(createOpening(m, spec(wallId, patch) as never)).toBeNull();
    expect(Object.keys(m.openings ?? {})).toHaveLength(0);
  });

  it('accepts sound sizes, with the heights left out too', () => {
    const { m, wallId } = oneWall();
    expect(validateOpening(m, spec(wallId))).toBeNull();
    expect(validateOpening(m, spec(wallId, { sillHeight: undefined, headHeight: undefined }))).toBeNull();
    expect(validateOpening(m, spec(wallId, { sillHeight: 0, headHeight: 2100 }))).toBeNull();
  });

  it('a window without a sill is checked against the sill it would get', () => {
    const { m, wallId } = oneWall();
    expect(createOpening(m, spec(wallId, { sillHeight: undefined, headHeight: 800 }))).toBeNull();
    expect(createOpening(m, spec(wallId, { sillHeight: undefined, headHeight: 2100 }))).not.toBeNull();
  });
});

describe('a bad record already in the model', () => {
  it.each([...BAD, ['head below sill', { headHeight: 800 }], ['negative sill', { sillHeight: -500 }]] as [string, object][])('%s: the wall keeps its body and its other openings, and nothing throws', (_name, patch) => {
    const { m, wallId } = oneWall();
    createOpening(m, spec(wallId, { distance: 4000 }));
    const sound = buildWallMesh(m, wallId)!;
    (m.openings as Record<string, unknown>).bad = { id: 'bad', ...spec(wallId), ...patch };
    const bad = m.openings!.bad as WallOpening;
    const finite = (xs: Iterable<number>) => [...xs].every(Number.isFinite);

    const mesh = buildWallMesh(m, wallId)!;
    expect(mesh.positions.length).toBeGreaterThan(0);
    expect(finite(mesh.positions)).toBe(true);
    expect(Object.keys(wallMeshes(m))).toEqual([wallId]);
    const noCut = BAD.some(([, p]) => p === patch);
    if (noCut) expect([...mesh.positions]).toEqual([...sound.positions]);

    // Plan, elevation, schedule, IFC.
    const strokes: [[number, number], [number, number]][] = [[[0, 100], [6000, 100]]];
    const cut = subtractOpeningsFromStrokes(m, wallId, strokes);
    expect(finite(cut.flat(2))).toBe(true);
    if (noCut) expect(cut).toEqual([[[0, 100], [4000, 100]], [[4900, 100], [6000, 100]]]);
    const quad = openingQuad(m, bad);
    if (quad) expect(finite(quad.corners.flat())).toBe(true);
    const sym = openingPlanSymbol(m, bad);
    if (sym) expect(finite(sym.solid.flat(2))).toBe(true);
    expect(finite(openingJambSegments(m, wallId).flat(2))).toBe(true);
    const frame = openingHostFrame(m, bad);
    if (frame) expect(finite([...frame.origin, frame.width, frame.sillZ, frame.height])).toBe(true);
    for (const axis of ['x', 'y'] as const) expect(finite(projectModelElevation(m, axis).flat(3) as unknown as number[])).toBe(true);
    expect(() => openingDocRows(m)).not.toThrow();
    expect(exportIfc(m)).not.toMatch(/NaN|Infinity/);
  });

  it('a load keeps the record', () => {
    const { m, wallId } = oneWall();
    (m.openings as Record<string, unknown>) = { bad: { id: 'bad', ...spec(wallId), distance: NaN } };
    const back = deserializeModel(serializeModel(m));
    expect(back.openings!.bad).toMatchObject({ distance: null, width: 900 });
    expect(() => wallMeshes(back)).not.toThrow();
  });

  it('blocks no other opening: placing, editing a neighbour, or a wall edit', () => {
    const { m, wallId } = oneWall();
    (m.openings as Record<string, unknown>) = {
      bad: { id: 'bad', ...spec(wallId), distance: NaN },
      bad2: { id: 'bad2', ...spec(wallId), distance: 3000, sillHeight: 900, headHeight: 400 },
    };
    const back = deserializeModel(serializeModel(m)); // NaN is saved as null
    expect(back.openings!.bad.distance).toBeNull();
    expect(validateOpening(back, spec(wallId, { distance: 0, width: 400 }))).toBeNull();
    useStore.setState({ model: back, notice: null });
    s().updateOpening('bad2', { headHeight: undefined });
    expect(s().notice).toBeNull();
    expect(s().model.openings!.bad2.headHeight).toBeUndefined();
    s().startOpeningTool('window');
    const placed = s().placeOpeningAt([700, 0]);
    expect(s().notice).toBeNull();
    expect(placed).not.toBeNull();

    // A wall stretch keeps the sound opening over the hidden record's span, and
    // the hidden record as it is, whichever of the two is checked first.
    const saved = deserializeModel(serializeModel(s().model));
    for (const order of [['bad', placed!], [placed!, 'bad']]) {
      const before = deserializeModel(serializeModel(saved));
      before.openings = Object.fromEntries([...order, 'bad2'].map((id) => [id, saved.openings![id]]));
      const after = deserializeModel(serializeModel(before));
      after.walls[wallId].baseline[1] = [7000, 0];
      expect(reprojectOpenings(before, after)).toBeNull();
      expect(after.openings![placed!]).toBeDefined();
      expect(after.openings!.bad).toMatchObject({ distance: null, width: 900 });
    }
  });

  it('can be mended in Properties', () => {
    const { m, wallId } = oneWall();
    (m.openings as Record<string, unknown>) = { bad: { id: 'bad', ...spec(wallId), distance: null } };
    useStore.setState({ model: m });
    s().updateOpening('bad', { distance: 1500 });
    expect(s().model.openings!.bad.distance).toBe(1500);
  });
});

describe('a refused edit says why', () => {
  it('head at or below the sill', () => {
    const { m, wallId } = oneWall();
    const id = createOpening(m, spec(wallId))!;
    useStore.setState({ model: m, notice: null, history: { past: [], future: [] } });
    s().updateOpening(id, { headHeight: 900 });
    expect(s().model.openings![id].headHeight).toBe(2100);
    expect(s().history.past).toHaveLength(0);
    expect(s().notice).toBe('Window not changed: the head must be above the sill.');
    s().updateOpening(id, { sillHeight: 2200 });
    expect(s().model.openings![id].sillHeight).toBe(900);
    s().updateOpening(id, { headHeight: undefined });
    expect(s().model.openings![id].headHeight).toBeUndefined();
  });

  it('the tool refuses to place one, with the reason', () => {
    const { m } = oneWall();
    useStore.setState({ model: m, notice: null });
    s().setToolDefaults('window', { sillHeight: 900 });
    useStore.setState({ toolDefaults: { ...s().toolDefaults, window: { ...s().toolDefaults.window, width: 1200, sillHeight: 900, headHeight: 800 } } });
    s().startOpeningTool('window');
    expect(s().placeOpeningAt([3000, 0])).toBeNull();
    expect(s().notice).toMatch(/the head must be above the sill/);
  });

  it('the tool values refuse a head at or below the sill', () => {
    s().setToolDefaults('window', { sillHeight: 900, headHeight: 2100 });
    s().setToolDefaults('window', { headHeight: 900 });
    expect(s().toolDefaults.window.headHeight).toBe(2100);
    expect(s().notice).toMatch(/head must be above the sill/);
    s().setToolDefaults('window', { sillHeight: 2100 });
    expect(s().toolDefaults.window.sillHeight).toBe(900);
    s().setToolDefaults('door', { headHeight: 0 });
    expect(s().toolDefaults.door.headHeight).not.toBe(0);
  });
});
