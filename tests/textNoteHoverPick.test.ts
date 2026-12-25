// @vitest-environment jsdom
/**
 * Dev Note dd63ce3b, "Wall note not popping up on the tab list": a text note
 * placed on a wall was never a hover-pick candidate, so Tab cycled the wall,
 * its run and its edge but never offered the note. Notes now join the list
 * through the glyph box their renderer measured (`textNoteBoxes`).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { emptyModel, textNoteCandidatesAt, type TextAnno } from '@core/index';
import { useStore } from '@state/store';
import { setTextNoteBox, textNoteBoxes } from '@state/textNoteBoxes';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  textNoteBoxes.clear();
});
const s = () => useStore.getState();

const drawRoom = () => {
  s().startDrawWall();
  s().setDrawShape('rectangle');
  s().addDrawPoint([0, 0]);
  s().setDrawDelta('x', 4000);
  s().setDrawDelta('y', 3000);
  s().commitDrawShape();
};

describe('text note on a wall in the Tab list (dd63ce3b)', () => {
  it('offers the note first and the wall beneath it on Tab', () => {
    drawRoom();
    const id = s().addText([2000, 0], 'Wall note');
    setTextNoteBox(id, 1200, 300);
    s().updateHoverAt([2000, 0], 50, [0, 0]);
    const cands = s().hover!.candidates;
    expect(cands[0]).toEqual({ kind: 'text', id });
    expect(cands.some((c) => c.kind === 'wall')).toBe(true);
    // Tab moves past the note onto the wall stack.
    s().cycleHover(); // first Tab reveals the list
    s().cycleHover();
    expect(s().hover!.candidates[s().hover!.index].kind).not.toBe('text');
  });

  it('commits a note pick as an annotation selection', () => {
    drawRoom();
    const id = s().addText([2000, 0], 'Wall note');
    setTextNoteBox(id, 1200, 300);
    s().updateHoverAt([2000, 100], 50, [0, 0]);
    s().commitPick(false, 0, 0);
    expect(s().selectedAnnotationId).toBe(id);
  });

  it('a note never laid out (no box) or off the storey is not offered', () => {
    drawRoom();
    const id = s().addText([2000, 0], 'Wall note');
    s().updateHoverAt([2000, 0], 50, [0, 0]);
    expect(s().hover!.candidates.some((c) => c.kind === 'text')).toBe(false);
    setTextNoteBox(id, 1200, 300);
    s().updateHoverAt([2000, 0], 50, [0, 0], { levelId: 'some-other-storey', viewId: null });
    expect(s().hover?.candidates.some((c) => c.kind === 'text') ?? false).toBe(false);
  });

  it('a note does not steal the pick from an element just outside its box', () => {
    // The note's click target is its box only; within snap range of the box but
    // outside it, the wall line under the cursor stays the default pick.
    drawRoom();
    const id = s().addText([2000, 500], 'Beside the wall');
    setTextNoteBox(id, 1200, 300); // box spans y 350..650
    s().updateHoverAt([2000, 320], 50, [0, 0]);
    const first = s().hover?.candidates[0];
    expect(first?.kind).not.toBe('text');
    expect(s().hover?.candidates.some((c) => c.kind === 'text') ?? false).toBe(false);
    // Inside the box the note is still the pick.
    s().updateHoverAt([2000, 400], 50, [0, 0]);
    expect(s().hover!.candidates[0]).toEqual({ kind: 'text', id });
  });

  it('hit-tests the rotated box', () => {
    const m = emptyModel();
    const a: TextAnno = { id: 't', kind: 'text', position: [0, 0], text: 'x', rotation: Math.PI / 2 };
    m.annotations.t = a;
    const boxes = new Map([['t', [1000, 200] as const]]);
    // Rotated a quarter turn, the 1000 mm run lies along y.
    expect(textNoteCandidatesAt(m, [0, 450], boxes, 'L')).toHaveLength(1);
    expect(textNoteCandidatesAt(m, [450, 0], boxes, 'L')).toHaveLength(0);
  });
});
