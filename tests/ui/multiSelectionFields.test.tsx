// @vitest-environment jsdom
/**
 * Requests 3e2b0fff: with several elements selected the Properties header says
 * what is selected, and each kind lists the fields its own card has, "Mixed"
 * where the elements differ; an edit reaches all of them in one undo step.
 */
import './indexedDBStub'; // must load before @state/store
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LEVEL_0_ID,
  createOpening,
  createPolygonProfile,
  createRailing,
  createRoof,
  createRoom,
  createStair,
  createStructuralMember,
  createWall,
  emptyModel,
  type Id,
  type SceneModel,
} from '@core/index';
import { bulkEdit } from '@state/bulkEdit';
import { useStore, type SelectedRef } from '@state/store';
import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { multiSummary } from '@ui/panels/multiSummary';

const INITIAL = useStore.getState();
const s = () => useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL, true);
});

const hold = (m: SceneModel, refs: SelectedRef[]) => {
  useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, multiSelection: refs });
  render(<SelectionSettingsPanel />);
};
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, v: string) => {
  fireEvent.change(field(label), { target: { value: v } });
  fireEvent.keyDown(field(label), { key: 'Enter' });
};
const steps = () => s().history.past.length;

const fourColumns = () => {
  const m = emptyModel();
  m.materials.conc = { id: 'conc', name: 'Concrete', color: '#999999' } as SceneModel['materials'][string];
  const ids = [0, 1, 2, 3].map((i) => createStructuralMember(m, { kind: 'column', position: [i * 3000, 0], levelId: LEVEL_0_ID }) as Id);
  return { m, ids };
};

describe('four columns', () => {
  it('the header counts them and the group is open with the column card\'s fields', () => {
    const { m, ids } = fourColumns();
    hold(m, ids.map((id) => ({ kind: 'structural', id })));
    expect(screen.getByText('4 columns')).toBeInTheDocument();
    expect(screen.queryByText('nothing selected')).toBeNull();
    for (const l of ['Profile', 'Material', 'Rotation', 'Mirrored', 'Base offset', 'Top link', 'Layer', 'Level']) expect(screen.getByLabelText(l), l).toBeInTheDocument();
    expect(field('Rotation').value).toBe('0');
  });

  it('a value reaches all four in one undo step', () => {
    const { m, ids } = fourColumns();
    hold(m, ids.map((id) => ({ kind: 'structural', id })));
    const before = steps();
    type('Rotation', '45');
    expect(steps()).toBe(before + 1);
    for (const id of ids) expect(s().model.structuralMembers![id]).toMatchObject({ rotation: Math.PI / 4 });
    fireEvent.change(screen.getByLabelText('Material'), { target: { value: 'conc' } });
    fireEvent.click(field('Mirrored'));
    expect(steps()).toBe(before + 3);
    for (const id of ids) expect(s().model.structuralMembers![id]).toMatchObject({ materialId: 'conc', mirrored: true });
    s().undo();
    for (const id of ids) expect(s().model.structuralMembers![id].mirrored).toBeFalsy();
    for (const id of ids) expect(s().model.structuralMembers![id].materialId).toBe('conc');
  });

  it('a differing value reads Mixed, and typing one makes them equal', () => {
    const { m, ids } = fourColumns();
    (m.structuralMembers![ids[1]] as { baseOffset?: number }).baseOffset = 300;
    hold(m, ids.map((id) => ({ kind: 'structural', id })));
    expect(field('Base offset').value).toBe('');
    expect(field('Base offset').placeholder).toBe('Mixed');
    type('Base offset', '150');
    for (const id of ids) expect(s().model.structuralMembers![id]).toMatchObject({ baseOffset: 150 });
    expect(field('Base offset').value).toBe('150');
  });

  it('leaving a Mixed field untouched writes nothing', () => {
    const { m, ids } = fourColumns();
    (m.structuralMembers![ids[1]] as { baseOffset?: number }).baseOffset = 300;
    hold(m, ids.map((id) => ({ kind: 'structural', id })));
    const before = steps();
    fireEvent.focus(field('Base offset'));
    fireEvent.blur(field('Base offset'));
    expect(steps()).toBe(before);
  });
});

describe('beams beside columns', () => {
  it('are two groups, folded, and each writes only its own', () => {
    const { m, ids } = fourColumns();
    m.layers.L = { id: 'L', name: 'L' };
    const beam = createStructuralMember(m, { kind: 'beam', start: [0, 0], end: [3000, 0], startZ: 2400, endZ: 2400, levelId: LEVEL_0_ID }) as Id;
    hold(m, [...ids, beam].map((id) => ({ kind: 'structural', id })));
    expect(screen.getByText('4 columns · 1 beam')).toBeInTheDocument();
    expect(screen.queryByLabelText('Layer')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Beams/ }));
    type('End height', '2700');
    fireEvent.change(screen.getByLabelText('Layer'), { target: { value: 'L' } });
    expect(s().model.structuralMembers![beam]).toMatchObject({ endZ: 2700, layerId: 'L' });
    for (const id of ids) expect(s().model.structuralMembers![id].layerId).toBeUndefined();
  });
});

describe('the other kinds', () => {
  it('roofs, railings, rooms and stairs take a shared value', () => {
    const m = emptyModel();
    const two = (make: (x: number) => Id | null) => [make(0)!, make(20000)!];
    const roofs = two((x) => createRoof(m, { footprint: [[x, 0], [x + 6000, 0], [x + 6000, 5000], [x, 5000]], levelId: LEVEL_0_ID }));
    const rails = two((x) => createRailing(m, { path: [[x, 9000], [x + 3000, 9000]], levelId: LEVEL_0_ID }));
    const rooms = two((x) => createRoom(m, { boundary: [[x, 0], [x + 3000, 0], [x + 3000, 2500], [x, 2500]], levelId: LEVEL_0_ID }));
    const stairs = two((x) => createStair(m, { position: [x, 12000], rotation: 0, levelId: LEVEL_0_ID }));
    const held = (kind: SelectedRef['kind'], ids: Id[]) => {
      cleanup();
      hold(s().model === INITIAL.model ? m : s().model, ids.map((id) => ({ kind, id }) as SelectedRef));
    };
    held('roof', roofs);
    type('Pitch', '30');
    type('Overhang', '600');
    for (const id of roofs) expect(s().model.roofs![id]).toMatchObject({ overhang: 600 });
    for (const id of roofs) expect(s().model.roofs![id].pitch).toBeCloseTo(Math.PI / 6, 9);

    held('railing', rails);
    type('Height', '1100');
    for (const id of rails) expect(s().model.railings![id].height).toBe(1100);

    held('room', rooms);
    type('Floor', 'Oak');
    fireEvent.click(field('Fill'));
    for (const id of rooms) expect(s().model.rooms![id]).toMatchObject({ fill: false, finishes: { floor: 'Oak' } });

    held('stair', stairs);
    expect(screen.getByText('2 stairs')).toBeInTheDocument();
    type('Base offset', '200');
    fireEvent.click(field('Stairwell'));
    type('Width', '1200');
    for (const id of stairs) expect(s().model.stairs![id]).toMatchObject({ baseOffset: 200, cutsSlabs: true, params: { width: 1200 } });
  });

  it('walls and solids take a base offset; solids a height', () => {
    const m = emptyModel();
    const walls = [0, 5000].map((y) => createWall(m, [[0, y], [4000, y]], 'W', { levelId: LEVEL_0_ID }) as Id);
    const solids = ['a', 'b'].map((id, i) => {
      const x = i * 5000;
      const profileId = createPolygonProfile(m, [[x, 0], [x + 1000, 0], [x + 1000, 1000], [x, 1000]], id);
      m.extrusions[id] = { id, name: id, profileId, holeProfileIds: [], height: 200 + i, levelId: LEVEL_0_ID } as unknown as SceneModel['extrusions'][string];
      return id;
    });
    hold(m, walls.map((id) => ({ kind: 'wall', id })));
    type('Base offset', '-100');
    for (const id of walls) expect(s().model.walls[id].baseOffset).toBe(-100);
    cleanup();
    hold(s().model, solids.map((id) => ({ kind: 'extrusion', id })));
    expect(field('Height').placeholder).toBe('Mixed');
    const before = steps();
    type('Height', '300');
    expect(steps()).toBe(before + 1);
    for (const id of solids) expect(s().model.extrusions[id].height).toBe(300);
  });
});

describe('solids something else sets', () => {
  const solids = (over: object) => {
    const m = emptyModel();
    m.slabTypes = { t: { id: 't', name: 'Floor 300', layers: [{ name: 'S', thickness: 300 }] } } as unknown as SceneModel['slabTypes'];
    const ids = ['a', 'b'].map((id, i) => {
      const x = i * 5000;
      const profileId = createPolygonProfile(m, [[x, 0], [x + 1000, 0], [x + 1000, 1000], [x, 1000]], id);
      m.extrusions[id] = { id, name: id, profileId, holeProfileIds: [], height: 200, levelId: LEVEL_0_ID, ...over } as unknown as SceneModel['extrusions'][string];
      return id;
    });
    return { m, refs: ids.map((id): SelectedRef => ({ kind: 'extrusion', id })) };
  };

  it('plain slabs offer a build-up, ceilings do not', () => {
    const plain = solids({});
    hold(plain.m, plain.refs);
    expect(screen.getByLabelText('Build-up')).toBeInTheDocument();
    cleanup();
    const ceilings = solids({ part: 'ceiling' });
    hold(ceilings.m, ceilings.refs);
    expect(screen.queryByLabelText('Build-up')).toBeNull();
  });

  it('a parameter-driven height shows the height it has and is not editable', () => {
    const { m, refs } = solids({ heightParameterId: 'p' });
    m.parameters.p = { id: 'p', name: 'H', value: 2700 } as SceneModel['parameters'][string];
    hold(m, refs);
    expect(field('Height').value).toBe('2700');
    expect(field('Height').disabled).toBe(true);
  });
});

it('in an object, a height its variable drives is not editable', () => {
  const m = emptyModel();
  const ids = ['a', 'b'].map((id, i) => {
    const x = i * 5000;
    const profileId = createPolygonProfile(m, [[x, 0], [x + 1000, 0], [x + 1000, 1000], [x, 1000]], id);
    m.extrusions[id] = { id, name: id, profileId, holeProfileIds: [], height: 700, levelId: LEVEL_0_ID } as unknown as SceneModel['extrusions'][string];
    return id;
  });
  m.variables = {
    v: { id: 'v', name: 'H', value: 700, unit: 'mm', bindings: ids.map((memberId) => ({ target: 'memberHeight', memberId })) },
  } as unknown as SceneModel['variables'];
  hold(m, ids.map((id): SelectedRef => ({ kind: 'extrusion', id })));
  expect(field('Height').disabled).toBe(true);
  expect(field('Base offset').disabled).toBe(false);
});

it('walls: a thickness a parameter drives stays; undone elements do not count', () => {
  const m = emptyModel();
  m.parameters.p = { id: 'p', name: 'T', value: 230 } as SceneModel['parameters'][string];
  for (const [i, id] of ['w1', 'w2'].entries()) createWall(m, [[0, i * 2000], [4000, i * 2000]], id, { thickness: 100, wallId: id });
  m.walls.w1.thicknessParameterId = 'p';
  hold(m, ['w1', 'w2', 'gone'].map((id): SelectedRef => ({ kind: 'wall', id })));
  useStore.setState({ selectedEdgeIds: ['gone-edge'] });
  expect(screen.queryByRole('button', { name: /Edges/ })).toBeNull();
  type('Thickness', '150');
  expect(s().model.walls.w1.thicknessParameterId).toBe('p');
  expect(s().model.walls.w2.thickness).toBe(150);
});

it('ten thousand elements take one edit', () => {
  const ids = Array.from({ length: 12000 }, (_, i) => `l${i}`);
  useStore.setState({ model: emptyModel() });
  const before = steps();
  let n = 0;
  bulkEdit(ids.slice(0, 12000), () => {
    // The lightest setter there is: what is under test is the composing, not the pipeline.
    if (n++ === 0) s().addLevel('Up', 3000);
    else s().renameLevel(LEVEL_0_ID, `L${n}`);
  });
  expect(steps()).toBe(before + 1);
  expect(s().model.levels[LEVEL_0_ID].name).toBe('L12000');
});

describe('windows sharing a wall', () => {
  const windows = (gap: number) => {
    const m = emptyModel();
    const wallId = createWall(m, [[0, 0], [8000, 0]], 'W', { levelId: LEVEL_0_ID }) as Id;
    const at = (distance: number) => createOpening(m, { wallId, segIndex: 0, kind: 'window', distance, width: 900, sillHeight: 900, headHeight: 2100 } as Parameters<typeof createOpening>[1]) as Id;
    return { m, ids: [at(500), at(500 + 900 + gap)] };
  };

  it('take a width, sill and head together, in one step each', () => {
    const { m, ids } = windows(2000);
    hold(m, ids.map((id) => ({ kind: 'opening', id })));
    expect(screen.getByText('2 windows')).toBeInTheDocument();
    const before = steps();
    type('Width', '1200');
    type('Sill', '600');
    type('Head', '2400');
    expect(steps()).toBe(before + 3);
    for (const id of ids) expect(s().model.openings![id]).toMatchObject({ width: 1200, sillHeight: 600, headHeight: 2400 });
  });

  it('a Mixed head can be cleared: both run to the wall top', () => {
    const { m, ids } = windows(2000);
    (m.openings![ids[1]] as { headHeight?: number }).headHeight = 2000;
    hold(m, ids.map((id) => ({ kind: 'opening', id })));
    expect(field('Head').placeholder).toBe('Mixed');
    const before = steps();
    fireEvent.change(field('Head'), { target: { value: '5' } });
    type('Head', '');
    expect(steps()).toBe(before + 1);
    for (const id of ids) expect(s().model.openings![id].headHeight).toBeUndefined();
  });

  it('one that would run into the other stays as it was and the notice counts it', () => {
    const { m, ids } = windows(200);
    hold(m, ids.map((id) => ({ kind: 'opening', id })));
    type('Width', '1500');
    // The first would run into the second; the second has room to its right.
    expect(s().model.openings![ids[0]].width).toBe(900);
    expect(s().model.openings![ids[1]].width).toBe(1500);
    expect(s().notice).toMatch(/^1 of 2 not changed: /);
  });
});

describe('the header', () => {
  it('names every kind it holds', () => {
    const { m, ids } = fourColumns();
    m.filledRegions.f = { id: 'f' } as SceneModel['filledRegions'][string];
    for (const id of ['e1', 'e2']) m.edges[id] = { id } as SceneModel['edges'][string];
    m.freeforms = { x: { id: 'x' } } as unknown as SceneModel['freeforms'];
    m.importedModels.y = { id: 'y' } as SceneModel['importedModels'][string];
    m.roofs = { z: { id: 'z' } } as unknown as SceneModel['roofs'];
    const refs: SelectedRef[] = [
      { kind: 'structural', id: ids[0] },
      { kind: 'filledRegion', id: 'f' },
      { kind: 'freeform', id: 'x' },
      { kind: 'importedModel', id: 'y' },
      { kind: 'roof', id: 'z' },
    ];
    expect(multiSummary(m, ['e1', 'e2'], refs)).toEqual(['2 edges', '1 column', '1 fill', '1 free form', '1 imported model', '1 roof']);
  });

  it('an undone element no longer counts', () => {
    const { m, ids } = fourColumns();
    hold(m, ids.map((id) => ({ kind: 'structural', id })));
    expect(multiSummary(m, [], [{ kind: 'structural', id: 'gone' }, { kind: 'structural', id: ids[0] }])).toEqual(['1 column']);
  });
});
