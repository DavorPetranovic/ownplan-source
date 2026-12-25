/** What planting keeps while layers are switched, areas are edited and the view moves. */
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyModel, groundReader, type PlantingArea } from '@core/index';
import { areaBody, areaPieces } from '../src/render/vegetation/bodies';
import { createSyntheticPlant, createVegetation, INSTANCE_STRIDE, MIRROR_QUALITY } from '../src/render/vegetation/engine';
import { createGrass, type Grass } from '../src/render/vegetation/engine/grass/grass';
import type { BladeShapes } from '../src/render/vegetation/engine/grass/bladeShapes';
import { bakeGrassField } from '../src/render/vegetation/engine/ground/field';
import { PutAway } from '../src/render/vegetation/engine/putAway';
import { PlantingScene, type PlantingInput } from '../src/render/vegetation/plantingScene';

const model = emptyModel();
const flat = groundReader(model);
const square = (r: number, x = 0, y = 0): [number, number][] => [[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r]];
const area = (o: Partial<PlantingArea> & Pick<PlantingArea, 'id' | 'boundary'>): PlantingArea => ({ name: o.id, kind: 'lawn', seed: 1, ...o }) as PlantingArea;
const oak = createSyntheticPlant({ id: 'a', kind: 'tree', heightMm: 12000, seed: 3, cards: 200 });
const elm = createSyntheticPlant({ id: 'b', kind: 'tree', heightMm: 12000, seed: 5, cards: 200 });
const eye = (): THREE.PerspectiveCamera => {
  const c = new THREE.PerspectiveCamera(45, 1.6, 10, 1e7);
  c.up.set(0, 0, 1);
  c.position.set(0, -12000, 1600);
  c.lookAt(0, 0, 0);
  c.updateMatrixWorld();
  return c;
};
/** The same things, whatever their order; without looking into them. */
const alike = (a: Iterable<unknown>, b: Iterable<unknown>): boolean => {
  const [x, y] = [new Set(a), new Set(b)];
  return x.size === y.size && [...x].every((v) => y.has(v));
};
const sunless = { sunDir: new THREE.Vector3(0, 0, 1) };

afterEach(() => vi.useRealTimers());

describe('things put away', () => {
  it('come back to whoever asks in time, and go after that', () => {
    vi.useFakeTimers();
    const gone: string[] = [];
    const p = new PutAway<string, string>((v) => gone.push(v), 1000);
    p.put('a', 'one');
    vi.advanceTimersByTime(600);
    p.put('b', 'two');
    expect(p.take('a')).toBe('one');
    expect(p.take('a')).toBeUndefined();
    vi.advanceTimersByTime(300);
    p.put('a', 'one');
    expect(gone).toEqual([]);
    vi.advanceTimersByTime(700);
    expect(gone).toEqual(['two']);
    p.put('a', 'other');
    expect(gone).toEqual(['two', 'one']);
    p.clear();
    expect(gone).toEqual(['two', 'one', 'other']);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the plant engine', () => {
  const stand = (n: number): Float32Array => {
    const data = new Float32Array(n * INSTANCE_STRIDE);
    for (let i = 0; i < n; i++) data.set([i * 4000, 0, 0, 1], i * INSTANCE_STRIDE);
    return data;
  };

  it('takes up the buffers of a species that was away for a moment', () => {
    const v = createVegetation();
    const show = (...assets: (typeof oak)[]): Set<THREE.BufferGeometry> => {
      v.setSpecies(assets);
      const data = stand(assets.length);
      assets.forEach((_, i) => (data[i * INSTANCE_STRIDE + 7] = i));
      v.setInstances(data, assets.length);
      v.update(eye(), 900, sunless, 0);
      return new Set(v.group.children.map((o) => (o as THREE.Mesh).geometry));
    };
    const both = show(oak, elm);
    const one = show(elm);
    expect(one.size).toBeLessThan(both.size);
    expect([...one].every((g) => both.has(g))).toBe(true);
    expect(alike(show(oak, elm), both)).toBe(true);
    v.dispose();
  });

  it('draws for a mirror that comes before the first picture of new plants', () => {
    const v = createVegetation();
    v.setSpecies([oak]);
    v.setInstances(stand(1), 1);
    v.update(eye(), 900, sunless, 0);
    v.setSpecies([oak, elm]);
    v.setInstances(stand(6), 6);
    expect(() => {
      v.showMirror(eye(), 400, MIRROR_QUALITY.high);
      v.showEye();
    }).not.toThrow();
    v.dispose();
  });
});

describe('an area whose layer is switched', () => {
  const lawn = area({ id: 'lawn', boundary: square(20000) });
  const bed = area({ id: 'bed', kind: 'meadow', boundary: square(3000, 4000) });
  const make = () => {
    const scene = new PlantingScene({ domElement: { height: 900 } } as unknown as THREE.WebGLRenderer, 'high');
    const input: PlantingInput = { model, plants: [], areas: [lawn, bed], scattered: [], pictures: new Map(), ground: flat, levelZ: () => 0 };
    const seen = (): THREE.Object3D[] => {
      const out: THREE.Object3D[] = [];
      scene.root.traverseVisible((o) => void ((o as THREE.Mesh).isMesh && o.parent?.name !== 'blade-shapes' && out.push(o)));
      return out;
    };
    const grasses = (): Grass[] => [...(scene as unknown as { areas: Map<string, { grass: Grass }> }).areas.values()].map((d) => d.grass);
    return { scene, input, seen, grasses };
  };

  it('keeps what it had built, and shows nothing of it', () => {
    const { scene, input, seen, grasses } = make();
    scene.sync(input);
    scene.update(eye(), sunless, 0);
    const all = seen();
    const meadow = grasses()[1];
    scene.sync({ ...input, areas: [lawn] });
    scene.update(eye(), sunless, 0);
    expect(grasses().includes(meadow)).toBe(false);
    expect(seen().some((o) => o.name === 'ground-meadow')).toBe(false);
    scene.sync(input);
    scene.update(eye(), sunless, 0);
    expect(grasses().includes(meadow)).toBe(true);
    const skin = (list: THREE.Object3D[]) => list.find((o) => o.name === 'ground-meadow') as THREE.Mesh;
    expect(skin(seen())).toBe(skin(all));
    expect(meadow.stats.blades).toBeGreaterThan(0);
    scene.dispose();
  });

  it('frees every blade shape once, also when no area is shown at the end', () => {
    for (const last of [[], [lawn], [lawn, bed]]) {
      const { scene, input, seen } = make();
      scene.sync(input);
      scene.update(eye(), sunless, 0);
      const shapes = (scene as unknown as { shapes: BladeShapes }).shapes;
      const kept = shapes.keeper.children as THREE.Mesh[];
      expect(kept.length).toBe(shapes.size);
      expect(kept.length).toBeGreaterThan(2);
      // What blades draw with, and what the renderer meets: an object in the scene that has it.
      const drawn = new Set(seen().flatMap((o) => (o.parent?.name === 'view' ? [(o as THREE.Mesh).geometry.index] : [])));
      expect(drawn.size).toBeGreaterThan(2);
      for (const index of drawn) expect(kept.some((m) => m.geometry.index === index)).toBe(true);
      const freed: THREE.Object3D[] = [];
      for (const m of kept) m.geometry.addEventListener('dispose', () => void freed.push(m));
      const all = [...kept];
      scene.sync({ ...input, areas: last });
      expect(freed).toEqual([]);
      scene.dispose();
      expect(freed).toEqual(all);
    }
  });

  it('builds many new areas one by one, out of the picture, and finds them when they are shown', () => {
    const { scene, input, seen, grasses } = make();
    const beds = [0, 1, 2, 3, 4].map((i) => area({ id: `bed${i}`, kind: 'meadow', boundary: square(1500, -8000 + 4000 * i) }));
    const dark = { ...sunless };
    scene.sync({ ...input, areas: [lawn] });
    scene.update(eye(), sunless, 0);
    const before = seen();
    const all = { ...input, areas: [lawn, ...beds] };
    let steps = 0;
    const work = scene.prepare(all, eye(), dark);
    while (!work.next().done) {
      steps++;
      expect(seen().every((o, i) => o === before[i])).toBe(true);
    }
    // The plants, the lawn's outline round the beds, and every bed.
    expect(steps).toBe(2 + beds.length);
    expect(scene.prepare(all, eye(), dark).next().done).toBe(true);
    const bakes = vi.spyOn(scene as unknown as { bakeField: () => unknown }, 'bakeField');
    const makes = vi.spyOn(scene as unknown as { create: () => unknown }, 'create');
    scene.sync(all);
    expect(bakes).not.toHaveBeenCalled();
    expect(makes).not.toHaveBeenCalled();
    expect(grasses()).toHaveLength(6);
    expect(seen().filter((o) => o.name === 'ground-meadow')).toHaveLength(5);
    scene.dispose();
  });

  it('builds an area that was just drawn as it is shown', () => {
    const { scene, input } = make();
    expect(scene.prepare(input, eye(), sunless).next().done).toBe(true);
    scene.dispose();
  });

  it('cuts the lawn for an area that is shown in a colour, and leaves that one to its plain face', () => {
    const { scene, input, seen, grasses } = make();
    const cut = vi.fn();
    scene.sync({ ...input, areas: [lawn] });
    const [grass] = grasses();
    const setArea = grass.setArea;
    grass.setArea = (...a) => (cut(a[1]), setArea(...a));
    scene.sync({ ...input, areas: [lawn], covers: [bed] });
    expect(cut).toHaveBeenCalledTimes(1);
    expect(cut.mock.calls[0][0]).toEqual([bed.boundary]);
    expect(seen().some((o) => o.name === 'ground-meadow')).toBe(false);
    const plain = areaPieces(model, [lawn, bed].map((a) => ({ area: a, z: 0 })), flat, (a) => a.area === bed);
    expect(plain.map((p) => p.id)).toEqual(['bed']);
    scene.dispose();
  });
});

describe('the cut face of an area', () => {
  it('stays when an area above it changes in anything but its outline', () => {
    const lawn = area({ id: 'lawn', boundary: square(20000) });
    const bed = area({ id: 'bed', boundary: square(3000) });
    const first = areaBody(model, lawn, flat, [bed]);
    expect(areaBody(model, lawn, flat, [{ ...bed, seed: 9, height: [200, 300], name: 'other' }])).toBe(first);
    expect(areaBody(model, { ...lawn, seed: 4 }, flat, [bed])).toBe(first);
    const moved = areaBody(model, lawn, flat, [{ ...bed, boundary: square(3000, 500) }]);
    expect(moved).not.toBe(first);
    // Layers above go off and on.
    const bare = areaBody(model, lawn, flat);
    expect(areaBody(model, lawn, flat, [bed])).toBe(first);
    expect(areaBody(model, lawn, flat)).toBe(bare);
  });
});

describe('the cover of trees in a baked field', () => {
  it('is the same again after a tree went and came back', () => {
    const tree = (x: number) => ({ x, y: 0, crownRadiusMm: 3000 });
    const field = bakeGrassField({ areas: [square(8000)], trees: [tree(0)] });
    const data = field.texture.image.data as unknown as ArrayLike<number>;
    const first = Array.from(data);
    field.setTrees([tree(4000)]);
    expect(Array.from(data)).not.toEqual(first);
    field.setTrees([tree(0)]);
    expect(Array.from(data)).toEqual(first);
    const { version } = field.texture;
    field.setTrees([tree(0)]);
    expect(field.texture.version).toBe(version);
    field.dispose();
  });
});

describe('a meadow under way', () => {
  it('keeps its tufts, heads and flowers, and thins the short blades between', () => {
    const g = createGrass({ mode: 'meadow', area: { min: [-30000, -30000], max: [30000, 30000] }, quality: 'laptop' });
    const drawn = (): void => g.update(eye(), 900, null, 0);
    drawn();
    const still = g.stats.blades;
    const ground = g.lod.uniforms.uVgCurve.value.z;
    g.setDensity(0.3);
    drawn();
    expect(g.stats.blades).toBeLessThan(still * 0.95);
    expect(g.stats.blades).toBeGreaterThan(still * 0.3);
    // The ground fills in for the blades that went, not for the tufts.
    expect(g.lod.uniforms.uVgCurve.value.z).toBeLessThan(ground);
    expect(g.lod.uniforms.uVgCurve.value.z).toBeGreaterThan(ground * 0.3);
    g.setDensity(0);
    drawn();
    expect(g.stats.blades).toBeGreaterThan(0);
    expect(g.lod.uniforms.uVgBlades.value).toBe(1);
    g.setDensity(1);
    drawn();
    expect(g.stats.blades).toBe(still);
    g.dispose();
  });
});
