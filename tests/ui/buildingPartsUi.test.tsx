// @vitest-environment jsdom
/**
 * Building parts (v99, gap G11) through the store and the UI: ceilings from
 * rooms, the Part select and the ramp and ceiling cards, footings generated
 * and resized, the curtain wall over a wall run, the parts plan views and
 * their commands, and undo.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import {
  createPolygonProfile,
  createStructuralMember,
  createWall,
  emptyModel,
  insertRoomsDemo,
  resolveOpeningObject,
  type SceneModel,
} from '@core/index';
import { getCommand } from '@ui/commands';
import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const s = () => useStore.getState();
const parts = (part: string) => Object.values(s().model.extrusions).filter((ex) => ex.part === part);

/** A 1200 x 6000 slab, 150 thick. */
const slabModel = (): SceneModel => {
  const m = emptyModel();
  m.extrusions.slab = {
    id: 'slab',
    name: 'Slab 1',
    type: 'extrudeRegion',
    outerProfileId: createPolygonProfile(m, [[0, 0], [1200, 0], [1200, 6000], [0, 6000]], 'Slab 1'),
    holeProfileIds: [],
    height: 150,
  };
  return m;
};

describe('ceilings', () => {
  it('Ceilings from Rooms adds one per room once, and undo takes them back', () => {
    const m = emptyModel();
    insertRoomsDemo(m);
    useStore.setState({ model: m });
    getCommand('model.ceilingsFromRooms')!.run(s());
    expect(parts('ceiling')).toHaveLength(2);
    expect(parts('ceiling').every((c) => c.baseOffset === 2400)).toBe(true);
    // A second run finds every room covered.
    getCommand('model.ceilingsFromRooms')!.run(s());
    expect(parts('ceiling')).toHaveLength(2);
    expect(s().notice).toMatch(/no room without a ceiling/i);
    s().undo();
    expect(parts('ceiling')).toHaveLength(0);
  });

  it('the Part select makes a slab a ceiling and the card sets its height', () => {
    useStore.setState({ model: slabModel(), selectedExtrusionId: 'slab' });
    render(<SelectionSettingsPanel />);
    fireEvent.change(within(screen.getByRole('region', { name: 'Slab' })).getByRole('combobox', { name: 'Part' }), {
      target: { value: 'ceiling' },
    });
    expect(s().model.extrusions.slab).toMatchObject({ part: 'ceiling', baseOffset: 2400 });
    const card = screen.getByRole('region', { name: 'Ceiling' });
    const height = within(card).getByRole('spinbutton', { name: 'Ceiling height' });
    fireEvent.change(height, { target: { value: '2550' } });
    fireEvent.keyDown(height, { key: 'Enter' });
    expect(s().model.extrusions.slab.baseOffset).toBe(2550);
  });
});

describe('ramps', () => {
  it('the ramp card shows the gradient, the NCC note and reverses the run', () => {
    useStore.setState({ model: slabModel(), selectedExtrusionId: 'slab' });
    s().setExtrusionPart('slab', 'ramp');
    // Along the long side at 1:14 by default.
    expect(s().model.extrusions.slab.ramp).toEqual({ dir: [0, 1], from: 0, to: 427 });
    render(<SelectionSettingsPanel />);
    const card = screen.getByRole('region', { name: 'Ramp' });
    expect(within(card).getByTestId('ramp-gradient')).toHaveTextContent('1:14');
    expect(within(card).getByRole('alert')).toHaveTextContent('landings and handrails');
    const end = within(card).getByRole('spinbutton', { name: 'End height' });
    fireEvent.change(end, { target: { value: '600' } });
    fireEvent.keyDown(end, { key: 'Enter' });
    expect(within(card).getByTestId('ramp-gradient')).toHaveTextContent('1:9.9');
    expect(within(card).getByRole('alert')).toHaveTextContent('Steeper than 1:14');
    fireEvent.click(within(card).getByRole('button', { name: 'Reverse run' }));
    expect(s().model.extrusions.slab.ramp?.dir).toEqual([-0, -1]);
    // Back to a plain slab: no tilt left.
    s().setExtrusionPart('slab', null);
    expect(s().model.extrusions.slab.tilt).toBeUndefined();
    expect(s().model.extrusions.slab.ramp).toBeUndefined();
  });

  it('the generic Height and Base offset fields keep the ramp record and its tilt in step', () => {
    useStore.setState({ model: slabModel() });
    s().setExtrusionPart('slab', 'ramp');
    s().setExtrusionHeight('slab', 250);
    let ex = s().model.extrusions.slab;
    expect(ex).toMatchObject({ height: 250, baseOffset: -250 });
    expect(ex.tilt!.pivotZ).toBe(250);
    s().setExtrusionBaseOffset('slab', 50);
    ex = s().model.extrusions.slab;
    expect(ex.ramp).toMatchObject({ from: 300, to: 727 });
    expect(ex.baseOffset).toBe(50);
  });
});

describe('footings', () => {
  it('Generate Footings puts strips under walls and pads under columns; the card resizes them', () => {
    const m = emptyModel();
    createWall(m, [[0, 0], [5000, 0]], 'S', { thickness: 200 });
    createStructuralMember(m, { kind: 'column', position: [2500, 3000], name: 'C1' });
    useStore.setState({ model: m });
    getCommand('model.generateFootings')!.run(s());
    expect(parts('footing')).toHaveLength(2);
    const strip = parts('footing').find((f) => f.footing?.host === 'wall')!;
    useStore.setState({ selectedExtrusionId: strip.id });
    render(<SelectionSettingsPanel />);
    const card = screen.getByRole('region', { name: 'Strip footing' });
    const depth = within(card).getByRole('spinbutton', { name: 'Depth' });
    fireEvent.change(depth, { target: { value: '700' } });
    fireEvent.keyDown(depth, { key: 'Enter' });
    expect(s().model.extrusions[strip.id]).toMatchObject({ height: 700, baseOffset: -700 });
  });
});

describe('curtain wall', () => {
  it('fills a wall run with the curtain wall type sized to the run and the wall height', () => {
    const m = emptyModel();
    const wallId = createWall(m, [[0, 0], [7200, 0]], 'Glazed', { thickness: 200 });
    m.walls[wallId].height = 3000;
    useStore.setState({ model: m, selectedWallId: wallId });
    getCommand('model.curtainWall')!.run(s());
    const openings = Object.values(s().model.openings ?? {});
    expect(openings).toHaveLength(1);
    const o = openings[0];
    expect(o).toMatchObject({ wallId, distance: 0, width: 7200, sillHeight: 0, headHeight: 3000, kind: 'window' });
    expect(s().spaces[o.typeId!]?.name).toBe('Window - Curtain Wall Grid');
    // 7200 / 1200 = 6 bays: 7 mullions; 3000 / 1500 = 2 rows: 12 panels.
    const resolved = resolveOpeningObject(s().model, o)!;
    const def = s().model.openingTypes![o.typeId!].def;
    const named = (prefix: string) => resolved.filter((p) => def.extrusions[p.key.split('#')[0].split(':')[0]]?.name.startsWith(prefix)).length;
    expect(named('Mullion')).toBe(7);
    expect(named('Glass')).toBe(12);
    // A wall that already has openings is refused with a notice.
    getCommand('model.curtainWall')!.run(s());
    expect(Object.values(s().model.openings ?? {})).toHaveLength(1);
    expect(s().notice).toMatch(/remove its doors and windows/i);
  });

  it('one Undo takes back the curtain wall and the type it built', () => {
    const m = emptyModel();
    const wallId = createWall(m, [[0, 0], [7200, 0]], 'Glazed', { thickness: 200 });
    useStore.setState({ model: m, selectedWallId: wallId });
    const spacesBefore = Object.keys(s().spaces).length;
    getCommand('model.curtainWall')!.run(s());
    expect(Object.keys(s().spaces)).toHaveLength(spacesBefore + 1);
    getCommand('edit.undo')!.run(s());
    expect(Object.values(s().model.openings ?? {})).toHaveLength(0);
    expect(Object.keys(s().spaces)).toHaveLength(spacesBefore);
  });
});

describe('parts plans', () => {
  it('the Document commands make a reflected ceiling plan and a footing plan of the storey', () => {
    useStore.setState({ model: emptyModel() });
    const rcp = getCommand('document.addCeilingPlanView')!.run(s()) as unknown as string;
    const fp = getCommand('document.addFootingPlanView')!.run(s()) as unknown as string;
    expect(s().model.views[rcp]).toMatchObject({ kind: 'plan', partsPlan: 'ceiling', name: 'Reflected Ceiling Plan' });
    expect(s().model.views[fp]).toMatchObject({ kind: 'plan', partsPlan: 'footing', name: 'Footing Plan' });
    expect(s().activeViewId).toBe(fp);
  });

  it('the parts demo builds every part', () => {
    useStore.setState({ model: emptyModel() });
    const views = s().insertPartsDemo();
    expect(parts('ceiling')).toHaveLength(2);
    expect(parts('ramp')).toHaveLength(1);
    expect(parts('footing')).toHaveLength(8);
    expect(Object.values(s().model.openings ?? {}).filter((o) => o.typeId)).toHaveLength(1);
    expect(s().model.views[views.ceiling].partsPlan).toBe('ceiling');
  });
});
