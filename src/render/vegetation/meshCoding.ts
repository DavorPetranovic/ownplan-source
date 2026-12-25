/**
 * Small plant meshes for the network. A mesh file of a pack (24 byte vertices,
 * then uint32 indices; engine/types.ts) is written with meshoptimizer's codecs,
 * which lose nothing, and the full mesh names the vertices it has in common
 * with the light one instead of repeating them: the light mesh is the same
 * foliage with less wood, so that is most of them. Read back, a file is what
 * the engine reads from the pack folder.
 *
 *   'VGM1' | u32 vertices | u32 indices | u32 own vertices | u32 x3 bytes of: own, refs, indices | the three
 *
 * `refs` holds, per vertex, its number in the light mesh, or that mesh's
 * vertex count plus its number among the own ones. Without refs every vertex
 * is an own one. Written by scripts/vegetation/compactPack.ts.
 */
import { MeshoptDecoder } from 'meshoptimizer';

/** Ending of a coded mesh file. */
export const CODED = '.vgm';
export const CODED_MAGIC = 0x314d4756;
export const CODED_HEADER = 28;
const STRIDE = 24;

/** The raw mesh file of a coded one. `light` is the raw light mesh of the pack, for a file that refers to it. */
export const decodeMesh = async (coded: ArrayBuffer, light: () => Promise<ArrayBuffer>, lightVertices: number): Promise<ArrayBuffer> => {
  if (coded.byteLength < CODED_HEADER) throw new Error('a plant mesh is cut short');
  const [magic, vertices, indices, own, ownBytes, refBytes, indexBytes] = new Uint32Array(coded, 0, 7);
  if (magic !== CODED_MAGIC) throw new Error('not a plant mesh');
  if (coded.byteLength !== CODED_HEADER + ownBytes + refBytes + indexBytes) throw new Error('a plant mesh is cut short');
  if (!refBytes && own !== vertices) throw new Error('a plant mesh lacks vertices');
  await MeshoptDecoder.ready;
  const part = (at: number, n: number): Uint8Array => new Uint8Array(coded, CODED_HEADER + at, n);
  const out = new ArrayBuffer(vertices * STRIDE + indices * 4);
  const ownRaw = refBytes ? new Uint8Array(own * STRIDE) : new Uint8Array(out, 0, vertices * STRIDE);
  if (own) MeshoptDecoder.decodeVertexBuffer(ownRaw, own, STRIDE, part(0, ownBytes));
  MeshoptDecoder.decodeIndexSequence(new Uint8Array(out, vertices * STRIDE, indices * 4), indices, 4, part(ownBytes + refBytes, indexBytes));
  if (refBytes) {
    const refs = new Uint32Array(vertices);
    MeshoptDecoder.decodeIndexSequence(new Uint8Array(refs.buffer), vertices, 4, part(ownBytes, refBytes));
    // Whole words: six to a vertex.
    const from = new Uint32Array(await light(), 0, lightVertices * 6);
    const mine = new Uint32Array(ownRaw.buffer);
    const to = new Uint32Array(out, 0, vertices * 6);
    for (let v = 0; v < vertices; v++) {
      const r = refs[v];
      if (r >= lightVertices + own) throw new Error('a plant mesh points past the light one');
      const src = r < lightVertices ? from : mine;
      const o = (r < lightVertices ? r : r - lightVertices) * 6;
      for (let k = 0; k < 6; k++) to[v * 6 + k] = src[o + k];
    }
  }
  return out;
};
