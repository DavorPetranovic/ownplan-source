// @vitest-environment jsdom
/**
 * Doors and windows as object types (v81), stage 3: what the 3D view draws for
 * typed openings (src/render/scene3d/openingParts3d.ts). Visibility follows the
 * wall's layer and renovation status; the body key survives a commit elsewhere
 * and changes with the opening; the group transform puts the shared LOCAL
 * parts exactly where the world resolver puts them, for all four flips.
 */
import './ui/indexedDBStub';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { useStore } from '@state/store';
import {
  clearOpeningTypeCache,
  createOpening,
  createWall,
  emptyModel,
  resolveOpeningObject,
  withElementHides,
  type SceneModel,
} from '@core/index';
import {
  openingBodyKey,
  openingItem3d,
  openingItems3d,
  visibleOpenings3d,
} from '../src/render/scene3d/openingParts3d';
import { buildOpeningTypeFixture, type OpeningTypeFixture } from './helpers/openingTypeFixture';
import { closedFaults, volume } from './helpers/closedMesh';
import { hosted } from './helpers/hostedOpening';

const INITIAL_STATE = useStore.getState();
let fx: OpeningTypeFixture;
beforeAll(() => {
  fx = buildOpeningTypeFixture();
  useStore.setState(INITIAL_STATE, true);
});
afterEach(() => clearOpeningTypeCache());

/** Two walls; a typed door on the first, an untyped window on the second. */
const host = () => {
  const m: SceneModel = emptyModel();
  const wallA = createWall(m, [[0, 0], [6000, 1500]], 'A', { thickness: 110 });
  const wallB = createWall(m, [[0, 4000], [6000, 4000]], 'B', { thickness: 200 });
  m.walls[wallA].height = 2700;
  m.walls[wallB].height = 2700;
  const door = createOpening(m, { wallId: wallA, segIndex: 0, distance: 1200, width: 920, kind: 'door', headHeight: 2040 })!;
  const window = createOpening(m, { wallId: wallB, segIndex: 0, distance: 800, width: 1200, kind: 'window', sillHeight: 900, headHeight: 2100 })!;
  m.openings![door].typeId = fx.type.id;
  m.openingTypes = { [fx.type.id]: fx.type };
  return { m, wallA, wallB, door, window };
};

describe('visibleOpenings3d', () => {
  it('draws typed openings only, following the wall layer and renovation status', () => {
    const { m, wallA, door, window } = host();
    expect(visibleOpenings3d(m, null, {}).map((o) => o.id)).toEqual([door]);

    // A type missing from the table draws nothing.
    const missing = structuredClone(m);
    missing.openings![window].typeId = 'no-such-type';
    expect(visibleOpenings3d(missing, null, {}).map((o) => o.id)).toEqual([door]);

    // The wall's layer hides it.
    m.walls[wallA].layerId = 'L1';
    expect(visibleOpenings3d(m, null, { L1: true })).toEqual([]);
    expect(visibleOpenings3d(m, null, { L1: false }).map((o) => o.id)).toEqual([door]);

    // The Navigator eye on the wall hides it.
    const eye = withElementHides(null, m.renovationStyles, { [wallA]: true });
    expect(visibleOpenings3d(m, eye, {})).toEqual([]);
  });

  it('gives each visible typed opening closed, outward local parts', () => {
    const { m, door } = host();
    const items = openingItems3d(m, null, {});
    expect(items.map((i) => i.id)).toEqual([door]);
    expect(items[0].parts.length).toBeGreaterThan(0);
    for (const p of items[0].parts) {
      expect(closedFaults(p.mesh, true)).toEqual([]);
      expect(volume(p.mesh)).toBeGreaterThan(0);
    }
  });
});

describe('openingBodyKey', () => {
  it('survives a commit elsewhere and changes with the opening', () => {
    const { m, door, wallB } = host();
    const k0 = openingBodyKey(m, m.openings![door]);
    expect(k0).not.toBeNull();

    // A commit elsewhere: the store clones the model and edits another element.
    const other = structuredClone(m);
    other.walls[wallB].height = 3100;
    createWall(other, [[9000, 0], [9000, 5000]], 'C', { thickness: 90 });
    expect(openingBodyKey(other, other.openings![door])).toBe(k0);
    // Its shared local parts are the same objects too.
    expect(openingItem3d(other, other.openings![door])!.parts).toBe(openingItem3d(m, m.openings![door])!.parts);

    const keyAfter = (edit: (x: SceneModel) => void) => {
      const x = structuredClone(m);
      edit(x);
      return openingBodyKey(x, x.openings![door]);
    };
    expect(keyAfter((x) => (x.openings![door].width = 1000))).not.toBe(k0);
    expect(keyAfter((x) => (x.openings![door].distance = 1500))).not.toBe(k0);
    expect(keyAfter((x) => (x.openings![door].flipHinge = true))).not.toBe(k0);
    expect(keyAfter((x) => (x.openings![door].flipSwing = true))).not.toBe(k0);
    expect(keyAfter((x) => (x.openings![door].values = { [fx.vars.openAngle]: 60 }))).not.toBe(k0);
    expect(keyAfter((x) => (x.openingTypes![fx.type.id] = { ...fx.type, rev: 'other' }))).not.toBe(k0);
    expect(keyAfter((x) => (x.walls[hosted(x.openings![door]).wallId].baseline = [[0, 0], [6000, 0]]))).not.toBe(k0);
    expect(keyAfter((x) => delete x.openings![door].typeId)).toBeNull();
  });

  it('shares local parts between openings of the same type and size', () => {
    const { m, wallA, door } = host();
    const twin = createOpening(m, { wallId: wallA, segIndex: 0, distance: 3500, width: 920, kind: 'door', headHeight: 2040 })!;
    m.openings![twin].typeId = fx.type.id;
    const a = openingItem3d(m, m.openings![door])!;
    const b = openingItem3d(m, m.openings![twin])!;
    expect(b.parts).toBe(a.parts);
    expect(b.bodyKey).not.toBe(a.bodyKey);
  });
});

describe('glass', () => {
  it('carries a material opacity below 1 to the part the 3D view blends', () => {
    const { m, door } = host();
    const type = structuredClone(fx.type);
    const matId = 'mat-glass';
    type.def.materials[matId] = { id: matId, name: 'Glass', color: '#9fc6d8', roughness: 0.1, metalness: 0, opacity: 0.3 };
    const ex = Object.values(type.def.extrusions)[0];
    ex.materialId = matId;
    type.rev = `${type.rev}-glass`;
    m.openingTypes = { [type.id]: type };
    const parts = openingItem3d(m, m.openings![door])!.parts;
    expect(parts.find((p) => p.key === ex.id)?.opacity).toBeCloseTo(0.3);
    expect(parts.filter((p) => p.key !== ex.id).every((p) => p.opacity === 1)).toBe(true);
  });
});

describe('openingItem3d placement', () => {
  const flips: [boolean, boolean][] = [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ];
  it.each(flips)('matches the world resolver (flipHinge %s, flipSwing %s)', (flipHinge, flipSwing) => {
    const { m, door } = host();
    const o = m.openings![door];
    o.flipHinge = flipHinge;
    o.flipSwing = flipSwing;
    const item = openingItem3d(m, o)!;
    const world = resolveOpeningObject(m, o)!;
    expect(world.length).toBe(item.parts.length);

    // The same transform three.js builds for <group position rotation scale>.
    const mat = new THREE.Matrix4().compose(
      new THREE.Vector3(...item.position),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(...item.rotation)),
      new THREE.Vector3(...item.scale),
    );
    expect(Math.sign(mat.determinant())).toBe(flipHinge !== flipSwing ? -1 : 1);
    const v = new THREE.Vector3();
    let maxErr = 0;
    item.parts.forEach((p, i) => {
      expect(world[i].key).toBe(p.key);
      const lp = p.mesh.positions;
      const wp = world[i].mesh.positions;
      for (let k = 0; k < lp.length; k += 3) {
        v.set(lp[k], lp[k + 1], lp[k + 2]).applyMatrix4(mat);
        maxErr = Math.max(maxErr, Math.abs(v.x - wp[k]), Math.abs(v.y - wp[k + 1]), Math.abs(v.z - wp[k + 2]));
      }
    });
    expect(maxErr).toBeLessThan(0.02);
  });
});
