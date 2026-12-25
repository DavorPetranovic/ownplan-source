// @vitest-environment jsdom
import './ui/indexedDBStub'; // must load before @state/store
/**
 * The store side of railings (v95): the Railing tool (draw mode 'railing'),
 * Railing on stair (both sides, one side), Railing on slab edge, edits, Move of
 * a free railing (a hosted one refuses), Delete, the stair taking its railings
 * with it, storey delete, undo, and plan print (SVG and PDF).
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  LEVEL_0_ID,
  createPolygonProfile,
  createRailing,
  createStair,
  createWall,
  emptyModel,
  makeId,
  pickCandidatesAt,
  railingOnStorey,
  railingsPrint,
  sheetToSvg,
  sheetsToPdf,
  RAILING_PRINT_WEIGHT,
  RAILING_STAIR_HEIGHT,
  type SceneModel,
} from '@core/index';
import { useStore } from '@state/store';
import { getCommand } from '@ui/commands';
import { selectedIdOf } from '@state/selectionTable';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const start = (m: SceneModel = emptyModel()): void => useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
const railings = () => Object.values(s().model.railings ?? {});

describe('Railing tool', () => {
  it('draws an open railing along the clicked path, stays armed, and one undo removes it', () => {
    start();
    getCommand('model.railing')!.run(s());
    expect(s().draw?.mode).toBe('railing');
    s().addDrawPoint([0, 0]);
    s().addDrawPoint([2000, 0]);
    s().addDrawPoint([2000, 1500]);
    s().closeDraw();
    expect(s().draw).toMatchObject({ mode: 'railing', points: [] });
    expect(railings()).toHaveLength(1);
    const r = railings()[0];
    expect(r.path).toEqual([
      [0, 0],
      [2000, 0],
      [2000, 1500],
    ]);
    expect(r.closed).toBeUndefined();
    expect(r.height).toBe(1000);
    expect(r.levelId).toBe(LEVEL_0_ID);
    expect(selectedIdOf(s(), 'railing')).toBeNull();
    s().undo();
    expect(railings()).toHaveLength(0);
  });
});

describe('Railing on stair and on slab edge', () => {
  const withStair = () => {
    const m = emptyModel();
    const stairId = createStair(m, { position: [0, 0], width: 1000, going: 250, risers: 15, levelId: LEVEL_0_ID });
    start(m);
    return stairId;
  };

  it('both sides in one commit, at 865 mm, hosted on the stair', () => {
    const stairId = withStair();
    useStore.setState({ selectedStairId: stairId });
    getCommand('model.railingOnStair')!.run(s());
    expect(railings()).toHaveLength(2);
    expect(railings().map((r) => r.host)).toEqual([
      { kind: 'stair', stairId, side: 'left' },
      { kind: 'stair', stairId, side: 'right' },
    ]);
    expect(railings().every((r) => r.height === RAILING_STAIR_HEIGHT)).toBe(true);
    s().undo();
    expect(railings()).toHaveLength(0);
  });

  it('one side only', () => {
    const stairId = withStair();
    expect(s().addRailingsOnStair(stairId, 'right')).toHaveLength(1);
    expect(railings()[0].host).toEqual({ kind: 'stair', stairId, side: 'right' });
  });

  it('a hosted railing refuses Move; deleting the stair deletes its railings', () => {
    const stairId = withStair();
    const [id] = s().addRailingsOnStair(stairId, 'left');
    s().startMoveRailing(id);
    expect(s().move).toBeNull();
    expect(s().notice).toMatch(/follows its stair/);
    s().deleteStair(stairId);
    expect(railings()).toHaveLength(0);
  });

  it('Railing on Slab Edge runs around the selected slab', () => {
    const m = emptyModel();
    const profileId = createPolygonProfile(m, [[0, 0], [4000, 0], [4000, 3000], [0, 3000]], 'Deck');
    const exId = makeId('extrusion');
    m.extrusions[exId] = { id: exId, name: 'Deck', type: 'extrudeRegion', outerProfileId: profileId, holeProfileIds: [], height: 200 };
    start(m);
    expect(getCommand('model.railingOnSlab')!.enabled!(s())).toBe(false);
    useStore.setState({ selectedExtrusionId: exId });
    expect(getCommand('model.railingOnSlab')!.enabled!(s())).toBe(true);
    getCommand('model.railingOnSlab')!.run(s());
    expect(railings()).toHaveLength(1);
    expect(railings()[0]).toMatchObject({ closed: true, host: { kind: 'slab', extrusionId: exId } });
    expect(selectedIdOf(s(), 'railing')).toBe(railings()[0].id);
  });

  const deckOnGround = (): { m: SceneModel; exId: string } => {
    const m = emptyModel();
    m.levels['l1'] = { id: 'l1', name: 'L1', elevation: 3000 };
    const profileId = createPolygonProfile(m, [[0, 0], [4000, 0], [4000, 3000], [0, 3000]], 'Deck');
    const exId = makeId('extrusion');
    m.extrusions[exId] = { id: exId, name: 'Deck', type: 'extrudeRegion', outerProfileId: profileId, holeProfileIds: [], height: 200 };
    return { m, exId };
  };

  it('a slab railing follows its slab to another storey (plan, pick and storey)', () => {
    const { m, exId } = deckOnGround();
    start(m);
    const id = s().addRailingOnSlab(exId)!;
    expect(railingOnStorey(s().model, s().model.railings![id], LEVEL_0_ID)).toBe(true);
    s().assignToLevel([exId], 'l1');
    const r = s().model.railings![id];
    expect(railingOnStorey(s().model, r, 'l1')).toBe(true);
    expect(railingOnStorey(s().model, r, LEVEL_0_ID)).toBe(false);
    expect(pickCandidatesAt(s().model, [2000, 50], 20, null, null, 'l1').some((c) => c.candidate.kind === 'railing')).toBe(true);
    expect(pickCandidatesAt(s().model, [2000, 50], 20, null, null, LEVEL_0_ID).some((c) => c.candidate.kind === 'railing')).toBe(false);
  });

  it('a slab with no storey picked while L1 is active puts its railing on the ground storey', () => {
    const { m, exId } = deckOnGround();
    useStore.setState({ model: m, activeLevelId: 'l1' });
    const id = s().addRailingOnSlab(exId)!;
    const r = s().model.railings![id];
    expect(r.levelId).toBe(LEVEL_0_ID);
    expect(railingOnStorey(s().model, r, LEVEL_0_ID)).toBe(true);
    expect(railingOnStorey(s().model, r, 'l1')).toBe(false);
  });
});

describe('edits, move and delete', () => {
  it('updateRailing writes good values and ignores bad ones', () => {
    start();
    const id = s().addRailing({ path: [[0, 0], [3000, 0]] });
    s().updateRailing(id, { height: 1100, type: 'glass' });
    expect(s().model.railings![id]).toMatchObject({ height: 1100, type: 'glass' });
    s().updateRailing(id, { height: -5 });
    expect(s().model.railings![id].height).toBe(1100);
  });

  it('Move carries a free railing; Delete removes the selected one', () => {
    start();
    const id = s().addRailing({ path: [[0, 0], [3000, 0]] });
    s().startMoveRailing(id);
    expect(s().move?.target).toEqual({ kind: 'railing', id });
    useStore.setState({ move: { ...s().move!, base: [0, 0], dx: 100, dy: 200 } });
    s().commitMove();
    expect(s().model.railings![id].path).toEqual([
      [100, 200],
      [3100, 200],
    ]);
    s().selectRailing(id);
    s().deleteSelection();
    expect(s().model.railings?.[id]).toBeUndefined();
    expect(selectedIdOf(s(), 'railing')).toBeNull();
  });

  it('a click on the rail opens its palette and selects it', () => {
    start();
    const id = s().addRailing({ path: [[0, 0], [3000, 0]] });
    s().openPalette({ kind: 'railing', id }, 10, 10);
    expect(selectedIdOf(s(), 'railing')).toBe(id);
    expect(s().palette?.target).toEqual({ kind: 'railing', id });
  });

  it('a deleted storey hands its railings to the storey below', () => {
    const m = emptyModel();
    m.levels['l1'] = { id: 'l1', name: 'L1', elevation: 3000 };
    const id = createRailing(m, { path: [[0, 0], [1000, 0]], levelId: 'l1' });
    start(m);
    s().deleteLevel('l1');
    expect(s().model.railings![id].levelId).toBe(LEVEL_0_ID);
  });
});

describe('plan print', () => {
  const SHEET = 'sheet-1';
  const sample = (): { m: SceneModel; id: string } => {
    const m = emptyModel();
    createWall(m, [[0, -2000], [6000, -2000]], 'W0', { thickness: 200, levelId: LEVEL_0_ID });
    const id = createRailing(m, { path: [[0, 0], [3000, 0]] });
    m.views.v1 = { id: 'v1', name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 };
    m.sheets[SHEET] = {
      id: SHEET,
      name: 'A-101',
      size: 'A1',
      // No scale bar or north point: the north point prints at the railing weight too (v91).
      viewports: { vp1: { id: 'vp1', viewId: 'v1', sheetRect: { x: 20, y: 60, w: 500, h: 350 }, scaleBar: false, northPoint: false } },
      titleBlock: { project: 'Test', drawingNo: 'A-101' },
    };
    return { m, id };
  };

  it('prints the rail outline and the posts (core primitives)', () => {
    const { m } = sample();
    const layer = railingsPrint(m, m.views.v1, LEVEL_0_ID, null);
    expect(layer.strokes).toHaveLength(1);
    // Two rail edges, two end caps, three posts of four sides.
    expect(layer.strokes[0].segments).toHaveLength(4 + 3 * 4);
    expect(layer.strokes[0].weight).toBe(RAILING_PRINT_WEIGHT);
    expect(railingsPrint(m, m.views.v1, 'elsewhere', null).strokes).toHaveLength(0);
  });

  it('the SVG and the PDF both draw it', () => {
    const { m } = sample();
    const without: SceneModel = { ...m, railings: {} };
    const svg = sheetToSvg(m, SHEET);
    expect(svg).toContain(`stroke-width="${RAILING_PRINT_WEIGHT}"`);
    expect(sheetToSvg(without, SHEET)).not.toContain(`stroke-width="${RAILING_PRINT_WEIGHT}"`);
    const len = (x: unknown): number => (typeof x === 'string' ? x.length : (x as Uint8Array).length);
    expect(len(sheetsToPdf(m, [SHEET]))).toBeGreaterThan(len(sheetsToPdf(without, [SHEET])));
  });
});
