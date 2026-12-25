/**
 * Text boxes on the canvas (v112, Dev Note 6097d693): a boxed note lays out in
 * its outline even with one style, its block centre moves the click box and
 * the leaders' start, and the text tool's pending box ghosts at the box
 * centre. An unframed box's outline edges are off (not drawn at rest, not
 * picked, not snapped, never printed) unless the note or a part of the
 * outline is in hand: one rule, `hiddenTextBoxEdgeIds`.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { describe, expect, it } from 'vitest';
import { createTextBoxProfile, emptyModel, hiddenTextBoxEdgeIds, noteFrameBoundary, type SceneModel, type TextAnno } from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { liveNote, noteLeaderHalf, noteLeaderOrigin, noteRunDrawProps, toolRunDrawProps } from '../src/render/scene2d/richTextSpans';
import { textBoxFocus, type TextBoxFocusInput } from '../src/state/textBoxFocus';

const note = (extra: Partial<TextAnno>): TextAnno => ({ id: 'n', kind: 'text', position: [0, 0], text: '', ...extra });
const h = () => 100; // every style 100 world mm tall
const RECT: Vec2[] = [[0, 0], [2000, 0], [2000, 1000], [0, 1000]];
const WORDS = 'the quick brown fox jumps over the lazy dog and runs away';

/** A model holding note `n` (with `extra`) boxed by `ring`. */
const boxed = (ring: Vec2[], extra: Partial<TextAnno>): { m: SceneModel; anno: TextAnno } => {
  const m = emptyModel();
  const anno = note({ boxProfileId: createTextBoxProfile(m, ring), ...extra });
  m.annotations = { n: anno };
  return { m, anno };
};

describe('noteRunDrawProps with a text box', () => {
  it('lays out a one-style boxed note, its spans inside the ring', () => {
    const { m, anno } = boxed(RECT, { position: [1000, 500], text: WORDS });
    const d = noteRunDrawProps(m, anno, h);
    expect(d).not.toBeNull();
    expect(d!.boundary).toEqual(noteFrameBoundary(m, anno, 1));
    expect(d!.spans.length).toBeGreaterThan(1); // the words wrapped
    for (const s of d!.spans) {
      expect(s.position[0]).toBeGreaterThanOrEqual(-1000);
      expect(s.position[1]).toBeGreaterThan(-500);
      expect(s.position[1]).toBeLessThan(500);
    }
    expect(d!.textMax[0]).toBeLessThanOrEqual(1000 + 1e-6);
    expect(d!.overflow).toBe(false);
    // The block is the ring: centred on the position here.
    expect(d!.centre[0]).toBeCloseTo(0);
    expect(d!.centre[1]).toBeCloseTo(0);
    expect(d!.half[0]).toBeCloseTo(1000);
    expect(d!.half[1]).toBeCloseTo(500);
  });

  it('flags text past the bottom of a small box', () => {
    const small: Vec2[] = [[0, 0], [600, 0], [600, 200], [0, 200]];
    const { m, anno } = boxed(small, { position: [300, 100], text: WORDS });
    const d = noteRunDrawProps(m, anno, h);
    expect(d!.overflow).toBe(true);
    expect(d!.textMin[1]).toBeLessThan(-100);
  });

  it('keeps an unboxed one-style note, or one whose outline is gone, on its single text', () => {
    expect(noteRunDrawProps(emptyModel(), note({ text: WORDS }), h)).toBeNull();
    expect(noteRunDrawProps(emptyModel(), note({ text: WORDS, boxProfileId: 'gone' }), h)).toBeNull();
  });

  it('an edited note keeps its box', () => {
    const { anno } = boxed(RECT, { position: [1000, 500], text: 'a' });
    expect(liveNote(anno, { text: 'b', styleId: null, space: null, runs: undefined }).boxProfileId).toBe(anno.boxProfileId);
  });
});

describe('leaders of a text box', () => {
  it('start from the block centre, turned with the note', () => {
    // The position sits left of the box: the block centre is 1000 mm to its right.
    const { m, anno } = boxed(RECT, { position: [0, 500], text: 'x' });
    const d = noteRunDrawProps(m, anno, h)!;
    expect(d.centre[0]).toBeCloseTo(1000);
    expect(noteLeaderOrigin(anno, d)).toEqual([expect.closeTo(1000), expect.closeTo(500)]);
    expect(noteLeaderHalf(d, [0, 0], () => [0, 0])).toEqual(d.half);
    // A quarter turn carries the frame's +x onto world +y.
    expect(noteLeaderOrigin({ position: [0, 0], rotation: Math.PI / 2 }, { centre: [1000, 0] })).toEqual([expect.closeTo(0), expect.closeTo(1000)]);
    // No layout, or an unboxed one: the position, as before.
    expect(noteLeaderOrigin(anno, null)).toEqual([0, 500]);
    expect(noteLeaderOrigin(anno, { centre: [0, 0] })).toEqual([0, 500]);
  });
});

describe('toolRunDrawProps with a pending box', () => {
  const tool = { text: '', styleId: 'default', space: 'model' as const };
  it('lays the box out at its centre, "Text" while empty', () => {
    const d = toolRunDrawProps(emptyModel(), { ...tool, boundary: RECT }, h);
    expect(d).not.toBeNull();
    expect(d!.spans.map((s) => s.text).join('')).toBe('Text');
    expect(d!.boundary).toEqual([[-1000, -500], [1000, -500], [1000, 500], [-1000, 500]]);
  });
  it('without a box keeps the one-text ghost', () => {
    expect(toolRunDrawProps(emptyModel(), { ...tool, text: 'ab' }, h)).toBeNull();
  });
});

describe('an unframed box outline (frame off)', () => {
  const base: TextBoxFocusInput = { selectedAnnotationId: null, multiSelection: [], selectedEdgeIds: [], selectedVertex: null, boxTargetId: null, movingVertex: null };

  it('is off at rest and on while its note, an edge or a corner of it is in hand', () => {
    const { m, anno } = boxed(RECT, {});
    const edges = m.profiles[anno.boxProfileId!].edgeIds;
    expect([...hiddenTextBoxEdgeIds(m)].sort()).toEqual([...edges].sort());
    expect(hiddenTextBoxEdgeIds(m, textBoxFocus(base)).size).toBe(4);
    const on = (f: Partial<TextBoxFocusInput>) => hiddenTextBoxEdgeIds(m, textBoxFocus({ ...base, ...f })).size;
    expect(on({ selectedAnnotationId: 'n' })).toBe(0);
    expect(on({ multiSelection: [{ kind: 'annotation', id: 'n' }] })).toBe(0);
    expect(on({ selectedEdgeIds: [edges[2]] })).toBe(0);
    expect(on({ selectedVertex: [2000, 1000] })).toBe(0);
    expect(on({ movingVertex: [0, 0] })).toBe(0);
    expect(on({ boxTargetId: 'n' })).toBe(0);
    // A link or glue gesture awaiting its partner, or a selected link on one of its edges.
    expect(on({ pairing: true })).toBe(0);
    expect(on({ selectedLink: { referenceEdgeId: 'elsewhere', dependentEdgeId: edges[0] } })).toBe(0);
    // Another note, a corner elsewhere, or a link elsewhere leaves it off.
    expect(on({ selectedAnnotationId: 'other' })).toBe(4);
    expect(on({ selectedVertex: [5, 5] })).toBe(4);
    expect(on({ selectedLink: { referenceEdgeId: 'a', dependentEdgeId: 'b' } })).toBe(4);
  });

  it('is never off with its frame on', () => {
    const { m } = boxed(RECT, { frame: true });
    expect(hiddenTextBoxEdgeIds(m).size).toBe(0);
  });
});
