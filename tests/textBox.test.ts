/**
 * Text boxes (Dev Note 6097d693, v112): a note's words wrap inside a closed
 * outline of real plan edges (`boxProfileId`); overflow continues below at the
 * width of the lowest row.
 */
import { describe, expect, it } from 'vitest';
import {
  boundaryCentre,
  createFilledRegion,
  createOpenPathProfile,
  createTextBoxProfile,
  deserializeModel,
  emptyModel,
  emptySelectionRefs,
  filledRegionEdgeIds,
  hasBox,
  layoutNote,
  noteFrameBoundary,
  rowInterval,
  serializeModel,
  tessellateEdgePoints,
  textBoxRing,
  transformSelection,
  TEXT_BOX_INSET,
  type NoteLayout,
  type SceneModel,
  type TextAnno,
} from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';

const note = (extra: Partial<TextAnno>): TextAnno => ({ id: 'n', kind: 'text', position: [0, 0], text: '', ...extra });
const H = (h: number) => h / 25; // default style 250 -> 10 units
const INSET = TEXT_BOX_INSET * 10;
const LONG = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu';
const words = (s: string) => s.split(/\s+/).filter(Boolean).join(' ');

/** The text of a layout, line by line. */
const lineTexts = (lay: NoteLayout): string[] =>
  lay.lines.map((l) =>
    lay.spans
      .filter((s) => s.y < l.top && s.y > l.bottom)
      .sort((a, b) => a.x - b.x)
      .map((s) => s.text)
      .join(''),
  );

/** Every span of every line lies inside `iv(line)`. */
const spansInside = (lay: NoteLayout, iv: (top: number, bottom: number) => [number, number]) => {
  for (const l of lay.lines) {
    const [a, b] = iv(l.top, l.bottom);
    for (const s of lay.spans.filter((x) => x.y < l.top && x.y > l.bottom)) {
      expect(s.x).toBeGreaterThanOrEqual(a - 1e-6);
      expect(s.x + s.width).toBeLessThanOrEqual(b + 1e-6);
    }
  }
};

describe('rowInterval', () => {
  const rect: Vec2[] = [[0, 0], [100, 0], [100, 50], [0, 50]];
  it('a rectangle is full width over any band inside it', () => {
    expect(rowInterval(rect, 40, 30)).toEqual([0, 100]);
  });
  it('a triangle narrows to the band top', () => {
    const iv = rowInterval([[0, 0], [100, 0], [50, 100]], 50, 40)!;
    expect(iv[0]).toBeCloseTo(25, 3);
    expect(iv[1]).toBeCloseTo(75, 3);
  });
  it('an L-shape: the leg, the foot, and a band across the notch takes the narrow part', () => {
    const L: Vec2[] = [[0, 0], [100, 0], [100, 40], [40, 40], [40, 100], [0, 100]];
    expect(rowInterval(L, 80, 60)).toEqual([0, 40]);
    const foot = rowInterval(L, 30, 10)!;
    expect(foot[0]).toBeCloseTo(0, 6);
    expect(foot[1]).toBeCloseTo(100, 6);
    const across = rowInterval(L, 50, 30)!;
    expect(across[0]).toBeCloseTo(0, 6);
    expect(across[1]).toBeCloseTo(40, 6);
  });
  it('a U-shape gives the wider prong; a band outside gives null', () => {
    const U: Vec2[] = [[0, 0], [100, 0], [100, 100], [70, 100], [70, 50], [20, 50], [20, 100], [0, 100]];
    const iv = rowInterval(U, 90, 60)!;
    expect(iv[0]).toBeCloseTo(70, 6);
    expect(iv[1]).toBeCloseTo(100, 6);
    expect(rowInterval(rect, 80, 60)).toBeNull();
  });
});

/** A model holding one note `n` whose box outline is `ring` (real edges, v112). */
const boxed = (ring: Vec2[], extra: Partial<TextAnno> = {}, sweeps?: number[]): SceneModel => {
  const m = emptyModel();
  const pid = createTextBoxProfile(m, ring, sweeps);
  m.annotations = { n: note({ boxProfileId: pid, ...extra }) };
  return m;
};
const noteOf = (m: SceneModel, id = 'n') => m.annotations[id] as TextAnno;

describe('noteFrameBoundary and helpers', () => {
  it('moves the outline to the note, turns it back by the rotation and scales it', () => {
    const m = boxed([[100, 110], [90, 100], [100, 90]], { position: [100, 100], rotation: Math.PI / 2 });
    const r = noteFrameBoundary(m, noteOf(m), 2)!;
    expect(r[0][0]).toBeCloseTo(20, 6);
    expect(r[0][1]).toBeCloseTo(0, 6);
    expect(r[1][0]).toBeCloseTo(0, 6);
    expect(r[1][1]).toBeCloseTo(20, 6);
  });
  it('no box without a closed outline of three corners', () => {
    const m = boxed([[0, 0], [10, 0], [10, 10]]);
    expect(hasBox(m, noteOf(m))).toBe(true);
    // An edge deleted leaves the outline open: the note lays out free until it closes.
    const pid = noteOf(m).boxProfileId!;
    const [e0] = m.profiles[pid].edgeIds;
    delete m.edges[e0];
    m.profiles[pid] = { ...m.profiles[pid], edgeIds: m.profiles[pid].edgeIds.slice(1) };
    expect(hasBox(m, noteOf(m))).toBe(false);
    expect(textBoxRing(m, noteOf(m))).toBeUndefined();
    expect(noteFrameBoundary(m, note({}), 1)).toBeUndefined();
    expect(noteFrameBoundary(m, note({ boxProfileId: 'gone' }), 1)).toBeUndefined();
    expect(boundaryCentre([[0, 0], [10, 0], [10, 4], [2, 6]])).toEqual([5, 3]);
  });
  it('an arc side wraps as its tessellated ring', () => {
    const m = boxed([[0, 0], [100, 0], [100, 100], [0, 100]], {}, [0, 0, 0, Math.PI / 2]);
    const ring = textBoxRing(m, noteOf(m))!;
    expect(ring.length).toBeGreaterThan(4);
    expect(Math.min(...ring.map((p) => p[0]))).toBeLessThan(-1);
  });
});

describe('layoutNote in a boundary', () => {
  const m = emptyModel();
  const rect: Vec2[] = [[-60, -40], [60, -40], [60, 40], [-60, 40]];

  it('wraps inside a rectangle under the top inset', () => {
    const lay = layoutNote(m, note({ text: LONG }), H, undefined, { boundary: rect });
    expect(lay.lines.length).toBeGreaterThan(1);
    expect(lay.lines[0].top).toBeCloseTo(40 - INSET, 6);
    spansInside(lay, () => [-60 + INSET, 60 - INSET]);
    expect(words(lineTexts(lay).join(' '))).toBe(LONG);
    expect(lay.overflow).toBe(false);
  });

  it('narrower rows of a trapezoid hold fewer words', () => {
    const trap: Vec2[] = [[-80, 60], [80, 60], [25, -100], [-25, -100]];
    const lay = layoutNote(m, note({ text: LONG }), H, undefined, { boundary: trap });
    spansInside(lay, (t, b) => {
      const iv = rowInterval(trap, t, b)!;
      return [iv[0] + INSET, iv[1] - INSET];
    });
    expect(lay.lines[lay.lines.length - 1].width).toBeLessThan(lay.lines[0].width);
  });

  it('overflow runs below at the width of the last row that fitted', () => {
    const small: Vec2[] = [[0, 0], [50, 0], [50, 30], [0, 30]];
    const lay = layoutNote(m, note({ text: LONG }), H, undefined, { boundary: small });
    expect(lay.overflow).toBe(true);
    expect(lay.lines[lay.lines.length - 1].bottom).toBeLessThan(0);
    spansInside(lay, () => [INSET, 50 - INSET]);
    expect(words(lineTexts(lay).join(' '))).toBe(LONG);
    expect(lay.textMin[1]).toBeLessThan(0);
    // The block holds the ring and the text below it.
    expect(lay.centre[1] - lay.half[1]).toBeCloseTo(lay.textMin[1], 6);
    expect(lay.centre[1] + lay.half[1]).toBeCloseTo(30, 6);
  });

  it('overflow below a trapezoid keeps the narrow bottom width', () => {
    const trap: Vec2[] = [[-60, 20], [60, 20], [20, -10], [-20, -10]];
    const lay = layoutNote(m, note({ text: LONG + ' ' + LONG }), H, undefined, { boundary: trap });
    expect(lay.overflow).toBe(true);
    const inside = lay.lines.filter((l) => l.bottom >= -10);
    const last = inside[inside.length - 1];
    const iv = rowInterval(trap, last.top, last.bottom)!;
    spansInside({ ...lay, lines: lay.lines.filter((l) => l.bottom < -10) }, () => [iv[0] + INSET, iv[1] - INSET]);
  });

  /** Once the first line is placed, lines follow one pitch apart and every line inside the ring keeps to its row. */
  const keepsRows = (ring: Vec2[], lay: NoteLayout) => {
    const low = Math.min(...ring.map((p) => p[1]));
    for (let i = 1; i < lay.lines.length; i++) expect(lay.lines[i].top).toBeCloseTo(lay.lines[i - 1].bottom, 6);
    const inside = lay.lines.filter((l) => {
      const iv = rowInterval(ring, l.top, l.bottom);
      return l.bottom >= low && !!iv && iv[1] - iv[0] > 2 * INSET;
    });
    expect(inside.length).toBeGreaterThan(1);
    spansInside({ ...lay, lines: inside }, (t, b) => {
      const iv = rowInterval(ring, t, b)!;
      return [iv[0] + INSET, iv[1] - INSET];
    });
  };

  it('a long word in a narrowing funnel breaks in its row, with no gap above it', () => {
    const funnel: Vec2[] = [[0, 100], [200, 100], [100, 0]];
    const text = 'aa bb cc dd ee ff gg hh ii jj kk ll documentationwordlongest mm nn';
    const lay = layoutNote(m, note({ text }), H, undefined, { boundary: funnel });
    keepsRows(funnel, lay);
    expect(lineTexts(lay).join('').replace(/\s+/g, '')).toBe(text.replace(/\s+/g, ''));
  });

  it('a circle: a pointed top steps down once, then the rows follow', () => {
    const circle: Vec2[] = Array.from({ length: 8 }, (_, i): Vec2 => [50 * Math.cos((i * Math.PI) / 4 + Math.PI / 8), 50 * Math.sin((i * Math.PI) / 4 + Math.PI / 8)]);
    const text = 'aa bb cc dd ee ff gg hh ii jj kk ll mm nn oo pp qq rr ss tt documentationwordlongest uu';
    const lay = layoutNote(m, note({ text }), H, undefined, { boundary: circle });
    keepsRows(circle, lay);
  });

  it('a first word wider than every row of a diamond breaks in its widest row, inside the box', () => {
    const diamond: Vec2[] = [[0, -50], [50, 0], [0, 50], [-50, 0]];
    const lay = layoutNote(m, note({ text: 'Supercalifragilistic' }), H, undefined, { boundary: diamond });
    expect(lay.lines[0].bottom).toBeGreaterThanOrEqual(-50);
    const iv = rowInterval(diamond, lay.lines[0].top, lay.lines[0].bottom)!;
    expect(lay.lines[0].width).toBeLessThanOrEqual(iv[1] - iv[0] - 2 * INSET + 1e-6);
  });

  it('a word wider than the box breaks at characters', () => {
    const word = 'Supercalifragilisticexpialidocious';
    const narrow: Vec2[] = [[0, 0], [40, 0], [40, 200], [0, 200]];
    const lay = layoutNote(m, note({ text: word }), H, undefined, { boundary: narrow });
    expect(lay.lines.length).toBeGreaterThan(2);
    expect(lineTexts(lay).join('')).toBe(word);
    spansInside(lay, () => [INSET, 40 - INSET]);
  });

  it('styled runs keep their looks across a wrap', () => {
    const runs = [{ text: 'one two three ' }, { text: 'four five six seven eight', bold: true }];
    const lay = layoutNote(m, note({ text: runs.map((r) => r.text).join(''), runs }), H, undefined, { boundary: rect.map(([x, y]): Vec2 => [x / 2, y]) });
    expect(lay.lines.length).toBeGreaterThan(1);
    for (const s of lay.spans) {
      const bold = /four|five|six|seven|eight/.test(s.text);
      if (bold) expect(s.face.bold).toBe(true);
      if (/one|two|three/.test(s.text)) expect(s.face.bold).toBeUndefined();
    }
    expect(words(lineTexts(lay).join(' '))).toBe('one two three four five six seven eight');
  });

  it('a taller run deepens its line', () => {
    const m2: SceneModel = { ...m, textStyles: { ...m.textStyles, big: { id: 'big', name: 'Big', height: 500, color: '#000' } } };
    const runs = [{ text: 'small ' }, { text: 'BIG', styleId: 'big' }];
    const lay = layoutNote(m2, note({ text: 'small BIG', runs }), H, undefined, { boundary: rect });
    expect(lay.lines.length).toBe(1);
    expect(lay.lines[0].height).toBe(20);
  });

  it('centre alignment centres each line in its row', () => {
    const lay = layoutNote(m, note({ text: LONG }), H, undefined, { boundary: rect, align: 'center' });
    for (const l of lay.lines) {
      const sp = lay.spans.filter((s) => s.y < l.top && s.y > l.bottom);
      const x0 = Math.min(...sp.map((s) => s.x));
      const x1 = Math.max(...sp.map((s) => s.x + s.width));
      expect((x0 + x1) / 2).toBeCloseTo(0, 6);
    }
  });

  it('centre, half and the text box', () => {
    const box: Vec2[] = [[0, 0], [100, 0], [100, 60], [0, 60]];
    const lay = layoutNote(m, note({ text: 'hi there' }), H, undefined, { boundary: box });
    expect(lay.centre).toEqual([50, 30]);
    expect(lay.half).toEqual([50, 30]);
    expect(lay.textMin[0]).toBeCloseTo(INSET, 6);
    expect(lay.textMax[1]).toBeCloseTo(60 - INSET, 6);
    expect(lay.textMax[0]).toBeCloseTo(INSET + lay.lines[0].width, 6);
    expect(lay.textMin[1]).toBeCloseTo(lay.lines[0].bottom, 6);
  });

  it('blank lines keep a line of the base height', () => {
    const lay = layoutNote(m, note({ text: 'a\n\nb' }), H, undefined, { boundary: rect });
    expect(lay.lines.map((l) => l.height)).toEqual([10, 10, 10]);
    expect(lineTexts(lay)).toEqual(['a', '', 'b']);
  });

  it('a free note lays out as before', () => {
    const a = note({ text: 'one\ntwo three' });
    const before = layoutNote(m, a, H);
    const opts = layoutNote(m, a, H, undefined, { boundary: undefined });
    expect(opts).toEqual(before);
    expect(before.centre).toEqual([0, 0]);
    expect(before.textMin).toEqual([-before.half[0], -before.half[1]]);
    expect(before.textMax).toEqual(before.half);
    expect(before.overflow).toBe(false);
  });
});

describe('text box persistence and transforms', () => {
  it('the load drops a box that names no closed outline, or one another note holds, and a frame that does not read', () => {
    const m = boxed([[0, 0], [10, 0], [10, 10]], { frame: true });
    const pid = noteOf(m).boxProfileId!;
    const open = createOpenPathProfile(m, [[0, 0], [5, 5]], 'path');
    m.annotations.gone = note({ id: 'gone', boxProfileId: 'nope' });
    m.annotations.open = note({ id: 'open', boxProfileId: open });
    m.annotations.twin = note({ id: 'twin', boxProfileId: pid });
    m.annotations.junk = { ...note({ id: 'junk' }), boxProfileId: 7, frame: 'yes' } as unknown as TextAnno;
    const back = deserializeModel(serializeModel(m));
    expect(noteOf(back).boxProfileId).toBe(pid);
    expect(noteOf(back).frame).toBe(true);
    expect(back.profiles[pid].edgeIds).toHaveLength(3);
    for (const id of ['gone', 'open', 'twin', 'junk']) expect(noteOf(back, id).boxProfileId).toBeUndefined();
    expect(noteOf(back, 'junk').frame).toBeUndefined();
  });

  it('the load turns a point ring boundary (first build) into an outline, and drops a bad one', () => {
    const m = emptyModel();
    const ring: Vec2[] = [[0, 0], [10, 0], [10, 10]];
    m.annotations = {
      legacy: { ...note({ id: 'legacy' }), boundary: ring } as unknown as TextAnno,
      short: { ...note({ id: 'short' }), boundary: [[0, 0], [1, 1]] } as unknown as TextAnno,
      nan: { ...note({ id: 'nan' }), boundary: [[0, 0], [Number.NaN, 1], [2, 2]] } as unknown as TextAnno,
    };
    const back = deserializeModel(serializeModel(m));
    const legacy = noteOf(back, 'legacy');
    expect('boundary' in legacy).toBe(false);
    expect(textBoxRing(back, legacy)).toEqual(ring);
    for (const id of ['short', 'nan']) {
      expect('boundary' in noteOf(back, id)).toBe(false);
      expect(noteOf(back, id).boxProfileId).toBeUndefined();
    }
    // Idempotent: a second load keeps the one outline.
    const again = deserializeModel(serializeModel(back));
    expect(Object.keys(again.profiles)).toEqual(Object.keys(back.profiles));
  });

  it('a hosted or view-bound note loses its box with the outline', () => {
    const m = boxed([[0, 0], [10, 0], [10, 10]], { viewId: 'v1' });
    const pid = noteOf(m).boxProfileId!;
    const back = deserializeModel(serializeModel(m));
    expect(noteOf(back).boxProfileId).toBeUndefined();
    expect(back.profiles[pid]).toBeUndefined();
    expect(Object.keys(back.edges)).toHaveLength(0);
  });

  it('move, rotate and mirror carry the outline with the note, each edge once', () => {
    const m = boxed([[0, 0], [10, 0], [10, 10], [0, 10]], { position: [5, 5] });
    const refs = { ...emptySelectionRefs(), annotationIds: ['n'] };
    const moved = transformSelection(structuredClone(m), refs, { kind: 'translate', dx: 100, dy: 50 });
    expect(textBoxRing(moved, noteOf(moved))).toEqual([[100, 50], [110, 50], [110, 60], [100, 60]]);
    // The note and one of its edges both selected (a marquee): still moved once.
    const both = { ...refs, edgeIds: [m.profiles[noteOf(m).boxProfileId!].edgeIds[0]] };
    const once = transformSelection(structuredClone(m), both, { kind: 'translate', dx: 100, dy: 50 });
    expect(textBoxRing(once, noteOf(once))).toEqual([[100, 50], [110, 50], [110, 60], [100, 60]]);
    const turned = transformSelection(structuredClone(m), refs, { kind: 'rotate', pivot: [0, 0], deg: 90 });
    const b = textBoxRing(turned, noteOf(turned))!;
    expect(b[1][0]).toBeCloseTo(0, 6);
    expect(b[1][1]).toBeCloseTo(10, 6);
    // The outline keeps its place relative to the note.
    const r = noteFrameBoundary(turned, noteOf(turned), 1)!;
    const r0 = noteFrameBoundary(m, noteOf(m), 1)!;
    r.forEach((p, i) => {
      expect(p[0]).toBeCloseTo(r0[i][0], 6);
      expect(p[1]).toBeCloseTo(r0[i][1], 6);
    });
    const mirrored = transformSelection(structuredClone(m), refs, { kind: 'mirror', a: [20, 0], b: [20, 1] });
    expect(textBoxRing(mirrored, noteOf(mirrored))).toEqual([[40, 0], [30, 0], [30, 10], [40, 10]]);
  });

  it('a mirror bends an arc side the mirrored way (a text box and a fill alike)', () => {
    const square: Vec2[] = [[0, 0], [1000, 0], [1000, 1000], [0, 1000]];
    const sweeps = [1, 0, 0, 0];
    const m = boxed(square, {}, sweeps);
    const fid = createFilledRegion(m, square, 'F', { sweeps });
    const edgeOf = (mm: SceneModel, which: 'box' | 'fill') =>
      mm.edges[which === 'box' ? mm.profiles[noteOf(mm).boxProfileId!].edgeIds[0] : filledRegionEdgeIds(mm, fid)[0]];
    for (const which of ['box', 'fill'] as const) {
      const before = tessellateEdgePoints(edgeOf(m, which));
      const mid = before[Math.floor(before.length / 2)];
      const refs = which === 'box' ? { ...emptySelectionRefs(), annotationIds: ['n'] } : { ...emptySelectionRefs(), filledRegionIds: [fid] };
      const out = transformSelection(structuredClone(m), refs, { kind: 'mirror', a: [2000, 0], b: [2000, 1] });
      const after = tessellateEdgePoints(edgeOf(out, which));
      // The bulge's middle lands where the reflection of the old middle is.
      expect(Math.min(...after.map((p) => Math.hypot(p[0] - (4000 - mid[0]), p[1] - mid[1])))).toBeLessThan(1);
    }
  });
});
