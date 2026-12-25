/**
 * A plant pack on the network: two files, so a visit asks for few. The first
 * holds all that draws the plant with its light mesh (manifest, light mesh,
 * voxels, pictures), the second the full mesh alone.
 *
 *   'VGB1' | u32 bytes of the list | the list, JSON [[file, bytes], ...] | the files, one after another
 *
 * Written by scripts/vegetation/compactPack.ts, kept by worker/plants.ts, read
 * by the app (state/plantPacks.ts).
 */

/** Sent last on an upload: a pack counts once this file is there. */
export const FIRST_BUNDLE = 'first.vgb';
export const FULL_BUNDLE = 'full.vgb';

const MAGIC = 0x31424756;

export const writeBundle = (files: readonly { name: string; bytes: Uint8Array }[]): Uint8Array => {
  const list = new TextEncoder().encode(JSON.stringify(files.map((f) => [f.name, f.bytes.length])));
  const out = new Uint8Array(8 + list.length + files.reduce((n, f) => n + f.bytes.length, 0));
  const view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, list.length, true);
  out.set(list, 8);
  let at = 8 + list.length;
  for (const f of files) {
    out.set(f.bytes, at);
    at += f.bytes.length;
  }
  return out;
};

/** The files of a bundle by name, each with bytes of its own. */
export const readBundle = (bytes: ArrayBuffer): Map<string, ArrayBuffer> => {
  const view = new DataView(bytes);
  if (bytes.byteLength < 8 || view.getUint32(0, true) !== MAGIC) throw new Error('not a plant bundle');
  let at = 8 + view.getUint32(4, true);
  if (at > bytes.byteLength) throw new Error('a plant bundle is cut short');
  const list = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 8, at - 8))) as [string, number][];
  if (at + list.reduce((n, [, size]) => n + size, 0) !== bytes.byteLength) throw new Error('a plant bundle is cut short');
  return new Map(list.map(([name, size]) => [name, bytes.slice(at, (at += size))]));
};
