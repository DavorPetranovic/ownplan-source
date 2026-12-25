/**
 * The vertex normals of imported glTF models (v127): kept from the file, three
 * bytes each, through welding, node transforms, a save and a placement, and
 * drawn as they are. Files and projects without them go on as before.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  decodeMesh,
  deserializeModel,
  emptyModel,
  encodeImportedPart,
  encodeMesh,
  importedBaseMesh,
  importedContentRev,
  importedOrientedParts,
  importedParts,
  serializeModel,
  type ImportedModel,
  type ImportedModelPart,
  type MeshData,
} from '../src/core/index';
import { octDecode, octEncode, packOct, unpackOct } from '../src/core/mesh/octNormals';
import { createBundle } from '../src/state/import3d/bundle';
import { loadGlb } from '../src/state/import3d/loadGlb';
import { flattenTexturedScene } from '../src/state/import3d/flatten';
import type { LoadedModel, LoadedModelPart } from '../src/state/import3d/importers';
import { buildLodClasses, type Placement } from '../src/render/scene3d/ImportedModels3D';
import { ImportedLodStore, joinByPosition } from '../src/render/scene3d/importedLod';

const unit = (v: number[]): number[] => v.map((x) => x / Math.hypot(...v));
const dot = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number): number => a[i] * b[j] + a[i + 1] * b[j + 1] + a[i + 2] * b[j + 2];

/** A scene of meshes through the importer, normals kept, 1 unit = 1 mm. */
const flat = (root: THREE.Object3D, yUpToZUp = false, keepNormals = true): Promise<LoadedModel> =>
  flattenTexturedScene(root, { unitScale: 1, yUpToZUp, keepNormals }, 1e-4);
const mesh = (g: THREE.BufferGeometry, change?: (m: THREE.Mesh) => void): THREE.Mesh => {
  const m = new THREE.Mesh(g, new THREE.MeshPhongMaterial({ name: 'a' }));
  change?.(m);
  return m;
};
const normalsOf = (p: LoadedModelPart): Float32Array => unpackOct(packOct(p.normals!));

/** The least agreement between the faces of a part and their normals: near 1 when each lies on its own side. */
const agreement = (m: MeshData, n: ArrayLike<number>): number => {
  let least = 1;
  const P = (i: number): THREE.Vector3 => new THREE.Vector3(m.positions[i * 3], m.positions[i * 3 + 1], m.positions[i * 3 + 2]);
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
    const g = P(b).sub(P(a)).cross(P(c).sub(P(a)));
    if (g.length() < 1e-9) continue;
    g.normalize();
    for (const v of [a, b, c]) least = Math.min(least, dot([g.x, g.y, g.z], 0, n, v * 3));
  }
  return least;
};

describe('a normal in three bytes', () => {
  it('is off by less than 0.06 degrees, and exact along the axes', () => {
    const codes = new Uint16Array(2);
    const out = [0, 0, 0];
    let worst = 1;
    for (let i = 0; i < 4000; i++) {
      const z = 1 - (2 * (i + 0.5)) / 4000;
      const a = i * 2.39996;
      const r = Math.sqrt(1 - z * z);
      const v = [r * Math.cos(a), r * Math.sin(a), z];
      octEncode(v[0] * 7, v[1] * 7, v[2] * 7, codes, 0);
      octDecode(codes[0], codes[1], out, 0);
      worst = Math.min(worst, dot(v, 0, out, 0));
      // A code read and written again is the same code.
      const again = new Uint16Array(2);
      octEncode(out[0], out[1], out[2], again, 0);
      expect([...again]).toEqual([...codes]);
    }
    expect((Math.acos(Math.min(1, worst)) * 180) / Math.PI).toBeLessThan(0.06);
    for (const v of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      octEncode(v[0], v[1], v[2], codes, 0);
      octDecode(codes[0], codes[1], out, 0);
      out.forEach((x, k) => expect(x).toBeCloseTo(v[k], 12));
    }
    expect(packOct(new Uint16Array(200))).toHaveLength(300);
  });
});

describe('the importer keeps normals', () => {
  it('welds on position and normal: a ball to one vertex a point, a box to three a corner', async () => {
    const ball = (await flat(mesh(new THREE.SphereGeometry(500, 24, 12).toNonIndexed()))).parts[0];
    expect(ball.mesh.positions.length / 3).toBe(11 * 24 + 2); // 11 rings of 24 and two poles
    const n = normalsOf(ball);
    for (let i = 0; i < n.length; i += 3) expect(dot(n, i, unit([...ball.mesh.positions.slice(i, i + 3)]), 0)).toBeGreaterThan(0.9999);
    const box = (await flat(mesh(new THREE.BoxGeometry(1000, 1000, 1000)))).parts[0];
    expect(box.mesh.positions.length / 3).toBe(24);
    expect(agreement(box.mesh, normalsOf(box))).toBeCloseTo(1, 6);
  });

  it('turns them with their node: a scale that differs by axis, a mirrored node, Y up to Z up', async () => {
    for (const [sx, sy, sz] of [[4, 1, 1], [-1, 1, 1], [-3, 1, 0.5], [-1, -1, -1]]) {
      for (const up of [false, true]) {
        const part = (await flat(mesh(new THREE.SphereGeometry(500, 48, 24), (m) => {
          m.scale.set(sx, sy, sz);
          m.rotation.set(0.3, 0.7, -0.4);
        }), up)).parts[0];
        const n = normalsOf(part);
        // Round a closed body every normal looks out, and the faces are wound the same way.
        for (let i = 0; i < n.length; i += 3) expect(dot(n, i, part.mesh.positions, i)).toBeGreaterThan(0);
        expect(agreement(part.mesh, n)).toBeGreaterThan(0.9);
      }
    }
  });

  it('winds a triangle to its normals, and gives a vertex whose normal does not read its face\'s', async () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 100, 0, 0, 0, 100, 0]), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, 0]), 3));
    const part = (await flat(mesh(g))).parts[0];
    expect(agreement(part.mesh, normalsOf(part))).toBeCloseTo(1, 6);
    expect(normalsOf(part)[2]).toBeCloseTo(-1, 6);
  });

  it('keeps chunks with and without normals apart, and other formats without', async () => {
    const bare = new THREE.PlaneGeometry(10, 10);
    bare.deleteAttribute('normal');
    const root = new THREE.Group().add(mesh(new THREE.PlaneGeometry(10, 10)), mesh(bare));
    root.children.forEach((m, i) => m.position.setX(i * 100));
    expect((await flat(root)).parts.map((p) => !!p.normals)).toEqual([true, false]);
    const other = (await flat(root, false, false)).parts;
    expect(other).toHaveLength(1);
    expect(other[0].normals).toBeUndefined();
    expect(encodeImportedPart(other[0]).mesh).not.toHaveProperty('normals');
  });

  it('reads them from a GLB', async () => {
    const tilt = unit([0.2, 0.1, 1]);
    const bin = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, ...tilt, ...tilt, ...tilt]);
    const json = {
      asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 } }] }],
      buffers: [{ byteLength: 72 }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 36 }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
        { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
      ],
    };
    const text = new TextEncoder().encode(JSON.stringify(json));
    const j = new Uint8Array(Math.ceil(text.length / 4) * 4).fill(0x20);
    j.set(text);
    const out = new Uint8Array(28 + j.length + 72);
    const dv = new DataView(out.buffer);
    [0x46546c67, 2, out.length, j.length, 0x4e4f534a].forEach((v, i) => dv.setUint32(i * 4, v, true));
    out.set(j, 20);
    dv.setUint32(20 + j.length, 72, true);
    dv.setUint32(24 + j.length, 0x004e4942, true);
    out.set(new Uint8Array(bin.buffer), 28 + j.length);
    const g = globalThis as Record<string, unknown>;
    g.self ??= globalThis;
    const part = (await loadGlb(out.buffer, createBundle([]))).parts[0];
    // (x, y, z) up Y is (x, -z, y) up Z.
    expect(dot(normalsOf(part), 0, [tilt[0], -tilt[2], tilt[1]], 0)).toBeGreaterThan(0.9999);
  });
});

/** A square of one part whose two triangles bend like a shallow dish, normals given. */
const dish = (): { mesh: MeshData; uvs: null; normals: Uint16Array } => {
  const positions = new Float32Array([0, 0, 0, 1000, 0, 0, 1000, 1000, 0, 0, 1000, 0]);
  const normals = new Uint16Array(8);
  [[-0.2, -0.2, 1], [0.2, -0.2, 1], [0.2, 0.2, 1], [-0.2, 0.2, 1]].forEach((v, i) => octEncode(v[0], v[1], v[2], normals, i * 2));
  return { mesh: { positions, indices: new Uint32Array([0, 1, 2, 0, 2, 3]) }, uvs: null, normals };
};
const modelWith = (part: ImportedModelPart, over: Partial<ImportedModel> = {}) => {
  const m = emptyModel();
  m.importedModelDefs.d = { id: 'd', fileName: 'x.glb', format: 'glb', parts: [part], rev: importedContentRev([part]) };
  m.importedModels.i = { id: 'i', name: 'x', defId: 'd', position: [0, 0], rotation: 0, ...over };
  return m;
};

describe('normals in the project', () => {
  it('join the rev only when set, come back from a save, and do not count when they do not fit', () => {
    const part = encodeImportedPart(dish());
    const plain = encodeImportedPart({ ...dish(), normals: null });
    expect(plain.mesh).not.toHaveProperty('normals');
    expect(plain.mesh).toEqual(encodeMesh(dish().mesh));
    expect(importedContentRev([part])).not.toBe(importedContentRev([plain]));
    const back = deserializeModel(serializeModel(modelWith(part)));
    const p = importedParts(back, back.importedModels.i)[0];
    expect(dot(p.normals!, 0, unit([-0.2, -0.2, 1]), 0)).toBeGreaterThan(0.9999);
    const cut = modelWith({ mesh: { ...part.mesh, normals: part.mesh.normals!.slice(0, 8) } });
    expect(importedParts(cut, cut.importedModels.i)[0].normals).toBeUndefined();
    expect(decodeMesh(part.mesh).indices).toHaveLength(6);
  });

  it('mirror and tilt with the placement; its size leaves them alone', () => {
    const m = modelWith(encodeImportedPart(dish()), { mirrored: true, tiltX: 0.5, tiltY: -0.3, scaleFactor: 3 });
    const p = importedOrientedParts(m, m.importedModels.i)[0];
    for (let i = 0; i < 12; i += 3) expect(Math.hypot(p.normals![i], p.normals![i + 1], p.normals![i + 2])).toBeCloseTo(1, 5);
    expect(agreement(p.mesh, p.normals!)).toBeGreaterThan(0.95);
  });

  it('do not split the body the drawings use', async () => {
    const box = encodeImportedPart((await flat(mesh(new THREE.BoxGeometry(1000, 1000, 1000)))).parts[0]);
    const m = modelWith(box);
    expect(decodeMesh(box.mesh).positions.length / 3).toBe(24);
    expect(importedBaseMesh(m, m.importedModels.i).positions.length / 3).toBe(8);
  });
});

describe('normals drawn', () => {
  const classOf = (part: ImportedModelPart, angle: number) => {
    const m = modelWith(part);
    const parts = importedOrientedParts(m, m.importedModels.i);
    const p = { id: 'i', parts, tris: 2, color: '#888888', metalness: 0, roughness: 0.9, position: [0, 0, 0], rotation: [0, 0, 0] } as Placement;
    return buildLodClasses([p], new Map([['i', 'box' as const]]), { simplified: () => parts, box: () => parts }, () => undefined, angle)[0].geom;
  };
  it('as the file has them at any smooth angle; made from the triangles when it has none', () => {
    const own = classOf(encodeImportedPart(dish()), 35);
    expect(own.index!.count).toBe(6);
    expect(own.getAttribute('normal').getX(0)).toBeCloseTo(unit([-0.2, -0.2, 1])[0], 3);
    const made = classOf(encodeImportedPart({ ...dish(), normals: null }), 35);
    expect(made.index).toBeNull();
    expect(made.getAttribute('normal').getX(0)).toBe(0);
  });

  it('the simplified level of a creased part is as light as before', async () => {
    const facets = new THREE.IcosahedronGeometry(500, 24);
    facets.computeVertexNormals(); // every vertex split
    const ball = (await flat(mesh(facets))).parts[0];
    const part = encodeImportedPart(ball);
    expect(joinByPosition(ball.mesh).positions.length).toBeLessThan(ball.mesh.positions.length / 3);
    const m = modelWith(part);
    const full = importedOrientedParts(m, m.importedModels.i);
    const lod = new ImportedLodStore();
    lod.simplified(full);
    await lod.idle();
    expect(lod.simplifiedTris(full)!).toBeLessThan(ball.mesh.indices.length / 3 / 4);
    expect(lod.simplified(full)![0].normals).toBeUndefined();
  });
});
