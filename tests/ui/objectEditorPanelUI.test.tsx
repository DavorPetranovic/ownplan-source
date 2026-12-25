// @vitest-environment jsdom
/**
 * Object editor panel, design option 1 ("Object header + tabs", with option
 * 2's Duplicate and Save icons): the header verbs, the tabs, the Duplicate
 * store action (with undo), and the definition row's Navigator menu that now
 * carries Duplicate, Place into <model> and Delete (Dev Note 8100cef5).
 * Uses the REAL store (the ContextPalette pattern).
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { emptyModel } from '@core/index';
import { useStore, hostModel } from '@state/store';
import { undoProject, redoProject } from '@state/slices/spaces';
import { ObjectEditorPanel } from '@ui/panels/ObjectEditorPanel';
import { menuFor, type NavNode } from '@ui/navigator/navModel';
import { deleteTarget, duplicateTarget, placeDefinition, placeTargetId } from '@ui/navigator/navActions';

/** Types a value into a number field and leaves it: the field commits on blur. */
const commitNum = (el: HTMLElement, value: string) => {
  fireEvent.change(el, { target: { value } });
  fireEvent.blur(el);
};

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const s = () => useStore.getState();

const drawRegion = (pts: [number, number][]): void => {
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
};

/** An object editor with one slab, open. */
const setupEditor = () => {
  const id = s().addObjectSpace();
  drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
  return id;
};

const defRow = (id: string): NavNode => ({ key: `def:${id}`, label: 'x', target: { t: 'definition', id } }) as unknown as NavNode;

describe('object editor panel layout', () => {
  it('renders the header verbs and the Members / Variables / Datums tabs', () => {
    setupEditor();
    render(<ObjectEditorPanel />);
    expect(screen.getByRole('button', { name: 'Duplicate object' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close editor' })).toBeInTheDocument();
    const tabs = screen.getAllByRole('tab').map((t) => t.textContent);
    expect(tabs).toEqual(['Members1', 'Variables0', 'Datums0']);
    // Place and Delete left the panel for the Navigator.
    expect(screen.queryByText('Delete editor')).toBeNull();
    expect(screen.queryByText('Place Object')).toBeNull();
  });

  it('the Variables tab hint speaks of the object, not a revolve', () => {
    setupEditor();
    render(<ObjectEditorPanel />);
    fireEvent.click(screen.getByRole('tab', { name: /Variables/ }));
    expect(screen.getByText(/Named values for this object/)).toBeInTheDocument();
    expect(screen.queryByText(/local to this revolve/)).toBeNull();
  });

  it('a selected member shows its placement card; a driven axis edits the variable', () => {
    setupEditor();
    const exId = Object.keys(s().model.extrusions)[0];
    s().toggleInSelection({ kind: 'extrusion', id: exId });
    render(<ObjectEditorPanel />);
    expect(screen.getByText('placement')).toBeInTheDocument();
    const chips = screen.getAllByTitle('Drive this axis by an object variable');
    fireEvent.change(chips[0], { target: { value: '__new' } });
    const v = Object.values(s().model.variables ?? {})[0];
    expect(v).toBeTruthy();
    commitNum(screen.getByTitle(`Value of ${v.name}`), '250');
    expect(s().model.variables![v.id].value).toBe(250);
  });
});

describe('Save and Close', () => {
  it('Save keeps the edits and leaves the editor', () => {
    const id = setupEditor();
    render(<ObjectEditorPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(s().activeSpaceId).not.toBe(id);
    expect(Object.keys(s().inactiveSpaceData[id].model.extrusions)).toHaveLength(1);
  });

  it('Close leaves the editor', () => {
    const id = setupEditor();
    render(<ObjectEditorPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Close editor' }));
    expect(s().activeSpaceId).not.toBe(id);
  });
});

describe('duplicateSpace', () => {
  it('copies the definition and its contents, opens nothing, and undo removes it', () => {
    const id = setupEditor();
    render(<ObjectEditorPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate object' }));
    const copyId = s().spaceOrder[s().spaceOrder.indexOf(id) + 1];
    expect(copyId).not.toBe(id);
    const copy = s().spaces[copyId];
    expect(copy.name).toBe(`${s().spaces[id].name} copy`);
    expect(copy.object).toBeTruthy();
    expect(s().activeSpaceId).toBe(id); // still in the original editor
    const copied = s().inactiveSpaceData[copyId].model;
    expect(Object.keys(copied.extrusions)).toEqual(Object.keys(s().model.extrusions));
    expect(copied.extrusions).not.toBe(s().model.extrusions); // a deep copy

    undoProject(useStore.getState, useStore.setState);
    expect(s().spaces[copyId]).toBeUndefined();
    expect(s().activeSpaceId).toBe(id);
    redoProject(useStore.getState, useStore.setState);
    expect(s().spaces[copyId]).toBeTruthy();
  });

  it('from the Navigator, on the model: a "copy 2" name when "copy" is taken, undo removes it', () => {
    const id = setupEditor();
    s().ensureHostActive();
    const host = s().activeSpaceId;
    s().duplicateSpace(id);
    const key = duplicateTarget({ t: 'definition', id });
    expect(key).toMatch(/^def:/);
    const copyId = key!.slice(4);
    expect(s().spaces[copyId].name).toBe(`${s().spaces[id].name} copy 2`);
    expect(s().activeSpaceId).toBe(host);
    undoProject(useStore.getState, useStore.setState);
    expect(s().spaces[copyId]).toBeUndefined();
  });

  it('the copy is independent: its placed copies point at it, and its model is its own', () => {
    const id = setupEditor();
    s().ensureHostActive();
    const copyId = s().duplicateSpace(id)!;
    expect(copyId).toBeTruthy();
    expect(s().spaces[copyId].id).toBe(copyId);
    // Editing the copy's model does not reach the original's.
    const copyModel = s().inactiveSpaceData[copyId].model;
    const exId = Object.keys(copyModel.extrusions)[0];
    copyModel.extrusions[exId].name = 'Changed';
    expect(s().inactiveSpaceData[id].model.extrusions[exId].name).not.toBe('Changed');
    // A placement of the copy carries the copy's id, never the original's.
    const gid = placeDefinition(copyId);
    expect(gid).toBeTruthy();
    expect(hostModel(s()).groups[gid!]?.source?.spaceId).toBe(copyId);
  });

  it('inside the editor, an edit made after the duplicate undoes first, then the copy goes', () => {
    const id = setupEditor();
    const copyId = s().duplicateSpace(id)!;
    const exId = Object.keys(s().model.extrusions)[0];
    s().setMemberOffset(exId, 'x', 120);
    undoProject(useStore.getState, useStore.setState);
    expect(s().spaces[copyId]).toBeTruthy(); // the edit went first
    expect(s().activeSpaceId).toBe(id);
    undoProject(useStore.getState, useStore.setState);
    expect(s().spaces[copyId]).toBeUndefined();
    expect(s().spaces[id]).toBeTruthy();
    expect(s().activeSpaceId).toBe(id);
  });

  it('refuses a plain model or 2D drawing', () => {
    expect(s().duplicateSpace(s().activeSpaceId)).toBeNull();
  });
});

describe('definition row right-click menu', () => {
  it('lists Open, Rename, Duplicate, Place into <model>, Delete', () => {
    const items = menuFor(defRow('d1'), { sheetOpen: false, host: emptyModel(), placeInto: 'Model' });
    expect(items.map((i) => [i.id, i.label])).toEqual([
      ['open', 'Open'],
      ['rename', 'Rename'],
      ['duplicate', 'Duplicate'],
      ['placeInto', 'Place into Model'],
      ['delete', 'Delete'],
    ]);
    expect(items.at(-1)?.danger).toBe(true);
  });

  it('Place into drops a copy in the model, closing the open editor first', () => {
    const id = setupEditor();
    const hostId = placeTargetId(s());
    expect(hostId).not.toBe(id);
    const gid = placeDefinition(id);
    expect(gid).toBeTruthy();
    expect(s().activeSpaceId).toBe(hostId);
    expect(hostModel(s()).groups[gid!]?.source?.spaceId).toBe(id);
  });

  it('Place into an empty definition is refused and keeps its editor open', () => {
    const id = s().addObjectSpace();
    expect(placeDefinition(id)).toBeNull();
    expect(s().activeSpaceId).toBe(id);
    expect(s().notice).toMatch(/Nothing to place/);
  });

  it('Delete removes the definition, leaving the editor when it is open', () => {
    const id = setupEditor();
    deleteTarget({ t: 'definition', id });
    expect(s().spaces[id]).toBeUndefined();
    expect(s().activeSpaceId).not.toBe(id);
  });
});
