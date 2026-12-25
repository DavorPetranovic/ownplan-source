/**
 * Material textures (v116): the model's image pool, a material's mapping, the
 * load normalisation, the save parts, material deletion and copy/paste.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  createRevolve,
  collectClipboard,
  cloneInto,
  serializeModel,
  deserializeModel,
  addTextureAsset,
  setMaterialTexture,
  updateMaterialTexture,
  removeMaterial,
  pruneTextureAssets,
  materialTextureAsset,
  textureContentRev,
  defaultTextureSize,
  DEFAULT_MATERIAL_ID,
  LEVEL_0_ID,
  SCHEMA_VERSION,
  type SceneModel,
  type SelectionRefs,
  type Id,
  type TextureSource,
} from '../src/core/index';
import { splitSave, assembleSave, base64Encode, BIN_MIN_CHARS } from '../src/core/persistence/saveParts';

/** A canonical base64 payload long enough to be lifted as a binary part. */
const payload = (seed: number): string => {
  const bytes = new Uint8Array(BIN_MIN_CHARS);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + seed * 7) & 255;
  return base64Encode(bytes);
};

const source = (seed: number, px: [number, number] = [512, 256]): TextureSource => ({
  name: `tex-${seed}.jpg`,
  image: { mime: 'image/jpeg', data: payload(seed) },
  px,
});

const withMaterial = (m: SceneModel, id: Id): Id => {
  m.materials[id] = { id, name: id, color: '#b08968', roughness: 0.9, metalness: 0 };
  return id;
};

const emptyRefs = (): SelectionRefs => ({
  edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [],
});

describe('texture pool', () => {
  it('stores an image once: the same bytes give the same asset', () => {
    const m = emptyModel();
    const a = addTextureAsset(m, source(1));
    const b = addTextureAsset(m, { ...source(1), name: 'again.jpg' });
    const c = addTextureAsset(m, source(2));
    expect(b).toBe(a);
    expect(c).not.toBe(a);
    expect(Object.keys(m.textures)).toHaveLength(2);
    expect(m.textures[a].rev).toBe(textureContentRev(source(1).image));
  });

  it('a new texture covers 1000 mm across, in the image proportions', () => {
    expect(defaultTextureSize([512, 256])).toEqual([1000, 500]);
    expect(defaultTextureSize([0, 0])).toEqual([1000, 1000]);
  });

  it('two materials share one image; it goes with its last material', () => {
    const m = emptyModel();
    withMaterial(m, 'mat-a');
    withMaterial(m, 'mat-b');
    setMaterialTexture(m, 'mat-a', source(1));
    setMaterialTexture(m, 'mat-b', source(1));
    expect(Object.keys(m.textures)).toHaveLength(1);
    expect(m.materials['mat-a'].texture).toEqual({ textureId: m.materials['mat-b'].texture!.textureId, size: [1000, 500] });
    setMaterialTexture(m, 'mat-a', null);
    expect(m.materials['mat-a'].texture).toBeUndefined();
    expect(materialTextureAsset(m, m.materials['mat-b'])).not.toBeNull();
    setMaterialTexture(m, 'mat-b', source(2));
    expect(Object.values(m.textures).map((t) => t.name)).toEqual(['tex-2.jpg']);
    expect(setMaterialTexture(m, 'mat-missing', source(3))).toBe(false);
  });

  it('a mapping edit keeps the image and refuses values that do not read', () => {
    const m = emptyModel();
    withMaterial(m, 'mat-a');
    setMaterialTexture(m, 'mat-a', source(1));
    const textureId = m.materials['mat-a'].texture!.textureId;
    expect(updateMaterialTexture(m, 'mat-a', { size: [230, 76], rotation: Math.PI / 2, offset: [10, 0] })).toBe(true);
    expect(m.materials['mat-a'].texture).toEqual({ textureId, size: [230, 76], rotation: Math.PI / 2, offset: [10, 0] });
    const kept = { textureId, size: [230, 76], rotation: Math.PI / 2, offset: [10, 0] };
    expect(updateMaterialTexture(m, 'mat-a', { size: [0, 76] })).toBe(false);
    expect(updateMaterialTexture(m, 'mat-a', { rotation: Number.NaN })).toBe(false);
    expect(updateMaterialTexture(m, 'mat-a', { offset: [1, Infinity] })).toBe(false);
    expect(updateMaterialTexture(m, 'mat-a', { size: [100, 50], offset: [1] as unknown as [number, number] })).toBe(false);
    expect(m.materials['mat-a'].texture).toEqual(kept);
    // Zero rotation and offset are stored as absent.
    updateMaterialTexture(m, 'mat-a', { rotation: 0, offset: [0, 0] });
    expect(m.materials['mat-a'].texture).toEqual({ textureId, size: [230, 76] });
    expect(updateMaterialTexture(m, DEFAULT_MATERIAL_ID, { size: [1, 1] })).toBe(false);
  });
});

describe('removeMaterial', () => {
  it('clears the assignment on every element kind and prunes the image', () => {
    const m = emptyModel();
    const mat = withMaterial(m, 'mat-a');
    setMaterialTexture(m, mat, source(1));
    const pid = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'P');
    m.extrusions.ex = { id: 'ex', name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000, materialId: mat };
    const sec = createPolygonProfile(m, [[100, 0], [300, 0], [300, 500], [100, 500]], 's');
    const rid = createRevolve(m, [{ profileId: sec, materialId: mat }], { axisOrigin: [0, 0], axisDir: [0, 1], upright: true, levelId: LEVEL_0_ID });
    m.revolves[rid].materialId = mat;
    // Records of the other kinds, reduced to what the removal reads.
    const holder = <T>(o: object): T => o as unknown as T;
    m.walls.w = holder({ id: 'w', materialId: mat });
    m.sweeps.s = holder({ id: 's', materialId: mat });
    m.lofts.l = holder({ id: 'l', materialId: mat });
    m.importedModels.im = holder({ id: 'im', defId: 'none', materialId: mat });
    m.terrains.t = holder({ id: 't', materialId: mat, regions: { r: { id: 'r', materialId: mat }, keep: { id: 'keep', materialId: 'mat-other' } } });
    m.roofs = holder({ rf: { id: 'rf', materialId: mat } });
    m.structuralMembers = holder({ b: { id: 'b', materialId: mat } });
    m.freeforms = holder({ ff: { id: 'ff', materialId: mat } });
    m.railings = holder({ rl: { id: 'rl', materialId: mat, panelMaterialId: mat } });
    m.wallTypes = holder({ wt: { id: 'wt', skins: [{ materialId: mat }, { materialId: 'mat-other' }] } });
    m.slabTypes = holder({ st: { id: 'st', layers: [{ materialId: mat }] } });

    removeMaterial(m, mat);

    expect(m.materials[mat]).toBeUndefined();
    expect(m.textures).toEqual({});
    expect(JSON.stringify(m)).not.toContain('"mat-a"');
    // A terrain region must name a material: it falls back to the default.
    expect(m.terrains.t.regions.r.materialId).toBe(DEFAULT_MATERIAL_ID);
    expect(m.terrains.t.regions.keep.materialId).toBe('mat-other');
    expect(m.wallTypes!.wt.skins[1].materialId).toBe('mat-other');
  });

  it('keeps the default material, which terrain regions fall back to', () => {
    const m = emptyModel();
    expect(removeMaterial(m, DEFAULT_MATERIAL_ID)).toBe(false);
    expect(m.materials[DEFAULT_MATERIAL_ID]).toBeDefined();
  });
});

describe('load and save', () => {
  it('round-trips the pool and the mapping at the current schema', () => {
    const m = emptyModel();
    withMaterial(m, 'mat-a');
    setMaterialTexture(m, 'mat-a', source(1));
    updateMaterialTexture(m, 'mat-a', { size: [230, 76], rotation: 0.5 });
    const back = deserializeModel(serializeModel(m));
    expect(back.version).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(116);
    expect(back.textures).toEqual(m.textures);
    expect(back.materials['mat-a'].texture).toEqual(m.materials['mat-a'].texture);
  });

  it('an older file loads with an empty pool and no textureRef', () => {
    const m = emptyModel();
    const raw = JSON.parse(serializeModel(m)) as Record<string, unknown> & { materials: Record<string, Record<string, unknown>> };
    delete raw.textures;
    raw.version = 115;
    raw.materials[DEFAULT_MATERIAL_ID].textureRef = 'tex-old';
    const back = deserializeModel(JSON.stringify(raw));
    expect(back.textures).toEqual({});
    expect('textureRef' in back.materials[DEFAULT_MATERIAL_ID]).toBe(false);
  });

  it('drops what does not read: a broken asset, a dangling or malformed mapping, an unused image', () => {
    const m = emptyModel();
    for (const id of ['mat-ok', 'mat-dangling', 'mat-badsize', 'mat-broken']) withMaterial(m, id);
    setMaterialTexture(m, 'mat-ok', source(1));
    const raw = JSON.parse(serializeModel(m)) as {
      textures: Record<string, unknown>;
      materials: Record<string, { texture?: unknown }>;
    };
    const okId = Object.keys(raw.textures)[0];
    raw.textures['tex-unused'] = { id: 'tex-unused', name: 'u', image: { mime: 'image/png', data: payload(5) }, px: [8, 8], rev: 'x' };
    raw.textures['tex-broken'] = { id: 'tex-broken', name: 'b', image: { mime: 'image/png' } };
    raw.materials['mat-dangling'].texture = { textureId: 'tex-gone', size: [100, 100] };
    raw.materials['mat-badsize'].texture = { textureId: okId, size: [100, -1] };
    raw.materials['mat-broken'].texture = { textureId: 'tex-broken', size: [100, 100] };
    raw.materials['mat-ok'].texture = { textureId: okId, size: [100, 50], rotation: 'north', offset: [1] };
    const back = deserializeModel(JSON.stringify(raw));
    expect(Object.keys(back.textures)).toEqual([okId]);
    expect(back.materials['mat-ok'].texture).toEqual({ textureId: okId, size: [100, 50] });
    for (const id of ['mat-dangling', 'mat-badsize', 'mat-broken']) expect(back.materials[id].texture).toBeUndefined();
    // Idempotent: a second load changes nothing.
    expect(serializeModel(deserializeModel(serializeModel(back)))).toBe(serializeModel(back));
  });

  it('a file with an unreadable material entry or an inherited name as texture id still loads', () => {
    const m = emptyModel();
    withMaterial(m, 'mat-a');
    const raw = JSON.parse(serializeModel(m)) as { materials: Record<string, unknown> };
    raw.materials['mat-null'] = null;
    raw.materials['mat-a'] = { ...(raw.materials['mat-a'] as object), texture: { textureId: 'constructor', size: [100, 100] } };
    const back = deserializeModel(JSON.stringify(raw));
    expect(back.materials['mat-a'].texture).toBeUndefined();
    expect(back.textures).toEqual({});
  });

  it('the saver lifts the image bytes out as a binary part and puts them back', async () => {
    const m = emptyModel();
    withMaterial(m, 'mat-a');
    setMaterialTexture(m, 'mat-a', source(1));
    const root = JSON.parse(serializeModel(m)) as Record<string, unknown>;
    const split = await splitSave(root);
    expect(split.head.bins).toHaveLength(1);
    expect(split.head.tables.find((t) => t.k === 'textures')?.b).toEqual([0]);
    const data = source(1).image.data;
    for (const p of split.parts.filter((x) => x.kind === 'json')) expect(new TextDecoder().decode(p.raw)).not.toContain(data);
    const byHash = new Map(split.parts.map((p) => [p.hash, p]));
    const back = assembleSave(split.head, {
      json: (h) => (byHash.get(h)?.kind === 'json' ? new TextDecoder().decode(byHash.get(h)!.raw) : undefined),
      bin: (h) => (byHash.get(h)?.kind === 'bin' ? byHash.get(h)!.raw : undefined),
    });
    expect(JSON.stringify(back)).toBe(JSON.stringify(root));
  });
});

describe('copy and paste', () => {
  /** A model with a revolve whose section uses a textured material. */
  const textured = (): { m: SceneModel; rid: Id } => {
    const m = emptyModel();
    withMaterial(m, 'mat-a');
    setMaterialTexture(m, 'mat-a', source(1));
    const p = createPolygonProfile(m, [[100, 0], [300, 0], [300, 500], [100, 500]], 's');
    const rid = createRevolve(m, [{ profileId: p, materialId: 'mat-a' }], { axisOrigin: [0, 0], axisDir: [0, 1], upright: true, levelId: LEVEL_0_ID });
    return { m, rid };
  };
  const copy = (m: SceneModel, rid: Id) => collectClipboard(m, { ...emptyRefs(), revolveIds: [rid] }, LEVEL_0_ID);

  it('a textured material brings its image into another model', () => {
    const { m, rid } = textured();
    const data = copy(m, rid);
    expect(Object.keys(data.textures ?? {})).toEqual(Object.keys(m.textures));
    const target = emptyModel();
    cloneInto(target, data, LEVEL_0_ID);
    expect(materialTextureAsset(target, target.materials['mat-a'])?.image).toEqual(source(1).image);
    expect(target.materials['mat-a'].texture!.size).toEqual([1000, 500]);
  });

  it('a copied solid brings its material and image too', () => {
    const m = emptyModel();
    withMaterial(m, 'mat-a');
    setMaterialTexture(m, 'mat-a', source(1));
    const pid = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'P');
    m.extrusions.ex = { id: 'ex', name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000, levelId: LEVEL_0_ID, materialId: 'mat-a' };
    const data = collectClipboard(m, { ...emptyRefs(), extrusionIds: ['ex'] }, LEVEL_0_ID);
    const target = emptyModel();
    cloneInto(target, data, LEVEL_0_ID);
    expect(Object.values(target.extrusions)[0].materialId).toBe('mat-a');
    expect(materialTextureAsset(target, target.materials['mat-a'])?.image).toEqual(source(1).image);
  });

  it('reuses the same image the target already holds under another id', () => {
    const { m, rid } = textured();
    const data = copy(m, rid);
    const target = emptyModel();
    withMaterial(target, 'mat-own');
    setMaterialTexture(target, 'mat-own', source(1));
    const ownId = target.materials['mat-own'].texture!.textureId;
    cloneInto(target, data, LEVEL_0_ID);
    expect(Object.keys(target.textures)).toEqual([ownId]);
    expect(target.materials['mat-a'].texture!.textureId).toBe(ownId);
  });

  it('an id the target uses for a different image gets a fresh one', () => {
    const { m, rid } = textured();
    const data = copy(m, rid);
    const srcId = m.materials['mat-a'].texture!.textureId!;
    const target = emptyModel();
    withMaterial(target, 'mat-own');
    target.textures[srcId] = { id: srcId, name: 'other', image: source(2).image, px: [8, 8], rev: textureContentRev(source(2).image) };
    target.materials['mat-own'].texture = { textureId: srcId, size: [100, 100] };
    cloneInto(target, data, LEVEL_0_ID);
    const pastedId = target.materials['mat-a'].texture!.textureId!;
    expect(pastedId).not.toBe(srcId);
    expect(target.textures[pastedId].image).toEqual(source(1).image);
    expect(target.textures[srcId].image).toEqual(source(2).image);
  });

  it('a material the target already has keeps its own look and brings no image', () => {
    const { m, rid } = textured();
    const data = copy(m, rid);
    const target = emptyModel();
    withMaterial(target, 'mat-a');
    cloneInto(target, data, LEVEL_0_ID);
    expect(target.materials['mat-a'].texture).toBeUndefined();
    expect(target.textures).toEqual({});
  });

  it('a snapshot without the image drops the mapping instead of dangling', () => {
    const { m, rid } = textured();
    const data = copy(m, rid);
    delete data.textures;
    const target = emptyModel();
    cloneInto(target, data, LEVEL_0_ID);
    expect(target.materials['mat-a'].texture).toBeUndefined();
    pruneTextureAssets(target);
    expect(target.textures).toEqual({});
  });
});
