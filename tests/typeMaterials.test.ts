// @vitest-environment jsdom
/**
 * The materials of door and window types as project materials (v120, Requests
 * bd7e64b2): placing a type lists its materials, an edit in the Materials
 * window reaches the parts, equal materials list once, a deleted one stays
 * deleted, and a file from before v120 is linked when it loads. Also the
 * opacity of a material on every 3D layer (Requests c1966e2f).
 */
import './ui/indexedDBStub'; // must load before @state/store
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_MATERIAL_ID,
  collectClipboard,
  cloneInto,
  createPolygonProfile,
  createWall,
  deserializeModel,
  emptyModel,
  resolveOpeningObject,
  serializeModel,
  type Id,
  type SceneModel,
} from '@core/index';
import { LEVEL_0_ID } from '@core/types';
import { useStore } from '@state/store';
import '@state/slices/openingCatalog/index'; // registers the catalog
import { extrusionItems3d, newExtrusionDerive, newWallDerive, wallItems3d } from '../src/render/scene3d/drawItems3d';
import { openingItem3d } from '../src/render/scene3d/openingParts3d';
import { roofBodyKey, roofOpeningLooks3d } from '../src/render/scene3d/roofParts3d';
import { gatherSectionJobs } from '@core/view/sectionScene';
import { partOpacity } from '../src/render/scene3d/ImportedModels3D';
import { buildOpeningTypeFixture, type OpeningTypeFixture } from './helpers/openingTypeFixture';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

interface GlassType extends OpeningTypeFixture {
  /** The leaf's material in the type's own editor. */
  glass: Id;
}

/** The fixture door with its leaf in a see-through "Glass". */
const glassType = (name: string, color = '#a9d3d6'): GlassType => {
  const fx = buildOpeningTypeFixture(name);
  s().setSpaceObjectHost(fx.spaceId, 'door');
  s().switchSpace(fx.spaceId);
  const glass = s().addMaterial('Glass');
  s().updateMaterial(glass, { color, opacity: 0.3 });
  s().setExtrusionMaterial(fx.leaf, glass);
  s().switchSpace(fx.homeSpaceId);
  return { ...fx, glass };
};

let wallId: Id;
let a: GlassType;
const addDoor = (fx: GlassType, distance = 1000): Id => {
  const id = s().addOpening({ wallId, segIndex: 0, distance, width: 900, kind: 'door' })!;
  s().setOpeningType(id, fx.spaceId);
  return id;
};
const glassParts = (m: SceneModel, id: Id, fx: GlassType) => {
  const linked = m.openingTypes![fx.spaceId].materials![fx.glass];
  return resolveOpeningObject(m, m.openings![id])!.filter((p) => p.materialId === linked);
};
const REFS = { edgeIds: [], extrusionIds: [], wallIds: [] as Id[], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], revolveIds: [], importedModelIds: [] };
const named = (m: SceneModel, name: string) => Object.values(m.materials).filter((x) => x.name === name);

beforeEach(() => {
  useStore.setState(INITIAL_STATE, true);
  const m = emptyModel();
  wallId = createWall(m, [[0, 0], [9000, 0]], 'W');
  useStore.setState({ model: m });
  a = glassType('Door A');
});
afterEach(() => useStore.setState(INITIAL_STATE, true));

describe('type materials in the project', () => {
  it('placing a type lists the materials its parts use, and undo takes them out again', () => {
    expect(named(s().model, 'Glass')).toHaveLength(0);
    const id = s().addOpening({ wallId, segIndex: 0, distance: 1000, width: 900, kind: 'door' })!;
    s().setOpeningType(id, a.spaceId);
    expect(named(s().model, 'Glass')).toEqual([expect.objectContaining({ color: '#a9d3d6', opacity: 0.3 })]);
    s().undo();
    expect(named(s().model, 'Glass')).toHaveLength(0);
  });

  it('an edit of the project material reaches the parts, in 3D too', () => {
    const id = addDoor(a);
    const before = openingItem3d(s().model, s().model.openings![id])!;
    const glass = named(s().model, 'Glass')[0];
    s().updateMaterial(glass.id, { color: '#ff0000', opacity: 0.7 });
    const m = s().model;
    expect(glassParts(m, id, a)).toEqual([expect.objectContaining({ color: '#ff0000', opacity: 0.7 })]);
    const item = openingItem3d(m, m.openings![id])!;
    expect(item.parts.filter((p) => p.color === '#ff0000' && p.opacity === 0.7)).toHaveLength(1);
    // Same body, new look: the meshes are reused, the parts array is a new one.
    expect(item.bodyKey).toBe(before.bodyKey);
    expect(item.parts).not.toBe(before.parts);
    expect(item.parts.map((p) => p.mesh)).toEqual(before.parts.map((p) => p.mesh));
    // Unchanged looks keep the array (the 3D layer compares it by identity).
    expect(openingItem3d(m, m.openings![id])!.parts).toBe(item.parts);
  });

  it('equal materials of two types list once; a different one lists on its own', () => {
    const b = glassType('Door B');
    const c = glassType('Door C', '#123456');
    addDoor(a, 1000);
    addDoor(b, 3000);
    expect(named(s().model, 'Glass')).toHaveLength(1);
    addDoor(c, 5000);
    expect(named(s().model, 'Glass')).toHaveLength(2);
  });

  it('a deleted material leaves the parts on the default material and stays deleted after a save and load', () => {
    const id = addDoor(a);
    s().deleteMaterial(named(s().model, 'Glass')[0].id);
    const check = (m: SceneModel) => {
      expect(named(m, 'Glass')).toHaveLength(0);
      expect(m.openingTypes![a.spaceId].materials![a.glass]).toBe(DEFAULT_MATERIAL_ID);
      expect(glassParts(m, id, a)[0].color).toBe(m.materials[DEFAULT_MATERIAL_ID].color);
    };
    check(s().model);
    check(deserializeModel(serializeModel(s().model)));
  });

  it('a file from before v120 lists the materials of its types when it loads, the same way every time', () => {
    addDoor(a);
    const old = JSON.parse(serializeModel(s().model));
    old.version = 119;
    for (const t of Object.values(old.openingTypes) as { materials?: unknown }[]) delete t.materials;
    for (const x of Object.values(old.materials) as { id: Id; name: string }[]) if (x.name === 'Glass') delete old.materials[x.id];
    const m = deserializeModel(JSON.stringify(old));
    expect(named(m, 'Glass')).toHaveLength(1);
    expect(deserializeModel(JSON.stringify(old)).materials).toEqual(m.materials);
    // Saved and loaded again: nothing more is added.
    expect(Object.keys(deserializeModel(serializeModel(m)).materials)).toEqual(Object.keys(m.materials));
  });

  it('a material edited in the type editor passes on what changed and keeps the project’s own edits', () => {
    const id = addDoor(a);
    const glass = named(s().model, 'Glass')[0];
    s().updateMaterial(glass.id, { color: '#ff0000' });
    s().switchSpace(a.spaceId);
    s().updateMaterial(a.glass, { opacity: 0.6 });
    s().switchSpace(a.homeSpaceId);
    const m = s().model;
    expect(named(m, 'Glass')).toHaveLength(1);
    expect(glassParts(m, id, a)[0]).toMatchObject({ color: '#ff0000', opacity: 0.6 });
  });

  it('a type that shares a material takes its own when its editor changes it', () => {
    const b = glassType('Door B');
    const idA = addDoor(a, 1000);
    const idB = addDoor(b, 3000);
    s().switchSpace(b.spaceId);
    s().updateMaterial(b.glass, { opacity: 0.9 });
    s().switchSpace(b.homeSpaceId);
    const m = s().model;
    expect(named(m, 'Glass')).toHaveLength(2);
    expect(glassParts(m, idA, a)[0].opacity).toBe(0.3);
    expect(glassParts(m, idB, b)[0].opacity).toBe(0.9);
  });

  it('a type taken off and put back finds the material as the project edited it', () => {
    const id = addDoor(a);
    s().updateMaterial(named(s().model, 'Glass')[0].id, { color: '#ff0000' });
    s().setOpeningType(id, null);
    s().setOpeningType(id, a.spaceId);
    expect(named(s().model, 'Glass')).toEqual([expect.objectContaining({ color: '#ff0000' })]);
  });

  it('a duplicated type recoloured in its editor keeps its own colour, placed or loaded from before v120', () => {
    addDoor(a, 1000);
    const copySpace = s().duplicateSpace(a.spaceId)!;
    s().switchSpace(copySpace);
    s().updateMaterial(a.glass, { color: '#111111' });
    s().switchSpace(a.homeSpaceId);
    const copy = { ...a, spaceId: copySpace };
    const idB = addDoor(copy, 3000);
    expect(glassParts(s().model, idB, copy)[0].color).toBe('#111111');
    const old = JSON.parse(serializeModel(s().model));
    old.version = 119;
    for (const t of Object.values(old.openingTypes) as { materials?: unknown }[]) delete t.materials;
    for (const x of Object.values(old.materials) as { id: Id; name: string }[]) if (x.name === 'Glass') delete old.materials[x.id];
    const m = deserializeModel(JSON.stringify(old));
    expect(named(m, 'Glass').map((x) => x.color).sort()).toEqual(['#111111', '#a9d3d6']);
    expect(glassParts(m, idB, copy)[0].color).toBe('#111111');
  });

  it('a type that took a material of its own finds that one again after its last opening went', () => {
    const b = glassType('Door B');
    const idA = addDoor(a, 1000);
    const idB = addDoor(b, 3000);
    s().switchSpace(a.spaceId);
    s().updateMaterial(a.glass, { color: '#00ff00' });
    s().switchSpace(a.homeSpaceId);
    s().setOpeningType(idA, null);
    s().setOpeningType(idA, a.spaceId);
    expect(glassParts(s().model, idA, a)[0].color).toBe('#00ff00');
    expect(glassParts(s().model, idB, b)[0].color).toBe('#a9d3d6');
    expect(Object.values(s().model.materials).some((x) => x.typeLinks)).toBe(false);
  });

  it('the links of a type with no opening survive a save and load', () => {
    const id = addDoor(a);
    s().updateMaterial(named(s().model, 'Glass')[0].id, { color: '#ff0000' });
    s().setOpeningType(id, null);
    useStore.setState({ model: deserializeModel(serializeModel(s().model)) });
    s().setOpeningType(id, a.spaceId);
    expect(named(s().model, 'Glass')).toEqual([expect.objectContaining({ color: '#ff0000' })]);
  });

  it('an edit in the type editor leaves a project material that a wall uses alone', () => {
    const id = addDoor(a);
    const glass = named(s().model, 'Glass')[0].id;
    const m0 = structuredClone(s().model);
    m0.walls[wallId].materialId = glass;
    useStore.setState({ model: m0 });
    s().switchSpace(a.spaceId);
    s().updateMaterial(a.glass, { color: '#ff0000' });
    s().switchSpace(a.homeSpaceId);
    const m = s().model;
    expect(m.materials[glass].color).toBe('#a9d3d6');
    expect(glassParts(m, id, a)[0].color).toBe('#ff0000');
  });

  it('updating a type from the catalog keeps the project’s edits of its materials', () => {
    const type = s().addCatalogType('window-casement-pair-open')!;
    const id = s().addOpening({ wallId, segIndex: 0, distance: 3000, width: 1800, kind: 'window', sillHeight: 900, headHeight: 2100 })!;
    s().setOpeningType(id, type);
    const frame = named(s().model, 'Stained timber frame')[0].id;
    s().updateMaterial(frame, { color: '#ff0000' });
    const count = Object.keys(s().model.materials).length;
    const before = Object.keys(s().model.openingTypes![type].materials!);
    expect(s().updateCatalogType(type)).toBe(true);
    const m = s().model;
    expect(Object.keys(m.openingTypes![type].materials!)).not.toEqual(before);
    expect(Object.keys(m.materials)).toHaveLength(count);
    expect(named(m, 'Stained timber frame')).toEqual([expect.objectContaining({ id: frame, color: '#ff0000' })]);
    expect(resolveOpeningObject(m, m.openings![id])!.some((p) => p.color === '#ff0000')).toBe(true);
  });

  it('a part with no material follows the project’s Default; a type placed after that change draws as it did', () => {
    const id = addDoor(a);
    const plain = (m: SceneModel, o = id) => resolveOpeningObject(m, m.openings![o])!.find((p) => p.opacity === 1)!;
    const stock = plain(s().model).color;
    s().updateMaterial(DEFAULT_MATERIAL_ID, { color: '#fafafa' });
    expect(plain(s().model).color).toBe('#fafafa');
    s().setOpeningType(id, null);
    s().setOpeningType(id, a.spaceId);
    expect(plain(s().model).color).toBe('#fafafa');
    const other = addDoor(glassType('Door B'), 3000);
    expect(plain(s().model, other).color).toBe(stock);
    expect(named(s().model, 'Default (doors and windows)')).toHaveLength(1);
  });

  it('a part with no material stays without one, so a section fills it as it did', () => {
    const id = addDoor(a);
    expect(gatherSectionJobs(s().model).filter((j) => j.solidId.includes(`/${id}#`)).map((j) => [j.color, j.materialId]))
      .toContainEqual([undefined, undefined]);
    expect(resolveOpeningObject(s().model, s().model.openings![id])!.map((p) => !!p.materialId).sort()).toEqual([false, true]);
  });

  it('an edit in one type’s editor leaves the material of another type that has no opening now', () => {
    const b = glassType('Door B');
    addDoor(a, 1000);
    const idB = addDoor(b, 3000);
    s().setOpeningType(idB, null);
    s().switchSpace(a.spaceId);
    s().updateMaterial(a.glass, { color: '#ff0000' });
    s().switchSpace(a.homeSpaceId);
    s().setOpeningType(idB, b.spaceId);
    expect(glassParts(s().model, idB, b)[0].color).toBe('#a9d3d6');
  });

  it('the same edit in two types, and an edit taken back, list one material', () => {
    const b = glassType('Door B');
    addDoor(a, 1000);
    addDoor(b, 3000);
    const paint = (fx: GlassType, color: string) => {
      s().switchSpace(fx.spaceId);
      s().updateMaterial(fx.glass, { color });
      s().switchSpace(fx.homeSpaceId);
    };
    paint(a, '#00ff00');
    expect(named(s().model, 'Glass')).toHaveLength(2);
    paint(b, '#00ff00');
    // The first one stays listed, unused: it could be the user's own.
    expect(named(s().model, 'Glass').map((x) => x.color)).toEqual(['#a9d3d6', '#00ff00']);
    paint(a, '#0000ff');
    paint(a, '#00ff00');
    expect(named(s().model, 'Glass').map((x) => x.color)).toEqual(['#a9d3d6', '#00ff00']);
  });

  it('a paste beside a type the model holds brings back no deleted material', () => {
    addDoor(a);
    const refs = { edgeIds: [], extrusionIds: [], wallIds: [wallId], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], revolveIds: [], importedModelIds: [] };
    const data = collectClipboard(s().model, refs as never, LEVEL_0_ID);
    s().deleteMaterial(named(s().model, 'Glass')[0].id);
    const m = structuredClone(s().model);
    cloneInto(m, data, LEVEL_0_ID);
    expect(named(m, 'Glass')).toHaveLength(0);
  });

  it('a paste older than the type’s last edit does not apply that edit over the project’s', () => {
    const id = addDoor(a);
    const refs = { edgeIds: [], extrusionIds: [], wallIds: [wallId], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], revolveIds: [], importedModelIds: [] };
    const data = collectClipboard(s().model, refs as never, LEVEL_0_ID);
    s().switchSpace(a.spaceId);
    s().updateMaterial(a.glass, { color: '#00ff00' });
    s().switchSpace(a.homeSpaceId);
    s().updateMaterial(named(s().model, 'Glass')[0].id, { color: '#ff0000' });
    s().setOpeningType(id, null);
    const m = structuredClone(s().model);
    cloneInto(m, data, LEVEL_0_ID);
    useStore.setState({ model: m });
    s().switchSpace(a.spaceId);
    s().switchSpace(a.homeSpaceId);
    expect(named(s().model, 'Glass').map((x) => x.color)).toEqual(['#ff0000']);
  });

  it('a paste newer than what the type left here catches up at the next sync', () => {
    const id = addDoor(a);
    const before = structuredClone(s().model);
    s().switchSpace(a.spaceId);
    s().updateMaterial(a.glass, { color: '#00ff00' });
    s().switchSpace(a.homeSpaceId);
    const data = collectClipboard(s().model, { ...REFS, wallIds: [wallId] } as never, LEVEL_0_ID);
    useStore.setState({ model: before });
    s().setOpeningType(id, null);
    const m = structuredClone(s().model);
    cloneInto(m, data, LEVEL_0_ID);
    useStore.setState({ model: m });
    s().switchSpace(a.spaceId);
    s().switchSpace(a.homeSpaceId);
    const pasted = Object.keys(s().model.openings!).find((x) => x !== id)!;
    expect(glassParts(s().model, pasted, a)[0].color).toBe('#00ff00');
  });

  it('a pasted type keeps its colour where another material has its id', () => {
    const copySpace = s().duplicateSpace(a.spaceId)!;
    s().switchSpace(copySpace);
    s().updateMaterial(a.glass, { color: '#111111' });
    s().switchSpace(a.homeSpaceId);
    const empty = structuredClone(s().model);
    const copy = { ...a, spaceId: copySpace };
    addDoor(copy);
    const data = collectClipboard(s().model, { ...REFS, wallIds: [wallId] } as never, LEVEL_0_ID);
    useStore.setState({ model: empty });
    addDoor(a);
    const m = structuredClone(s().model);
    cloneInto(m, data, LEVEL_0_ID);
    const pasted = Object.values(m.openings!).find((o) => o.typeId === copySpace)!;
    expect(glassParts(m, pasted.id, copy)[0].color).toBe('#111111');
    expect(named(m, 'Glass').map((x) => x.color).sort()).toEqual(['#111111', '#a9d3d6']);
  });

  it('a catalog type deleted and added again hands its materials to the new one', () => {
    const type = s().addCatalogType('window-casement-pair-open')!;
    const id = s().addOpening({ wallId, segIndex: 0, distance: 3000, width: 1800, kind: 'window', sillHeight: 900, headHeight: 2100 })!;
    s().setOpeningType(id, type);
    s().updateMaterial(named(s().model, 'Stained timber frame')[0].id, { color: '#ff0000' });
    s().deleteSpace(type);
    const again = s().addCatalogType('window-casement-pair-open')!;
    const m = s().model;
    expect(again).not.toBe(type);
    expect(m.openings![id].typeId).toBe(again);
    expect(named(m, 'Stained timber frame').map((x) => x.color)).toEqual(['#ff0000']);
    expect(Object.values(m.materials).some((x) => x.typeLinks)).toBe(false);
  });

  it('a changed default in the type passes on only what changed', () => {
    const id = addDoor(a);
    s().switchSpace(a.spaceId);
    s().setExtrusionMaterial(a.lining, DEFAULT_MATERIAL_ID);
    s().switchSpace(a.homeSpaceId);
    s().updateMaterial(DEFAULT_MATERIAL_ID, { color: '#fafafa' });
    s().switchSpace(a.spaceId);
    s().updateMaterial(DEFAULT_MATERIAL_ID, { opacity: 0.8 });
    s().switchSpace(a.homeSpaceId);
    const m = s().model;
    expect(resolveOpeningObject(m, m.openings![id])!.some((p) => p.color === '#fafafa' && p.opacity === 0.8)).toBe(true);
    expect(m.materials[DEFAULT_MATERIAL_ID].opacity ?? 1).toBe(1);
  });

  it('a file with records that do not read still opens', () => {
    addDoor(a);
    const raw = JSON.parse(serializeModel(s().model));
    raw.openingTypes[a.spaceId].def.extrusions.bad = null;
    raw.openingTypes[a.spaceId].def.revolves = { bad: null, worse: { sections: {} } };
    expect(named(deserializeModel(JSON.stringify(raw)), 'Glass')).toHaveLength(1);
  });

  it('a skylight colour edit keeps the roof’s body key and changes its looks', () => {
    addDoor(a);
    const m = structuredClone(s().model);
    m.openingTypes![a.spaceId] = { ...m.openingTypes![a.spaceId], kind: 'skylight' };
    const roof = { id: 'r', name: 'Roof', thickness: 200, footprint: [[0, 0], [8000, 0], [8000, 5000], [0, 5000]], edges: [], openings: [{ id: 'o', typeId: a.spaceId, width: 900, length: 1200 }] } as never;
    const colours = () => [...roofOpeningLooks3d(m, roof).values()].map((l) => l.color);
    const key = roofBodyKey(m, roof);
    expect(colours()).toContain('#a9d3d6');
    const glass = named(m, 'Glass')[0];
    m.materials[glass.id] = { ...glass, color: '#ff0000' };
    expect(roofBodyKey(m, roof)).toBe(key);
    expect(colours()).toContain('#ff0000');
  });

  it('a pasted roof brings its skylight type and the materials it draws with', () => {
    addDoor(a);
    const m = structuredClone(s().model);
    const type = { ...m.openingTypes![a.spaceId], kind: 'skylight' as const };
    m.openingTypes![a.spaceId] = type;
    m.roofs = { r: { id: 'r', name: 'Roof', footprint: [[0, 0], [8000, 0], [8000, 5000], [0, 5000]], edges: [], openings: [{ id: 'o', typeId: a.spaceId }] } } as never;
    const data = collectClipboard(m, { edgeIds: [], extrusionIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], revolveIds: [], importedModelIds: [], roofIds: ['r'] } as never, LEVEL_0_ID);
    const target = emptyModel();
    cloneInto(target, data, LEVEL_0_ID);
    expect(Object.keys(target.roofs!)).toHaveLength(1);
    expect(target.openingTypes![a.spaceId].kind).toBe('skylight');
    expect(named(target, 'Glass')).toHaveLength(1);
  });

  it('a copied wall brings the project materials of its door types', () => {
    addDoor(a);
    s().updateMaterial(named(s().model, 'Glass')[0].id, { color: '#ff0000' });
    const refs = { edgeIds: [], extrusionIds: [], wallIds: [wallId], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], revolveIds: [], importedModelIds: [] };
    const data = collectClipboard(s().model, refs as never, LEVEL_0_ID);
    const target = emptyModel();
    cloneInto(target, data, LEVEL_0_ID);
    expect(named(target, 'Glass')).toEqual([expect.objectContaining({ color: '#ff0000' })]);
    const o = Object.values(target.openings!)[0];
    expect(resolveOpeningObject(target, o)!.some((p) => p.color === '#ff0000')).toBe(true);
  });
});

describe('material opacity in 3D', () => {
  const VIEW = { reno: null, hiddenLayerIds: {}, smoothAngle: 30 };

  it('a wall and a solid draw at their material’s opacity', () => {
    const m = emptyModel();
    m.materials.veil = { id: 'veil', name: 'Veil', color: '#336699', roughness: 0.5, metalness: 0, opacity: 0.4 };
    const w = createWall(m, [[0, 0], [4000, 0]], 'W');
    m.walls[w].materialId = 'veil';
    const outerProfileId = createPolygonProfile(m, [[0, 2000], [1000, 2000], [1000, 3000], [0, 3000]], 'P');
    m.extrusions.x = { id: 'x', name: 'X', type: 'extrudeRegion', outerProfileId, holeProfileIds: [], height: 500, levelId: LEVEL_0_ID, materialId: 'veil' };
    expect(wallItems3d(m, VIEW, newWallDerive()).map((i) => i.opacity)).toEqual([0.4]);
    expect(extrusionItems3d(m, VIEW, newExtrusionDerive()).map((i) => i.opacity)).toEqual([0.4]);
  });

  it('every 3D layer that hands SolidMesh a material’s finish hands it the opacity too', () => {
    const dir = path.join(__dirname, '..', 'src', 'render', 'scene3d');
    let seen = 0;
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.tsx'))) {
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      for (const tag of text.matchAll(/<SolidMesh\s[\s\S]*?\/>/g)) {
        if (!/\b(roughness|texture)=/.test(tag[0])) continue;
        seen++;
        expect(tag[0], f).toMatch(/\bopacity=/);
      }
    }
    expect(seen).toBeGreaterThan(10);
  });

  it('an imported part with no look of its own takes the placement material’s opacity', () => {
    expect(partOpacity({}, false, 0.4)).toBe(0.4);
    expect(partOpacity({ color: '#002f68' }, false, 0.4)).toBe(1);
    expect(partOpacity({ color: '#002f68', opacity: 0.2 }, false, 0.4)).toBe(0.2);
    expect(partOpacity({}, true, 0.4)).toBe(1);
  });
});
