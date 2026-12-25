/**
 * Incremental scale stage 8 guards: the 2D derived runtime.
 *
 * - **DerivedTable**: an element the steps did not dirty is served as it is,
 *   a dirtied one is signature-checked, an unknown path checks everything, an
 *   equal recompute keeps the old object, an unsealed model computes uncached;
 *   and a `dirty` mapping that misses a dependency is caught by the oracle.
 * - **Scoped == full fuzz** on medium plus the recorder inputs (wall types,
 *   thickness and height parameters, roof-trimmed walls), three slabs with a
 *   hole and the medium rooms and stair: along seeded store edits (walls moved,
 *   deleted, retyped, thickened and raised; parameters, levels, stairs, groups,
 *   solids, hole edges, materials, wall types, rooms; undo and redo), every
 *   consumer (extrusion plan region, wall bands with their key order, wall
 *   layers, wall skins, room boundaries) equals its full recompute, read
 *   every step, every third step (several steps per read) and on an old model
 *   from the history. DEV shadow checks run on the store's own steps and must
 *   report nothing. The shadow itself reads the plan regions every fifth
 *   step, so that fuzz never walks a long path; a second fuzz runs as
 *   production does (no shadow, no freeze) and reads only after gaps of 1 to
 *   40 edits, with Space switches, reloads and undo and redo runs.
 * - **Identity**: an edit keeps every derived object it did not touch.
 * - **Read recorder**: each consumer's compute reads only the tables its
 *   signature and dirty mapping cover.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import {
  DerivedTable,
  derivedConfig,
  LEVEL_0_ID,
  extrusionPlanRegion,
  extrusionPlanRegions,
  extrusionRegion,
  resolveWallBands,
  resolveWallLayers,
  runAllDerivedShadows,
  serializeModel,
  shadowStats,
  type Id,
  type MultiPoly,
  type SceneModel,
} from '@core/index';
import { computeResolvedBandsFull, computeWallLayersFull, storeyCacheKeys, storeyStats } from '@core/wall/junctions';
import { skinCacheKeys, skinStats, wallSkinGeometry, wallSkinGeometryFresh } from '@core/wall/skins';
import { computeRoomBoundary, resolveRoomBoundary, roomCacheKeys, roomStats } from '@core/rooms';
import { buildStoreyUnion, storeyWallUnion, unionCacheKeys, unionStats, type RoomWallPhase } from '@core/wall/enclosure';
import { emptyReadSet, readsMissingFrom, recordReads, type ReadSet } from '@core/deps/readRecorder';
import { sameValue } from '@core/sameValue';
import { MAX_STEP_WALK } from '@core/deps/modelSteps';
import { derivedShadowEnabled, setDerivedShadow, setFreezeModels } from '@state/commitDraft';
import { generateStressProject } from '@state/stress/catalog';
import { useStore } from '@state/store';
import { fuzzEdits, model2d, move, untyped } from './helpers/fuzz2d';
import { RECORDER_WALL_TYPE } from './helpers/recorderFixture';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

/** Every consumer against its full recompute on `m`; returns what differs. */
const fullCheck = (m: SceneModel): string[] => {
  const bad: string[] = [];
  for (const ex of Object.values(m.extrusions))
    if (!sameValue(extrusionPlanRegion(m, ex), extrusionRegion(m, ex))) bad.push(`region ${ex.id}`);
  const bands = resolveWallBands(m);
  const full = computeResolvedBandsFull(m);
  if ([...bands.keys()].join() !== [...full.keys()].join()) bad.push('band key order');
  for (const [id, b] of full) if (!sameValue(bands.get(id), b)) bad.push(`band ${id}`);
  const layers = resolveWallLayers(m);
  const fullLayers = computeWallLayersFull(m);
  if ([...layers.keys()].join() !== [...fullLayers.keys()].join()) bad.push('layer key order');
  for (const [id, l] of fullLayers) if (!sameValue(layers.get(id), l)) bad.push(`layers ${id}`);
  for (const id of Object.keys(m.walls)) if (!sameValue(wallSkinGeometry(m, id), wallSkinGeometryFresh(m, id))) bad.push(`skins ${id}`);
  const unions = new Map<string, MultiPoly | null>();
  const unionOf = (mm: SceneModel, levelId: Id, phase: RoomWallPhase) => {
    const k = `${levelId}|${phase}`;
    if (!unions.has(k)) unions.set(k, buildStoreyUnion(mm, levelId, phase));
    return unions.get(k)!;
  };
  for (const r of Object.values(m.rooms ?? {})) if (!sameValue(resolveRoomBoundary(m, r), computeRoomBoundary(m, r, unionOf))) bad.push(`room ${r.id}`);
  return bad;
};

describe('DerivedTable', () => {
  /** A table over extrusion heights with a configurable dirty mapping. */
  const heights = (dirty: 'exact' | 'none') => {
    let computes = 0;
    const t = new DerivedTable<{ h: number }>({
      name: 'test heights',
      tables: ['extrusions'],
      signature: (m, id) => (m.extrusions[id] ? [m.extrusions[id]] : null),
      compute: (m, id) => (computes++, { h: Math.round(m.extrusions[id].height) }),
      dirty: ({ changes }) => (dirty === 'none' ? [] : (changes.tables.get('extrusions') ?? [])),
      owner: 'extrusions',
    });
    return { t, computes: () => computes };
  };

  it('serves undirtied entries as they are, checks dirtied ones, keeps an equal result, computes uncached off the store', () => {
    s().loadJson(serializeModel(generateStressProject('medium', 1)));
    const { t, computes } = heights('exact');
    const ids = Object.keys(s().model.extrusions);
    for (const id of ids) t.get(s().model, id);
    expect(computes()).toBe(ids.length);
    const id = untyped()[0];
    const before = t.get(s().model, id);
    s().setExtrusionHeight(id, s().model.extrusions[id].height + 0.1); // rounds to the same value
    for (const x of ids) t.get(s().model, x);
    expect(computes()).toBe(ids.length + 1); // only the dirtied one, its signature changed
    expect(t.get(s().model, id)).toBe(before); // early cutoff: equal value, old object
    expect(t.stats.cutoffs).toBe(1);
    s().setExtrusionHeight(id, s().model.extrusions[id].height + 500);
    expect(t.get(s().model, id)!.h).toBe(Math.round(s().model.extrusions[id].height));
    // An unsealed copy is computed without the cache.
    const loose = { ...s().model, extrusions: { ...s().model.extrusions } };
    const n = t.stats.uncached;
    t.get(loose as SceneModel, id);
    expect(t.stats.uncached).toBe(n + 1);
  });

  it('an unknown path (a load) re-checks every entry; an old model from the history is right too', () => {
    s().loadJson(serializeModel(generateStressProject('medium', 1)));
    const { t } = heights('exact');
    const ids = Object.keys(s().model.extrusions);
    for (const id of ids) t.get(s().model, id);
    const old = s().model;
    const x = untyped()[1];
    s().setExtrusionHeight(x, old.extrusions[x].height + 300);
    expect(s().model).not.toBe(old);
    expect(t.get(s().model, x)!.h).toBe(Math.round(old.extrusions[x].height + 300));
    const unknown = t.stats.unknownSteps;
    expect(t.get(old, x)!.h).toBe(Math.round(old.extrusions[x].height)); // back to the older model
    expect(t.stats.unknownSteps).toBe(unknown + 1);
    s().loadJson(serializeModel(s().model));
    expect(t.get(s().model, x)!.h).toBe(Math.round(old.extrusions[x].height + 300));
  });

  it('the guard can fail: a dirty mapping that misses the change serves a stale value the oracle reports', () => {
    s().loadJson(serializeModel(generateStressProject('medium', 1)));
    const { t } = heights('none');
    const id = untyped()[0];
    t.get(s().model, id);
    s().setExtrusionHeight(id, s().model.extrusions[id].height + 400);
    expect(sameValue(t.get(s().model, id), t.fresh(s().model, id))).toBe(false);
  });
});

/**
 * The fuzz's store edits (22 kinds), each returning whether it ran. `rnd` drives
 * every choice, so a seed fixes the sequence.
 */
describe('stage 8: 2D consumers scoped == full', () => {
  it('the fixture exercises every consumer', () => {
    const m = model2d();
    expect(Object.values(m.walls).filter((w) => w.wallTypeId === RECORDER_WALL_TYPE).length).toBe(20);
    expect(Object.values(m.rooms ?? {}).filter((r) => r.seed).length).toBe(16);
    expect(Object.values(m.extrusions).filter((e) => (e.holeProfileIds ?? []).length).length).toBe(3);
    expect(Object.values(m.stairs ?? {}).some((st) => st.cutsSlabs)).toBe(true);
    s().loadJson(serializeModel(m));
    const mm = s().model;
    expect(Object.values(mm.extrusions).some((ex) => extrusionPlanRegion(mm, ex).length > 1 || extrusionPlanRegion(mm, ex)[0]?.holes.length)).toBe(true);
    expect(Object.keys(mm.walls).filter((id) => wallSkinGeometry(mm, id)).length).toBe(20);
    expect(Object.values(mm.rooms ?? {}).filter((r) => resolveRoomBoundary(mm, r).source === 'walls').length).toBeGreaterThan(8);
    expect(fullCheck(mm)).toEqual([]);
  });

  it('120 seeded store edits: every consumer equals its full recompute, read every step, every third step and on an old model', () => {
    s().loadJson(serializeModel(model2d()));
    const runs0 = shadowStats.runs;
    const mism0 = shadowStats.mismatches;
    const skip0 = shadowStats.skipped;
    let seed = 23;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
    const kinds = new Map<string, number>();
    const edits = fuzzEdits(rnd);
    let steps = 0;
    let reads = 0;
    for (let i = 0; i < 120; i++) {
      const [kind, run] = pick(edits);
      const before = s().model;
      if (!run()) continue;
      steps++;
      if (s().model !== before) kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
      // Read every step for the first 60 steps, then every third step (several steps per read).
      if (i < 60 || i % 3 === 0) {
        reads++;
        expect(fullCheck(s().model), `step ${i} ${kind}`).toEqual([]);
      }
      // Now and then an old model from the history (a path the step log cannot walk forward).
      if (i % 25 === 24) {
        const past = s().history.past;
        if (past.length > 3) expect(fullCheck(past[past.length - 3]), `step ${i} history`).toEqual([]);
        expect(fullCheck(s().model), `step ${i} back`).toEqual([]);
      }
    }
    expect(steps).toBeGreaterThan(100);
    expect(reads).toBeGreaterThan(70);
    for (const [k] of edits) if (k !== 'redo') expect(kinds.get(k) ?? 0, k).toBeGreaterThan(0);
    // The incremental paths did the work, so the oracle checked something.
    const st = extrusionPlanRegions.stats;
    // Stair, level and history reads re-check everything, so about a third of reads are checks here.
    expect(st.trusted).toBeGreaterThan(2 * (st.checks + st.uncached));
    expect(st.computes).toBeLessThan(st.checks);
    expect(storeyStats.bandsReused).toBeGreaterThan(storeyStats.bandsResolved);
    expect(skinStats.reused).toBeGreaterThan(skinStats.computed);
    expect(roomStats.reused).toBeGreaterThan(roomStats.computed);
    expect(unionStats.reused).toBeGreaterThan(0);
    // The store's DEV shadow ran on these steps and found nothing.
    expect(shadowStats.runs).toBeGreaterThan(runs0 + 50);
    expect(shadowStats.mismatches).toBe(mism0);
    expect(shadowStats.skipped).toBe(skip0);
    // Every registered consumer (stage 15 adds its own) reports nothing; the five of stage 8 are among them.
    const all = runAllDerivedShadows(s().model);
    expect(Object.keys(all)).toEqual(expect.arrayContaining(['extrusion plan region', 'wall bands', 'wall layers', 'wall skins', 'room boundary']));
    for (const [name, ids] of Object.entries(all)) expect(ids, name).toEqual([]);
  }, 300_000);

  // Stage 8 review: the fuzz above runs with the DEV shadow, which checks one
  // consumer per store step in turn and so reads the plan regions every fifth
  // step: its tables never walk a long path. This one runs as production does
  // (no shadow, no freeze): the consumers are read only after gaps of 1 to 40
  // edits, so a read walks up to MAX_STEP_WALK steps or finds the path unknown
  // (longer, a reload, a Space switch). A walk cut to its last six steps
  // passes the fuzz above and fails this one.
  it('production cadence: no shadow, no freeze, reads after gaps of 1 to 40 edits, Space switches, reloads, undo and redo runs', () => {
    setFreezeModels(false);
    setDerivedShadow(false);
    onTestFinished(() => {
      setFreezeModels(null);
      setDerivedShadow(null);
    });
    expect(derivedShadowEnabled()).toBe(false);
    const runs0 = shadowStats.runs;
    s().loadJson(serializeModel(model2d()));
    // Space B holds a value-equal copy (same level, wall and room ids, new objects).
    const spaceA = s().activeSpaceId as Id;
    const spaceB = s().addSpace('B', '2d3d');
    useStore.setState({ model: { ...s().model, ...JSON.parse(serializeModel(model2d())) } });
    expect(Object.keys(s().model.walls).length).toBe(Object.keys(model2d().walls).length);
    s().switchSpace(spaceA);
    expect(s().activeSpaceId).toBe(spaceA);
    const st0 = { ...extrusionPlanRegions.stats };
    let reads = 0;
    let longReads = 0;
    let switches = 0;
    for (const seed0 of [5, 11]) {
      let seed = seed0;
      const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
      const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
      const edits: [string, () => boolean][] = [
        ...fuzzEdits(rnd),
        ['undo x5', () => {
          for (let k = 0; k < 5; k++) s().undo();
          return true;
        }],
        ['redo x5', () => {
          for (let k = 0; k < 5; k++) s().redo();
          return true;
        }],
        ['space switch', () => {
          s().switchSpace(s().activeSpaceId === spaceA ? spaceB : spaceA);
          switches++;
          return true;
        }],
        ['reload', () => (s().loadJson(serializeModel(s().model)), true)],
      ];
      let since = 0;
      let gap = 1;
      for (let i = 0; i < 150; i++) {
        const [kind, run] = pick(edits);
        const before = s().model;
        if (!run() || s().model === before) continue;
        if (++since < gap) continue;
        // Every changing edit publishes at least one model step, so a gap over MAX_STEP_WALK edits is an unknown path.
        if (since > MAX_STEP_WALK) longReads++;
        since = 0;
        gap = pick([1, 3, 8, 12, 16, 20, 40]);
        reads++;
        expect(fullCheck(s().model), `seed ${seed0} step ${i} ${kind}`).toEqual([]);
      }
    }
    const st = extrusionPlanRegions.stats;
    expect(reads).toBeGreaterThan(15);
    expect(longReads).toBeGreaterThan(3);
    expect(switches).toBeGreaterThan(2);
    expect(st.unknownSteps - st0.unknownSteps).toBeGreaterThanOrEqual(longReads);
    expect(st.trusted - st0.trusted).toBeGreaterThan(0); // short gaps walked the step log
    expect(st.uncached).toBe(st0.uncached); // production models are sealed without the freeze
    expect(shadowStats.runs).toBe(runs0);
  }, 300_000);

  it('identity: an edit keeps every derived object it did not touch', () => {
    s().loadJson(serializeModel(model2d()));
    const snap = () => {
      const m = s().model;
      return {
        regions: new Map(Object.values(m.extrusions).map((ex) => [ex.id, extrusionPlanRegion(m, ex)] as const)),
        bands: new Map(resolveWallBands(m)),
        skins: new Map(Object.keys(m.walls).map((id) => [id, wallSkinGeometry(m, id)] as const)),
        rooms: new Map(Object.values(m.rooms ?? {}).map((r) => [r.id, resolveRoomBoundary(m, r)] as const)),
      };
    };
    const changed = <V,>(a: Map<string, V>, b: Map<string, V>) => [...b].filter(([k, v]) => a.get(k) !== v).map(([k]) => k);
    const a = snap();
    // An object width edit: only the instance's members' regions are new; no band, skin or room is.
    const m = s().model;
    const gid = Object.keys(m.groups).find((id) => Object.values(m.groups[id].variables ?? {}).some((v) => v.name === 'Width' && !v.expr))!;
    const vid = Object.values(m.groups[gid].variables!).find((v) => v.name === 'Width')!.id;
    s().setVariableValue({ kind: 'group', id: gid } as never, vid, m.groups[gid].variables![vid].value + 40);
    expect(s().model).not.toBe(m);
    const b = snap();
    const members = new Set(m.componentDefs[m.groups[gid].defId].memberIds);
    const reg = changed(a.regions, b.regions);
    expect(reg.length).toBeGreaterThan(0);
    expect(reg.every((id) => members.has(id))).toBe(true);
    expect(changed(a.bands, b.bands)).toEqual([]);
    expect(changed(a.skins, b.skins)).toEqual([]);
    expect(changed(a.rooms, b.rooms)).toEqual([]);
    // A wall move: bands change on that wall's storey only, rooms only there.
    const w = Object.values(s().model.walls).find((x) => x.levelId && x.levelId !== 'level-0') ?? Object.values(s().model.walls)[0];
    const lvl = w.levelId ?? 'level-0';
    move({ wallIds: [w.id] }, 0, 150);
    const c = snap();
    const mm = s().model;
    const bandIds = changed(b.bands, c.bands);
    expect(bandIds).toContain(w.id);
    expect(bandIds.every((id) => (mm.walls[id].levelId ?? 'level-0') === lvl)).toBe(true);
    expect(changed(b.rooms, c.rooms).every((id) => (mm.rooms![id].levelId ?? 'level-0') === lvl)).toBe(true);
    // A region the move changed (a slab glued or linked to the wall) changed in value: equal ones kept their object.
    expect(changed(b.regions, c.regions).every((id) => !sameValue(b.regions.get(id), c.regions.get(id)))).toBe(true);
    expect(changed(b.bands, c.bands).every((id) => !sameValue(b.bands.get(id), c.bands.get(id)))).toBe(true);
    // Undo hands back the objects of the step before.
    // Undo: what the move did not change is still the same object; what it changed is back to the old value
    // (a new object: each element keeps one entry, the latest).
    s().undo();
    const d = snap();
    for (const k of ['bands', 'regions', 'rooms'] as const) {
      const moved = new Set(changed(b[k] as Map<string, unknown>, c[k] as Map<string, unknown>));
      for (const id of changed(b[k] as Map<string, unknown>, d[k] as Map<string, unknown>)) {
        expect(moved.has(id), `${k} ${id}`).toBe(true);
        expect(sameValue((b[k] as Map<string, unknown>).get(id), (d[k] as Map<string, unknown>).get(id)), `${k} ${id}`).toBe(true);
      }
    }
  }, 120_000);
});

describe('stage 8: read recorder', () => {
  const fields = (...names: string[]): ReadSet => {
    const r = emptyReadSet();
    for (const n of names) {
      r.fields.add(n);
      r.enumerated.add(n);
    }
    return r;
  };

  it('each consumer reads only what its signature and dirty mapping cover', () => {
    const m = model2d();
    // Plan region: the DerivedTable's declared tables.
    const region = recordReads(m, (mm) => Object.values(mm.extrusions).map((ex) => extrusionRegion(mm, ex)));
    expect(readsMissingFrom(region.reads, fields(...extrusionPlanRegions.spec.tables))).toEqual([]);
    // Wall bands: walls (by record), and their thickness through wall types and parameters (a value in the signature).
    const bands = recordReads(m, (mm) => computeResolvedBandsFull(mm));
    expect(readsMissingFrom(bands.reads, fields('walls', 'wallTypes', 'parameters'))).toEqual([]);
    // Wall layers add each wall's base and top (levels, parameters, roofs: values in the signature).
    const layers = recordReads(m, (mm) => computeWallLayersFull(mm));
    expect(readsMissingFrom(layers.reads, fields('walls', 'wallTypes', 'parameters', 'levels', 'roofs'))).toEqual([]);
    // Skins: the band, the wall, its type, thickness and skin materials.
    const skins = recordReads(m, (mm) => Object.keys(mm.walls).map((id) => wallSkinGeometryFresh(mm, id)));
    expect(readsMissingFrom(skins.reads, fields('walls', 'wallTypes', 'parameters', 'materials'))).toEqual([]);
    // Rooms: the room and its storey's union (walls shown on that storey: levels; their bands).
    const rooms = recordReads(m, (mm) => Object.values(mm.rooms ?? {}).map((r) => computeRoomBoundary(mm, r, buildStoreyUnion)));
    expect(readsMissingFrom(rooms.reads, fields('rooms', 'walls', 'wallTypes', 'parameters', 'levels'))).toEqual([]);
    // Non-vacuous: each read its main tables.
    expect([...region.reads.fields]).toEqual(expect.arrayContaining(['extrusions', 'profiles', 'edges', 'stairs']));
    expect([...skins.reads.fields]).toEqual(expect.arrayContaining(['wallTypes', 'materials']));
    expect([...rooms.reads.fields]).toEqual(expect.arrayContaining(['rooms', 'walls']));
  });
});

describe('stage 8 review: cross-model caches are pruned and frozen', () => {
  /** Read every consumer on the store's current model (what the plan renderers do). */
  const readAll = (): SceneModel => {
    const m = s().model;
    for (const ex of Object.values(m.extrusions)) extrusionPlanRegion(m, ex);
    resolveWallLayers(m);
    for (const id of Object.keys(m.walls)) wallSkinGeometry(m, id);
    for (const r of Object.values(m.rooms ?? {})) resolveRoomBoundary(m, r);
    return m;
  };
  /** Every cached key the model `m` does not have. */
  const stale = (m: SceneModel): string[] => {
    const has = (t: object | undefined, id: string) => !!t && Object.prototype.hasOwnProperty.call(t, id);
    const levels = new Set(Object.values(m.walls).map((w) => w.levelId ?? LEVEL_0_ID));
    const out: string[] = [];
    // The DerivedTable lists no keys: it may hold at most the extrusions the model has.
    if (extrusionPlanRegions.size > Object.keys(m.extrusions).length) out.push(`regions ${extrusionPlanRegions.size}`);
    const sk = storeyCacheKeys();
    for (const l of [...sk.bands, ...sk.layers]) if (!levels.has(l)) out.push(`storey ${l}`);
    for (const id of skinCacheKeys()) if (!has(m.walls, id)) out.push(`skin ${id}`);
    for (const id of roomCacheKeys()) if (!has(m.rooms, id)) out.push(`room ${id}`);
    for (const k of unionCacheKeys()) {
      const l = k.slice(0, k.lastIndexOf('|'));
      if (l !== LEVEL_0_ID && !has(m.levels, l)) out.push(`union ${k}`);
    }
    return out;
  };

  it('loads, deletions and emptied tables drop the entries of what is gone; an undo brings them back right', () => {
    for (const seed of [1, 2, 3]) {
      s().loadJson(serializeModel(generateStressProject('medium', seed)));
      const m = readAll();
      expect(stale(m), `seed ${seed}`).toEqual([]);
      expect(extrusionPlanRegions.size).toBe(Object.keys(m.extrusions).length);
    }
    // Deletions through the store.
    const m0 = s().model;
    const walls = Object.keys(m0.walls).slice(0, 5);
    for (const id of walls) s().deleteWall(id);
    const room = Object.keys(m0.rooms ?? {})[0];
    expect(room).toBeTruthy();
    s().deleteRoom(room);
    let m = readAll();
    expect(stale(m)).toEqual([]);
    for (const id of walls) expect(skinCacheKeys()).not.toContain(id);
    expect(roomCacheKeys()).not.toContain(room);
    // Undo brings them back, computed afresh and equal to the full recompute.
    for (let i = 0; i < walls.length + 1; i++) s().undo();
    m = readAll();
    expect(Object.keys(m.walls)).toEqual(expect.arrayContaining(walls));
    expect(m.rooms?.[room]).toBeTruthy();
    expect(fullCheck(m)).toEqual([]);
    // A model with no extrusions, walls or rooms (nothing reads the consumers): the store step prunes.
    useStore.setState({ model: { ...s().model, extrusions: {}, walls: {}, rooms: {} } });
    expect(extrusionPlanRegions.size).toBe(0);
    expect(skinCacheKeys()).toEqual([]);
    expect(roomCacheKeys()).toEqual([]);
    expect(storeyCacheKeys()).toEqual({ bands: [], layers: [] });
  }, 120_000);

  it('values shared across models are deep-frozen when models are, so a write into one throws', () => {
    s().loadJson(serializeModel(model2d())); // has typed walls (skins)
    const w = Object.values(s().model.walls)[0];
    s().setWallHeight(w.id, (w.height ?? 2700) + 100);
    expect(derivedConfig.freeze).toBe(true);
    const m = s().model;
    const deepFrozen = (x: unknown): boolean =>
      !x || typeof x !== 'object' || ArrayBuffer.isView(x) || (Object.isFrozen(x) && Object.values(x).every(deepFrozen));
    const band = resolveWallBands(m).get(w.id)!;
    expect(deepFrozen(extrusionPlanRegion(m, Object.values(m.extrusions)[0]))).toBe(true);
    expect(deepFrozen(band)).toBe(true);
    expect(deepFrozen(resolveWallLayers(m).get(w.id))).toBe(true);
    const skinWall = Object.keys(m.walls).find((id) => wallSkinGeometry(m, id));
    expect(skinWall).toBeTruthy();
    expect(deepFrozen(wallSkinGeometry(m, skinWall!))).toBe(true);
    const room = Object.values(m.rooms ?? {}).find((r) => r.seed);
    expect(room).toBeTruthy();
    expect(deepFrozen(resolveRoomBoundary(m, room!))).toBe(true);
    const union = storeyWallUnion(m, room!.levelId ?? LEVEL_0_ID, 'after');
    expect(union).toBeTruthy();
    expect(deepFrozen(union)).toBe(true);
    expect(() => {
      (band.polys as unknown[]).push(null);
    }).toThrow();
  }, 60_000);
});
