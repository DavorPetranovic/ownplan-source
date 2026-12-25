// @vitest-environment jsdom
/**
 * Read recorder (incremental scale, stage 3; core/deps/readRecorder.ts): a
 * Proxy that only records which model fields, tables and records a derive
 * reads. Unit behaviour on a small model, then today's reads of the first 2D
 * and 3D consumers on the medium stress project plus the inputs it lacks
 * (tests/helpers/recorderFixture.ts), recorded as the baseline the
 * declared inputs of stages 7 and 8 must cover.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { describe, expect, it } from 'vitest';
import { hosted } from './helpers/hostedOpening';
import { createPolygonProfile, emptyModel, type Id, type SceneModel } from '@core/index';
import { emptyReadSet, readSetSummary, readsMissingFrom, recordReads, type ReadSet } from '@core/deps/readRecorder';
import { sameModelData } from '@core/changeSet';
import { buildWallMesh } from '@core/wall/mesh';
import { buildExtrusionMesh } from '@core/mesh/extrude';
import { extrusionRegion } from '@core/slabs';
import { wallSkinGeometry } from '@core/wall/skins';
import { resolveRoomBoundary } from '@core/rooms';
import { generateStressProject } from '@state/stress/catalog';
import { RECORDER_HEIGHT_PARAM, RECORDER_THICKNESS_PARAM, RECORDER_WALL_TYPE, withRecorderInputs } from './helpers/recorderFixture';

describe('recordReads', () => {
  const small = (): { m: SceneModel; pid: Id } => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000]], 'T');
    m.parameters.p = { id: 'p', name: 'P', value: 3, unit: 'mm' };
    return { m, pid };
  };

  it('records fields, record reads (hits, misses, `in`) and table enumeration; returns the same result', () => {
    const { m, pid } = small();
    const { result, reads } = recordReads(m, (mm) => {
      const n = mm.profiles[pid].edgeIds.length; // a record read
      const miss = mm.walls.nope; // a miss is a read too
      const has = 'p' in mm.parameters;
      const total = Object.values(mm.edges).length; // enumeration
      return { n, miss, has, total };
    });
    expect(result).toEqual({ n: 3, miss: undefined, has: true, total: 3 });
    expect([...reads.fields].sort()).toEqual(['edges', 'parameters', 'profiles', 'walls']);
    expect([...reads.enumerated]).toEqual(['edges']);
    expect([...reads.records.get('profiles')!]).toEqual([pid]);
    expect([...reads.records.get('walls')!]).toEqual(['nope']);
    expect([...reads.records.get('parameters')!]).toEqual(['p']);
  });

  it('hands records back unwrapped and refuses writes', () => {
    const { m, pid } = small();
    const { result } = recordReads(m, (mm) => mm.profiles[pid]);
    expect(result).toBe(m.profiles[pid]);
    expect(() => recordReads(m, (mm) => ((mm.parameters.q = m.parameters.p), 0))).toThrow(/write to parameters/);
    expect(() => recordReads(m, (mm) => ((mm.edges = {}), 0))).toThrow(/write to the model/);
  });

  it('readsMissingFrom names every read a declaration does not cover', () => {
    const { m, pid } = small();
    const { reads } = recordReads(m, (mm) => [mm.profiles[pid], Object.keys(mm.edges), mm.parameters.p]);
    const declared: ReadSet = emptyReadSet();
    declared.fields.add('profiles');
    declared.fields.add('edges');
    declared.records.set('profiles', new Set([pid]));
    expect(readsMissingFrom(reads, declared).sort()).toEqual(['enumerates edges', 'field parameters', 'parameters.p']);
    declared.fields.add('parameters');
    declared.enumerated.add('edges');
    declared.enumerated.add('parameters');
    expect(readsMissingFrom(reads, declared)).toEqual([]);
  });
});

// Stage 3 review fix (second round): on medium alone wallSkinGeometry returned null for every
// wall (no wall types), and no wall type, roof link, extrusion height parameter or wall
// thickness parameter was ever read, so two baselines described early exits. The baselines now
// run on medium plus those inputs (tests/helpers/recorderFixture.ts), and each consumer must
// return a real result on the ids it should, so a vacuous baseline fails.
describe('today’s reads of the first 2D and 3D consumers (medium + recorder inputs, the baseline)', () => {
  const m = withRecorderInputs(generateStressProject('medium', 1));
  const typedWalls = Object.keys(m.walls).filter((id) => m.walls[id].wallTypeId === RECORDER_WALL_TYPE);
  const isMesh = (x: unknown): boolean => !!x && (x as { positions: Float32Array }).positions.length > 0;
  /**
   * Run `f` on every id raw and recorded: same results, the union of what it read, and how
   * many ids gave a real (non-vacuous) result by `real`.
   */
  const reads = (ids: Id[], f: (mm: SceneModel, id: Id) => unknown, real: (x: unknown) => boolean = (x) => x != null) => {
    const fields = new Set<string>();
    const enumerated = new Set<string>();
    const tables = new Set<string>();
    let realCount = 0;
    for (const id of ids) {
      const raw = f(m, id);
      const rec = recordReads(m, (mm) => f(mm, id));
      expect(sameModelData(rec.result, raw), id).toBe(true);
      if (real(raw)) realCount++;
      const s = readSetSummary(rec.reads);
      s.fields.forEach((x) => fields.add(x));
      s.enumerated.forEach((x) => enumerated.add(x));
      Object.keys(s.records).forEach((x) => tables.add(x));
    }
    return { fields: [...fields].sort(), enumerated: [...enumerated].sort(), tables: [...tables].sort(), real: realCount };
  };

  it('the fixture carries the inputs medium lacks', () => {
    expect(typedWalls.length).toBe(Math.ceil(Object.keys(m.walls).length / 2));
    expect(Object.values(m.walls).filter((w) => w.thicknessParameterId === RECORDER_THICKNESS_PARAM).length).toBeGreaterThan(0);
    expect(Object.values(m.walls).every((w) => w.topRoofId && m.roofs?.[w.topRoofId])).toBe(true);
    expect(Object.values(m.extrusions).filter((e) => e.heightParameterId === RECORDER_HEIGHT_PARAM).length).toBeGreaterThan(50);
  });

  it('3D wall mesh (buildWallMesh): its wall, every wall (junctions), every opening, levels, parameters, wall types, roofs', () => {
    expect(reads(Object.keys(m.walls), (mm, id) => buildWallMesh(mm, id), isMesh)).toEqual({
      fields: ['levels', 'openings', 'parameters', 'roofs', 'wallTypes', 'walls'],
      enumerated: ['openings', 'walls'],
      tables: ['levels', 'openings', 'parameters', 'roofs', 'wallTypes', 'walls'],
      real: Object.keys(m.walls).length,
    });
  });

  it('3D extrusion mesh (buildExtrusionMesh): profiles, edges, levels, parameters, slab types, groups and every stair', () => {
    expect(reads(Object.keys(m.extrusions), (mm, id) => buildExtrusionMesh(mm, mm.extrusions[id]), isMesh)).toEqual({
      fields: ['componentDefs', 'edges', 'extrusions', 'groups', 'levels', 'parameters', 'profiles', 'slabTypes', 'stairs'],
      enumerated: ['groups', 'levels', 'stairs'],
      tables: ['componentDefs', 'edges', 'extrusions', 'groups', 'levels', 'parameters', 'profiles', 'slabTypes', 'stairs'],
      real: Object.keys(m.extrusions).length,
    });
  });

  it('2D extrusion plan region (extrusionRegion): no parameters (the plan region does not depend on height)', () => {
    expect(reads(Object.keys(m.extrusions), (mm, id) => extrusionRegion(mm, mm.extrusions[id]), (x) => Array.isArray(x) && x.length > 0)).toEqual({
      fields: ['componentDefs', 'edges', 'extrusions', 'groups', 'levels', 'profiles', 'stairs'],
      enumerated: ['groups', 'levels', 'stairs'],
      tables: ['componentDefs', 'edges', 'extrusions', 'groups', 'levels', 'profiles', 'stairs'],
      real: Object.keys(m.extrusions).length,
    });
  });

  it('2D wall band (wallSkinGeometry): bands on every typed wall; wall types, materials, parameters, every wall', () => {
    const r = reads(Object.keys(m.walls), (mm, id) => wallSkinGeometry(mm, id), (x) => !!x && (x as { bands: unknown[] }).bands.length > 0);
    expect(r).toEqual({
      fields: ['materials', 'parameters', 'wallTypes', 'walls'],
      enumerated: ['walls'],
      tables: ['materials', 'parameters', 'wallTypes', 'walls'],
      real: typedWalls.length,
    });
    // Untyped walls still exit early (null): only the typed ones carry bands.
    for (const id of typedWalls) expect(wallSkinGeometry(m, id)!.bands.length, id).toBe(4);
  });

  it('2D room boundary (resolveRoomBoundary)', () => {
    const rooms = Object.keys(m.rooms ?? {});
    expect(reads(rooms, (mm, id) => resolveRoomBoundary(mm, mm.rooms![id]), (x) => !!x && (x as { outer: unknown[] }).outer.length >= 3)).toEqual({
      fields: ['levels', 'parameters', 'rooms', 'wallTypes', 'walls'],
      enumerated: ['levels', 'walls'],
      tables: ['levels', 'parameters', 'rooms', 'wallTypes', 'walls'],
      real: rooms.length,
    });
  });

  it('on medium alone the wall band baseline would be vacuous (why the fixture exists)', () => {
    const medium = generateStressProject('medium', 1);
    expect(Object.keys(medium.walls).filter((id) => wallSkinGeometry(medium, id) !== null)).toEqual([]);
  });

  it('records a deep-frozen model, and a model with only its root frozen, the same as an unfrozen one (stage 3 review fix)', () => {
    const deepFreeze = (x: unknown): void => {
      if (x === null || typeof x !== 'object' || Object.isFrozen(x)) return;
      Object.freeze(x);
      for (const v of Object.values(x as Record<string, unknown>)) deepFreeze(v);
    };
    const frozen = structuredClone(m);
    deepFreeze(frozen);
    const rootOnly = Object.freeze({ ...m }) as SceneModel;
    const wallIds = Object.keys(m.walls).slice(0, 20);
    for (const id of wallIds) {
      const raw = recordReads(m, (mm) => buildWallMesh(mm, id));
      for (const model of [frozen, rootOnly]) {
        const rec = recordReads(model, (mm) => buildWallMesh(mm, id));
        expect(sameModelData(rec.result, raw.result), id).toBe(true);
        expect(readSetSummary(rec.reads)).toEqual(readSetSummary(raw.reads));
      }
    }
    // Records still come back unwrapped (the frozen objects themselves); writes are still refused.
    const ex = Object.keys(frozen.extrusions)[0];
    expect(recordReads(frozen, (mm) => mm.extrusions[ex]).result).toBe(frozen.extrusions[ex]);
    expect(() => recordReads(frozen, (mm) => ((mm.parameters.q = mm.parameters.p), 0))).toThrow(/write to parameters/);
  });

  it('a declaration without the openings would be caught on a wall with a door', () => {
    const door = hosted(Object.values(m.openings ?? {}).find((o) => o.kind === 'door'));
    const { reads: r } = recordReads(m, (mm) => buildWallMesh(mm, door.wallId));
    const declared = emptyReadSet();
    for (const f of ['levels', 'parameters', 'walls']) declared.fields.add(f);
    declared.enumerated.add('walls');
    declared.enumerated.add('levels');
    declared.enumerated.add('parameters');
    expect(readsMissingFrom(r, declared)).toContain('field openings');
    expect(readsMissingFrom(r, declared)).toContain('enumerates openings');
  });
});
