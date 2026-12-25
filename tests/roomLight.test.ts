import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { daylight } from '@core/index';
import { lampLift, lampsCarry } from '../src/render/scene3d/lampEntries';
import { lookKey, roomExposure, roomRows } from '../src/render/scene3d/roomLight';
import { copyFragment, foldFragment, gatherFragment, healFragment, meterFragment, pictureFragment, relightFragment, spreadFragment, weighFragment } from '../src/render/scene3d/roomPasses';
import { cutHeights, placeMirrors, placeRooms, type RoomSpot } from '../src/render/scene3d/roomPlaces';
import { ROOM_LEVELS, ROOM_PARS, ROOM_ROUGH, roomLevel } from '../src/render/scene3d/roomShader';
import { patchLightsMaps } from '../src/render/scene3d/skyOpen';
import { scanCasters } from '../src/render/scene3d/sunShadow';

/** Columns of air over a floor at z 0: under a roof at 3 m where x < `roof`, open beyond. */
const house = (roof: number, storeys = 1): { spots: RoomSpot[]; built: THREE.Box3 } => {
  const spots: RoomSpot[] = [];
  for (let s = 0; s < storeys; s++)
    for (const h of [300, 900, 1500, 2100, 2700])
      for (let x = -4000; x <= roof + 4000; x += 500)
        for (let y = -3000; y <= 9000; y += 500) {
          const in_ = x >= 0 && x <= roof && y >= 0 && y <= 6000;
          spots.push({ at: new THREE.Vector3(x, y, s * 3000 + h), up: in_ ? 3000 - h : Infinity, down: in_ ? h : s * 3000 + h });
        }
  return { spots, built: new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(roof, 6000, storeys * 3000)) };
};
const keyOf = (p: readonly RoomSpot[]): string => p.map((s) => s.at.toArray().join()).join(' ');

describe('where the light of rooms is gathered', () => {
  it('fills rooms first, puts a few places outside, and never more than asked for', () => {
    const { spots, built } = house(12000);
    const places = placeRooms(spots, built, 40);
    expect(places.length).toBeGreaterThan(20);
    expect(places.length).toBeLessThanOrEqual(40);
    const inside = places.filter((p) => Number.isFinite(p.up));
    expect(inside.length).toBeGreaterThan(places.length / 2);
    expect(places.length).toBeGreaterThan(inside.length);
    for (const p of places) expect(Math.min(p.up, p.down)).toBeGreaterThan(280);
    expect(keyOf(placeRooms(spots, built, 40))).toBe(keyOf(places));
  });

  it('reaches every storey', () => {
    const { spots, built } = house(10000, 4);
    const places = placeRooms(spots, built, 32).filter((p) => Number.isFinite(p.up));
    for (let s = 0; s < 4; s++) expect(places.some((p) => Math.floor(p.at.z / 3000) === s)).toBe(true);
  });

  it('has none where nothing stands over anything', () => {
    const { spots, built } = house(12000);
    expect(placeRooms(spots.filter((s) => !Number.isFinite(s.up)), built, 40)).toEqual([]);
  });

  it('leaves the places where they are when little changes, and starts anew when much does', () => {
    const { spots, built } = house(12000);
    const places = placeRooms(spots, built, 40);
    // A cupboard fills a corner.
    const inCupboard = (s: RoomSpot): boolean => s.at.x > 10800 && s.at.x < 12100 && s.at.y >= 0 && s.at.y < 1300;
    const less = spots.map((s) => (inCupboard(s) ? { ...s, up: 0, down: 0 } : s));
    const after = placeRooms(less, built, 40, places);
    const kept = after.filter((a) => places.some((p) => p.at.equals(a.at)));
    expect(kept.length).toBeGreaterThan(0.8 * places.length);
    expect(after.some(inCupboard)).toBe(false);
    const big = house(40000);
    expect(keyOf(placeRooms(big.spots, big.built, 40, places))).toBe(keyOf(placeRooms(big.spots, big.built, 40)));
  });

  it('keeps pictures for mirrors far apart and under cover', () => {
    const { spots, built } = house(12000);
    const places = placeRooms(spots, built, 60);
    const wide = placeMirrors(places, 4);
    expect(wide.length).toBe(4);
    for (const i of wide) expect(Number.isFinite(places[i].up)).toBe(true);
    expect(placeMirrors([], 4)).toEqual([]);
  });

  it('cuts low and high buildings into a bounded number of levels', () => {
    expect(cutHeights(0, 3000, 24)).toEqual([300, 900, 1500, 2100, 2700]);
    expect(cutHeights(0, 90000, 24).length).toBe(24);
  });
});

describe('the light of rooms in the shader', () => {
  it('reads a blurrier picture for a rougher face', () => {
    expect(roomLevel(0)).toBe(0);
    expect(roomLevel(1)).toBe(ROOM_LEVELS.length - 1);
    ROOM_ROUGH.forEach((r, i) => expect(roomLevel(r)).toBeCloseTo(i));
  });

  it('keeps its rows below the grid of the sky', () => {
    expect(roomRows('high')([2048, 512])).toBe(2 * 512 + 96 + 1);
    expect(roomRows('laptop')([1024, 256])).toBe(2 * 256 + 48 + 1);
  });

  it('lights every material that takes the sky, and only under realistic light', () => {
    const out = patchLightsMaps('iblIrradiance += a;\nradiance += b;\n');
    expect(out).toContain('roomBounce( roomA, roomB, skyNormal )');
    // The plain view has two shadow lights at most: none of this is compiled there.
    expect(out.indexOf('NUM_DIR_LIGHT_SHADOWS > 2')).toBeLessThan(out.indexOf('roomSize'));
    expect(ROOM_PARS.trim().startsWith('#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 2')).toBe(true);
  });

  it('builds whole passes: brackets close, conditions end, nothing is left to fill in', () => {
    const passes = { foldFragment, healFragment, gatherFragment, spreadFragment, meterFragment, pictureFragment, copyFragment, weigh: weighFragment(96, 9), dark: relightFragment(false), lamps: relightFragment(true) };
    for (const [name, src] of Object.entries(passes)) {
      for (const [a, b] of ['{}', '()', '[]'] as const) expect(src.split(a).length, name).toBe(src.split(b).length);
      expect((src.match(/^\s*#if/gm) ?? []).length, name).toBe((src.match(/^\s*#endif/gm) ?? []).length);
      expect(src, name).not.toMatch(/NUM_(DIR|HEMI)|undefined|NaN|\[object/);
    }
    expect(passes.lamps).toContain('directionalShadowMap[ 4 ]');
    expect(passes.dark).toContain('directionalShadowMap[ 3 ]');
  });
});

describe('when the rooms are drawn anew', () => {
  const box = new THREE.BoxGeometry(1000, 1000, 1000);
  const mesh = (): THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial> => {
    const m = new THREE.Mesh(box, new THREE.MeshStandardMaterial({ color: '#808080' }));
    m.castShadow = true;
    return m;
  };

  it('a finish does it, a highlight does not', () => {
    const scene = new THREE.Scene();
    const wall = mesh();
    scene.add(wall);
    const before = lookKey(scene);
    wall.material.emissive.set('#ff8800');
    expect(lookKey(scene)).toBe(before);
    wall.material.color.set('#ffffff');
    expect(lookKey(scene)).not.toBe(before);
  });

  it('a plant that only turns its shadow to the sun does not, one that is moved does', () => {
    const scene = new THREE.Scene();
    const tree = mesh();
    Object.assign(tree.userData, { shadowLoose: true, shadowVersion: 1, placedVersion: 1 });
    scene.add(mesh(), tree);
    scene.updateMatrixWorld();
    const first = scanCasters(scene);
    tree.userData.shadowVersion = 2;
    const turned = scanCasters(scene);
    expect(turned.key).not.toBe(first.key);
    expect(turned.placeKey).toBe(first.placeKey);
    tree.userData.placedVersion = 2;
    expect(scanCasters(scene).placeKey).not.toBe(first.placeKey);
  });

  it('does not take the ground for something built', () => {
    const scene = new THREE.Scene();
    const ground = mesh();
    ground.scale.set(200, 200, 1);
    ground.userData.ssr = 'ground';
    scene.add(mesh(), ground);
    scene.updateMatrixWorld();
    const scan = scanCasters(scene);
    expect(scan.built.max.x).toBe(500);
    expect(scan.all.max.x).toBe(100000);
    expect(scan.ground).toEqual([ground]);
    expect(scan.casters).not.toContain(ground);
    // Its shape still counts: it shades and takes the light of rooms.
    ground.position.z = -500;
    scene.updateMatrixWorld();
    expect(scanCasters(scene).builtKey).not.toBe(scan.builtKey);
  });
});

describe('how far the camera opens up', () => {
  it('more in a darker room, up to a limit, and never less than outside', () => {
    expect(roomExposure(1, 0)).toBe(1);
    expect(roomExposure(1.6, 0)).toBe(1);
    expect(roomExposure(0.3, 0)).toBeGreaterThan(roomExposure(0.6, 0));
    // A room still looks darker than the open.
    expect(0.3 * roomExposure(0.3, 0)).toBeLessThan(0.6 * roomExposure(0.6, 0));
    expect(roomExposure(0, 0)).toBe(5);
    expect(roomExposure(0.1, 1)).toBe(1);
  });

  it('leaves dusk to the lamps from sunset on', () => {
    const at = (degrees: number) => daylight([0, Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)]);
    expect(lampsCarry(at(30).night)).toBe(0);
    expect(lampLift(at(30).night)).toBeLessThan(0.2);
    expect(lampLift(at(-1).night)).toBe(1);
    expect(lampsCarry(0.2)).toBeGreaterThan(0);
    expect(lampsCarry(0.2)).toBeLessThan(1);
  });

  it('shows a white wall in the sun close to white', () => {
    const d = daylight([0, Math.cos(0.9), Math.sin(0.9)]);
    const lum = 0.2126 * d.colour[0] + 0.7152 * d.colour[1] + 0.0722 * d.colour[2];
    // Painted white, 0.85, turned 45 degrees from the sun, through the film curve of the picture.
    const x = ((0.85 * d.intensity * lum * Math.SQRT1_2) / Math.PI) * d.exposure;
    const v = x / 0.6;
    const film = (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081);
    const shown = 255 * (1.055 * film ** (1 / 2.4) - 0.055);
    expect(shown).toBeGreaterThan(200);
    expect(shown).toBeLessThan(250);
  });
});
