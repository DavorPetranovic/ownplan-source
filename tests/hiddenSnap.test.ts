// @vitest-environment jsdom
/**
 * Move, rotate, mirror, push/pull and split snap only to what the plan draws
 * (2026-11-21 review, action 5): not to other storeys, hidden layers, or
 * elements the renovation filter or the eye hides.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  activeSnapCandidates,
  allSnapCandidates,
  emptyModel,
  emptySelectionRefs,
  planCutPieceDraws,
  renoContext,
  wallSnapCandidates,
  withElementHides,
  LEVEL_0_ID,
  type SceneModel,
  type SnapEdge,
  type SnapVisibility,
} from '@core/index';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { snapVisibilityOf } from '@state/snapVisibility';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.getState().setPlanCut(false);
});
const s = () => useStore.getState();

type P = [number, number];
const has = (c: SnapEdge[], p: P) =>
  c.some((e) => [e.start, e.end].some((q) => Math.abs(q[0] - p[0]) < 1e-6 && Math.abs(q[1] - p[1]) < 1e-6));

/** One element of each kind at its own x, all carrying `extra`. */
const PROBES: Record<string, P> = {
  line: [1000, 7000],
  solid: [2000, 7000],
  fill: [3000, 7000],
  wall: [4000, 7000],
  group: [5000, 7000],
  terrain: [6000, 7000],
  text: [7000, 7000],
  stair: [8000, 7000],
};
const ring = (m: SceneModel, pid: string, [x, y]: P) => {
  const pts: P[] = [[x, y], [x + 300, y], [x + 300, y + 300], [x, y + 300]];
  const ids = pts.map((p, i) => {
    const id = `${pid}-e${i}`;
    m.edges[id] = { id, start: p, end: pts[(i + 1) % 4], profileId: pid } as never;
    return id;
  });
  m.profiles[pid] = { id: pid, type: 'closed', edgeIds: ids } as never;
};
const scene = (extra: object): SceneModel => {
  const m = emptyModel();
  m.levels['level-1'] = { id: 'level-1', name: 'L1', elevation: 3000 };
  m.layers.L = { ...Object.values(m.layers)[0], id: 'L', name: 'Off' };
  m.renovationFilters.f = { id: 'f', name: 'f', perStatus: { existing: 'show', demolition: 'hide', proposed: 'show' } };
  const at = { levelId: LEVEL_0_ID, ...extra };
  m.edges.ln = { id: 'ln', start: PROBES.line, end: [1000, 7500], profileId: 'pl' } as never;
  m.profiles.pl = { id: 'pl', type: 'openPath', edgeIds: ['ln'], ...at } as never;
  ring(m, 'ps', PROBES.solid);
  m.extrusions.x = { id: 'x', name: 'x', outerProfileId: 'ps', holeProfileIds: [], height: 100, baseOffset: 0, ...at } as never;
  ring(m, 'pf', PROBES.fill);
  m.filledRegions.fr = { id: 'fr', outerProfileId: 'pf', holeProfileIds: [], ...at } as never;
  m.walls.w = { id: 'w', name: 'w', baseline: [PROBES.wall, [4000, 9000]], justification: 'center', ...at } as never;
  ring(m, 'pg', [0, 0]);
  m.extrusions.gx = { id: 'gx', name: 'gx', outerProfileId: 'pg', holeProfileIds: [], height: 100, baseOffset: 0, levelId: LEVEL_0_ID } as never;
  m.componentDefs.d = { id: 'd', name: 'd', memberIds: ['gx'] } as never;
  m.groups.g = { id: 'g', name: 'g', defId: 'd', transform: { position: PROBES.group, rotation: 0 }, ...at } as never;
  m.terrains.t = {
    id: 't', name: 't', boundary: [[...PROBES.terrain, 0], [6300, 7000, 0], [6300, 7300, 0]], points: {}, contours: {}, regions: {}, ...at,
  } as never;
  m.annotations.n = { id: 'n', kind: 'text', text: 'n', position: PROBES.text, ...at } as never;
  return m;
};
/** The scene with a stair whose foot corner lands on the stair probe. */
const withStair = (extra: object): SceneModel => {
  useStore.setState({ model: scene(extra), activeLevelId: LEVEL_0_ID });
  const id = s().addStair({ position: PROBES.stair });
  const m = structuredClone(s().model);
  Object.assign(m.stairs![id], { levelId: LEVEL_0_ID, ...extra });
  m.annotations.n = { ...m.annotations.n };
  return m;
};
/** A stair corner (its exact place depends on the stair's own frame). */
const stairCorner = (m: SceneModel): P => {
  const without = structuredClone(m);
  without.stairs = {};
  const rest = allSnapCandidates(without).length;
  const all = allSnapCandidates(m);
  // The stair is pushed last, before the origin.
  return all[rest - 1].start as P;
};
const shown = (m: SceneModel, vis: SnapVisibility): string[] => {
  const c = allSnapCandidates(m, undefined, vis);
  const corner = stairCorner(m);
  return Object.entries({ ...PROBES, stair: corner }).filter(([, p]) => has(c, p)).map(([k]) => k);
};
const ALL = Object.keys(PROBES);

describe('allSnapCandidates follows what is drawn', () => {
  it('without a visibility every element is a target (as before)', () => {
    const m = withStair({ levelId: 'level-1', layerId: 'L', renovation: 'demolition' });
    const c = allSnapCandidates(m);
    for (const k of ALL.filter((k) => k !== 'stair')) expect(has(c, PROBES[k]), k).toBe(true);
    expect(has(c, stairCorner(m))).toBe(true);
  });

  it('the storey on screen keeps its own targets and drops those of another', () => {
    const vis: SnapVisibility = { levelId: LEVEL_0_ID };
    expect(shown(withStair({}), vis)).toEqual(ALL);
    expect(shown(withStair({ levelId: 'level-1' }), vis)).toEqual([]);
    // Shown on every storey, or reaching down to this one: still a target. (A stair has no span of its own.)
    expect(shown(withStair({ levelId: 'level-1', allLevels: true }), vis)).toEqual(ALL.filter((k) => k !== 'stair'));
    expect(shown(withStair({ levelId: 'level-1', levelSpan: { above: 0, below: 1 } }), vis)).toEqual(ALL.filter((k) => k !== 'stair'));
    // No storey (3D, an open group): every storey counts.
    expect(shown(withStair({ levelId: 'level-1' }), { levelId: null })).toEqual(ALL);
  });

  it('a hidden layer drops its elements', () => {
    expect(shown(withStair({ layerId: 'L' }), { hiddenLayerIds: { L: true } })).toEqual([]);
    expect(shown(withStair({ layerId: 'L' }), { hiddenLayerIds: {} })).toEqual(ALL);
  });

  it('a filtered status, and the eye, drop their elements', () => {
    const m = withStair({ renovation: 'demolition' });
    expect(shown(m, { reno: renoContext(m, 'f') })).toEqual([]);
    const stairId = Object.keys(m.stairs!)[0];
    const eye = withElementHides(null, m.renovationStyles, { w: true, x: true, [stairId]: true });
    expect(shown(m, { reno: eye })).toEqual(ALL.filter((k) => !['wall', 'solid', 'stair'].includes(k)));
  });

  it('a ceiling is a target on the ceiling plan that draws it, not on the floor plan', () => {
    const m = scene({});
    (m.extrusions.x as { part?: string }).part = 'ceiling';
    expect(has(allSnapCandidates(m, undefined, { levelId: LEVEL_0_ID }), PROBES.solid)).toBe(false);
    expect(has(allSnapCandidates(m, undefined, { levelId: LEVEL_0_ID, partsPlan: 'ceiling' }), PROBES.solid)).toBe(true);
  });

  it('an element in hand stays a target (its ghost is on screen)', () => {
    const m = scene({ levelId: 'level-1', layerId: 'L' });
    const vis: SnapVisibility = { levelId: LEVEL_0_ID, hiddenLayerIds: { L: true }, inHand: new Set(['w', 'x']) };
    const c = allSnapCandidates(m, undefined, vis);
    expect(has(c, PROBES.wall)).toBe(true);
    expect(has(c, PROBES.solid)).toBe(true);
    expect(has(c, PROBES.fill)).toBe(false);
  });

  it('the project origin is always a target, and the memo tells visibilities apart', () => {
    const m = scene({ levelId: 'level-1' });
    const off: SnapVisibility = { levelId: LEVEL_0_ID };
    expect(has(activeSnapCandidates(m, null), PROBES.wall)).toBe(true);
    const c = activeSnapCandidates(m, null, undefined, off);
    expect(has(c, PROBES.wall)).toBe(false);
    expect(has(c, [0, 0])).toBe(true);
    expect(activeSnapCandidates(m, null, undefined, off)).toBe(c);
    expect(has(activeSnapCandidates(m, null), PROBES.wall)).toBe(true);
  });
});

describe('the commands pass what their tile draws', () => {
  const wallOn = (extra: object): SceneModel => {
    const m = scene({});
    m.walls = { w: { id: 'w', name: 'w', baseline: [PROBES.wall, [4000, 9000]], justification: 'center', ...extra } as never };
    return m;
  };
  const moveTo = (p: P) => {
    s().startSelectionMove({ ...emptySelectionRefs(), extrusionIds: ['x'] });
    s().setMoveBase(PROBES.solid);
    s().moveCursor([p[0] + 5, p[1]], false, 50);
    return s().move!.snap ?? null;
  };

  it('Move lands on a wall of this storey, not of another', () => {
    useStore.setState({ model: wallOn({ levelId: LEVEL_0_ID }), activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
    expect(moveTo(PROBES.wall)?.point).toEqual(PROBES.wall);
    useStore.setState({ model: wallOn({ levelId: 'level-1' }), move: null });
    expect(moveTo(PROBES.wall)).toBeNull();
  });

  it('Move passes over a wall on a hidden layer and one the filter hides', () => {
    useStore.setState({ model: wallOn({ levelId: LEVEL_0_ID, layerId: 'L' }), activeLevelId: LEVEL_0_ID, hiddenLayerIds: { L: true } });
    expect(moveTo(PROBES.wall)).toBeNull();
    useStore.setState({ model: wallOn({ levelId: LEVEL_0_ID, renovation: 'demolition' }), hiddenLayerIds: {}, activeRenovationFilterId: 'f', move: null });
    expect(moveTo(PROBES.wall)).toBeNull();
    useStore.setState({ activeRenovationFilterId: null, move: null });
    expect(moveTo(PROBES.wall)?.point).toEqual(PROBES.wall);
  });

  it('Push/pull passes over a wall of another storey', () => {
    const run = (levelId: string) => {
      const m = wallOn({ levelId });
      useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {}, pushpull: null });
      s().startPushPull('ps-e1');
      s().pushPullCursor([PROBES.wall[0] + 5, PROBES.wall[1]], 50);
      return s().pushpull!.snap ?? null;
    };
    expect(run(LEVEL_0_ID)?.point).toEqual(PROBES.wall);
    expect(run('level-1')).toBeNull();
  });

  it('an open group or terrain, and reveal, draw every storey and status', () => {
    useStore.setState({ model: wallOn({ levelId: 'level-1', renovation: 'demolition' }), activeLevelId: LEVEL_0_ID, hiddenLayerIds: {}, activeRenovationFilterId: 'f' });
    const seen = () => has(allSnapCandidates(s().model, undefined, snapVisibilityOf(s())), PROBES.wall);
    expect(seen()).toBe(false);
    useStore.setState({ activeGroupId: 'g' });
    expect(seen()).toBe(true);
    useStore.setState({ activeGroupId: null, activeTerrainId: 't' });
    expect(seen()).toBe(true);
    useStore.setState({ activeTerrainId: null, revealHiddenInView: true });
    expect(seen()).toBe(true);
  });

  it('with the plan cut on, a wall of the storey below that the cut draws stays a target', () => {
    const m = wallOn({ levelId: LEVEL_0_ID, height: 6000 });
    useStore.setState({ model: m, activeLevelId: 'level-1', hiddenLayerIds: {} });
    const seen = () => has(allSnapCandidates(s().model, undefined, snapVisibilityOf(s())), PROBES.wall);
    expect(seen()).toBe(false);
    useDisplayPrefs.getState().setPlanCut(true);
    expect(seen()).toBe(true);
    useStore.setState({ model: wallOn({ levelId: LEVEL_0_ID, height: 2000 }) });
    expect(seen()).toBe(false);
  });

  it('with the plan cut on, a wall standing on the storey above is not a target', () => {
    // Its base sits exactly at the top of the view range: the cut draws nothing of it.
    useStore.setState({ model: wallOn({ levelId: 'level-1' }), activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
    useDisplayPrefs.getState().setPlanCut(true);
    expect(snapVisibilityOf(s()).drawnIds?.has('w')).toBe(false);
    expect(moveTo(PROBES.wall)).toBeNull();
    // A wall of this storey still is.
    useStore.setState({ model: wallOn({ levelId: LEVEL_0_ID }), move: null });
    expect(moveTo(PROBES.wall)?.point).toEqual(PROBES.wall);
  });

  it('the visibility keeps its identity while nothing it reads changes', () => {
    useStore.setState({ model: wallOn({}), activeLevelId: LEVEL_0_ID });
    expect(snapVisibilityOf(s())).toBe(snapVisibilityOf(s()));
  });
});

describe('planCutPieceDraws', () => {
  const job = (lo: number, hi: number, stair = false) => ({
    id: 'j',
    selectId: 'j',
    meshes: [{ positions: new Float32Array([0, 0, lo, 1, 0, hi, 0, 1, hi]), indices: new Uint32Array([0, 1, 2]) }] as never,
    ...(stair ? { stairId: 'j' } : {}),
  });
  const range = { bottomZ: 0, cutZ: 1200, topZ: 3000 };
  it('the cut and below draw for any storey, the overhead only for this one', () => {
    expect(planCutPieceDraws(job(0, 3000), range, false)).toBe(true);
    expect(planCutPieceDraws(job(-3000, 0), range, false)).toBe(true);
    expect(planCutPieceDraws(job(-3000, -1), range, false)).toBe(false);
    expect(planCutPieceDraws(job(2000, 2500), range, false)).toBe(false);
    expect(planCutPieceDraws(job(2000, 2500), range, true)).toBe(true);
    // Based at the top (the next storey's floor): nothing, even on this storey.
    expect(planCutPieceDraws(job(3000, 6000), range, true)).toBe(false);
    // A flight of this storey above the cut draws up to the top.
    expect(planCutPieceDraws(job(1500, 3000, true), range, true)).toBe(true);
  });
});

describe('the draw snap drops hidden layers and statuses too', () => {
  it('walls, lines and stairs', () => {
    const m = withStair({ layerId: 'L' });
    const corner = stairCorner(m);
    const hidden = wallSnapCandidates(m, null, { L: true });
    for (const p of [PROBES.wall, PROBES.line, PROBES.solid, corner]) {
      expect(has(wallSnapCandidates(m), p)).toBe(true);
      expect(has(hidden, p)).toBe(false);
    }
    const d = withStair({ renovation: 'demolition' });
    expect(has(wallSnapCandidates(d, renoContext(d, 'f')), stairCorner(d))).toBe(false);
  });
});
