// @vitest-environment jsdom
/**
 * The surface maps of a material's texture (v122): the images in the model's
 * pool, what the load, copy and removal do with them, how they resolve and
 * draw, the file names that sort them, and that a bump on a normal map is
 * raised on every face of a body whatever its direction.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as THREE from 'three';
import {
  LEVEL_0_ID,
  cloneInto,
  collectClipboard,
  createPolygonProfile,
  createRevolve,
  deserializeModel,
  emptyModel,
  removeMaterial,
  resolveLook,
  serializeModel,
  setMaterialMap,
  setMaterialTexture,
  sortTextureFiles,
  textureMapOfName,
  updateMaterialTexture,
  type ResolvedTexture,
  type SceneModel,
  type TextureAsset,
  type TextureSource,
} from '../src/core/index';
import { useStore } from '@state/store';
import { MaterialMapFields, type SetMaterialMaps } from '../src/ui/panels/MaterialMapFields';
import { textureSetFromFiles } from '../src/state/import3d/materialTexture';
import { MaterialMaps, drawMaps, normalScaleOf, type MaterialMapSource } from '../src/render/scene3d/materialMapSet';
import { projectionUvs, textureMatrix } from '../src/render/scene3d/projectionUv';

const INITIAL_STATE = useStore.getState();
beforeEach(() => useStore.setState(INITIAL_STATE, true));
afterEach(cleanup);

const src = (name: string): TextureSource => ({ name: `${name}.png`, image: { mime: 'image/png', data: `${name}QUJD`.repeat(20) }, px: [64, 64] });
const withMaterial = (): SceneModel => {
  const m = emptyModel();
  m.materials.a = { id: 'a', name: 'a', color: '#aa8866', roughness: 0.6, metalness: 0 };
  return m;
};
const names = (m: SceneModel): string[] => Object.values(m.textures).map((t) => t.name).sort();

describe('maps in the model', () => {
  it('live in the pool beside the colour image and go with their last user', () => {
    const m = withMaterial();
    setMaterialTexture(m, 'a', src('colour'));
    updateMaterialTexture(m, 'a', { size: [300, 300] });
    setMaterialMap(m, 'a', 'normal', { ...src('normal'), directX: true });
    setMaterialMap(m, 'a', 'arm', src('arm'));
    expect(names(m)).toEqual(['arm.png', 'colour.png', 'normal.png']);
    expect(m.materials.a.texture).toMatchObject({ size: [300, 300], directX: true });
    // A map multiplies the numbers: they become 1, and go back with it.
    expect([m.materials.a.roughness, m.materials.a.metalness]).toEqual([1, 1]);
    setMaterialMap(m, 'a', 'arm', null);
    expect([m.materials.a.roughness, m.materials.a.metalness]).toEqual([0.9, 0]);
    expect(names(m)).toEqual(['colour.png', 'normal.png']);
    // The colour image leaves the maps and their mapping; a new one keeps them.
    setMaterialTexture(m, 'a', null);
    expect(m.materials.a.texture).toMatchObject({ size: [300, 300], maps: { normal: expect.any(String) } });
    setMaterialTexture(m, 'a', src('other'));
    expect(m.materials.a.texture).toMatchObject({ size: [300, 300], maps: { normal: expect.any(String) } });
    setMaterialTexture(m, 'a', null);
    setMaterialMap(m, 'a', 'normal', null);
    expect(m.materials.a).not.toHaveProperty('texture');
    expect(m.textures).toEqual({});
  });

  it('survive a save, and a map whose image is gone is dropped alone', () => {
    const m = withMaterial();
    setMaterialMap(m, 'a', 'normal', src('normal'));
    setMaterialMap(m, 'a', 'ao', src('ao'));
    updateMaterialTexture(m, 'a', { normalScale: 0.5 });
    const back = deserializeModel(serializeModel(m));
    expect(back.materials.a.texture).toEqual(m.materials.a.texture);
    delete back.textures[back.materials.a.texture!.maps!.normal!];
    const again = deserializeModel(serializeModel(back)).materials.a.texture!;
    expect(Object.keys(again.maps!)).toEqual(['ao']);
    expect(again).not.toHaveProperty('normalScale');
  });

  it('go with a deleted material and come along with a copied one', () => {
    const m = withMaterial();
    setMaterialMap(m, 'a', 'normal', src('normal'));
    const pid = createPolygonProfile(m, [[100, 0], [300, 0], [300, 500]], 'p');
    const rid = createRevolve(m, [{ profileId: pid, materialId: 'a' }], { axisOrigin: [0, 0], axisDir: [0, 1], upright: true, levelId: LEVEL_0_ID });
    m.revolves[rid].materialId = 'a';
    const data = collectClipboard(m, {
      edgeIds: [], extrusionIds: [], revolveIds: [rid], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [],
    }, LEVEL_0_ID);
    expect(Object.values(data.textures ?? {}).map((t) => t.name)).toEqual(['normal.png']);
    const target = emptyModel();
    cloneInto(target, data, LEVEL_0_ID);
    expect(target.textures[target.materials.a.texture!.maps!.normal!].name).toBe('normal.png');
    removeMaterial(m, 'a');
    expect(m.textures).toEqual({});
  });

  it('resolve with their own key, and leave the key of a plain image as it was', () => {
    const m = withMaterial();
    setMaterialTexture(m, 'a', src('colour'));
    const plain = resolveLook(m, 'a').texture!;
    expect(plain).not.toHaveProperty('maps');
    expect(plain.key.split('|')).toHaveLength(4);
    setMaterialMap(m, 'a', 'normal', src('normal'));
    const mapped = resolveLook(m, 'a').texture!;
    expect(mapped.key).not.toBe(plain.key);
    updateMaterialTexture(m, 'a', { directX: true });
    expect(resolveLook(m, 'a').texture!.key).not.toBe(mapped.key);
    setMaterialTexture(m, 'a', null);
    expect(resolveLook(m, 'a').texture).toMatchObject({ asset: null, normalScale: 1, directX: true });
  });

  it('are set as one undo step', () => {
    const id = useStore.getState().addMaterial('Brick');
    useStore.getState().setMaterialMaps(id, { color: src('c'), normal: src('n'), arm: src('r') });
    expect(Object.keys(useStore.getState().model.textures)).toHaveLength(3);
    useStore.getState().undo();
    expect(useStore.getState().model.materials[id].texture).toBeUndefined();
    expect(useStore.getState().model.textures).toEqual({});
  });
});

describe('file names', () => {
  it('say which map an image is', () => {
    expect(textureMapOfName('Wood_027_1K-JPG_NormalGL.jpg')).toEqual({ kind: 'normal' });
    expect(textureMapOfName('wood_nor_dx_2k.png')).toEqual({ kind: 'normal', directX: true });
    expect(textureMapOfName('travertine_arm_2k.jpg')).toEqual({ kind: 'arm' });
    expect(textureMapOfName('travertine_diff_2k.jpg')).toEqual({ kind: 'color' });
    expect(textureMapOfName('steel_Base Color.png')).toEqual({ kind: 'color' });
    expect(textureMapOfName('AmbientOcclusion.png')).toEqual({ kind: 'ao' });
    expect(textureMapOfName('brushed_metal_roughness.png')).toEqual({ kind: 'roughness' });
    expect(textureMapOfName('my floor.png')).toBeNull();
  });
  it('sort a picked set; the OpenGL normal map wins and a lone nameless file is the colour', () => {
    const f = (name: string) => ({ name });
    const { maps, unknown } = sortTextureFiles([f('a_NormalDX.jpg'), f('a_NormalGL.jpg'), f('a_Color.jpg'), f('preview.jpg')]);
    expect(Object.fromEntries(maps.map((x) => [x.kind, x.file.name]))).toEqual({ normal: 'a_NormalGL.jpg', color: 'a_Color.jpg' });
    expect(unknown.map((x) => x.name)).toEqual(['preview.jpg']);
    expect(sortTextureFiles([f('floor.jpg')]).maps[0].kind).toBe('color');
  });
  it('are read into a set, naming the files that gave none', async () => {
    const files = ['x_Color.png', 'x_Roughness.png', 'notes.txt'].map((n) => new File(['x'], n));
    const out = await textureSetFromFiles(files, async (f) => (f.name.includes('Rough') ? null : src('c')));
    expect(out.images.map((i) => i.kind)).toEqual(['color']);
    expect(out.skipped).toEqual(['notes.txt', 'x_Roughness.png']);
  });
});

describe('the Surface maps fields', () => {
  const asset = (id: string, name: string): TextureAsset => ({ id, name, image: src(name).image, px: [64, 64], rev: id });
  it('set, name and remove a map', async () => {
    const got: Parameters<SetMaterialMaps>[0][] = [];
    const m = withMaterial().materials.a;
    const { rerender } = render(<MaterialMapFields mat={m} onMaps={(x) => got.push(x)} onUpdate={() => {}} readFile={async (f) => src(f.name)} />);
    expect(screen.queryByLabelText('Normal strength')).toBeNull();
    fireEvent.click(screen.getByLabelText('Roughness map'));
    fireEvent.change(screen.getByLabelText('Surface map files'), { target: { files: [new File(['x'], 'r')] } });
    await waitFor(() => expect(got).toHaveLength(1));
    expect(Object.keys(got[0])).toEqual(['roughness']);
    const t = { size: [500, 500] as [number, number], maps: { normal: 'n1' } };
    rerender(<MaterialMapFields mat={{ ...m, texture: t }} textures={{ n1: asset('n1', 'dents.png') }} onMaps={(x) => got.push(x)} onUpdate={() => {}} />);
    expect(screen.getByLabelText('Normal map').textContent).toBe('dents.png');
    expect(screen.getByLabelText('Normal strength')).toBeTruthy();
    fireEvent.click(screen.getByTitle('Remove the normal map'));
    expect(got.at(-1)).toEqual({ normal: null });
  });
});

const texture = (over: Partial<ResolvedTexture> = {}): ResolvedTexture => ({ asset: null, size: [1000, 500], rotation: 0, offset: [0, 0], key: 'k', ...over });

describe('the drawn maps', () => {
  const base = () => {
    const t = new THREE.Texture();
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  it('are read without the sRGB curve, over the same image, and the colour keeps it', () => {
    const set = new MaterialMaps();
    const [c, n, a] = [base(), base(), base()];
    const source = (data: MaterialMapSource['data'], over = {}): Map<string, MaterialMapSource> => new Map([['k', { base: c, texture: texture({ normalScale: 0.5, ...over }), data }]]);
    set.commit(source({ normal: n, arm: a }));
    const drawn = set.drawn('k')!;
    const p = drawMaps(drawn);
    expect(p.map!.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(p.normalMap!.colorSpace).toBe(THREE.NoColorSpace);
    // The React renderer sets the screen's curve on every texture it hands a mesh: numbers stay numbers.
    p.normalMap!.colorSpace = THREE.SRGBColorSpace;
    expect(p.normalMap!.colorSpace).toBe(THREE.NoColorSpace);
    expect(p.normalMap!.source).toBe(n.source);
    expect(n.colorSpace).toBe(THREE.SRGBColorSpace);
    for (const t of [p.roughnessMap, p.metalnessMap, p.aoMap]) expect(t).toBe(drawn.data.arm);
    // Every image lies on the face by the same matrix.
    expect(p.normalMap!.matrix.equals(p.map!.matrix)).toBe(true);
    expect(p.normalScale.toArray()).toEqual([0.5, -0.5]);
    // The same images with the green turned round: the textures stay.
    set.commit(source({ normal: n, arm: a }, { directX: true }));
    expect(set.drawn('k')).toBe(drawn);
    // One map more is a new set.
    set.commit(source({ normal: n, arm: a, ao: base() }));
    expect(set.drawn('k')).not.toBe(drawn);
    expect(drawMaps(set.drawn('k')!).aoMap).not.toBe(drawMaps(set.drawn('k')!).roughnessMap);
  });
});

describe('a bump on a normal map', () => {
  /** An outward wound prism with a sloped top: flat, upright and sloping faces in many directions. */
  const prism = (n: number): { positions: Float32Array; indices: Uint32Array } => {
    const pos: number[] = [];
    const idx: number[] = [];
    for (const top of [0, 1])
      for (let i = 0; i < n; i++) {
        const a = (2 * Math.PI * i) / n + 0.3;
        pos.push(1000 * Math.cos(a), 1000 * Math.sin(a), top ? 1500 + 300 * Math.cos(a) : 0);
      }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      idx.push(i, j, n + j, i, n + j, n + i);
      if (i > 0 && i < n - 1) idx.push(0, i + 1, i, n, n + i, n + i + 1);
    }
    return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
  };

  /** three's tangent frame of a triangle (getTangentFrame), with its uv through the mapping. */
  const frame = (p: THREE.Vector3[], uv: THREE.Vector2[], n: THREE.Vector3): [THREE.Vector3, THREE.Vector3] => {
    // Any two screen directions do: the triangle's own edges stand for dFdx and dFdy, the view looks at the face.
    const q0 = p[1].clone().sub(p[0]);
    const q1 = p[2].clone().sub(p[0]);
    const st0 = uv[1].clone().sub(uv[0]);
    const st1 = uv[2].clone().sub(uv[0]);
    const q1perp = q1.clone().cross(n);
    const q0perp = n.clone().cross(q0);
    const t = q1perp.clone().multiplyScalar(st0.x).addScaledVector(q0perp, st1.x);
    const b = q1perp.multiplyScalar(st0.y).addScaledVector(q0perp, st1.y);
    return [t.normalize(), b.normalize()];
  };

  it.each([
    ['as laid', {}],
    ['turned', { rotation: 0.6 }],
    ['shifted', { offset: [120, 40] as [number, number] }],
  ])('leans every face the way the image shows it, %s', (_name, mapping) => {
    const body = prism(7);
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(body.positions, 3));
    geom.setIndex(new THREE.BufferAttribute(body.indices, 1));
    const flat = geom.toNonIndexed();
    const positions = flat.getAttribute('position').array;
    const uvs = projectionUvs(positions);
    const matrix = new THREE.Matrix3().set(...textureMatrix(texture(mapping)));
    const turn = (mapping as { rotation?: number }).rotation ?? 0;
    for (let t = 0; t < positions.length / 9; t++) {
      const p = [0, 1, 2].map((k) => new THREE.Vector3().fromArray(positions as Float32Array, t * 9 + k * 3));
      const uv = [0, 1, 2].map((k) => new THREE.Vector2().fromArray(uvs, t * 6 + k * 2).applyMatrix3(matrix));
      const n = p[1].clone().sub(p[0]).cross(p[2].clone().sub(p[0])).normalize();
      const [tan, bit] = frame(p, uv, n);
      // Seen from outside: `up` of the face and `right` of it, both turned with the image.
      const flatFace = Math.abs(n.z) > 0.985;
      const up0 = flatFace ? new THREE.Vector3(0, Math.sign(n.z), 0) : new THREE.Vector3(0, 0, 1).addScaledVector(n, -n.z).normalize();
      const up = up0.clone().applyAxisAngle(n, turn);
      const right = up.clone().cross(n);
      for (const directX of [false, true]) {
        // The upper right side of a raised dome leans up and to the right: green is high (OpenGL) or low (DirectX).
        const texel = [0.4, directX ? -0.4 : 0.4];
        const s = normalScaleOf(1, directX);
        const lean = tan.clone().multiplyScalar(texel[0] * s[0]).addScaledVector(bit, texel[1] * s[1]);
        expect(lean.dot(right)).toBeGreaterThan(0.35);
        expect(lean.dot(up)).toBeGreaterThan(0.35);
      }
    }
  });
});
