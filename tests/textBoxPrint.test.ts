/**
 * Text boxes in print (Dev Note 6097d693, v112): a note with a box wraps its
 * words inside the outline in the plan print set (PDF, SVG, DXF, the screen
 * sheet) and on masters. Overflow runs on below the box; the background is
 * the outline plus a rectangle under any overflow; leaders start from the box.
 * The outline is real plan edges: a framed box prints them at their pens with
 * its note, over the note's background, an unframed one never prints them.
 */
import { describe, expect, it } from 'vitest';
import {
  annotationPrintSet,
  annoStackPrint,
  createTextBoxProfile,
  emitMasterPdf,
  emitMasterSvg,
  emptyModel,
  layoutNote,
  makeId,
  noteFrameBoundary,
  planPrintEdges,
  sheetsToPdf,
  sheetToSvg,
  textBoxFramePrint,
  textNotePrintSet,
  textPaperHeight,
  viewDrawingPrims,
  viewToDxf,
  DXF_FALLBACK_LAYERS,
  LEVEL_0_ID,
  type Id,
  type SceneModel,
  type TextAnno,
  type View,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import type { AnnoPrintText } from '@core/export/annoPrint';
import { noteRunDrawProps } from '../src/render/scene2d/richTextSpans';
import { textWorldHeight } from '../src/render/scene2d/textSize';

const WORDS = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu';

/** A 4 m x 2 m box, its note at the box centre. */
const RECT: Vec2[] = [
  [0, 0],
  [4_000, 0],
  [4_000, 2_000],
  [0, 2_000],
];

/** A plan note with a box outline `box` (default RECT) made of real edges. */
const note = (m: SceneModel, text: string, extra: Partial<TextAnno> & { box?: Vec2[] } = {}): Id => {
  const { box = RECT, ...rest } = extra;
  const id = makeId('text');
  m.annotations[id] = { id, kind: 'text', position: [2_000, 1_000], text, levelId: LEVEL_0_ID, boxProfileId: createTextBoxProfile(m, box), ...rest } as TextAnno;
  return id;
};

const planView = (scale = 100): View => ({ id: 'v', name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale });

const planSheet = (m: SceneModel): Id => {
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = { id: sheetId, name: 'A-101', size: 'A1', viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 700, h: 500 } } } };
  return sheetId;
};

/** Even-odd point in polygon. */
const inside = (p: Vec2, ring: readonly Vec2[]): boolean => {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};

/** Distinct baselines of the texts (in the frame turned by `rot`). */
const lineCount = (texts: AnnoPrintText[], rot = 0): number =>
  new Set(texts.map((t) => (-Math.sin(rot) * t.at[0] + Math.cos(rot) * t.at[1]).toFixed(3))).size;

const words = (texts: AnnoPrintText[]): string => texts.map((t) => t.text).join(' ').split(/\s+/).filter(Boolean).join(' ');

/** The edge ids of a note's box outline. */
const boxEdges = (m: SceneModel, id: Id): Id[] => m.profiles[(m.annotations[id] as TextAnno).boxProfileId!].edgeIds;

describe('a boxed plain note in the plan print set', () => {
  it('wraps one line of words into several start-anchored texts inside the ring', () => {
    const m = emptyModel();
    const id = note(m, WORDS);
    const out = textNotePrintSet(m, m.annotations[id] as TextAnno, 100);
    expect(out.texts.length).toBeGreaterThan(1);
    expect(lineCount(out.texts)).toBeGreaterThan(1);
    expect(words(out.texts)).toBe(WORDS);
    for (const t of out.texts) {
      expect(t.anchor).toBe('start');
      expect(t.id).toBe(id);
      expect(inside(t.at, RECT)).toBe(true);
    }
    // The first line starts at the ring's left edge plus the inset, near its top.
    const first = out.texts[0];
    expect(first.at[0]).toBeGreaterThan(0);
    expect(first.at[0]).toBeLessThan(200);
    expect(first.at[1]).toBeGreaterThan(1_500);
  });

  it('prints through annotationPrintSet as the unit does', () => {
    const m = emptyModel();
    const id = note(m, WORDS);
    const unit = textNotePrintSet(m, m.annotations[id] as TextAnno, 100);
    const out = annotationPrintSet(m, planView(), LEVEL_0_ID);
    expect(out.texts.filter((t) => t.id === id).map((t) => t.at)).toEqual(unit.texts.map((t) => t.at));
  });

  it('places the spans as the layout does with the ring in paper mm', () => {
    const m = emptyModel();
    const id = note(m, WORDS);
    const anno = m.annotations[id] as TextAnno;
    const layout = layoutNote(m, anno, (h) => textPaperHeight(h, anno.space, 100), undefined, { align: 'left', boundary: noteFrameBoundary(m, anno, 1 / 100) });
    const out = textNotePrintSet(m, anno, 100);
    expect(out.texts).toHaveLength(layout.spans.length);
    layout.spans.forEach((s, i) => {
      expect(out.texts[i].at[0]).toBeCloseTo(2_000 + s.x * 100);
      expect(out.texts[i].at[1]).toBeCloseTo(1_000 + s.y * 100);
    });
  });

  it('runs overflow on below the box', () => {
    const m = emptyModel();
    const small: Vec2[] = [
      [1_000, 800],
      [3_000, 800],
      [3_000, 1_200],
      [1_000, 1_200],
    ];
    const id = note(m, WORDS, { box: small });
    const out = textNotePrintSet(m, m.annotations[id] as TextAnno, 100);
    expect(words(out.texts)).toBe(WORDS);
    const below = out.texts.filter((t) => t.at[1] < 800);
    expect(below.length).toBeGreaterThan(0);
    // Overflow keeps to the width of the box's lowest row.
    for (const t of below) expect(t.at[0]).toBeGreaterThanOrEqual(1_000);
  });

  it('turns the wrapped lines with the note', () => {
    const m = emptyModel();
    const rot = Math.PI / 2;
    // The 4 m x 2 m box stood on end round the note's position.
    const ring: Vec2[] = RECT.map(([x, y]): Vec2 => [2_000 - (y - 1_000), 1_000 + (x - 2_000)]);
    const id = note(m, WORDS, { box: ring, rotation: rot });
    const flat = note(m, WORDS);
    const out = textNotePrintSet(m, m.annotations[id] as TextAnno, 100);
    const upright = textNotePrintSet(m, m.annotations[flat] as TextAnno, 100);
    expect(out.texts.map((t) => t.text)).toEqual(upright.texts.map((t) => t.text));
    for (const t of out.texts) {
      expect(t.rotation).toBeCloseTo(rot);
      expect(inside(t.at, ring)).toBe(true);
    }
    expect(lineCount(out.texts, rot)).toBe(lineCount(upright.texts));
  });

  it('fits more words per line at 1:50 for a paper-space note (the ring is model mm, the text paper mm)', () => {
    const m = emptyModel();
    const id = note(m, WORDS, { space: 'paper' });
    const anno = m.annotations[id] as TextAnno;
    const at100 = textNotePrintSet(m, anno, 100);
    const at50 = textNotePrintSet(m, anno, 50);
    // The glyphs keep their paper size, the box is twice as wide on paper at 1:50.
    expect(at50.texts[0].height).toBeCloseTo(at100.texts[0].height);
    expect(lineCount(at50.texts)).toBeLessThan(lineCount(at100.texts));
    for (const t of at50.texts) expect(inside(t.at, RECT)).toBe(true);
  });

  it('wraps a model-space note alike at any scale (text and ring both scale)', () => {
    const m = emptyModel();
    const id = note(m, WORDS);
    const anno = m.annotations[id] as TextAnno;
    const at100 = textNotePrintSet(m, anno, 100);
    const at50 = textNotePrintSet(m, anno, 50);
    expect(at50.texts.map((t) => t.text)).toEqual(at100.texts.map((t) => t.text));
    at50.texts.forEach((t, i) => {
      expect(t.at[0]).toBeCloseTo(at100.texts[i].at[0], 3);
      expect(t.at[1]).toBeCloseTo(at100.texts[i].at[1], 3);
    });
  });
});

describe('the frame', () => {
  it('prints the outline edges with its note at their pens, not with the plan linework', () => {
    const m = emptyModel();
    const id = note(m, WORDS, { frame: true });
    expect(planPrintEdges(m, planView(), LEVEL_0_ID, null)).toHaveLength(0);
    const frame = textBoxFramePrint(m, planView(), LEVEL_0_ID, null, 100);
    expect(frame.strokes.flatMap((s) => s.segments)).toHaveLength(boxEdges(m, id).length);
    // The strokes carry the outline's profile id (the DXF layer is named from it).
    expect(frame.strokes.every((s) => s.id === (m.annotations[id] as TextAnno).boxProfileId)).toBe(true);
    // The note's own print set draws no ring of its own.
    expect(textNotePrintSet(m, m.annotations[id] as TextAnno, 100).lines).toHaveLength(0);
  });

  it('prints nothing without frame', () => {
    const m = emptyModel();
    const id = note(m, WORDS);
    expect(planPrintEdges(m, planView(), LEVEL_0_ID, null)).toHaveLength(0);
    expect(textBoxFramePrint(m, planView(), LEVEL_0_ID, null, 100).strokes).toHaveLength(0);
    expect(textNotePrintSet(m, m.annotations[id] as TextAnno, 100).lines).toHaveLength(0);
  });

  it('prints only where its note prints: its storey, a shown layer', () => {
    const m = emptyModel();
    m.levels.L1 = { id: 'L1', name: 'Level 1', elevation: 3000 };
    note(m, WORDS, { frame: true, levelId: 'L1' });
    m.layers.lay = { id: 'lay', name: 'Notes' } as SceneModel['layers'][string];
    note(m, WORDS, { frame: true, layerId: 'lay' });
    expect(textBoxFramePrint(m, planView(), LEVEL_0_ID, null, 100).strokes.flatMap((s) => s.segments)).toHaveLength(4);
    const hidden: View = { ...planView(), hiddenLayers: ['lay'] };
    expect(textBoxFramePrint(m, hidden, LEVEL_0_ID, null, 100).strokes).toHaveLength(0);
  });

  it('prints over its own background, under its texts, in SVG and PDF', () => {
    const m = emptyModel();
    const sheetId = planSheet(m);
    // An overflowing box: the strip under the overflow covers the bottom edge.
    note(m, WORDS, { frame: true, background: true, box: [[1_000, 800], [3_000, 800], [3_000, 1_200], [1_000, 1_200]] });
    const svg = sheetToSvg(m, sheetId);
    const lastBg = svg.lastIndexOf('fill="#ffffff" stroke="none"');
    const outline = svg.indexOf('<g stroke="#1e293b"');
    expect(lastBg).toBeGreaterThan(0);
    expect(outline).toBeGreaterThan(lastBg);
    expect(svg.indexOf('>alpha')).toBeGreaterThan(outline);
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    const pdfBg = pdf.lastIndexOf('1.000 1.000 1.000 rg');
    const pdfOutline = pdf.indexOf(' RG', pdfBg);
    expect(pdfBg).toBeGreaterThan(0);
    expect(pdfOutline).toBeGreaterThan(pdfBg);
    expect(pdf.slice(pdfBg).search(/\(alpha[^)]*\) Tj/)).toBeGreaterThan(pdfOutline - pdfBg);
  });

  it('with a display order the framed outline prints in the note unit, the unframed one nowhere', () => {
    const m = emptyModel();
    const framed = note(m, WORDS, { frame: true, drawOrder: 5 });
    const bare = note(m, WORDS, { box: RECT.map(([x, y]): Vec2 => [x + 10_000, y]), position: [12_000, 1_000], drawOrder: 6 });
    expect(planPrintEdges(m, planView(), LEVEL_0_ID, null)).toHaveLength(0); // both print in their units
    expect(textBoxFramePrint(m, planView(), LEVEL_0_ID, null, 100).strokes).toHaveLength(0);
    const units = annoStackPrint(m, planView(), LEVEL_0_ID, null, 100);
    const all = [...units.below, ...units.above];
    const unitOf = (id: Id) => all.find((u) => u.ref.id === id)!;
    const segs = unitOf(framed).strokes.flatMap((s) => s.segments);
    expect(segs).toHaveLength(4);
    expect(unitOf(bare).strokes.flatMap((s) => s.segments)).toHaveLength(0);
  });
});

describe('the frame in DXF', () => {
  const prims = (m: SceneModel) => viewDrawingPrims(m, planView())!;
  /** The strokes of the 4-segment closed outline. */
  const outline = (m: SceneModel) => prims(m).strokes.filter((s) => s.closed && s.pts.length === 4);

  it('draws over the note background (seq 2 after its seq 1), as the annotation lines do', () => {
    const m = emptyModel();
    note(m, WORDS, { frame: true, background: true });
    const p = prims(m);
    const bg = p.fills.filter((f) => f.aci !== undefined);
    expect(bg.length).toBeGreaterThan(0);
    expect(bg.every((f) => f.seq === 1)).toBe(true);
    expect(outline(m)).toHaveLength(1);
    expect(outline(m)[0].seq).toBe(2);
  });

  it('lands on the note layer, else the lines layer, with or without a display order', () => {
    for (const drawOrder of [undefined, 5]) {
      const m = emptyModel();
      m.layers.lay = { id: 'lay', name: 'Notes' } as SceneModel['layers'][string];
      note(m, WORDS, { frame: true, layerId: 'lay', ...(drawOrder !== undefined ? { drawOrder } : {}) });
      expect(outline(m).map((s) => s.layer)).toEqual(['Notes']);
      const bare = emptyModel();
      note(bare, WORDS, { frame: true, ...(drawOrder !== undefined ? { drawOrder } : {}) });
      expect(outline(bare).map((s) => s.layer)).toEqual([DXF_FALLBACK_LAYERS.lines]);
      // The note's words stay on the annotation layer.
      expect(prims(m).texts.every((t) => t.layer === DXF_FALLBACK_LAYERS.annotation)).toBe(true);
    }
  });

  it('writes the framed outline to DXF, and nothing for an unframed one', () => {
    const polylines = (m: SceneModel): number => viewToDxf(m, planView()).split('\n').filter((l) => l.trim() === 'LWPOLYLINE').length;
    const on = emptyModel();
    note(on, WORDS, { frame: true });
    const off = emptyModel();
    note(off, WORDS);
    expect(polylines(off)).toBe(0);
    expect(polylines(on)).toBeGreaterThan(0);
    const raw = viewToDxf(on, planView()).split('\n');
    expect(raw.filter((l) => l.trim().startsWith('alpha')).length).toBe(1);
  });
});

describe('the background', () => {
  it('is the ring as a paper fill when nothing overflows', () => {
    const m = emptyModel();
    const id = note(m, 'alpha beta', { background: true });
    const out = textNotePrintSet(m, m.annotations[id] as TextAnno, 100);
    const bg = out.fills.filter((f) => f.paper);
    expect(bg).toHaveLength(1);
    bg[0].ring.forEach((p, i) => {
      expect(p[0]).toBeCloseTo(RECT[i][0]);
      expect(p[1]).toBeCloseTo(RECT[i][1]);
    });
    expect(bg[0].id).toBe(id);
  });

  it('adds a rectangle under the overflow text', () => {
    const m = emptyModel();
    const small: Vec2[] = [
      [1_000, 800],
      [3_000, 800],
      [3_000, 1_200],
      [1_000, 1_200],
    ];
    const id = note(m, WORDS, { box: small, background: true, backgroundPadding: 0 });
    const out = textNotePrintSet(m, m.annotations[id] as TextAnno, 100);
    const bg = out.fills.filter((f) => f.paper);
    expect(bg).toHaveLength(2);
    const rect = bg[1].ring;
    expect(rect).toHaveLength(4);
    const lowest = Math.min(...out.texts.map((t) => t.at[1]));
    expect(Math.min(...rect.map((p) => p[1]))).toBeLessThan(lowest);
    expect(Math.max(...rect.map((p) => p[1]))).toBeGreaterThan(800);
    // Every overflow baseline start sits inside the rectangle.
    for (const t of out.texts.filter((x) => x.at[1] < 800)) expect(inside([t.at[0] + 1, t.at[1]], rect)).toBe(true);
  });
});

describe('leaders', () => {
  it('start from the side of the box', () => {
    const m = emptyModel();
    // The note sits off the box centre: the leader still starts at the box.
    const id = note(m, 'alpha', { position: [1_000, 1_000], leaders: [{ points: [[9_000, 1_000]] }] });
    const out = textNotePrintSet(m, m.annotations[id] as TextAnno, 100);
    const leader = out.lines.find((l) => l.b[0] === 9_000)!;
    expect(leader.a[0]).toBeCloseTo(4_000);
    expect(leader.a[1]).toBeCloseTo(1_000);
  });
});

describe('SVG and PDF sheets', () => {
  it('print the wrapped words', () => {
    const m = emptyModel();
    const sheetId = planSheet(m);
    note(m, WORDS, { frame: true });
    const svg = sheetToSvg(m, sheetId);
    expect(svg).toContain('>alpha');
    expect(svg).toContain('mu<');
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    expect(pdf).toMatch(/\(alpha[^)]*\) Tj/);
    expect(pdf).toMatch(/\([^)]*mu\) Tj/);
  });
});

describe('a boxed master note', () => {
  const master = (frame = true): SceneModel => {
    const m = emptyModel();
    const ring: Vec2[] = [
      [10, 10],
      [50, 10],
      [50, 30],
      [10, 30],
    ];
    const id = makeId('text');
    m.annotations[id] = { id, kind: 'text', position: [30, 20], text: WORDS, space: 'paper', boxProfileId: createTextBoxProfile(m, ring), ...(frame ? { frame } : {}) } as TextAnno;
    return m;
  };

  it('a boxed master note prints its lines where the page canvas draws them (flush left)', () => {
    const m = master();
    const anno = Object.values(m.annotations)[0] as TextAnno;
    const chunks: string[] = [];
    emitMasterSvg(m, 297, (s) => s, chunks);
    const xs = [...chunks.join('').matchAll(/<text x="([-\d.]+)"/g)].map((t) => Number(t[1]));
    const canvas = noteRunDrawProps(m, anno, (h) => textWorldHeight(h, anno.space ?? 'model', 1))!;
    expect(xs.length).toBe(canvas.spans.length);
    canvas.spans.forEach((s, i) => expect(xs[i]).toBeCloseTo(s.position[0], 3));
  });

  it('wraps inside its box in SVG, the framed outline drawn as edge linework', () => {
    const chunks: string[] = [];
    emitMasterSvg(master(), 297, (s) => s, chunks);
    const svg = chunks.join('');
    expect(svg).toContain('M10.000 287.000L50.000 287.000');
    expect(svg).toContain('M10.000 267.000L10.000 287.000');
    const texts = [...svg.matchAll(/<text x="([-\d.]+)" y="([-\d.]+)"[^>]*>([^<]*)<\/text>/g)];
    expect(texts.length).toBeGreaterThan(1);
    expect(texts.map((t) => t[3]).join(' ').split(/\s+/).filter(Boolean).join(' ')).toBe(WORDS);
    // The note frame: x from -20 to 20, y (down) from -10 to 10 round the note.
    for (const t of texts) {
      expect(Number(t[1])).toBeGreaterThan(-20);
      expect(Number(t[1])).toBeLessThan(20);
      expect(Number(t[2])).toBeGreaterThan(-10);
      expect(Number(t[2])).toBeLessThan(10);
    }
  });

  it('strokes the framed outline in PDF and prints the words', () => {
    const out: string[] = [];
    emitMasterPdf(master(), (s) => s, out);
    const ops = out.join('\n');
    const pt = (n: number) => ((n * 72) / 25.4).toFixed(2);
    expect(ops).toContain(`${pt(10)} ${pt(10)} m ${pt(50)} ${pt(10)} l`);
    expect(ops).toMatch(/\(alpha[^)]*\) Tj/);
  });

  it('draws no outline without frame', () => {
    const chunks: string[] = [];
    emitMasterSvg(master(false), 297, (s) => s, chunks);
    expect(chunks.join('')).not.toContain('<path');
    const out: string[] = [];
    emitMasterPdf(master(false), (s) => s, out);
    expect(out.join('\n')).not.toContain(`${((10 * 72) / 25.4).toFixed(2)} ${((10 * 72) / 25.4).toFixed(2)} m`);
  });
});
