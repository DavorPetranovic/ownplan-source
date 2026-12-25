import './ui/indexedDBStub'; // must load before @state/store
/**
 * A text box outline (v112) is edited exactly as a filled region's outline:
 * a profile of real edges that the plan's edges and corners, the shared
 * vertex / edge palettes, Move, Add vertex, fillets and Tab reach. These
 * tests drive the store and the hover pick as the canvas does.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  allSnapCandidates,
  createFilledRegion,
  edgeIdsOnLevel,
  edgeLayerId,
  emptyModel,
  entitiesInRect,
  hiddenLayerEdgeIds,
  hiddenTextBoxEdgeIds,
  noteFrameBoundary,
  renoContext,
  renoHiddenProfileIds,
  textBoxRing,
  visibleWorldEdges,
  wallSnapCandidates,
  LEVEL_0_ID,
  type Id,
  type SceneModel,
  type TextAnno,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { useStore } from '@state/store';
import { setTextNoteBox, textNoteBoxes } from '@state/textNoteBoxes';
import { snapVisibilityOf } from '@state/snapVisibility';
import { textBoxFocusOf } from '@state/textBoxFocus';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const RECT: Vec2[] = [[0, 0], [4000, 0], [4000, 2000], [0, 2000]];
const note = (id: Id) => s().model.annotations[id] as TextAnno;
const boxEdgeIds = (id: Id, m: SceneModel = s().model): Id[] => m.profiles[note(id).boxProfileId!]?.edgeIds ?? [];
const past = () => s().history.past.length;

beforeEach(() => {
  const m = emptyModel();
  m.levels.L1 = { id: 'L1', name: 'Level 1', elevation: 3000 };
  useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {} });
});
afterEach(() => {
  textNoteBoxes.clear();
  useStore.setState(INITIAL_STATE, true);
});

/** A boxed plan note at the centre of RECT, its glyph box as the canvas records it (the outline's block). */
const boxedNote = (frame = false): Id => {
  const id = s().addText([2000, 1000], 'Words that wrap inside the box', undefined, 'model', null, undefined, undefined, { points: RECT });
  if (frame) s().setTextFrame(id, true);
  setTextNoteBox(id, [4000, 2000, 0, 0]);
  return id;
};

/** The hover candidates under `p`, as the plan's pointer asks for them. */
const hoverAt = (p: Vec2) => {
  s().updateHoverAt(p, 50, [0, 0]);
  return s().hover?.candidates ?? [];
};

/** Pick the first candidate of `kind` under `p`, as a click with that row chosen. */
const click = (p: Vec2, kind: string) => {
  const cands = hoverAt(p);
  const i = cands.findIndex((c) => c.kind === kind);
  expect(i, `${kind} under ${p}`).toBeGreaterThanOrEqual(0);
  useStore.setState({ hover: { ...s().hover!, index: i } });
  s().commitPick(false, 0, 0);
};

describe('a drawn text box', () => {
  it('becomes a closed profile of real edges, a drawn arc an arc edge', () => {
    s().startDrawTextBox();
    s().setDrawShape('polygon');
    // One arc side: the sweep of the segment from the 2nd to the 3rd point.
    useStore.setState({ draw: { ...s().draw!, sweeps: [0, 0.6, 0] } });
    s().closeDraw(RECT);
    s().setTextToolText('Words');
    s().placeText([0, 0]);
    const n = Object.values(s().model.annotations).find((a) => a.kind === 'text') as TextAnno;
    const p = s().model.profiles[n.boxProfileId!];
    expect(p.type).toBe('closedProfile');
    expect(p.edgeIds).toHaveLength(4);
    const edges = p.edgeIds.map((e) => s().model.edges[e]);
    expect(edges.every((e) => e.profileId === p.id)).toBe(true);
    expect(edges[1].sweep).toBe(0.6);
    expect(edges.filter((e) => e.sweep).length).toBe(1);
    // The words wrap in the tessellated arc.
    expect(textBoxRing(s().model, n)!.length).toBeGreaterThan(4);
  });

  it('shows on its note storey only, follows a storey change, and hides with the note layer and renovation filter', () => {
    const id = boxedNote();
    const edges = boxEdgeIds(id);
    expect(edges.every((e) => edgeIdsOnLevel(s().model, LEVEL_0_ID).has(e))).toBe(true);
    expect(edges.some((e) => edgeIdsOnLevel(s().model, 'L1').has(e))).toBe(false);
    s().selectAnnotation(id);
    s().assignSelectionToLevel('L1');
    expect(edges.every((e) => edgeIdsOnLevel(s().model, 'L1').has(e))).toBe(true);
    expect(edges.some((e) => edgeIdsOnLevel(s().model, LEVEL_0_ID).has(e))).toBe(false);

    const m = structuredClone(s().model);
    (m.annotations[id] as TextAnno).layerId = 'lay';
    expect(edgeLayerId(m, edges[0])).toBe('lay');
    expect(edges.every((e) => hiddenLayerEdgeIds(m, { lay: true }).has(e))).toBe(true);
    expect(hiddenLayerEdgeIds(m, {}).size).toBe(0);

    (m.annotations[id] as TextAnno).renovation = 'demolition';
    m.renovationFilters.f = { id: 'f', name: 'f', perStatus: { existing: 'show', demolition: 'hide', proposed: 'show' } };
    expect(renoHiddenProfileIds(m, renoContext(m, 'f'))?.has(note(id).boxProfileId!)).toBe(true);
  });
});

describe('the pick, as a fill outline', () => {
  /** The kinds under `p`, the box's note read as the fill it stands in for. */
  const kinds = (p: Vec2) => hoverAt(p).map((c) => (c.kind === 'text' ? 'filledRegion' : c.kind));

  it('a corner gives vertex, edges, then the note; inside gives the note; the same order as a fill', () => {
    const id = boxedNote(true);
    // Just inside the corner (a point on the outline itself is in neither the fill nor the box).
    const corner = kinds([3990, 1990]);
    expect(corner[0]).toBe('vertex');
    expect(corner.slice(1, 3)).toEqual(['edge', 'edge']);
    expect(corner).toContain('filledRegion');
    const insideBox = hoverAt([1000, 1000]);
    expect(insideBox[0]).toEqual({ kind: 'text', id });

    // The same outline as a filled region, in a model of its own.
    const boxKinds = { corner, edge: kinds([2000, 1995]) };
    const m = emptyModel();
    createFilledRegion(m, RECT, 'F');
    useStore.setState({ model: m });
    textNoteBoxes.clear();
    expect(kinds([3990, 1990])).toEqual(boxKinds.corner);
    expect(kinds([2000, 1995])).toEqual(boxKinds.edge);
    expect(boxKinds.edge).toEqual(['edge', 'filledRegion']);
  });

  it('Tab walks from the corner to the edges and the note', () => {
    const id = boxedNote(true);
    hoverAt([3990, 1990]);
    const list = s().hover!.candidates;
    expect(list.map((c) => c.kind)).toEqual(['vertex', 'edge', 'edge', 'text']);
    s().cycleHover(); // the first Tab shows the list
    for (let i = 1; i < list.length; i++) s().cycleHover();
    expect(s().hover!.candidates[s().hover!.index]).toEqual({ kind: 'text', id });
  });

  it('an unframed outline is not picked at rest, and is while its note is selected', () => {
    const id = boxedNote(false);
    expect(kinds([4000, 2000]).filter((k) => k === 'vertex' || k === 'edge')).toEqual([]);
    s().selectAnnotation(id);
    expect(kinds([4000, 2000]).slice(0, 3)).toEqual(['vertex', 'edge', 'edge']);
    // A click on its corner leaves the note for the corner: the outline stays in hand.
    click([4000, 2000], 'vertex');
    expect(s().selectedAnnotationId).toBeNull();
    expect(s().selectedVertex).toEqual([4000, 2000]);
    expect(hiddenTextBoxEdgeIds(s().model, textBoxFocusOf(s())).size).toBe(0);
    s().clearSelection();
    expect(hiddenTextBoxEdgeIds(s().model, textBoxFocusOf(s())).size).toBe(4);
  });
});

/** Whether any of `edges` meets RECT's top-right corner. */
const meetsCorner = (edges: { start: number[]; end: number[] }[]) =>
  edges.some((e) => [e.start, e.end].some((p) => p[0] === 4000 && p[1] === 2000));

describe('the marquee, as a fill outline', () => {
  /** The edges a window round the bottom edge of RECT takes, with the canvas's text box focus. */
  const boxed = () => entitiesInRect(s().model, [-100, -100], [4100, 100], 'window', null, LEVEL_0_ID, {}, null, null, textBoxFocusOf(s())).edgeIds;

  it('takes an unframed outline edge while the outline is in hand, and not at rest', () => {
    const id = boxedNote(false);
    expect(boxed()).toEqual([]);
    s().selectAnnotation(id);
    expect(boxed()).toHaveLength(1);
    // A click on the bottom edge leaves the note for the edge: still in hand.
    click([2000, 0], 'edge');
    expect(s().selectedAnnotationId).toBeNull();
    expect(boxed()).toHaveLength(1);
    s().clearSelection();
    expect(boxed()).toEqual([]);
  });

  it('takes a framed outline edge at rest, as a fill outline edge', () => {
    boxedNote(true);
    expect(boxed()).toHaveLength(1);
    const m = emptyModel();
    createFilledRegion(m, RECT, 'F');
    useStore.setState({ model: m });
    expect(boxed()).toHaveLength(1);
  });
});

describe('a link or glue started on another element', () => {
  /** A fill above the box: its bottom edge, at y 3000, starts the gesture. */
  const withFillAbove = () => {
    const m = structuredClone(s().model);
    createFilledRegion(m, [[0, 3000], [4000, 3000], [4000, 4000], [0, 4000]], 'G');
    useStore.setState({ model: m });
  };
  /** Select the note, then click the fill's edge (the selection leaves the note), as the palette starts a gesture. */
  const startOnFill = (id: Id): Id => {
    s().selectAnnotation(id);
    click([2000, 3000], 'edge');
    expect(s().selectedAnnotationId).toBeNull();
    return (s().palette!.target as { id: Id }).id;
  };

  it('Link to edge takes an unframed outline edge as its dependent, and the new link keeps it in hand', () => {
    const id = boxedNote(false);
    withFillAbove();
    const source = startOnFill(id);
    s().beginLink(source);
    expect(hoverAt([2000, 2000]).map((c) => c.kind)).toContain('edge');
    click([2000, 2000], 'edge');
    const links = Object.values(s().model.links);
    expect(links).toHaveLength(1);
    expect(links[0].referenceEdgeId).toBe(source);
    expect(boxEdgeIds(id)).toContain(links[0].dependentEdgeId);
    // The selected link shows its edges (and marker), as a fill's link does; cleared, the outline rests.
    expect(hiddenTextBoxEdgeIds(s().model, textBoxFocusOf(s())).has(links[0].dependentEdgeId)).toBe(false);
    s().clearSelection();
    expect(hiddenTextBoxEdgeIds(s().model, textBoxFocusOf(s())).size).toBe(4);
  });

  it('Glue to edge takes an unframed outline edge as its partner', () => {
    const id = boxedNote(false);
    withFillAbove();
    s().beginGlueEdge(startOnFill(id));
    expect(hoverAt([2000, 2000]).map((c) => c.kind)).toContain('edge');
    click([2000, 2000], 'edge');
    expect(Object.keys(s().model.glues ?? {})).toHaveLength(1);
  });

  it('every unframed outline shows while the gesture is armed, and rests after Cancel', () => {
    const id = boxedNote(false);
    withFillAbove();
    s().beginLink(startOnFill(id));
    expect(hiddenTextBoxEdgeIds(s().model, textBoxFocusOf(s())).size).toBe(0);
    expect(meetsCorner(allSnapCandidates(s().model, undefined, snapVisibilityOf(s())))).toBe(true);
    s().cancelLink();
    s().clearSelection();
    expect(hiddenTextBoxEdgeIds(s().model, textBoxFocusOf(s())).size).toBe(4);
  });
});

describe('visible world edges (trace, align references)', () => {
  it('leave out an unframed outline unless it is in focus', () => {
    const id = boxedNote(false);
    expect(visibleWorldEdges(s().model, {}).filter((e) => boxEdgeIds(id).includes(e.id))).toHaveLength(0);
    s().selectAnnotation(id);
    expect(visibleWorldEdges(s().model, {}, textBoxFocusOf(s())).filter((e) => boxEdgeIds(id).includes(e.id))).toHaveLength(4);
  });
});

describe('snapping', () => {
  const atCorner = (edges: { start: number[]; end: number[] }[]) =>
    edges.some((e) => [e.start, e.end].some((p) => p[0] === 4000 && p[1] === 2000));

  it('an unframed outline is no snap target at rest, and is while its note is selected', () => {
    const id = boxedNote(false);
    expect(atCorner(allSnapCandidates(s().model, undefined, snapVisibilityOf(s())))).toBe(false);
    expect(atCorner(wallSnapCandidates(s().model))).toBe(false);
    s().selectAnnotation(id);
    expect(atCorner(allSnapCandidates(s().model, undefined, snapVisibilityOf(s())))).toBe(true);
  });

  it('a framed outline is a snap target as a fill outline is', () => {
    boxedNote(true);
    expect(atCorner(allSnapCandidates(s().model, undefined, snapVisibilityOf(s())))).toBe(true);
    expect(atCorner(wallSnapCandidates(s().model))).toBe(true);
  });
});

describe('the shared palettes and commands', () => {
  it('a corner opens the vertex palette and moves with Move; the words re-wrap', () => {
    const id = boxedNote(true);
    click([4000, 2000], 'vertex');
    expect(s().palette?.target).toEqual({ kind: 'vertex', point: [4000, 2000] });
    const before = noteFrameBoundary(s().model, note(id), 1)!;
    s().startMoveVertex([4000, 2000]);
    s().moveCursor([5000, 2500], false, 0, []);
    s().commitMove();
    expect(textBoxRing(s().model, note(id))).toContainEqual([5000, 2500]);
    expect(noteFrameBoundary(s().model, note(id), 1)).not.toEqual(before);
  });

  it('an edge opens the edge palette; Add vertex splits it; a fillet rounds a corner', () => {
    const id = boxedNote(true);
    click([2000, 0], 'edge');
    expect(s().palette?.target.kind).toBe('edge');
    const edgeId = (s().palette!.target as { id: Id }).id;
    expect(boxEdgeIds(id)).toContain(edgeId);
    s().startSplit(edgeId);
    s().setSplitDistance(1000);
    s().commitSplit();
    expect(boxEdgeIds(id)).toHaveLength(5);
    expect(textBoxRing(s().model, note(id))).toHaveLength(5);
    s().filletVertex([0, 2000], 300);
    const edges = boxEdgeIds(id).map((e) => s().model.edges[e]);
    expect(edges.some((e) => e.sweep)).toBe(true);
    expect(textBoxRing(s().model, note(id))!.length).toBeGreaterThan(6);
  });
});

describe('the whole note', () => {
  it('copy and paste clone the outline and point the copy at it', () => {
    const id = boxedNote();
    s().selectAnnotation(id);
    s().copySelection();
    s().pasteClipboard();
    const notes = Object.values(s().model.annotations).filter((a) => a.kind === 'text') as TextAnno[];
    expect(notes).toHaveLength(2);
    const copy = notes.find((n) => n.id !== id)!;
    expect(copy.boxProfileId).toBeDefined();
    expect(copy.boxProfileId).not.toBe(note(id).boxProfileId);
    expect(textBoxRing(s().model, copy)).toEqual(textBoxRing(s().model, note(id)));
    expect(boxEdgeIds(copy.id).every((e) => s().model.edges[e].profileId === copy.boxProfileId)).toBe(true);
    expect(Object.keys(s().model.edges)).toHaveLength(8);
  });

  it('deleting the note deletes its outline and the links on it', () => {
    const id = boxedNote();
    const [e0, e1] = boxEdgeIds(id);
    const m = structuredClone(s().model);
    m.links.l = { id: 'l', type: 'parallel', referenceEdgeId: e0, dependentEdgeId: e1 } as never;
    useStore.setState({ model: m });
    s().selectAnnotation(id);
    s().deleteSelection();
    expect(s().model.annotations[id]).toBeUndefined();
    expect(Object.keys(s().model.edges)).toHaveLength(0);
    expect(Object.keys(s().model.profiles)).toHaveLength(0);
    expect(s().model.links.l).toBeUndefined();
  });

  it('deleteAnnotation and Remove box take the outline too', () => {
    const a = boxedNote();
    s().deleteAnnotation(a);
    expect(Object.keys(s().model.edges)).toHaveLength(0);
    const b = boxedNote(true);
    expect(s().setTextBox(b, null)).toBe(true);
    expect(note(b).boxProfileId).toBeUndefined();
    expect(note(b).frame).toBeUndefined();
    expect(Object.keys(s().model.edges)).toHaveLength(0);
    expect(Object.keys(s().model.profiles)).toHaveLength(0);
  });
});

describe('Add area and Subtract area on a box', () => {
  it('Add area reshapes the outline in place, one undo step', () => {
    const id = boxedNote();
    const pid = note(id).boxProfileId;
    const before = past();
    s().startRegionAdd({ kind: 'textBox', id });
    s().closeDraw([[3000, 500], [6000, 500], [6000, 1500], [3000, 1500]]);
    expect(past()).toBe(before + 1);
    expect(note(id).boxProfileId).toBe(pid);
    const ring = textBoxRing(s().model, note(id))!;
    expect(Math.max(...ring.map((p) => p[0]))).toBe(6000);
    expect(Object.keys(s().model.profiles)).toEqual([pid]);
  });

  it('Subtract area that splits the box or cuts a hole is refused with a notice, the model untouched', () => {
    const id = boxedNote();
    const m0 = s().model;
    s().startRegionSubtract({ kind: 'textBox', id });
    s().closeDraw([[1500, -100], [2500, -100], [2500, 2100], [1500, 2100]]);
    expect(s().notice).toBe('That would split the outline into pieces, or cut a hole it cannot keep.');
    expect(s().model).toBe(m0);
    s().startRegionSubtract({ kind: 'textBox', id });
    s().closeDraw([[1500, 500], [2500, 500], [2500, 1500], [1500, 1500]]);
    expect(s().notice).toBe('That would split the outline into pieces, or cut a hole it cannot keep.');
    expect(s().model).toBe(m0);
    // A notch from the side is a plain reshape.
    s().startRegionSubtract({ kind: 'textBox', id });
    s().closeDraw([[3000, -100], [4100, -100], [4100, 1000], [3000, 1000]]);
    expect(textBoxRing(s().model, note(id))).toHaveLength(6);
  });
});
