// @vitest-environment jsdom
/**
 * Free doors and windows (v118), PR B: geometry, plan, 3D and views. A free
 * opening is drawn, picked, boxed and snapped on its own storey, layer, eye
 * and status; its typed body goes to 3D, sections and elevations from its own
 * frame; it belongs to no wall (the wall index and the wall cut never see it);
 * a free window's plan symbol has no wall face lines.
 */
import './ui/indexedDBStub';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  clearOpeningTypeCache,
  createOpening,
  createWall,
  emptyModel,
  gatherSectionJobs,
  isFreeOpening,
  LEVEL_0_ID,
  openingHostFrame,
  openingsOfWall,
  pickCandidatesAt,
  pickCandidate3d,
  resolveOpeningObject,
  typedOpeningPlanSymbol,
  wallSnapCandidates,
  projectOpeningsElevation,
  projectOpeningBodiesElevation,
  type Id,
  type OpeningObjectType,
  type RenoContext,
  type RenovationStatus,
  type SceneModel,
} from '@core/index';
import { isElementOnStorey } from '@core/view/planCut';
import { unitsInRect } from '@core/marqueeUnits';
import { wallMeshInputs } from '@core/wall/mesh';
import { type FreeOpeningSpec } from '@core/wall/openings';
import { openingItems3d, visibleOpenings3d } from '../src/render/scene3d/openingParts3d';
import { hlrLiveIds } from '../src/render/projection/hlrCache';
import { buildOpeningTypeFixture, type OpeningTypeFixture } from './helpers/openingTypeFixture';

const INITIAL_STATE = useStore.getState();
let fx: OpeningTypeFixture;
let windowType: OpeningObjectType;

beforeAll(() => {
  fx = buildOpeningTypeFixture();
  useStore.setState(INITIAL_STATE, true);
  windowType = structuredClone(fx.type);
  windowType.id = `${fx.type.id}-window`;
  windowType.kind = 'window';
  windowType.rev = `${fx.type.rev}-window`;
  clearOpeningTypeCache();
});
afterEach(() => clearOpeningTypeCache());

const UP = 'lv-up';

const freeSpec = (over: Partial<FreeOpeningSpec> = {}): FreeOpeningSpec => ({
  free: { at: [3000, 2000], angle: 0, thickness: 120 },
  levelId: LEVEL_0_ID,
  width: 900,
  kind: 'door',
  headHeight: 2100,
  ...over,
});

/**
 * A wall along +X at y = 0 (a typed hosted window), a typed free door at
 * (3000, 2000) on level 0, and a free window on the upper storey (3000 up).
 */
const scene = () => {
  const m: SceneModel = emptyModel();
  m.levels[UP] = { id: UP, name: 'Up', elevation: 3000 };
  const wallId = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
  const hosted = createOpening(m, { wallId, segIndex: 0, distance: 1000, width: 1200, kind: 'window', sillHeight: 900, headHeight: 2100 })!;
  const door = createOpening(m, freeSpec())!;
  const upWin = createOpening(m, freeSpec({ levelId: UP, kind: 'window', sillHeight: 900, free: { at: [1000, 4000], angle: Math.PI / 2, thickness: 100 } }))!;
  m.openings![hosted].typeId = windowType.id;
  m.openings![door].typeId = fx.type.id;
  m.openings![upWin].typeId = windowType.id;
  m.openingTypes = { [windowType.id]: windowType, [fx.type.id]: fx.type };
  return { m, wallId, hosted, door, upWin };
};

const hideStatus = (status: RenovationStatus): RenoContext => ({
  filter: { id: 'f', name: 'f', perStatus: { existing: 'show', demolition: 'show', proposed: 'show', [status]: 'hide' } as never },
  styles: {} as never,
});

describe('free opening: wall index and wall cut', () => {
  it('belongs to no wall: openingsOfWall and the wall cut inputs leave it out', () => {
    const { m, wallId, hosted, door } = scene();
    expect(openingsOfWall(m, wallId).map((o) => o.id)).toEqual([hosted]);
    expect(wallMeshInputs(m, wallId)!.openings.map((o) => o.id)).toEqual([hosted]);
    expect(isFreeOpening(m.openings![door])).toBe(true);
  });
});

describe('free opening: plan symbol', () => {
  it('a free window draws no wall face lines; a hosted window still does', () => {
    const { m, hosted, upWin } = scene();
    const h = typedOpeningPlanSymbol(m, m.openings![hosted])!;
    const f = typedOpeningPlanSymbol(m, m.openings![upWin])!;
    expect(h).not.toBeNull();
    expect(f).not.toBeNull();
    // Same type: the hosted symbol has exactly the two face lines more.
    expect(h.solid.length - f.solid.length).toBe(2);
    // The frame says so.
    expect(openingHostFrame(m, m.openings![hosted])!.hosted).toBe(true);
    expect(openingHostFrame(m, m.openings![upWin])!.hosted).toBe(false);
  });
});

describe('free opening: plan pick, marquee and snap', () => {
  it('picks inside its depth on its own storey only, never in a roof plan', () => {
    const { m, door } = scene();
    const ids = (lv: Id | null, roofPlan = false) =>
      pickCandidatesAt(m, [3000, 2000], 20, null, null, lv, { roofPlan }).filter((c) => c.candidate.kind === 'opening').map((c) => (c.candidate as { id: Id }).id);
    expect(ids(LEVEL_0_ID)).toContain(door);
    expect(ids(UP)).not.toContain(door);
    expect(ids(LEVEL_0_ID, true)).not.toContain(door);
    // Off its body: nothing.
    expect(pickCandidatesAt(m, [3000, 2600], 20, null, null, LEVEL_0_ID).some((c) => c.candidate.kind === 'opening')).toBe(false);
    // Inside a group context: not at top level, not picked.
    m.groups['g'] = { id: 'g' } as never;
    expect(pickCandidatesAt(m, [3000, 2000], 20, 'g', null, LEVEL_0_ID).some((c) => c.candidate.kind === 'opening')).toBe(false);
  });

  it('is boxed on its own storey, and left out on a hidden layer, by the eye or by the renovation filter', () => {
    const { m, door } = scene();
    const box = (ctx: Partial<Parameters<typeof unitsInRect>[4]> = {}) =>
      unitsInRect(m, [2000, 1000], [4000, 3000], 'window', { activeLevelId: LEVEL_0_ID, hiddenLayerIds: {}, reno: null, ...ctx }).openingIds;
    expect(box()).toEqual([door]);
    expect(box({ activeLevelId: UP })).toEqual([]);
    m.openings![door].layerId = 'L1';
    expect(box({ hiddenLayerIds: { L1: true } })).toEqual([]);
    expect(box({ reno: { ...hideStatus('demolition'), hiddenIds: new Set([door]) } })).toEqual([]);
    expect(box({ reno: hideStatus('existing') })).toEqual([]);
    m.openings![door].renovation = 'proposed';
    expect(box({ reno: hideStatus('existing') })).toEqual([door]);
  });

  it('offers its outline as snap geometry, not on a hidden layer', () => {
    const { m, door } = scene();
    const hasCorner = (edges: ReturnType<typeof wallSnapCandidates>) =>
      edges.some((e) => Math.abs(e.start[0] - 2550) < 1e-6 && Math.abs(e.start[1] - 2060) < 1e-6);
    expect(hasCorner(wallSnapCandidates(m))).toBe(true);
    m.openings![door].layerId = 'L1';
    expect(hasCorner(wallSnapCandidates(m, null, { L1: true }))).toBe(false);
  });

  it('3D pick refuses it on a locked layer of its own', () => {
    const { m, door } = scene();
    const ctx = { activeGroupId: null, activeTerrainId: null, focusMemberId: null, lockedLayerIds: { L1: true } };
    expect(pickCandidate3d(m, { kind: 'opening', id: door } as never, ctx)).toEqual({ kind: 'opening', id: door });
    m.openings![door].layerId = 'L1';
    expect(pickCandidate3d(m, { kind: 'opening', id: door } as never, ctx)).toBeNull();
  });

  it('belongs to its own storey for the plan cut overhead scope', () => {
    const { m, door, upWin, hosted } = scene();
    expect(isElementOnStorey(m, door, LEVEL_0_ID)).toBe(true);
    expect(isElementOnStorey(m, door, UP)).toBe(false);
    expect(isElementOnStorey(m, upWin, UP)).toBe(true);
    expect(isElementOnStorey(m, hosted, LEVEL_0_ID)).toBe(false);
  });
});

describe('free opening: 3D', () => {
  it('is drawn by its own frame, layer and status', () => {
    const { m, door, upWin } = scene();
    const item = openingItems3d(m, null, {}).find((i) => i.id === upWin)!;
    expect(item).toBeDefined();
    expect(item.wallId).toBeUndefined();
    // Sill on the upper storey: 3000 + 900.
    expect(item.position[2]).toBeCloseTo(3900, 6);
    expect(item.rotation[2]).toBeCloseTo(Math.PI / 2, 9);
    m.openings![door].layerId = 'L1';
    expect(visibleOpenings3d(m, null, { L1: true }).map((o) => o.id)).not.toContain(door);
    m.openings![upWin].renovation = 'demolition';
    expect(visibleOpenings3d(m, hideStatus('demolition'), {}).map((o) => o.id)).not.toContain(upWin);
    expect(visibleOpenings3d(m, hideStatus('demolition'), {}).map((o) => o.id)).toContain(door);
  });
});

describe('free opening: sections and elevations', () => {
  it('gives section jobs under its own id, filtered by its own layer and status', () => {
    const { m, door } = scene();
    const parts = resolveOpeningObject(m, m.openings![door], { closed: true })!;
    const jobs = gatherSectionJobs(m, {}, {}).filter((j) => j.solidId.startsWith(`${door}/`));
    expect(jobs.map((j) => j.solidId)).toEqual(parts.map((_, i) => `${door}/${door}#${i}`));
    m.openings![door].layerId = 'L1';
    expect(gatherSectionJobs(m, { L1: true }, {}).some((j) => j.solidId.includes(door))).toBe(false);
    delete m.openings![door].layerId;
    // The owner is the opening: its status reaches the job, and a filter hiding it drops the jobs.
    m.openings![door].renovation = 'proposed';
    const tagged = gatherSectionJobs(m, {}, { reno: hideStatus('demolition') }).filter((j) => j.solidId.startsWith(`${door}/`));
    expect(tagged.length).toBe(parts.length);
    expect(tagged.every((j) => j.status === 'proposed')).toBe(true);
    expect(gatherSectionJobs(m, {}, { reno: hideStatus('proposed') }).some((j) => j.solidId.includes(door))).toBe(false);
  });

  it('keeps its HLR cache entries alive', () => {
    const { m, door, hosted } = scene();
    const live = hlrLiveIds(m);
    expect(live.has(door)).toBe(true);
    expect(live.has(hosted)).toBe(false);
  });

  it('projects in elevation from its own storey, and passes the filter by its own id', () => {
    const { m, upWin } = scene();
    // The up window runs along +Y: seen on axis 'y', spanning y 3550..4450, z 3900..5100.
    const rect = projectOpeningsElevation(m, 'y', (id) => id === upWin);
    expect(rect).toHaveLength(4);
    const hs = rect.flat().map((p) => p[0]);
    const vs = rect.flat().map((p) => p[1]);
    expect(Math.min(...hs)).toBeCloseTo(3550, 6);
    expect(Math.max(...hs)).toBeCloseTo(4450, 6);
    expect(Math.min(...vs)).toBeCloseTo(3900, 6);
    expect(Math.max(...vs)).toBeCloseTo(5100, 6);
    expect(projectOpeningsElevation(m, 'y', (id) => id !== upWin)).toHaveLength(0);
    expect(projectOpeningBodiesElevation(m, 'y', (id) => id === upWin).length).toBeGreaterThan(0);
  });
});
