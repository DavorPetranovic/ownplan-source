/**
 * Drawing material textures (v116, step 3): the face coordinates of a body
 * (projectionUv.ts), the mapping matrix, the per-tile texture set
 * (materialMaps.tsx) and the draw plan of a textured solid.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { emptyModel, resolveLook, setMaterialTexture, updateMaterialTexture, type EmbeddedTexture, type SceneModel, type TextureSource } from '../src/core/index';
import { ensureProjectionUv, projectionUvs, textureMatrix, FLAT_COS } from '../src/render/scene3d/projectionUv';
import { MaterialMaps, materialMapSources } from '../src/render/scene3d/materialMapSet';
import { solidFlags } from '../src/render/scene3d/solidPlan';
import type { SolidBody } from '../src/render/scene3d/solidBody';

const src = (seed: string): TextureSource => ({ name: `${seed}.jpg`, image: { mime: 'image/jpeg', data: `${seed}QUJD`.repeat(40) }, px: [512, 256] });

/** A quad as two triangles (a, b, c) and (a, c, d). */
const quad = (a: number[], b: number[], c: number[], d: number[]): Float32Array => new Float32Array([...a, ...b, ...c, ...a, ...c, ...d]);

const uvAt = (uv: Float32Array, i: number): [number, number] => [uv[2 * i], uv[2 * i + 1]];

/** Rotate points about Z by `a`. */
const rotZ = (p: Float32Array, a: number): Float32Array => {
  const out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    out[i] = p[i] * Math.cos(a) - p[i + 1] * Math.sin(a);
    out[i + 1] = p[i] * Math.sin(a) + p[i + 1] * Math.cos(a);
    out[i + 2] = p[i + 2];
  }
  return out;
};

describe('projectionUvs', () => {
  it('lays a top face flat: u = x, v = y', () => {
    const uv = projectionUvs(quad([0, 0, 5], [1000, 0, 5], [1000, 500, 5], [0, 500, 5]));
    expect(uvAt(uv, 0)).toEqual([0, 0]);
    expect(uvAt(uv, 1)).toEqual([1000, 0]);
    expect(uvAt(uv, 2)).toEqual([1000, 500]);
  });

  it('mirrors a face that looks down, so the image reads right from below', () => {
    // Wound clockwise from above: the normal points down.
    const uv = projectionUvs(quad([0, 0, 0], [0, 500, 0], [1000, 500, 0], [1000, 0, 0]));
    expect(uvAt(uv, 1)).toEqual([0, -500]);
    expect(uvAt(uv, 2)).toEqual([1000, -500]);
  });

  it('runs u to the right and v up on a vertical face, seen from outside', () => {
    // A wall face looking along +X: seen from outside, +Y is to the right.
    const uv = projectionUvs(quad([7, 0, 0], [7, 2000, 0], [7, 2000, 3000], [7, 0, 3000]));
    expect(uvAt(uv, 0)).toEqual([0, 0]);
    expect(uvAt(uv, 1)).toEqual([2000, 0]);
    expect(uvAt(uv, 2)).toEqual([2000, 3000]);
  });

  it('does not stretch a wall at any angle in plan', () => {
    const face = quad([0, 0, 0], [0, 2000, 0], [0, 2000, 3000], [0, 0, 3000]);
    for (const deg of [0, 17, 30, 45, 60, 89, 135, 200, 315]) {
      const uv = projectionUvs(rotZ(face, (deg * Math.PI) / 180));
      const [u0, v0] = uvAt(uv, 0);
      const [u1, v1] = uvAt(uv, 1);
      const [u2, v2] = uvAt(uv, 2);
      expect(u1 - u0).toBeCloseTo(2000, 2);
      expect(v1 - v0).toBeCloseTo(0, 2);
      expect(u2 - u1).toBeCloseTo(0, 2);
      expect(v2 - v1).toBeCloseTo(3000, 2);
    }
  });

  it('runs v up the slope of a pitched face, at its true length', () => {
    // Rises 1000 over a 1000 run along +Y, facing -Y and up; 4000 long in X.
    const uv = projectionUvs(quad([0, 0, 0], [4000, 0, 0], [4000, 1000, 1000], [0, 1000, 1000]));
    const [u0, v0] = uvAt(uv, 0);
    const [u1, v1] = uvAt(uv, 1);
    const [u2, v2] = uvAt(uv, 2);
    expect(u1 - u0).toBeCloseTo(4000, 2);
    expect(v1 - v0).toBeCloseTo(0, 2);
    expect(u2 - u1).toBeCloseTo(0, 2);
    expect(v2 - v1).toBeCloseTo(Math.SQRT2 * 1000, 2);
  });

  it('keeps u to the right and v up on a face that slopes and looks down', () => {
    // A soffit: normal (0, -1, -1) / sqrt 2.
    const uv = projectionUvs(quad([0, 0, 0], [4000, 0, 0], [4000, -1000, 1000], [0, -1000, 1000]));
    const [u0, v0] = uvAt(uv, 0);
    const [u1, v1] = uvAt(uv, 1);
    const [u2, v2] = uvAt(uv, 2);
    expect(u1 - u0).toBeCloseTo(4000, 2);
    expect(v1 - v0).toBeCloseTo(0, 2);
    expect(u2 - u1).toBeCloseTo(0, 2);
    expect(v2 - v1).toBeCloseTo(Math.SQRT2 * 1000, 2);
  });

  it('never mirrors a vertical face, whichever way it looks', () => {
    // Each face is wound to look along `deg`; seen from outside, u must run to the viewer's right.
    for (const deg of [0, 90, 180, 270, 33, 211]) {
      const a = (deg * Math.PI) / 180;
      const uv = projectionUvs(rotZ(quad([500, 0, 0], [500, 2000, 0], [500, 2000, 3000], [500, 0, 3000]), a));
      expect(uvAt(uv, 1)[0] - uvAt(uv, 0)[0]).toBeCloseTo(2000, 2);
      expect(uvAt(uv, 2)[1] - uvAt(uv, 1)[1]).toBeCloseTo(3000, 2);
    }
  });

  it('gives the triangles of one face the same axes a kilometre from the origin', () => {
    // A wall face at site coordinates, turned 17 degrees, cut into a fan with narrow triangles
    // (a face around an opening), in float32 as the bodies store it.
    const a = (17 * Math.PI) / 180;
    const at = (s: number, z: number): number[] => [1e6 + s * Math.cos(a), 1e6 + s * Math.sin(a), z];
    const pts = [at(0, 0), at(6000, 0), at(6000, 3000), at(3001, 3000), at(3000, 3000), at(900, 2100), at(0, 3000)];
    const tris: number[] = [];
    for (let i = 1; i + 1 < pts.length; i++) tris.push(...pts[0], ...pts[i], ...pts[i + 1]);
    const uv = projectionUvs(new Float32Array(tris));
    // Every copy of a shared corner has one coordinate: no shift along the fan's edges.
    const seen = new Map<string, [number, number]>();
    const pos = new Float32Array(tris);
    for (let i = 0; i < pos.length / 3; i++) {
      const key = `${pos[3 * i]},${pos[3 * i + 1]},${pos[3 * i + 2]}`;
      const prev = seen.get(key);
      if (!prev) seen.set(key, uvAt(uv, i));
      else {
        expect(uvAt(uv, i)[0]).toBe(prev[0]);
        expect(uvAt(uv, i)[1]).toBe(prev[1]);
      }
    }
    expect(seen.size).toBe(pts.length);
  });

  it('is continuous across the triangles of one plane', () => {
    const uv = projectionUvs(rotZ(quad([0, 0, 0], [0, 2000, 0], [0, 2000, 3000], [0, 0, 3000]), 0.6));
    // Vertices 0 and 3 are both corner a; 2 and 4 both corner c.
    expect(uvAt(uv, 3)[0]).toBeCloseTo(uvAt(uv, 0)[0], 3);
    expect(uvAt(uv, 3)[1]).toBeCloseTo(uvAt(uv, 0)[1], 3);
    expect(uvAt(uv, 4)[0]).toBeCloseTo(uvAt(uv, 2)[0], 3);
    expect(uvAt(uv, 4)[1]).toBeCloseTo(uvAt(uv, 2)[1], 3);
  });

  it('treats a slight fall as flat, and takes the flat rule for indexed or planar geometry', () => {
    const fall = Math.tan(Math.acos(FLAT_COS) * 0.5) * 1000;
    const tilted = quad([0, 0, 0], [1000, 0, 0], [1000, 1000, fall], [0, 1000, fall]);
    expect(uvAt(projectionUvs(tilted), 2)).toEqual([1000, 1000]);
    const wall = quad([7, 0, 0], [7, 2000, 0], [7, 2000, 3000], [7, 0, 3000]);
    expect(uvAt(projectionUvs(wall, null, true), 2)).toEqual([7, 2000]);
    expect(uvAt(projectionUvs(wall, [0, 1, 2]), 2)).toEqual([7, 2000]);
  });

  it('survives a degenerate triangle', () => {
    const uv = projectionUvs(new Float32Array([1, 2, 3, 1, 2, 3, 1, 2, 3]));
    expect([...uv].every(Number.isFinite)).toBe(true);
  });
});

describe('ensureProjectionUv', () => {
  it('adds the attribute once and leaves an existing uv alone', () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(quad([0, 0, 0], [1000, 0, 0], [1000, 500, 0], [0, 500, 0]), 3));
    ensureProjectionUv(g);
    const uv = g.getAttribute('uv');
    expect(uv.count).toBe(6);
    expect(uv.getX(1)).toBe(1000);
    ensureProjectionUv(g);
    expect(g.getAttribute('uv')).toBe(uv);
    const own = new THREE.BufferGeometry();
    own.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    const kept = new THREE.BufferAttribute(new Float32Array(6), 2);
    own.setAttribute('uv', kept);
    ensureProjectionUv(own);
    expect(own.getAttribute('uv')).toBe(kept);
  });
});

describe('textureMatrix', () => {
  const apply = (m: number[], u: number, v: number): [number, number] => [m[0] * u + m[1] * v + m[2], m[3] * u + m[4] * v + m[5]];

  it('covers one repeat per size, with image v running down', () => {
    const m = textureMatrix({ size: [1000, 500], rotation: 0, offset: [0, 0] });
    expect(apply(m, 1000, 0)[0]).toBeCloseTo(1);
    expect(apply(m, 1000, 0)[1]).toBeCloseTo(0);
    const [u, v] = apply(m, 0, 500);
    expect(u).toBeCloseTo(0);
    expect(v).toBeCloseTo(-1);
  });

  it('shifts the image along its own axes', () => {
    const m = textureMatrix({ size: [1000, 500], rotation: 0, offset: [250, 100] });
    // The image origin now sits at face point (250, 100).
    const [u, v] = apply(m, 250, 100);
    expect(u).toBeCloseTo(0);
    expect(v).toBeCloseTo(0);
  });

  it('turns the image anticlockwise on the face', () => {
    const m = textureMatrix({ size: [1000, 1000], rotation: Math.PI / 2, offset: [0, 0] });
    // After a quarter turn the image's width axis points up the face.
    const [u, v] = apply(m, 0, 1000);
    expect(u).toBeCloseTo(1);
    expect(v).toBeCloseTo(0);
  });
});

/** A lease that hands out one texture per image object, or none until it is "made". */
const fakeLease = (ready = true) => {
  const made = new Map<EmbeddedTexture, THREE.Texture>();
  const log: string[] = [];
  return {
    log,
    made,
    lease: {
      begin: () => void log.push('begin'),
      end: () => void log.push('end'),
      get: (tex: EmbeddedTexture) => {
        log.push('get');
        if (!ready) return null;
        let t = made.get(tex);
        if (!t) made.set(tex, (t = new THREE.Texture()));
        return t;
      },
    },
  };
};

const textured = (): SceneModel => {
  const m = emptyModel();
  for (const id of ['a', 'b', 'c']) m.materials[id] = { id, name: id, color: '#808080', roughness: 0.5, metalness: 0 };
  setMaterialTexture(m, 'a', src('one'));
  setMaterialTexture(m, 'b', src('one'));
  updateMaterialTexture(m, 'b', { rotation: 1 });
  setMaterialTexture(m, 'c', src('one'));
  return m;
};

describe('materialMapSources and MaterialMaps', () => {
  it('leases one image per look, inside one pass', () => {
    const m = textured();
    const f = fakeLease();
    const sources = materialMapSources(m, f.lease);
    // a and c draw alike (one look); b has its own mapping; all three share one image.
    expect(sources.size).toBe(2);
    expect(f.made.size).toBe(1);
    expect(f.log[0]).toBe('begin');
    expect(f.log[f.log.length - 1]).toBe('end');
    expect(f.log.filter((x) => x === 'get').length).toBe(2);
  });

  it('holds nothing until a level is made', () => {
    expect(materialMapSources(textured(), fakeLease(false).lease).size).toBe(0);
  });

  it('gives each look a clone carrying its mapping over the shared image', () => {
    const m = textured();
    const f = fakeLease();
    const maps = new MaterialMaps();
    expect(maps.commit(materialMapSources(m, f.lease))).toBe(true);
    const a = maps.get(resolveLook(m, 'a').texture!.key)!;
    const b = maps.get(resolveLook(m, 'b').texture!.key)!;
    const base = [...f.made.values()][0];
    expect(a).not.toBe(base);
    expect(a.source).toBe(base.source);
    expect(b.source).toBe(base.source);
    expect(a).not.toBe(b);
    expect(a.matrixAutoUpdate).toBe(false);
    expect(a.matrix.elements).not.toEqual(b.matrix.elements);
    expect(maps.get(resolveLook(m, 'c').texture!.key)).toBe(a);
    expect(maps.get(null)).toBeNull();
    expect(maps.get('nothing')).toBeNull();
  });

  it('keeps a clone while its look and image stand, and tells its readers of a change only', () => {
    const m = textured();
    const f = fakeLease();
    const maps = new MaterialMaps();
    let calls = 0;
    maps.subscribe(() => calls++);
    maps.commit(materialMapSources(m, f.lease));
    expect(calls).toBe(1);
    const keyA = resolveLook(m, 'a').texture!.key;
    const a = maps.get(keyA)!;
    let disposed = 0;
    a.addEventListener('dispose', () => disposed++);
    expect(maps.commit(materialMapSources(m, f.lease))).toBe(false);
    expect(calls).toBe(1);
    expect(maps.get(keyA)).toBe(a);
    // A mapping edit is a new look under a new key; its readers are told.
    updateMaterialTexture(m, 'a', { size: [250, 125] });
    updateMaterialTexture(m, 'c', { size: [250, 125] });
    expect(maps.commit(materialMapSources(m, f.lease))).toBe(true);
    expect(calls).toBe(2);
    expect(maps.get(keyA)).toBeNull();
    expect(maps.get(resolveLook(m, 'a').texture!.key)).not.toBeNull();
    // A look that goes with nothing to take its clone: the clone is disposed.
    delete m.materials.a;
    delete m.materials.c;
    maps.commit(materialMapSources(m, f.lease));
    expect(disposed).toBe(1);
  });

  it('hands a clone on when only the mapping changed, and uploads nothing again', () => {
    const m = textured();
    delete m.materials.b;
    delete m.materials.c;
    const f = fakeLease();
    const maps = new MaterialMaps();
    maps.commit(materialMapSources(m, f.lease));
    const base = [...f.made.values()][0];
    // Cloning must not mark the shared image as changed (three would upload it again).
    expect(base.source.version).toBe(0);
    const before = maps.get(resolveLook(m, 'a').texture!.key)!;
    let disposed = 0;
    before.addEventListener('dispose', () => disposed++);
    const elements = [...before.matrix.elements];
    updateMaterialTexture(m, 'a', { rotation: 0.3 });
    expect(maps.commit(materialMapSources(m, f.lease))).toBe(true);
    const after = maps.get(resolveLook(m, 'a').texture!.key)!;
    expect(after).toBe(before);
    expect(disposed).toBe(0);
    expect([...after.matrix.elements]).not.toEqual(elements);
    expect(base.source.version).toBe(0);
    expect(maps.size).toBe(1);
  });

  it('replaces the clone when the store hands out another level, and disposes all on dispose', () => {
    const m = textured();
    const f = fakeLease();
    const maps = new MaterialMaps();
    maps.commit(materialMapSources(m, f.lease));
    const key = resolveLook(m, 'a').texture!.key;
    const before = maps.get(key)!;
    f.made.clear(); // the store now hands out a different texture for the image
    maps.commit(materialMapSources(m, f.lease));
    const after = maps.get(key)!;
    expect(after).not.toBe(before);
    let disposed = 0;
    after.addEventListener('dispose', () => disposed++);
    maps.dispose();
    expect(disposed).toBe(1);
    expect(maps.size).toBe(0);
  });
});

describe('the draw plan of a solid with a map of its own', () => {
  const body = { geom: new THREE.BufferGeometry(), edgePoints: [[0, 0, 0], [1, 0, 0]] } as unknown as SolidBody;
  const style = { faceStyle: 'by-material' as const, edges: true, edgeWidth: 1, shadows: false };

  it('with a map of its own draws its own faces in the by-material style and batches its outline', () => {
    const f = solidFlags({ body, color: '#fff', mapOn: true }, style, true, true);
    expect(f.batchFaces).toBe(false);
    expect(f.batchEdges).toBe(true);
    expect(f.fullyBatched).toBe(false);
  });

  it('batches in full in the white style (no image is drawn there)', () => {
    expect(solidFlags({ body, color: '#fff', mapOn: true }, { ...style, faceStyle: 'white' }, true, true).fullyBatched).toBe(true);
  });
});
