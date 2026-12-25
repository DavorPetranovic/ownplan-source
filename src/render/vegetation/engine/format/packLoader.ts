/**
 * Reads a plant pack: checks the manifest, fetches the binaries, and cuts the
 * texture strips into mip levels. Every refusal names the plant and the field.
 */
import {
  MESH_VERTEX_STRIDE,
  PACK_VERSION,
  VOXEL_STRIDE,
  type FetchBytes,
  type PackTexture,
  type PlantAsset,
  type PlantManifest,
} from '../types';

export type TextureLevel = PlantAsset['textures'][number]['levels'][number];
/** Turns one stored strip into its mip levels. Replaceable where there is no ImageBitmap. */
export type DecodeStrip = (bytes: ArrayBuffer, texture: PackTexture) => Promise<TextureLevel[]>;

const KINDS = ['tree', 'shrub', 'plant', 'grass'];
const ROLES = ['wood', 'leaf', 'flower'];
/** A cell index is one byte per axis. */
const MAX_RES = 256;

type Json = Record<string, unknown>;

/** Check a parsed manifest and return it typed. Throws with the first problem found. */
export function parseManifest(json: unknown): PlantManifest {
  const m = json as Json;
  const id = typeof m?.id === 'string' && m.id ? m.id : '(no id)';
  const fail = (what: string): never => {
    throw new Error(`plant pack ${id}: ${what}`);
  };
  const num = (v: unknown, name: string, min = -Infinity, max = Infinity): number => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
      fail(`${name} is ${JSON.stringify(v)}, expected a number${min > -Infinity ? ` from ${min}` : ''}${max < Infinity ? ` to ${max}` : ''}`);
    }
    return v as number;
  };
  const int = (v: unknown, name: string, min = 0, max = Infinity): number => {
    if (!Number.isInteger(num(v, name, min, max))) fail(`${name} is ${String(v)}, expected a whole number`);
    return v as number;
  };
  const vec = (v: unknown, name: string, min = -Infinity): number[] => {
    if (!Array.isArray(v) || v.length !== 3) fail(`${name} is not a list of three numbers`);
    (v as unknown[]).forEach((x, i) => num(x, `${name}[${i}]`, min));
    return v as number[];
  };
  const list = (v: unknown, name: string): Json[] => {
    if (!Array.isArray(v)) fail(`${name} is not a list`);
    return v as Json[];
  };
  const file = (v: unknown, name: string) => {
    if (typeof v !== 'string' || !v) fail(`${name} is missing`);
  };

  if (!m || typeof m !== 'object') fail('the manifest is not an object');
  if (id === '(no id)') fail('id is missing');
  if (m.version !== PACK_VERSION) fail(`version ${String(m.version)} is not supported (this engine reads ${PACK_VERSION})`);
  if (!KINDS.includes(m.kind as string)) fail(`kind ${JSON.stringify(m.kind)} is not one of ${KINDS.join(', ')}`);
  num(m.heightMm, 'heightMm', 1);
  num(m.baseRadiusMm, 'baseRadiusMm', 0);
  num(m.crownRadiusMm, 'crownRadiusMm', 0);
  if (m.mipAlpha !== undefined) num(m.mipAlpha, 'mipAlpha', -0.5, 1);
  if (m.selfSun !== undefined) num(m.selfSun, 'selfSun', 0, 4);
  const bounds = (m.boundsMm ?? {}) as Json;
  const min = vec(bounds.min, 'boundsMm.min');
  const max = vec(bounds.max, 'boundsMm.max');
  for (let i = 0; i < 3; i++) if (!(max[i] >= min[i])) fail(`boundsMm is inside out on axis ${'xyz'[i]}`);
  vec(m.voxelOriginMm, 'voxelOriginMm');

  const textures = list(m.textures, 'textures');
  textures.forEach((t, i) => {
    const at = `textures[${i}]`;
    file(t.file, `${at}.file`);
    const w = int(t.width, `${at}.width`, 1);
    const h = int(t.height, `${at}.height`, 1);
    const levels = list(t.levels, `${at}.levels`);
    if (levels.length === 0) fail(`${at} has no levels`);
    // Width and height are the strip's; level 0 gives the size of the picture itself.
    const w0 = int(levels[0].width, `${at}.levels[0].width`, 1, w);
    const h0 = int(levels[0].height, `${at}.levels[0].height`, 1, h);
    let tall = 0;
    levels.forEach((l, k) => {
      const lw = Math.max(1, w0 >> k);
      const lh = Math.max(1, h0 >> k);
      if (l.width !== lw || l.height !== lh) {
        fail(`${at}.levels[${k}] is ${String(l.width)} x ${String(l.height)}, expected ${lw} x ${lh}`);
      }
      tall += lh;
    });
    if (w0 !== w || tall !== h) fail(`${at} is ${w} x ${h}, its levels add up to ${w0} x ${tall}`);
  });

  const materials = list(m.materials, 'materials');
  materials.forEach((x, i) => {
    const at = `materials[${i}]`;
    if (!ROLES.includes(x.role as string)) fail(`${at}.role ${JSON.stringify(x.role)} is not one of ${ROLES.join(', ')}`);
    int(x.texture, `${at}.texture`, -1, textures.length - 1);
    vec(x.color, `${at}.color`, 0);
    num(x.alphaCutoff, `${at}.alphaCutoff`, 0, 1);
    num(x.roughness, `${at}.roughness`, 0, 1);
    num(x.translucency, `${at}.translucency`, 0, 1);
    if (x.leafMm !== undefined) num(x.leafMm, `${at}.leafMm`, 0);
  });

  const lods = new Set<number>();
  list(m.meshes, 'meshes').forEach((x, i) => {
    const at = `meshes[${i}]`;
    const lod = int(x.lod, `${at}.lod`, 0, 1);
    if (lods.has(lod)) fail(`${at} repeats lod ${lod}`);
    lods.add(lod);
    file(x.file, `${at}.file`);
    int(x.vertexCount, `${at}.vertexCount`, 1);
    const indices = int(x.indexCount, `${at}.indexCount`, 3);
    if (indices % 3 !== 0) fail(`${at}.indexCount ${indices} is not a multiple of 3`);
    list(x.groups, `${at}.groups`).forEach((g, k) => {
      const ag = `${at}.groups[${k}]`;
      int(g.material, `${ag}.material`, 0, materials.length - 1);
      const start = int(g.indexStart, `${ag}.indexStart`);
      const count = int(g.indexCount, `${ag}.indexCount`);
      if (start + count > indices) fail(`${ag} ends at index ${start + count}, past the mesh's ${indices}`);
    });
  });

  if (m.woodRadius !== undefined && typeof m.woodRadius !== 'boolean') fail('woodRadius is not true or false');

  const voxels = (m.voxels ?? {}) as Json;
  file(voxels.file, 'voxels.file');
  const levels = list(voxels.levels, 'voxels.levels');
  if (levels.length === 0) fail('voxels has no levels');
  let before = Infinity;
  levels.forEach((l, i) => {
    const at = `voxels.levels[${i}]`;
    const res = int(l.res, `${at}.res`, 1, MAX_RES);
    if (res >= before) fail(`${at}.res ${res} does not go down (finest level first)`);
    before = res;
    num(l.cellMm, `${at}.cellMm`, 1e-3);
    int(l.count, `${at}.count`);
    const offset = int(l.byteOffset, `${at}.byteOffset`);
    if (offset % VOXEL_STRIDE !== 0) fail(`${at}.byteOffset ${offset} is not a multiple of ${VOXEL_STRIDE}`);
    num(l.sizeScale, `${at}.sizeScale`, 1e-3);
    num(l.gain, `${at}.gain`, 1e-3);
  });
  return json as PlantManifest;
}

/** Decode with the browser. Colour under transparent texels survives: it was dilated for the mips. */
const decodeWithBrowser: DecodeStrip = async (bytes, texture) => {
  const type = texture.file.toLowerCase().endsWith('.png') ? 'image/png' : 'image/webp';
  const options: ImageBitmapOptions = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
  const strip = await createImageBitmap(new Blob([bytes], { type }), options);
  if (strip.width !== texture.width || strip.height !== texture.height) {
    throw new Error(`strip is ${strip.width} x ${strip.height}, expected ${texture.width} x ${texture.height}`);
  }
  let top = 0;
  const levels = await Promise.all(
    texture.levels.map((l) => {
      const y = top;
      top += l.height;
      return createImageBitmap(strip, 0, y, l.width, l.height, options);
    }),
  );
  strip.close();
  return levels;
};

export async function loadPlant(
  fetchBytes: FetchBytes,
  manifest: PlantManifest,
  decode: DecodeStrip = decodeWithBrowser,
): Promise<PlantAsset> {
  const m = parseManifest(manifest);
  const fail = (what: string): never => {
    throw new Error(`plant pack ${m.id}: ${what}`);
  };
  const fetchFile = async (file: string): Promise<ArrayBuffer> => {
    try {
      return await fetchBytes(file);
    } catch (e) {
      return fail(`${file} did not load (${e instanceof Error ? e.message : String(e)})`);
    }
  };

  const [meshes, voxels, textures] = await Promise.all([
    Promise.all(
      m.meshes.map(async (info) => {
        const bytes = await fetchFile(info.file);
        const vertexBytes = info.vertexCount * MESH_VERTEX_STRIDE;
        const size = vertexBytes + info.indexCount * 4;
        if (bytes.byteLength !== size) fail(`${info.file} has ${bytes.byteLength} bytes, expected ${size}`);
        const indices = new Uint32Array(bytes, vertexBytes, info.indexCount);
        for (let i = 0; i < indices.length; i++) {
          if (indices[i] >= info.vertexCount) fail(`${info.file} index ${i} points past the last vertex`);
        }
        return { lod: info.lod, vertices: bytes, indices, info };
      }),
    ),
    fetchFile(m.voxels.file).then((bytes) => {
      for (const l of m.voxels.levels) {
        const end = l.byteOffset + l.count * VOXEL_STRIDE;
        if (end > bytes.byteLength) {
          fail(`${m.voxels.file} has ${bytes.byteLength} bytes, level ${l.res} ends at ${end}`);
        }
      }
      return bytes;
    }),
    Promise.all(
      m.textures.map(async (t) => {
        const bytes = await fetchFile(t.file);
        try {
          return { levels: await decode(bytes, t) };
        } catch (e) {
          return fail(`${t.file} did not decode (${e instanceof Error ? e.message : String(e)})`);
        }
      }),
    ),
  ]);
  meshes.sort((a, b) => a.lod - b.lod);
  return { manifest: m, meshes, voxels, textures };
}
