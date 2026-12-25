/**
 * Door / Window tool (Dev Note 2026-11-13: "Door and window as its own tool
 * rather than a command in wall action palette. Door and window still only to
 * be inserted into wall").
 *  - `openingPlacementAt`: where a click puts the opening, pure.
 *  - the store's tool: arm, click a wall, stay armed, refuse off a wall.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { describe, it, expect, beforeEach } from 'vitest';
import { emptyModel, createWall, createOpening, openingPlacementAt, type SceneModel } from '../src/core/index';
import { useStore } from '../src/state/store';

/** One wall along +X from the origin, 6 m long, 200 thick. */
const oneWall = (): { m: SceneModel; wallId: string } => {
  const m = emptyModel();
  const wallId = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
  return { m, wallId };
};

describe('openingPlacementAt', () => {
  it('centres the opening on the cursor along the run', () => {
    const { m, wallId } = oneWall();
    const p = openingPlacementAt(m, [3000, 0], 'door', 920)!;
    expect(p.spec).toEqual({ wallId, segIndex: 0, distance: 2540, width: 920, kind: 'door' });
    expect(p.reason).toBeNull();
  });

  it('clamps to the ends of the run', () => {
    const { m } = oneWall();
    expect(openingPlacementAt(m, [100, 0], 'door', 920)!.spec.distance).toBe(0);
    expect(openingPlacementAt(m, [5950, 0], 'door', 920)!.spec.distance).toBe(6000 - 920);
  });

  it('returns null off the wall: beside the band, and past the end of the run', () => {
    const { m } = oneWall();
    expect(openingPlacementAt(m, [3000, 900], 'door', 920)).toBeNull();
    expect(openingPlacementAt(m, [6500, 0], 'door', 920)).toBeNull();
    expect(openingPlacementAt(m, [3000, 900], 'door', 920, { tolerance: 1000 })).not.toBeNull();
  });

  it('swings a door to the side of the wall the cursor is on', () => {
    const { m } = oneWall();
    // Both points are inside the 200 mm band; the tolerance only widens it.
    const left = openingPlacementAt(m, [3000, 60], 'door', 920, { tolerance: 50 })!;
    const right = openingPlacementAt(m, [3000, -60], 'door', 920, { tolerance: 50 })!;
    expect(left.flipSwing).not.toBe(right.flipSwing);
    expect(left.flipSwing).toBe(false); // the left of the run direction is the unflipped side
  });

  it('reports a reason over an existing opening, and when the run is too short', () => {
    const { m, wallId } = oneWall();
    createOpening(m, { wallId, segIndex: 0, distance: 2500, width: 1000, kind: 'window' });
    expect(openingPlacementAt(m, [3000, 0], 'door', 920)!.reason).toMatch(/overlaps/);
    expect(openingPlacementAt(m, [5000, 0], 'door', 920)!.reason).toBeNull();

    const short = emptyModel();
    createWall(short, [[0, 0], [600, 0]], 'S', { thickness: 200 });
    expect(openingPlacementAt(short, [300, 0], 'door', 920)!.reason).not.toBeNull();
  });

  it('skips walls the filter rejects', () => {
    const { m, wallId } = oneWall();
    expect(openingPlacementAt(m, [3000, 0], 'door', 920, { accepts: (id) => id !== wallId })).toBeNull();
  });
});

describe('door / window tool in the store', () => {
  let wallId = '';
  beforeEach(() => {
    const { m, wallId: id } = oneWall();
    wallId = id;
    useStore.setState({ model: m, openingTool: null, hiddenLayerIds: {}, notice: null });
  });
  const S = () => useStore.getState();
  const openings = () => Object.values(S().model.openings ?? {});

  it('arms with the kind and its default width', () => {
    S().startOpeningTool('door');
    expect(S().openingTool).toEqual({ kind: 'door', width: 920, cursor: null });
    S().startOpeningTool('window');
    expect(S().openingTool).toMatchObject({ kind: 'window', width: 1800 });
  });

  it('a window is one click on a wall and the tool stays armed', () => {
    S().startOpeningTool('window');
    const id = S().placeOpeningAt([3000, 0]);
    expect(id).not.toBeNull();
    expect(openings()).toHaveLength(1);
    expect(openings()[0]).toMatchObject({ wallId, kind: 'window', width: 1800, distance: 2100 });
    expect(S().openingTool?.kind).toBe('window');
  });

  it('a door is two clicks: the first fixes its place, the second its hinge and swing', () => {
    S().startOpeningTool('door');
    expect(S().placeOpeningAt([3000, 0])).toBeNull();
    expect(openings()).toHaveLength(0);
    expect(S().openingTool?.pending).toMatchObject({ wallId, distance: 2540, width: 920 });
    // Right of the run (y < 0), past the middle of the opening: swing and hinge both flip.
    const id = S().placeOpeningAt([3400, -700])!;
    expect(S().model.openings![id]).toMatchObject({ distance: 2540, flipSwing: true, flipHinge: true });
    expect(S().openingTool).toMatchObject({ kind: 'door', pending: null });
    // Left of the run, before the middle: the unflipped defaults.
    S().placeOpeningAt([5000, 0]);
    const id2 = S().placeOpeningAt([4700, 600])!;
    expect(S().model.openings![id2].flipSwing).toBeUndefined();
    expect(S().model.openings![id2].flipHinge).toBeUndefined();
    expect(openings()).toHaveLength(2);
  });

  it('Escape drops a pending door first, then ends the tool', () => {
    S().startOpeningTool('door');
    S().placeOpeningAt([3000, 0]);
    S().cancelOpeningTool(true);
    expect(S().openingTool).toMatchObject({ kind: 'door', pending: null });
    S().cancelOpeningTool(true);
    expect(S().openingTool).toBeNull();
  });

  it('a click off a wall inserts nothing', () => {
    S().startOpeningTool('window');
    expect(S().placeOpeningAt([3000, 2500])).toBeNull();
    expect(openings()).toHaveLength(0);
    expect(S().openingTool).not.toBeNull();
  });

  it('a click over an existing opening is refused with a notice', () => {
    S().startOpeningTool('door');
    S().placeOpeningAt([3000, 0]);
    S().placeOpeningAt([3000, 300]);
    expect(S().placeOpeningAt([3100, 0])).toBeNull();
    expect(openings()).toHaveLength(1);
    expect(S().openingTool?.pending ?? null).toBeNull();
    expect(S().notice).toMatch(/No room for a door/);
  });

  it('ignores a wall on a hidden layer', () => {
    const m = S().model;
    useStore.setState({ model: { ...m, walls: { ...m.walls, [wallId]: { ...m.walls[wallId], layerId: 'L1' } } }, hiddenLayerIds: { L1: true } });
    S().startOpeningTool('door');
    expect(S().placeOpeningAt([3000, 0])).toBeNull();
  });

  it('does nothing when the tool is not armed, and cancel disarms it', () => {
    expect(S().placeOpeningAt([3000, 0])).toBeNull();
    S().startOpeningTool('door');
    S().cancelOpeningTool();
    expect(S().openingTool).toBeNull();
  });

  it('one undo removes the placed opening', () => {
    S().startOpeningTool('door');
    S().placeOpeningAt([3000, 0]);
    S().placeOpeningAt([3000, 300]);
    expect(openings()).toHaveLength(1);
    S().undo();
    expect(openings()).toHaveLength(0);
  });
});
