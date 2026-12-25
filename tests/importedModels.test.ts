/**
 * Imported external 3D models (v61; def/instance split v62): mesh codec round
 * trip, the oriented-mesh memo contract (the user-mandated split: move /
 * plan-rotate must NOT re-key the plan projection; tilt / scale / mirror
 * must), footprint placement, transformSelection semantics (incl. the mirror
 * composition), def sharing + migration + orphan pruning, and the format
 * loaders end-to-end on minimal in-memory fixtures.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  encodeMesh,
  decodeMesh,
  decodeUvs,
  weldMeshes,
  importedContentRev,
  importedParts,
  importedBaseMesh,
  importedOrientedMesh,
  importedOrientedParts,
  transformSelection,
  emptySelectionRefs,
  importedFootprint,
  pruneImportedModelDefs,
  type EmbeddedTexture,
  type ImportedModel,
  type ImportedModelDef,
  type ImportedModelPart,
  type MeshData,
  type SceneModel,
} from '../src/core/index';
import { cloneAndTransform } from '../src/core/clipboard';
import { LEVEL_0_ID } from '../src/core/index';
import { deserializeModel, serializeModel } from '../src/core/persistence/serialize';
import { hlrKey } from '../src/render/projection/hlr';
import { loadGlb } from '../src/state/import3d/loadGlb';
import { loadStl } from '../src/state/import3d/loadStl';
import { loadObj } from '../src/state/import3d/loadObj';
import { load3ds } from '../src/state/import3d/load3ds';
import { loadFbx } from '../src/state/import3d/loadFbx';
import { createBundle, expandFiles } from '../src/state/import3d/bundle';
import { importModelFiles } from '../src/state/import3d/importers';
import { zipSync } from 'three/examples/jsm/libs/fflate.module.js';

/** A loader context over the given companion files (empty = bare import). */
const ctxOf = (entries: { name: string; bytes: Uint8Array }[] = []) => createBundle(entries);

/** A 1000-mm axis-aligned cube with base corner at the origin. */
const cubeMesh = (): MeshData => {
  const p: number[] = [];
  for (const z of [0, 1000]) for (const y of [0, 1000]) for (const x of [0, 1000]) p.push(x, y, z);
  // Vertex order: index = x + 2y + 4z (bits). Faces as quads split into tris.
  const quads = [
    [0, 2, 3, 1], // bottom (z=0)
    [4, 5, 7, 6], // top (z=1000)
    [0, 1, 5, 4], // front (y=0)
    [2, 6, 7, 3], // back
    [0, 4, 6, 2], // left (x=0)
    [1, 3, 7, 5], // right
  ];
  const idx: number[] = [];
  for (const [a, b, c, d] of quads) idx.push(a, b, c, a, c, d);
  return { positions: new Float32Array(p), indices: new Uint32Array(idx) };
};

/** A model holding one def (cube by default) + one placement referencing it. */
const makeModel = (
  over: Partial<ImportedModel> = {},
  parts?: ImportedModelPart[],
  textures?: EmbeddedTexture[],
): { m: SceneModel; im: ImportedModel; def: ImportedModelDef } => {
  const m = emptyModel();
  const p = parts ?? [{ mesh: encodeMesh(cubeMesh()) }];
  const def: ImportedModelDef = {
    id: 'imdef-test',
    fileName: 'cube.glb',
    format: 'glb',
    parts: p,
    ...(textures ? { textures } : {}),
    rev: importedContentRev(p, textures),
  };
  m.importedModelDefs[def.id] = def;
  const im: ImportedModel = {
    id: 'imodel-test',
    name: 'Test cube',
    defId: def.id,
    position: [0, 0],
    rotation: 0,
    ...over,
  };
  m.importedModels[im.id] = im;
  return { m, im, def };
};

describe('mesh codec', () => {
  it('round-trips positions and indices exactly', () => {
    const mesh = cubeMesh();
    const out = decodeMesh(encodeMesh(mesh));
    expect([...out.positions]).toEqual([...mesh.positions]);
    expect([...out.indices]).toEqual([...mesh.indices]);
  });

  it('rejects corrupt data', () => {
    expect(() => decodeMesh({ positions: 'AAA', indices: '!!!' })).toThrow();
  });
});

describe('oriented-mesh memo contract', () => {
  it('returns the IDENTICAL arrays across moves and plan rotations (projection stays cached)', () => {
    const { m, im } = makeModel();
    const a = importedOrientedMesh(m, im);
    // The store's commit() deep-clones the whole model every edit, so the
    // record AND its def are new OBJECTS with equal content after any commit —
    // the rev-keyed decode cache is what keeps identity stable.
    const m2 = structuredClone(m);
    const moved: ImportedModel = { ...m2.importedModels[im.id], position: [5000, -2000], rotation: Math.PI / 3 };
    const b = importedOrientedMesh(m2, moved);
    expect(b).toBe(a); // same object → same hlrKey, zero recompute, no re-decode
    expect(hlrKey([b])).toBe(hlrKey([a]));
  });

  it('re-keys under tilt, scale, and mirror; different orients COEXIST in the cache', () => {
    const { m, im } = makeModel();
    const base = importedOrientedMesh(m, im);
    const tilted = importedOrientedMesh(m, { ...im, tiltX: Math.PI / 6 });
    expect(hlrKey([tilted])).not.toBe(hlrKey([base]));
    const scaled = importedOrientedMesh(m, { ...im, scaleFactor: 2 });
    expect(hlrKey([scaled])).not.toBe(hlrKey([base]));
    const mirrored = importedOrientedMesh(m, { ...im, mirrored: true });
    expect(hlrKey([mirrored])).not.toBe(hlrKey([base]));
    // Per-base orient LRU: many placements of ONE def with different tilts must
    // not evict each other (a single-slot cache thrashed here).
    expect(importedOrientedMesh(m, { ...im, tiltX: Math.PI / 6 })).toBe(tilted);
    expect(importedOrientedMesh(m, { ...im, scaleFactor: 2 })).toBe(scaled);
  });

  it('bakes tiltX correctly: the cube leans, height enters Y', () => {
    const { m, im } = makeModel({ tiltX: Math.PI / 2 });
    const tilted = importedOrientedMesh(m, im);
    // 90 deg about X: (x, y, z) → (x, −z, y); the old +Z top lands at y = −1000.
    let minY = Infinity;
    for (let i = 1; i < tilted.positions.length; i += 3) minY = Math.min(minY, tilted.positions[i]);
    expect(minY).toBeCloseTo(-1000, 3);
  });

  it('mirror flips X and re-reverses winding (orientation stays outward)', () => {
    const { m, im } = makeModel({ mirrored: true });
    const out = importedOrientedMesh(m, im);
    const src = importedBaseMesh(m, im);
    expect(out.positions[0]).toBeCloseTo(-src.positions[0], 6);
    // Triangle (a,b,c) became (a,c,b).
    expect(out.indices[1]).toBe(src.indices[2]);
    expect(out.indices[2]).toBe(src.indices[1]);
  });
});

describe('importedFootprint', () => {
  it('places the hull by rotation then position', () => {
    const { m, im } = makeModel({ position: [10000, 500], rotation: Math.PI / 2 });
    const ring = importedFootprint(m, im);
    // 1000-cube plan square rotated 90 deg CCW about the origin → x in [−1000, 0],
    // then translated.
    const xs = ring.map((p) => p[0]);
    const ys = ring.map((p) => p[1]);
    expect(Math.min(...xs)).toBeCloseTo(9000, 3);
    expect(Math.max(...xs)).toBeCloseTo(10000, 3);
    expect(Math.min(...ys)).toBeCloseTo(500, 3);
    expect(Math.max(...ys)).toBeCloseTo(1500, 3);
  });
});

describe('transformSelection on imported models', () => {
  const refs = (id: string) => ({ ...emptySelectionRefs(), importedModelIds: [id] });

  it('translate slides the position only', () => {
    const { m, im } = makeModel({ position: [100, 200] });
    transformSelection(m, refs(im.id), { kind: 'translate', dx: 50, dy: -70 });
    expect(im.position).toEqual([150, 130]);
    expect(im.rotation).toBe(0);
  });

  it('rotate composes the heading and orbits the position about the pivot', () => {
    const { m, im } = makeModel({ position: [1000, 0], rotation: Math.PI / 6 });
    transformSelection(m, refs(im.id), { kind: 'rotate', pivot: [0, 0], deg: 90 });
    expect(im.position[0]).toBeCloseTo(0, 6);
    expect(im.position[1]).toBeCloseTo(1000, 6);
    expect(im.rotation).toBeCloseTo(Math.PI / 6 + Math.PI / 2, 9);
  });

  it('mirror reflects the origin, toggles the flag, and re-aims the heading', () => {
    const { m, im } = makeModel({ position: [1000, 0] });
    // Mirror across the vertical line x = 0 (phi = pi/2): rotation 0 → 2phi + pi ≡ 0 (mod 2pi).
    transformSelection(m, refs(im.id), { kind: 'mirror', a: [0, 0], b: [0, 1] });
    expect(im.position[0]).toBeCloseTo(-1000, 6);
    expect(im.mirrored).toBe(true);
    const norm = ((im.rotation % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    expect(norm).toBeCloseTo(0, 9);
    // A second mirror across the same line is an exact involution.
    transformSelection(m, refs(im.id), { kind: 'mirror', a: [0, 0], b: [0, 1] });
    expect(im.position[0]).toBeCloseTo(1000, 6);
    expect(im.mirrored).toBeUndefined();
  });

  it('mirror across the X axis composes to a pure vertical flip of the footprint', () => {
    const { m, im } = makeModel({ position: [0, 0] });
    const before = importedFootprint(m, im);
    transformSelection(m, refs(im.id), { kind: 'mirror', a: [0, 0], b: [1, 0] });
    const after = importedFootprint(m, im);
    const key = (ring: [number, number][]) =>
      ring
        .map(([x, y]) => `${Math.round(x)},${Math.round(y)}`)
        .sort()
        .join(';');
    expect(key(after as [number, number][])).toBe(
      key(before.map(([x, y]) => [x, -y]) as [number, number][]),
    );
  });
});

describe('copy / paste (cloneAndTransform) — def sharing', () => {
  it('move-copy clones the PLACEMENT only; the def is shared, not duplicated', () => {
    const { m, im } = makeModel(
      { position: [1000, 2000], rotation: 0.5 },
      [{ mesh: encodeMesh(cubeMesh()), texture: 0, alpha: 'mask' }],
      [{ mime: 'image/png', data: 'AAAA' }],
    );
    const pasted = cloneAndTransform(
      m,
      { ...emptySelectionRefs(), importedModelIds: [im.id] },
      { kind: 'translate', dx: 500, dy: -500 },
      LEVEL_0_ID,
    );
    expect(pasted.importedModelIds).toHaveLength(1);
    const clone = m.importedModels[pasted.importedModelIds[0]];
    expect(clone.id).not.toBe(im.id);
    expect(clone.defId).toBe(im.defId); // shared payload — the whole point
    expect(Object.keys(m.importedModelDefs)).toHaveLength(1);
    expect(clone.position).toEqual([1500, 1500]);
    expect(clone.rotation).toBe(0.5);
    // The original stayed put.
    expect(m.importedModels[im.id].position).toEqual([1000, 2000]);
    expect(Object.keys(m.importedModels)).toHaveLength(2);
  });

  it('N copies cost ~one payload in the serialized save', () => {
    const { m, im } = makeModel();
    const one = serializeModel(m).length;
    for (let i = 0; i < 9; i++) {
      cloneAndTransform(
        m,
        { ...emptySelectionRefs(), importedModelIds: [im.id] },
        { kind: 'translate', dx: (i + 1) * 2000, dy: 0 },
        LEVEL_0_ID,
      );
    }
    expect(Object.keys(m.importedModels)).toHaveLength(10);
    expect(Object.keys(m.importedModelDefs)).toHaveLength(1);
    const ten = serializeModel(m).length;
    expect(ten).toBeLessThan(one * 1.5); // placements are ~bytes, not payloads
  });
});

describe('persistence + v62 migration', () => {
  it('defaults the collections empty on older files and round-trips def + placement', () => {
    const legacy = JSON.parse(serializeModel(emptyModel()));
    delete legacy.importedModels;
    delete legacy.importedModelDefs;
    const loaded = deserializeModel(JSON.stringify(legacy));
    expect(loaded.importedModels).toEqual({});
    expect(loaded.importedModelDefs).toEqual({});

    const { m, im, def } = makeModel();
    const back = deserializeModel(serializeModel(m));
    expect(back.importedModelDefs[def.id].fileName).toBe('cube.glb');
    expect(back.importedModels[im.id].defId).toBe(def.id);
    const mesh = decodeMesh(back.importedModelDefs[def.id].parts[0].mesh);
    expect([...mesh.positions]).toEqual([...cubeMesh().positions]);
  });

  it('migrates v61 records embedding parts: mints a def, dedupes identical content', () => {
    const m = emptyModel();
    const raw = JSON.parse(serializeModel(m));
    const parts = [{ mesh: encodeMesh(cubeMesh()) }];
    // Two v61-shaped placements, EACH embedding the full payload (the shape
    // that blew past the online save limit), plus the pre-texture single-mesh.
    raw.importedModels = {
      a: { id: 'a', name: 'One', fileName: 'cube.glb', format: 'glb', parts, position: [0, 0], rotation: 0 },
      b: { id: 'b', name: 'Two', fileName: 'cube.glb', format: 'glb', parts, position: [9, 9], rotation: 1 },
      c: { id: 'c', name: 'Old', fileName: 'old.glb', format: 'glb', mesh: encodeMesh(cubeMesh()), position: [5, 5], rotation: 0 },
    };
    const back = deserializeModel(JSON.stringify(raw));
    const defs = Object.values(back.importedModelDefs);
    // a+b share content → ONE def; c (single-mesh wrap, same cube payload)
    // hashes to the same wrapped parts → also dedupes onto it.
    expect(defs).toHaveLength(1);
    for (const id of ['a', 'b', 'c']) {
      const rec = back.importedModels[id];
      expect(rec.defId).toBe(defs[0].id);
      expect(rec.parts).toBeUndefined();
      expect(rec.mesh).toBeUndefined();
    }
    expect(back.importedModels.b.position).toEqual([9, 9]);
  });

  it('prunes a def when its last placement is deleted', () => {
    const { m, im } = makeModel();
    delete m.importedModels[im.id];
    pruneImportedModelDefs(m);
    expect(Object.keys(m.importedModelDefs)).toHaveLength(0);
  });
});

describe('textured parts', () => {
  /** Two 1000-mm quads sharing the edge x=1000, each its own textured part
   *  with distinct UVs — the union must weld the shared edge back together. */
  const quad = (x0: number): { mesh: MeshData; uvs: Float32Array } => ({
    mesh: {
      positions: new Float32Array([x0, 0, 0, x0 + 1000, 0, 0, x0 + 1000, 1000, 0, x0, 1000, 0]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    },
    uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
  });
  const texturedModel = () =>
    makeModel(
      {},
      [
        { mesh: encodeMesh(quad(0).mesh, quad(0).uvs), texture: 0 },
        { mesh: encodeMesh(quad(1000).mesh, quad(1000).uvs), texture: 1 },
      ],
      [
        { mime: 'image/png', data: 'AAAA' },
        { mime: 'image/png', data: 'BBBB' },
      ],
    );

  it('round-trips alpha mode + sampler wrap through persistence and the decode cache', () => {
    const { m, im } = makeModel(
      {},
      [{ mesh: encodeMesh(quad(0).mesh, quad(0).uvs), texture: 0, alpha: 'mask' }],
      [{ mime: 'image/png', data: 'AAAA', wrap: 'clamp' }],
    );
    const back = deserializeModel(serializeModel(m));
    const def = back.importedModelDefs[back.importedModels[im.id].defId];
    expect(def.parts[0].alpha).toBe('mask');
    expect(def.textures?.[0].wrap).toBe('clamp');
    expect(importedParts(back, back.importedModels[im.id])[0].alpha).toBe('mask');
    expect(importedOrientedParts(m, { ...im, tiltX: 0.3 })[0].alpha).toBe('mask');
  });

  it('round-trips UVs through the codec', () => {
    const { mesh, uvs } = quad(0);
    const enc = encodeMesh(mesh, uvs);
    expect([...(decodeUvs(enc) as Float32Array)]).toEqual([...uvs]);
    expect(decodeUvs(encodeMesh(mesh))).toBeNull();
  });

  it('welds the union across part seams (shared edge fuses; parts stay split)', () => {
    const { m, im } = texturedModel();
    const union = importedBaseMesh(m, im);
    expect(union.positions.length / 3).toBe(6); // 8 part vertices − 2 welded
    expect(union.indices.length).toBe(12);
    const parts = importedParts(m, im);
    expect(parts).toHaveLength(2);
    expect(parts[0].uvs).not.toBeNull();
    expect(parts[0].texture).toBe(0);
    expect(parts[1].texture).toBe(1);
  });

  it('weldMeshes drops degenerate triangles collapsed by the weld', () => {
    const sliver: MeshData = {
      positions: new Float32Array([0, 0, 0, 1000, 0, 0, 1000, 0.0000001, 0]),
      indices: new Uint32Array([0, 1, 2]),
    };
    expect(weldMeshes([sliver]).indices.length).toBe(0);
  });

  it('keeps identity + UVs through the oriented-parts bake, flips winding on mirror', () => {
    const { m, im } = texturedModel();
    const plain = importedOrientedParts(m, im);
    const m2 = structuredClone(m);
    expect(plain).toBe(importedOrientedParts(m2, m2.importedModels[im.id])); // memo across commit clones
    const mirrored = importedOrientedParts(m, { ...im, mirrored: true });
    expect(mirrored[0].uvs).toBe(plain[0].uvs); // UVs ride along untouched
    expect(mirrored[0].mesh.positions[0]).toBeCloseTo(-plain[0].mesh.positions[0], 6);
    expect(mirrored[0].mesh.indices[1]).toBe(plain[0].mesh.indices[2]);
    // The oriented UNION also stays memoised for the projection.
    expect(importedOrientedMesh(m, im)).toBe(importedOrientedMesh(m2, m2.importedModels[im.id]));
  });
});

// --- GLB loader ------------------------------------------------------------

/** Build a minimal single-triangle GLB (embedded binary buffer) in memory. */
const tinyGlb = (positions: number[], indices: number[]): ArrayBuffer => {
  const posBytes = new Uint8Array(new Float32Array(positions).buffer);
  const idxBytes = new Uint8Array(new Uint16Array(indices).buffer);
  const idxOffset = Math.ceil(posBytes.length / 4) * 4;
  const binLength = Math.ceil((idxOffset + idxBytes.length) / 4) * 4;
  const bin = new Uint8Array(binLength);
  bin.set(posBytes, 0);
  bin.set(idxBytes, idxOffset);

  const vCount = positions.length / 3;
  const mins = [0, 1, 2].map((k) =>
    Math.min(...Array.from({ length: vCount }, (_, i) => positions[i * 3 + k])),
  );
  const maxs = [0, 1, 2].map((k) =>
    Math.max(...Array.from({ length: vCount }, (_, i) => positions[i * 3 + k])),
  );
  const json = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: vCount, type: 'VEC3', min: mins, max: maxs },
      { bufferView: 1, componentType: 5123, count: indices.length, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes.length },
      { buffer: 0, byteOffset: idxOffset, byteLength: idxBytes.length },
    ],
    buffers: [{ byteLength: binLength }],
  });
  const jsonBytes = new TextEncoder().encode(json);
  const jsonPadded = new Uint8Array(Math.ceil(jsonBytes.length / 4) * 4).fill(0x20);
  jsonPadded.set(jsonBytes, 0);

  const total = 12 + 8 + jsonPadded.length + 8 + bin.length;
  const out = new ArrayBuffer(total);
  const dv = new DataView(out);
  const u8 = new Uint8Array(out);
  dv.setUint32(0, 0x46546c67, true); // 'glTF'
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonPadded.length, true);
  dv.setUint32(16, 0x4e4f534a, true); // 'JSON'
  u8.set(jsonPadded, 20);
  dv.setUint32(20 + jsonPadded.length, bin.length, true);
  dv.setUint32(24 + jsonPadded.length, 0x004e4942, true); // 'BIN'
  u8.set(bin, 28 + jsonPadded.length);
  return out;
};

describe('loadGlb', () => {
  it('parses, scales metres → mm, and remaps Y-up → Z-up', async () => {
    // A triangle standing in glTF's XY plane, 1 m tall in +Y (its up axis).
    const { parts, textures } = await loadGlb(tinyGlb([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]), ctxOf());
    expect(textures).toEqual([]);
    expect(parts).toHaveLength(1);
    const { mesh, uvs } = parts[0];
    expect(uvs).toBeNull(); // untextured import drops UVs
    expect(mesh.indices.length).toBe(3);
    expect(mesh.positions.length).toBe(9);
    // (0,1,0)_glTF (up) → (0, 0, 1000)_model (up, mm).
    const zs = [mesh.positions[2], mesh.positions[5], mesh.positions[8]];
    expect(Math.max(...zs)).toBeCloseTo(1000, 3);
    const xs = [mesh.positions[0], mesh.positions[3], mesh.positions[6]];
    expect(Math.max(...xs)).toBeCloseTo(1000, 3);
  });

  it('rejects files with no triangles', async () => {
    await expect(loadGlb(tinyGlb([0, 0, 0], []), ctxOf())).rejects.toThrow();
  });
});

describe('loadStl / loadObj', () => {
  it('parses ascii STL 1:1 Z-up and welds the facet soup', async () => {
    // Two facets sharing an edge — unwelded that's 6 vertices, welded 4.
    const stl = `solid t
facet normal 0 0 1
 outer loop
  vertex 0 0 0
  vertex 100 0 0
  vertex 0 100 0
 endloop
endfacet
facet normal 0 0 1
 outer loop
  vertex 100 0 0
  vertex 100 100 0
  vertex 0 100 0
 endloop
endfacet
endsolid t`;
    const { parts } = await loadStl(new TextEncoder().encode(stl).buffer as ArrayBuffer, ctxOf());
    const mesh = parts[0].mesh;
    expect(mesh.indices.length).toBe(6);
    expect(mesh.positions.length / 3).toBe(4); // welded: shared edge vertices merged
    // Z-up 1:1 — no remap, no scaling.
    const xs = [0, 1, 2, 3].map((i) => mesh.positions[i * 3]);
    expect(Math.max(...xs)).toBeCloseTo(100, 3);
  });

  it('parses OBJ with the Y-up remap', async () => {
    const obj = `v 0 0 0
v 1000 0 0
v 0 500 0
f 1 2 3`;
    const { parts } = await loadObj(new TextEncoder().encode(obj).buffer as ArrayBuffer, ctxOf());
    const mesh = parts[0].mesh;
    expect(mesh.indices.length).toBe(3);
    // OBJ y=500 (up) → model z=500.
    const zs = [0, 1, 2].map((i) => mesh.positions[i * 3 + 2]);
    expect(Math.max(...zs)).toBeCloseTo(500, 3);
  });

  it('resolves a companion .mtl from the bundle (untextured materials)', async () => {
    const obj = `mtllib tri.mtl
v 0 0 0
v 1000 0 0
v 0 500 0
usemtl red
f 1 2 3`;
    const mtl = `newmtl red
Kd 1 0 0`;
    const ctx = ctxOf([{ name: 'exports/tri.mtl', bytes: new TextEncoder().encode(mtl) }]);
    const { parts, textures } = await loadObj(new TextEncoder().encode(obj).buffer as ArrayBuffer, ctx);
    expect(textures).toEqual([]); // Kd-only material → no texture pool entries
    expect(parts).toHaveLength(1);
    expect(parts[0].mesh.indices.length).toBe(3);
  });
});

describe('load3ds', () => {
  /** Minimal binary 3DS: main → editor → object("tri") → mesh → verts + faces. */
  const tiny3ds = (): ArrayBuffer => {
    const chunk = (id: number, payload: Uint8Array): Uint8Array => {
      const out = new Uint8Array(6 + payload.length);
      const dv = new DataView(out.buffer);
      dv.setUint16(0, id, true);
      dv.setUint32(2, out.length, true);
      out.set(payload, 6);
      return out;
    };
    const cat = (...arrs: Uint8Array[]): Uint8Array => {
      const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
      let o = 0;
      for (const a of arrs) {
        out.set(a, o);
        o += a.length;
      }
      return out;
    };
    // 4110: u16 count + count × 3 floats — a triangle 1000mm across, 500 tall in Z.
    const verts = new Uint8Array(2 + 3 * 12);
    const vv = new DataView(verts.buffer);
    vv.setUint16(0, 3, true);
    [0, 0, 0, 1000, 0, 0, 0, 0, 500].forEach((n, i) => vv.setFloat32(2 + i * 4, n, true));
    // 4120: u16 count + per face 4 × u16 (a, b, c, flags).
    const faces = new Uint8Array(2 + 8);
    const fv = new DataView(faces.buffer);
    fv.setUint16(0, 1, true);
    [0, 1, 2, 0].forEach((n, i) => fv.setUint16(2 + i * 2, n, true));
    const mesh = chunk(0x4100, cat(chunk(0x4110, verts), chunk(0x4120, faces)));
    const objName = new Uint8Array([0x74, 0x72, 0x69, 0]); // "tri\0"
    const object = chunk(0x4000, cat(objName, mesh));
    const editor = chunk(0x3d3d, object);
    const main = chunk(0x4d4d, editor);
    return main.buffer.slice(main.byteOffset, main.byteOffset + main.byteLength) as ArrayBuffer;
  };

  it('parses Z-up 1:1 (no remap, no scaling)', async () => {
    const { parts, textures } = await load3ds(tiny3ds(), ctxOf());
    expect(textures).toEqual([]);
    expect(parts).toHaveLength(1);
    const mesh = parts[0].mesh;
    expect(mesh.indices.length).toBe(3);
    const zs = [0, 1, 2].map((i) => mesh.positions[i * 3 + 2]);
    expect(Math.max(...zs)).toBeCloseTo(500, 3); // Z stays Z
    const xs = [0, 1, 2].map((i) => mesh.positions[i * 3]);
    expect(Math.max(...xs)).toBeCloseTo(1000, 3); // 1:1 units
  });
});

describe('loadFbx', () => {
  /** Minimal ASCII FBX 7.3: one triangle geometry connected to one model. */
  const tinyFbxText = `; FBX 7.3.0 project file
FBXHeaderExtension:  {
	FBXHeaderVersion: 1003
	FBXVersion: 7300
}
GlobalSettings:  {
	Version: 1000
	Properties70:  {
		P: "UnitScaleFactor", "double", "Number", "",1
	}
}
Objects:  {
	Geometry: 140, "Geometry::tri", "Mesh" {
		Vertices: *9 {
			a: 0,0,0,100,0,0,0,100,0
		}
		PolygonVertexIndex: *3 {
			a: 0,1,-3
		}
		GeometryVersion: 124
	}
	Model: 141, "Model::tri", "Mesh" {
		Version: 232
		Properties70:  {
		}
	}
}
Connections:  {
	C: "OO",140,141
	C: "OO",141,0
}
`;

  it('parses ascii FBX with cm → mm scaling and the Y-up remap', async () => {
    const { parts, textures } = await loadFbx(
      new TextEncoder().encode(tinyFbxText).buffer as ArrayBuffer,
      ctxOf(),
    );
    expect(textures).toEqual([]);
    expect(parts).toHaveLength(1);
    const mesh = parts[0].mesh;
    expect(mesh.indices.length).toBe(3);
    // FBX y=100 (cm, up) → model z = 100 × 10 = 1000 mm.
    const zs = [0, 1, 2].map((i) => mesh.positions[i * 3 + 2]);
    expect(Math.max(...zs)).toBeCloseTo(1000, 2);
  });
});

describe('importModelFiles (bundle entry)', () => {
  const objText = `v 0 0 0
v 1000 0 0
v 0 500 0
f 1 2 3`;

  it('imports a zip of an export folder (model + companions)', async () => {
    const zipped = zipSync({
      'export/tri.obj': new TextEncoder().encode(objText),
      'export/readme.txt': new TextEncoder().encode('hi'),
    });
    const file = new File([zipped as unknown as BlobPart], 'export.zip');
    const imported = await importModelFiles([file]);
    expect(imported.format).toBe('obj');
    expect(imported.fileName).toBe('tri.obj');
    expect(imported.parts[0].mesh.indices.length).toBe(3);
  });

  it('rejects a selection without any model file', async () => {
    const file = new File([new TextEncoder().encode('hi') as unknown as BlobPart], 'readme.txt');
    await expect(importModelFiles([file])).rejects.toThrow(/No supported 3D model/);
  });

  it('expandFiles flattens zips and keeps loose files', async () => {
    const zipped = zipSync({ 'a/tex.png': new Uint8Array([1, 2, 3]) });
    const entries = await expandFiles([
      new File([zipped as unknown as BlobPart], 'bundle.zip'),
      new File([new TextEncoder().encode(objText) as unknown as BlobPart], 'tri.obj'),
    ]);
    expect(entries.map((e) => e.name).sort()).toEqual(['a/tex.png', 'tri.obj']);
  });
});
