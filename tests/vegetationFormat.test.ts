import { describe, expect, it } from 'vitest';
import { loadPlant, parseManifest } from '../src/render/vegetation/engine/format/packLoader';
import { createSyntheticPlant } from '../src/render/vegetation/engine/synthetic/plant';
import { MESH_VERTEX_STRIDE, VOXEL_STRIDE, type PlantManifest } from '../src/render/vegetation/engine/types';

const plant = createSyntheticPlant({ heightMm: 5000, seed: 3 });
type Loose = Record<string, never> & PlantManifest;
const copy = (): Loose => structuredClone(plant.manifest) as Loose;

const files: Record<string, ArrayBuffer> = {
  'mesh0.bin': plant.meshes[0].vertices,
  'mesh1.bin': plant.meshes[1].vertices,
  'voxels.bin': plant.voxels,
  'leaf.webp': new ArrayBuffer(4),
};
const fetchBytes = async (file: string) => {
  if (!files[file]) throw new Error('404');
  return files[file];
};
const decode = async () => plant.textures[0].levels;

describe('plant manifest', () => {
  it('accepts the synthetic plant after a trip through JSON', () => {
    expect(parseManifest(JSON.parse(JSON.stringify(plant.manifest)))).toEqual(plant.manifest);
  });

  it.each<[string, (m: Loose) => void, RegExp]>([
    ['another version', (m) => Object.assign(m, { version: 9 }), /synthetic-tree: version 9 is not supported/],
    ['an unknown kind', (m) => Object.assign(m, { kind: 'rock' }), /kind "rock" is not one of/],
    ['bounds inside out', (m) => (m.boundsMm.max[2] = -1), /inside out on axis z/],
    ['a missing number', (m) => Object.assign(m, { heightMm: null }), /heightMm is null/],
    ['a texture level of the wrong size', (m) => (m.textures[0].levels[1].width = 63), /levels\[1\] is 63 x 64, expected 64 x 64/],
    ['a strip of the wrong height', (m) => (m.textures[0].height = 128), /levels add up to/],
    ['a material without its texture', (m) => (m.materials[1].texture = 4), /materials\[1\]\.texture is 4/],
    ['a group past the indices', (m) => (m.meshes[0].groups[1].indexCount += 3), /past the mesh's/],
    ['two meshes of one lod', (m) => (m.meshes[1].lod = 0), /repeats lod 0/],
    ['voxel levels out of order', (m) => void m.voxels.levels.reverse(), /does not go down/],
    ['a crooked voxel offset', (m) => (m.voxels.levels[1].byteOffset += 1), /not a multiple of 12/],
    ['a wild alpha growth', (m) => (m.mipAlpha = 3), /mipAlpha/],
    ['a negative self sun', (m) => (m.selfSun = -1), /selfSun/],
    ['a negative leaf size', (m) => (m.materials[1].leafMm = -2), /materials\[1\]\.leafMm/],
    ['a wood radius flag that is no flag', (m) => Object.assign(m, { woodRadius: 1 }), /woodRadius/],
    ['no voxels', (m) => (m.voxels.levels = []), /voxels has no levels/],
  ])('refuses %s', (_name, damage, message) => {
    const m = copy();
    damage(m);
    expect(() => parseManifest(m)).toThrow(message);
  });

  it('keeps the calibrated values, which older packs do not have', () => {
    const m = copy();
    Object.assign(m, { mipAlpha: 0.02, selfSun: 1.1, woodRadius: true });
    m.materials[1].leafMm = 35;
    expect(parseManifest(m)).toMatchObject({ mipAlpha: 0.02, selfSun: 1.1, woodRadius: true });
    expect(parseManifest(m).materials[1].leafMm).toBe(35);
    expect(parseManifest(copy()).mipAlpha).toBeUndefined();
  });

  it('refuses what is not a manifest', () => {
    expect(() => parseManifest(null)).toThrow(/not an object/);
    expect(() => parseManifest({})).toThrow(/id is missing/);
  });
});

describe('plant loading', () => {
  it('returns views on the fetched files', async () => {
    const a = await loadPlant(fetchBytes, copy(), decode);
    expect(a.meshes.map((m) => m.lod)).toEqual([0, 1]);
    expect(a.meshes[0].vertices).toBe(files['mesh0.bin']);
    expect(a.meshes[0].indices.buffer).toBe(files['mesh0.bin']);
    expect(a.meshes[0].indices.length).toBe(plant.manifest.meshes[0].indexCount);
    expect(a.voxels).toBe(files['voxels.bin']);
    expect(a.textures[0].levels.length).toBe(8);
  });

  it('names the file that is missing, short or broken', async () => {
    const gone = copy();
    gone.meshes[0].file = 'gone.bin';
    await expect(loadPlant(fetchBytes, gone, decode)).rejects.toThrow(/gone\.bin did not load \(404\)/);
    const short = copy();
    short.meshes[0].vertexCount += 1;
    await expect(loadPlant(fetchBytes, short, decode)).rejects.toThrow(/mesh0\.bin has \d+ bytes, expected/);
    const long = copy();
    long.voxels.levels[6].count += 1;
    await expect(loadPlant(fetchBytes, long, decode)).rejects.toThrow(/level 2 ends at/);
    await expect(
      loadPlant(fetchBytes, copy(), async () => {
        throw new Error('bad image');
      }),
    ).rejects.toThrow(/leaf\.webp did not decode \(bad image\)/);
  });
});

describe('synthetic plant', () => {
  it('is the same every time', () => {
    const again = createSyntheticPlant({ heightMm: 5000, seed: 3 });
    expect(again.manifest).toEqual(plant.manifest);
    expect(new Uint8Array(again.voxels)).toEqual(new Uint8Array(plant.voxels));
    expect(new Uint8Array(again.meshes[0].vertices)).toEqual(new Uint8Array(plant.meshes[0].vertices));
  });

  it('keeps the foliage in mesh 1 and has less wood', () => {
    const [full, light] = plant.manifest.meshes;
    const leaf = (m: typeof full) => m.groups.find((g) => plant.manifest.materials[g.material].role === 'leaf')!;
    expect(leaf(light).indexCount).toBe(leaf(full).indexCount);
    expect(light.indexCount).toBeLessThan(full.indexCount * 0.7);
  });

  it('writes vertices and voxels inside their ranges', () => {
    const { manifest: m } = plant;
    const v = new DataView(plant.meshes[0].vertices);
    let wood = 0;
    let card = 0;
    for (let i = 0; i < m.meshes[0].vertexCount; i++) {
      const o = i * MESH_VERTEX_STRIDE;
      const n = Math.hypot(v.getInt8(o + 12), v.getInt8(o + 13), v.getInt8(o + 14)) / 127;
      expect(Math.abs(n - 1)).toBeLessThan(0.02);
      if (v.getUint8(o + 15) === 0) wood++;
      else card++;
    }
    expect(wood).toBeGreaterThan(100);
    expect(card % 4).toBe(0);
    const b = new Uint8Array(plant.voxels);
    for (const l of m.voxels.levels) {
      expect(l.count).toBeGreaterThan(0);
      expect(l.cellMm * l.res).toBeCloseTo(m.voxels.levels[0].cellMm * 128, 3);
      for (let i = 0; i < l.count; i++) {
        const o = l.byteOffset + i * VOXEL_STRIDE;
        expect(Math.max(b[o], b[o + 1], b[o + 2])).toBeLessThan(l.res);
      }
    }
    expect(m.voxels.levels.map((l) => l.res)).toEqual([128, 64, 32, 16, 8, 4, 2]);
  });

  it('keeps the leaf coverage in every texture level that can hold it', () => {
    const share = plant.textures[0].levels.map((l) => {
      const { data } = l as { data: Uint8ClampedArray };
      let n = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] >= 128) n++;
      return n / (data.length / 4);
    });
    for (const s of share.slice(1, 5)) expect(Math.abs(s - share[0])).toBeLessThan(0.05);
  });
});
