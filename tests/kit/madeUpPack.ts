/** A made-up plant pack in a folder: random numbers in the shape of one, nothing of any real plant. */
import fs from 'node:fs';
import path from 'node:path';

const VERTEX = 24;

const numbers = (seed: number) => {
  let x = seed >>> 0;
  return () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0);
};

/** A mesh file of `cards` quads; the first of them are those of `from`. */
const mesh = (seed: number, cards: number, from?: Uint8Array): { raw: Uint8Array; vertexCount: number; indexCount: number } => {
  const vertexCount = cards * 4;
  const next = numbers(seed);
  const raw = new Uint8Array(vertexCount * VERTEX + cards * 24);
  const words = new Uint16Array(raw.buffer);
  for (let i = 0; i < vertexCount * 12; i++) words[i] = next() >>> 16;
  // Texture coordinates are floats: keep them numbers.
  const floats = new Float32Array(raw.buffer);
  for (let v = 0; v < vertexCount; v++) floats.set([(v % 4) / 4, (v % 7) / 7], v * 6 + 4);
  if (from) raw.set(from);
  const index = new Uint32Array(raw.buffer, vertexCount * VERTEX);
  for (let c = 0; c < cards; c++) index.set([0, 1, 2, 0, 2, 3].map((k) => c * 4 + k), c * 6);
  return { raw, vertexCount, indexCount: cards * 6 };
};

export const writePack = (dir: string, seed: number, kind: 'tree' | 'grass' = 'grass'): void => {
  fs.mkdirSync(dir, { recursive: true });
  const light = mesh(seed, 40);
  const full = mesh(seed + 1, 60, light.raw.subarray(0, light.vertexCount * VERTEX));
  const picture = Uint8Array.from({ length: 300 }, numbers(seed + 2)).map((b) => b & 255);
  const voxels = new Uint8Array(12 * 50).map((_, i) => (i * seed) & 255);
  const info = (lod: 0 | 1, m: typeof light) => ({
    lod,
    file: `mesh${lod}.bin`,
    vertexCount: m.vertexCount,
    indexCount: m.indexCount,
    groups: [{ material: 0, indexStart: 0, indexCount: m.indexCount }],
  });
  const texture = (file: string) => ({ file, width: 2, height: 3, levels: [{ width: 2, height: 2 }, { width: 1, height: 1 }], hasAlpha: true });
  const manifest = {
    version: 1,
    id: path.basename(dir),
    kind,
    heightMm: 1000 + seed,
    boundsMm: { min: [-500, -500, 0], max: [500, 500, 1000] },
    voxelOriginMm: [-500, -500, 0],
    textures: [texture('tex0.webp'), texture('tex1.webp')],
    materials: [{ role: 'leaf', texture: 0, color: [1, 1, 1], alphaCutoff: 0.5, roughness: 0.8, translucency: 0.3 }],
    meshes: [info(0, full), info(1, light)],
    voxels: { file: 'voxels.bin', levels: [{ res: 2, cellMm: 500, count: 50, byteOffset: 0, sizeScale: 1, gain: 1 }] },
    baseRadiusMm: 50,
    crownRadiusMm: 400,
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'mesh0.bin'), full.raw);
  fs.writeFileSync(path.join(dir, 'mesh1.bin'), light.raw);
  fs.writeFileSync(path.join(dir, 'tex0.webp'), picture);
  fs.writeFileSync(path.join(dir, 'tex1.webp'), picture);
  fs.writeFileSync(path.join(dir, 'voxels.bin'), voxels);
};
