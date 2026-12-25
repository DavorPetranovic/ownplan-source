// @vitest-environment jsdom
/**
 * Slabs (v89, gap G08) through the store and the UI: Add hole in the slab
 * palette draws a hole, the Slab card sets a build-up, edge offset and
 * stairwells, slab type edits reach every slab using the type, the Slab tool
 * applies its build-up and edge offset, and a stair's Stairwell switch.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import {
  createPolygonProfile,
  createStair,
  emptyModel,
  extrusionRegion,
  insertSlabDemo,
  profileRing,
  resolveHeight,
  tagText,
  type SceneModel,
} from '@core/index';
import { slabTypeOf, slabTypeThickness } from '@core/slabs';
import { FaceActions } from '../../src/ui/palette/FaceActions';
import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { SlabTypesWindow } from '@ui/panels/SlabTypesWindow';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const s = () => useStore.getState();

/** A 4 x 3 m untyped slab, 300 thick. */
const slabModel = (): SceneModel => {
  const m = emptyModel();
  m.extrusions.slab = {
    id: 'slab',
    name: 'Slab 1',
    type: 'extrudeRegion',
    outerProfileId: createPolygonProfile(m, [[0, 0], [4000, 0], [4000, 3000], [0, 3000]], 'Slab 1'),
    holeProfileIds: [],
    height: 300,
  };
  return m;
};

const bounds = (m: SceneModel, pid: string) => {
  const r = profileRing(m, pid);
  return [Math.min(...r.map((p) => p[0])), Math.max(...r.map((p) => p[0]))].map((v) => Math.round(v) + 0);
};

describe('Add hole', () => {
  it('the slab palette starts a hole draw that cuts a hole', () => {
    useStore.setState({ model: slabModel() });
    render(<FaceActions palette={{ target: { kind: 'face', id: 'slab' }, x: 0, y: 0 }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add hole' }));
    expect(s().draw).toMatchObject({ mode: 'hole', targetExtrusionId: 'slab' });
    for (const p of [[1000, 1000], [2000, 1000], [2000, 2000], [1000, 2000]] as [number, number][]) s().addDrawPoint(p);
    s().closeDraw();
    expect(s().model.extrusions.slab.holeProfileIds).toHaveLength(1);
    expect(s().draw).toBeNull();
  });
});

describe('Slab card', () => {
  it('makes a build-up from the slab, sets the edge offset and stairwells', () => {
    useStore.setState({ model: slabModel(), selectedExtrusionId: 'slab' });
    render(<SelectionSettingsPanel />);
    const card = screen.getByRole('region', { name: 'Slab' });
    const select = within(card).getByRole('combobox', { name: 'Build-up' });
    fireEvent.change(select, { target: { value: '__new' } });
    const ex = s().model.extrusions.slab;
    expect(ex.slabTypeId).toBeTruthy();
    expect(s().model.slabTypes?.[ex.slabTypeId!].layers).toEqual([{ name: 'Structure', thickness: 300 }]);
    // The height follows the build-up and is no longer typed in.
    expect(screen.getByRole('spinbutton', { name: 'Height' })).toBeDisabled();

    const offset = within(card).getByRole('spinbutton', { name: 'Edge offset' });
    fireEvent.change(offset, { target: { value: '100' } });
    fireEvent.blur(offset);
    expect(s().model.extrusions.slab.edgeOffset).toBe(100);
    expect(bounds(s().model, ex.outerProfileId)).toEqual([-100, 4100]);

    fireEvent.click(within(card).getByRole('checkbox', { name: 'Stairwells' }));
    expect(s().model.extrusions.slab.stairwells).toBe(true);

    // Back to untyped: the height is editable again and keeps its value.
    fireEvent.change(within(screen.getByRole('region', { name: 'Slab' })).getByRole('combobox', { name: 'Build-up' }), { target: { value: '' } });
    expect(s().model.extrusions.slab.slabTypeId).toBeUndefined();
    expect(s().model.extrusions.slab.height).toBe(300);
  });

  it('a refused edge offset leaves the outline and says why', () => {
    useStore.setState({ model: slabModel() });
    expect(s().setSlabEdgeOffset('slab', -5000)).toBe(false);
    expect(s().notice).toMatch(/edge offset/i);
    expect(s().model.extrusions.slab.edgeOffset).toBeUndefined();
    expect(bounds(s().model, s().model.extrusions.slab.outerProfileId)).toEqual([0, 4000]);
  });
});

describe('slab types', () => {
  it('a type edit sets the thickness of every slab using it; delete keeps it', () => {
    const m = slabModel();
    m.extrusions.slab2 = { ...m.extrusions.slab, id: 'slab2', name: 'Slab 2' };
    useStore.setState({ model: m });
    const id = s().addSlabType({ name: 'Floor', layers: [{ name: 'A', thickness: 50 }, { name: 'B', thickness: 150 }] });
    s().setExtrusionSlabType('slab', id);
    s().setExtrusionSlabType('slab2', id);
    expect(s().model.extrusions.slab.height).toBe(200);
    s().updateSlabType(id, { layers: [{ name: 'A', thickness: 50 }, { name: 'B', thickness: 250 }] });
    expect(s().model.extrusions.slab.height).toBe(300);
    expect(s().model.extrusions.slab2.height).toBe(300);
    // A build-up with no usable layer is refused.
    s().updateSlabType(id, { layers: [] });
    expect(s().model.slabTypes?.[id].layers).toHaveLength(2);
    s().deleteSlabType(id);
    expect(s().model.extrusions.slab.slabTypeId).toBeUndefined();
    expect(s().model.extrusions.slab2.height).toBe(300);
  });

  it('the Slab Types window adds a type and a layer', () => {
    const m = slabModel();
    useStore.setState({ model: m });
    render(<SlabTypesWindow onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: '+ Slab type' }));
    const [id] = Object.keys(s().model.slabTypes ?? {});
    expect(id).toBeTruthy();
    s().setExtrusionSlabType('slab', id);
    const before = s().model.extrusions.slab.height;
    fireEvent.click(screen.getByRole('button', { name: '+ Layer' }));
    expect(s().model.slabTypes![id].layers).toHaveLength(3);
    expect(s().model.extrusions.slab.height).toBe(before + 50);
    const thickness = screen.getByRole('spinbutton', { name: 'Layer 3 thickness' });
    fireEvent.change(thickness, { target: { value: '120' } });
    fireEvent.keyDown(thickness, { key: 'Enter' });
    expect(s().model.extrusions.slab.height).toBe(before + 120);
  });

  it('the Slab tool applies its build-up and edge offset to a new slab', () => {
    useStore.setState({ model: emptyModel() });
    const id = s().addSlabType({ name: 'Floor', layers: [{ name: 'A', thickness: 250 }] });
    s().setToolDefaults('slab', { slabTypeId: id, edgeOffset: 50 });
    s().startDrawRegion('polygon');
    for (const p of [[0, 0], [2000, 0], [2000, 1000], [0, 1000]] as [number, number][]) s().addDrawPoint(p);
    s().closeDraw();
    const ex = Object.values(s().model.extrusions)[0];
    expect(ex.slabTypeId).toBe(id);
    expect(ex.height).toBe(250);
    expect(ex.edgeOffset).toBe(50);
    expect(bounds(s().model, ex.outerProfileId)).toEqual([-50, 2050]);
  });
});

describe('a typed slab keeps its build-up thickness', () => {
  it('setExtrusionHeight is refused on a typed slab and still works on an untyped one', () => {
    const m = emptyModel();
    const { floorId, groundId } = insertSlabDemo(m);
    useStore.setState({ model: m });
    const total = slabTypeThickness(slabTypeOf(s().model, s().model.extrusions[floorId])!);
    s().setExtrusionHeight(floorId, 999);
    const ex = s().model.extrusions[floorId];
    expect(ex.height).toBe(total);
    expect(resolveHeight(s().model, ex)).toBe(total);
    expect(tagText(s().model, floorId, 'height')).toBe(`${total} mm`);
    // Untyped: the write goes through.
    s().setExtrusionSlabType(groundId, null);
    s().setExtrusionHeight(groundId, 400);
    expect(s().model.extrusions[groundId].height).toBe(400);
  });

  it('unbinding a height variable from a typed slab does not bake its value into the height', () => {
    const m = emptyModel();
    const { floorId } = insertSlabDemo(m);
    // A height variable bound before the slab took its type.
    m.extrusions[floorId].variables = { h: { id: 'h', name: 'H', value: 999, unit: 'mm', bindings: [{ target: 'height' }] } };
    useStore.setState({ model: m });
    const owner = { kind: 'extrusion' as const, id: floorId };
    const total = s().model.extrusions[floorId].height;
    s().unbindVariable(owner, 'h', { target: 'height' });
    expect(s().model.extrusions[floorId].height).toBe(total);
  });
});

describe('stairwell switch on a stair', () => {
  it('updateStair stores cutsSlabs and the slab above is cut', () => {
    const m = emptyModel();
    const { floorId, stairId } = insertSlabDemo(m);
    delete m.extrusions[floorId].stairwells;
    useStore.setState({ model: m });
    expect(extrusionRegion(s().model, s().model.extrusions[floorId])[0].holes).toHaveLength(1);
    s().updateStair(stairId, { cutsSlabs: true });
    expect(s().model.stairs![stairId].cutsSlabs).toBe(true);
    expect(extrusionRegion(s().model, s().model.extrusions[floorId])[0].holes).toHaveLength(2);
    s().updateStair(stairId, { cutsSlabs: false });
    expect('cutsSlabs' in s().model.stairs![stairId]).toBe(false);
    // createStair is unaffected (no switch by default).
    const m2 = emptyModel();
    expect(m2.stairs?.[createStair(m2, { position: [0, 0] })]?.cutsSlabs).toBeUndefined();
  });

  it('the demo inserts through the store as one step', () => {
    useStore.setState({ model: emptyModel() });
    const lineId = s().insertSlabDemo();
    expect(s().model.sectionLines[lineId]).toBeTruthy();
    expect(Object.keys(s().model.slabTypes ?? {})).toHaveLength(2);
  });
});
