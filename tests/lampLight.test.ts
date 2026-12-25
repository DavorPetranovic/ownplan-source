import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { emptyModel, lampCandela, type Lamp } from '@core/index';
import { LAMP_LINE, LAMP_SPOT, beamShare, lampBox, lampEntries, lampKey, lampLift, lampPatches, lampSpaces, type LampSample } from '../src/render/scene3d/lampEntries';
import { litSamples } from '../src/render/scene3d/lampLight';
import { cutPieces, fitLampGrid } from '../src/render/scene3d/lampGrid';
import { LAMP_HEAD, LAMP_SLOTS, LAMP_SPACES, LAMP_TEXELS, installLampLights, lampKneeAt, patchLampLights } from '../src/render/scene3d/lampShader';

const model = emptyModel();
const FINE = { piece: 2000, dark: 0.6 };
const lamp = (id: string, more: Partial<Lamp> = {}): Lamp => ({ id, kind: 'point', position: [0, 0], height: 2400, output: 800, temperature: 2700, ...more });

describe('the lights a picture is made with', () => {
  it('leaves out what is off, and puts the strongest first whatever the order of the model', () => {
    const a = lamp('a', { output: 400 });
    const b = lamp('b', { output: 900 });
    const c = lamp('c', { off: true, output: 5000 });
    const one = lampEntries(model, [a, b, c], FINE);
    expect(one.map((e) => e.output)).toEqual([900, 400]);
    expect(lampKey(lampEntries(model, [c, b, a], FINE))).toBe(lampKey(one));
  });

  it('splits a long line into pieces that give the same light together', () => {
    const l = lamp('l', { kind: 'line', length: 5000, output: 6000, rotation: Math.PI / 2 });
    const parts = lampEntries(model, [l], FINE);
    expect(parts).toHaveLength(3);
    expect(parts.every((p) => p.kind === LAMP_LINE)).toBe(true);
    expect(parts.reduce((n, p) => n + p.output, 0)).toBeCloseTo(6000);
    expect(parts.reduce((n, p) => n + 2 * p.cut, 0)).toBeCloseTo(5);
    expect(parts.map((p) => Math.round(p.at.y)).sort((x, y) => x - y)).toEqual([-1667, 0, 1667]);
    const lum = 0.2126 * parts[0].light[0] + 0.7152 * parts[0].light[1] + 0.0722 * parts[0].light[2];
    expect(lum).toBeCloseTo(lampCandela(l) / 4000, 5);
  });

  it('changes its key with the light, and not without a change', () => {
    const key = (more: Partial<Lamp>): string => lampKey(lampEntries(model, [lamp('a', more)], FINE));
    expect(key({})).toBe(key({ name: 'Other' }));
    for (const more of [{ height: 2300 }, { output: 801 }, { temperature: 3000 }, { position: [10, 0] as [number, number] }]) expect(key(more)).not.toBe(key({}));
  });

  it('keeps a spot in its beam', () => {
    const [e] = lampEntries(model, [lamp('s', { kind: 'spot', angle: Math.PI / 3 })], FINE);
    expect(e.kind).toBe(LAMP_SPOT);
    expect(beamShare(e, new THREE.Vector3(0, 0, -1))).toBe(1);
    expect(beamShare(e, new THREE.Vector3(Math.sin(0.6), 0, -Math.cos(0.6)))).toBe(0);
    expect(beamShare(e, new THREE.Vector3(0, 0, 1))).toBe(0);
  });

  it('lights less beside the sun than at night', () => {
    expect(lampLift(1)).toBe(1);
    expect(lampLift(0)).toBeLessThan(0.2);
  });

  it('covers what the lamps reach, and no more than is built nearby', () => {
    const far = new THREE.Box3(new THREE.Vector3(-50000, -50000, 0), new THREE.Vector3(50000, 50000, 3000));
    const entries = lampEntries(model, [lamp('a')], FINE);
    const box = lampBox(entries, far);
    const r = entries[0].range * 1000;
    expect(box.max.x).toBeCloseTo(r);
    expect(box.containsPoint(entries[0].at)).toBe(true);
    expect(lampBox([], far).isEmpty()).toBe(true);
  });
});

describe('the spaces lamps light', () => {
  const town = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(400000, 10000, 3000));
  const at = (id: string, x: number): Lamp => lamp(id, { position: [x, 5000] });
  const spaces = (xs: number[], most = LAMP_SPACES) => lampSpaces(lampEntries(model, xs.map((x, i) => at(`l${i}`, x)), FINE), town, most);

  it('keeps a far lamp out of the grid of a room', () => {
    const alone = spaces([5000])[0];
    const both = spaces([5000, 200000]);
    expect(both).toHaveLength(2);
    expect(both.some((s) => s.box.equals(alone.box))).toBe(true);
  });

  it('joins lamps that reach each other, also by way of a third', () => {
    const r = spaces([0])[0].entries[0].range * 1000;
    expect(spaces([0, r])).toHaveLength(1);
    expect(spaces([0, 3 * r, 1.5 * r])).toHaveLength(1);
  });

  it('joins the closest past the fixed number, and loses none', () => {
    const five = spaces([0, 80000, 160000, 190000, 270000, 350000].map((x) => x * 1.1), 5);
    expect(five).toHaveLength(5);
    expect(five.reduce((n, s) => n + s.entries.length, 0)).toBe(6);
    expect(Math.max(...five.map((s) => s.entries.length))).toBe(2);
    for (const a of five) for (const b of five) if (a !== b) expect(a.box.intersectsBox(b.box)).toBe(false);
    expect(five.find((s) => s.entries.length === 2)!.entries.map((e) => Math.round(e.at.x)).sort()).toEqual([176000, 209000]);
    expect(lampSpaces([], town, 4)).toEqual([]);
  });
});

describe('light given on', () => {
  const at = (x: number, z: number, nz: number, light: number): LampSample => ({ at: new THREE.Vector3(x, 0, z), normal: new THREE.Vector3(0, 0, nz), light: [light, light, light] });

  it('keeps all the light, on surfaces that face one way, at places that were lit', () => {
    const samples = [...Array(20).keys()].flatMap((i) => [at(i * 200, 0, 1, 1), at(i * 200, 2700, -1, 3)]);
    const patches = lampPatches(samples, 6);
    expect(patches.length).toBeLessThanOrEqual(6);
    expect(patches.reduce((n, p) => n + p.light[0], 0)).toBeCloseTo(80);
    for (const p of patches) {
      expect(p.normal.z).toBeCloseTo(p.at.z ? -1 : 1);
      expect(samples.some((s) => s.at.equals(p.at))).toBe(true);
    }
  });

  it('gives none from the dark', () => {
    expect(lampPatches([], 8)).toEqual([]);
    expect(lampPatches([at(0, 0, 1, 0)], 8)).toEqual([]);
  });

  it('reads a closed room round a point lamp as all its light', () => {
    const [e] = lampEntries(model, [lamp('a')], FINE);
    // A ball of 2 m round the lamp.
    const samples = litSamples([e], new Float32Array(24 * 24).fill(2), 1);
    expect(samples.reduce((n, s) => n + s.light[1], 0)).toBeCloseTo(4 * Math.PI * e.light[1], 1);
    const s = samples[100];
    expect(s.at.distanceTo(e.at)).toBeCloseTo(2000, 0);
    expect(s.normal.dot(e.at.clone().sub(s.at).normalize())).toBeGreaterThan(0.9);
    expect(litSamples([e], new Float32Array(24 * 24).fill(1000), 1)).toEqual([]);
  });

  it('fits its grid to the texture', () => {
    const box = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(42000, 27000, 6000));
    for (const size of [[1536, 1344], [1024, 384]] as [number, number][]) {
      const [x, y, z] = fitLampGrid(box, size);
      expect(Math.ceil((3 * z) / Math.floor(size[0] / x)) * y).toBeLessThanOrEqual(size[1]);
      expect(x * y * z).toBeGreaterThan(size[0] * size[1] * 0.2);
    }
  });
});

describe('the lamp shader', () => {
  it('reads one fixed number of lights, only where a fourth map is there', () => {
    const s = patchLampLights('// maps');
    expect(s.startsWith('// maps')).toBe(true);
    expect(s).toContain('NUM_DIR_LIGHT_SHADOWS > 3');
    expect(s).toContain(`i < ${LAMP_SLOTS}`);
  });

  it('has room for every light and space in the first row of the smallest texture', () => {
    expect(LAMP_HEAD + LAMP_SLOTS * LAMP_TEXELS).toBeLessThanOrEqual(1024);
    expect(LAMP_HEAD).toBe(2 + 3 * LAMP_SPACES);
  });

  it('puts the knee where the camera puts white, whatever it opens to', () => {
    expect(lampKneeAt(2) * 2).toBeCloseTo(lampKneeAt(70) * 70);
    expect(Number.isFinite(lampKneeAt(0))).toBe(true);
  });

  it('cuts walls finer than they are thick, on an even number of pixels', () => {
    for (const step of [60, 120, 180, 400, 900]) {
      const n = cutPieces(step);
      expect(n % 2).toBe(0);
      expect(step / n <= 60 || n === 8).toBe(true);
    }
  });

  it('goes into the chunks once', () => {
    installLampLights();
    const once = THREE.ShaderChunk.lights_fragment_maps;
    const pars = THREE.ShaderChunk.shadowmap_pars_fragment;
    installLampLights();
    expect(THREE.ShaderChunk.lights_fragment_maps).toBe(once);
    expect(THREE.ShaderChunk.shadowmap_pars_fragment).toBe(pars);
  });
});
