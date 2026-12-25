// @vitest-environment jsdom
/**
 * Dev Note 33840ea1 and the session reply of 2026-11-16:
 *  - one toolbox tool is armed at a time: starting a tool stands the others
 *    down (Object, Section and Text stayed highlighted beside the next tool);
 *  - the Object tool has no panel of its own: its card sits in Properties,
 *    lists the objects, and ends with Layer and Renovation;
 *  - a placed object takes the card's layer and status;
 *  - a section marker takes a layer and a status at creation, both editable.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { isRenoHidden, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import { getCommand, isActive } from '../src/ui/commands';
import { EXCLUSIVE_TOOLS } from '../src/ui/commands/appCommands';
import { ToolProperties, activeCreateTool } from '../src/ui/panels/ToolProperties';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();
const run = (id: string) => getCommand(id)!.run(s());
const activeTools = () => EXCLUSIVE_TOOLS.filter((id) => isActive(getCommand(id)!, s()));

/** Add a layer to the active model. */
const withLayer = (id: string): void => {
  const m = s().model;
  const model: SceneModel = { ...m, layers: { ...m.layers, [id]: { ...Object.values(m.layers)[0], id, name: 'Markers' } } };
  useStore.setState({ model });
};

/** An object editor with one slab, parked; back in the model space. */
const parkedObjectEditor = (): string => {
  const modelId = s().activeSpaceId;
  const objId = s().addObjectSpace();
  s().startDrawRegion('polygon');
  for (const p of [[0, 0], [1000, 0], [1000, 800], [0, 800]] as [number, number][]) s().addDrawPoint(p);
  s().closeDraw();
  s().switchSpace(modelId);
  return objId;
};

describe('one toolbox tool is armed at a time', () => {
  // Tools of the model space's toolbox (the terrain and object-editor tools need their own context).
  const tools = [
    'draw.wall',
    'draw.polygon',
    'draw.fillRegion',
    'draw.polyline',
    'draw.referenceLine',
    'draw.terrain',
    'draw.section',
    'draw.dimension',
    'draw.text',
    'view.measure',
    'insert.place',
    'model.door',
    'model.window',
    'model.stair',
  ];

  it('every tool, started after every other, is the only one highlighted', () => {
    const stuck: string[] = [];
    for (const first of tools) {
      for (const second of tools) {
        if (first === second) continue;
        useStore.setState(INITIAL_STATE, true);
        run(first);
        run(second);
        const on = activeTools();
        if (on.length !== 1 || on[0] !== second) stuck.push(`${first} then ${second}: ${on.join(', ') || 'none'}`);
      }
    }
    expect(stuck).toEqual([]);
  });

  it('the Arrow tool ends the Object tool, and so does a second press of Object', () => {
    run('insert.place');
    expect(s().placePanelOpen).toBe(true);
    expect(isActive(getCommand('select.arrow')!, s())).toBe(false);
    run('select.arrow');
    expect(s().placePanelOpen).toBe(false);
    run('insert.place');
    run('insert.place');
    expect(s().placePanelOpen).toBe(false);
  });
});

describe('the Object tool lives in Properties', () => {
  it('shows a card with the objects and the basics', () => {
    const objId = parkedObjectEditor();
    run('insert.place');
    expect(activeCreateTool(s())).toBe('object');
    render(<ToolProperties />);
    expect(screen.getByText('New object')).toBeInTheDocument();
    expect(screen.getByText(s().spaces[objId].name)).toBeInTheDocument();
    expect(screen.getByLabelText('Layer')).toBeInTheDocument();
    expect(screen.getByLabelText('Renovation')).toBeInTheDocument();
  });

  it('a picked object hangs on the cursor with the card layer and status, and the tool stays armed', () => {
    const objId = parkedObjectEditor();
    withLayer('LM');
    run('insert.place');
    s().setToolDefaults('common', { layerId: 'LM' });
    s().setWorkingRenovationStatus('proposed');
    render(<ToolProperties />);
    fireEvent.click(screen.getByText(s().spaces[objId].name));
    const gid = s().selectedGroupId!;
    expect(s().model.groups[gid]).toMatchObject({ layerId: 'LM', renovation: 'proposed' });
    expect(s().move?.base).toEqual([0, 0]);
    s().moveCursor([2500, 1200]);
    s().commitMove();
    expect(s().model.groups[gid].transform.position).toEqual([2500, 1200]);
    expect(s().placePanelOpen).toBe(true);
    expect(activeCreateTool(s())).toBe('object');
  });
});

describe('a section marker takes a layer and a renovation status', () => {
  const place = (): string => {
    s().placeSectionPoint([0, 0]);
    s().placeSectionPoint([5000, 0]);
    return Object.keys(s().model.sectionLines).at(-1)!;
  };

  it('the Section tool has a card', () => {
    run('draw.section');
    expect(activeCreateTool(s())).toBe('section');
    render(<ToolProperties />);
    expect(screen.getByText('New section')).toBeInTheDocument();
    expect(screen.getByLabelText('Layer')).toBeInTheDocument();
  });

  it('a new marker is stamped from the card, and both values can be changed', () => {
    withLayer('LM');
    run('draw.section');
    s().setToolDefaults('common', { layerId: 'LM' });
    s().setWorkingRenovationStatus('demolition');
    const id = place();
    expect(s().model.sectionLines[id]).toMatchObject({ layerId: 'LM', renovation: 'demolition' });
    s().setSectionLayer(id, null);
    s().setSectionRenovation(id, 'existing');
    expect(s().model.sectionLines[id].layerId).toBeUndefined();
    expect(s().model.sectionLines[id].renovation).toBeUndefined();
    s().setSectionRenovation(id, 'proposed');
    expect(s().model.sectionLines[id].renovation).toBe('proposed');
  });

  it('with no layer picked and status existing, the marker carries neither field', () => {
    run('draw.section');
    const id = place();
    expect('layerId' in s().model.sectionLines[id]).toBe(false);
    expect('renovation' in s().model.sectionLines[id]).toBe(false);
  });

  it('a filter that hides a status hides the marker of that status', () => {
    run('draw.section');
    s().setWorkingRenovationStatus('proposed');
    const id = place();
    const m = s().model;
    const line = m.sectionLines[id];
    const filter = Object.values(m.renovationFilters)[0];
    const ctx = { filter: { ...filter, perStatus: { ...filter.perStatus, proposed: 'hide' as const } }, styles: m.renovationStyles };
    expect(isRenoHidden(line, ctx as Parameters<typeof isRenoHidden>[1])).toBe(true);
    expect(isRenoHidden({ ...line, renovation: undefined }, ctx as Parameters<typeof isRenoHidden>[1])).toBe(false);
  });
});
