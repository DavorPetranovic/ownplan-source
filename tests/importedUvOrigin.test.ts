// @vitest-environment jsdom
/**
 * Imported UV origin: FBXLoader, OBJLoader (+MTLLoader) and TDSLoader hand over
 * OpenGL bottom-origin UVs (authored for three's default flipY = true
 * textures), while the texture store uploads every embedded image with
 * flipY = false (glTF, top-origin). The decode flips V for fbx / obj / 3ds so
 * those textures stop sampling upside down (white bands on tyres); glTF stays
 * as authored. The stored payload, and so the def's rev, never changes.
 */
import { describe, expect, it, vi } from 'vitest';
import type * as THREE from 'three';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import {
  decodePartUvs,
  decodeUvs,
  emptyModel,
  emptySelectionRefs,
  encodeImportedPart,
  encodeMesh,
  importedContentRev,
  importedOrientedParts,
  importedParts,
  LEVEL_0_ID,
  serializeModel,
  deserializeModel,
  type ImportedModel,
  type ImportedModelDef,
  type ImportedModelFormat,
  type ImportedModelPart,
  type MeshData,
  type SceneModel,
} from '../src/core/index';
import { cloneInto, collectClipboard } from '../src/core/clipboard';
import { createBundle } from '../src/state/import3d/bundle';
import { loadObj } from '../src/state/import3d/loadObj';

// Headless tests cannot re-encode a loaded image (no 2D canvas): stand in a
// fixed embedded texture so the textured part keeps its UVs through flatten.
vi.mock('../src/state/import3d/encodeTexture', () => ({
  encodeTextureImage: async () => ({ mime: 'image/png', data: 'AAAA' }),
}));

const tri: MeshData = {
  positions: new Float32Array([0, 0, 0, 1000, 0, 0, 0, 1000, 0]),
  indices: new Uint32Array([0, 1, 2]),
};
const UVS = new Float32Array([0.25, 0.1, 0.75, 0.3, 2.5, -1.25]);

const modelWith = (format: ImportedModelFormat, parts: ImportedModelPart[]): { m: SceneModel; im: ImportedModel; def: ImportedModelDef } => {
  const m = emptyModel();
  const textures = [{ mime: 'image/png', data: 'AAAA' }];
  const def: ImportedModelDef = { id: `imdef-${format}`, fileName: `t.${format}`, format, parts, textures, rev: importedContentRev(parts, textures) };
  m.importedModelDefs[def.id] = def;
  const im: ImportedModel = { id: `imodel-${format}`, name: 't', defId: def.id, position: [0, 0], rotation: 0 };
  m.importedModels[im.id] = im;
  return { m, im, def };
};

describe('decodePartUvs', () => {
  const enc = encodeMesh(tri, UVS);

  it.each(['fbx', 'obj', '3ds'] as const)('flips V for %s (v -> 1 - v), U untouched', (format) => {
    const uvs = decodePartUvs(enc, format)!;
    for (let i = 0; i < UVS.length; i += 2) {
      expect(uvs[i]).toBeCloseTo(UVS[i], 6);
      expect(uvs[i + 1]).toBeCloseTo(1 - UVS[i + 1], 6);
    }
  });

  it('leaves glTF UVs as authored, and an untextured part stays null', () => {
    expect([...decodePartUvs(enc, 'glb')!]).toEqual([...UVS]);
    expect(decodePartUvs(encodeMesh(tri), 'fbx')).toBeNull();
    expect(decodePartUvs(encodeMesh(tri), 'stl')).toBeNull();
  });

  it('never touches the stored encoding (a second decode flips from the original again)', () => {
    const before = enc.uvs;
    decodePartUvs(enc, 'fbx');
    expect(enc.uvs).toBe(before);
    expect([...decodeUvs(enc)!]).toEqual([...UVS]);
  });
});

describe('the same encoded part per format', () => {
  const part: ImportedModelPart = { mesh: encodeMesh(tri, UVS), texture: 0 };

  it('decodes differently for fbx and glb, with the same rev and payload', () => {
    const glb = modelWith('glb', [part]);
    const fbx = modelWith('fbx', [part]);
    expect(fbx.def.rev).toBe(glb.def.rev); // the format is not part of the content rev: no rev change, no re-import
    const g = importedParts(glb.m, glb.im)[0].uvs!;
    const f = importedParts(fbx.m, fbx.im)[0].uvs!;
    expect([...g]).toEqual([...UVS]);
    for (let i = 1; i < UVS.length; i += 2) expect(f[i]).toBeCloseTo(1 - g[i], 6);
    expect(fbx.def.parts[0].mesh.uvs).toBe(part.mesh.uvs); // payload untouched
    // The drawn (oriented) parts carry the flipped UVs, under any orientation.
    expect(importedOrientedParts(fbx.m, { ...fbx.im, mirrored: true, tiltX: 0.2 })[0].uvs).toBe(f);
  });

  it('a pasted def of another format with the same rev stays its own def', () => {
    const glb = modelWith('glb', [part]);
    const fbx = modelWith('fbx', [part]);
    const data = collectClipboard(fbx.m, { ...emptySelectionRefs(), importedModelIds: [fbx.im.id] }, LEVEL_0_ID);
    cloneInto(glb.m, data, LEVEL_0_ID);
    const defs = Object.values(glb.m.importedModelDefs);
    expect(defs.map((d) => d.format).sort()).toEqual(['fbx', 'glb']);
    const pasted = Object.values(glb.m.importedModels).find((im) => im.id !== glb.im.id)!;
    expect(importedParts(glb.m, pasted)[0].uvs![1]).toBeCloseTo(1 - UVS[1], 6);
  });

  it('the v61 -> v62 migration mints one def per format for equal payloads', () => {
    const raw = JSON.parse(serializeModel(emptyModel()));
    const textures = [{ mime: 'image/png', data: 'AAAA' }];
    raw.importedModels = {
      a: { id: 'a', name: 'A', fileName: 'a.glb', format: 'glb', parts: [part], textures, position: [0, 0], rotation: 0 },
      b: { id: 'b', name: 'B', fileName: 'b.obj', format: 'obj', parts: [part], textures, position: [9, 9], rotation: 0 },
      c: { id: 'c', name: 'C', fileName: 'c.obj', format: 'obj', parts: [part], textures, position: [5, 5], rotation: 0 },
    };
    const back = deserializeModel(JSON.stringify(raw));
    const defOf = (id: string) => back.importedModelDefs[back.importedModels[id].defId];
    expect(Object.keys(back.importedModelDefs)).toHaveLength(2);
    expect(defOf('a').format).toBe('glb');
    expect(defOf('b').format).toBe('obj');
    expect(defOf('c')).toBe(defOf('b')); // same format and content still dedupes
    expect(importedParts(back, back.importedModels.a)[0].uvs![1]).toBeCloseTo(UVS[1], 6);
    expect(importedParts(back, back.importedModels.b)[0].uvs![1]).toBeCloseTo(1 - UVS[1], 6);
  });
});

describe('end to end: an OBJ + MTL import samples the texel its source loader does', () => {
  /** A 2 x 2 asymmetric image, rows top to bottom as stored in the file. */
  const IMAGE = [
    ['red', 'green'],
    ['blue', 'white'],
  ];
  /** The texel a GL sampler reads at (u, v): flipY uploads the image bottom row first. */
  const sample = (u: number, v: number, flipY: boolean): string => {
    const row = Math.floor((flipY ? 1 - v : v) * IMAGE.length);
    return IMAGE[row][Math.floor(u * IMAGE[0].length)];
  };

  it('three\'s OBJ material textures are flipY = true (the bottom-origin convention)', () => {
    const creator = new MTLLoader().parse('newmtl skin\nmap_Kd skin.png\n', '');
    const map = (creator.create('skin') as THREE.MeshPhongMaterial).map;
    expect(map?.flipY).toBe(true);
  });

  it('decoded UVs under the store\'s flipY = false read the texels the loader\'s flipY = true reads', async () => {
    const obj = [
      'mtllib t.mtl',
      'v 0 0 0',
      'v 1000 0 0',
      'v 0 1000 0',
      'vt 0.25 0.25',
      'vt 0.75 0.25',
      'vt 0.25 0.75',
      'usemtl skin',
      'f 1/1 2/2 3/3',
    ].join('\n');
    // jsdom has no object-URLs and never loads images: stub both so the
    // MTLLoader texture settles at once (its pixels come from the mock above).
    const urls = vi.fn(() => 'blob:skin');
    const statics = URL as unknown as Record<string, unknown>;
    const saved = { create: statics.createObjectURL, revoke: statics.revokeObjectURL };
    statics.createObjectURL = urls;
    statics.revokeObjectURL = () => undefined;
    const srcSpy = vi.spyOn(HTMLImageElement.prototype, 'src', 'set').mockImplementation(function (this: HTMLImageElement) {
      setTimeout(() => this.dispatchEvent(new Event('load')), 0);
    });
    const ctx = createBundle([
      { name: 't.mtl', bytes: new TextEncoder().encode('newmtl skin\nKd 1 1 1\nmap_Kd skin.png\n') },
      { name: 'skin.png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
    ]);
    const loaded = await loadObj(new TextEncoder().encode(obj).buffer as ArrayBuffer, ctx);
    ctx.dispose();
    srcSpy.mockRestore();
    statics.createObjectURL = saved.create;
    statics.revokeObjectURL = saved.revoke;
    expect(urls).toHaveBeenCalled(); // the texture really went through the bundle's loader path
    expect(loaded.textures).toHaveLength(1);
    const raw = loaded.parts[0].uvs!;
    expect(raw).not.toBeNull();
    const { m, im } = modelWith('obj', loaded.parts.map(encodeImportedPart));
    const drawn = importedParts(m, im)[0].uvs!;
    const seen: string[] = [];
    for (let i = 0; i < raw.length; i += 2) {
      const source = sample(raw[i], raw[i + 1], true); // what three's own OBJ material shows
      expect(sample(drawn[i], drawn[i + 1], false)).toBe(source); // what the texture store shows now
      seen.push(source);
    }
    // vt (0.25, 0.25) is bottom-left: the blue texel, never the red one above it.
    expect(seen.sort()).toEqual(['blue', 'red', 'white']);
    // Before the fix the store read the raw UVs: the bottom row came out as the top one.
    expect(sample(raw[0], raw[1], false)).not.toBe(sample(raw[0], raw[1], true));
  }, 20_000);
});
