import './ui/indexedDBStub'; // must load before @state/store
/**
 * Material textures through the store (v116): the actions commit on the live
 * model, keep the image pool in step, and undo.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { emptyModel, DEFAULT_MATERIAL_ID, LEVEL_0_ID, type SceneModel, type SurfaceMaterial, type TextureSource } from '../src/core/index';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const start = (m: SceneModel = emptyModel()): void => useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });

const source = (seed: string): TextureSource => ({ name: `${seed}.jpg`, image: { mime: 'image/jpeg', data: seed.repeat(300) }, px: [512, 256] });

describe('material texture actions', () => {
  it('set, share, remap, clear and delete keep the pool in step', () => {
    start();
    const a = s().addMaterial('Brick');
    const b = s().addMaterial('Brick, painted');
    s().setMaterialTexture(a, source('QUJD'));
    s().setMaterialTexture(b, source('QUJD'));
    expect(Object.keys(s().model.textures)).toHaveLength(1);
    const textureId = s().model.materials[a].texture!.textureId;
    expect(s().model.materials[b].texture!.textureId).toBe(textureId);

    s().updateMaterialTexture(a, { size: [230, 76] });
    expect(s().model.materials[a].texture).toEqual({ textureId, size: [230, 76] });
    s().updateMaterialTexture(a, { rotation: Number.NaN });
    expect(s().model.materials[a].texture).toEqual({ textureId, size: [230, 76] });

    s().setMaterialTexture(a, null);
    expect(s().model.materials[a].texture).toBeUndefined();
    expect(Object.keys(s().model.textures)).toEqual([textureId]);

    s().deleteMaterial(b);
    expect(s().model.materials[b]).toBeUndefined();
    expect(s().model.textures).toEqual({});

    s().undo();
    expect(s().model.materials[b].texture!.textureId).toBe(textureId);
    expect(Object.keys(s().model.textures)).toEqual([textureId]);
  });

  it('updateMaterial leaves the texture to its own actions', () => {
    start();
    const a = s().addMaterial('Brick');
    s().setMaterialTexture(a, source('QUJD'));
    const before = s().model.materials[a].texture;
    const patch = { color: '#112233', texture: { textureId: 'tex-missing', size: [0, 0] } } as Partial<SurfaceMaterial>;
    s().updateMaterial(a, patch);
    expect(s().model.materials[a].color).toBe('#112233');
    expect(s().model.materials[a].texture).toEqual(before);
  });

  it('the default material stays', () => {
    start();
    s().deleteMaterial(DEFAULT_MATERIAL_ID);
    expect(s().model.materials[DEFAULT_MATERIAL_ID]).toBeDefined();
  });
});
