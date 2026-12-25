/**
 * Free doors and windows (v118): the five gaps the review found. A hosted
 * opening whose wall is gone takes no mark; the Layers window counts free
 * openings and deleting their layer clears it; Paste selects the pasted free
 * openings; Fit to model reaches them; Host in wall skips a wall the plan hides.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  createOpening,
  createWall,
  emptyModel,
  isFreeOpening,
  LEVEL_0_ID,
  modelPlanBounds,
  type Id,
  type SceneModel,
} from '../src/core/index';
import { layerUsage } from '../src/core/model';
import { openingMarkGroups } from '../src/core/schedule/openingMarks';
import { selectedFromPasted } from '../src/state/slices/clearTransient';
import { useStore } from '../src/state/store';
import type { PastedRefs } from '../src/core/clipboard';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const S = () => useStore.getState();

const freeDoor = (m: SceneModel, at: [number, number], layerId?: Id): Id =>
  createOpening(m, {
    free: { at, angle: 0, thickness: 100 },
    levelId: LEVEL_0_ID,
    ...(layerId ? { layerId } : {}),
    width: 900,
    kind: 'door',
    headHeight: 2100,
  })!;

describe('free opening review fixes', () => {
  it('a hosted opening whose wall is gone takes no mark, a free one does', () => {
    const m = emptyModel();
    const wallId = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
    const orphan = createOpening(m, { wallId, segIndex: 0, distance: 500, width: 900, kind: 'door', headHeight: 2100 })!;
    const realWall = createWall(m, [[0, 3000], [6000, 3000]], 'W2', { thickness: 200 });
    createOpening(m, { wallId: realWall, segIndex: 0, distance: 500, width: 800, kind: 'door', headHeight: 2100 });
    freeDoor(m, [9000, 0]);
    delete m.walls[wallId]; // a damaged file: the record outlives its wall until the next edit
    const groups = openingMarkGroups(m);
    const ids = groups.flatMap((g) => g.openings.map((o) => o.id));
    expect(ids).not.toContain(orphan);
    expect(ids).toHaveLength(2);
  });

  it('the Layers count includes free openings and deleting the layer clears theirs', () => {
    const m = emptyModel();
    m.layers.doors = { id: 'doors', name: 'Doors' };
    const id = freeDoor(m, [0, 0], 'doors');
    expect(layerUsage(m).get('doors')).toBe(1);
    useStore.setState({ model: m });
    S().deleteLayer('doors');
    const o = S().model.openings![id];
    expect(isFreeOpening(o) && o.layerId).toBeFalsy();
  });

  it('Paste and "+ Copy" select the pasted free openings', () => {
    const refs: PastedRefs = {
      edgeIds: [],
      extrusionIds: [],
      revolveIds: [],
      wallIds: [],
      terrainIds: [],
      groupIds: [],
      annotationIds: [],
      filledRegionIds: [],
      importedModelIds: [],
      openingIds: ['o1'],
    };
    const sel = selectedFromPasted(refs);
    expect(sel.multiSelection).toContainEqual({ kind: 'opening', id: 'o1' });
  });

  it('Fit to model reaches a model holding only a free opening', () => {
    const m = emptyModel();
    freeDoor(m, [5000, 2000]);
    const b = modelPlanBounds(m);
    expect(b).not.toBeNull();
    expect(b!.minX).toBeCloseTo(4550, 6);
    expect(b!.maxX).toBeCloseTo(5450, 6);
  });

  it('Host in wall skips a wall on a hidden layer', () => {
    const m = emptyModel();
    m.layers.hid = { id: 'hid', name: 'Hidden' };
    const wallId = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
    m.walls[wallId].layerId = 'hid';
    const id = freeDoor(m, [3000, 0]);
    useStore.setState({ model: m, hiddenLayerIds: { hid: true }, notice: null });
    S().hostOpening(id);
    expect(isFreeOpening(S().model.openings![id])).toBe(true);
    expect(S().notice).toMatch(/Not hosted/);
    useStore.setState({ hiddenLayerIds: {} });
    S().hostOpening(id);
    expect(isFreeOpening(S().model.openings![id])).toBe(false);
  });
});
