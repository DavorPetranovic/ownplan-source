import './ui/indexedDBStub'; // must load before the store
/**
 * Materials of a stair's parts (v121, `Stair.materials`): stored and cleaned,
 * taken out with a deleted material, copied along, and used by sections and
 * IFC. A stair without any is stored and drawn as before.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  cloneInto,
  collectClipboard,
  createStair,
  deserializeModel,
  emptyModel,
  exportIfc,
  LEVEL_0_ID,
  removeMaterial,
  stairPartsOf,
  type SceneModel,
} from '@core/index';
import { gatherSectionJobs } from '../src/core/view/sectionScene';
import { useStore } from '../src/state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const withMaterials = (): { m: SceneModel; id: string } => {
  const m = emptyModel();
  m.levels.up = { id: 'up', name: 'Up', elevation: 2800 };
  m.materials.stone = { id: 'stone', name: 'Stone', color: '#d9cfbb', roughness: 0.7, metalness: 0 };
  m.materials.steel = { id: 'steel', name: 'White steel', color: '#f2f2ee', roughness: 0.4, metalness: 0 };
  const id = createStair(m, {
    position: [0, 0],
    builder: 'stringer',
    params: { stringers: 3, support: 'bar' },
    materials: { tread: 'stone', stringer: 'steel', riser: 'steel' },
  });
  return { m, id };
};

describe('stair part materials', () => {
  it('lists the parts a stair has', () => {
    const { m, id } = withMaterials();
    expect(stairPartsOf(m, m.stairs![id])).toEqual(['tread', 'riser', 'stringer']);
    const plain = createStair(m, { position: [0, 0] });
    expect(stairPartsOf(m, m.stairs![plain])).toEqual(['tread', 'riser', 'concrete']);
    expect('materials' in m.stairs![plain]).toBe(false);
  });

  it('createStair and the load keep only links to materials the model has', () => {
    const { m, id } = withMaterials();
    const other = createStair(m, { position: [0, 0], materials: { tread: 'gone', concrete: 'steel' } });
    expect(m.stairs![other].materials).toEqual({ concrete: 'steel' });
    const file = JSON.parse(JSON.stringify(m)) as SceneModel;
    file.stairs![id].materials = { tread: 'stone', riser: 'gone', stringer: 7 as never, handrail: 'steel' } as never;
    file.stairs![other].materials = { concrete: 'gone' };
    const back = deserializeModel(JSON.stringify(file));
    expect(back.stairs![id].materials).toEqual({ tread: 'stone' });
    expect('materials' in back.stairs![other]).toBe(false);
  });

  it('a deleted material leaves every stair part that had it', () => {
    const { m, id } = withMaterials();
    expect(removeMaterial(m, 'steel')).toBe(true);
    expect(m.stairs![id].materials).toEqual({ tread: 'stone' });
    removeMaterial(m, 'stone');
    expect('materials' in m.stairs![id]).toBe(false);
  });

  it('a copy into another model brings the materials', () => {
    const { m, id } = withMaterials();
    const into = emptyModel();
    const refs = { edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], stairIds: [id] };
    const ids = cloneInto(into, collectClipboard(m, refs, LEVEL_0_ID), LEVEL_0_ID);
    expect(into.stairs![ids.stairIds![0]].materials).toEqual({ tread: 'stone', stringer: 'steel', riser: 'steel' });
    expect(into.materials.stone.name).toBe('Stone');
    expect(into.materials.steel.name).toBe('White steel');
  });

  it('sections fill each part in its material', () => {
    const { m, id } = withMaterials();
    const jobs = gatherSectionJobs(m, {}).filter((j) => j.solidId.startsWith(id));
    expect(jobs.map((j) => [j.materialId, j.color])).toEqual([
      ['stone', '#d9cfbb'],
      ['steel', '#f2f2ee'],
      ['steel', '#f2f2ee'],
    ]);
    delete m.stairs![id].materials;
    for (const j of gatherSectionJobs(m, {}).filter((x) => x.solidId.startsWith(id))) {
      expect(j.color).toBeUndefined();
      expect(j.materialId).toBeUndefined();
    }
  });

  it('IFC styles each part and names the materials by part', () => {
    const { m, id } = withMaterials();
    const text = exportIfc(m);
    const count = (re: RegExp): number => (text.match(re) ?? []).length;
    expect(count(/=IFCTRIANGULATEDFACESET\(/g)).toBe(3);
    expect(count(/=IFCSTYLEDITEM\(/g)).toBe(3);
    expect(count(/=IFCMATERIALCONSTITUENT\(/g)).toBe(3);
    expect(count(/=IFCMATERIALCONSTITUENTSET\(/g)).toBe(1);
    expect(text).toMatch(/IFCMATERIALCONSTITUENT\('Treads',\$,#\d+,\$,\$\)/);
    delete m.stairs![id].materials;
    expect(exportIfc(m)).not.toContain('IFCMATERIALCONSTITUENT');
  });

  it('the store sets and clears a part, and refuses a material that is not there', () => {
    const { m, id } = withMaterials();
    useStore.setState({ model: m });
    const st = () => useStore.getState().model.stairs![id];
    useStore.getState().updateStair(id, { materials: { ...st().materials, tread: undefined, riser: 'gone' } });
    expect(st().materials).toEqual({ stringer: 'steel' });
    useStore.getState().updateStair(id, { name: 'Steps' });
    expect(st().materials).toEqual({ stringer: 'steel' });
    useStore.getState().updateStair(id, { materials: undefined });
    expect('materials' in st()).toBe(false);
  });
});
