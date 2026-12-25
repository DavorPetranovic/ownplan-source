/**
 * The 3D look resolver (src/core/appearance/look.ts): the three tiers
 * (named material, default material, base), the texture as part of the look,
 * and the layers' own bases.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  serializeModel,
  deserializeModel,
  resolveLook,
  resolveOwnLook,
  lookOf,
  lookMaterial,
  setMaterialTexture,
  updateMaterialTexture,
  LOOK_BASE,
  DEFAULT_MATERIAL_ID,
  type SceneModel,
  type SurfaceMaterial,
  type TextureSource,
} from '../src/core/index';
import { roofColor3d, ROOF_FALLBACK_COLOR } from '../src/render/scene3d/roofParts3d';

const src = (seed: string): TextureSource => ({ name: `${seed}.jpg`, image: { mime: 'image/jpeg', data: `${seed}QUJD`.repeat(40) }, px: [512, 256] });

const withMaterial = (patch: Partial<SurfaceMaterial> = {}): SceneModel => {
  const m = emptyModel();
  m.materials.brick = { id: 'brick', name: 'Brick', color: '#aa5533', roughness: 0.7, metalness: 0.1, ...patch };
  return m;
};

describe('resolveLook', () => {
  it('reads the named material', () => {
    const m = withMaterial({ opacity: 0.4 });
    expect(resolveLook(m, 'brick')).toEqual({ materialId: 'brick', color: '#aa5533', roughness: 0.7, metalness: 0.1, opacity: 0.4, texture: null });
  });

  it('falls back to the default material for an absent or dangling id', () => {
    const m = withMaterial();
    m.materials[DEFAULT_MATERIAL_ID].color = '#123456';
    for (const id of [undefined, null, '', 'gone'] as const) {
      const look = resolveLook(m, id);
      expect(look.materialId).toBe(DEFAULT_MATERIAL_ID);
      expect(look.color).toBe('#123456');
    }
  });

  it('falls back to the base when the model has no default material', () => {
    const m = withMaterial();
    delete m.materials[DEFAULT_MATERIAL_ID];
    expect(resolveLook(m, 'gone')).toEqual({ ...LOOK_BASE, materialId: null, texture: null });
    expect(resolveLook(m, undefined, { ...LOOK_BASE, color: '#cccccc' }).color).toBe('#cccccc');
  });

  it('never resolves a prototype name as a material', () => {
    const m = withMaterial();
    for (const id of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(resolveLook(m, id).materialId).toBe(DEFAULT_MATERIAL_ID);
      expect(resolveOwnLook(m, id)).toBeNull();
    }
  });

  it('clamps and repairs unreadable numbers', () => {
    const m = withMaterial({ opacity: 7, roughness: Number.NaN, metalness: -2, color: '' });
    const look = resolveLook(m, 'brick');
    expect(look.opacity).toBe(1);
    expect(look.roughness).toBe(LOOK_BASE.roughness);
    expect(look.metalness).toBe(0);
    expect(look.color).toBe(LOOK_BASE.color);
  });

  it('carries the texture and its mapping, with defaults filled in', () => {
    const m = withMaterial();
    setMaterialTexture(m, 'brick', src('a'));
    const look = resolveLook(m, 'brick');
    const asset = Object.values(m.textures)[0];
    expect(look.texture?.asset).toBe(asset);
    expect(look.texture?.size).toEqual(m.materials.brick.texture!.size);
    expect(look.texture?.rotation).toBe(0);
    expect(look.texture?.offset).toEqual([0, 0]);
  });

  it('keys the texture by image and mapping', () => {
    const m = withMaterial();
    setMaterialTexture(m, 'brick', src('a'));
    const k0 = resolveLook(m, 'brick').texture!.key;
    expect(resolveLook(m, 'brick').texture!.key).toBe(k0);
    updateMaterialTexture(m, 'brick', { rotation: 0.5 });
    const k1 = resolveLook(m, 'brick').texture!.key;
    expect(k1).not.toBe(k0);
    updateMaterialTexture(m, 'brick', { size: [250, 125] });
    const k2 = resolveLook(m, 'brick').texture!.key;
    expect(k2).not.toBe(k1);
    setMaterialTexture(m, 'brick', src('b'));
    expect(resolveLook(m, 'brick').texture!.key).not.toBe(k2);
    // Two materials with the same image and mapping draw alike.
    m.materials.other = { id: 'other', name: 'Other', color: '#000000', roughness: 0.5, metalness: 0 };
    setMaterialTexture(m, 'other', src('b'));
    expect(resolveLook(m, 'other').texture!.key).toBe(resolveLook(m, 'brick').texture!.key);
  });

  it('draws the flat colour when the asset is gone or the mapping is unreadable', () => {
    const m = withMaterial();
    setMaterialTexture(m, 'brick', src('a'));
    const id = m.materials.brick.texture!.textureId!;
    const asset = m.textures[id];
    delete m.textures[id];
    expect(resolveLook(m, 'brick').texture).toBeNull();
    m.textures[id] = asset;
    expect(resolveLook(m, 'brick').texture).not.toBeNull();
    m.materials.brick.texture!.size = [0, 100];
    expect(resolveLook(m, 'brick').texture).toBeNull();
    m.materials.brick.texture!.size = [100, Number.NaN];
    expect(resolveLook(m, 'brick').texture).toBeNull();
  });

  it('resolves without a texture pool (a model slice)', () => {
    const m = withMaterial();
    setMaterialTexture(m, 'brick', src('a'));
    expect(resolveLook({ materials: m.materials }, 'brick').texture).toBeNull();
    expect(resolveLook({ materials: m.materials }, 'brick').color).toBe('#aa5533');
  });
});

describe('the default material after a load', () => {
  it('is put back into a table that lacks it, keeping the other materials', () => {
    const m = withMaterial();
    delete m.materials[DEFAULT_MATERIAL_ID];
    const loaded = deserializeModel(serializeModel(m));
    expect(loaded.materials.brick.color).toBe('#aa5533');
    expect(loaded.materials[DEFAULT_MATERIAL_ID]).toEqual(emptyModel().materials[DEFAULT_MATERIAL_ID]);
    expect(resolveLook(loaded, undefined).materialId).toBe(DEFAULT_MATERIAL_ID);
  });

  it('is kept as edited when present', () => {
    const m = withMaterial();
    m.materials[DEFAULT_MATERIAL_ID].color = '#123456';
    expect(deserializeModel(serializeModel(m)).materials[DEFAULT_MATERIAL_ID].color).toBe('#123456');
  });
});

describe('resolveOwnLook, lookMaterial and lookOf', () => {
  it('resolveOwnLook is null unless the id names a material', () => {
    const m = withMaterial();
    expect(resolveOwnLook(m, undefined)).toBeNull();
    expect(resolveOwnLook(m, 'gone')).toBeNull();
    expect(resolveOwnLook(m, 'brick')?.color).toBe('#aa5533');
  });

  it('lookMaterial returns the stored record (stable identity for memoised layers)', () => {
    const m = withMaterial();
    expect(lookMaterial(m, 'brick')).toBe(m.materials.brick);
    expect(lookMaterial(m, 'gone')).toBe(m.materials[DEFAULT_MATERIAL_ID]);
    delete m.materials[DEFAULT_MATERIAL_ID];
    expect(lookMaterial(m, 'gone')).toBeUndefined();
  });

  it('lookOf resolves over a layer base (a glass panel keeps its smooth finish)', () => {
    const m = withMaterial({ roughness: undefined as unknown as number });
    expect(lookOf(m, m.materials.brick, { ...LOOK_BASE, roughness: 0.1 }).roughness).toBe(0.1);
    setMaterialTexture(m, 'brick', src('a'));
    expect(lookOf({ textures: m.textures }, m.materials.brick).texture).not.toBeNull();
    expect(lookOf({}, m.materials.brick).texture).toBeNull();
  });
});

describe('layers reading the resolver', () => {
  it('a roof takes its material, else the default material, else the fallback', () => {
    const m = withMaterial();
    const roof = (materialId?: string) => ({ materialId }) as Parameters<typeof roofColor3d>[1];
    expect(roofColor3d(m, roof('brick'))).toBe('#aa5533');
    expect(roofColor3d(m, roof('gone'))).toBe(m.materials[DEFAULT_MATERIAL_ID].color);
    expect(roofColor3d(m, roof())).toBe(m.materials[DEFAULT_MATERIAL_ID].color);
    delete m.materials[DEFAULT_MATERIAL_ID];
    expect(roofColor3d(m, roof())).toBe(ROOF_FALLBACK_COLOR);
  });
});
