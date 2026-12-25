// @vitest-environment jsdom
/**
 * Text boxes, state and palette (Dev Note 6097d693, v112): Document > Text box
 * draws the box, then arms the text tool to place a note at its centre in one
 * commit (the outline a profile of real edges); a selected note takes a box
 * from its palette; a degenerate or self-crossing outline is refused; Remove
 * box drops the outline and the frame. Editing the outline afterwards is a
 * fill outline's editing (textBoxEdit.test.ts).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useStore } from '@state/store';
import { emptyModel, textBoxRing, LEVEL_0_ID, type TextAnno } from '@core/index';
import { getCommand } from '@ui/commands';
import { SelectionActions } from '@ui/palette/SelectionActions';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const note = (id: string) => s().model.annotations[id] as TextAnno;
const ring = (id: string) => textBoxRing(s().model, note(id));
const past = () => s().history.past.length;

beforeEach(() => {
  useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
});
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

/** A 4000 x 2000 rectangle drawn with the Rectangle method from (1000, 1000). */
const drawRect = () => {
  s().addDrawPoint([1000, 1000]);
  s().setDrawCursor([5000, 3000]);
  s().commitDrawShape();
};

describe('a new text box', () => {
  it('draws a rectangle, then arms the text tool with the box and the cursor at its centre', () => {
    getCommand('draw.textBox')!.run(s());
    expect(s().draw).toMatchObject({ mode: 'textBox', shape: 'rectangle' });
    expect(s().draw?.textBoxTarget).toBeUndefined();
    const before = past();
    drawRect();
    expect(s().draw).toBeNull();
    expect(past()).toBe(before); // drawing the box commits nothing
    expect(s().textTool?.boundary).toHaveLength(4);
    expect(s().textTool?.cursor).toEqual([3000, 2000]);
    // The cursor stays at the box while the tool holds it.
    s().textToolCursor([9000, 9000]);
    expect(s().textTool?.cursor).toEqual([3000, 2000]);
  });

  it('places the note at the box centre with the box in one commit; one undo removes it', () => {
    s().startDrawTextBox();
    drawRect();
    s().setTextToolText('Words that wrap');
    const before = past();
    s().placeText([9000, 9000]);
    expect(past()).toBe(before + 1);
    const notes = Object.values(s().model.annotations).filter((a) => a.kind === 'text') as TextAnno[];
    expect(notes).toHaveLength(1);
    expect(notes[0].position).toEqual([3000, 2000]);
    expect(textBoxRing(s().model, notes[0])).toHaveLength(4);
    expect(Object.keys(s().model.edges)).toHaveLength(4);
    expect(notes[0].levelId).toBe(LEVEL_0_ID);
    // The tool goes back to drawing the next box.
    expect(s().textTool).toBeNull();
    expect(s().draw).toMatchObject({ mode: 'textBox', shape: 'rectangle', points: [] });
    s().undo();
    expect(Object.values(s().model.annotations).filter((a) => a.kind === 'text')).toHaveLength(0);
    expect(Object.keys(s().model.edges)).toHaveLength(0);
  });

  it('a self-crossing outline is refused and the text tool is not armed', () => {
    s().startDrawTextBox();
    s().setDrawShape('polygon');
    s().closeDraw([[0, 0], [1000, 1000], [1000, 0], [0, 1000]]);
    expect(s().textTool).toBeNull();
    expect(s().notice).toBe('Shape crosses itself.');
  });
});

describe('a box for an existing note', () => {
  const place = () => s().addText([0, 0], 'Note', undefined, 'model');

  it('startDrawTextBox(id) gives the drawn box to that note and selects it', () => {
    const id = place();
    s().startDrawTextBox(id);
    expect(s().draw?.textBoxTarget).toBe(id);
    const before = past();
    drawRect();
    expect(past()).toBe(before + 1);
    expect(ring(id)).toEqual([[1000, 1000], [5000, 1000], [5000, 3000], [1000, 3000]]);
    expect(s().selectedAnnotationId).toBe(id);
    expect(s().textTool).toBeNull();
  });

  it('a self-crossing outline drawn for a note is refused', () => {
    const id = place();
    s().startDrawTextBox(id);
    s().setDrawShape('polygon');
    const before = past();
    s().closeDraw([[0, 0], [1000, 1000], [1000, 0], [0, 1000]]);
    expect(s().notice).toBe('Shape crosses itself.');
    expect(note(id).boxProfileId).toBeUndefined();
    expect(past()).toBe(before);
  });

  it('setTextBox refuses 2 points and a note hosted on a section or bound to one plan view', () => {
    const id = place();
    const before = past();
    expect(s().setTextBox(id, { points: [[0, 0], [1000, 0]] })).toBe(false);
    const m = structuredClone(s().model);
    (m.annotations[id] as TextAnno).viewId = 'v1';
    useStore.setState({ model: m });
    expect(s().setTextBox(id, { points: [[0, 0], [1000, 0], [1000, 500]] })).toBe(false);
    expect(note(id).boxProfileId).toBeUndefined();
    expect(past()).toBe(before);
  });

  it('a new box replaces the old outline, edges and all', () => {
    const id = place();
    expect(s().setTextBox(id, { points: [[0, 0], [1000, 0], [1000, 500]] })).toBe(true);
    const first = note(id).boxProfileId;
    expect(s().setTextBox(id, { points: [[0, 0], [2000, 0], [2000, 900], [0, 900]] })).toBe(true);
    expect(note(id).boxProfileId).not.toBe(first);
    expect(s().model.profiles[first!]).toBeUndefined();
    expect(Object.keys(s().model.edges)).toHaveLength(4);
  });

  it('null removes the box and the frame in one step', () => {
    const id = place();
    expect(s().setTextBox(id, { points: [[0, 0], [1000, 0], [1000, 500]] })).toBe(true);
    s().setTextFrame(id, true);
    expect(note(id).frame).toBe(true);
    const before = past();
    expect(s().setTextBox(id, null)).toBe(true);
    expect(past()).toBe(before + 1);
    expect(note(id).boxProfileId).toBeUndefined();
    expect(note(id).frame).toBeUndefined();
    expect(Object.keys(s().model.edges)).toHaveLength(0);
    expect(s().setTextBox(id, null)).toBe(false);
  });

  it('setTextFrame is one undo step', () => {
    const id = place();
    s().setTextBox(id, { points: [[0, 0], [1000, 0], [1000, 500]] });
    const before = past();
    s().setTextFrame(id, true);
    expect(past()).toBe(before + 1);
    s().setTextFrame(id, true); // no change, no step
    expect(past()).toBe(before + 1);
    s().undo();
    expect(note(id).frame).toBeUndefined();
    expect(ring(id)).toHaveLength(3);
  });
});

describe('the palette verbs', () => {
  it('a sole note offers Text box; with a box it offers Add area, Subtract area and Remove box', () => {
    const id = s().addText([0, 0], 'Note');
    s().selectAnnotation(id);
    render(createElement(SelectionActions));
    expect(screen.getByRole('button', { name: 'Edit text' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove box' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add area' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Text box' }));
    expect(s().draw).toMatchObject({ mode: 'textBox', textBoxTarget: id });
    cleanup();

    s().cancelDraw();
    s().setTextBox(id, { points: [[0, 0], [1000, 0], [1000, 500]] });
    s().selectAnnotation(id);
    render(createElement(SelectionActions));
    expect(screen.queryByRole('button', { name: 'Text box' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add area' }));
    expect(s().draw).toMatchObject({ mode: 'regionAdd', regionTarget: { kind: 'textBox', id } });
    cleanup();

    s().cancelDraw();
    s().selectAnnotation(id);
    render(createElement(SelectionActions));
    fireEvent.click(screen.getByRole('button', { name: 'Subtract area' }));
    expect(s().draw).toMatchObject({ mode: 'regionSubtract', regionTarget: { kind: 'textBox', id } });
    cleanup();

    s().cancelDraw();
    s().selectAnnotation(id);
    render(createElement(SelectionActions));
    fireEvent.click(screen.getByRole('button', { name: 'Remove box' }));
    expect(note(id).boxProfileId).toBeUndefined();
  });
});
