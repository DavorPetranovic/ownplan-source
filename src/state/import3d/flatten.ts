/**
 * Shared geometry-flattening helpers for the 3D model importers: strip a
 * three.js BufferGeometry to welded, indexed positions and convert into the
 * core `MeshData` contract (model mm, Z-up).
 *
 * Welding matters beyond size: STL duplicates every vertex per facet and
 * GLB/OBJ split vertices along normal/uv seams — unwelded, every edge would
 * read as a boundary/crease to the HLR plan projector and the 3D crease pass.
 */

import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Loader,
  Mesh,
  type Material,
  Matrix3,
  type Matrix4,
  type MeshPhysicalMaterial,
  type MeshStandardMaterial,
  type Object3D,
  type Texture,
} from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type ImportedPartFinish, type MeshData } from '@core/index';
import { octDecode, octEncode, OCT_NONE } from '@core/mesh/octNormals';
import { importImages, type ImageUse, type ReadImageBytes } from './importImages';
import { type LoadedModel } from './importers';

export interface ConvertOptions {
  /** Multiply source units into mm (glTF metres → 1000; unitless formats → 1). */
  unitScale: number;
  /** Source is Y-up (glTF/OBJ): remap (x, y, z) → (x, −z, y), a proper rotation. */
  yUpToZUp: boolean;
  /** Keep the vertex normals the file states. Only for a loader that makes none up itself. */
  keepNormals?: boolean;
  /** The finish numbers of a material the file does not state (the loader fills in the format's default). */
  unset?: (mat: Material) => NonNullable<ImportedPartFinish['unset']>;
  /** The file's own bytes of an image, for a loader that can tell. */
  imageBytes?: ReadImageBytes;
}

/**
 * Whether a material came from the file (its colour is the author's) rather
 * than a loader's stand-in for "no material" (FBX `__DEFAULT`, glTF's default,
 * an OBJ `usemtl` with no MTL). Stand-ins keep the placement's Ownplan material,
 * as every import did before colours.
 */
export type SourceMaterialTest = (mat: Material) => boolean;

/** The default test: everything but the FBX loader's `__DEFAULT` stand-in. */
export const notLoaderDefault: SourceMaterialTest = (mat) => mat.name !== Loader.DEFAULT_MATERIAL_NAME;

/** One loader-produced geometry chunk: mesh + optional per-vertex UVs and normals (octNormals codes). */
export interface LoadedPart {
  mesh: MeshData;
  uvs: Float32Array | null;
  normals?: Uint16Array | null;
}

/** The normal codes of a chunk between weld and convert. */
const OCT = 'oct';

/**
 * The normals of `src` as codes in the model's axes. `world` turns them as it
 * turns planes (its inverse transpose), so they stay upright on their face
 * under a scale that differs by axis and on a mirrored node.
 */
const octNormals = (src: BufferGeometry, world: Matrix4 | undefined, yUpToZUp: boolean): BufferAttribute | null => {
  const n = src.getAttribute('normal');
  if (!n || n.count !== src.getAttribute('position').count) return null;
  const m = (world ? new Matrix3().getNormalMatrix(world) : new Matrix3()).elements;
  const codes = new Uint16Array(n.count * 2);
  for (let i = 0; i < n.count; i++) {
    const x = n.getX(i);
    const y = n.getY(i);
    const z = n.getZ(i);
    const wx = m[0] * x + m[3] * y + m[6] * z;
    const wy = m[1] * x + m[4] * y + m[7] * z;
    const wz = m[2] * x + m[5] * y + m[8] * z;
    if (yUpToZUp) octEncode(wx, -wz, wy, codes, i * 2);
    else octEncode(wx, wy, wz, codes, i * 2);
  }
  return new BufferAttribute(codes, 2);
};

/**
 * Takes the triangles out of `g` that touch a vertex with no readable position
 * once scaled by `scale`: not a number, infinite, or not in the file. They go
 * before the weld, which would join such a vertex to a sound one.
 */
const dropUnreadable = (g: BufferGeometry, scale: number): void => {
  const p = g.getAttribute('position');
  const reads = (v: number): boolean => Number.isFinite(Math.fround(v * scale));
  const ok = new Uint8Array(p.count);
  let sound = true;
  for (let i = 0; i < p.count; i++) {
    if (reads(p.getX(i)) && reads(p.getY(i)) && reads(p.getZ(i))) ok[i] = 1;
    else sound = false;
  }
  const at = (i: number): number => (g.index ? g.index.getX(i) : i);
  const count = g.index?.count ?? p.count;
  for (let i = 0; sound && i < count; i++) sound = at(i) < p.count;
  if (sound) return;
  const kept: number[] = [];
  for (let i = 0; i + 2 < count; i += 3) if (ok[at(i)] && ok[at(i + 1)] && ok[at(i + 2)]) kept.push(at(i), at(i + 1), at(i + 2));
  g.setIndex(new BufferAttribute(new Uint32Array(kept), 1));
};

/** How many triangles of `src` {@link weldGeometry} left out of `welded`. */
export const leftOutTriangles = (src: BufferGeometry, welded: BufferGeometry): number => {
  const triangles = (g: BufferGeometry): number => Math.floor((g.index ?? g.getAttribute('position')).count / 3);
  return triangles(src) - triangles(welded);
};

/**
 * Stripped copy of `src` (position, UV when `keepUv`, and the normals the
 * options ask for), world-transformed
 * and vertex-welded. `tolerance` is in SOURCE units. Other attributes are
 * dropped first — `mergeVertices` only welds vertices whose every attribute
 * matches, so keeping UVs deliberately leaves seam vertices split (a textured
 * part must stay split; the core re-welds a positions-only union for HLR).
 */
export const weldGeometry = (
  src: BufferGeometry,
  tolerance: number,
  world?: Matrix4,
  keepUv = false,
  opts?: ConvertOptions,
): BufferGeometry => {
  const g = new BufferGeometry();
  g.setAttribute('position', src.getAttribute('position').clone());
  if (keepUv) {
    const uv = src.getAttribute('uv');
    if (uv) g.setAttribute('uv', uv.clone());
  }
  if (src.index) g.setIndex(src.index.clone());
  if (world) g.applyMatrix4(world);
  dropUnreadable(g, opts?.unitScale ?? 1);
  // Codes are whole numbers: two normals weld when they are stored alike.
  const oct = opts?.keepNormals ? octNormals(src, world, opts.yUpToZUp) : null;
  if (oct) g.setAttribute(OCT, oct);
  return mergeVertices(g, tolerance);
};

/**
 * Makes faces and normals agree, in place. The 3D view draws both sides of a
 * face and turns the normal over on the back, so a triangle wound against its
 * own normals (a mirrored node, a careless export) would be lit from the wrong
 * side: its winding is turned. A vertex whose normal did not read takes its
 * first face's.
 */
const settleNormals = ({ positions: p, indices: ix }: MeshData, codes: Uint16Array): void => {
  const n = [0, 0, 0];
  for (let t = 0; t + 2 < ix.length; t += 3) {
    const a = ix[t] * 3;
    const b = ix[t + 1] * 3;
    const c = ix[t + 2] * 3;
    const ux = p[b] - p[a];
    const uy = p[b + 1] - p[a + 1];
    const uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a];
    const vy = p[c + 1] - p[a + 1];
    const vz = p[c + 2] - p[a + 2];
    let gx = uy * vz - uz * vy;
    let gy = uz * vx - ux * vz;
    let gz = ux * vy - uy * vx;
    let along = 0;
    for (let k = 0; k < 3; k++) {
      const v = ix[t + k] * 2;
      if (codes[v] === OCT_NONE) continue;
      octDecode(codes[v], codes[v + 1], n, 0);
      along += n[0] * gx + n[1] * gy + n[2] * gz;
    }
    if (along < 0) {
      const s = ix[t + 1];
      ix[t + 1] = ix[t + 2];
      ix[t + 2] = s;
      gx = -gx;
      gy = -gy;
      gz = -gz;
    }
    for (let k = 0; k < 3; k++) {
      const v = ix[t + k] * 2;
      if (codes[v] === OCT_NONE) octEncode(gx, gy, gz, codes, v);
    }
  }
  // Only vertices of triangles without an area are left: any direction does.
  for (let v = 0; v < codes.length; v += 2) if (codes[v] === OCT_NONE) octEncode(0, 0, 1, codes, v);
};

/** Convert one prepared geometry into a {@link LoadedPart} under the options. */
export const geometryToPart = (g: BufferGeometry, opts: ConvertOptions): LoadedPart => {
  const src = g.getAttribute('position');
  const positions = new Float32Array(src.count * 3);
  for (let i = 0; i < src.count; i++) {
    const x = src.getX(i) * opts.unitScale;
    const y = src.getY(i) * opts.unitScale;
    const z = src.getZ(i) * opts.unitScale;
    positions[i * 3] = x;
    positions[i * 3 + 1] = opts.yUpToZUp ? -z : y;
    positions[i * 3 + 2] = opts.yUpToZUp ? y : z;
  }
  const index = g.index;
  const indices = new Uint32Array(index ? index.count : src.count);
  if (index) {
    for (let i = 0; i < index.count; i++) indices[i] = index.getX(i);
  } else {
    for (let i = 0; i < indices.length; i++) indices[i] = i;
  }
  const uvAttr = g.getAttribute('uv');
  let uvs: Float32Array | null = null;
  if (uvAttr && uvAttr.count === src.count) {
    uvs = new Float32Array(src.count * 2);
    for (let i = 0; i < src.count; i++) {
      uvs[i * 2] = uvAttr.getX(i);
      uvs[i * 2 + 1] = uvAttr.getY(i);
    }
    // An image coordinate that does not read: the image's corner.
    for (let i = 0; i < uvs.length; i++) if (!Number.isFinite(uvs[i])) uvs[i] = 0;
  }
  const oct = g.getAttribute(OCT) as BufferAttribute | undefined;
  if (!oct) return { mesh: { positions, indices }, uvs };
  const normals = new Uint16Array(oct.array);
  settleNormals({ positions, indices }, normals);
  return { mesh: { positions, indices }, uvs, normals };
};

/** Concatenate part meshes into one soup (indices rebased per part). */
export const mergeParts = (parts: MeshData[]): MeshData => {
  if (parts.length === 1) return parts[0];
  let vertexCount = 0;
  let indexCount = 0;
  for (const p of parts) {
    vertexCount += p.positions.length;
    indexCount += p.indices.length;
  }
  const positions = new Float32Array(vertexCount);
  const indices = new Uint32Array(indexCount);
  let vo = 0;
  let io = 0;
  for (const p of parts) {
    positions.set(p.positions, vo);
    const base = vo / 3;
    for (let i = 0; i < p.indices.length; i++) indices[io + i] = p.indices[i] + base;
    vo += p.positions.length;
    io += p.indices.length;
  }
  return { positions, indices };
};

/** Concatenate loader parts (same texture group) — UVs and normals kept only when every
 *  member carries them (a textured group always does; untextured drops them). */
export const mergeLoadedParts = (parts: LoadedPart[]): LoadedPart => {
  if (parts.length === 1) return parts[0];
  const mesh = mergeParts(parts.map((p) => p.mesh));
  let normals: Uint16Array | null = null;
  if (parts.every((p) => p.normals)) {
    normals = new Uint16Array((mesh.positions.length / 3) * 2);
    let at = 0;
    for (const p of parts) {
      normals.set(p.normals as Uint16Array, at);
      at += (p.normals as Uint16Array).length;
    }
  }
  const own = normals ? { normals } : {};
  if (!parts.every((p) => p.uvs)) return { mesh, uvs: null, ...own };
  const uvs = new Float32Array((mesh.positions.length / 3) * 2);
  let o = 0;
  for (const p of parts) {
    uvs.set(p.uvs as Float32Array, o);
    o += (p.uvs as Float32Array).length;
  }
  return { mesh, uvs, ...own };
};

/** Guard shared by every loader: an importable file must hold real triangles. */
export const assertTriangles = (mesh: MeshData, leftOut = 0): MeshData => {
  if (mesh.indices.length === 0) throw new Error(leftOut > 0 ? 'No triangle in the file has a readable position.' : 'The file contains no triangle geometry.');
  return mesh;
};

// --- Textured scene flattening (shared by GLB / FBX / 3DS / OBJ+MTL) --------

/** The base-color texture of a material (map on standard/phong/lambert…). */
const materialBaseMap = (mat: Material | undefined): Texture | null =>
  (mat as MeshStandardMaterial | undefined)?.map ?? null;

/** The source material's alpha mode: glTF MASK → `mask`, BLEND → `blend`. */
const materialAlpha = (mat: Material | undefined): 'mask' | 'blend' | undefined =>
  mat && mat.alphaTest > 0 ? 'mask' : mat?.transparent ? 'blend' : undefined;

/** `#rrggbb` (sRGB) of a three colour: `getHexString` converts out of the linear working space. A channel that does not read is full, the format's default. */
export const colorToHex = (c: Color): string => {
  const read = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 1);
  return `#${new Color().setRGB(read(c.r), read(c.g), read(c.b)).getHexString()}`;
};

/** The name of a material, or undefined when it has none or the file holds something that is no text. */
const materialName = (mat: Material | undefined): string | undefined => (typeof mat?.name === 'string' && mat.name ? mat.name : undefined);

/** Opacity rounded to 2 decimals (bounds the part count: near-equal glass merges); one that does not read is opaque. */
export const quantizeOpacity = (o: number): number => (Number.isFinite(o) ? Math.round(Math.min(1, Math.max(0, o)) * 100) / 100 : 1);

/**
 * The faintest whole-material opacity kept. Below it a surface would all but
 * vanish, and the usual cause is a convention error rather than intent (an MTL
 * `Tr` written as opacity, which MTLLoader reads as transparency): such a
 * material imports opaque and is counted (`LoadedModel.faintOpacity`).
 */
export const OPACITY_FLOOR = 0.05;

/**
 * A material's blend opacity below 1, or `faint` when it falls under the
 * {@link OPACITY_FLOOR}. Only a material the loader made BLEND counts
 * (`transparent`): glTF OPAQUE and MASK keep `opacity` = baseColorFactor
 * alpha with `transparent` false (the spec ignores alpha there), while FBX
 * `Opacity`, MTL `d`/`Tr` and 3DS transparency all set `transparent`.
 */
export const materialOpacity = (mat: Material): { opacity?: number; faint?: true } => {
  if (!mat.transparent) return {};
  const o = quantizeOpacity(mat.opacity ?? 1);
  if (o >= 1) return {};
  return o < OPACITY_FLOOR ? { faint: true } : { opacity: o };
};

/**
 * The look an untextured chunk draws in: the source material's base colour
 * (sRGB hex) and its blend opacity below 1 ({@link materialOpacity}). A
 * loader stand-in, or a material with no colour, gives nothing (the placement
 * material, as before).
 */
export const materialLook = (
  mat: Material | undefined,
  isSource: SourceMaterialTest = notLoaderDefault,
): { color?: string; opacity?: number; faint?: true } => {
  if (!mat || !isSource(mat)) return {};
  const c = (mat as MeshStandardMaterial).color as Color | undefined;
  return { ...(c && c.isColor ? { color: colorToHex(c) } : {}), ...materialOpacity(mat) };
};

/** A textured chunk's look: only its opacity rides along (the map draws untinted). */
const textureLook = (mat: Material | undefined, isSource: SourceMaterialTest): { color?: string; opacity?: number; faint?: true } =>
  mat && isSource(mat) ? materialOpacity(mat) : {};

/** The share of its own colour full glass (transmission 1) draws with: the rest lets the room through. */
export const GLASS_OPACITY = 0.1;

/** What a glTF material says beside its colour: its finish, and the images of it (not encoded yet). */
export interface SourceFinish {
  /** Source material name. */
  material?: string;
  /** Colour over the base image, when there is one and it is not white. */
  tint?: string;
  /** Opacity of transmission glass. */
  opacity?: number;
  finish: ImportedPartFinish;
  maps: Partial<Record<keyof NonNullable<ImportedPartFinish['maps']>, Texture>>;
}

/** A factor of the file in 0..`most`, 3 decimals; `unread` for one that is no finite number. */
const factor = (v: unknown, unread: number, most = 1): number => {
  const r = typeof v === 'number' ? Math.round(v * 1000) / 1000 : NaN;
  return Number.isFinite(r) ? Math.min(most, Math.max(0, r)) : unread;
};

/**
 * The finish of a physically based material from the file, or null: only the
 * glTF loader makes three's standard and physical materials, so every other
 * format keeps the placement material's finish. KHR_materials_transmission
 * counts as glass: see-through at {@link GLASS_OPACITY}, tinting what is behind
 * it; a sheen (KHR_materials_sheen) says that it is cloth. An image on a second
 * set of face coordinates is left out (the import keeps one set). A factor out
 * of its range is brought into it; one that does not read counts as the
 * format's default.
 */
export const materialFinish = (mat: Material | undefined, textured: boolean, isSource: SourceMaterialTest, opts?: Pick<ConvertOptions, 'unset'>): SourceFinish | null => {
  const m = mat as MeshPhysicalMaterial | undefined;
  if (!m || !(m as MeshStandardMaterial).isMeshStandardMaterial || !isSource(m)) return null;
  const finish: ImportedPartFinish = { metalness: factor(m.metalness, 1), roughness: factor(m.roughness, 1) };
  const unset = opts?.unset?.(m) ?? [];
  if (unset.length > 0) finish.unset = unset;
  const color = colorToHex(m.color);
  const out: SourceFinish = { finish, maps: {} };
  const name = materialName(m);
  if (name) out.material = name;
  if (textured && color !== '#ffffff') out.tint = color;
  const clearCoat = m.isMeshPhysicalMaterial ? factor(m.clearcoat, 0) : 0;
  if (clearCoat > 0) {
    finish.clearCoat = clearCoat;
    finish.clearCoatRoughness = factor(m.clearcoatRoughness, 0);
  }
  const transmission = m.isMeshPhysicalMaterial ? factor(m.transmission, 0) : 0;
  if (transmission > 0) {
    out.opacity = quantizeOpacity(Math.min(m.transparent ? quantizeOpacity(m.opacity) : 1, 1 - transmission * (1 - GLASS_OPACITY)));
    if (color !== '#ffffff' || textured) finish.glassTint = transmission;
  } else if (m.isMeshPhysicalMaterial && m.sheen > 0 && m.sheenColor.r + m.sheenColor.g + m.sheenColor.b > 0) finish.cloth = true;
  const strength = factor(m.emissiveIntensity, 1, Infinity);
  if (m.emissive.r + m.emissive.g + m.emissive.b > 0 && strength > 0) {
    finish.emissive = colorToHex(m.emissive);
    if (strength !== 1) finish.emissiveStrength = strength;
  }
  const image = (t: Texture | null): Texture | undefined => (t && t.channel === 0 ? t : undefined);
  const maps: SourceFinish['maps'] = {
    normal: image(m.normalMap),
    metalRough: image(m.roughnessMap ?? m.metalnessMap),
    occlusion: image(m.aoMap),
    emissive: finish.emissive ? image(m.emissiveMap) : undefined,
  };
  for (const [k, t] of Object.entries(maps)) if (t) out.maps[k as keyof SourceFinish['maps']] = t;
  // The loader may turn the green of the scale over for its own drawing: the strength is the size.
  const normalScale = factor(Math.abs(m.normalScale.x), 1, Infinity);
  if (maps.normal && normalScale !== 1) finish.normalScale = normalScale;
  return out;
};

/** What each image of a finish holds: emission is a colour, the metal and occlusion numbers are kept as roughness is. */
const MAP_USE: Record<keyof SourceFinish['maps'], ImageUse> = { normal: 'normal', metalRough: 'roughness', occlusion: 'roughness', emissive: 'color' };

/** One drawable chunk: a geometry range + the material that paints it. */
interface MaterialChunk {
  geometry: BufferGeometry;
  material: Material | undefined;
  /** True when `geometry` was built here (a group slice) and can be disposed. */
  owned: boolean;
}

/**
 * Split a mesh into per-material chunks. A multi-material mesh (OBJ `usemtl`
 * runs, FBX/3DS material layers) stores one geometry with `groups` index
 * ranges; each range becomes its own chunk sharing the attribute buffers (the
 * weld that follows compacts to referenced vertices only, since
 * `mergeVertices` walks the index).
 */
const materialChunks = (mesh: Mesh): MaterialChunk[] => {
  const geometry = mesh.geometry;
  if (!Array.isArray(mesh.material)) return [{ geometry, material: mesh.material, owned: false }];
  const groups = geometry.groups;
  if (!groups || groups.length === 0) {
    return [{ geometry, material: mesh.material[0], owned: false }];
  }
  const vertexCount = geometry.getAttribute('position').count;
  return groups.map((g) => {
    const sub = new BufferGeometry();
    sub.setAttribute('position', geometry.getAttribute('position'));
    const uv = geometry.getAttribute('uv');
    if (uv) sub.setAttribute('uv', uv);
    const normal = geometry.getAttribute('normal');
    if (normal) sub.setAttribute('normal', normal);
    const count = g.count === Infinity ? (geometry.index ? geometry.index.count : vertexCount) - g.start : g.count;
    if (geometry.index) {
      sub.setIndex(new BufferAttribute(new Uint32Array(geometry.index.array.slice(g.start, g.start + count)), 1));
    } else {
      const seq = new Uint32Array(count);
      for (let i = 0; i < count; i++) seq[i] = g.start + i;
      sub.setIndex(new BufferAttribute(seq, 1));
    }
    return { geometry: sub, material: (mesh.material as Material[])[g.materialIndex ?? 0], owned: true };
  });
};

/**
 * Flatten a loaded scene graph into per-look parts + the embedded texture
 * pool — the shared back half of every textured import: node transforms baked,
 * per-material chunks split, each unique image stored once (importImages.ts),
 * geometry welded (UVs participate on textured chunks so
 * seams stay split; the core re-welds a positions-only union for HLR), then
 * merged per look (texture, alpha, colour, opacity, and a glTF material's
 * finish and name). A texture that fails to encode (missing companion file,
 * headless test env) degrades its chunks to untextured — never fails the load;
 * one without a picture is counted, for the user.
 *
 * Call only after the bundle's `settled()` — texture pixels must have arrived.
 */
export const flattenTexturedScene = async (
  root: Object3D,
  opts: ConvertOptions,
  weldTolerance: number,
  isSource: SourceMaterialTest = notLoaderDefault,
): Promise<LoadedModel> => {
  root.updateMatrixWorld(true);
  const meshes: Mesh[] = [];
  root.traverse((obj) => {
    if ((obj as Mesh).isMesh && (obj as Mesh).geometry.getAttribute('position')) {
      meshes.push(obj as Mesh);
    }
  });

  const images = importImages(opts.imageBytes);

  // Flatten each chunk, then bucket by look: (texture, alpha mode, colour,
  // opacity). Alpha is a MATERIAL property, so the same texture under MASK and
  // OPAQUE materials stays two parts. -1 = untextured (alpha meaningless
  // without a map); untextured chunks split by their source colour and
  // opacity, and chunks of one look merge into one part.
  interface Bucket {
    texture: number;
    alpha?: 'mask' | 'blend';
    color?: string;
    opacity?: number;
    source?: Pick<SourceFinish, 'material' | 'tint'> & Partial<Pick<SourceFinish, 'finish'>>;
    list: LoadedPart[];
  }
  const groups = new Map<string, Bucket>();
  // Materials whose opacity fell under the floor (imported opaque, counted).
  const faintMaterials = new Set<Material>();
  let droppedTriangles = 0;
  for (const mesh of meshes) {
    for (const chunk of materialChunks(mesh)) {
      const hasUv = !!chunk.geometry.getAttribute('uv');
      const texture = hasUv ? await images.add(materialBaseMap(chunk.material), 'color') : -1;
      const alpha = texture >= 0 ? materialAlpha(chunk.material) : undefined;
      const look = texture >= 0 ? textureLook(chunk.material, isSource) : materialLook(chunk.material, isSource);
      if (look.faint) faintMaterials.add(chunk.material as Material);
      const own = materialFinish(chunk.material, texture >= 0, isSource, opts);
      let source: Bucket['source'];
      if (own) {
        const maps: NonNullable<ImportedPartFinish['maps']> = {};
        for (const [k, t] of hasUv ? Object.entries(own.maps) : []) {
          const i = await images.add(t, MAP_USE[k as keyof typeof MAP_USE]);
          if (i >= 0) maps[k as keyof typeof maps] = i;
        }
        if (own.opacity !== undefined && own.opacity < 1) look.opacity = own.opacity;
        source = {
          ...(own.material ? { material: own.material } : {}),
          ...(own.tint ? { tint: own.tint } : {}),
          finish: { ...own.finish, ...(Object.keys(maps).length > 0 ? { maps } : {}) },
        };
      } else if (look.opacity !== undefined && look.opacity < 1 && materialName(chunk.material)) source = { material: materialName(chunk.material) };
      const welded = weldGeometry(chunk.geometry, weldTolerance, mesh.matrixWorld, texture >= 0 || !!source?.finish?.maps, opts);
      droppedTriangles += leftOutTriangles(chunk.geometry, welded);
      const part = geometryToPart(welded, opts);
      welded.dispose();
      if (chunk.owned) chunk.geometry.dispose();
      if (part.mesh.indices.length === 0) continue;
      const key = `${texture}|${alpha ?? ''}|${look.color ?? ''}|${look.opacity ?? ''}${source ? `|${JSON.stringify([source.material ?? null, source.tint ?? null, source.finish ?? null])}` : ''}${part.normals ? '|n' : ''}`;
      const bucket = groups.get(key);
      if (bucket) bucket.list.push(part);
      else
        groups.set(key, {
          texture,
          ...(alpha ? { alpha } : {}),
          ...(look.color !== undefined ? { color: look.color } : {}),
          ...(look.opacity !== undefined ? { opacity: look.opacity } : {}),
          ...(source ? { source } : {}),
          list: [part],
        });
    }
  }
  if (groups.size === 0) assertTriangles({ positions: new Float32Array(), indices: new Uint32Array() }, droppedTriangles);

  // Keep only textures some part actually references, remapping indices.
  const usedTextures: number[] = [];
  const remap = new Map<number, number>();
  const used = (texture: number): number => {
    let idx = remap.get(texture);
    if (idx === undefined) {
      idx = usedTextures.length;
      remap.set(texture, idx);
      usedTextures.push(texture);
    }
    return idx;
  };
  const parts = [...groups.values()].map(({ texture, alpha, color, opacity, source, list }) => {
    const merged = mergeLoadedParts(list);
    assertTriangles(merged.mesh);
    const normals = merged.normals ? { normals: merged.normals } : {};
    const o = opacity !== undefined ? { opacity } : {};
    let own: Bucket['source'] = source;
    if (source?.finish?.maps) {
      const { maps, ...finish } = source.finish;
      own = { ...source, finish: merged.uvs ? { ...finish, maps: Object.fromEntries(Object.entries(maps).map(([k, i]) => [k, used(i)])) } : finish };
    }
    if (texture < 0 || !merged.uvs) return { mesh: merged.mesh, uvs: own?.finish?.maps ? merged.uvs : null, ...normals, ...(color !== undefined ? { color } : {}), ...o, ...own };
    return { mesh: merged.mesh, uvs: merged.uvs, ...normals, texture: used(texture), ...(alpha ? { alpha } : {}), ...o, ...own };
  });
  const { textures, smaller, tooManyBytes } = await images.take(usedTextures);
  if (faintMaterials.size > 0) {
    console.warn(`3D import: ${faintMaterials.size} material(s) with an opacity under ${OPACITY_FLOOR} imported opaque (likely an inverted transparency convention).`);
  }
  return {
    parts,
    textures,
    ...(faintMaterials.size > 0 ? { faintOpacity: faintMaterials.size } : {}),
    ...(smaller > 0 ? { smallerImages: smaller } : {}),
    ...(tooManyBytes ? { heavyImages: tooManyBytes } : {}),
    ...(images.unread() > 0 ? { unreadImages: images.unread() } : {}),
    ...(droppedTriangles > 0 ? { droppedTriangles } : {}),
  };
};
