/**
 * Material textures, step 5 (v116): textured faces batch. A material image is
 * part of a face bucket's class, the bucket carries each body's face
 * coordinates as `uv`, and its material draws the image over the slot colour.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { ResolvedTexture } from '@core/index';
import { SolidBatcher, faceClassKey, faceClassOf, faceLookKey, writeFaces, type BatchEntrySpec, type FaceBucketOut, type FaceLook } from '../src/render/scene3d/solidBatch';
import { buildStoreBody } from '../src/render/scene3d/bodyStore';
import { makeFaceMaterial } from '../src/render/scene3d/batchMaterials';
import { solidBatchPlan, type PlanStyle } from '../src/render/scene3d/solidPlan';
import { BatchSync, sameSyncItemBody, type SyncItem } from '../src/render/scene3d/useBatchSync';
import { newDrawnMaps } from '../src/render/scene3d/materialMapSet';
import { projectionUvs } from '../src/render/scene3d/projectionUv';

const cube = (dx = 0, size = 1) => ({
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1].map((v, i) => (i % 3 === 0 ? v * size + dx : v * size))),
  indices: new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]),
});
const STYLE: PlanStyle = { faceStyle: 'by-material', edges: true, edgeWidth: 1, shadows: true };
const tex = (key: string): ResolvedTexture =>
  ({ asset: { id: 't', name: 't', image: { mime: 'image/png', data: 'x' }, px: [4, 4], rev: 'r' }, size: [1000, 500], rotation: 0, offset: [0, 0], key }) as ResolvedTexture;
const look = (patch: Partial<FaceLook> = {}): FaceLook => ({ color: '#ffffff', metalness: 0, roughness: 0.9, polygonOffset: false, castShadow: false, receiveShadow: false, ...patch });
const faces = (b: SolidBatcher): FaceBucketOut[] => b.snapshot().filter((o): o is FaceBucketOut => o.kind === 'face');
const tri = (uv = true): THREE.BufferGeometry => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
  if (uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([10, 11, 20, 21, 30, 31]), 2));
  return g;
};
const spec = (geom: THREE.BufferGeometry, face: FaceLook, at = 0): BatchEntrySpec => ({ geom, face, edgePoints: null, edge: null, matrix: new THREE.Matrix4().makeTranslation(at, 0, 0) });

describe('the class of a textured face', () => {
  it('carries the image, and leaves an untextured class as it was', () => {
    expect(faceClassOf(look())).not.toHaveProperty('map');
    expect(faceClassOf(look({ map: 'k1' })).map).toBe('k1');
    expect(faceClassKey(faceClassOf(look({ map: 'k1' })))).not.toBe(faceClassKey(faceClassOf(look())));
    expect(faceClassKey(faceClassOf(look({ map: 'k1' })))).not.toBe(faceClassKey(faceClassOf(look({ map: 'k2' }))));
    expect(faceLookKey(look({ map: 'k1' }))).not.toBe(faceLookKey(look()));
    expect(faceClassKey(faceClassOf(look()))).toBe('f:0|0.9|0|0|0|1|0');
  });
});

describe('writeFaces with face coordinates', () => {
  it('copies uv as it is, whatever the placement', () => {
    const pos = new Float32Array(9);
    const nor = new Float32Array(9);
    const uvs = new Float32Array(6);
    const m = new THREE.Matrix4().makeRotationZ(1).setPosition(500, -20, 7);
    expect(writeFaces(tri(), m, pos, nor, 0, uvs)).toBe(3);
    expect([...uvs]).toEqual([10, 11, 20, 21, 30, 31]);
  });

  it('follows the reversed winding of a mirroring placement', () => {
    const pos = new Float32Array(9);
    const uvs = new Float32Array(6);
    writeFaces(tri(), new THREE.Matrix4().makeScale(-1, 1, 1), pos, new Float32Array(9), 0, uvs);
    expect([...uvs]).toEqual([10, 11, 30, 31, 20, 21]);
    // Each uv stays with its own corner.
    expect([...pos]).toEqual([-0, 0, 0, -0, 1, 0, -1, 0, 0].map((v) => v + 0));
  });

  it('writes zeros for a geometry without uv and nothing without a target', () => {
    const uvs = new Float32Array(6).fill(9);
    writeFaces(tri(false), new THREE.Matrix4(), new Float32Array(9), new Float32Array(9), 0, uvs);
    expect([...uvs]).toEqual([0, 0, 0, 0, 0, 0]);
    expect(() => writeFaces(tri(), new THREE.Matrix4(), new Float32Array(9), new Float32Array(9), 0)).not.toThrow();
  });
});

describe('textured buckets', () => {
  it('keeps one bucket per image and mapping, with uv only where there is an image', () => {
    const b = new SolidBatcher();
    b.set({}, spec(tri(), look()));
    b.set({}, spec(tri(), look({ map: 'k1' }), 2));
    b.set({}, spec(tri(), look({ map: 'k1' }), 4));
    b.set({}, spec(tri(), look({ map: 'k2' }), 6));
    b.flush();
    const out = faces(b);
    expect(out).toHaveLength(3);
    const by = (k: string | undefined) => out.find((o) => o.look.map === k)!;
    expect(by(undefined).geometry.getAttribute('uv')).toBeUndefined();
    expect(by('k1').geometry.getAttribute('uv').itemSize).toBe(2);
    expect(by('k1').geometry.drawRange.count).toBe(6);
    expect([...(by('k1').geometry.getAttribute('uv').array as Float32Array).slice(0, 12)]).toEqual([10, 11, 20, 21, 30, 31, 10, 11, 20, 21, 30, 31]);
    expect(by('k2').geometry.drawRange.count).toBe(3);
    // The ghost pass shares positions and needs no uv.
    expect(by('k1').ghostGeometry.getAttribute('uv')).toBeUndefined();
  });

  it('rewrites uv in place when a body changes shape with the same vertex count', () => {
    const b = new SolidBatcher();
    const token = {};
    b.set(token, spec(tri(), look({ map: 'k1' })));
    b.flush();
    const out = faces(b)[0];
    const g2 = tri();
    (g2.getAttribute('uv').array as Float32Array).set([1, 2, 3, 4, 5, 6]);
    const merges = b.merges;
    b.set(token, spec(g2, look({ map: 'k1' })));
    b.flush();
    expect(b.merges).toBe(merges);
    expect(faces(b)[0]).toBe(out);
    expect([...(out.geometry.getAttribute('uv').array as Float32Array).slice(0, 6)]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('appends into headroom with its uv', () => {
    const b = new SolidBatcher();
    b.set({}, spec(tri(), look({ map: 'k1' })));
    b.flush();
    const merges = b.merges;
    const g2 = tri();
    (g2.getAttribute('uv').array as Float32Array).set([7, 8, 9, 10, 11, 12]);
    b.set({}, spec(g2, look({ map: 'k1' }), 1));
    b.flush();
    expect(b.merges).toBe(merges);
    const uv = faces(b)[0].geometry.getAttribute('uv').array as Float32Array;
    expect([...uv.slice(6, 12)]).toEqual([7, 8, 9, 10, 11, 12]);
    expect(faces(b)[0].geometry.drawRange.count).toBe(6);
  });

  it('moves a solid between the flat and the textured class when its image arrives or its mapping changes', () => {
    const b = new SolidBatcher();
    const token = {};
    b.set(token, spec(tri(), look({ color: '#884422' })));
    b.flush();
    expect(faces(b).map((o) => o.look.map)).toEqual([undefined]);
    b.set(token, spec(tri(), look({ map: 'k1' })));
    b.flush();
    expect(faces(b).map((o) => o.look.map)).toEqual(['k1']);
    b.set(token, spec(tri(), look({ map: 'k1b' })));
    b.flush();
    expect(faces(b).map((o) => o.look.map)).toEqual(['k1b']);
    expect(b.stats().faceBuckets).toBe(1);
  });

  it('never instances textured solids', () => {
    const body = buildStoreBody(cube(), 30);
    const plain = new SolidBatcher({ instancing: { promote: 2, demote: 1 } });
    for (let i = 0; i < 4; i++) plain.set({}, spec(body.geom, look(), i * 3));
    plain.flush();
    expect(plain.stats().instBuckets).toBe(1);
    const textured = new SolidBatcher({ instancing: { promote: 2, demote: 1 } });
    for (let i = 0; i < 4; i++) textured.set({}, spec(body.geom, look({ map: 'k1' }), i * 3));
    textured.flush();
    expect(textured.stats().instBuckets).toBe(0);
    expect(textured.stats().faceBuckets).toBe(1);
  });
});

describe('the plan of a solid with a material image', () => {
  const body = buildStoreBody(cube(0, 1000), 30);
  const p = { body, color: '#884422', metalness: 0.1, roughness: 0.7 };

  it('batches the faces into the image class, white under the image, and gives the body face coordinates', () => {
    const fresh = buildStoreBody(cube(0, 1000), 30);
    expect(fresh.geom.getAttribute('uv')).toBeUndefined();
    const plan = solidBatchPlan({ ...p, body: fresh, texture: tex('k1') }, STYLE, true, true);
    expect(plan.fullyBatched).toBe(true);
    expect(plan.spec?.face?.map).toBe('k1');
    expect(plan.spec?.face?.color).toBe('#ffffff');
    const uv = fresh.geom.getAttribute('uv');
    expect(uv.count).toBe(fresh.geom.getAttribute('position').count);
    expect([...(uv.array as Float32Array)]).toEqual([...projectionUvs(fresh.geom.getAttribute('position').array as Float32Array, fresh.geom.index ? fresh.geom.index.array : null)]);
  });

  it('keeps the renovation tint over the image', () => {
    expect(solidBatchPlan({ ...p, texture: tex('k1'), renoTint: '#ff0000' }, STYLE, true, true).spec?.face?.color).toBe('#ff0000');
  });

  it('draws no image outside the by-material style, without an image, or under a map of the part itself', () => {
    expect(solidBatchPlan({ ...p, texture: tex('k1') }, { ...STYLE, faceStyle: 'white' }, true, true).spec?.face).not.toHaveProperty('map');
    expect(solidBatchPlan({ ...p, texture: tex('k1') }, { ...STYLE, faceStyle: 'transparent' }, true, true).spec?.face).not.toHaveProperty('map');
    const flat = solidBatchPlan({ ...p, texture: null }, STYLE, true, true).spec?.face;
    expect(flat).not.toHaveProperty('map');
    expect(flat?.color).toBe('#884422');
    const own = solidBatchPlan({ ...p, texture: tex('k1'), mapOn: true }, STYLE, true, true);
    expect(own.batchFaces).toBe(false);
    expect(own.spec?.face).toBeNull();
  });

  it('files a ghost under the image class of its shown faces', () => {
    const g = solidBatchPlan({ ...p, texture: tex('k1'), ghost: true }, STYLE, true, true).spec;
    expect(g?.ghost).toBe(true);
    expect(g?.face?.map).toBe('k1');
  });
});

describe('batch sync with material images', () => {
  const body = buildStoreBody(cube(), 30);
  const item = (key: string, patch: Partial<SyncItem> = {}): SyncItem => ({ key, body, color: '#884422', metalness: 0.05, roughness: 0.85, opacity: 1, ...patch });

  it('sees a change of image or mapping', () => {
    expect(sameSyncItemBody(item('a', { texture: tex('k1') }), item('a', { texture: tex('k1') }))).toBe(true);
    expect(sameSyncItemBody(item('a', { texture: tex('k1') }), item('a', { texture: tex('k2') }))).toBe(false);
    expect(sameSyncItemBody(item('a', { texture: tex('k1') }), item('a'))).toBe(false);
  });

  it('batches the flat colour until the image is ready, then the image, and goes back when it leaves', () => {
    const b = new SolidBatcher();
    const sync = new BatchSync(b);
    const it = item('a', { texture: tex('k1') });
    const ready = new Set<string>();
    sync.ready = (k) => ready.has(k);
    const pass = () => {
      const { batched, own } = sync.split([it], STYLE);
      expect(own).toHaveLength(0);
      sync.apply(batched, STYLE);
      b.flush();
      return faces(b).map((o) => o.look.map);
    };
    expect(pass()).toEqual([undefined]);
    expect(sync.last.set).toBe(1);
    // Nothing changed: nothing is set.
    expect(pass()).toEqual([undefined]);
    expect(sync.last.set).toBe(0);
    ready.add('k1');
    expect(pass()).toEqual(['k1']);
    expect(sync.last.set).toBe(1);
    expect(pass()).toEqual(['k1']);
    expect(sync.last.set).toBe(0);
    ready.clear();
    expect(pass()).toEqual([undefined]);
    expect(sync.last.set).toBe(1);
  });

  it('batches the flat colour when no image set is given', () => {
    const b = new SolidBatcher();
    const sync = new BatchSync(b);
    sync.apply(sync.split([item('a', { texture: tex('k1') })], STYLE).batched, STYLE);
    b.flush();
    expect(faces(b).map((o) => o.look.map)).toEqual([undefined]);
  });
});

describe('the material of a textured bucket', () => {
  it('draws the image, and none for a flat class', () => {
    const b = new SolidBatcher();
    b.set({}, spec(tri(), look({ map: 'k1' })));
    b.flush();
    const out = faces(b)[0];
    const map = new THREE.Texture();
    const m = makeFaceMaterial(out, newDrawnMaps(map));
    expect(m.map).toBe(map);
    expect(m.color.getHexString()).toBe('ffffff');
    expect(makeFaceMaterial(out).map).toBeNull();
    expect(m.customProgramCacheKey()).toBe('batch-face');
  });
});
