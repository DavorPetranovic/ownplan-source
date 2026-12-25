/**
 * What a careless or damaged 3D model file may not do to a project: images
 * that fill the save, factors out of their range, corners without a position,
 * and a material of the older specular and glossiness kind drawn as metal. The
 * user is told what was made smaller or left out.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { decodeBinary, deserializeModel, emptyModel, encodeBinary, encodeImportedPart, importedContentRev, serializeModel, START_ROUGHNESS, type ImportedPartFinish } from '../src/core/index';
import { useStore } from '../src/state/store';
import { createBundle } from '../src/state/import3d/bundle';
import { importImages, IMPORT_IMAGES_MAX_BYTES } from '../src/state/import3d/importImages';
import { isPlainImage } from '../src/state/import3d/imageBytes';
import { importRemark } from '../src/state/import3d/importers';
import { geometryToPart } from '../src/state/import3d/flatten';
import { loadGlb } from '../src/state/import3d/loadGlb';
import { loadStl } from '../src/state/import3d/loadStl';
import { makeGlb } from './helpers/glb';

/** Headless: an encoded image takes `perPx` bytes a pixel, in a square of its longest side. */
const perPx = { jpeg: 1 };
const asked: [number | undefined, number | undefined][] = [];
vi.mock('../src/state/import3d/encodeTexture', () => ({
  DATA_MAP_QUALITY: 1,
  encodeTextureImage: async (image: { width: number }, max = 2048, quality?: number) => {
    asked.push([max, quality]);
    const px = Math.min(max, image.width);
    return { mime: 'image/jpeg', data: 'E'.repeat(Math.ceil((px * px * perPx.jpeg * 4) / 3)) };
  },
}));

const JPEG = [0xff, 0xd8, 0xff];
const PNG = [0x89, 0x50, 0x4e, 0x47];
/** An image file of a type: its first bytes, its size in pixels / 16, and filler. */
const file = (head: number[], px: number, length = 64): Uint8Array => {
  const b = new Uint8Array(length).fill(7);
  b.set(head);
  b[4] = px / 16;
  return b;
};

const g = globalThis as Record<string, unknown>;
const before = { self: g.self, createImageBitmap: g.createImageBitmap };
beforeAll(() => {
  g.self = globalThis;
  g.createImageBitmap = async (b: Blob) => {
    const px = new Uint8Array(await b.arrayBuffer())[4] * 16;
    return { width: px, height: px, close: () => {} };
  };
});
afterAll(() => {
  Object.assign(g, before);
});
beforeEach(() => {
  perPx.jpeg = 1;
  asked.length = 0;
});

const load = (materials: Record<string, unknown>[], images?: Uint8Array[], edit?: (corners: number[], square: number) => void) => loadGlb(makeGlb(materials, images, edit), createBundle([]));
const pbr = (o: object, rest: object = {}) => ({ pbrMetallicRoughness: o, ...rest });

describe('the images of an import', () => {
  const surface = { normalTexture: { index: 0 }, occlusionTexture: { index: 1 }, ...pbr({ metallicRoughnessTexture: { index: 1 } }) };

  it('a JPEG of numbers that fits keeps its own bytes; a colour image that does not read as plain is compressed again', async () => {
    const [normal, metal, color] = [file(JPEG, 2048), file(JPEG, 1024), file(JPEG, 512)];
    const { parts, textures, smallerImages } = await load([{ ...surface, ...pbr({ baseColorTexture: { index: 2 }, metallicRoughnessTexture: { index: 1 } }) }], [normal, metal, color]);
    const maps = parts[0].finish!.maps!;
    expect(decodeBinary(textures[maps.normal!].data)).toEqual(normal);
    expect(decodeBinary(textures[maps.metalRough!].data)).toEqual(metal);
    expect(maps.occlusion).toBe(maps.metalRough);
    expect(asked).toEqual([[2048, undefined]]);
    expect(textures).toHaveLength(3);
    expect(smallerImages).toBeUndefined();
  });

  it('metal, roughness and occlusion are kept at half the size of a normal map, and the user is told', async () => {
    const { smallerImages } = await load([surface], [file(JPEG, 2048), file(JPEG, 2048)]);
    expect(asked).toEqual([[1024, 1]]);
    expect(smallerImages).toBe(1);
    expect(importRemark({ name: 'Chair', smallerImages })).toBe('Chair: 1 image made smaller to keep the project light enough to save.');
  });

  it('a PNG of numbers stays as it is unless a JPEG of it is smaller', async () => {
    const png = file(PNG, 16, 300);
    expect((await load([surface], [png, file(JPEG, 16)])).textures[0]).toMatchObject({ mime: 'image/jpeg' });
    perPx.jpeg = 3;
    const { textures } = await load([surface], [png, file(JPEG, 16)]);
    expect(textures[0]).toEqual({ mime: 'image/png', data: encodeBinary(png) });
  });

  it('many large images are halved, the largest first, until one model fits', async () => {
    const texture = (px: number) => Object.assign(new THREE.Texture({ width: px, height: px } as unknown as HTMLImageElement), { wrapS: THREE.ClampToEdgeWrapping });
    const images = importImages();
    const at: number[] = [];
    for (const px of [2048, 2048, 2048, 2048, 512]) at.push(await images.add(texture(px), 'normal'));
    const { textures, smaller } = await images.take(at);
    const size = textures.reduce((n, t) => n + (t.data.length * 3) / 4, 0);
    expect(size).toBeLessThanOrEqual(IMPORT_IMAGES_MAX_BYTES);
    expect(size).toBeGreaterThan(IMPORT_IMAGES_MAX_BYTES / 2);
    expect(smaller).toBe(3);
    expect(textures.every((t) => t.wrap === 'clamp')).toBe(true);
    // Nothing left to halve: it stops, and says what is left.
    const least = await images.take(at, 10);
    expect(least.smaller).toBe(5);
    expect(least.tooManyBytes).toBeGreaterThanOrEqual(5 * 128 * 128);
  });

  it('many small images are halved too, and the user is told when they stay too heavy', async () => {
    const images = importImages();
    const at: number[] = [];
    for (let i = 0; i < 400; i++) at.push(await images.add(new THREE.Texture({ width: 256, height: 256 } as unknown as HTMLImageElement), 'normal'));
    const fits = await images.take(at);
    expect(fits.smaller).toBeGreaterThan(0);
    expect(fits.tooManyBytes).toBeUndefined();
    const { tooManyBytes } = await images.take(at, 2_000_000);
    expect(tooManyBytes).toBeGreaterThan(6_000_000);
    expect(importRemark({ name: 'Chair', heavyImages: tooManyBytes })).toBe('Chair: its images still take 7 MB, and the project may be too large to save.');
  });

  it('one image held twice by the file is stored once', async () => {
    const { parts, textures } = await load([{ ...pbr({}), normalTexture: { index: 0 } }, { ...pbr({ roughnessFactor: 0.5 }), normalTexture: { index: 1 } }], [file(JPEG, 16), file(JPEG, 16)]);
    expect(textures).toHaveLength(1);
    expect(parts.map((p) => p.finish?.maps?.normal)).toEqual([0, 0]);
  });

  /** The codes of a text. */
  const codes = (t: string): number[] => [...t].map((c) => c.charCodeAt(0));
  /** A PNG of these parts; only their names and lengths matter here. */
  const png = (...types: string[]): Uint8Array => new Uint8Array([...PNG, 13, 10, 26, 10, ...types.flatMap((t) => [0, 0, 0, 4, ...codes(t), 0, 0, 1, 1, 0, 0, 0, 0])]);
  /** A JPEG with one part of this marker and text before its picture. */
  const jpeg = (marker: number, text: string): Uint8Array => new Uint8Array([0xff, 0xd8, 0xff, marker, 0, text.length + 2, ...codes(text), 0xff, 0xda, 0, 2]);

  it('only a file that shows exactly its pixels counts as plain', () => {
    expect([png('IHDR', 'IDAT'), png('IHDR', 'sRGB', 'IDAT'), jpeg(0xe0, 'JFIF....')].map(isPlainImage)).toEqual([true, true, true]);
    expect([png('IHDR', 'gAMA', 'IDAT'), png('IHDR', 'iCCP', 'IDAT'), jpeg(0xe2, 'ICC_PROFILE..'), jpeg(0xe1, 'Exif....')].map(isPlainImage)).toEqual([false, false, false, false]);
    // Cut off, broken, or of another kind.
    expect([png('IHDR'), new Uint8Array(JPEG), file(JPEG, 16), new Uint8Array(8)].map(isPlainImage)).toEqual([false, false, false, false]);
  });

  it('a plain colour image keeps its bytes when they are the smaller ones, a tagged one never', async () => {
    const own = g.createImageBitmap;
    g.createImageBitmap = async () => ({ width: 64, height: 64, close: () => {} });
    try {
      const image = async (bytes: Uint8Array) => (await load([pbr({ baseColorTexture: { index: 0 } })], [bytes])).textures[0];
      const plain = jpeg(0xe0, 'JFIF....');
      expect(decodeBinary((await image(plain)).data)).toEqual(plain);
      expect((await image(jpeg(0xe2, 'ICC_PROFILE..'))).data).toMatch(/^E+$/);
      perPx.jpeg = 0.001;
      expect((await image(plain)).data).toMatch(/^E+$/);
    } finally {
      g.createImageBitmap = own;
    }
  });

  it('the images no part uses take nothing', async () => {
    const images = importImages();
    const t = new THREE.Texture({ width: 16, height: 16 } as unknown as HTMLImageElement);
    await images.add(t, 'normal');
    expect(await images.add(t, 'normal')).toBe(0);
    expect(await images.take([])).toEqual({ textures: [], smaller: 0 });
  });
});

/** The JSON of a file may say 1e999, which reads as Infinity; JSON.stringify cannot write it. */
const loadText = async (materials: Record<string, unknown>[], swap: [string, string][]) => {
  const write = JSON.stringify;
  const spy = vi.spyOn(JSON, 'stringify').mockImplementation(((v: unknown) => swap.reduce((s, [a, b]) => s.split(a).join(b), write(v))) as typeof JSON.stringify);
  const glb = makeGlb(materials);
  spy.mockRestore();
  return loadGlb(glb, createBundle([]));
};

describe('the factors of a file', () => {
  it('are brought into their range, and take the default of the format when they do not read', async () => {
    const coat = { KHR_materials_clearcoat: { clearcoatFactor: 4, clearcoatRoughnessFactor: -1 } };
    const lamp = { emissiveFactor: [1, 1, 1], extensions: { KHR_materials_emissive_strength: { emissiveStrength: 'HUGE' } } };
    const { parts } = await loadText(
      [pbr({ metallicFactor: 'HUGE', roughnessFactor: -3 }), pbr({ metallicFactor: 'abc', roughnessFactor: 7 }, { extensions: coat }), pbr({ metallicFactor: 0, roughnessFactor: 0.5 }, lamp)],
      [['"HUGE"', '1e999']],
    );
    expect(parts.map((p) => p.finish)).toEqual([
      { metalness: 1, roughness: 0, unset: ['metalness'] },
      { metalness: 1, roughness: 1, unset: ['metalness'], clearCoat: 1, clearCoatRoughness: 0 },
      { metalness: 0, roughness: 0.5, emissive: '#ffffff' },
    ]);
  });

  it('glass stays glass, and a save gives back what was imported', async () => {
    const { parts } = await load([
      pbr({ metallicFactor: 0, roughnessFactor: 0, baseColorFactor: [0.2, 0.7, 0.4, 1] }, { extensions: { KHR_materials_transmission: { transmissionFactor: 40 } } }),
      pbr({ metallicFactor: 0, roughnessFactor: 0, baseColorFactor: [1, 1, 1, 'x'] }, { alphaMode: 'BLEND' }),
    ]);
    expect(parts.map((p) => [p.opacity, p.finish!.glassTint])).toEqual([[0.1, 1], [undefined, undefined]]);
    const m = emptyModel();
    const stored = parts.map(encodeImportedPart);
    m.importedModelDefs.d = { id: 'd', fileName: 'x.glb', format: 'glb', parts: stored, rev: importedContentRev(stored) };
    m.importedModels.i = { id: 'i', name: 'x', defId: 'd', position: [0, 0], rotation: 0 };
    expect(deserializeModel(serializeModel(m)).importedModelDefs.d.parts).toEqual(stored);
  });
});

describe('what else a file may hold that does not read', () => {
  it('a base colour takes full for the channel, a name that is no text is none', async () => {
    const { parts } = await load([{ ...pbr({ baseColorFactor: ['x', 0, 0, 1] }), name: 17 }, { ...pbr({ baseColorFactor: [null, 1, 0, 1] }), name: 'Paint' }]);
    expect(parts.map((p) => [p.color, p.material])).toEqual([['#ff0000', undefined], ['#ffff00', 'Paint']]);
  });

  it('an image coordinate counts as 0', () => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0], 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute([NaN, 0.5, Infinity, 1, 0.25, -Infinity], 2));
    expect([...geometryToPart(geometry, { unitScale: 1, yUpToZUp: false }).uvs!]).toEqual([0, 0.5, 0, 1, 0.25, 0]);
  });

  it('a texture the file does not hold leaves the plain colour', async () => {
    const gone = { index: 99 };
    const { parts, textures } = await load(
      [
        pbr({ baseColorTexture: gone, baseColorFactor: [0, 1, 0, 1] }),
        { extensions: { KHR_materials_pbrSpecularGlossiness: { diffuseTexture: gone, diffuseFactor: [0, 0, 1, 1] } } },
      ],
      [file(JPEG, 16)],
    );
    expect(textures).toEqual([]);
    expect(parts.map((p) => p.color)).toEqual(['#00ff00', '#0000ff']);
  });
});

/** The GLB of one material with a base image and a normal map, its JSON changed by `edit`. */
const edited = (edit: (json: any) => void) => {
  const glb = makeGlb([{ ...pbr({ baseColorTexture: { index: 0 } }), normalTexture: { index: 1 } }], [file(JPEG, 16), file(JPEG, 32)]);
  const size = new DataView(glb).getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, size)));
  edit(json);
  const text = new TextEncoder().encode(JSON.stringify(json));
  const padded = new Uint8Array(Math.ceil(text.length / 4) * 4).fill(0x20);
  padded.set(text);
  const out = new Uint8Array(glb.byteLength - size + padded.length);
  out.set(new Uint8Array(glb, 0, 20));
  out.set(padded, 20);
  out.set(new Uint8Array(glb, 20 + size), 20 + padded.length);
  const head = new DataView(out.buffer);
  head.setUint32(8, out.length, true);
  head.setUint32(12, padded.length, true);
  return loadGlb(out.buffer, createBundle([]));
};

describe('an image that cannot be loaded', () => {
  const second = (texture: unknown) => (j: any) => (j.textures[1] = texture);
  const faults: [string, (j: any) => void][] = [
    ['an image with neither a place nor bytes', (j) => (j.images[1] = { mimeType: 'image/png' })],
    ['bytes the file does not hold', (j) => (j.images[1].bufferView = 99)],
    ['no image under the number', (j) => (j.images[1] = null)],
    ['no texture under the number', second(null)],
    ['a texture that names no image', second({})],
    ['a slot without a number', (j) => (j.materials[0].normalTexture = {})],
    ['a WebP image that is named by nothing', second({ extensions: { EXT_texture_webp: {} } })],
    ['a WebP image the file does not hold', second({ extensions: { EXT_texture_webp: { source: 9 } } })],
  ];
  it.each(faults)('%s: the model comes in without it, and the user is told', async (_, edit) => {
    const { parts, textures, unreadImages, ktx2Images } = await edited(edit);
    expect(parts[0].texture).toBe(0);
    expect(parts[0].finish!.maps).toBeUndefined();
    expect([textures.length, unreadImages, ktx2Images]).toEqual([1, 1, undefined]);
    expect(importRemark({ name: 'Chair', unreadImages })).toBe('Chair: 1 image that could not be read left out.');
  });

  it('an image in the KTX2 format alone is left out, whether or not the file calls the format required', async () => {
    for (const required of [false, true]) {
      const { parts, unreadImages, ktx2Images } = await edited((j) => {
        second({ extensions: { KHR_texture_basisu: { source: 1 } } })(j);
        j.extensionsUsed = ['KHR_texture_basisu'];
        if (required) j.extensionsRequired = ['KHR_texture_basisu'];
      });
      expect(parts[0].finish!.maps).toBeUndefined();
      expect([unreadImages, ktx2Images]).toEqual([undefined, 1]);
      expect(importRemark({ name: 'Chair', ktx2Images })).toBe('Chair: 1 image in the KTX2 format left out, which is not supported.');
    }
  });

  it('the plain image beside one that does not load is drawn', async () => {
    for (const extensions of [{ EXT_texture_webp: {} }, { EXT_texture_webp: { source: 9 } }, { KHR_texture_basisu: { source: 0 } }]) {
      const { parts, textures, unreadImages, ktx2Images } = await edited((j) => {
        second({ source: 1, extensions })(j);
        j.extensionsRequired = Object.keys(extensions);
      });
      expect(parts[0].finish!.maps).toEqual({ normal: expect.any(Number) });
      expect([textures.length, unreadImages, ktx2Images]).toEqual([2, undefined, undefined]);
    }
  });

  it('one image left out of several slots counts once; one the import never keeps does not count', async () => {
    const gone = { index: 9 };
    const { unreadImages } = await edited((j) => {
      j.materials[0] = { pbrMetallicRoughness: { metallicRoughnessTexture: gone }, occlusionTexture: gone, extensions: { KHR_materials_clearcoat: { clearcoatFactor: 1, clearcoatTexture: { index: 8 } } } };
      j.extensionsUsed = ['KHR_materials_clearcoat'];
    });
    expect(unreadImages).toBe(1);
  });

  it('a slot that is empty names no image: nothing is missing', async () => {
    const loaded = await edited((j) => Object.assign(j.materials[0], { normalTexture: null, occlusionTexture: null, emissiveFactor: null, emissiveTexture: null }));
    expect(loaded.parts[0].texture).toBe(0);
    expect(loaded).not.toHaveProperty('unreadImages');
  });

  it('a material the file does not hold counts as none', async () => {
    for (const edit of [(j: any) => (j.materials[0] = null), (j: any) => (j.meshes[0].primitives[0].material = 8)]) {
      const { parts } = await edited(edit);
      expect([parts.length, parts[0].color]).toEqual([1, undefined]);
    }
  });

  it('an image of another format that never arrived counts too', async () => {
    const images = importImages();
    const t = new THREE.Texture({ width: 0, height: 0 } as unknown as HTMLImageElement);
    await images.add(t, 'color');
    await images.add(t, 'normal');
    expect(images.unread()).toBe(1);
  });
});

describe('corners without a position', () => {
  it('their triangles are left out and counted; the sound corner at the origin is not joined to them', async () => {
    const { parts, droppedTriangles } = await load([pbr({})], [], (c) => (c[6 + 3] = NaN));
    expect(droppedTriangles).toBe(1);
    expect(parts[0].mesh.indices).toHaveLength(3);
    expect([...parts[0].mesh.positions].every(Number.isFinite)).toBe(true);
    expect(importRemark({ name: 'Chair', droppedTriangles })).toBe('Chair: 1 triangle without a readable position left out.');
  });

  it('a corner too far away for the saved number counts as none', async () => {
    const { parts, droppedTriangles } = await load([pbr({}), pbr({})], [], (c, i) => i === 1 && (c[0] = 1e37));
    expect(droppedTriangles).toBe(2);
    expect(parts).toHaveLength(1);
  });

  it('a file with none left is refused in words', async () => {
    await expect(load([pbr({})], [], (c) => c.fill(Infinity))).rejects.toThrow('No triangle in the file has a readable position.');
  });

  it('an STL too: the triangle goes, the others stay', async () => {
    const stl = (...xs: number[]): ArrayBuffer => {
      const v = new DataView(new ArrayBuffer(84 + 50 * xs.length));
      v.setUint32(80, xs.length, true);
      xs.forEach((x, i) => [0, 0, 1, x, 0, 0, 1, 0, 0, 0, 1, 0].forEach((n, k) => v.setFloat32(84 + 50 * i + 4 * k, n, true)));
      return v.buffer as ArrayBuffer;
    };
    const { parts, droppedTriangles } = await loadStl(stl(0, NaN), createBundle([]));
    expect([parts[0].mesh.indices.length, droppedTriangles]).toEqual([3, 1]);
    await expect(loadStl(stl(NaN), createBundle([]))).rejects.toThrow('No triangle in the file has a readable position.');
  });

  it('a sound file says nothing', async () => {
    const loaded = await load([pbr({})]);
    expect(loaded).not.toHaveProperty('droppedTriangles');
    expect(importRemark({ name: 'Chair' })).toBeNull();
  });

  it('the import tells the user', async () => {
    const id = await useStore.getState().importModelFromFiles([new File([makeGlb([pbr({})], [], (c) => (c[0] = NaN))], 'Chair.glb')]);
    // Both triangles of the square touch its first corner.
    expect(id).toBeNull();
    expect(useStore.getState().notice).toBe('No triangle in the file has a readable position.');
    expect(await useStore.getState().importModelFromFiles([new File([makeGlb([pbr({})], [], (c) => (c[9] = NaN))], 'Chair.glb')])).not.toBeNull();
    expect(useStore.getState().notice).toBe('Chair: 1 triangle without a readable position left out.');
  });
});

describe('a material of specular and glossiness alone', () => {
  const gloss = (o: object) => ({ extensions: { KHR_materials_pbrSpecularGlossiness: o } });
  const finishOf = async (material: Record<string, unknown>, images?: Uint8Array[]): Promise<[string | undefined, ImportedPartFinish]> => {
    const { parts } = await load([material], images);
    return [parts[0].color, parts[0].finish!];
  };

  it('keeps its colour and is no metal; its roughness is what gloss leaves', async () => {
    expect(await finishOf(gloss({ diffuseFactor: [0, 1, 0, 1], glossinessFactor: 0.3 }))).toEqual(['#00ff00', { metalness: 0, roughness: 0.7 }]);
    expect(await finishOf(gloss({ diffuseFactor: [0, 1, 0, 1], specularFactor: [1, 1, 1], glossinessFactor: 2 }))).toEqual(['#00ff00', { metalness: 0, roughness: 0 }]);
  });

  it('black under a bright reflection is a metal of that colour', async () => {
    expect(await finishOf(gloss({ diffuseFactor: [0, 0, 0, 1], specularFactor: [1, 1, 0], glossinessFactor: 0.9 }))).toEqual(['#ffff00', { metalness: 1, roughness: 0.1 }]);
    expect((await finishOf(gloss({ diffuseFactor: [0, 0, 0, 1], specularFactor: [0.04, 0.04, 0.04] })))[1].metalness).toBe(0);
  });

  it('brings its image; one that holds the gloss leaves the roughness open', async () => {
    const { parts, textures } = await load([gloss({ diffuseTexture: { index: 0 }, specularGlossinessTexture: { index: 1 } })], [file(JPEG, 16), file(PNG, 16)]);
    expect(parts[0].texture).toBe(0);
    expect(textures).toHaveLength(1);
    expect(parts[0].finish).toEqual({ metalness: 0, roughness: START_ROUGHNESS, unset: ['roughness'] });
  });

  it('beside an empty metal and roughness description it still counts', async () => {
    const green = gloss({ diffuseFactor: [0, 1, 0, 1], glossinessFactor: 0.3 });
    expect(await finishOf({ ...green, pbrMetallicRoughness: {} })).toEqual(await finishOf(green));
  });

  it('beside a metal and roughness description it says nothing', async () => {
    const both = { ...pbr({ metallicFactor: 0.5, roughnessFactor: 0.25 }), ...gloss({ diffuseFactor: [0, 1, 0, 1], glossinessFactor: 0.3 }) };
    expect(await finishOf(both)).toEqual(['#ffffff', { metalness: 0.5, roughness: 0.25 }]);
  });
});
