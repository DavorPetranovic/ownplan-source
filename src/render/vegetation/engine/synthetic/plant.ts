/**
 * A small tree built in code, in the same layout as a baked pack: two meshes,
 * a cutout texture with its own mips, and every voxel level. Tests and
 * plants without a pack run on it. No canvas and no DOM, so it works in Node.
 */
import {
  MESH_VERTEX_STRIDE,
  PACK_VERSION,
  type PackMesh,
  type PlantAsset,
  type PlantKind,
  type PlantManifest,
  type Vec3,
} from '../types';
import { paintLeaves } from './leafTexture';
import { seeded, type Random } from './random';
import { bakeVoxels, type BakeVertex } from './voxels';
import { DensityField } from './density';

export interface SyntheticOptions {
  id?: string;
  kind?: PlantKind;
  heightMm?: number;
  seed?: number;
  /** Leaf cards in the crown. */
  cards?: number;
}

const LEAF_CUTOFF = 0.5;
const TEXTURE_SIZE = 128;
const WOOD = 0;
const LEAF = 1;

interface Soup {
  vertices: BakeVertex[];
  /** Indices per material. */
  indices: [number[], number[]];
}

const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const sub = (a: Vec3, b: Vec3): Vec3 => add(a, b, -1);
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

interface Branch {
  path: Vec3[];
  radius: [number, number];
  flex: [number, number];
  /** Sides in mesh 0 and mesh 1; 0 leaves it out. */
  sides: [number, number];
}

function tube(soup: Soup, b: Branch, sides: number, step: number): void {
  if (sides === 0) return;
  const n = b.path.length - 1;
  let before = -1;
  for (let i = 0; i <= n; i += step) {
    const t = i / n;
    const along = unit(sub(b.path[Math.min(n, i + 1)], b.path[Math.max(0, i - 1)]));
    const u = unit(cross(along, Math.abs(along[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1]));
    const v = cross(along, u);
    const r = b.radius[0] + (b.radius[1] - b.radius[0]) * t;
    const start = soup.vertices.length;
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      const normal = add([u[0] * Math.cos(a), u[1] * Math.cos(a), u[2] * Math.cos(a)], v, Math.sin(a));
      soup.vertices.push({
        p: add(b.path[i], normal, r),
        n: normal,
        uv: [k / sides, t],
        flex: b.flex[0] + (b.flex[1] - b.flex[0]) * t,
        leaf: 0,
        thick: r * 2,
      });
    }
    if (before >= 0) {
      for (let k = 0; k < sides; k++) {
        const k2 = (k + 1) % sides;
        soup.indices[WOOD].push(before + k, before + k2, start + k2, before + k, start + k2, start + k);
      }
    }
    before = start;
  }
}

function bend(from: Vec3, direction: Vec3, length: number, lift: number, steps: number, random: Random): Vec3[] {
  const path: Vec3[] = [from];
  let d = unit(direction);
  for (let i = 0; i < steps; i++) {
    d = unit([d[0] + (random() - 0.5) * 0.25, d[1] + (random() - 0.5) * 0.25, d[2] + lift]);
    path.push(add(path[i], d, length / steps));
  }
  return path;
}

function grow(height: number, cards: number, random: Random): { branches: Branch[]; leaves: Soup } {
  const branches: Branch[] = [];
  const trunk = bend([0, 0, 0], [0.03, 0.02, 1], height * 0.72, 0.12, 8, random);
  const girth = height * 0.02;
  branches.push({ path: trunk, radius: [girth, girth * 0.35], flex: [0, 0.15], sides: [12, 7] });

  const twigs: Vec3[][] = [];
  const limbs = 18;
  for (let i = 0; i < limbs; i++) {
    const t = 0.34 + (0.64 * i) / (limbs - 1);
    const at = t * 8;
    const k = Math.min(7, Math.floor(at));
    const from = add(trunk[k], sub(trunk[k + 1], trunk[k]), at - k);
    const turn = i * 2.4 + random() * 0.5;
    const reach = height * (0.4 - 0.22 * Math.max(0, t - 0.4)) * (0.8 + 0.3 * random()) * (t < 0.42 ? 0.85 : 1);
    const limb = bend(from, [Math.cos(turn), Math.sin(turn), 0.35 + 0.7 * t], reach, 0.04, 5, random);
    const r = girth * (0.4 - 0.2 * t);
    branches.push({ path: limb, radius: [r, r * 0.3], flex: [0.15, 0.6], sides: [7, 4] });
    for (let j = 0; j < 6; j++) {
      const start = limb[1 + Math.floor((j / 6) * 5)];
      const out = unit(sub(limb[5], limb[0]));
      const side: Vec3 = [random() - 0.5, random() - 0.5, random() - 0.3];
      const twig = bend(start, add(out, side, 1.8), height * (0.1 + 0.06 * random()), 0.02, 3, random);
      branches.push({ path: twig, radius: [r * 0.3, r * 0.12], flex: [0.5, 0.8], sides: [4, 0] });
      twigs.push(twig);
    }
  }

  const leaves: Soup = { vertices: [], indices: [[], []] };
  const size = height * 0.058;
  for (let i = 0; i < cards; i++) {
    const twig = twigs[i % twigs.length];
    const k = 1 + Math.floor(random() * 2.999);
    const stem = twig[Math.min(k, 3)];
    const out = unit([random() - 0.5 + (stem[0] / height) * 1.2, random() - 0.5 + (stem[1] / height) * 1.2, random() * 0.9 - 0.25]);
    const facing = unit(cross(out, unit([random() - 0.5, random() - 0.5, random() - 0.5])));
    const across = cross(out, facing);
    // Leaf faces mostly look up.
    const normal: Vec3 = facing[2] < 0 ? [-facing[0], -facing[1], -facing[2]] : facing;
    const s = size * (0.75 + 0.5 * random());
    const base = leaves.vertices.length;
    const id = 1 / 255 + random() * (254 / 255);
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      leaves.vertices.push({
        p: add(add(stem, across, (u - 0.5) * s), out, v * s),
        n: normal,
        uv: [u, v],
        flex: 0.8 + 0.2 * v,
        leaf: id,
        thick: 0,
      });
    }
    leaves.indices[LEAF].push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { branches, leaves };
}

function buildSoup(branches: Branch[], leaves: Soup, lod: 0 | 1): Soup {
  const soup: Soup = { vertices: [], indices: [[], []] };
  for (const b of branches) tube(soup, b, b.sides[lod], lod === 1 && b.path.length === 9 ? 2 : 1);
  const base = soup.vertices.length;
  soup.vertices.push(...leaves.vertices);
  soup.indices[LEAF] = leaves.indices[LEAF].map((i) => i + base);
  return soup;
}

function pack(soup: Soup, lod: 0 | 1, min: Vec3, max: Vec3, field: DensityField): PlantAsset['meshes'][number] {
  const count = soup.vertices.length;
  const indexCount = soup.indices[WOOD].length + soup.indices[LEAF].length;
  const buffer = new ArrayBuffer(count * MESH_VERTEX_STRIDE + indexCount * 4);
  const view = new DataView(buffer);
  soup.vertices.forEach((v, i) => {
    const o = i * MESH_VERTEX_STRIDE;
    const crown = field.normal(v.p);
    for (let k = 0; k < 3; k++) {
      const q = (v.p[k] - min[k]) / (max[k] - min[k]);
      view.setUint16(o + k * 2, Math.round(Math.min(1, Math.max(0, q)) * 65535), true);
      view.setInt8(o + 8 + k, Math.round(v.n[k] * 127));
      view.setInt8(o + 12 + k, Math.round(crown[k] * 127));
    }
    view.setUint16(o + 6, Math.round(field.open(v.p) * 65535), true);
    view.setUint8(o + 11, Math.round(v.flex * 255));
    view.setUint8(o + 15, Math.round(v.leaf * 255));
    view.setFloat32(o + 16, v.uv[0], true);
    view.setFloat32(o + 20, v.uv[1], true);
  });
  const indices = new Uint32Array(buffer, count * MESH_VERTEX_STRIDE, indexCount);
  indices.set(soup.indices[WOOD], 0);
  indices.set(soup.indices[LEAF], soup.indices[WOOD].length);
  const info: PackMesh = {
    lod,
    file: `mesh${lod}.bin`,
    vertexCount: count,
    indexCount,
    groups: [
      { material: WOOD, indexStart: 0, indexCount: soup.indices[WOOD].length },
      { material: LEAF, indexStart: soup.indices[WOOD].length, indexCount: soup.indices[LEAF].length },
    ],
  };
  return { lod, vertices: buffer, indices, info };
}

export function createSyntheticPlant(options: SyntheticOptions = {}): PlantAsset {
  const height = options.heightMm ?? 6000;
  const random = seeded(options.seed ?? 1);
  const texture = paintLeaves(TEXTURE_SIZE, LEAF_CUTOFF, random);
  const { branches, leaves } = grow(height, options.cards ?? 1600, random);
  const full = buildSoup(branches, leaves, 0);
  const light = buildSoup(branches, leaves, 1);

  const min: Vec3 = [Infinity, Infinity, 0];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const v of full.vertices) {
    // Nothing below the ground.
    v.p[2] = Math.max(0, v.p[2]);
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], v.p[k]);
      max[k] = Math.max(max[k], v.p[k]);
    }
  }
  for (const v of light.vertices) {
    for (let k = 0; k < 3; k++) v.p[k] = Math.min(max[k], Math.max(min[k], v.p[k]));
  }
  const edge = Math.max(max[0] - min[0], max[1] - min[1], max[2]) * 1.002;
  const origin: Vec3 = [(min[0] + max[0] - edge) / 2, (min[1] + max[1] - edge) / 2, 0];

  const materials: PlantManifest['materials'] = [
    { role: 'wood', texture: -1, color: [0.15, 0.105, 0.075], alphaCutoff: 0, roughness: 0.9, translucency: 0 },
    { role: 'leaf', texture: 0, color: [1, 1, 1], alphaCutoff: LEAF_CUTOFF, roughness: 0.6, translucency: 0.5 },
  ];
  const field = new DensityField(full.vertices, full.indices[LEAF], origin, edge);
  const baked = bakeVoxels(full.vertices, full.indices, materials, texture[0], origin, edge, field, random);

  const meshes = [pack(full, 0, min, max, field), pack(light, 1, min, max, field)];
  const manifest: PlantManifest = {
    version: PACK_VERSION,
    id: options.id ?? 'synthetic-tree',
    kind: options.kind ?? 'tree',
    heightMm: max[2],
    boundsMm: { min, max },
    voxelOriginMm: origin,
    textures: [
      {
        file: 'leaf.webp',
        width: TEXTURE_SIZE,
        height: texture.reduce((sum, l) => sum + l.height, 0),
        levels: texture.map((l) => ({ width: l.width, height: l.height })),
        hasAlpha: true,
      },
    ],
    materials,
    meshes: meshes.map((m) => m.info),
    voxels: { file: 'voxels.bin', levels: baked.levels },
    baseRadiusMm: height * 0.02,
    crownRadiusMm: Math.max(max[0] - min[0], max[1] - min[1]) / 2,
  };
  return { manifest, meshes, voxels: baked.bytes, textures: [{ levels: texture }] };
}
