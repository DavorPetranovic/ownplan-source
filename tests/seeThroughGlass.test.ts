/**
 * See-through glass in sections and elevations (v128): what stands behind a
 * pane shows in lighter lines, only where the pane is in view; a view without
 * the option draws exactly as before.
 */
import { describe, it, expect } from 'vitest';
import { createPolygonProfile, emptyModel, type MultiPoly, type SceneModel, type SectionLine } from '../src/core/index';
import type { Vec2 } from '../src/core/geometry/vec2';
import { addFourElevations } from '../src/core/view/elevations';
import { buildSectionScene, sectionBeyondHlrMeshes, sectionGlassDrawing } from '../src/core/view/sectionScene';
import { GLASS_LINE, glassKey, glassLines, isSeeThrough, sectionGlass, sectionGlassStats } from '../src/core/view/seeThrough';
import { hlrPlanSegments } from '../src/render/projection/hlr';
import { precomputeSectionBeyond } from '../src/render/projection/sectionExport';
import { sheetToSvg } from '../src/core/export/svg';
import { sheetsToPdf } from '../src/core/export/pdf';
import { sheetToDxf } from '../src/core/export/dxf';
import { deserializeModel, serializeModel } from '../src/core/persistence/serialize';
import { resolveViewSettings } from '../src/core/doc/viewSettings';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

const box = (m: SceneModel, r: Vec2[], z0: number, z1: number, materialId?: string): string => {
  const id = `x${Object.keys(m.extrusions).length}`;
  const outerProfileId = createPolygonProfile(m, r, id);
  m.extrusions[id] = { id, name: id, type: 'extrudeRegion', outerProfileId, holeProfileIds: [], height: z1 - z0, baseOffset: z0, ...(materialId ? { materialId } : {}) };
  return id;
};

const LINE: SectionLine = { id: 'l', name: 'S', a: [0, 0], b: [10000, 0], side: 1, marker: 'elevation', depth: 20000, viewId: 'v' };

/** Looking along +y: a post, a glass pane 4 m wide, a box behind it, and a wall at the back. */
const room = (): SceneModel => {
  const m = emptyModel();
  m.materials.clear = { id: 'clear', name: 'Glass', color: '#ffffff', roughness: 0.05, metalness: 0, opacity: 0.2 };
  m.materials.nearly = { id: 'nearly', name: 'Water', color: '#204060', roughness: 0.05, metalness: 0, opacity: 0.86 };
  box(m, rect(3000, 2000, 7000, 2020), 0, 3000, 'clear');
  box(m, rect(4900, 1000, 5100, 1200), 0, 3000); // a post in front of the glass
  box(m, rect(4000, 5000, 6000, 6000), 0, 1000); // the box behind it
  m.sectionLines.l = LINE;
  m.views.v = { id: 'v', name: 'E', kind: 'section', scale: 50, sectionLineId: 'l' };
  m.sheets.s = { id: 's', name: 'S', size: 'A1', viewports: { vp: { id: 'vp', viewId: 'v', sheetRect: { x: 20, y: 20, w: 400, h: 300 } } } };
  return m;
};

const area = (region: MultiPoly): number => {
  const ring = (r: Vec2[]): number => Math.abs(r.reduce((s, p, i) => s + p[0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * p[1], 0) / 2);
  return region.reduce((s, p) => s + ring(p.outer) - p.holes.reduce((h, r) => h + ring(r), 0), 0);
};

const drawing = (m: SceneModel) => {
  const scene = buildSectionScene(m, m.sectionLines.l);
  const glass = sectionGlass(scene.bodies);
  return { scene, glass, drawn: sectionGlassDrawing(scene, hlrPlanSegments(glass.meshes)) };
};

describe('what shows through glass', () => {
  it('is the glass in view, less what stands in front of it', () => {
    const { glass } = drawing(room());
    expect(glass.fills).toHaveLength(1);
    expect(area(glass.fills[0].region)).toBeCloseTo(4000 * 3000 - 200 * 3000, -2);
  });

  it('draws the lines behind it, lighter, and cut where the post stands', () => {
    const { drawn, scene } = drawing(room());
    expect(drawn!.lines).toHaveLength(1);
    expect(drawn!.lines[0].color).toBe(GLASS_LINE);
    const top = drawn!.lines[0].segments.filter(([a, b]) => Math.abs(a[1] - 1000) < 1 && Math.abs(b[1] - 1000) < 1);
    // The front and the back top edge of the box draw on the same line: count each stretch once.
    const once = new Map(top.map(([a, b]) => [[a[0], b[0]].map(Math.round).sort().join(), Math.abs(b[0] - a[0])]));
    const total = [...once.values()].reduce((s, x) => s + x, 0);
    expect(total).toBeCloseTo(1800, 0); // 2 m wide, less the 200 mm post
    for (const [a, b] of top) expect((a[0] + b[0]) / 2 < 4900 || (a[0] + b[0]) / 2 > 5100).toBe(true);
    // The full lines still leave it out.
    const full = hlrPlanSegments(sectionBeyondHlrMeshes(scene.bodies));
    for (let i = 0; i < full.length; i += 4) expect(Math.abs(full[i + 1] - 1000) < 1 && Math.abs(full[i + 3] - 1000) < 1).toBe(false);
  });

  it('is nothing outside the pane', () => {
    const m = room();
    box(m, rect(500, 5000, 3500, 6000), 0, 2000); // half behind the pane, half beside it
    const { drawn } = drawing(m);
    for (const { segments } of drawn!.lines) for (const s of segments) for (const p of s) expect(p[0]).toBeGreaterThanOrEqual(3000 - 0.01);
  });

  it('counts a far pane once, and leaves a nearly opaque material solid', () => {
    const m = room();
    box(m, rect(3000, 8000, 7000, 8020), 0, 3000, 'clear');
    expect(area(drawing(m).glass.fills.flatMap((f) => f.region))).toBeCloseTo(4000 * 3000 - 200 * 3000, -2);
    expect([isSeeThrough(undefined), isSeeThrough(1), isSeeThrough(0.86), isSeeThrough(0.2)]).toEqual([false, false, false, true]);
    const w = room();
    for (const x of Object.values(w.extrusions)) if (x.materialId === 'clear') x.materialId = 'nearly';
    expect(drawing(w).drawn).toBeNull();
  });

  it('holds for a pane turned to the view, with a body passing through it', () => {
    const m = emptyModel();
    m.materials.clear = { id: 'clear', name: 'Glass', color: '#ffffff', roughness: 0.05, metalness: 0, opacity: 0.2 };
    m.sectionLines.l = LINE;
    // A pane from (2000, 2000) to (6000, 6000) and a beam across it at y = 4000: in front of the far half only.
    box(m, [[2000, 2000], [6000, 6000], [5990, 6010], [1990, 2010]], 0, 3000, 'clear');
    box(m, rect(0, 4000, 9000, 4100), 1000, 2000);
    const { glass } = drawing(m);
    // Hidden: the pane past h = 4000 to 6000 (the beam is nearer there), 1 m high.
    expect(area(glass.fills[0].region) / 1e6).toBeCloseTo((4000 * 3000 - 2000 * 1000) / 1e6, 0);
  });

  it('is worked out once while the bodies are the same', () => {
    const { scene } = drawing(room());
    const before = { ...sectionGlassStats };
    const again = sectionGlass(scene.bodies);
    expect(sectionGlass([...scene.bodies])).toBe(again);
    expect(sectionGlassStats.computed).toBe(before.computed);
  });

  it('cuts lines to a region with a hole', () => {
    const region: MultiPoly = [{ outer: rect(0, 0, 10, 10).map(([x, y]) => [x * 100, y * 100]), holes: [rect(4, 4, 6, 6).map(([x, y]) => [x * 100, y * 100])] }];
    const out = glassLines(Float32Array.from([-100, 500, 1100, 500]), { fills: [{ color: '#fff', region }] });
    expect(out.map(([a, b]) => [Math.round(a[0]), Math.round(b[0])])).toEqual([[0, 400], [600, 1000]]);
  });
});

describe('the view option', () => {
  const exports = (m: SceneModel) => {
    const beyond = precomputeSectionBeyond(m, ['s']);
    return {
      keys: Object.keys(beyond),
      svg: sheetToSvg(m, 's', undefined, beyond),
      pdf: new TextDecoder('latin1').decode(sheetsToPdf(m, ['s'], undefined, beyond)),
      dxf: sheetToDxf(m, 's', { sectionBeyond: beyond }),
    };
  };

  it('off (an older view): nothing is computed for glass and no lighter line prints', () => {
    const off = exports(room());
    expect(off.keys).toEqual(['v']);
    expect(off.svg).not.toContain(GLASS_LINE);
  });

  it('on: the SVG, PDF and DXF gain the same lines and tint', () => {
    const m = room();
    const off = exports(m);
    m.views.v.seeThroughGlass = true;
    const on = exports(m);
    expect(on.keys).toEqual(['v', glassKey('v')]);
    const path = on.svg.split('<').find((t) => t.startsWith('path d=') && !t.includes('stroke') && on.svg.includes(`stroke="${GLASS_LINE}" stroke-width="0.13" fill="none"><${t.split('/>')[0]}`));
    const count = path!.split('M').length - 1;
    expect(count).toBeGreaterThan(2);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(GLASS_LINE.slice(i, i + 2), 16) / 255);
    const ink = `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG`;
    expect(on.pdf).toContain(ink);
    expect(off.pdf).not.toContain(ink);
    const hatches = (s: string): number => s.split('\nHATCH\n').length - 1;
    expect(hatches(on.dxf) - hatches(off.dxf)).toBe(on.svg.split('fill-rule="evenodd"').length - off.svg.split('fill-rule="evenodd"').length);
    // Every full line of the plain drawing is still there.
    const lines = (s: string): string[] => s.split('<').filter((t) => t.includes('stroke="#475569"'));
    expect(lines(on.svg)).toEqual(lines(off.svg));
  });

  it('is on for a new elevation, off for a stored view without it, and survives a save', () => {
    const m = room();
    delete m.sectionLines.l;
    delete m.views.v;
    let n = 0;
    addFourElevations(m, { makeId: (p) => `${p}-${n++}` });
    const views = Object.values(m.views).filter((v) => v.sectionLineId);
    expect(views).toHaveLength(4);
    expect(views.every((v) => resolveViewSettings(v, m).seeThroughGlass)).toBe(true);
    const old = room();
    (old.views.v as { seeThroughGlass?: unknown }).seeThroughGlass = 'yes';
    const back = deserializeModel(serializeModel(old));
    expect(back.views.v.seeThroughGlass).toBeUndefined();
    expect(resolveViewSettings(back.views.v, back).seeThroughGlass).toBe(false);
    old.views.v.seeThroughGlass = true;
    expect(deserializeModel(serializeModel(old)).views.v.seeThroughGlass).toBe(true);
  });
});
