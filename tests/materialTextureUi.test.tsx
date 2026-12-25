// @vitest-environment jsdom
/**
 * The Materials window's texture fold-out (v116, step 4): picking, replacing
 * and removing a material's image, and editing how it lies on a face; and the
 * whole path through the store.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useStore } from '@state/store';
import { type SurfaceMaterial, type TextureAsset, type TextureSource } from '@core/index';
import { MaterialTextureFields, MaterialsWindow } from '../src/ui/panels/MaterialsWindow';
import { scaledImageSize } from '../src/state/import3d/encodeTexture';
import { textureNameOf } from '../src/state/import3d/materialTexture';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

const source = (name = 'brick.jpg'): TextureSource => ({ name, image: { mime: 'image/jpeg', data: `${name}QUJD`.repeat(40) }, px: [512, 256] });
const asset: TextureAsset = { id: 'tex1', name: 'brick.jpg', image: source().image, px: [512, 256], rev: 'r1' };
const plain: SurfaceMaterial = { id: 'm1', name: 'Brick', color: '#aa5533', roughness: 0.8, metalness: 0 };
const textured: SurfaceMaterial = { ...plain, texture: { textureId: 'tex1', size: [1000, 500] } };

const commit = (label: string, value: string) => {
  const el = screen.getByLabelText(label) as HTMLInputElement;
  fireEvent.change(el, { target: { value } });
  fireEvent.blur(el);
};

const pickFile = (name = 'brick.jpg') => {
  const input = screen.getByLabelText('Texture image file') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(['x'], name, { type: 'image/jpeg' })] } });
};

afterEach(cleanup);

describe('material texture fields', () => {
  it('offers only the image picker for a material without a texture', () => {
    render(<MaterialTextureFields mat={plain} asset={null} onSet={() => {}} onUpdate={() => {}} />);
    expect(screen.getByRole('button', { name: 'Choose image…' })).toBeTruthy();
    expect(screen.queryByLabelText('Texture width')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  it('sets the picked image, and says so when the file is not an image', async () => {
    const got: (TextureSource | null)[] = [];
    let answer: TextureSource | null = source();
    render(<MaterialTextureFields mat={plain} asset={null} onSet={(x) => got.push(x)} onUpdate={() => {}} readFile={async () => answer} />);
    pickFile();
    await waitFor(() => expect(got).toHaveLength(1));
    expect(got[0]?.name).toBe('brick.jpg');
    answer = null;
    pickFile('notes.txt');
    await waitFor(() => expect(screen.getByText('Not a readable image')).toBeTruthy());
    expect(got).toHaveLength(1);
  });

  it('shows the image name and removes the texture', () => {
    const got: (TextureSource | null)[] = [];
    render(<MaterialTextureFields mat={textured} asset={asset} onSet={(x) => got.push(x)} onUpdate={() => {}} />);
    expect(screen.getByText('Texture · brick.jpg')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Replace image…' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(got).toEqual([null]);
  });

  it('keeps the proportion on a width edit and changes it on a height edit', () => {
    const got: unknown[] = [];
    render(<MaterialTextureFields mat={textured} asset={asset} onSet={() => {}} onUpdate={(p) => got.push(p)} />);
    commit('Texture width', '2400');
    expect(got[0]).toEqual({ size: [2400, 1200] });
    commit('Texture height', '300');
    expect(got[1]).toEqual({ size: [1000, 300] });
    // Zero and negative sizes are not sent.
    commit('Texture width', '0');
    commit('Texture height', '-5');
    expect(got).toHaveLength(2);
  });

  it('edits the rotation in degrees and each offset on its own', () => {
    const got: { rotation?: number; offset?: [number, number] }[] = [];
    const mat: SurfaceMaterial = { ...textured, texture: { ...textured.texture!, rotation: Math.PI / 2, offset: [10, 20] } };
    render(<MaterialTextureFields mat={mat} asset={asset} onSet={() => {}} onUpdate={(p) => got.push(p)} />);
    expect((screen.getByLabelText('Texture rotation') as HTMLInputElement).value).toBe('90');
    commit('Texture rotation', '45');
    expect(got[0].rotation).toBeCloseTo(Math.PI / 4, 12);
    commit('Texture offset along its width', '125');
    expect(got[1]).toEqual({ offset: [125, 20] });
    commit('Texture offset along its height', '-40');
    expect(got[2]).toEqual({ offset: [10, -40] });
  });

  it('hides the mapping when the material names an image that is gone', () => {
    render(<MaterialTextureFields mat={textured} asset={null} onSet={() => {}} onUpdate={() => {}} />);
    expect(screen.getByRole('button', { name: 'Choose image…' })).toBeTruthy();
    expect(screen.queryByLabelText('Texture width')).toBeNull();
  });
});

describe('materials window, through the store', () => {
  beforeEach(() => {
    localStorage.clear();
    useStore.setState(INITIAL_STATE, true);
  });

  it('edits a texture set in the store, one undo step per edit', () => {
    s().addMaterial('Brick');
    const id = Object.values(s().model.materials).find((m) => m.name === 'Brick')!.id;
    s().setMaterialTexture(id, source());
    render(<MaterialsWindow onClose={() => {}} />);
    expect(screen.getByText('Texture · brick.jpg')).toBeTruthy();
    commit('Texture width', '2000');
    expect(s().model.materials[id].texture?.size).toEqual([2000, 1000]);
    commit('Texture rotation', '90');
    expect(s().model.materials[id].texture?.rotation).toBeCloseTo(Math.PI / 2, 12);
    s().undo();
    expect(s().model.materials[id].texture?.rotation ?? 0).toBe(0);
    expect(s().model.materials[id].texture?.size).toEqual([2000, 1000]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(s().model.materials[id].texture).toBeUndefined();
    expect(Object.keys(s().model.textures)).toHaveLength(0);
    s().undo();
    expect(s().model.materials[id].texture?.size).toEqual([2000, 1000]);
    expect(Object.keys(s().model.textures)).toHaveLength(1);
  });
});

describe('reading a picked image', () => {
  it('caps the longer side and never enlarges', () => {
    expect(scaledImageSize(4096, 2048, 1024)).toEqual([1024, 512]);
    expect(scaledImageSize(600, 2400, 1024)).toEqual([256, 1024]);
    expect(scaledImageSize(300, 200, 1024)).toEqual([300, 200]);
    expect(scaledImageSize(5000, 1, 1024)).toEqual([1024, 1]);
  });

  it('names the asset after the file, without its folder', () => {
    expect(textureNameOf('C:\\photos\\red brick.jpg')).toBe('red brick.jpg');
    expect(textureNameOf('a/b/c.png')).toBe('c.png');
    expect(textureNameOf('')).toBe('image');
    expect(textureNameOf('x'.repeat(200)).length).toBe(80);
  });
});
