/**
 * Cutout textures on imported FBX / OBJ / 3DS models (imported-library final check):
 * those formats carry no glTF alpha mode, and SketchUp-made libraries cut
 * leaves, badges and grilles out with the PNG's own alpha. A textured part of
 * such a format whose PNG has an alpha channel draws as a `mask` cutout; glTF
 * keeps its stated mode; the crease outline leaves cutout cards out (a leaf
 * card's quad outline painted every tree as a dark blob of squares).
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  encodeBinary,
  encodeMesh,
  embeddedPngHasAlpha,
  importedContentRev,
  importedOrientedMesh,
  importedOrientedParts,
  importedOutlineMesh,
  importedPartAlpha,
  importedParts,
  type EmbeddedTexture,
  type ImportedModel,
  type ImportedModelDef,
  type ImportedModelFormat,
  type ImportedModelPart,
  type MeshData,
} from '../src/core/index';

/** PNG header bytes: signature, IHDR (1 x 1, 8 bit, the colour type), optional extra chunks, IDAT, IEND. */
const png = (colourType: number, extra: { type: string; len: number }[] = []): EmbeddedTexture => {
  const chunk = (type: string, len: number): number[] => [0, 0, 0, len, ...[...type].map((c) => c.charCodeAt(0)), ...new Array(len).fill(0), 0, 0, 0, 0];
  const ihdr = [0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, colourType, 0, 0, 0, 0, 0, 0, 0];
  const bytes = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...ihdr, ...extra.flatMap((c) => chunk(c.type, c.len)), ...chunk('IDAT', 2), ...chunk('IEND', 0)];
  return { mime: 'image/png', data: encodeBinary(new Uint8Array(bytes)) };
};
const JPEG: EmbeddedTexture = { mime: 'image/jpeg', data: encodeBinary(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])) };

/** A unit quad at height z (two triangles). */
const quad = (z: number): MeshData => ({
  positions: new Float32Array([0, 0, z, 1000, 0, z, 1000, 1000, z, 0, 1000, z]),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
});

const modelOf = (format: ImportedModelFormat, parts: ImportedModelPart[], textures: EmbeddedTexture[]) => {
  const m = emptyModel();
  const def: ImportedModelDef = { id: `def-${format}`, fileName: `tree.${format}`, format, parts, textures, rev: importedContentRev(parts, textures) };
  m.importedModelDefs[def.id] = def;
  const im: ImportedModel = { id: `im-${format}`, name: 'Tree', defId: def.id, position: [0, 0], rotation: 0 };
  m.importedModels[im.id] = im;
  return { m, im, def };
};

describe('embeddedPngHasAlpha', () => {
  it('reads the alpha channel from the PNG header', () => {
    expect(embeddedPngHasAlpha(png(6))).toBe(true); // RGBA
    expect(embeddedPngHasAlpha(png(4))).toBe(true); // grey + alpha
    expect(embeddedPngHasAlpha(png(2))).toBe(false); // RGB
    expect(embeddedPngHasAlpha(png(3, [{ type: 'PLTE', len: 6 }, { type: 'tRNS', len: 1 }]))).toBe(true); // palette with transparency
    expect(embeddedPngHasAlpha(png(3, [{ type: 'PLTE', len: 6 }]))).toBe(false);
    expect(embeddedPngHasAlpha(JPEG)).toBe(false);
    expect(embeddedPngHasAlpha({ mime: 'image/png', data: 'not base64!' })).toBe(false);
    expect(embeddedPngHasAlpha(undefined)).toBe(false);
  });
});

describe('importedPartAlpha', () => {
  const textures = [png(6), png(2), JPEG];
  it('draws an FBX, OBJ or 3DS part with an alpha PNG as a cutout', () => {
    for (const format of ['fbx', 'obj', '3ds'] as const) {
      expect(importedPartAlpha({ format, textures }, { texture: 0 })).toBe('mask');
      expect(importedPartAlpha({ format, textures }, { texture: 1 })).toBeUndefined();
      expect(importedPartAlpha({ format, textures }, { texture: 2 })).toBeUndefined();
      expect(importedPartAlpha({ format, textures }, {})).toBeUndefined();
    }
  });
  it('keeps a stated mode, and glTF stays opaque when it states none', () => {
    expect(importedPartAlpha({ format: 'fbx', textures }, { texture: 0, alpha: 'blend' })).toBe('blend');
    expect(importedPartAlpha({ format: 'glb', textures }, { texture: 0 })).toBeUndefined();
    expect(importedPartAlpha({ format: 'glb', textures }, { texture: 0, alpha: 'mask' })).toBe('mask');
  });
});

describe('decoded parts and the outline', () => {
  const parts: ImportedModelPart[] = [
    { mesh: encodeMesh(quad(0)), texture: 1 }, // trunk: opaque RGB
    { mesh: encodeMesh(quad(2000)), texture: 0 }, // leaves: RGBA cutout
  ];
  it('decodes an FBX leaf part as a mask, and the parts below carry it', () => {
    const { m, im } = modelOf('fbx', parts, [png(6), png(2)]);
    expect(importedParts(m, im).map((p) => p.alpha)).toEqual([undefined, 'mask']);
    const tilted = { ...im, tiltX: 0.1 };
    expect(importedOrientedParts(m, tilted).map((p) => p.alpha)).toEqual([undefined, 'mask']);
  });
  it('outlines the opaque parts only', () => {
    const { m, im } = modelOf('fbx', parts, [png(6), png(2)]);
    const outline = importedOutlineMesh(m, im);
    expect(outline.positions.length / 3).toBe(4); // the trunk quad alone
    expect([...outline.positions].filter((_, i) => i % 3 === 2).every((z) => z === 0)).toBe(true);
    expect(importedOutlineMesh(m, im)).toBe(outline); // identity-stable
  });
  it('outlines the whole union when nothing is a cutout (glTF)', () => {
    const { m, im } = modelOf('glb', parts, [png(6), png(2)]);
    expect(importedOutlineMesh(m, im)).toBe(importedOrientedMesh(m, im));
  });
});
