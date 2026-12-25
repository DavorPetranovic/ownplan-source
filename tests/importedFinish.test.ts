/**
 * The finish of imported glTF parts (v125): what a GLB built here keeps of its
 * materials (names, metalness, roughness, clear coat, transmission as glass,
 * emission, image tint and the surface images), how it travels through the def,
 * its rev, a save, a mirrored placement and the simplified level, and how it
 * draws. Other formats keep none.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  clothFromNames,
  deserializeModel,
  emptyModel,
  encodeImportedPart,
  encodeMesh,
  importedContentRev,
  importedOrientedParts,
  importedPartColor,
  seeThroughMaterials,
  serializeModel,
  type EmbeddedTexture,
  type ImportedModelPart,
  type ImportedPartFinish,
  type MeshData,
} from '../src/core/index';
import { makeGlb } from './helpers/glb';
import { createBundle } from '../src/state/import3d/bundle';
import { loadGlb } from '../src/state/import3d/loadGlb';
import { flattenTexturedScene, GLASS_OPACITY } from '../src/state/import3d/flatten';
import { ImportedLodStore } from '../src/render/scene3d/importedLod';
import { partFinish, partFinishKey, partMaps } from '../src/render/scene3d/importedFinish';
import { drawMaps } from '../src/render/scene3d/materialMapSet';
import { drawnRoughness, finishReflectivity, isCloth } from '../src/render/scene3d/realGloss';
import { buildLodClasses, lodLook, type Placement } from '../src/render/scene3d/ImportedModels3D';

/** Headless: an "image" is the bytes of its blob, encoded as their text and the quality asked for. */
vi.mock('../src/state/import3d/encodeTexture', () => ({
  DATA_MAP_QUALITY: 1,
  encodeTextureImage: async (image: { tag: string }, _max?: number, quality?: number) => ({ mime: 'image/jpeg', data: `${image.tag}@${quality ?? 'colour'}` }),
}));
const g = globalThis as Record<string, unknown>;
const before = { self: g.self, createImageBitmap: g.createImageBitmap };
beforeAll(() => {
  g.self = globalThis;
  g.createImageBitmap = async (b: Blob) => ({ width: 4, height: 4, tag: (await b.text()).trim(), close: () => {} });
});
afterAll(() => {
  Object.assign(g, before);
});

const load = (materials: Record<string, unknown>[], images?: string[]) => loadGlb(makeGlb(materials, images), createBundle([]));

const PAINT = {
  name: 'paint',
  pbrMetallicRoughness: { baseColorFactor: [0.1, 0.1, 0.15, 1], metallicFactor: 0.75, roughnessFactor: 0.34 },
  extensions: { KHR_materials_clearcoat: { clearcoatFactor: 1, clearcoatRoughnessFactor: 0.03 } },
};
const CHROME = { name: 'chrome', pbrMetallicRoughness: { baseColorFactor: [0.6, 0.6, 0.6, 1], metallicFactor: 1, roughnessFactor: 0.07 } };

describe('a GLB keeps its finish', () => {
  it('numbers, clear coat and names; equal colours with another finish stay apart', async () => {
    const dull = { ...CHROME, name: 'dull', pbrMetallicRoughness: { ...CHROME.pbrMetallicRoughness, roughnessFactor: 0.8 } };
    const { parts } = await load([PAINT, CHROME, dull, CHROME]);
    expect(parts.map((p) => [p.material, p.finish])).toEqual([
      ['paint', { metalness: 0.75, roughness: 0.34, clearCoat: 1, clearCoatRoughness: 0.03 }],
      ['chrome', { metalness: 1, roughness: 0.07 }],
      ['dull', { metalness: 1, roughness: 0.8 }],
    ]);
    expect(parts[1].mesh.indices).toHaveLength(12); // both chrome squares
    expect(parts[1].color).toBe(parts[2].color);
  });

  it('transmission is glass that tints; clear white glass has no tint to show', async () => {
    const glass = (color: number[], transmissionFactor: number) => ({
      name: 'g',
      pbrMetallicRoughness: { baseColorFactor: color, metallicFactor: 0, roughnessFactor: 0 },
      extensions: { KHR_materials_transmission: { transmissionFactor } },
    });
    const { parts } = await load([glass([0.2, 0.7, 0.4, 1], 1), glass([1, 1, 1, 1], 1), glass([1, 1, 1, 1], 0.5)]);
    expect(parts.map((p) => [p.opacity, p.finish!.glassTint])).toEqual([
      [GLASS_OPACITY, 1],
      [GLASS_OPACITY, undefined],
      [0.55, undefined],
    ]);
  });

  it('keeps which numbers the file leaves open, and that a sheen is cloth', async () => {
    const pane = (pbr: object, extensions?: object) => ({ name: JSON.stringify(pbr), alphaMode: 'BLEND', pbrMetallicRoughness: { baseColorFactor: [0.3, 0.5, 0.6, 0.2], ...pbr }, ...(extensions ? { extensions } : {}) });
    const clear = { name: 'clear', extensions: { KHR_materials_transmission: { transmissionFactor: 1 } } };
    const { parts } = await load([
      pane({}),
      pane({ metallicFactor: 0 }),
      pane({ metallicFactor: 0, roughnessFactor: 1 }),
      clear,
      pane({ metallicFactor: 0 }, { KHR_materials_sheen: { sheenColorFactor: [0.5, 0.5, 0.5], sheenRoughnessFactor: 0.4 } }),
    ]);
    expect(parts.map((p) => p.finish!.unset)).toEqual([['metalness', 'roughness'], ['roughness'], undefined, ['metalness', 'roughness'], ['roughness']]);
    const drawn = parts.map((p) => ({ ...partFinish(p, { metalness: 0.05, roughness: 0.85 }), opacity: p.opacity! }));
    // Plain glass where the file leaves its roughness open, frosted where it states one. Only the sheen is cloth.
    expect(drawn.map((f) => f.metalness)).toEqual([0, 0, 0, 0, 0]);
    expect(drawn.map((f) => finishReflectivity(f) > 0.03)).toEqual([true, true, false, true, false]);
    expect(drawn.map((f) => isCloth(f))).toEqual([false, false, false, false, true]);
  });

  it('images by their use: numbers at full quality, one image for two uses stored once', async () => {
    const tiled = {
      name: 'tile',
      pbrMetallicRoughness: { baseColorTexture: { index: 0 }, baseColorFactor: [0.5, 1, 1, 1], metallicFactor: 1, roughnessFactor: 1, metallicRoughnessTexture: { index: 1 } },
      normalTexture: { index: 2, scale: 0.5 },
      occlusionTexture: { index: 1 },
    };
    const bump = { name: 'bump', pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.5 }, normalTexture: { index: 2 } };
    const lamp = { name: 'lamp', emissiveFactor: [1, 1, 1], emissiveTexture: { index: 3 }, extensions: { KHR_materials_emissive_strength: { emissiveStrength: 3 } } };
    const { parts, textures } = await load([tiled, bump, lamp], ['base', 'orm', 'normal', 'light']);
    const at = (i?: number) => (i === undefined ? undefined : textures[i].data);
    const [a, b, c] = parts;
    expect(at(a.texture)).toBe('base@colour');
    expect(a.tint).toBe('#bcffff');
    expect([at(a.finish!.maps!.metalRough), at(a.finish!.maps!.normal), a.finish!.maps!.occlusion]).toEqual(['orm@1', 'normal@1', a.finish!.maps!.metalRough]);
    expect(a.finish!.normalScale).toBe(0.5);
    // No colour image, yet its face coordinates stay for the normal map.
    expect([b.texture, b.uvs?.length, at(b.finish!.maps!.normal)]).toEqual([undefined, 8, 'normal@1']);
    expect([c.finish!.emissive, c.finish!.emissiveStrength, at(c.finish!.maps!.emissive)]).toEqual(['#ffffff', 3, 'light@colour']);
    expect(textures).toHaveLength(4);
  });

  it('a primitive without a material, and the materials of other formats, keep the placement finish', async () => {
    const root = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshPhongMaterial({ name: 'steel', color: 0x888888, shininess: 90 }));
    const { parts } = await flattenTexturedScene(root, { unitScale: 1, yUpToZUp: false }, 1e-4);
    expect(parts[0]).not.toHaveProperty('finish');
    expect(parts[0]).not.toHaveProperty('material');
  });
});

const quad: MeshData = { positions: new Float32Array([0, 0, 0, 1000, 0, 0, 1000, 1000, 0, 0, 1000, 0]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) };
const FINISH: ImportedPartFinish = { metalness: 1, roughness: 0.3, clearCoat: 0.5, clearCoatRoughness: 0, maps: { normal: 1, metalRough: 0 } };

describe('the finish travels with the part', () => {
  it('joins the rev only when set', () => {
    const plain: ImportedModelPart = { mesh: encodeMesh(quad), color: '#112233' };
    expect(importedContentRev([plain])).toBe('rgzf62'); // the rev the code before v125 gave this part
    const withFinish = encodeImportedPart({ mesh: quad, uvs: null, color: '#112233', material: 'm', finish: FINISH });
    expect(withFinish).toMatchObject({ material: 'm', finish: FINISH });
    expect(importedContentRev([withFinish])).not.toBe(importedContentRev([plain]));
  });

  it('through a save, a mirrored placement and the simplified level', async () => {
    const m = emptyModel();
    const parts = [encodeImportedPart({ mesh: quad, uvs: null, material: 'm', tint: '#ffeedd', finish: FINISH })];
    m.importedModelDefs.d = { id: 'd', fileName: 'x.glb', format: 'glb', parts, textures: ['a', 'b'].map((data) => ({ mime: 'image/png', data })), rev: importedContentRev(parts) };
    m.importedModels.i = { id: 'i', name: 'x', defId: 'd', position: [0, 0], rotation: 0, mirrored: true };
    const back = deserializeModel(serializeModel(m));
    const oriented = importedOrientedParts(back, back.importedModels.i);
    expect(oriented[0]).toMatchObject({ material: 'm', tint: '#ffeedd', finish: FINISH });
    const lod = new ImportedLodStore();
    lod.simplified(oriented);
    await lod.idle();
    expect(lod.simplified(oriented)![0]).toMatchObject({ material: 'm', tint: '#ffeedd', finish: FINISH });
  });
});

describe('the finish drawn', () => {
  const placement = { metalness: 0.05, roughness: 0.85 };
  it('the file wins over the placement material, which every other part takes', () => {
    expect(partFinish({}, placement)).toEqual(placement);
    const f = partFinish({ finish: { ...FINISH, emissive: '#ffcc88' } }, placement);
    expect(f).toMatchObject({ metalness: 1, roughness: 0.3, surface: { clearCoat: 0.5, clearCoatRoughness: 0 }, emissive: { color: '#ffcc88', intensity: 1 } });
    expect(partFinishKey(f)).not.toBe(partFinishKey(partFinish({ finish: FINISH }, placement)));
  });

  it('a see-through part of v125 at both defaults is plain glass; opaque, or with an image of them, it keeps them', () => {
    const finish: ImportedPartFinish = { metalness: 1, roughness: 1 };
    const numbers = (part: Parameters<typeof partFinish>[0]) => {
      const f = partFinish(part, placement);
      return [f.metalness, f.roughness];
    };
    expect(numbers({ finish, opacity: 0.2 })).toEqual([0, 0.9]);
    expect(numbers({ finish })).toEqual([1, 1]);
    expect(numbers({ finish: { ...finish, maps: { metalRough: 0 } }, opacity: 0.2 })).toEqual([1, 1]);
    expect(numbers({ finish: { metalness: 1, roughness: 0.3 }, opacity: 0.2 })).toEqual([1, 0.3]);
  });

  it('a roughness the file states is frosted, at the number of a new material too', () => {
    const frosted = (roughness: number, unset?: ImportedPartFinish['unset']) => {
      const f = partFinish({ finish: { metalness: 0, roughness, ...(unset ? { unset } : {}) }, opacity: 0.3 }, placement);
      return drawnRoughness({ ...f, opacity: 0.3 });
    };
    expect([0.7, 0.85, 0.9, 1].map((r) => frosted(r))).toEqual([0.7, 0.85, 0.9, 1]);
    expect(frosted(1, ['roughness'])).toBe(0.04);
  });

  it('the placement says which see-through material of the file is cloth', () => {
    const glass = { metalness: 0, roughness: 0.9 };
    const cloth = { Sheer: true, Net: false };
    const of = (part: Parameters<typeof partFinish>[0], over = {}) => isCloth({ opacity: part.opacity, ...partFinish(part, { ...placement, cloth, ...over }) });
    expect(of({ material: 'Sheer', opacity: 0.6, finish: glass })).toBe(true);
    expect(of({ material: 'Sheer', opacity: 0.6, finish: glass }, { cloth: undefined })).toBe(false);
    // Glass chosen over the sheen of the file; a part without a finish; an opaque one.
    expect(of({ material: 'Net', opacity: 0.6, finish: { ...glass, cloth: true } })).toBe(false);
    expect(of({ material: 'Sheer', opacity: 0.6 })).toBe(true);
    expect(of({ material: 'Sheer', finish: glass })).toBe(false);
    // No name: its colour stands in, and a name like a built-in one is only a name.
    expect(of({ color: '#aabbcc', opacity: 0.6 }, { cloth: { '#aabbcc': true } })).toBe(true);
    expect(of({ material: 'constructor', opacity: 0.6 })).toBe(false);
    const a = partFinish({ material: 'Sheer', opacity: 0.6, finish: glass }, { ...placement, cloth });
    expect(partFinishKey(a)).not.toBe(partFinishKey(partFinish({ material: 'Sheer', opacity: 0.6, finish: glass }, placement)));
  });

  it('an import notes the cloth its names say, in any format; every other see-through material is listed once', async () => {
    const part = (material: string | undefined, opacity?: number, color = '#ffffff') => ({ material, color, ...(opacity ? { opacity } : {}) });
    const parts = [part('Sheer_Curtain', 0.6), part('Sheer_Curtain', 0.6, '#eeeeee'), part('Curtain wall glass', 0.3), part('Curtain'), part(undefined, 0.5, '#aabbcc')];
    expect(seeThroughMaterials(parts).map((m) => [m.key, m.named])).toEqual([['Sheer_Curtain', true], ['Curtain wall glass', true], ['#aabbcc', false]]);
    expect(clothFromNames(parts)).toEqual({ Sheer_Curtain: true });
    expect(clothFromNames([part('Glass', 0.3)])).toBeUndefined();
    const root = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshPhongMaterial({ name: 'Sheer', color: 0x888888, transparent: true, opacity: 0.5 }));
    const flat = await flattenTexturedScene(root, { unitScale: 1, yUpToZUp: false }, 1e-4);
    expect(flat.parts[0]).toMatchObject({ material: 'Sheer', opacity: 0.5 });
    expect(flat.parts[0]).not.toHaveProperty('finish');
  });

  it('a simplified level draws each finish as its own class', async () => {
    const part = (finish?: ImportedPartFinish) => ({ mesh: quad, uvs: null, color: '#777777', ...(finish ? { finish } : {}) });
    const parts = [part({ metalness: 1, roughness: 0.1, clearCoat: 1 }), part({ metalness: 0, roughness: 0.9, emissive: '#ff0000' }), part()];
    const lod = new ImportedLodStore();
    lod.simplified(parts);
    await lod.idle();
    const p: Placement = { id: 'a', parts, tris: 6, color: '#777777', ...placement, position: [0, 0, 0], rotation: [0, 0, 0] };
    const classes = buildLodClasses([p], new Map([['a', 'simplified']]), lod, () => undefined, 30);
    const looks = classes.map((c) => lodLook(c, false, 'by-material', true)!);
    expect(looks.map((l) => [l.metalness, l.roughness, l.surface?.clearCoat, l.emissive?.color])).toEqual([
      [1, 0.1, 1, undefined],
      [0, 0.9, undefined, '#ff0000'],
      [0.05, 0.85, undefined, undefined],
    ]);
    // Tinted glass far away colours what is behind it, as it does close up; cloth and plain styles do not.
    const pane = { ...classes[0], color: '#336699', opacity: 0.2, roughness: 0.05, metalness: 0, surface: { key: 't', tint: 1 } };
    const tintOf = (c: typeof pane, style: 'by-material' | 'white' = 'by-material') => lodLook(c, false, style, true)!.tint?.getHexString();
    expect([tintOf(pane), tintOf({ ...pane, surface: { key: 'u', tint: 0 } }), tintOf({ ...pane, opacity: 1 }), tintOf(pane, 'white')]).toEqual(['336699', undefined, undefined, undefined]);
    const white = lodLook(classes[0], false, 'white', true)!;
    expect([white.surface, white.emissive, white.maps]).toEqual([undefined, undefined, undefined]);
  });

  it('the image is tinted by the file colour only', () => {
    expect(importedPartColor({ tint: '#ffeedd' }, true, '#123456')).toBe('#ffeedd');
    expect(importedPartColor({}, true, '#123456')).toBe('#ffffff');
  });

  it('its images are one set, numbers without the sRGB curve, the same set while the images stay', () => {
    const textures: EmbeddedTexture[] = [0, 1].map((i) => ({ mime: 'image/png', data: `${i}` }));
    const made = new Map(textures.map((t) => [t, Object.assign(new THREE.Texture(), { colorSpace: THREE.SRGBColorSpace })]));
    const get = (t: EmbeddedTexture) => made.get(t) ?? null;
    const set = partMaps(FINISH, undefined, textures, get)!;
    const p = drawMaps(set);
    expect(p.normalMap!.colorSpace).toBe(THREE.NoColorSpace);
    expect(p.normalMap!.source).toBe(made.get(textures[1])!.source);
    expect(p.roughnessMap).toBe(p.metalnessMap);
    expect(p.normalScale.toArray()).toEqual([1, -1]);
    expect(partMaps(FINISH, undefined, textures, get)).toBe(set);
    expect(partMaps(FINISH, new THREE.Texture(), textures, get)).not.toBe(set);
    expect(partMaps({ metalness: 1, roughness: 1 }, undefined, textures, get)).toBeNull();
    expect(partMaps(FINISH, undefined, textures, () => null)).toBeNull();
    // The clone goes with the texture of the store.
    let gone = 0;
    p.normalMap!.addEventListener('dispose', () => gone++);
    made.get(textures[1])!.dispose();
    expect(gone).toBe(1);
  });
});
