/**
 * Master layouts (P-layouts): the autotext context, the master content emitter
 * and its wiring into the SVG/PDF sheet exporters — the core, store-free half
 * of the feature (slice behaviour lives in slices.test.ts).
 */
import { describe, expect, it } from 'vitest';
import {
  emptyModel,
  resolveAutotext,
  emitMasterSvg,
  layoutResolver,
  effectiveSheetSize,
  sheetToSvg,
  sheetsToPdf,
  viewNaturalPaperSize,
  dropRectAt,
  drawingNumber,
  offsetBoundaryEdgeOutward,
  insertBoundaryVertex,
  removeBoundaryVertex,
  sheetPickCandidatesAt,
  type MasterRef,
  type SceneModel,
  type TextAnno,
} from '@core/index';

/** A master model: one 100mm line + one autotext note at (100, 50). */
const masterModel = (): SceneModel => {
  const m = emptyModel();
  m.edges['me1'] = { id: 'me1', start: [10, 10], end: [110, 10] };
  const anno: TextAnno = {
    id: 'mt1',
    kind: 'text',
    position: [100, 50],
    text: '{{Layout Name}} · {{Sheet Size}} · {{Project Name}}',
    height: 5,
  };
  m.annotations[anno.id] = anno;
  return m;
};

/** A host model with project info, one plan view and one sheet using `masterId`. */
const hostModel = (masterId?: string): SceneModel => {
  const m = emptyModel();
  m.projectInfo['pi-name'].value = 'Example House';
  m.views['v1'] = { id: 'v1', name: 'Ground', kind: 'plan', levelId: 'level-0', scale: 100 };
  m.edges['h1'] = { id: 'h1', start: [0, 0], end: [5000, 0] };
  m.sheets['sh1'] = {
    id: 'sh1',
    name: 'A-101',
    size: 'A1',
    viewports: { vp1: { id: 'vp1', viewId: 'v1', sheetRect: { x: 20, y: 60, w: 300, h: 200 } } },
    ...(masterId ? { masterId } : {}),
  };
  return m;
};

const masters = (model: SceneModel): Record<string, MasterRef> => ({ master1: { size: 'A2', model } });

describe('autotext context', () => {
  it('extra tokens resolve and win over project info; unknown stays verbatim', () => {
    const m = emptyModel();
    m.projectInfo['pi-name'].value = 'From Info';
    expect(resolveAutotext(m, '{{Project Name}}')).toBe('From Info');
    expect(resolveAutotext(m, '{{Project Name}} {{Layout Name}}', { 'Layout Name': 'L-01' })).toBe('From Info L-01');
    expect(resolveAutotext(m, '{{Project Name}}', { 'Project Name': 'Override' })).toBe('Override');
    expect(resolveAutotext(m, '{{Nope}}', { 'Layout Name': 'x' })).toBe('{{Nope}}');
  });
});

describe('master content emitter', () => {
  it('emits edges 1:1 and text with per-layout autotext resolved', () => {
    const host = hostModel('master1');
    const chunks: string[] = [];
    const resolve = layoutResolver(host, host.sheets['sh1'], 1, 'A2');
    emitMasterSvg(masterModel(), 420, resolve, chunks);
    const svg = chunks.join('');
    // 1:1 placement: the line's model x lands verbatim; y flips against pageH.
    expect(svg).toContain('M10.000 410.000L110.000 410.000');
    expect(svg).toContain('A-101 · A2 · Example House');
  });
});

describe('sheet exporters with masters', () => {
  it('sheetToSvg renders the master (no legacy title block) and uses its page size', () => {
    const host = hostModel('master1');
    const svg = sheetToSvg(host, 'sh1', masters(masterModel()));
    expect(svg).toContain('viewBox="0 0 594 420"'); // A2 from the master, not the sheet's A1
    expect(svg).toContain('A-101 · A2 · Example House');
    // Legacy title-block strip is gone (its 180mm-wide frame rect is the tell).
    expect(svg).not.toContain('width="180"');
  });

  it('master-less sheets keep the legacy title block and their own size', () => {
    const host = hostModel();
    expect(effectiveSheetSize(host.sheets['sh1'])).toBe('A1');
    const svg = sheetToSvg(host, 'sh1');
    expect(svg).toContain('viewBox="0 0 841 594"');
    expect(svg).toContain('width="180"');
  });

  it('a dangling masterId falls back to legacy rendering', () => {
    const host = hostModel('master-deleted');
    const svg = sheetToSvg(host, 'sh1', masters(masterModel()));
    expect(svg).toContain('viewBox="0 0 841 594"');
    expect(svg).toContain('width="180"');
  });

  it('a drawing crop clips the viewport content (SVG) and reaches the PDF', () => {
    const host = hostModel('master1');
    host.sheets['sh1'].viewports['vp1'].clip = {
      outer: [[0, -100], [2000, -100], [2000, 1000], [0, 1000]],
      holes: [],
    };
    const svg = sheetToSvg(host, 'sh1', masters(masterModel()));
    // The boundary IS the frame: the crop polygon is both the clipPath and the
    // stroked outline, and the label anchors to its bounds.
    expect(svg).toContain('<clipPath id="clip-vp1" clip-rule="evenodd"><path');
    const boundaryD = svg.match(/<clipPath id="clip-vp1"[^>]*><path d="([^"]+)"/)?.[1];
    expect(boundaryD).toBeTruthy();
    expect(svg).toContain(`<path d="${boundaryD}" fill="none" stroke="#94a3b8"`);
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(host, ['sh1'], masters(masterModel())));
    expect(pdf).toContain('W* n'); // crop clip in the content stream
    expect(pdf).toContain('A-101'); // resolved layout name in the master's text ops
  });

  it('drawings drop at their natural content size, clamped onto the page', () => {
    const host = hostModel();
    // Content: a single 5000mm edge on level-0 → 50mm @1:100 + 4mm padding.
    const size = viewNaturalPaperSize(host, host.views['v1'], { width: 841, height: 594 });
    expect(size.w).toBeCloseTo(50 + 8, 5);
    expect(size.h).toBe(20); // degenerate (zero-height) content floors at 20mm
    // Centre drop lands centred; an edge drop clamps fully onto the page.
    expect(dropRectAt([400, 300], { w: 100, h: 60 }, { width: 841, height: 594 })).toEqual({
      x: 350,
      y: 270,
      w: 100,
      h: 60,
    });
    expect(dropRectAt([5, 590], { w: 100, h: 60 }, { width: 841, height: 594 })).toEqual({
      // The clamp keeps the 10 mm placement margin (round 7).
      x: 10,
      y: 524,
      w: 100,
      h: 60,
    });
    // Empty / non-plan views keep the historic 60%-page default.
    const empty = emptyModel();
    empty.views['v'] = { id: 'v', name: '3D', kind: '3d', scale: 100 };
    expect(viewNaturalPaperSize(empty, empty.views['v'], { width: 100, height: 100 })).toEqual({ w: 60, h: 60 });
  });

  it('drawings number 1-based in viewport order, shown in the SVG and PDF labels', () => {
    const host = hostModel();
    host.views['v2'] = { id: 'v2', name: 'Roof', kind: 'plan', levelId: 'level-0', scale: 200 };
    host.sheets['sh1'].viewports['vp2'] = { id: 'vp2', viewId: 'v2', sheetRect: { x: 400, y: 60, w: 200, h: 150 } };
    expect(drawingNumber(host.sheets['sh1'].viewports, 'vp1')).toBe('1'); // v71: a string (stored numbers, R-06); positional fallback here
    expect(drawingNumber(host.sheets['sh1'].viewports, 'vp2')).toBe('2');
    const svg = sheetToSvg(host, 'sh1');
    expect(svg).toContain('>1 · Ground · 1:100 @ A1<');
    expect(svg).toContain('>2 · Roof · 1:200 @ A1<');
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(host, ['sh1']));
    expect(pdf).toContain('(1 - Ground - 1:100 @ A1) Tj');
    expect(pdf).toContain('(2 - Roof - 1:200 @ A1) Tj');
  });

  it('boundary ring verbs: outward push/pull is winding-agnostic; add/delete vertex', () => {
    const ccw: [number, number][] = [[0, 0], [100, 0], [100, 100], [0, 100]];
    const cw: [number, number][] = [[0, 0], [0, 100], [100, 100], [100, 0]];
    // +20 on the first edge grows the boundary regardless of winding: CCW's
    // first edge is the bottom (y 0 → −20); CW's first edge is the left (x → −20).
    expect(offsetBoundaryEdgeOutward(ccw, 0, 20)[0][1]).toBeCloseTo(-20, 6);
    expect(offsetBoundaryEdgeOutward(ccw, 0, 20)[1][1]).toBeCloseTo(-20, 6);
    expect(offsetBoundaryEdgeOutward(cw, 0, 20)[0][0]).toBeCloseTo(-20, 6);
    // −20 shrinks it (bottom edge rises to y 20).
    expect(offsetBoundaryEdgeOutward(ccw, 0, -20)[0][1]).toBeCloseTo(20, 6);
    // Add vertex splits edge 0 at its midpoint; delete merges it back.
    const added = insertBoundaryVertex(ccw, 0);
    expect(added).toHaveLength(5);
    expect(added[1]).toEqual([50, 0]);
    expect(removeBoundaryVertex(added, 1)).toEqual(ccw);
    // A triangle keeps its three corners.
    expect(removeBoundaryVertex([[0, 0], [10, 0], [0, 10]], 0)).toBeNull();
  });

  it('sheet hover-pick ranks corner > edge > drawing, like the fill-region family', () => {
    const host = hostModel(); // vp1 frame: x 20..320, y 60..260 (paper, y-up)
    const sheet = host.sheets['sh1'];
    // Near the bottom-left corner: vertex, its two edges, and the drawing.
    const atCorner = sheetPickCandidatesAt(host, sheet, [21, 61], 3);
    expect(atCorner[0].candidate.kind).toBe('drawingVertex');
    expect(atCorner.some((r) => r.candidate.kind === 'drawingEdge')).toBe(true);
    expect(atCorner[atCorner.length - 1].candidate.kind).toBe('drawing');
    // On an edge midpoint: edge first, then the drawing (no vertex in reach).
    const atEdge = sheetPickCandidatesAt(host, sheet, [170, 60.5], 3);
    expect(atEdge[0].candidate.kind).toBe('drawingEdge');
    expect(atEdge.some((r) => r.candidate.kind === 'drawingVertex')).toBe(false);
    // Deep inside: only the drawing (edges out of tolerance).
    const inside = sheetPickCandidatesAt(host, sheet, [170, 160], 3);
    expect(inside.map((r) => r.candidate.kind)).toEqual(['drawing']);
    // Outside everything: nothing.
    expect(sheetPickCandidatesAt(host, sheet, [500, 400], 3)).toEqual([]);
  });

  it('view.hiddenLayers drop their edges from the SVG print', () => {
    const host = hostModel();
    host.layers['lay1'] = { id: 'lay1', name: 'Notes' };
    host.profiles['p1'] = { id: 'p1', name: 'Notes line', type: 'openPath', edgeIds: ['h1'], layerId: 'lay1' };
    const withLayer = sheetToSvg(host, 'sh1');
    expect(withLayer).toContain('M20.000'); // the 5m line prints by default
    host.views['v1'].hiddenLayers = ['lay1'];
    const hidden = sheetToSvg(host, 'sh1');
    expect(hidden).not.toContain('M20.000');
  });
});
