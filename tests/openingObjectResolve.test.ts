// @vitest-environment jsdom
/**
 * Doors and windows as object types (v81), stage 1: the opening object
 * resolver. A two-box linked door type (built through the store, see
 * tests/helpers/openingTypeFixture.ts) is flexed at min, typical and max sizes
 * on left-, centre- and right-justified walls; its parts must stay inside the
 * opening quad and the sill-to-head band, and the lining must fill it exactly
 * (proof that link-driven sizes settle on the scratch clone in one pass).
 */
import './ui/indexedDBStub';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  clearOpeningTypeCache,
  createOpening,
  createWall,
  emptyModel,
  evaluateOpeningType,
  openingTypeEvaluationCount,
  resolveOpeningObject,
  type Id,
  type OpeningPart,
  type SceneModel,
  type WallJustification,
} from '@core/index';
import { buildOpeningTypeFixture, type OpeningTypeFixture } from './helpers/openingTypeFixture';
import { closedFaults, volume } from './helpers/closedMesh';

const INITIAL_STATE = useStore.getState();
let fx: OpeningTypeFixture;
beforeAll(() => {
  fx = buildOpeningTypeFixture();
  useStore.setState(INITIAL_STATE, true);
});
afterEach(() => clearOpeningTypeCache());

/** Wall along +X (or rotated by `angle`), one door of the fixture type. */
const host = (
  j: WallJustification,
  w: number,
  h: number,
  t: number,
  opts: { flipHinge?: boolean; flipSwing?: boolean; angle?: number; values?: Record<Id, number> } = {},
) => {
  const m: SceneModel = emptyModel();
  const a = opts.angle ?? 0;
  const wallId = createWall(m, [[0, 0], [8000 * Math.cos(a), 8000 * Math.sin(a)]], 'W', { justification: j, thickness: t });
  m.walls[wallId].height = 3000;
  m.walls[wallId].baseOffset = 200;
  const id = createOpening(m, { wallId, segIndex: 0, distance: 1000, width: w, kind: 'door', headHeight: h })!;
  const o = m.openings![id];
  o.typeId = fx.type.id;
  if (opts.flipHinge) o.flipHinge = true;
  if (opts.flipSwing) o.flipSwing = true;
  if (opts.values) o.values = opts.values;
  m.openingTypes = { [fx.type.id]: fx.type };
  return { m, o, dir: [Math.cos(a), Math.sin(a)] as const };
};

/** Bounds of parts in the wall frame: along the run, across it (left +), z. */
const frameBounds = (parts: OpeningPart[], dir: readonly [number, number]) => {
  const b = { a0: Infinity, a1: -Infinity, c0: Infinity, c1: -Infinity, z0: Infinity, z1: -Infinity };
  for (const p of parts) {
    const pos = p.mesh.positions;
    for (let i = 0; i < pos.length; i += 3) {
      const along = pos[i] * dir[0] + pos[i + 1] * dir[1];
      const across = -pos[i] * dir[1] + pos[i + 1] * dir[0];
      b.a0 = Math.min(b.a0, along);
      b.a1 = Math.max(b.a1, along);
      b.c0 = Math.min(b.c0, across);
      b.c1 = Math.max(b.c1, across);
      b.z0 = Math.min(b.z0, pos[i + 2]);
      b.z1 = Math.max(b.z1, pos[i + 2]);
    }
  }
  return b;
};

const TOL = 0.02; // Float32 positions a few metres from the origin
const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(TOL);
const centreOf: Record<WallJustification, (t: number) => number> = { left: (t) => t / 2, center: () => 0, right: (t) => -t / 2 };

/** Every part one closed, outward-wound solid. */
const expectSolid = (parts: OpeningPart[]) => {
  for (const p of parts) {
    expect(closedFaults(p.mesh, true)).toEqual([]);
    expect(volume(p.mesh)).toBeGreaterThan(0);
  }
};

describe('resolveOpeningObject', () => {
  it('is null for an untyped opening and for a missing type', () => {
    const { m, o } = host('center', 900, 2100, 110);
    expect(resolveOpeningObject(m, { ...o, typeId: undefined })).toBeNull();
    expect(resolveOpeningObject(m, { ...o, typeId: 'nope' })).toBeNull();
  });

  it('flexes at min, typical and max sizes inside the hole on every justification', () => {
    const sizes: [number, number, number][] = [
      [600, 1800, 90], // the leaf sits 40 mm proud of mid wall, so 80 is the thinnest wall it fits
      [920, 2040, 110],
      [3000, 2700, 400],
    ];
    const cases = (['left', 'center', 'right'] as const).flatMap((j) => sizes.map((s) => [j, ...s] as const));
    const t0 = Date.now();
    cases.forEach(([j, w, h, t], i) => {
      const { m, o, dir } = host(j, w, h, t, { angle: 0.3 });
      const parts = resolveOpeningObject(m, o)!;
      expect(parts).toHaveLength(2);
      expectSolid(parts);
      const c = centreOf[j](t);
      // Every part inside the opening quad and the sill-to-head band.
      const all = frameBounds(parts, dir);
      expect(all.a0).toBeGreaterThan(1000 - TOL);
      expect(all.a1).toBeLessThan(1000 + w + TOL);
      expect(all.c0).toBeGreaterThan(c - t / 2 - TOL);
      expect(all.c1).toBeLessThan(c + t / 2 + TOL);
      expect(all.z0).toBeGreaterThan(200 - TOL);
      expect(all.z1).toBeLessThan(200 + h + TOL);
      // The lining fills it exactly: the link-driven sizes settled.
      const lining = frameBounds([parts[0]], dir);
      near(lining.a0, 1000);
      near(lining.a1, 1000 + w);
      near(lining.c0, c - t / 2);
      near(lining.c1, c + t / 2);
      near(lining.z0, 200);
      near(lining.z1, 200 + h);
      // The leaf follows its calculated width and height.
      const leaf = frameBounds([parts[1]], dir);
      near(leaf.a0, 1050);
      near(leaf.a1, 1000 + w - 100);
      near(leaf.z1, 200 + h - 50);
      if ((i + 1) % 3 === 0) {
        const done = i + 1;
        console.log(`flex ${done} / ${cases.length} (${Math.round((100 * done) / cases.length)} %) ${Date.now() - t0} ms`);
      }
    });
  });

  it('mirrors the bounds under the four flip combinations, faces still outward', () => {
    const w = 1000;
    const leafOf = (flipHinge: boolean, flipSwing: boolean) => {
      const { m, o, dir } = host('center', w, 2100, 200, { flipHinge, flipSwing });
      const parts = resolveOpeningObject(m, o)!;
      expectSolid(parts);
      return frameBounds([parts[1]], dir);
    };
    const plain = leafOf(false, false);
    near(plain.a0, 1050);
    near(plain.a1, 1900);
    near(plain.c0, 0);
    near(plain.c1, 40);
    const hinge = leafOf(true, false);
    near(hinge.a0, 1100);
    near(hinge.a1, 1950);
    near(hinge.c0, 0);
    near(hinge.c1, 40);
    const swing = leafOf(false, true);
    near(swing.a0, 1050);
    near(swing.a1, 1900);
    near(swing.c0, -40);
    near(swing.c1, 0);
    const both = leafOf(true, true);
    near(both.a0, 1100);
    near(both.a1, 1950);
    near(both.c0, -40);
    near(both.c1, 0);
  });

  it('applies per-instance overrides; closed forces OpenAngle to 0', () => {
    const inset = host('center', 1000, 2100, 200, { values: { [fx.vars.leafInset]: 80 } });
    const leaf = frameBounds([resolveOpeningObject(inset.m, inset.o)![1]], inset.dir);
    near(leaf.a0, 1080);
    near(leaf.a1, 1000 + 1000 - 160);

    const open = host('center', 1000, 2100, 200, { values: { [fx.vars.openAngle]: 90 } });
    const swung = frameBounds([resolveOpeningObject(open.m, open.o)![1]], open.dir);
    // Swung 90 degrees about the hinge jamb: the leaf now runs across the wall.
    near(swung.a0, 1050 - 40);
    near(swung.a1, 1050);
    near(swung.c0, 0);
    near(swung.c1, 1000 - 150);
    const shut = frameBounds([resolveOpeningObject(open.m, open.o, { closed: true })![1]], open.dir);
    near(shut.c0, 0);
    near(shut.c1, 40);
  });

  it('a WallThickness override cannot beat the wall (reserved values come from the opening)', () => {
    const { m, o, dir } = host('center', 900, 2100, 150, { values: { [fx.vars.thickness]: 999 } });
    const lining = frameBounds([resolveOpeningObject(m, o)![0]], dir);
    near(lining.c1 - lining.c0, 150);
  });

  it('caches local parts per type, size and overrides', () => {
    const size = { width: 900, height: 2100, thickness: 110 };
    const a = evaluateOpeningType(fx.type, size, undefined, {});
    expect(evaluateOpeningType(fx.type, size, undefined, {})).toBe(a);
    expect(evaluateOpeningType(fx.type, { ...size, width: 901 }, undefined, {})).not.toBe(a);
    expect(evaluateOpeningType(fx.type, size, { [fx.vars.leafInset]: 60 }, {})).not.toBe(a);
    expect(evaluateOpeningType(fx.type, size, undefined, {}, { closed: true })).not.toBe(a);
  });

  it('keeps every opening of a large model warm, open and closed (a commit re-evaluates none)', () => {
    // 300 openings in 300 sizes: an open pass (3D) and a closed pass (sections) must not evict each other.
    const m: SceneModel = emptyModel();
    const ids: Id[] = [];
    for (let k = 0; k < 6; k++) {
      const wallId = createWall(m, [[0, k * 3000], [60000, k * 3000]], `W${k}`, { justification: 'center', thickness: 110 });
      m.walls[wallId].height = 3000;
      for (let i = 0; i < 50; i++) {
        const id = createOpening(m, { wallId, segIndex: 0, distance: 200 + i * 1180, width: 700 + k * 50 + i, kind: 'door', headHeight: 2100 })!;
        m.openings![id].typeId = fx.type.id;
        ids.push(id);
      }
    }
    m.openingTypes = { [fx.type.id]: fx.type };
    expect(ids).toHaveLength(300);
    const pass = () => {
      for (const id of ids) {
        expect(resolveOpeningObject(m, m.openings![id])?.length ?? 0).toBeGreaterThan(0);
        resolveOpeningObject(m, m.openings![id], { closed: true });
      }
    };
    pass();
    const after = openingTypeEvaluationCount();
    pass();
    expect(openingTypeEvaluationCount()).toBe(after);
  });
});
