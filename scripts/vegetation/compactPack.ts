/**
 * A plant pack made small for the network (src/render/vegetation/meshCoding.ts
 * reads the meshes back). Nothing that shows is lost: vertices and indices come
 * back as they were, but for the low byte of the occlusion of trees and shrubs,
 * which the app writes over on loading (engine/mesh/crownGaps.ts) and which is
 * set to one value here. Equal pictures are kept once. What draws the plant
 * first and its full mesh are a file each (core/planting/packBundle.ts), in
 * Brotli; the Worker sends them so.
 *
 * The id of a compact pack is the hash of what it holds, so a file under it
 * never changes and may be cached for good.
 */
import { createHash } from 'node:crypto';
import { brotliCompressSync, constants } from 'node:zlib';
import { MeshoptEncoder } from 'meshoptimizer';
import { FIRST_BUNDLE, FULL_BUNDLE, writeBundle } from '../../src/core/planting/packBundle';
import { CODED, CODED_HEADER, CODED_MAGIC } from '../../src/render/vegetation/meshCoding';
import type { PlantManifest } from '../../src/render/vegetation/engine/types';

const STRIDE = 24;

export interface PackFile {
  name: string;
  /** 'br' = the bytes are Brotli. */
  encoding: 'br';
  bytes: Uint8Array;
}
export interface CompactPack {
  id: string;
  files: PackFile[];
}

/** Codes a raw mesh file; `light` is the raw light mesh whose vertices it may refer to. */
export const encodeMesh = (raw: Uint8Array, vertices: number, indices: number, light?: { raw: Uint8Array; vertices: number }): Uint8Array => {
  let own = raw.slice(0, vertices * STRIDE);
  let ownCount = vertices;
  let refs = new Uint8Array(0);
  if (light) {
    // Equal vertices are taken in the order they stand in, so the numbers run on and code to little.
    const key = (a: Uint8Array, v: number): string => Buffer.from(a.buffer, a.byteOffset + v * STRIDE, STRIDE).toString('latin1');
    const at = new Map<string, number[]>();
    for (let v = light.vertices - 1; v >= 0; v--) {
      const k = key(light.raw, v);
      const list = at.get(k);
      if (list) list.push(v);
      else at.set(k, [v]);
    }
    const numbers = new Uint32Array(vertices);
    const extra: number[] = [];
    for (let v = 0; v < vertices; v++) {
      const list = at.get(key(own, v));
      if (list) numbers[v] = list.length > 1 ? list.pop()! : list[0];
      else {
        numbers[v] = light.vertices + extra.length;
        extra.push(v);
      }
    }
    const rest = new Uint8Array(extra.length * STRIDE);
    extra.forEach((v, i) => rest.set(own.subarray(v * STRIDE, (v + 1) * STRIDE), i * STRIDE));
    own = rest;
    ownCount = extra.length;
    refs = new Uint8Array(MeshoptEncoder.encodeIndexSequence(new Uint8Array(numbers.buffer), vertices, 4));
  }
  const ownCoded = ownCount ? MeshoptEncoder.encodeVertexBuffer(own, ownCount, STRIDE) : new Uint8Array(0);
  const idx = MeshoptEncoder.encodeIndexSequence(raw.slice(vertices * STRIDE), indices, 4);
  const out = new Uint8Array(CODED_HEADER + ownCoded.length + refs.length + idx.length);
  out.set(new Uint8Array(new Uint32Array([CODED_MAGIC, vertices, indices, ownCount, ownCoded.length, refs.length, idx.length]).buffer));
  let o = CODED_HEADER;
  for (const part of [ownCoded, refs, idx]) {
    out.set(part, o);
    o += part.length;
  }
  return out;
};

/** The raw mesh with the byte the app writes over set to one value. */
const withoutIdleByte = (raw: Uint8Array, vertices: number): Uint8Array => {
  const out = raw.slice();
  for (let v = 0; v < vertices; v++) out[v * STRIDE + 6] = 255;
  return out;
};

const brotli = (b: Uint8Array, quality: number): Uint8Array =>
  brotliCompressSync(b, {
    params: { [constants.BROTLI_PARAM_QUALITY]: quality, [constants.BROTLI_PARAM_LGWIN]: 24, [constants.BROTLI_PARAM_SIZE_HINT]: b.length },
  });

const sha = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex');

/** The compact form of a pack folder, read through `read`. */
export const compactPack = async (read: (file: string) => Uint8Array, quality = 10): Promise<CompactPack> => {
  await MeshoptEncoder.ready;
  const m = JSON.parse(new TextDecoder().decode(read('manifest.json'))) as PlantManifest;
  const first: { name: string; bytes: Uint8Array }[] = [];
  const rest: typeof first = [];
  const idle = m.kind === 'tree' || m.kind === 'shrub';
  const mesh = (lod: 0 | 1) => {
    const info = m.meshes.find((x) => x.lod === lod);
    if (!info) return null;
    const raw = read(info.file);
    return { info, raw: idle ? withoutIdleByte(raw, info.vertexCount) : new Uint8Array(raw), vertices: info.vertexCount };
  };
  const light = mesh(1);
  const full = mesh(0);
  const meshes = [full, light].flatMap((x) => {
    if (!x) return [];
    const name = `mesh${x.info.lod}${CODED}`;
    const coded = encodeMesh(x.raw, x.vertices, x.info.indexCount, x === full && light ? light : undefined);
    (x === full && light ? rest : first).push({ name, bytes: coded });
    return [{ ...x.info, file: name }];
  });
  const pictures = new Map<string, string>();
  const textures = m.textures.map((t) => {
    const bytes = new Uint8Array(read(t.file));
    const h = sha(bytes);
    if (!pictures.has(h)) {
      pictures.set(h, t.file);
      first.push({ name: t.file, bytes });
    }
    return { ...t, file: pictures.get(h)! };
  });
  first.push({ name: 'voxels.bin', bytes: new Uint8Array(read(m.voxels.file)) });
  const body = { ...m, meshes, textures, voxels: { ...m.voxels, file: 'voxels.bin' } };
  const id = sha(JSON.stringify(['VGB1', { ...body, id: '' }, [...first, ...rest].map((f) => [f.name, sha(f.bytes)])])).slice(0, 32);
  first.unshift({ name: 'manifest.json', bytes: new TextEncoder().encode(JSON.stringify({ ...body, id })) });
  const bundle = (name: string, of: typeof first): PackFile[] => (of.length ? [{ name, encoding: 'br', bytes: brotli(writeBundle(of), quality) }] : []);
  const files = [...bundle(FIRST_BUNDLE, first), ...bundle(FULL_BUNDLE, rest)];
  return { id, files };
};
