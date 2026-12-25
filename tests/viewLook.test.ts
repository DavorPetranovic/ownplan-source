/**
 * The look of a 3D view (v123): the light a style saves, the sun it stands
 * for, daylight from noon to dusk, the two sun shadow maps and the lens.
 */
import './ui/indexedDBStub';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  DEFAULT_FOV_3D,
  daylight,
  deserializeModel,
  emptyModel,
  focalOfFov,
  fovOfFocal,
  normalizeLens,
  normalizeStyleLight3d,
  resolveLight3d,
  serializeModel,
  skyFill,
  sunDirection3d,
  type SceneModel,
  type StyleLight3D,
} from '../src/core/index';
import type { Vec3 } from '../src/core/geometry/vec3';
import { resolveStyle3d } from '../src/render/style3d';
import { lightAtQuality, lightFromOldKeys, quality3dOf, qualityOfGpu } from '../src/state/realLight';
import { depthRange } from '../src/render/scene3d/SunShadow3D';
import { nearPlaneFor } from '../src/render/scene3d/Light3D';
import { setLens } from '../src/render/scene3d/CameraSync3D';
import { fitSphere } from '../src/render/scene3d/ZoomExtents3D';
import { DOME_FRAG, landBounce, landFragment } from '../src/render/scene3d/daySky';
import { onRestored } from '../src/render/scene3d/RealLight3D';
import { GLOSS_UNIFORMS, holdGloss, setFinishLight } from '../src/render/scene3d/realGloss';
import { fitSkyGrid, installSkyFill, patchEnvironment, patchLightsMaps, skyDirections } from '../src/render/scene3d/skyOpen';
import { applySunFit, fitKey, fitSun, installSunShadows, patchLightsFragment, roomBall, scanCasters, viewBall } from '../src/render/scene3d/sunShadow';

const noon: Vec3 = [0, Math.cos(1.2), Math.sin(1.2)];
const at = (degrees: number): Vec3 => [0, Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
const when = { date: { year: 2026, month: 12, day: 13 }, hour: 13 };

describe('a style saves its light', () => {
  it('reads a stored light field by field', () => {
    expect(normalizeStyleLight3d({ on: true, source: 'moon', clouds: 4, exposure: -9, bloom: 'x' })).toEqual({ on: true, clouds: 1, exposure: -3 });
    expect(normalizeStyleLight3d('daylight')).toBeUndefined();
    // Light passed on in rooms is asked for, never assumed.
    expect(resolveLight3d({ on: true }).roomLight).toBe(false);
    expect(normalizeStyleLight3d({ on: true, roomLight: true })).toEqual({ on: true, roomLight: true });
    expect(normalizeStyleLight3d({ sun: { azimuth: -90, altitude: 120 } })).toEqual({ sun: { azimuth: 270, altitude: 90 } });
  });

  it('keeps light and lens through save and load', () => {
    const m: SceneModel = emptyModel();
    const light: StyleLight3D = { on: true, source: 'sky', when, clouds: 0.2, effects: 'ao', bloom: 0.1 };
    m.styles3d.s = { id: 's', name: 'Morning', shadows: true, light };
    m.views.v = {
      id: 'v',
      name: 'Garden',
      kind: '3d',
      scale: 100,
      style3dId: 's',
      camera3d: { position: [1, 2, 3], target: [4, 5, 6], fov: 30, shift: 0.1 },
    };
    const back = deserializeModel(serializeModel(m));
    expect(back.styles3d.s.light).toEqual(light);
    expect(back.views.v.camera3d).toEqual(m.views.v.camera3d);
  });

  it('wins whole over the browser light, which fills in for a style without one', () => {
    const prefs = { faceStyle: 'by-material', edges: true, edgeWidth: 1, smoothAngle: 30, shadows: true, light: { on: true, clouds: 1 } } as const;
    expect(resolveStyle3d({ light: { on: false } }, prefs).light).toEqual({ on: false });
    expect(resolveStyle3d(undefined, prefs).light).toEqual(prefs.light);
    expect('light' in resolveStyle3d(undefined, { ...prefs, light: undefined })).toBe(false);
  });
});

describe('a light that does not read', () => {
  it('leaves the file open when a style entry is empty', () => {
    const raw = JSON.parse(serializeModel(emptyModel())) as Record<string, unknown>;
    raw.styles3d = { a: null, b: { id: 'b', name: 'Evening', light: { on: true } } };
    expect(deserializeModel(JSON.stringify(raw)).styles3d).toEqual({ b: { id: 'b', name: 'Evening', light: { on: true } } });
  });

  it('shades corners once realistic light is on, unless the style says otherwise', () => {
    expect(resolveLight3d(undefined).effects).toBe('off');
    expect(resolveLight3d({ on: true }).effects).toBe('ao');
    expect(resolveLight3d({ on: true, effects: 'off' }).effects).toBe('off');
  });
});

describe('quality of this machine', () => {
  it('reads the graphics card and lets the user overrule it', () => {
    expect(qualityOfGpu('ANGLE (NVIDIA, NVIDIA GeForce RTX 4080 Direct3D11)')).toBe('high');
    expect(qualityOfGpu('ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11)')).toBe('laptop');
    expect(qualityOfGpu('ANGLE (Intel, Intel(R) Arc(TM) A770 Graphics)')).toBe('high');
    // The same name on graphics built into a processor.
    expect(qualityOfGpu('ANGLE (Intel, Intel(R) Arc(TM) Graphics (0x00007D55) Direct3D11)')).toBe('laptop');
    expect(qualityOfGpu('Intel(R) Arc(TM) 140V GPU (16GB)')).toBe('laptop');
    expect(qualityOfGpu('')).toBe('laptop');
    expect(quality3dOf({ quality: 'laptop', gpu: 'GeForce RTX 4080' })).toBe('laptop');
  });

  it('wins over what a style asks for', () => {
    const l = { on: true, effects: 'ao-ssr', bloom: 0.5 } as const;
    expect(lightAtQuality(l, 'laptop')).toMatchObject({ on: true, effects: 'ao', bloom: 0 });
    expect(lightAtQuality(l, 'high')).toMatchObject({ effects: 'ao-ssr', bloom: 0.5 });
  });

  it('takes over the settings of before', () => {
    expect(lightFromOldKeys(JSON.stringify({ on: true, environment: 'studio', exposure: 0.6 }), 'ao')).toEqual({ on: true, source: 'studio', effects: 'ao' });
    expect(lightFromOldKeys('{', null)).toEqual({});
  });
});

describe('one sun', () => {
  it('stands where the site, the date and true north put it', () => {
    const m = emptyModel();
    const south = sunDirection3d(m, resolveLight3d({ when }));
    expect(Math.hypot(...south)).toBeCloseTo(1, 6);
    expect(south[2]).toBeGreaterThan(0.85); // a December early afternoon in the default site, Sydney
    const turned = sunDirection3d({ docSettings: { ...m.docSettings, trueNorth: 90 } } as SceneModel, resolveLight3d({ when }));
    expect(turned[2]).toBeCloseTo(south[2], 6);
    expect(Math.hypot(turned[0] - south[0], turned[1] - south[1])).toBeGreaterThan(0.1);
  });

  it('goes from white high sun over warm low sun to a blue dusk', () => {
    const day = daylight(noon);
    const low = daylight(at(6));
    const dusk = daylight(at(-4));
    expect(day.colour[2]).toBeGreaterThan(low.colour[2]);
    expect(low.intensity).toBeLessThan(day.intensity);
    expect(dusk.intensity).toBe(0);
    expect(dusk.sky[2]).toBeGreaterThan(dusk.sky[0]);
    expect(day.night).toBe(0);
    expect(dusk.night).toBeGreaterThan(0.2);
    expect(dusk.exposure).toBeGreaterThan(low.exposure);
    expect(low.exposure).toBeGreaterThan(day.exposure);
    for (const d of [day, low, dusk]) for (const v of [...d.colour, ...d.sky, ...d.haze, d.exposure]) expect(Number.isFinite(v)).toBe(true);
  });

  it('lets dusk be darker than day, and the night end the opening of the camera', () => {
    // A white level face as the picture shows it: the sky as strong as the model draws it, and the sun.
    const lum = (c: readonly number[]): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const white = (degrees: number): number => {
      const d = daylight(at(degrees));
      return ((lum(d.sky) * skyFill(d.cover, d.direction[2]) + Math.max(0, d.direction[2]) * d.intensity * lum(d.colour)) * d.exposure) / Math.PI;
    };
    expect(white(40)).toBeGreaterThan(0.8);
    expect(white(-2)).toBeLessThan(0.5 * white(40));
    expect(white(-5)).toBeLessThan(0.75 * white(-2));
    expect(daylight(at(-30)).exposure).toBeLessThan(1.2 * daylight(at(-8)).exposure);
  });

  it('shows the sky of the blue hour about a middle grey, so trees and grass under it can be read, and leaves the day alone', () => {
    const sky = (degrees: number): number => {
      const d = daylight(at(degrees));
      return ((0.2126 * d.sky[0] + 0.7152 * d.sky[1] + 0.0722 * d.sky[2]) * d.exposure) / Math.PI;
    };
    for (const degrees of [-1, -2, -3, -4, -5, -6]) {
      expect(sky(degrees)).toBeGreaterThan(0.11);
      expect(sky(degrees)).toBeLessThanOrEqual(sky(degrees + 1));
    }
    // The night stays dark.
    expect(sky(-20)).toBeLessThan(0.6 * sky(-6));
    for (const z of [0.05, 0.3, 1]) expect(skyFill(0, z)).toBe(skyFill(0));
    expect(daylight(at(40)).exposure).toBeCloseTo(1.4, 1);
    // White that only the sky lights does not outshine that sky by much.
    expect(0.85 * skyFill(0, -0.1)).toBeLessThan(2);
    expect(skyFill(1, -0.1)).toBeLessThan(skyFill(1));
  });
});

describe('clouds and ground', () => {
  it('closes the clouds before the sun past half', () => {
    const clear = daylight(noon);
    const half = daylight(noon, 0.5);
    const most = daylight(noon, 0.8);
    const all = daylight(noon, 1);
    expect(half.intensity).toBeCloseTo(clear.intensity, 9);
    expect(most.intensity).toBeLessThan(half.intensity);
    expect(all.intensity).toBe(0);
    expect(all.cover).toBe(1);
    const blue = (d: typeof all) => d.sky[2] / d.sky[0];
    expect(blue(all)).toBeLessThan(blue(clear) * 0.7);
    for (const v of [...all.sky, ...all.haze, ...all.overcast, all.exposure]) expect(Number.isFinite(v)).toBe(true);
  });

  it('sends back less colour than the lawn has', () => {
    const lawn = [0.16, 0.21, 0.06] as const;
    const out = landBounce(lawn, [3, 3, 3], [0.5, 0.6, 0.9]);
    const flat = landBounce(lawn, [3, 3, 3], [0.5, 0.5, 0.5]);
    expect(flat[1] / flat[2]).toBeLessThan((0.6 * lawn[1]) / lawn[2]);
    // Never more than all the light on it, off its own colour or the grey of it.
    for (const v of out) expect(v).toBeLessThan((0.21 * 3.9) / Math.PI);
  });

  it('draws no land past the model for an eye below the ground', () => {
    expect(DOME_FRAG).toContain('d.z < 0.0 && cameraPosition.z > uLandZ');
  });

  it("finds its place in three's light shader", () => {
    expect(landFragment(THREE.ShaderLib.standard.fragmentShader)).toContain('landDown');
    expect(() => landFragment('void main() {}')).toThrow(/anchor/);
  });
});

describe('the sky a place sees', () => {
  it('adds up to an even open sky', () => {
    for (const n of [32, 64]) {
      const sum = skyDirections(n).reduce((a, d) => a.add(d), new THREE.Vector3()).divideScalar(n);
      expect(sum.distanceTo(new THREE.Vector3(0, 0, 0.5))).toBeLessThan(1e-9);
    }
  });

  it('covers what is built with as fine a grid as its texture holds', () => {
    const built = [
      new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(24000, 9000, 5000)),
      new THREE.Box3(new THREE.Vector3(0, 0, -3000), new THREE.Vector3(30000, 30000, 90000)),
      new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(600000, 200, 3000)),
    ];
    for (const box of built)
      for (const size of [[2048, 1024], [1024, 256]] as [number, number][]) {
        const g = fitSkyGrid(box, size);
        expect(g.box.containsBox(box)).toBe(true);
        const across = Math.floor(size[0] / g.n[0]);
        expect(across).toBeGreaterThan(0);
        expect(Math.ceil(g.n[2] / across) * g.n[1]).toBeLessThanOrEqual(size[1]);
      }
    const house = fitSkyGrid(built[0], [2048, 1024]);
    expect(house.box.getSize(new THREE.Vector3()).x / house.n[0]).toBeLessThan(300);
  });

  it('makes the sky stronger on matte faces only, never in what a face mirrors', () => {
    const own = `vec3 a() { return PI * envMapColor.rgb * envMapIntensity; } vec3 b() { return envMapColor.rgb * envMapIntensity; }`;
    const out = patchEnvironment(own);
    expect(out).toContain('return envMapColor.rgb * min( envMapIntensity, 1.0 );');
    expect(out).toContain('envMapIntensity > 1.0 ? mix(');
    expect(() => patchEnvironment(THREE.ShaderLib.standard.fragmentShader)).toThrow(/sky fill/);
    installSkyFill();
    installSkyFill();
    expect(THREE.ShaderChunk.envmap_physical_pars_fragment.split('/* sky fill */').length).toBe(2);
  });

  it('changes the light of the surroundings only where a third map exists', () => {
    const stock = `iblIrradiance += a;\nradiance += b;`;
    const out = patchLightsMaps(stock);
    expect(out.startsWith(stock)).toBe(true);
    expect(out).toContain('#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 2');
    expect((out.match(/#if/g) ?? []).length).toBe((out.match(/#endif/g) ?? []).length);
    expect(() => patchLightsMaps('void main() {}')).toThrow(/open sky/);
  });
});

describe('one look for all 3D tiles', () => {
  it('keeps the glossy finish until the last realistic tile closes', () => {
    const first = holdGloss();
    const second = holdGloss();
    setFinishLight(true, true);
    second();
    expect(GLOSS_UNIFORMS.realFloorGloss.value).toBe(1);
    first();
    expect(GLOSS_UNIFORMS.realFloorGloss.value).toBe(0);
  });

  it('hears of new graphics memory until it leaves', () => {
    const canvas = new EventTarget() as unknown as HTMLElement;
    let n = 0;
    const stop = onRestored(canvas, () => n++);
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    stop();
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(n).toBe(1);
  });
});

describe('sun shadow maps', () => {
  it("patches three's light loop and leaves a scene with one map as it was", () => {
    const stock = THREE.ShaderChunk.lights_fragment_begin;
    const out = patchLightsFragment(stock);
    expect(out).toContain('sunShadow(');
    expect(out).toContain('UNROLLED_LOOP_INDEX > 0 && UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS');
    // Every conditional that opens also closes.
    const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
    expect(count(out, /#if/g)).toBe(count(out, /#endif/g));
    expect(() => patchLightsFragment('void main() {}')).toThrow(/anchor/);
  });

  it('keeps its map while the view moves a little, in whole texels', () => {
    const box = new THREE.Box3(new THREE.Vector3(-100000, -100000, -1000), new THREE.Vector3(100000, 100000, 6000));
    const dir = new THREE.Vector3(...noon);
    const ball = (x: number) => ({ centre: new THREE.Vector3(x, 0, 0), radius: 20000 });
    const a = fitSun(dir, ball(0), 4096, box);
    expect(fitKey(fitSun(dir, ball(300), 4096, box))).toBe(fitKey(a));
    const b = fitSun(dir, ball(9000), 4096, box);
    expect(fitKey(b)).not.toBe(fitKey(a));
    const texels = a.at.distanceTo(b.at) / ((2 * 20000) / 4096);
    expect(Math.abs(texels - Math.round(texels))).toBeLessThan(1e-4);
  });

  it('holds every caster between the sun and the ground', () => {
    const box = new THREE.Box3(new THREE.Vector3(-5000, -5000, 0), new THREE.Vector3(5000, 5000, 9000));
    const sun = new THREE.DirectionalLight();
    applySunFit(sun, fitSun(new THREE.Vector3(...at(8)), { centre: new THREE.Vector3(), radius: 8000 }, 2048, box), 'many');
    const cam = sun.shadow.camera;
    const seen = new THREE.Vector3(-5000, 5000, 9000).sub(sun.position).dot(new THREE.Vector3(...at(8)).negate());
    expect(seen).toBeGreaterThan(cam.near);
    expect(seen).toBeLessThan(cam.far);
  });

  it('softens an edge by the sun\'s width over the height it falls, on both qualities', () => {
    const box = new THREE.Box3(new THREE.Vector3(-5000, -5000, 0), new THREE.Vector3(5000, 5000, 9000));
    const fit = fitSun(new THREE.Vector3(...at(12)), { centre: new THREE.Vector3(), radius: 8000 }, 2048, box);
    const sun = new THREE.DirectionalLight();
    const halfShade = (edges: 'plain' | 'few' | 'many', fallMm: number): number => {
      applySunFit(sun, fit, edges);
      // Back from uv per unit of depth to mm on the ground.
      return ((sun.shadow.radius * fallMm) / sun.shadow.camera.far) * 2 * fit.radius;
    };
    // Half of the sun's 0.54 degrees either side of the edge: 45 mm across under a roof 4.8 m up the beam.
    expect(2 * halfShade('many', 4800)).toBeCloseTo(45, 0);
    expect(halfShade('few', 4800)).toBeCloseTo(-halfShade('many', 4800));
    expect(halfShade('plain', 4800)).toBe(0);
  });

  it('keeps the sun off a floor under a roof when the rooms of a wide site are lit', () => {
    const house = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(24000, 9000, 4500));
    const site = new THREE.Box3(new THREE.Vector3(-600000, -600000, -5000), new THREE.Vector3(600000, 600000, 20000));
    const whole = { centre: new THREE.Vector3(), radius: 850000 };
    const sun = new THREE.DirectionalLight();
    // A face is looked up this far off itself, mm: it has to stay well under a ceiling 2.8 m over it.
    const off = (ball: typeof whole): number => {
      sun.shadow.mapSize.set(1024, 1024);
      applySunFit(sun, fitSun(new THREE.Vector3(...noon), ball, 1024, site), 'plain');
      return 40 + 1.5 * sun.shadow.normalBias - sun.shadow.bias * sun.shadow.camera.far;
    };
    expect(off(whole)).toBeGreaterThan(2800);
    expect(off(roomBall(house, whole))).toBeLessThan(300);
    expect(roomBall(house, { centre: new THREE.Vector3(), radius: 15000 }).radius).toBe(15000);
    expect(roomBall(new THREE.Box3(), whole)).toBe(whole);
  });

  it('fits what is close when the whole site is large', () => {
    const house = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(20000, 9000, 5000));
    const ball = viewBall(new THREE.Vector3(-5000, -9000, 1700), new THREE.Vector3(8000, 2000, 2000), house, { centre: new THREE.Vector3(), radius: 130000 });
    expect(ball.radius).toBeLessThan(40000);
  });

  it('notices what casts and ignores the sky', () => {
    const scene = new THREE.Scene();
    const post = new THREE.Mesh(new THREE.BoxGeometry(200, 200, 3000));
    post.castShadow = true;
    const sky = new THREE.Mesh(new THREE.SphereGeometry(1e6));
    sky.userData.notModel = true;
    scene.add(post, sky);
    scene.updateMatrixWorld();
    const first = scanCasters(scene);
    expect(first.all.getSize(new THREE.Vector3()).z).toBeCloseTo(3000);
    expect(scanCasters(scene).key).toBe(first.key);
    post.position.x = 10;
    scene.updateMatrixWorld();
    const moved = scanCasters(scene).key;
    expect(moved).not.toBe(first.key);
    post.userData.shadowVersion = 1;
    expect(scanCasters(scene).key).not.toBe(moved);
  });

  it('reads a shadow over no less than a pixel, so thin ones do not flicker far off', () => {
    installSunShadows();
    const pars = THREE.ShaderChunk.shadowmap_pars_fragment;
    const soft = pars.slice(pars.indexOf('float sunSoft('), pars.indexOf('float sunShadow()'));
    // The plain filter, and twice the search for what casts and the soft edge: from few look-ups and from many.
    expect(soft.split('pixel * c').length - 1).toBe(5);
    expect(pars.split('sunPixel(').length - 1).toBe(3);
  });
});

describe('what the walk over the model reads', () => {
  const scene = new THREE.Scene();
  const cube = new THREE.BoxGeometry(1000, 1000, 1000);

  it("leaves another owner's bounds as they are", () => {
    const many = new THREE.InstancedMesh(cube, undefined, 2);
    many.setMatrixAt(0, new THREE.Matrix4());
    many.setMatrixAt(1, new THREE.Matrix4().makeTranslation(1e5, 0, 0));
    const shown = new THREE.Box3(new THREE.Vector3(-500, -500, -500), new THREE.Vector3(500, 500, 500));
    many.boundingBox = shown;
    many.castShadow = true;
    expect(scanCasters(new THREE.Scene().add(many)).built.max.x).toBe(500);
    expect(shown.max.x).toBe(500);
    many.boundingBox = null;
    expect(scanCasters(new THREE.Scene().add(many)).built.max.x).toBe(100500);
    expect(many.boundingBox).toBeNull();
  });

  it('tells what is built from plants, and finds it without shadows too', () => {
    const wall = new THREE.Mesh(cube);
    const tree = new THREE.Mesh(cube);
    tree.castShadow = true;
    tree.userData.shadowLoose = true;
    tree.position.x = 50000;
    scene.add(wall, tree);
    scene.updateMatrixWorld();
    const dark = scanCasters(scene);
    expect(dark.built.isEmpty()).toBe(true);
    expect(dark.solid.max.x).toBe(500);
    // Shadows off: a wall close to the eye is still drawn.
    expect(depthRange(new THREE.Vector3(0, -900, 0), 42000, dark.all, dark.solid).near).toBeLessThanOrEqual(60);
    wall.castShadow = true;
    const lit = scanCasters(scene);
    expect(lit.casters).toEqual([wall]);
    tree.userData.shadowVersion = 1;
    const swayed = scanCasters(scene);
    expect(swayed.key).not.toBe(lit.key);
    expect(swayed.builtKey).toBe(lit.builtKey);
  });
});

describe('depth range and lens', () => {
  it('fits a sphere into the picture whatever the shift', () => {
    const r = 10000;
    for (const aspect of [1.6, 0.6])
      for (const shift of [0, 0.1, -0.25, 0.5]) {
        const { ahead, above } = fitSphere(r, 45, aspect, shift);
        const cam = new THREE.PerspectiveCamera(45, aspect, 10, 1e6);
        setLens(cam, { shift });
        cam.updateMatrixWorld();
        const centre = new THREE.Vector3(0, above, -ahead);
        let lo = Infinity;
        let hi = -Infinity;
        let side = 0;
        for (let i = 0; i < 4000; i++) {
          const z = 1 - (2 * (i + 0.5)) / 4000;
          const a = i * 2.39996323;
          const q = Math.sqrt(1 - z * z);
          const p = new THREE.Vector3(q * Math.cos(a), q * Math.sin(a), z).multiplyScalar(r).add(centre).project(cam);
          lo = Math.min(lo, p.y);
          hi = Math.max(hi, p.y);
          side = Math.max(side, Math.abs(p.x));
        }
        expect(lo).toBeGreaterThan(-1);
        expect(hi).toBeLessThan(1);
        expect(side).toBeLessThan(1);
        expect(Math.max(hi - lo, 2 * side)).toBeGreaterThan(1.5);
      }
    const plain = fitSphere(r, 45, 1.6, 0);
    expect(plain.above).toBeCloseTo(0, 6);
    expect(plain.ahead).toBeCloseTo((r / Math.sin(Math.PI / 8)) * 1.15, 3);
  });

  it('moves the near plane out with the view', () => {
    expect(nearPlaneFor(500)).toBe(10);
    expect(nearPlaneFor(8000)).toBe(80);
    expect(nearPlaneFor(300000)).toBe(200);
    const site = new THREE.Box3(new THREE.Vector3(-1e5, -1e5, -1000), new THREE.Vector3(1e5, 1e5, 5000));
    const far = depthRange(new THREE.Vector3(0, -2e5, 1e5), 2.2e5, site, new THREE.Box3());
    expect(far.near).toBe(2000);
    expect(far.far).toBeGreaterThan(3e5);
    const house = new THREE.Box3(new THREE.Vector3(), new THREE.Vector3(10000, 10000, 5000));
    expect(depthRange(new THREE.Vector3(5000, 5000, 1700), 40000, site, house).near).toBeLessThanOrEqual(60);
  });

  it('speaks in focal lengths and stores only a lens that differs', () => {
    expect(focalOfFov(DEFAULT_FOV_3D)).toBeCloseTo(28.97, 1);
    expect(fovOfFocal(focalOfFov(33))).toBeCloseTo(33, 9);
    const cam = { position: [0, 0, 0] as Vec3, target: [1, 0, 0] as Vec3 };
    expect(normalizeLens({ ...cam, fov: DEFAULT_FOV_3D, shift: 0 })).toEqual(cam);
    expect(normalizeLens({ ...cam, fov: 400, shift: -2 })).toEqual({ ...cam, fov: 110, shift: -0.5 });
  });
});
