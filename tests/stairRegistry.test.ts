// @vitest-environment jsdom
/**
 * Stair builder registry (v78): lookup by stored id, the contract of builder
 * 'basic' (defaults / parse / valid), `createStair` writing the seed, a builder
 * added through the test seam drawing beside 'basic', and every registered
 * builder having a parameter panel.
 */
import './ui/indexedDBStub'; // must load before @state/store (the panels read the store)
import { describe, expect, it } from 'vitest';
import * as core from '@core/index';
import {
  basicStairBuilder,
  createStair,
  emptyModel,
  readStairSeed,
  resolveStair,
  stairBuilder,
  stairBuilders,
  DEFAULT_STAIR,
  DEFAULT_STAIR_BUILDER,
  type StairBuilder,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { _registerStairBuilderForTests } from '../src/core/stairs/registry';
import { stairPanel, stairPanelIds } from '@ui/stairs/panels';
import { BASIC_KEYS, BASIC_PARAMS, FRESH_BASIC, freshBasic, fullBasic } from './helpers/basicParams';

/** A second builder for the seam: a square of `size`, one triangle as its body. */
const boxBuilder: StairBuilder<{ size: number }> = {
  id: 'test-box',
  label: 'Test box',
  rev: 1,
  defaults: () => ({ size: 1_000 }),
  parse(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const size = (raw as { size?: unknown }).size;
    if (size === undefined) return { size: 1_000 };
    return typeof size === 'number' ? { size } : null;
  },
  valid: (p) => p.size > 0,
  summary: (p) => `box ${p.size}`,
  resolve(p, site) {
    if (p.size === 666) throw new Error('boom');
    const ring: Vec2[] = [
      [0, 0],
      [p.size, 0],
      [p.size, p.size],
      [0, p.size],
    ];
    return {
      plan: { outlines: [ring], treads: [], arrow: [], footprint: [ring] },
      body: () => [{ positions: [0, 0, 0, p.size, 0, 0, 0, p.size, site.storeyRise ?? 100], indices: [0, 1, 2] }],
      breakAt: () => null,
      metrics: { risers: 0, rise: site.storeyRise ?? 100, riserHeight: 0, runLength: p.size },
    };
  },
};

describe('stair builder registry', () => {
  it("knows 'basic' and nothing a prototype key could fake", () => {
    expect(stairBuilder('basic')).toBe(basicStairBuilder);
    expect(stairBuilder('constructor')).toBeUndefined();
    expect(stairBuilder('__proto__')).toBeUndefined();
    expect(stairBuilder('toString')).toBeUndefined();
    expect(stairBuilder('nope')).toBeUndefined();
    expect(stairBuilder('')).toBeUndefined();
    expect(DEFAULT_STAIR_BUILDER).toBe('basic');
    expect(stairBuilder(DEFAULT_STAIR_BUILDER)).toBeDefined();
  });

  it('lists builders with unique ids, labels and a revision', () => {
    const ids = stairBuilders().map((b) => b.id);
    expect(ids).toEqual(['basic', 'quarter', 'half', 'stringer']);
    expect(new Set(ids).size).toBe(ids.length);
    for (const b of stairBuilders()) {
      expect(b.label.length).toBeGreaterThan(0);
      expect(Number.isInteger(b.rev)).toBe(true);
    }
  });

  it('keeps the test seam out of the public core surface', () => {
    expect('_registerStairBuilderForTests' in core).toBe(false);
  });

  it('every registered builder has a parameter panel', () => {
    for (const b of stairBuilders()) expect(stairPanelIds()).toContain(b.id);
    expect(stairPanel('basic')).toBeDefined();
    expect(stairPanel('constructor')).toBeUndefined();
    expect(stairPanel('nope')).toBeUndefined();
  });
});

describe("builder 'basic' contract", () => {
  const b = basicStairBuilder;

  it('defaults are fresh, round-trip through parse and are valid', () => {
    const d = b.defaults();
    expect(d).toEqual({
      width: 900,
      going: 250,
      risers: 17,
      risersAuto: true,
      treadOn: true,
      riserOn: true,
      concreteOn: true,
      treadThickness: 40,
      riserThickness: 20,
      waist: 150,
      nosing: 0,
      bottomType: 'floor',
      bottomDrop: 50,
      topType: 'edge',
      topLength: 400,
      topThickness: 200,
      topDrop: 0,
    });
    expect(Object.keys(d)).toEqual(BASIC_KEYS);
    expect(d).toEqual({ ...DEFAULT_STAIR, risersAuto: true }); // the v67 export is the same defaults, with the v80 automatic count on
    expect(DEFAULT_STAIR).toMatchObject({ width: 900, going: 250, risers: 17 }); // and keeps its v67 values
    expect(b.defaults()).not.toBe(d);
    expect(b.parse(d)).toEqual(d);
    expect(b.valid(b.parse(d)!)).toBe(true);
  });

  it('parse: absent key = default, wrong type = null, no range check, unknown keys ignored', () => {
    expect(b.parse({})).toEqual(BASIC_PARAMS);
    expect(b.parse({ risers: 14 })).toEqual(fullBasic({ risers: 14 }));
    expect(b.parse({ width: 'x' })).toBeNull();
    expect(b.parse({ going: null })).toBeNull();
    expect(b.parse({ risers: NaN })).toBeNull();
    expect(b.parse({ risers: Infinity })).toBeNull();
    expect(b.parse(null)).toBeNull();
    expect(b.parse(undefined)).toBeNull();
    expect(b.parse('basic')).toBeNull();
    expect(b.parse([900, 250, 17])).toBeNull();
    expect(b.parse({ risers: 1, width: -5 })).toEqual(fullBasic({ width: -5, risers: 1 })); // stored values still read
    expect(b.parse({ risers: 14, note: 'x' })).toEqual(fullBasic({ risers: 14 }));
  });

  it('parse reads the part switches and sizes the same way: a v78 record gets the defaults', () => {
    // A v78 stair stored only the trio: every new key reads as its default.
    expect(b.parse({ width: 1_000, going: 240, risers: 12 })).toEqual(fullBasic({ width: 1_000, going: 240, risers: 12 }));
    expect(b.parse({ treadOn: false, concreteOn: false, waist: 180, nosing: 25 })).toEqual(
      fullBasic({ treadOn: false, concreteOn: false, waist: 180, nosing: 25 }),
    );
    // A switch is a boolean and a size a finite number, nothing else.
    expect(b.parse({ treadOn: 1 })).toBeNull();
    expect(b.parse({ riserOn: 'yes' })).toBeNull();
    expect(b.parse({ concreteOn: null })).toBeNull();
    expect(b.parse({ treadThickness: '40' })).toBeNull();
    expect(b.parse({ riserThickness: NaN })).toBeNull();
    expect(b.parse({ waist: true })).toBeNull();
    expect(b.parse({ nosing: Infinity })).toBeNull();
    // No range check on the way in: a stored value out of range is still read.
    expect(b.parse({ treadThickness: -3, waist: 0, nosing: -1 })).toEqual(fullBasic({ treadThickness: -3, waist: 0, nosing: -1 }));
  });

  it('valid is the edit gate: positive width and going, a whole number of risers, at least 2', () => {
    expect(b.valid(fullBasic({ risers: 2 }))).toBe(true);
    expect(b.valid(fullBasic({ risers: 1 }))).toBe(false);
    expect(b.valid(fullBasic({ width: 0 }))).toBe(false);
    expect(b.valid(fullBasic({ going: -1 }))).toBe(false);
    // Risers are a count; width and going may be fractional.
    expect(b.valid(fullBasic({ risers: 12.5 }))).toBe(false);
    expect(b.valid(fullBasic({ risers: 2.000001 }))).toBe(false);
    expect(b.valid(fullBasic({ width: 900.5, going: 262.5, risers: 13 }))).toBe(true);
    // The gate is for edits only: a fractional count already stored is still read as it is.
    expect(b.parse({ risers: 12.5 })).toEqual(fullBasic({ risers: 12.5 }));
  });

  it('valid gates the part sizes too, also while their part is off', () => {
    expect(b.valid(fullBasic({ treadThickness: 0 }))).toBe(false);
    expect(b.valid(fullBasic({ riserThickness: 0 }))).toBe(false);
    expect(b.valid(fullBasic({ waist: 0 }))).toBe(false);
    expect(b.valid(fullBasic({ nosing: -1 }))).toBe(false);
    expect(b.valid(fullBasic({ nosing: 0 }))).toBe(true);
    expect(b.valid(fullBasic({ nosing: 25 }))).toBe(true);
    // A plate or a nosing as deep as the going leaves no step.
    expect(b.valid(fullBasic({ riserThickness: 250 }))).toBe(false);
    expect(b.valid(fullBasic({ riserThickness: 249 }))).toBe(true);
    expect(b.valid(fullBasic({ nosing: 250 }))).toBe(false);
    expect(b.valid(fullBasic({ treadOn: false, treadThickness: 0 }))).toBe(false);
    expect(b.valid(fullBasic({ riserOn: false, riserThickness: -5 }))).toBe(false);
    expect(b.valid(fullBasic({ concreteOn: false, waist: 0 }))).toBe(false);
    // Every part off is a stair with its plan symbol only.
    expect(b.valid(fullBasic({ treadOn: false, riserOn: false, concreteOn: false }))).toBe(true);
  });

  it('createStair: the record owns its params all the way down', () => {
    const m = emptyModel();
    const given = { width: 1_000, nested: { a: [1] } };
    const id = createStair(m, { position: [0, 0], params: given });
    const params = m.stairs![id].params as typeof given & { going: number; risers: number };
    expect(params).toEqual(freshBasic({ width: 1_000, nested: { a: [1] } }));
    expect(Object.keys(params)).toEqual([...BASIC_KEYS, 'nested']); // the builder's keys first, in its order
    expect(params.nested).not.toBe(given.nested);
    expect(params.nested.a).not.toBe(given.nested.a);
    given.nested.a.push(2); // the caller's bag is its own
    expect(params.nested).toEqual({ a: [1] });
  });

  it('summary is the palette note of v77', () => {
    expect(b.summary(fullBasic())).toBe('17 risers · run 4000 mm');
    expect(b.summary(fullBasic({ going: 262.5, risers: 4 }))).toBe('4 risers · run 788 mm');
  });
});

describe('createStair writes the seed', () => {
  it('a default stair is builder basic with the full params, in a fixed key order', () => {
    const m = emptyModel();
    const id = createStair(m, { position: [1_000, 2_000] });
    expect(m.stairs![id]).toEqual({
      id,
      name: 'Stair 1',
      position: [1_000, 2_000],
      rotation: 0,
      builder: 'basic',
      params: FRESH_BASIC,
    });
    expect(Object.keys(m.stairs![id].params)).toEqual(BASIC_KEYS);
    expect(Object.keys(m.stairs![id])).toEqual(['id', 'name', 'position', 'rotation', 'builder', 'params']);
    const withLevel = createStair(m, { position: [0, 0], levelId: 'level-0' });
    expect(Object.keys(m.stairs![withLevel])).toEqual(['id', 'name', 'position', 'rotation', 'builder', 'params', 'levelId']);
    expect(readStairSeed(m.stairs![id])).toMatchObject({ status: 'ok', params: { width: 900, going: 250, risers: 17 } });
  });

  it('params merge over the defaults; the flat width/going/risers sugar wins', () => {
    const m = emptyModel();
    const a = createStair(m, { position: [0, 0], params: { risers: 12, note: 'x' } });
    expect(m.stairs![a].params).toEqual(fullBasic({ risers: 12, note: 'x' }));
    const c = createStair(m, { position: [0, 0], params: { risers: 12, width: 1_000 }, risers: 14, going: 240 });
    expect(m.stairs![c].params).toEqual(fullBasic({ width: 1_000, going: 240, risers: 14 }));
    const parts = createStair(m, { position: [0, 0], params: { riserOn: false, waist: 180 } });
    expect(m.stairs![parts].params).toEqual(freshBasic({ riserOn: false, waist: 180 }));
  });

  it('an undefined params value keeps the default and leaves no undefined key on the record', () => {
    const m = emptyModel();
    const id = createStair(m, { position: [0, 0], params: { width: undefined, risers: 12, note: 'k' } });
    expect(m.stairs![id].params).toStrictEqual(fullBasic({ risers: 12, note: 'k' }));
    const sugar = createStair(m, { position: [0, 0], params: { going: undefined }, width: undefined, going: 240 });
    expect(m.stairs![sugar].params).toStrictEqual(freshBasic({ going: 240 }));
  });

  it('an unregistered builder throws and adds nothing', () => {
    const m = emptyModel();
    expect(() => createStair(m, { position: [0, 0], builder: 'spiral' })).toThrow('createStair: unknown stair builder "spiral"');
    expect(() => createStair(m, { position: [0, 0], builder: 'constructor' })).toThrow(/unknown stair builder/);
    expect(m.stairs).toEqual({});
  });
});

describe('a builder added through the test seam', () => {
  it('resolves beside basic, placed by core, and is removed by the undo', () => {
    const undo = _registerStairBuilderForTests(boxBuilder);
    const m = emptyModel();
    m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_000 };
    let boxId = '';
    try {
      expect(stairBuilders().map((b) => b.id)).toEqual(['basic', 'quarter', 'half', 'stringer', 'test-box']);
      const basicId = createStair(m, { position: [0, 0] });
      // The basic sugar is ignored for another builder: its params are its own.
      boxId = createStair(m, { position: [100, 200], rotation: Math.PI / 2, builder: 'test-box', params: { size: 500 }, width: 123 });
      expect(m.stairs![boxId]).toMatchObject({ builder: 'test-box', params: { size: 500 } });

      const basic = resolveStair(m, m.stairs![basicId]);
      expect(basic.source).toBe('seed');
      expect(basic.metrics.runLength).toBe(4_000);

      const box = resolveStair(m, m.stairs![boxId]);
      expect(box.source).toBe('seed');
      expect(box.builder).toBe('test-box');
      expect(box.metrics).toMatchObject({ runLength: 500, rise: 3_000, baseZ: 0 });
      // Stair frame -> world: +x of the stair points along +Y after a quarter turn.
      const [o, x, , y] = box.plan.outlines[0];
      expect(o).toEqual([100, 200]);
      expect(x[0]).toBeCloseTo(100, 9);
      expect(x[1]).toBeCloseTo(700, 9);
      expect(y[0]).toBeCloseTo(-400, 9);
      expect(y[1]).toBeCloseTo(200, 9);
      const meshes = box.meshes();
      expect(meshes).toHaveLength(1);
      expect(meshes[0].positions).toBeInstanceOf(Float32Array);
      expect(Array.from(meshes[0].indices)).toEqual([0, 1, 2]);
      expect(meshes[0].positions[8]).toBe(3_000); // local z = storey rise, base 0
      expect(box.planBreak(1_200)).toBeNull();

      // A builder that throws draws the placeholder; the record is not touched.
      m.stairs![boxId].params.size = 666;
      const failed = resolveStair(m, m.stairs![boxId]);
      expect(failed.source).toBe('placeholder');
      expect(failed.diagnostics.map((d) => d.rule)).toEqual(['builder.failed']);
      m.stairs![boxId].params.size = 500;
    } finally {
      undo();
    }
    expect(stairBuilder('test-box')).toBeUndefined();
    expect(stairBuilders().map((b) => b.id)).toEqual(['basic', 'quarter', 'half', 'stringer']);
    // The stair made with it is now an unknown-builder stair: seed kept, placeholder drawn.
    expect(m.stairs![boxId]).toMatchObject({ builder: 'test-box', params: { size: 500 } });
    expect(resolveStair(m, m.stairs![boxId]).source).toBe('placeholder');
  });
});
