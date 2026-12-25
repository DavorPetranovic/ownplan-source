/**
 * Imported external 3D models (v61): mesh persistence codec + derived bodies.
 *
 * The stored geometry is the flattened import result (mm, Z-up, local frame)
 * as base64 typed-array bytes embedded in the project JSON — a save/load round
 * trip (including the online save) keeps the geometry, unlike the out-of-band
 * Reference bytes. Geometry is split into per-texture `parts` (UV-seam
 * vertices stay split so textures map correctly); everything that projects or
 * picks consumes the derived position-welded UNION of the parts
 * (`importedBaseMesh`) — unwelded seams would read as crease/boundary edges to
 * the HLR plan projector.
 *
 * Placement is split by what it costs the plan projection:
 * - `importedOrientedMesh` / `importedOrientedParts` bake `scaleFactor` /
 *   `mirrored` / `tiltX` / `tiltY` into the vertex data. Results are
 *   identity-cached, so as long as those fields are unchanged the SAME arrays
 *   come back — the HLR plan cache (keyed by content hash) and the 3D
 *   BufferGeometries both stay warm.
 * - `position` / `rotation` (about Z) are cheap rigid-motion fields the render
 *   layer applies on top (a 2D transform on cached plan segments, an object3D
 *   transform in 3D). Moving or plan-rotating never touches the mesh.
 *
 * Cache discipline: the store's `commit()` deep-clones the whole model on
 * EVERY edit, so record/sub-object identity dies each commit. Every cache here
 * therefore has a VALUE-level key (the base64 strings) behind a per-object
 * WeakMap fast path — a cloned record with equal content returns the SAME
 * derived objects, which is the identity every downstream memo hangs on.
 */

import { type Vec2 } from '../geometry/vec2';
import {
  type EmbeddedTexture,
  type EncodedMesh,
  type Id,
  type ImportedModel,
  type ImportedModelDef,
  type ImportedModelFormat,
  type ImportedModelPart,
  type ImportedPartFinish,
  type SceneModel,
} from '../types';
import { type MeshData } from './extrude';
import { packOct, unpackOct } from './octNormals';
import { clothByName } from '../appearance/finish';

// --- Base64 codec (env-free: no btoa/Buffer, no call-stack limits) ---------

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INV: Int16Array = (() => {
  const inv = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) inv[B64.charCodeAt(i)] = i;
  return inv;
})();

const encodeBytes = (bytes: Uint8Array): string => {
  const parts: string[] = [];
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    parts.push(B64[(n >> 18) & 63], B64[(n >> 12) & 63], B64[(n >> 6) & 63], B64[n & 63]);
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i] << 16;
    parts.push(B64[(n >> 18) & 63], B64[(n >> 12) & 63], '=', '=');
  } else if (rest === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    parts.push(B64[(n >> 18) & 63], B64[(n >> 12) & 63], B64[(n >> 6) & 63], '=');
  }
  return parts.join('');
};

const decodeBytes = (s: string): Uint8Array => {
  let len = s.length;
  while (len > 0 && s[len - 1] === '=') len--;
  const out = new Uint8Array(Math.floor((len * 3) / 4));
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < len; i++) {
    const v = B64_INV[s.charCodeAt(i) & 127];
    if (v < 0) throw new Error('Invalid base64 in embedded mesh data.');
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 255;
    }
  }
  return out;
};

/** Raw-bytes base64 for embedded binary payloads (texture images). */
export const encodeBinary = (bytes: Uint8Array): string => encodeBytes(bytes);
export const decodeBinary = (data: string): Uint8Array => decodeBytes(data);

/** Encode mesh arrays (+ optional per-vertex UVs and normals, as octNormals.ts codes) for JSON persistence. */
export const encodeMesh = (mesh: MeshData, uvs?: Float32Array | null, normals?: Uint16Array | null): EncodedMesh => ({
  positions: encodeBytes(new Uint8Array(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength)),
  indices: encodeBytes(new Uint8Array(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength)),
  ...(uvs && uvs.length > 0
    ? { uvs: encodeBytes(new Uint8Array(uvs.buffer, uvs.byteOffset, uvs.byteLength)) }
    : {}),
  ...(normals && normals.length > 0 ? { normals: encodeBytes(packOct(normals)) } : {}),
});

/** Decode a persisted mesh back into typed arrays. Throws on malformed data. */
export const decodeMesh = (enc: EncodedMesh): MeshData => {
  const pos = decodeBytes(enc.positions);
  const idx = decodeBytes(enc.indices);
  if (pos.byteLength % 12 !== 0 || idx.byteLength % 12 !== 0) {
    // positions: 3 floats/vertex = 12 bytes; indices: 3 uint32/triangle = 12 bytes.
    throw new Error('Corrupt embedded mesh data (unexpected byte length).');
  }
  return { positions: new Float32Array(pos.buffer), indices: new Uint32Array(idx.buffer) };
};

/** Decode a part's per-vertex UVs (null when untextured / absent). */
export const decodeUvs = (enc: EncodedMesh): Float32Array | null => {
  if (!enc.uvs) return null;
  const bytes = decodeBytes(enc.uvs);
  if (bytes.byteLength % 8 !== 0) throw new Error('Corrupt embedded UV data.');
  return new Float32Array(bytes.buffer);
};

/** A part's own vertex normals, or null: none, or not one for each of its `vertices`. */
export const decodeNormals = (enc: EncodedMesh, vertices: number): Float32Array | null => {
  if (!enc.normals) return null;
  const normals = unpackOct(decodeBytes(enc.normals));
  return normals.length === vertices * 3 ? normals : null;
};

/**
 * Formats whose loaders hand over OpenGL bottom-origin UVs (v = 0 at the
 * image's bottom row): FBXLoader, OBJLoader (+MTLLoader) and TDSLoader author
 * them for three's default `flipY = true` textures. The texture store uploads
 * every embedded image with `flipY = false` (the glTF convention, v = 0 at the
 * top row), so these formats read V upside down unless it is flipped. glTF is
 * top-origin already; STL carries no UVs.
 */
const BOTTOM_ORIGIN_UV_FORMATS: ReadonlySet<ImportedModelFormat> = new Set<ImportedModelFormat>(['fbx', 'obj', '3ds']);

/**
 * A part's UVs as drawn: decoded, then V flipped (v -> 1 - v) for the
 * bottom-origin formats so every part samples top-origin, like glTF. Done at
 * decode, not at import, so saves and imports from before the fix draw right
 * with no re-import and no change to the stored payload or the def's rev.
 */
export const decodePartUvs = (enc: EncodedMesh, format: ImportedModelFormat): Float32Array | null => {
  const uvs = decodeUvs(enc);
  if (!uvs || !BOTTOM_ORIGIN_UV_FORMATS.has(format)) return uvs;
  for (let i = 1; i < uvs.length; i += 2) uvs[i] = 1 - uvs[i];
  return uvs;
};

// --- Derived bodies --------------------------------------------------------

/** One decoded, texture-tagged geometry chunk (local frame). */
export interface DecodedPart {
  mesh: MeshData;
  uvs: Float32Array | null;
  /** The file's own vertex normals, unit length (glTF, v127); absent = made from the triangles. */
  normals?: Float32Array;
  texture?: number;
  alpha?: 'mask' | 'blend';
  /** Source colour, `#rrggbb` sRGB (untextured parts only). */
  color?: string;
  /** Source opacity below 1 (absent = opaque). */
  opacity?: number;
  /** Source material name, image tint and finish (glTF, v125). */
  material?: string;
  tint?: string;
  finish?: ImportedPartFinish;
}

/** A part after the orientation bake (scale/mirror/tilt applied). */
export interface OrientedPart {
  mesh: MeshData;
  uvs: Float32Array | null;
  normals?: Float32Array;
  texture?: number;
  alpha?: 'mask' | 'blend';
  color?: string;
  opacity?: number;
  material?: string;
  tint?: string;
  finish?: ImportedPartFinish;
}

/** The look fields of a part, each only when set, for copies. */
export type ImportedPartLook = Pick<ImportedModelPart, 'color' | 'opacity' | 'material' | 'tint' | 'finish'>;
export const partLook = (p: ImportedPartLook): ImportedPartLook => ({
  ...(p.color !== undefined ? { color: p.color } : {}),
  ...(p.opacity !== undefined && p.opacity < 1 ? { opacity: p.opacity } : {}),
  ...(p.material !== undefined ? { material: p.material } : {}),
  ...(p.tint !== undefined ? { tint: p.tint } : {}),
  ...(p.finish ? { finish: p.finish } : {}),
});

/**
 * One loader part encoded for the def: mesh (+UVs), texture slot, alpha mode,
 * colour, opacity and finish. Shared by the store's import and the stress importer.
 */
export const encodeImportedPart = (
  p: {
    mesh: MeshData;
    uvs: Float32Array | null;
    /** The file's vertex normals as octNormals.ts codes, two a vertex. */
    normals?: Uint16Array | null;
    texture?: number;
    alpha?: 'mask' | 'blend';
  } & ImportedPartLook,
): ImportedModelPart => ({
  mesh: encodeMesh(p.mesh, p.uvs, p.normals),
  ...(p.texture !== undefined ? { texture: p.texture } : {}),
  ...(p.alpha !== undefined ? { alpha: p.alpha } : {}),
  ...partLook(p),
});

/** Whether a part draws translucent (source opacity below 1). */
export const isTranslucentPart = (p: { opacity?: number }): boolean => p.opacity !== undefined && p.opacity < 1;

/** What the choice of glass or cloth for a see-through part goes by: its material's name, else its colour (`ImportedModel.cloth`). */
export const seeThroughKey = (p: Pick<ImportedModelPart, 'material' | 'color'>): string => p.material ?? p.color ?? '';

/** The see-through materials of a file, each once, and whether the file itself says cloth. */
export const seeThroughMaterials = (parts: readonly ImportedPartLook[]): { key: string; named: boolean; cloth: boolean }[] => {
  const out = new Map<string, { key: string; named: boolean; cloth: boolean }>();
  for (const p of parts) {
    const key = seeThroughKey(p);
    if (isTranslucentPart(p) && !out.has(key)) out.set(key, { key, named: p.material !== undefined, cloth: !!p.finish?.cloth });
  }
  return [...out.values()];
};

/** `ImportedModel.cloth` of a new import: cloth where a name says so. Undefined = nothing to note. */
export const clothFromNames = (parts: readonly ImportedPartLook[]): Record<string, boolean> | undefined => {
  const cloth = seeThroughMaterials(parts).filter((m) => m.named && !m.cloth && clothByName(m.key));
  return cloth.length ? Object.fromEntries(cloth.map((m) => [m.key, true])) : undefined;
};

/**
 * The face colour a part draws in: white, or its source tint, under its texture
 * (three multiplies the colour over the map), else its source colour, else the placement's
 * Ownplan material colour (imports from before colours draw as they always did).
 */
export const importedPartColor = (part: { color?: string; tint?: string }, textured: boolean, materialColor: string): string =>
  textured ? part.tint ?? '#ffffff' : part.color ?? materialColor;

/** FNV-1a over a string (streamed), continuing from `h`. */
const fnv = (h: number, s: string): number => {
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
};

/**
 * Content hash of an imported model's payload — the def's `rev`: the dedup key
 * for re-imports and cross-model pastes, and the value-level cache key that
 * survives `commit()`'s clone (no more hashing megabytes of base64 per lookup;
 * the rev is computed ONCE when the def is minted).
 */
export const importedContentRev = (
  parts: ImportedModelPart[],
  textures?: EmbeddedTexture[],
): string => {
  let h = 0x811c9dc5;
  for (const p of parts) {
    h = fnv(h, p.mesh.positions);
    h = fnv(h, p.mesh.indices);
    h = fnv(h, p.mesh.uvs ?? '');
    // Colour and opacity join only when set, so the revs of imports from before colours stay the same.
    const look = p.color !== undefined || p.opacity !== undefined ? `|${p.color ?? ''}|${p.opacity ?? ''}` : '';
    // So do the name, tint and finish (v125).
    const finish = p.material !== undefined || p.tint !== undefined || p.finish ? `|${JSON.stringify([p.material ?? null, p.tint ?? null, p.finish ?? null])}` : '';
    // And the normals (v127).
    const normals = p.mesh.normals ? `|n${p.mesh.normals}` : '';
    h = fnv(h, `|${p.texture ?? -1}|${p.alpha ?? ''}${look}${finish}${normals};`);
  }
  for (const t of textures ?? []) h = fnv(h, `${t.mime}|${t.wrap ?? ''}|${t.data};`);
  return h.toString(36);
};

/** The shared geometry definition a placement draws, or null (dangling defId). */
export const importedDef = (m: SceneModel, im: ImportedModel): ImportedModelDef | null =>
  m.importedModelDefs[im.defId] ?? null;

/** Drop defs no placement references any more (after deletes). Mutates `m`. */
export const pruneImportedModelDefs = (m: SceneModel): void => {
  const used = new Set<Id>();
  for (const im of Object.values(m.importedModels)) used.add(im.defId);
  for (const id of Object.keys(m.importedModelDefs)) {
    if (!used.has(id)) delete m.importedModelDefs[id];
  }
};

/**
 * Whether an embedded PNG carries an alpha channel (colour type 4 or 6, or a
 * tRNS chunk before the image data), read from the header only. JPEG never does.
 */
export const embeddedPngHasAlpha = (t: EmbeddedTexture | undefined | null): boolean => {
  if (!t || t.mime !== 'image/png') return false;
  let b: Uint8Array;
  try {
    // 8 KB of base64 covers the signature, IHDR, a full palette and its tRNS.
    b = decodeBytes(t.data.length > 8192 ? t.data.slice(0, 8192) : t.data);
  } catch {
    return false;
  }
  if (b.length < 26 || b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) return false;
  const colourType = b[25];
  if (colourType === 4 || colourType === 6) return true;
  // Walk the chunks to the first IDAT looking for tRNS.
  let i = 8;
  while (i + 8 <= b.length) {
    const len = ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
    if (type === 'tRNS') return true;
    if (type === 'IDAT' || type === 'IEND') return false;
    i += 12 + len;
  }
  return false;
};

/**
 * A part's alpha mode as drawn. glTF states it (MASK/BLEND, captured at import;
 * absent = opaque by the glTF contract). FBX, OBJ and 3DS carry no such mode:
 * SketchUp-made libraries (foliage, car badges and grilles) cut leaves
 * and decals out with the PNG's own alpha, which nearly always sits at 0 or 255,
 * so a textured part of those formats whose PNG has an alpha channel draws as a
 * cutout. An opaque RGBA image draws the same either way.
 */
export const importedPartAlpha = (
  def: Pick<ImportedModelDef, 'format' | 'textures'>,
  part: Pick<ImportedModelPart, 'texture' | 'alpha'>,
): 'mask' | 'blend' | undefined => {
  if (part.alpha !== undefined) return part.alpha;
  if (def.format === 'glb' || part.texture === undefined) return undefined;
  return embeddedPngHasAlpha(def.textures?.[part.texture]) ? 'mask' : undefined;
};

const partsByDefObject = new WeakMap<ImportedModelDef, DecodedPart[]>();
const partsByRev = new Map<string, DecodedPart[]>();
const PARTS_LRU_CAP = 64;

/**
 * Decoded parts of the placement's def — identity-stable across commits (the
 * def's immutable `rev` keys the LRU behind a per-clone WeakMap), so every
 * downstream WeakMap can chain off the returned array's identity. All
 * placements sharing one def share one decode.
 */
export const importedParts = (m: SceneModel, im: ImportedModel): DecodedPart[] => {
  const def = importedDef(m, im);
  if (!def) return [];
  const fast = partsByDefObject.get(def);
  if (fast) return fast;
  // The format decides the drawn alpha mode (importedPartAlpha) and the UV origin (decodePartUvs), so it joins the content rev in the key.
  const revKey = `${def.format}|${def.rev}`;
  let parts = partsByRev.get(revKey);
  if (parts) {
    partsByRev.delete(revKey); // LRU refresh
  } else {
    parts = def.parts.map((p) => {
      const alpha = importedPartAlpha(def, p);
      const mesh = decodeMesh(p.mesh);
      const normals = decodeNormals(p.mesh, mesh.positions.length / 3);
      return {
        mesh,
        uvs: decodePartUvs(p.mesh, def.format),
        ...(normals ? { normals } : {}),
        ...(p.texture !== undefined ? { texture: p.texture } : {}),
        ...(alpha !== undefined ? { alpha } : {}),
        ...partLook(p),
      };
    });
  }
  partsByRev.set(revKey, parts);
  if (partsByRev.size > PARTS_LRU_CAP) {
    const oldest = partsByRev.keys().next().value;
    if (oldest !== undefined) partsByRev.delete(oldest);
  }
  partsByDefObject.set(def, parts);
  return parts;
};

/**
 * Weld a list of triangle meshes into one indexed union by exact-ish vertex
 * position (1 µm grid). This is what re-fuses UV-seam-split vertices so the
 * HLR projector and crease passes see a connected surface.
 */
export const weldMeshes = (meshes: MeshData[]): MeshData => {
  const vertexOf = new Map<string, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  for (const mesh of meshes) {
    const remap = new Uint32Array(mesh.positions.length / 3);
    for (let v = 0; v < remap.length; v++) {
      const x = mesh.positions[v * 3];
      const y = mesh.positions[v * 3 + 1];
      const z = mesh.positions[v * 3 + 2];
      const key = `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
      let id = vertexOf.get(key);
      if (id === undefined) {
        id = positions.length / 3;
        vertexOf.set(key, id);
        positions.push(x, y, z);
      }
      remap[v] = id;
    }
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const a = remap[mesh.indices[i]];
      const b = remap[mesh.indices[i + 1]];
      const c = remap[mesh.indices[i + 2]];
      if (a === b || b === c || c === a) continue; // weld collapsed it
      indices.push(a, b, c);
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
};

const unionCache = new WeakMap<DecodedPart[], MeshData>();

/**
 * The model's local-frame body as ONE welded mesh — the input for projection,
 * footprint, and pick. Identity-stable across commits (chained off
 * `importedParts`). A single already-welded untextured part passes through.
 */
export const importedBaseMesh = (m: SceneModel, im: ImportedModel): MeshData => {
  const parts = importedParts(m, im);
  if (parts.length === 0) return { positions: new Float32Array(0), indices: new Uint32Array(0) };
  // One part split neither by UVs nor by normals was welded at load.
  if (parts.length === 1 && !parts[0].uvs && !parts[0].normals) return parts[0].mesh;
  let union = unionCache.get(parts);
  if (!union) {
    union = weldMeshes(parts.map((p) => p.mesh));
    unionCache.set(parts, union);
  }
  return union;
};

/**
 * Oriented bakes per base mesh, keyed by the orient fields. A small MAP per
 * base (not a single slot): many placements share one def but can carry
 * different tilts/scales — a single-entry cache would thrash between them on
 * every render pass. Insertion-order eviction beyond the cap.
 */
const ORIENT_LRU_CAP = 8;
const orientedCache = new WeakMap<MeshData, Map<string, MeshData>>();

const orientKey = (im: ImportedModel): string =>
  `${im.scaleFactor ?? 1}|${im.mirrored ? 1 : 0}|${im.tiltX ?? 0}|${im.tiltY ?? 0}`;

const IDENTITY_ORIENT = '1|0|0|0';

/**
 * Bake scale/mirror/tilt into a positions array (shared by union + parts). The
 * normals of a part take it with scale 1: the scale is the same on every axis,
 * so they only mirror and turn.
 */
const orientPositions = (src: Float32Array, im: ImportedModel, s = im.scaleFactor ?? 1): Float32Array => {
  const mx = im.mirrored ? -1 : 1;
  const tx = im.tiltX ?? 0;
  const ty = im.tiltY ?? 0;
  const cosX = Math.cos(tx);
  const sinX = Math.sin(tx);
  const cosY = Math.cos(ty);
  const sinY = Math.sin(ty);
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    const x0 = src[i] * s * mx;
    const y0 = src[i + 1] * s;
    const z0 = src[i + 2] * s;
    // Rotate about world X (tiltX)…
    const y1 = y0 * cosX - z0 * sinX;
    const z1 = y0 * sinX + z0 * cosX;
    // …then about world Y (tiltY).
    const x2 = x0 * cosY + z1 * sinY;
    const z2 = -x0 * sinY + z1 * cosY;
    out[i] = x2;
    out[i + 1] = y1;
    out[i + 2] = z2;
  }
  return out;
};

/** A single-axis flip inverts orientation; swap each triangle back to outward. */
const flipWinding = (src: Uint32Array): Uint32Array => {
  const out = new Uint32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    out[i] = src[i];
    out[i + 1] = src[i + 2];
    out[i + 2] = src[i + 1];
  }
  return out;
};

/**
 * The welded union with the silhouette-affecting placement fields baked in:
 * uniform `scaleFactor`, plan `mirrored` (X-flip, winding re-reversed so faces
 * stay outward), then `tiltX` / `tiltY` rotations. Identity-stable while those
 * fields are unchanged — the contract that keeps the HLR plan projection
 * memoised across moves and plan rotations.
 */
export const importedOrientedMesh = (m: SceneModel, im: ImportedModel): MeshData => {
  const key = orientKey(im);
  const base = importedBaseMesh(m, im);
  if (key === IDENTITY_ORIENT) return base; // untransformed: the base mesh IS the oriented mesh
  let perBase = orientedCache.get(base);
  if (!perBase) {
    perBase = new Map();
    orientedCache.set(base, perBase);
  }
  const hit = perBase.get(key);
  if (hit) return hit;
  const mesh: MeshData = {
    positions: orientPositions(base.positions, im),
    indices: im.mirrored ? flipWinding(base.indices) : base.indices,
  };
  perBase.set(key, mesh);
  if (perBase.size > ORIENT_LRU_CAP) {
    const oldest = perBase.keys().next().value;
    if (oldest !== undefined) perBase.delete(oldest);
  }
  return mesh;
};

const orientedPartsCache = new WeakMap<DecodedPart[], Map<string, OrientedPart[]>>();

/**
 * The per-texture parts under the same orientation bake as
 * {@link importedOrientedMesh} — what the 3D renderer draws (UVs ride along
 * untouched; positions and normals transform and, under mirror, winding re-flips).
 * Identity-stable like everything above, with the same per-base orient LRU.
 */
export const importedOrientedParts = (m: SceneModel, im: ImportedModel): OrientedPart[] => {
  const parts = importedParts(m, im);
  const key = orientKey(im);
  if (key === IDENTITY_ORIENT) return parts; // DecodedPart[] is shape-compatible
  let perParts = orientedPartsCache.get(parts);
  if (!perParts) {
    perParts = new Map();
    orientedPartsCache.set(parts, perParts);
  }
  const hit = perParts.get(key);
  if (hit) return hit;
  const oriented: OrientedPart[] = parts.map((p) => ({
    mesh: {
      positions: orientPositions(p.mesh.positions, im),
      indices: im.mirrored ? flipWinding(p.mesh.indices) : p.mesh.indices,
    },
    uvs: p.uvs,
    ...(p.normals ? { normals: orientPositions(p.normals, im, 1) } : {}),
    ...(p.texture !== undefined ? { texture: p.texture } : {}),
    ...(p.alpha !== undefined ? { alpha: p.alpha } : {}),
    ...partLook(p),
  }));
  perParts.set(key, oriented);
  if (perParts.size > ORIENT_LRU_CAP) {
    const oldest = perParts.keys().next().value;
    if (oldest !== undefined) perParts.delete(oldest);
  }
  return oriented;
};

/** The union of a placement's opaque parts, per oriented parts array (identity). */
const opaqueUnionCache = new WeakMap<OrientedPart[], MeshData>();

/**
 * The mesh a placement's crease outline is drawn from: the oriented union,
 * less the cutout (`mask`) parts and the translucent ones (opacity below 1). A
 * leaf card's outline is its quad, not the leaf, so outlining foliage paints
 * every tree as a dark blob of squares; a glass pane's edges would draw the
 * frame behind it twice.
 * Identity-stable like {@link importedOrientedMesh} (the same mesh when no
 * part is a cutout).
 */
export const importedOutlineMesh = (m: SceneModel, im: ImportedModel): MeshData => {
  const parts = importedOrientedParts(m, im);
  const outlined = (p: OrientedPart): boolean => p.alpha !== 'mask' && !isTranslucentPart(p);
  if (parts.every(outlined)) return importedOrientedMesh(m, im);
  let hit = opaqueUnionCache.get(parts);
  if (!hit) {
    const opaque = parts.filter(outlined).map((p) => p.mesh);
    hit = opaque.length ? weldMeshes(opaque) : { positions: new Float32Array(0), indices: new Uint32Array(0) };
    opaqueUnionCache.set(parts, hit);
  }
  return hit;
};

/** The texture record a part references (from the shared def), or null. */
export const importedPartTexture = (
  m: SceneModel,
  im: ImportedModel,
  part: OrientedPart | DecodedPart,
): EmbeddedTexture | null =>
  part.texture !== undefined ? importedDef(m, im)?.textures?.[part.texture] ?? null : null;

/** Plan footprint rings, cached per oriented mesh (identity). */
const footprintCache = new WeakMap<MeshData, Vec2[]>();

/**
 * 2D plan footprint: convex hull of the oriented body projected onto XY, then
 * placed by `rotation` + `position`. The hull itself is cached per oriented
 * mesh; the rigid motion is applied fresh (the ring is small). CCW, unclosed.
 * The same deliberate hull approximation as `revolveFootprint`.
 */
export const importedFootprint = (m: SceneModel, im: ImportedModel): Vec2[] => {
  const oriented = importedOrientedMesh(m, im);
  let hull = footprintCache.get(oriented);
  if (!hull) {
    const pts: Vec2[] = [];
    for (let i = 0; i < oriented.positions.length; i += 3) {
      pts.push([oriented.positions[i], oriented.positions[i + 1]]);
    }
    hull = convexHull(pts);
    footprintCache.set(oriented, hull);
  }
  const cos = Math.cos(im.rotation);
  const sin = Math.sin(im.rotation);
  return hull.map(([x, y]) => [
    im.position[0] + x * cos - y * sin,
    im.position[1] + x * sin + y * cos,
  ]);
};

/**
 * Convex hull (Andrew's monotone chain) of `pts`, CCW, without the closing repeat.
 * Returns a copy of the input when fewer than 3 hull points survive.
 */
const convexHull = (pts: Vec2[]): Vec2[] => {
  if (pts.length < 3) return pts.slice();
  const sorted = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Vec2[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  const hull = lower.concat(upper);
  return hull.length >= 3 ? hull : pts.slice();
};

// ------------------------------------------------- projection mesh (stage 17)

/**
 * Past this many triangles an imported model's oriented mesh is projected
 * (plan HLR, plan cut, sections, 3D view drawings) from its simplified mesh.
 * The HLR costs about 18 ms per thousand triangles in node (stage 17 probe:
 * 205k triangles took 3.6 s), so a large imported model library's 28 heavy defs (about 10M
 * triangles) kept the plan busy for minutes; at most 20k triangles a def costs
 * well under a second, sliced off the interaction path as before.
 */
export const PROJECTION_MAX_TRIS = 20_000;

/** A mesh simplifier (the render layer installs meshoptimizer's once its WASM is ready). */
export type MeshSimplifier = (mesh: MeshData) => MeshData;
let simplifier: MeshSimplifier | null = null;
const simplifierListeners = new Set<() => void>();
const simplifiedCache = new WeakMap<MeshData, MeshData>();

/** Install (or with null remove) the simplifier for heavy projection meshes. */
export const setProjectionSimplifier = (fn: MeshSimplifier | null): void => {
  simplifier = fn;
  for (const l of simplifierListeners) l();
};
export const projectionSimplifierReady = (): boolean => simplifier !== null;
export const onProjectionSimplifier = (l: () => void): (() => void) => {
  simplifierListeners.add(l);
  return () => simplifierListeners.delete(l);
};

/** Whether an imported model's mesh is past {@link PROJECTION_MAX_TRIS}. */
export const isHeavyProjectionMesh = (mesh: MeshData): boolean => mesh.indices.length / 3 > PROJECTION_MAX_TRIS;

/**
 * The mesh the drawings project for an imported model: its oriented mesh, or,
 * past {@link PROJECTION_MAX_TRIS} and once a simplifier is installed, the
 * simplified mesh (cached per oriented mesh, so every placement of a def and
 * every drawing share one; the same object keeps the HLR content cache warm).
 * Without a simplifier the oriented mesh comes back, as before stage 17.
 */
export const importedProjectionMesh = (m: SceneModel, im: ImportedModel): MeshData => {
  const mesh = importedOrientedMesh(m, im);
  if (!simplifier || !isHeavyProjectionMesh(mesh)) return mesh;
  let s = simplifiedCache.get(mesh);
  if (!s) {
    s = simplifier(mesh);
    simplifiedCache.set(mesh, s);
  }
  return s;
};
