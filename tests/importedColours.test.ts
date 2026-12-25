/**
 * Imported part colours: an untextured surface of an imported model (car
 * paint, glass, trim) draws in its source material's colour and opacity
 * instead of the placement's grey Ownplan material.
 * - flatten: chunks bucket by look (texture, alpha, colour, opacity); one look
 *   merges, a loader stand-in material keeps no colour;
 * - the colour is captured as sRGB hex out of three's linear working space;
 * - the FBX loader path: DiffuseColor and Opacity arrive on the parts;
 * - 3DS colour bytes are sRGB (not encoded twice); opacity counts only for a
 *   blending material (glTF OPAQUE / MASK ignore alpha); an opacity under the
 *   floor imports opaque and is counted;
 * - the def rev keys on colour (coloured and uncoloured imports never dedup)
 *   and stays the same for parts without one (old saves keep their revs);
 * - persistence (model JSON, parts saves, clipboard, replicate) keeps the fields;
 * - LOD: the simplified level keeps each part's colour, the box takes the
 *   area-weighted average;
 * - an old save without colours draws through the placement's material.
 */
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  emptyModel,
  emptySelectionRefs,
  encodeMesh,
  encodeImportedPart,
  importedContentRev,
  importedOrientedParts,
  importedOutlineMesh,
  importedOrientedMesh,
  importedPartColor,
  importedParts,
  LEVEL_0_ID,
  type ImportedModel,
  type ImportedModelDef,
  type ImportedModelPart,
  type MeshData,
  type OrientedPart,
} from '../src/core/index';
import { cloneInto, collectClipboard } from '../src/core/clipboard';
import { deserializeModel, serializeModel } from '../src/core/persistence/serialize';
import { assembleFrame, decodeEntries, encodeSaveFrame, readFrame, splitSave } from '@core/persistence/saveParts';
import { replicateModel } from '../src/core/stress/replicate';
import { colorToHex, flattenTexturedScene, materialLook, materialOpacity, OPACITY_FLOOR, quantizeOpacity } from '../src/state/import3d/flatten';
import { load3ds } from '../src/state/import3d/load3ds';
import { loadGlb } from '../src/state/import3d/loadGlb';
import { loadFbx } from '../src/state/import3d/loadFbx';
import { loadObj } from '../src/state/import3d/loadObj';
import { createBundle } from '../src/state/import3d/bundle';
import { boxColorOfParts, ImportedLodStore } from '../src/render/scene3d/importedLod';
import { projectOf } from './helpers/tenfold';

/** A unit-ish quad at height z, as a three mesh (two triangles). */
const quadGeometry = (z: number): THREE.BufferGeometry => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, z, 10, 0, z, 10, 10, z, 0, 10, z]), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
};

const srgb = (r: number, g: number, b: number): THREE.Color => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);

const OPTS = { unitScale: 1, yUpToZUp: false };

/** A quad mesh (two triangles) at height z, for defs built by hand. */
const quad = (z: number, size = 1000): MeshData => ({
  positions: new Float32Array([0, 0, z, size, 0, z, size, size, z, 0, size, z]),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
});

const modelWith = (parts: ImportedModelPart[]) => {
  const m = emptyModel();
  const def: ImportedModelDef = { id: 'imdef-c', fileName: 'car.fbx', format: 'fbx', parts, rev: importedContentRev(parts) };
  m.importedModelDefs[def.id] = def;
  const im: ImportedModel = { id: 'imodel-c', name: 'Car', defId: def.id, position: [0, 0], rotation: 0 };
  m.importedModels[im.id] = im;
  return { m, im, def };
};

const COLOURED: ImportedModelPart[] = [
  { mesh: encodeMesh(quad(0)), color: '#002f68' },
  { mesh: encodeMesh(quad(500)), color: '#373737', opacity: 0.6 },
  { mesh: encodeMesh(quad(900)) },
];

describe('colour capture', () => {
  it('writes three colours as sRGB hex (out of the linear working space)', () => {
    const paint = srgb(0, 0.1843, 0.4078);
    expect(paint.r).toBeCloseTo(0, 6);
    expect(paint.g).toBeLessThan(0.1843); // stored linear
    expect(colorToHex(paint)).toBe('#002f68');
    expect(colorToHex(srgb(0.808, 0.824, 0.835))).toBe('#ced2d5');
    expect(colorToHex(new THREE.Color(0xffffff))).toBe('#ffffff');
  });

  it('quantizes opacity to 2 decimals and clamps it', () => {
    expect(quantizeOpacity(0.6049)).toBe(0.6);
    expect(quantizeOpacity(0.215)).toBe(0.22);
    expect(quantizeOpacity(1.2)).toBe(1);
    expect(quantizeOpacity(-1)).toBe(0);
  });

  it('reads a material look: colour always, opacity only below 1, nothing from a loader stand-in', () => {
    expect(materialLook(new THREE.MeshPhongMaterial({ color: srgb(0, 0.1843, 0.4078) }))).toEqual({ color: '#002f68' });
    expect(materialLook(new THREE.MeshPhongMaterial({ color: srgb(0.216, 0.216, 0.216), opacity: 0.6, transparent: true }))).toEqual({ color: '#373737', opacity: 0.6 });
    expect(materialLook(new THREE.MeshPhongMaterial({ name: THREE.Loader.DEFAULT_MATERIAL_NAME, color: 0xcccccc }))).toEqual({});
    expect(materialLook(undefined)).toEqual({});
  });
});

describe('flattenTexturedScene buckets by look', () => {
  it('splits untextured geometry by colour and opacity, merging equal looks, and a see-through one by its material', async () => {
    const root = new THREE.Group();
    const paint = new THREE.MeshPhongMaterial({ name: 'paint', color: srgb(0, 0.1843, 0.4078) });
    const paint2 = new THREE.MeshPhongMaterial({ name: 'paint-copy', color: srgb(0, 0.1843, 0.4078) }); // same look, other material
    const glass = new THREE.MeshPhongMaterial({ name: 'glass', color: srgb(0.216, 0.216, 0.216), opacity: 0.6, transparent: true });
    const glassNear = new THREE.MeshPhongMaterial({ name: 'glass2', color: srgb(0.216, 0.216, 0.216), opacity: 0.601, transparent: true });
    const sheer = new THREE.MeshPhongMaterial({ name: 'sheer', color: srgb(0.216, 0.216, 0.216), opacity: 0.6, transparent: true });
    glassNear.name = glass.name;
    const fallback = new THREE.MeshPhongMaterial({ name: THREE.Loader.DEFAULT_MATERIAL_NAME, color: 0xcccccc });
    root.add(new THREE.Mesh(quadGeometry(0), paint));
    root.add(new THREE.Mesh(quadGeometry(20), paint2));
    root.add(new THREE.Mesh(quadGeometry(40), glass));
    root.add(new THREE.Mesh(quadGeometry(60), glassNear));
    root.add(new THREE.Mesh(quadGeometry(70), sheer));
    root.add(new THREE.Mesh(quadGeometry(80), fallback));
    const { parts, textures } = await flattenTexturedScene(root, OPTS, 1e-3);
    expect(textures).toEqual([]);
    const looks = parts.map((p) => ({ color: p.color, opacity: p.opacity, tris: p.mesh.indices.length / 3 }));
    expect(looks).toEqual([
      { color: '#002f68', opacity: undefined, tris: 4 }, // both paint quads, one part
      { color: '#373737', opacity: 0.6, tris: 4 }, // 0.6 and 0.601 quantize together
      { color: '#373737', opacity: 0.6, tris: 2 }, // another material: it may be cloth
      { color: undefined, opacity: undefined, tris: 2 }, // the stand-in keeps the placement material
    ]);
    for (const p of parts) expect(p.uvs).toBeNull();
  });

  it('splits a multi-material mesh per group look', async () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 0, 0, 5, 10, 0, 5]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3, 0, 1, 5, 0, 5, 4]);
    g.addGroup(0, 6, 0);
    g.addGroup(6, 6, 1);
    const mesh = new THREE.Mesh(g, [new THREE.MeshPhongMaterial({ color: 0xff0000 }), new THREE.MeshPhongMaterial({ color: 0x00ff00 })]);
    const { parts } = await flattenTexturedScene(mesh, OPTS, 1e-3);
    expect(parts.map((p) => p.color)).toEqual(['#ff0000', '#00ff00']);
  });

  it('honours a loader-specific source test (an OBJ usemtl without MTL keeps no colour)', async () => {
    const obj = `v 0 0 0\nv 1000 0 0\nv 0 500 0\nusemtl nowhere\nf 1 2 3`;
    const bare = await loadObj(new TextEncoder().encode(obj).buffer as ArrayBuffer, createBundle([]));
    expect(bare.parts.map((p) => p.color)).toEqual([undefined]);
    const withMtl = `mtllib tri.mtl\n${obj.replace('nowhere', 'red')}`;
    const ctx = createBundle([{ name: 'tri.mtl', bytes: new TextEncoder().encode('newmtl red\nKd 1 0 0\nd 0.5') }]);
    const red = await loadObj(new TextEncoder().encode(withMtl).buffer as ArrayBuffer, ctx);
    expect(red.parts.map((p) => [p.color, p.opacity])).toEqual([['#ff0000', 0.5]]);
  });
});

describe('loadFbx colours', () => {
  /** ASCII FBX 7.3: three triangles; paint, glass (Opacity 0.6) and one with no material. */
  const fbx = `; FBX 7.3.0 project file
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
	Geometry: 140, "Geometry::a", "Mesh" {
		Vertices: *9 {
			a: 0,0,0,100,0,0,0,100,0
		}
		PolygonVertexIndex: *3 {
			a: 0,1,-3
		}
		GeometryVersion: 124
	}
	Geometry: 240, "Geometry::b", "Mesh" {
		Vertices: *9 {
			a: 0,0,50,100,0,50,0,100,50
		}
		PolygonVertexIndex: *3 {
			a: 0,1,-3
		}
		GeometryVersion: 124
	}
	Geometry: 340, "Geometry::c", "Mesh" {
		Vertices: *9 {
			a: 0,0,90,100,0,90,0,100,90
		}
		PolygonVertexIndex: *3 {
			a: 0,1,-3
		}
		GeometryVersion: 124
	}
	Model: 141, "Model::a", "Mesh" {
		Version: 232
		Properties70:  {
		}
	}
	Model: 241, "Model::b", "Mesh" {
		Version: 232
		Properties70:  {
		}
	}
	Model: 341, "Model::c", "Mesh" {
		Version: 232
		Properties70:  {
		}
	}
	Material: 150, "Material::paint", "" {
		Version: 102
		ShadingModel: "phong"
		MultiLayer: 0
		Properties70:  {
			P: "DiffuseColor", "Color", "", "A",0,0.1843,0.4078
			P: "Opacity", "double", "Number", "",1
		}
	}
	Material: 250, "Material::glass", "" {
		Version: 102
		ShadingModel: "phong"
		MultiLayer: 0
		Properties70:  {
			P: "DiffuseColor", "Color", "", "A",0.216,0.216,0.216
			P: "TransparencyFactor", "double", "Number", "",0.4
			P: "Opacity", "double", "Number", "",0.6
		}
	}
}
Connections:  {
	C: "OO",140,141
	C: "OO",141,0
	C: "OO",150,141
	C: "OO",240,241
	C: "OO",241,0
	C: "OO",250,241
	C: "OO",340,341
	C: "OO",341,0
}
`;

  it('carries DiffuseColor (sRGB hex) and Opacity onto the parts; no material keeps no colour', async () => {
    const { parts } = await loadFbx(new TextEncoder().encode(fbx).buffer as ArrayBuffer, createBundle([]));
    const looks = parts.map((p) => [p.color, p.opacity]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(looks).toEqual([
      ['#002f68', undefined],
      ['#373737', 0.6],
      [undefined, undefined],
    ]);
  });
});

// --- Minimal binary writers for the 3DS and GLB loader paths ---------------

/** A 3DS chunk: id (u16), length (u32, header included), body. */
const chunk3ds = (id: number, ...body: Uint8Array[]): Uint8Array => {
  const len = 6 + body.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(len);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, id, true);
  dv.setUint32(2, len, true);
  let o = 6;
  for (const b of body) {
    out.set(b, o);
    o += b.length;
  }
  return out;
};
const cstr = (s: string): Uint8Array => new Uint8Array([...new TextEncoder().encode(s), 0]);
const u16s = (...v: number[]): Uint8Array => {
  const b = new Uint8Array(v.length * 2);
  const dv = new DataView(b.buffer);
  v.forEach((x, i) => dv.setUint16(i * 2, x, true));
  return b;
};
const f32s = (...v: number[]): Uint8Array => {
  const b = new Uint8Array(v.length * 4);
  const dv = new DataView(b.buffer);
  v.forEach((x, i) => dv.setFloat32(i * 4, x, true));
  return b;
};

/** One triangle under one material whose diffuse is a COLOR_24 chunk of these display bytes. */
const make3ds = (rgb: [number, number, number]): ArrayBuffer => {
  const mat = chunk3ds(0xafff, chunk3ds(0xa000, cstr('paint')), chunk3ds(0xa020, chunk3ds(0x0011, new Uint8Array(rgb))));
  const pts = chunk3ds(0x4110, u16s(3), f32s(0, 0, 0, 100, 0, 0, 0, 100, 0));
  const faces = chunk3ds(0x4120, u16s(1), u16s(0, 1, 2, 0), chunk3ds(0x4130, cstr('paint'), u16s(1), u16s(0)));
  const obj = chunk3ds(0x4000, cstr('tri'), chunk3ds(0x4100, pts, faces));
  return chunk3ds(0x4d4d, chunk3ds(0x3d3d, mat, obj)).buffer.slice(0) as ArrayBuffer;
};

/** A GLB holding one triangle painted by `material`. */
const makeGlb = (material: Record<string, unknown>): ArrayBuffer => {
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const idx = new Uint16Array([0, 1, 2, 0]);
  const bin = new Uint8Array(pos.byteLength + idx.byteLength);
  bin.set(new Uint8Array(pos.buffer), 0);
  bin.set(new Uint8Array(idx.buffer), pos.byteLength);
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    materials: [material],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 6 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
  };
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jb = new Uint8Array(text.length + ((4 - (text.length % 4)) % 4)).fill(0x20);
  jb.set(text);
  const total = 12 + 8 + jb.length + 8 + bin.length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jb.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jb, 20);
  dv.setUint32(20 + jb.length, bin.length, true);
  dv.setUint32(24 + jb.length, 0x004e4942, true);
  out.set(bin, 28 + jb.length);
  return out.buffer;
};

describe('3DS colours', () => {
  it('reads COLOR_24 diffuse bytes as sRGB: bytes 00 2f 68 store #002f68 (not encoded twice)', async () => {
    const r = await load3ds(make3ds([0x00, 0x2f, 0x68]), createBundle([]));
    expect(r.parts.map((p) => p.color)).toEqual(['#002f68']);
    const white = await load3ds(make3ds([0xce, 0xd2, 0xd5]), createBundle([]));
    expect(white.parts[0].color).toBe('#ced2d5');
  });
});

describe('opacity follows the blend mode', () => {
  it('glTF OPAQUE and MASK ignore baseColorFactor alpha; BLEND keeps it', async () => {
    const red = { pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 0.5] } };
    const looks = async (material: Record<string, unknown>) =>
      (await loadGlb(makeGlb({ name: 'm', ...material }), createBundle([]))).parts.map((p) => [p.color, p.opacity]);
    expect(await looks(red)).toEqual([['#ff0000', undefined]]);
    expect(await looks({ ...red, alphaMode: 'MASK' })).toEqual([['#ff0000', undefined]]);
    expect(await looks({ ...red, alphaMode: 'BLEND' })).toEqual([['#ff0000', 0.5]]);
  });

  it('an opacity under the floor imports opaque and is counted (MTL Tr written as opacity)', async () => {
    const obj = `mtllib a.mtl\nv 0 0 0\nv 1000 0 0\nv 0 500 0\nusemtl red\nf 1 2 3`;
    const load = (mtl: string) =>
      loadObj(new TextEncoder().encode(obj).buffer as ArrayBuffer, createBundle([{ name: 'a.mtl', bytes: new TextEncoder().encode(mtl) }]));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const faint = await load('newmtl red\nKd 1 0 0\nd 1\nTr 1');
    expect(faint.parts.map((p) => [p.color, p.opacity])).toEqual([['#ff0000', undefined]]);
    expect(faint.faintOpacity).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    // At the floor the glass is kept, and nothing is counted.
    const kept = await load(`newmtl red\nKd 1 0 0\nd ${OPACITY_FLOOR}`);
    expect(kept.parts.map((p) => p.opacity)).toEqual([OPACITY_FLOOR]);
    expect(kept.faintOpacity).toBeUndefined();
  });

  it('a material reads as glass only when the loader made it blend (transparent)', () => {
    expect(materialOpacity(new THREE.MeshStandardMaterial({ opacity: 0.5 }))).toEqual({});
    expect(materialOpacity(new THREE.MeshStandardMaterial({ opacity: 0.5, transparent: true }))).toEqual({ opacity: 0.5 });
    expect(materialOpacity(new THREE.MeshStandardMaterial({ opacity: 0.01, transparent: true }))).toEqual({ faint: true });
    expect(materialOpacity(new THREE.MeshStandardMaterial({ transparent: true }))).toEqual({});
  });
});

describe('def rev', () => {
  /** The rev formula before colours (FNV-1a), for the stays-the-same check. */
  const oldRev = (parts: ImportedModelPart[]): string => {
    let h = 0x811c9dc5;
    const fnv = (s: string) => {
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
      }
    };
    for (const p of parts) {
      fnv(p.mesh.positions);
      fnv(p.mesh.indices);
      fnv(p.mesh.uvs ?? '');
      fnv(`|${p.texture ?? -1}|${p.alpha ?? ''};`);
    }
    return h.toString(36);
  };

  it('keys on colour and opacity, and stays the same for parts without them', () => {
    const plain: ImportedModelPart[] = [{ mesh: encodeMesh(quad(0)) }, { mesh: encodeMesh(quad(5)), texture: 0, alpha: 'mask' }];
    expect(importedContentRev(plain)).toBe(oldRev(plain));
    const blue = [{ ...plain[0], color: '#002f68' }, plain[1]];
    const red = [{ ...plain[0], color: '#680000' }, plain[1]];
    const glass = [{ ...plain[0], color: '#002f68', opacity: 0.6 }, plain[1]];
    const revs = new Set([importedContentRev(plain), importedContentRev(blue), importedContentRev(red), importedContentRev(glass)]);
    expect(revs.size).toBe(4);
  });

  it('encodeImportedPart keeps colour, and opacity only below 1', () => {
    const mesh = quad(0);
    expect(encodeImportedPart({ mesh, uvs: null, color: '#002f68', opacity: 0.6 })).toMatchObject({ color: '#002f68', opacity: 0.6 });
    expect(encodeImportedPart({ mesh, uvs: null, color: '#002f68', opacity: 1 })).not.toHaveProperty('opacity');
    expect(encodeImportedPart({ mesh, uvs: null })).not.toHaveProperty('color');
  });
});

describe('persistence keeps colours', () => {
  it('round-trips through the model JSON and the decode cache', () => {
    const { m, im } = modelWith(COLOURED);
    const back = deserializeModel(serializeModel(m));
    const def = back.importedModelDefs['imdef-c'];
    expect(def.parts.map((p) => [p.color, p.opacity])).toEqual([
      ['#002f68', undefined],
      ['#373737', 0.6],
      [undefined, undefined],
    ]);
    expect(def.rev).toBe(importedContentRev(COLOURED));
    const parts = importedParts(back, back.importedModels[im.id]);
    expect(parts.map((p) => p.color)).toEqual(['#002f68', '#373737', undefined]);
    expect(importedOrientedParts(back, { ...back.importedModels[im.id], tiltX: 0.2, mirrored: true }).map((p) => [p.color, p.opacity])).toEqual([
      ['#002f68', undefined],
      ['#373737', 0.6],
      [undefined, undefined],
    ]);
  });

  it('round-trips through a parts save (split, frame, assemble)', async () => {
    const { m } = modelWith(COLOURED);
    const root = projectOf(JSON.parse(serializeModel(m)));
    const split = await splitSave(root);
    const back = assembleFrame(await decodeEntries(readFrame(await encodeSaveFrame(split)), true)) as { models: { s1: { importedModelDefs: Record<string, ImportedModelDef> } } };
    expect(back.models.s1.importedModelDefs['imdef-c'].parts.map((p) => [p.color, p.opacity ?? null])).toEqual([
      ['#002f68', null],
      ['#373737', 0.6],
      [undefined, null],
    ]);
  });

  it('copy / paste into another model keeps the def colours; a coloured import never dedups onto an uncoloured one', () => {
    const { m, im } = modelWith(COLOURED);
    const data = collectClipboard(m, { ...emptySelectionRefs(), importedModelIds: [im.id] }, LEVEL_0_ID);
    const plainParts = COLOURED.map((p) => ({ mesh: p.mesh }));
    const target = modelWith(plainParts).m;
    // The same geometry imported before colours, under another def id (another session).
    target.importedModelDefs['imdef-old'] = { ...target.importedModelDefs['imdef-c'], id: 'imdef-old' };
    delete target.importedModelDefs['imdef-c'];
    target.importedModels['imodel-c'].defId = 'imdef-old';
    cloneInto(target, data, LEVEL_0_ID);
    const defs = Object.values(target.importedModelDefs);
    expect(defs).toHaveLength(2); // different revs: the coloured def came along
    const coloured = defs.find((d) => d.parts.some((p) => p.color));
    expect(coloured?.parts.map((p) => p.color)).toEqual(['#002f68', '#373737', undefined]);
  });

  it('replicate keeps the def colours', () => {
    const { m } = modelWith(COLOURED);
    const big = replicateModel(m, 3);
    for (const def of Object.values(big.importedModelDefs)) expect(def.parts.map((p) => p.opacity)).toEqual([undefined, 0.6, undefined]);
  });
});

describe('drawing', () => {
  it('a part draws in its colour, white under a texture, else the placement material', () => {
    expect(importedPartColor({ color: '#002f68' }, false, '#94a3b8')).toBe('#002f68');
    expect(importedPartColor({ color: '#002f68' }, true, '#94a3b8')).toBe('#ffffff');
    expect(importedPartColor({}, false, '#94a3b8')).toBe('#94a3b8');
  });

  it('an old save without colours loads unchanged and draws through its material', () => {
    const plain: ImportedModelPart[] = [{ mesh: encodeMesh(quad(0)) }];
    const { m, im } = modelWith(plain);
    const raw = JSON.parse(serializeModel(m));
    raw.importedModels[im.id].materialId = 'mat-x';
    const back = deserializeModel(JSON.stringify(raw));
    const parts = importedParts(back, back.importedModels[im.id]);
    expect(parts[0]).not.toHaveProperty('color');
    expect(parts[0]).not.toHaveProperty('opacity');
    expect(back.importedModelDefs['imdef-c'].rev).toBe(importedContentRev(plain));
    expect(importedPartColor(parts[0], false, '#123456')).toBe('#123456');
  });

  it('leaves translucent parts out of the crease outline', () => {
    const { m, im } = modelWith(COLOURED);
    const outline = importedOutlineMesh(m, im);
    expect(outline.indices.length / 3).toBe(4); // the paint and the uncoloured quad, not the glass
    const opaque = modelWith([COLOURED[0], COLOURED[2]]);
    expect(importedOutlineMesh(opaque.m, opaque.im)).toBe(importedOrientedMesh(opaque.m, opaque.im));
  });
});

describe('levels of detail keep colours', () => {
  it('the simplified level carries each part colour and opacity', async () => {
    const parts: OrientedPart[] = [
      { mesh: quad(0), uvs: null, color: '#002f68' },
      { mesh: quad(500), uvs: null, color: '#373737', opacity: 0.6 },
      { mesh: quad(900), uvs: null },
    ];
    const store = new ImportedLodStore(null);
    expect(store.simplified(parts)).toBeNull();
    await store.idle();
    const simple = store.simplified(parts)!;
    expect(simple.map((p) => [p.color, p.opacity])).toEqual([
      ['#002f68', undefined],
      ['#373737', 0.6],
      [undefined, undefined],
    ]);
  });

  it('the box draws in the area-weighted average colour (glass by its opacity, uncoloured as mid grey)', () => {
    const store = new ImportedLodStore(null);
    const blueOnly: OrientedPart[] = [{ mesh: quad(0), uvs: null, color: '#002f68' }];
    expect(store.box(blueOnly)![0].color).toBe('#002f68');
    // A big white panel and a small black one: the average leans white.
    const avg = boxColorOfParts([
      { mesh: quad(0, 3000), color: '#ffffff' },
      { mesh: quad(0, 1000), color: '#000000' },
    ])!;
    const v = parseInt(avg.slice(1, 3), 16);
    expect(v).toBeGreaterThan(200);
    expect(avg.slice(1, 3)).toBe(avg.slice(3, 5));
    // Glass at opacity 0 does not count at all.
    expect(boxColorOfParts([
      { mesh: quad(0), color: '#ff0000' },
      { mesh: quad(0), color: '#0000ff', opacity: 0 },
    ])).toBe('#ff0000');
    // No coloured part: the box keeps the placement material, as before.
    expect(boxColorOfParts([{ mesh: quad(0) }])).toBeUndefined();
    expect(store.box([{ mesh: quad(0), uvs: null }])![0]).not.toHaveProperty('color');
  });
});
