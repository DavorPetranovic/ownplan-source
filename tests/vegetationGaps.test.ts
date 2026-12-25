import './ui/indexedDBStub'; // must load before @state/store
import { describe, expect, it } from 'vitest';
import type { Plant } from '@core/index';
import { createGround } from '../src/render/vegetation/engine/ground/ground';
import { overAreas } from '../src/render/vegetation/groundMesh';
import { gapWave, leafCards, measureGaps } from '../src/render/vegetation/engine/mesh/crownGaps';
import { createSyntheticPlant, INSTANCE_STRIDE } from '../src/render/vegetation/engine';
import { buildInstances, crownGapsOf, shadePlants } from '../src/render/vegetation/instances';
import { packsFor } from '../src/state/plantPacks';

const tree = () => createSyntheticPlant({ id: 'a', kind: 'tree', heightMm: 12000, seed: 3, cards: 900 });

describe('gaps in a crown', () => {
  it('puts whole leaf cards in one order, the same twice, and leaves occlusion and wood alone', () => {
    const { manifest, meshes } = tree();
    for (const mesh of meshes) {
      const bytes = (): Uint16Array => new Uint16Array(mesh.vertices.slice(0, mesh.info.vertexCount * 24));
      const before = bytes();
      const cards = leafCards(mesh, manifest);
      const after = bytes();
      expect(cards.cardMm).toBeGreaterThan(50);
      // Once per mesh: whoever asks again is told what is known.
      expect(leafCards(mesh, manifest)).toBe(cards);
      leafCards({ ...mesh }, manifest);
      expect(bytes()).toEqual(after);
      expect(after.every((w, i) => (i % 12 === 3 ? w >> 8 === before[i] >> 8 : w === before[i]))).toBe(true);
      const order = (v: number): number => after[12 * v + 3] & 255;
      const orders: number[] = [];
      for (const g of mesh.info.groups) {
        const wood = manifest.materials[g.material].role === 'wood';
        for (let i = g.indexStart; i < g.indexStart + g.indexCount; i += 3) {
          const [a, b, c] = [0, 1, 2].map((k) => order(mesh.indices[i + k]));
          expect([b, c]).toEqual([a, a]);
          if (wood) expect(a).toBe(255);
          else orders.push(a);
        }
      }
      // The share asked for is the share that goes.
      for (const share of [0.15, 0.4]) expect(orders.filter((o) => o < share * 254).length / orders.length).toBeCloseTo(share, 1);
    }
  });

  it('takes the same share of the leaf cells of a voxel level', () => {
    const { manifest, voxels } = tree();
    const level = manifest.voxels.levels[1];
    const [mean, deviation] = measureGaps(voxels, level, manifest);
    const bytes = new Uint8Array(voxels, level.byteOffset, level.count * 12);
    for (const share of [0.15, 0.4]) {
      const limit = mean + deviation * 4.91 * ((1 - share) ** 0.14 - share ** 0.14);
      let leaves = 0;
      let gone = 0;
      for (let o = 0; o < bytes.length; o += 12) {
        if (!bytes[o + 7]) continue;
        const at = (k: number): number => (manifest.voxelOriginMm[k] + (bytes[o + k] + 0.5) * level.cellMm) / manifest.heightMm;
        leaves++;
        if (gapWave(at(0), at(1), at(2)) + 0.9 * (((leaves * 0.618) % 1) - 0.5) > limit) gone++;
      }
      expect(Math.abs(gone / leaves - share)).toBeLessThan(0.08);
    }
  });

  it('opens the crown of a tall broad tree, and hardly that of a young or a narrow one', () => {
    expect(crownGapsOf('tree', 18000, 19000, 0.5)).toBeGreaterThan(0.35);
    expect(crownGapsOf('tree', 18000, 11000, 0.5)).toBeLessThan(0.08);
    expect(crownGapsOf('tree', 4000, 4200, 0.5)).toBe(0);
    expect(crownGapsOf('shrub', 3000, 3500, 0.5)).toBe(0);
  });

  it('reaches the instances, and lightens the shade on the ground', () => {
    const plant = (spread: number): Plant => ({ id: 'p', speciesId: 'x', form: 'tree', position: [0, 0], height: 18000, spread, seed: 4 }) as Plant;
    const of = (spread: number) => buildInstances([{ plant: plant(spread), z: 0 }], [], new Map([['x', [tree()]]]));
    const [broad, narrow] = [of(19000), of(11000)];
    expect(broad.data[INSTANCE_STRIDE - 1]).toBeGreaterThan(narrow.data[INSTANCE_STRIDE - 1] + 0.2);
    expect(shadePlants(broad)[0].density).toBeLessThan(shadePlants(narrow)[0].density);
  });
});

describe('planting areas in one plane', () => {
  it('lie over each other by distance alone, never by slope', () => {
    const ground = createGround({ kind: 'lawn' });
    const shader = { vertexShader: '#include <common>\n#include <project_vertex>', fragmentShader: '#include <opaque_fragment>', uniforms: {} as Record<string, { value: number }> };
    ground.material.onBeforeCompile(shader as never, null as never);
    ground.setLayer(0);
    const low = shader.uniforms.uVgPull.value;
    ground.setLayer(40);
    expect(low).toBeGreaterThan(0);
    expect(shader.uniforms.uVgPull.value).toBeGreaterThan(low);
    // 40 areas deep, a surface still counts less than a percent nearer than it is.
    expect(shader.uniforms.uVgPull.value).toBeLessThan(0.01);
    expect(ground.material.polygonOffset).toBe(false);
    expect(shader.vertexShader).toContain('pull = uVgPull * clamp(length(mvPosition.xyz)');
    ground.dispose();
  });

  it('go by the same measure as plain faces and their strips, near and far', () => {
    const measure = (src: string): string => /float pull = .*? \* (clamp\(.*\));[\s\S]*?\n}/.exec(src)![0].replace(/= .*? \* clamp/, '= n * clamp');
    const ground = createGround({ kind: 'lawn' });
    const [engine, plain] = [ground.material, overAreas].map((m) => {
      const s = { vertexShader: '#include <common>\n#include <project_vertex>', fragmentShader: '#include <opaque_fragment>', uniforms: {} };
      m.onBeforeCompile(s as never, null as never);
      return s.vertexShader;
    });
    expect(plain).toContain('pull = 0.00015 * (aOver + 2.0) * clamp');
    expect(measure(plain)).toBe(measure(engine));
    ground.dispose();
  });
});

describe('pictures of a species the app has no record of', () => {
  it('are used when there are any', () => {
    expect(packsFor({ species: { 'new-species': ['p'] } }, 'new-species', 'plant')).toEqual(['p']);
  });
});
