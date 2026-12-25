/**
 * v77 -> v78 load migration (`migrateStairSeeds`): a stair's flat
 * width / going / risers move into its seed (`builder: 'basic'` + `params`).
 * The migration moves values and never invents or drops one, leaves a record
 * that already names a builder exactly as stored, and is idempotent.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  deserializeModel,
  deserializeProject,
  emptyModel,
  readStairSeed,
  resolveStair,
  serializeModel,
  serializeProject,
  SCHEMA_VERSION,
  type SceneModel,
} from '@core/index';
import { fullBasic } from './helpers/basicParams';
import { legacyStairPlanGeometry, type LegacyStairV77 } from './helpers/legacyStairV77';

type RawStair = Record<string, unknown> & { id: string };

/** A file of `version` holding exactly these hand-built stair records. */
const fileWith = (stairs: RawStair[], version = 77): string => {
  const raw = JSON.parse(serializeModel(emptyModel())) as Record<string, unknown>;
  raw.version = version;
  raw.stairs = Object.fromEntries(stairs.map((s) => [s.id, s]));
  return JSON.stringify(raw);
};

const load = (stairs: RawStair[], version = 77): SceneModel => deserializeModel(fileWith(stairs, version));
const rec = (m: SceneModel, id: string): Record<string, unknown> => m.stairs![id] as unknown as Record<string, unknown>;

const V77: RawStair = {
  id: 'stair_a',
  name: 'Stair 1',
  position: [8_000, 11_000],
  rotation: Math.PI,
  width: 1_000,
  going: 240,
  risers: 15,
  levelId: 'level-0',
  layerId: 'layer-x',
  renovation: 'new',
};

describe('v78 migration: stairs store builder + params', () => {
  it('the schema is v79 (v79 adds stair part params and no migration)', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
  });

  it('a v78 record loads as stored: the part keys are read as defaults, never written by the load', () => {
    const v78: RawStair = { id: 'stair_a', name: 'Stair 1', position: [0, 0], rotation: 0, builder: 'basic', params: { width: 1_000, going: 240, risers: 15 } };
    const back = load([structuredClone(v78)], 78);
    expect(back.version).toBe(SCHEMA_VERSION);
    expect(rec(back, 'stair_a')).toEqual(v78);
    expect(readStairSeed(back.stairs!['stair_a'])).toMatchObject({
      status: 'ok',
      params: fullBasic({ width: 1_000, going: 240, risers: 15 }),
    });
    expect(resolveStair(back, back.stairs!['stair_a']).parts().map((p) => p.part)).toEqual(['concrete', 'tread', 'riser']);
  });

  it('a v77 flat record loads as builder basic with the trio in params and no flat keys', () => {
    const back = load([V77]);
    expect(back.version).toBe(SCHEMA_VERSION);
    expect(rec(back, 'stair_a')).toEqual({
      id: 'stair_a',
      name: 'Stair 1',
      position: [8_000, 11_000],
      rotation: Math.PI,
      levelId: 'level-0',
      layerId: 'layer-x',
      renovation: 'new',
      builder: 'basic',
      params: { width: 1_000, going: 240, risers: 15 },
    });
    for (const k of ['width', 'going', 'risers']) expect(rec(back, 'stair_a')).not.toHaveProperty(k);
  });

  it('is version-independent: a v67 file and a hand-made current-version file migrate the same', () => {
    expect(rec(load([V77], 67), 'stair_a')).toEqual(rec(load([V77]), 'stair_a'));
    expect(rec(load([V77], SCHEMA_VERSION), 'stair_a')).toEqual(rec(load([V77]), 'stair_a'));
  });

  it('is idempotent: load, save, load is a fixed point', () => {
    const first = load([V77]);
    const second = deserializeModel(serializeModel(first));
    expect(second).toEqual(first);
    expect(deserializeModel(serializeModel(second))).toEqual(first);
  });

  it('never invents a value: a record missing `going` gets no going key and draws with the default', () => {
    const { going: _going, ...noGoing } = V77;
    void _going;
    const back = load([noGoing as RawStair]);
    expect(rec(back, 'stair_a').params).toEqual({ width: 1_000, risers: 15 });
    expect(rec(back, 'stair_a').params).not.toHaveProperty('going');
    const resolved = resolveStair(back, back.stairs!['stair_a']);
    expect(resolved.source).toBe('seed');
    expect(resolved.metrics.runLength).toBe(14 * 250); // builder default going on read
  });

  it('never drops a value: a legacy record that already carries a params bag keeps it', () => {
    const back = load([{ ...V77, params: { note: 'x', going: 111 } }]);
    // The flat value is the v77 truth and wins over a same-named key in the bag.
    expect(rec(back, 'stair_a').params).toEqual({ note: 'x', going: 240, width: 1_000, risers: 15 });
    // A non-object `params` on a builder-less record is not a bag: the trio still lands.
    const odd = load([{ ...V77, params: 5 }]);
    expect(rec(odd, 'stair_a').params).toEqual({ width: 1_000, going: 240, risers: 15 });
  });

  it('a stored non-number flat value is moved as it is, not repaired', () => {
    const back = load([{ ...V77, width: 'wide' }]);
    expect(rec(back, 'stair_a').params).toEqual({ width: 'wide', going: 240, risers: 15 });
    expect(resolveStair(back, back.stairs!['stair_a']).diagnostics.map((d) => d.rule)).toEqual(['params.unreadable']);
  });

  it('a record that names a builder is left exactly as stored, stray flat keys included', () => {
    const spiral: RawStair = {
      id: 'stair_s',
      name: 'Spiral',
      position: [0, 0],
      rotation: 0,
      builder: 'spiral',
      params: { radius: 900, turns: 1.5 },
      width: 1,
      going: 2,
      risers: 3,
    };
    const basic: RawStair = { id: 'stair_b', name: 'B', position: [0, 0], rotation: 0, builder: 'basic', params: { risers: 12 }, width: 5 };
    const back = load([spiral, basic]);
    expect(rec(back, 'stair_s')).toEqual(spiral);
    expect(rec(back, 'stair_b')).toEqual(basic);
    expect(rec(back, 'stair_b').params).toEqual({ risers: 12 }); // the stray flat width is not folded in
  });

  it('a record that names a builder but has no params gets an empty bag', () => {
    const back = load([{ id: 'stair_n', name: 'N', position: [0, 0], rotation: 0, builder: 'spiral' }]);
    expect(rec(back, 'stair_n')).toEqual({ id: 'stair_n', name: 'N', position: [0, 0], rotation: 0, builder: 'spiral', params: {} });
  });

  it('an empty builder id counts as none', () => {
    const back = load([{ ...V77, builder: '' }]);
    expect(rec(back, 'stair_a')).toMatchObject({ builder: 'basic', params: { width: 1_000, going: 240, risers: 15 } });
  });

  it('a pre-v67 file (no stairs collection) still loads with none', () => {
    const raw = JSON.parse(serializeModel(emptyModel())) as Record<string, unknown>;
    raw.version = 66;
    delete raw.stairs;
    const back = deserializeModel(JSON.stringify(raw));
    expect(back.stairs).toEqual({});
    expect(back.version).toBe(SCHEMA_VERSION);
  });

  it("the v70 fixture's stair ends as basic 1000 / 270 / 16 and draws the v77 plan", () => {
    const json = readFileSync(join(__dirname, 'fixtures', 'save-v70.json'), 'utf8');
    const stored = (JSON.parse(json) as { models: Record<string, { stairs: Record<string, LegacyStairV77> }> }).models.space_model.stairs
      .stair_exhs01_1;
    expect(stored).toMatchObject({ width: 1000, going: 270, risers: 16 }); // the fixture itself stays a v70 flat record

    const project = deserializeProject(json)!;
    const model = project.models.space_model;
    const stair = model.stairs!['stair_exhs01_1'];
    expect(stair).toEqual({
      id: 'stair_exhs01_1',
      name: 'Stair 1',
      position: [4_500, 16_000],
      rotation: Math.PI / 2,
      builder: 'basic',
      params: { width: 1000, going: 270, risers: 16 },
    });
    const want = legacyStairPlanGeometry(stored);
    const got = resolveStair(model, stair).plan;
    expect(got.outlines).toEqual([want.outline]);
    expect(got.treads).toEqual(want.treads);
    expect(got.arrow).toEqual(want.arrow);

    // Project round trip: a fixed point after the first load.
    const again = deserializeProject(serializeProject(project))!;
    expect(again.models.space_model.stairs).toEqual(model.stairs);
  });
});
