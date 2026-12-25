/**
 * How a crown opens. A plant may show less foliage than its picture holds
 * (`aShape.w`, the share left out): whole boughs of leaves go, in one fixed
 * order, and the wood behind them stays, so sky and branches show through.
 *
 * The order comes from slow waves through the crown with a little chance in
 * it. Meshes carry the place of each leaf card in that order, written into the
 * low byte of its occlusion; voxels work it out in the shader from the same
 * waves. So a crown has its gaps in the same places at every level. Loose twigs
 * go with the leaves around them.
 */
import { MESH_VERTEX_STRIDE, VOXEL_STRIDE, type PackMaterial, type PackVoxelLevel, type PlantAsset, type PlantManifest } from '../types';

/** Directions of the waves, radians per plant height: gaps about a tenth of the plant across, flatter than wide as boughs are. */
const WAVES: readonly (readonly [number, number, number, number])[] = [
  [23, 9, 14, 0.4],
  [-11, 22, 19, 2.1],
  [17, -19, 31, 4.4],
  [-8, -13, 42, 5.3],
];
/** How much chance moves a card or a cell in the order, against waves that reach about 1. */
const CHANCE = 0.9;

/** A piece of wood no thicker than this, as a radius in mm, and no longer than this share of the plant is a twig that bore leaves. */
const TWIG_MM = 12;
const TWIG_LONG = 0.25;

/** A card whose triangles agree less than this on where they face has no one face. */
const FLAT = 0.75;

/** Waves at a point of the plant, as a share of its height: mean 0, deviation 1 (pure). Twin of vegGapWave. */
export const gapWave = (x: number, y: number, z: number): number => WAVES.reduce((s, [a, b, c, d]) => s + Math.sin(a * x + b * y + c * z + d), 0) / Math.sqrt(2);

/** Needs aShape, vegVoxelHash and uVegHeight. */
export const GAP_GLSL = /* glsl */ `
uniform vec2 uVegGaps; // mean and deviation of the order over the leaf cells
float vegGapWave( vec3 p ) {
  return ( ${WAVES.map(([a, b, c, d]) => `sin( dot( p, vec3( ${a}.0, ${b}.0, ${c}.0 ) ) + ${d.toFixed(1)} )`).join(' + ')} ) * ${Math.SQRT1_2.toFixed(5)};
}
// Is this leaf cell among the share that the plant leaves out?
bool vegGap( vec3 local, float chance ) {
  float share = aShape.w;
  if ( share <= 0.0 ) return false;
  float limit = 4.91 * ( pow( 1.0 - share, 0.14 ) - pow( share, 0.14 ) ); // of a bell curve
  return vegGapWave( local / uVegHeight ) + ${CHANCE.toFixed(2)} * ( chance - 0.5 ) > uVegGaps.x + uVegGaps.y * limit;
}
`;

/** Radius that a wood vertex holds, mm (PlantManifest.woodRadius); unknown reads as thick. */
const woodRadiusMm = (code: number): number => (code <= -127 ? Infinity : 0.2 * 2 ** ((code + 126) / 19));

/** Mean and deviation of the order over the leaf cells of a level. */
export const measureGaps = (voxels: ArrayBuffer, level: PackVoxelLevel, m: PlantManifest): [number, number] => {
  const bytes = new Uint8Array(voxels, level.byteOffset, level.count * VOXEL_STRIDE);
  const [ox, oy, oz] = m.voxelOriginMm;
  let n = 0;
  let sum = 0;
  let square = 0;
  // An even sample is enough: the cells are stored shuffled.
  for (let o = 0; o < bytes.length && n < 4000; o += VOXEL_STRIDE) {
    if (!bytes[o + 7]) continue; // wood
    const at = (cell: number, from: number): number => (from + (cell + 0.5) * level.cellMm) / m.heightMm;
    const w = gapWave(at(bytes[o], ox), at(bytes[o + 1], oy), at(bytes[o + 2], oz));
    sum += w;
    square += w * w;
    n++;
  }
  if (!n) return [0, 1];
  const mean = sum / n;
  return [mean, Math.sqrt(Math.max(0, square / n - mean * mean) + (CHANCE * CHANCE) / 12)];
};

/** A card this many leaves across is a picture of a whole twig: edge-on it is a streak and no leaf. */
const CARD_LEAVES = 3;
/** Whether the leaf cards of a material are such pictures; `cardMm` is the size of a middling one. */
export const picturesTwigs = (pack: PackMaterial, cardMm: number): boolean =>
  pack.role !== 'wood' && pack.alphaCutoff > 0 && cardMm > CARD_LEAVES * (pack.leafMm ?? Infinity);

/** What a mesh knows of its leaf cards. */
export interface LeafCards {
  /** Size of a middling card, mm; 0 without leaves. */
  cardMm: number;
  /**
   * Per vertex, where cards are pictures of twigs, two words that all corners
   * of a card share: its middle (11, 11 and 10 bits of the bounds), and its face
   * as three signed bytes with a byte of chance above. A card bent too far to
   * have one face holds none.
   */
  faces: Uint32Array | null;
}

const NO_CARDS: LeafCards = { cardMm: 0, faces: null };
const known = new WeakMap<PlantAsset['meshes'][number], LeafCards>();

/**
 * The leaf cards of a mesh, worked out once. Writes the order of the gaps into
 * its vertices: 0 for the first cards to go; wood that stays gets 255.
 */
export const leafCards = (mesh: PlantAsset['meshes'][number], m: PlantManifest): LeafCards => {
  let cards = known.get(mesh);
  if (!cards) known.set(mesh, (cards = m.kind === 'tree' || m.kind === 'shrub' ? orderLeaves(mesh, m) : NO_CARDS));
  return cards;
};

/** Works out the leaf cards of a plant that has just loaded, a mesh at a time, so that no frame waits for all of them. */
export const readyLeaves = async (plant: PlantAsset): Promise<PlantAsset> => {
  for (const mesh of plant.meshes) {
    await new Promise((done) => setTimeout(done));
    leafCards(mesh, plant.manifest);
  }
  return plant;
};

const orderLeaves = (mesh: PlantAsset['meshes'][number], m: PlantManifest): LeafCards => {
  const { vertexCount, groups } = mesh.info;
  const { indices } = mesh;
  const words = new Uint16Array(mesh.vertices, 0, vertexCount * 12);
  for (let v = 0; v < vertexCount; v++) words[12 * v + 3] |= 255;
  // Triangles that share a corner are one card.
  const joined = new Int32Array(vertexCount).fill(-1);
  const root = (v: number): number => {
    while (joined[v] !== v) v = joined[v] = joined[joined[v]];
    return v;
  };
  const leaf = new Uint8Array(vertexCount);
  for (const g of groups) {
    const wood = m.materials[g.material].role === 'wood';
    if (wood && !m.woodRadius) continue;
    for (let i = g.indexStart; i < g.indexStart + g.indexCount; i += 3) {
      for (let k = i; k < i + 3; k++) {
        const v = indices[k];
        if (!wood) leaf[v] = 1;
        if (joined[v] < 0) joined[v] = v;
      }
      const a = root(indices[i]);
      joined[root(indices[i + 1])] = a;
      joined[root(indices[i + 2])] = a;
    }
  }
  // The box of every card.
  const bytes = new Int8Array(mesh.vertices, 0, vertexCount * MESH_VERTEX_STRIDE);
  const { min, max } = m.boundsMm;
  const step = [0, 1, 2].map((i) => (max[i] - min[i]) / 65535);
  const cardOf = new Int32Array(vertexCount).fill(-1);
  let count = 0;
  for (let v = 0; v < vertexCount; v++) if (joined[v] === v) cardOf[v] = count++;
  const low = new Float64Array(3 * count).fill(Infinity);
  const high = new Float64Array(3 * count).fill(-Infinity);
  const radius = new Float64Array(count);
  const leafy = new Uint8Array(count);
  for (let v = 0; v < vertexCount; v++) {
    if (joined[v] < 0) continue;
    const c = (cardOf[v] = cardOf[root(v)]);
    if (leaf[v]) leafy[c] = 1;
    else radius[c] = Math.max(radius[c], woodRadiusMm(bytes[MESH_VERTEX_STRIDE * v + 12]));
    for (let i = 0; i < 3; i++) {
      const p = min[i] + words[12 * v + i] * step[i];
      if (p < low[3 * c + i]) low[3 * c + i] = p;
      if (p > high[3 * c + i]) high[3 * c + i] = p;
    }
  }
  const size = (c: number): number => Math.hypot(high[3 * c] - low[3 * c], high[3 * c + 1] - low[3 * c + 1], high[3 * c + 2] - low[3 * c + 2]);
  const mid = (c: number, i: number): number => (low[3 * c + i] + high[3 * c + i]) / 2;
  // Its place in the order, counted in leaves; a twig takes the place it stands at among them.
  const by = new Float64Array(count);
  const list: number[] = [];
  const sizes: number[] = [];
  for (let c = 0; c < count; c++) {
    if (leafy[c]) sizes.push(size(c));
    else if (radius[c] > TWIG_MM || size(c) > TWIG_LONG * m.heightMm) continue;
    const [x, y, z] = [mid(c, 0) / m.heightMm, mid(c, 1) / m.heightMm, mid(c, 2) / m.heightMm];
    const chance = Math.sin(x * 9173 + y * 7907 + z * 6133) * 43758.5;
    by[c] = gapWave(x, y, z) + CHANCE * (chance - Math.floor(chance) - 0.5);
    list.push(c);
  }
  if (!sizes.length) return NO_CARDS;
  list.sort((a, b) => by[b] - by[a]);
  const order = new Uint8Array(count).fill(255);
  let before = 0;
  for (const c of list) {
    order[c] = Math.min(253, Math.floor((254 * before) / sizes.length));
    before += leafy[c];
  }
  for (let v = 0; v < vertexCount; v++) if (cardOf[v] >= 0) words[12 * v + 3] = (words[12 * v + 3] & 0xff00) | order[cardOf[v]];
  const cardMm = sizes.sort((a, b) => a - b)[sizes.length >> 1];
  if (!groups.some((g) => picturesTwigs(m.materials[g.material], cardMm))) return { cardMm, faces: null };

  // The face of a card: the mean of its triangles.
  const face = new Float64Array(3 * count);
  const spread = new Float64Array(count);
  const at = (v: number, i: number): number => words[12 * v + i] * step[i];
  for (const g of groups) {
    if (m.materials[g.material].role === 'wood') continue;
    for (let i = g.indexStart; i < g.indexStart + g.indexCount; i += 3) {
      const [a, b, d] = [indices[i], indices[i + 1], indices[i + 2]];
      const [px, py, pz] = [at(b, 0) - at(a, 0), at(b, 1) - at(a, 1), at(b, 2) - at(a, 2)];
      const [qx, qy, qz] = [at(d, 0) - at(a, 0), at(d, 1) - at(a, 1), at(d, 2) - at(a, 2)];
      const [nx, ny, nz] = [py * qz - pz * qy, pz * qx - px * qz, px * qy - py * qx];
      const c = cardOf[a];
      face[3 * c] += nx;
      face[3 * c + 1] += ny;
      face[3 * c + 2] += nz;
      spread[c] += Math.hypot(nx, ny, nz);
    }
  }
  const packed = new Uint32Array(2 * count);
  for (let c = 0; c < count; c++) {
    const share = (i: number): number => (max[i] > min[i] ? (mid(c, i) - min[i]) / (max[i] - min[i]) : 0);
    packed[2 * c] = Math.round(share(0) * 2047) | (Math.round(share(1) * 2047) << 11) | (Math.round(share(2) * 1023) << 22);
    const long = Math.hypot(face[3 * c], face[3 * c + 1], face[3 * c + 2]);
    const flat = leafy[c] && long > FLAT * spread[c];
    const part = (i: number): number => (flat ? Math.round((127 * face[3 * c + i]) / long) & 255 : 0);
    packed[2 * c + 1] = part(0) | (part(1) << 8) | (part(2) << 16) | (((c * 157) & 255) << 24);
  }
  const faces = new Uint32Array(2 * vertexCount);
  for (let v = 0; v < vertexCount; v++) {
    if (cardOf[v] < 0) continue;
    faces[2 * v] = packed[2 * cardOf[v]];
    faces[2 * v + 1] = packed[2 * cardOf[v] + 1];
  }
  return { cardMm, faces };
};
