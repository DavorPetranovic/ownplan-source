/**
 * Example St A16: arcs drawn on paper tessellate at a paper tolerance. A master
 * (sheet template) is the page at 1:1, so the 1 mm model tolerance printed a
 * 6 mm circle as a square. The same holds for a drawing printed at 1:1 in the
 * PDF and for arcs the DXF sheet writer cuts at a drawing's frame.
 */
import { describe, it, expect } from 'vitest';
import DxfParser from 'dxf-parser';
import { emptyModel, createPolygonProfile, emitMasterPdf, makeId, sheetsToPdf, sheetToDxf, type SceneModel, type Id } from '@core/index';

const R = 3; // a 6 mm circle
const CENTRE: [number, number] = [100, 100];

/** A circle as two half arcs; returns its profile id. */
const circle = (m: SceneModel, r = R, c: [number, number] = CENTRE): Id =>
  createPolygonProfile(m, [[c[0] - r, c[1]], [c[0] + r, c[1]]], 'C', undefined, [Math.PI, Math.PI]);

/** A solid over a profile, so its edges draw in plan. */
const solid = (m: SceneModel, pid: Id): void => {
  const id = makeId('extrusion');
  m.extrusions[id] = { id, name: id, type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 1000 };
};

/** Largest distance from the true circle of any chord midpoint of a PDF path (paper mm). */
const sagOf = (pts: [number, number][], c: [number, number], r: number): number => {
  let worst = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    worst = Math.max(worst, Math.abs(r - Math.hypot(mx - c[0], my - c[1])));
  }
  return worst;
};

const PT2MM = 25.4 / 72;
/** The points of every `x y m`/`x y l` run in PDF ops, in paper mm. */
const pdfRuns = (ops: string[]): [number, number][][] => {
  const runs: [number, number][][] = [];
  for (const line of ops) {
    const toks = line.trim().split(/\s+/);
    let run: [number, number][] | null = null;
    for (let i = 2; i < toks.length; i++) {
      if (toks[i] !== 'm' && toks[i] !== 'l') continue;
      const p: [number, number] = [Number(toks[i - 2]) * PT2MM, Number(toks[i - 1]) * PT2MM];
      if (toks[i] === 'm' || !run) {
        run = [p];
        runs.push(run);
      } else run.push(p);
    }
  }
  return runs;
};

describe('A16: master arcs at paper tolerance', () => {
  it('a 6 mm circle on a master prints round in the PDF (edges and fill)', () => {
    const m = emptyModel();
    const pid = circle(m);
    const fr = makeId('fillregion');
    m.filledRegions[fr] = { id: fr, name: 'Dot', outerProfileId: pid, holeProfileIds: [], fillId: 'fill-solid' };
    const out: string[] = [];
    emitMasterPdf(m, (s) => s, out);
    // Fill ring: one op per line, from the first 'm' to the 'h'.
    const start = out.findIndex((l) => l.endsWith(' m'));
    const end = out.indexOf('h', start);
    const fill = pdfRuns(out.slice(start, end)).flat();
    expect(fill.length).toBeGreaterThan(16);
    expect(sagOf([...fill, fill[0]], CENTRE, R)).toBeLessThan(0.02);
    // Edge linework: each half arc is one 'm ... l' op.
    const edges = pdfRuns(out.filter((l) => l.includes(' l') && l.split(' l').length > 2));
    expect(edges.length).toBe(2);
    for (const e of edges) expect(sagOf(e, CENTRE, R)).toBeLessThan(0.02);
  });

  it('a drawing at 1:1 prints its arcs round in the PDF', () => {
    const m = emptyModel();
    solid(m, circle(m, R, [0, 0]));
    const viewId = makeId('view');
    m.views[viewId] = { id: viewId, name: 'Detail', kind: 'plan', levelId: 'level-0', scale: 1 };
    const sheetId = makeId('sheet');
    m.sheets[sheetId] = { id: sheetId, name: 'D', size: 'A3', viewports: { vp: { id: 'vp', viewId, sheetRect: { x: 50, y: 50, w: 100, h: 100 } } } };
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    const runs = pdfRuns(pdf.split('\n')).filter((r) => r.length > 2);
    // The circle's two halves: find the runs whose points all sit 3 mm from a common centre.
    const halves = runs.filter((r) => {
      const c: [number, number] = [(r[0][0] + r[r.length - 1][0]) / 2, (r[0][1] + r[r.length - 1][1]) / 2];
      return Math.abs(Math.hypot(r[0][0] - c[0], r[0][1] - c[1]) - R) < 0.01 && r.every((p) => Math.abs(Math.hypot(p[0] - c[0], p[1] - c[1]) - R) < 0.01);
    });
    expect(halves.length).toBe(2);
    for (const h of halves) {
      const c: [number, number] = [(h[0][0] + h[h.length - 1][0]) / 2, (h[0][1] + h[h.length - 1][1]) / 2];
      expect(sagOf(h, c, R)).toBeLessThan(0.02);
    }
  });

  it('the DXF sheet keeps a cut arc round where the frame clips it', () => {
    const m = emptyModel();
    // A 2 m circle at 1:100 (20 mm on paper), half outside its frame.
    solid(m, circle(m, 1000, [0, 0]));
    solid(m, createPolygonProfile(m, [[-3000, -3000], [3000, -3000], [3000, 3000], [-3000, 3000]], 'Box'));
    const viewId = makeId('view');
    m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
    const sheetId = makeId('sheet');
    // The 60 mm box placed in a frame that ends at the circle's centre line.
    m.sheets[sheetId] = { id: sheetId, name: 'P', size: 'A3', viewports: { vp: { id: 'vp', viewId, sheetRect: { x: 50, y: 50, w: 30, h: 60 } } } };
    const raw = new DxfParser().parseSync(sheetToDxf(m, sheetId))!;
    type Poly = { type: string; vertices: { x: number; y: number }[] };
    const polys = (raw.entities as unknown as Poly[]).filter((e) => e.type === 'LWPOLYLINE');
    // The cut quarter circles: runs whose vertices all lie 10 mm from the circle through their ends and middle.
    const centreOf = (pts: [number, number][]): [number, number] => {
      const [a, b, c] = [pts[0], pts[Math.floor(pts.length / 2)], pts[pts.length - 1]];
      const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
      const s = (p: [number, number]) => p[0] * p[0] + p[1] * p[1];
      return [(s(a) * (b[1] - c[1]) + s(b) * (c[1] - a[1]) + s(c) * (a[1] - b[1])) / d, (s(a) * (c[0] - b[0]) + s(b) * (a[0] - c[0]) + s(c) * (b[0] - a[0])) / d];
    };
    const arcs = polys
      .filter((p) => p.vertices.length >= 3)
      .map((p) => p.vertices.map((v): [number, number] => [v.x, v.y]))
      .filter((pts) => {
        const c = centreOf(pts);
        return pts.every((v) => Math.abs(Math.hypot(v[0] - c[0], v[1] - c[1]) - 10) < 0.05);
      });
    expect(arcs.length).toBeGreaterThan(0);
    for (const pts of arcs) expect(sagOf(pts, centreOf(pts), 10)).toBeLessThan(0.02);
  });
});
