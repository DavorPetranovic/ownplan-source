/**
 * Round 22 (pdf): issued PDFs draw plan linework with its line type, the way
 * the SVG emitter does. Before the fix pdf.ts bucketed plan edges by colour and
 * weight only and wrote no dash operator, so a dash-dot edge printed solid
 * (and shared a stroke run with a solid edge of the same pen).
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  createOpening,
  createWall,
  makeId,
  sheetToSvg,
  sheetsToPdf,
  type SceneModel,
  type Id,
} from '../src/core/index';

const MM2PT = 72 / 25.4;

const sheetModel = (): { m: SceneModel; sheetId: Id; edges: Id[] } => {
  const m = emptyModel();
  const pid = createPolygonProfile(m, [[0, 0], [5000, 0], [5000, 3000], [0, 3000]], 'P');
  const exId = makeId('extrusion');
  m.extrusions[exId] = { id: exId, name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000 };
  const edges = m.profiles[pid].edgeIds;
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = {
    id: sheetId,
    name: 'A-101',
    size: 'A1',
    viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 500, h: 350 } } },
  };
  return { m, sheetId, edges };
};

interface Stroke {
  dash: number[];
  phase: number;
  width: number;
  subpaths: [number, number][][];
}

/**
 * A tiny content-stream interpreter: tracks the dash and width state (with
 * q/Q save/restore) and records every stroked path with the state it was
 * stroked in. Text blocks are dropped first.
 */
const strokesOf = (pdf: Uint8Array): Stroke[] => {
  const text = new TextDecoder('latin1').decode(pdf);
  const streams = [...text.matchAll(/stream\n([\s\S]*?)\nendstream/g)].map((x) => x[1].replace(/BT[\s\S]*?ET/g, ' '));
  const out: Stroke[] = [];
  for (const s of streams) {
    let dash: number[] = [];
    let phase = 0;
    let width = 1;
    const stack: { dash: number[]; phase: number; width: number }[] = [];
    let path: [number, number][][] = [];
    let operands: string[] = [];
    for (const tok of s.match(/\[[^\]]*\]|\S+/g) ?? []) {
      if (tok.startsWith('[') || /^-?[\d.]+$/.test(tok)) {
        operands.push(tok);
        continue;
      }
      const num = (i: number) => Number(operands[operands.length - i]);
      switch (tok) {
        case 'q':
          stack.push({ dash, phase, width });
          break;
        case 'Q':
          ({ dash, phase, width } = stack.pop()!);
          break;
        case 'd': {
          const arr = operands[operands.length - 2];
          dash = arr.slice(1, -1).trim() ? arr.slice(1, -1).trim().split(/\s+/).map(Number) : [];
          phase = num(1);
          break;
        }
        case 'w':
          width = num(1);
          break;
        case 'm':
          path.push([[num(2), num(1)]]);
          break;
        case 'l':
          path[path.length - 1].push([num(2), num(1)]);
          break;
        case 'S':
          out.push({ dash, phase, width, subpaths: path });
          path = [];
          break;
        case 'n':
        case 'f*':
        case 'f':
          path = [];
          break;
        default:
          break;
      }
      operands = [];
    }
  }
  return out;
};

const isHorizontal = (sp: [number, number][]) => sp.length === 2 && Math.abs(sp[0][1] - sp[1][1]) < 1e-6;
const isVertical = (sp: [number, number][]) => sp.length === 2 && Math.abs(sp[0][0] - sp[1][0]) < 1e-6;

describe('PDF plan linework carries its line type (round 22)', () => {
  it('a dash-dot edge strokes with the SVG dasharray in points; a solid edge of the same pen has none', () => {
    const { m, sheetId, edges } = sheetModel();
    // Edge 2 (top, horizontal) dash-dot; edge 3 (left, vertical) solid, same pen.
    m.edges[edges[2]].lineTypeId = 'line-center';
    const svg = sheetToSvg(m, sheetId);
    const svgDash = /stroke-dasharray="([^"]+)"/.exec(svg)![1].split(' ').map(Number);
    expect(svgDash).toEqual([6, 1.5, 1, 1.5]);

    const strokes = strokesOf(sheetsToPdf(m, [sheetId]));
    const dashed = strokes.filter((s) => s.dash.length > 0);
    // Exactly one dashed stroke run holding exactly the dash-dot edge.
    expect(dashed).toHaveLength(1);
    expect(dashed[0].subpaths).toHaveLength(1);
    expect(isHorizontal(dashed[0].subpaths[0])).toBe(true);
    expect(dashed[0].phase).toBe(0);
    expect(dashed[0].dash).toHaveLength(svgDash.length);
    dashed[0].dash.forEach((v, i) => expect(v).toBeCloseTo(svgDash[i] * MM2PT, 2));

    // The left edge (solid) strokes with no dash.
    const vertical = strokes.filter((s) => s.subpaths.some(isVertical));
    expect(vertical.length).toBeGreaterThan(0);
    for (const s of vertical) expect(s.dash).toEqual([]);
  });

  it('an all-solid plan writes no dash pattern at all', () => {
    const { m, sheetId } = sheetModel();
    const text = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    expect(text).not.toMatch(/\[[\d.]+(?: [\d.]+)*\] [\d.]+ d/);
    for (const s of strokesOf(sheetsToPdf(m, [sheetId]))) expect(s.dash).toEqual([]);
  });

  it('round-ended line types get round caps, as the SVG stroke-linecap does', () => {
    const { m, sheetId, edges } = sheetModel();
    m.edges[edges[0]].lineTypeId = 'line-dotted';
    expect(sheetToSvg(m, sheetId)).toContain('stroke-linecap="round"');
    const text = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    expect(text).toContain(`[${(0.2 * MM2PT).toFixed(3)} ${(0.8 * MM2PT).toFixed(3)}] 0 d 1 J`);
  });

  it('a dashed wall strokes its band dashed; its window symbology stays solid', () => {
    const { m, sheetId } = sheetModel();
    const wId = createWall(m, [[0, 5000], [5000, 5000]], 'W', { thickness: 200 });
    m.walls[wId].penId = 'pen-extra';
    m.walls[wId].lineTypeId = 'line-dashed';
    createOpening(m, { wallId: wId, segIndex: 0, distance: 3_000, width: 1_200, kind: 'window' });
    const strokes = strokesOf(sheetsToPdf(m, [sheetId]));
    const band = strokes.filter((s) => Math.abs(s.width - 0.7 * MM2PT) < 1e-3);
    expect(band).toHaveLength(1);
    expect(band[0].dash.map((v) => v.toFixed(3))).toEqual([(1.5 * MM2PT).toFixed(3), (1 * MM2PT).toFixed(3)]);
    const thin = strokes.filter((s) => Math.abs(s.width - 0.18 * MM2PT) < 1e-3);
    expect(thin.length).toBeGreaterThan(0);
    for (const s of thin) expect(s.dash).toEqual([]);
  });

  it('a dashed terrain boundary strokes dashed and does not leak into later strokes', () => {
    const { m, sheetId } = sheetModel();
    m.terrains['t1'] = {
      id: 't1',
      name: 'Site',
      boundary: [[0, 0, 0], [6000, 0, 0], [6000, 4000, 0], [0, 4000, 0]],
      points: {},
      contours: {},
      regions: {},
      penId: 'pen-extra',
      lineTypeId: 'line-hidden',
      levelId: 'level-0',
    };
    const strokes = strokesOf(sheetsToPdf(m, [sheetId]));
    const loop = strokes.filter((s) => Math.abs(s.width - 0.7 * MM2PT) < 1e-3);
    expect(loop).toHaveLength(1);
    expect(loop[0].dash.map((v) => v.toFixed(3))).toEqual([(0.8 * MM2PT).toFixed(3), (0.7 * MM2PT).toFixed(3)]);
    // Everything else on the sheet (edges, page border) stays solid.
    for (const s of strokes) if (s !== loop[0]) expect(s.dash).toEqual([]);
  });
});
