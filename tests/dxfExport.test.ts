/**
 * G28 DXF writer: a plan view in model space at 1:1 mm and a sheet in paper
 * space, read back with the project's own DXF reader (prepareDxf, the survey
 * import path) and with dxf-parser for the fields prepareDxf drops
 * (lineweights, linetypes, paper space flags).
 */
import { describe, it, expect } from 'vitest';
import DxfParser from 'dxf-parser';
import ACI from 'dxf-parser/dist/AutoCadColorIndex';
import { prepareDxf } from '@state/dxf/prepareDxf';
import {
  emptyModel,
  createPolygonProfile,
  createWall,
  createFilledRegion,
  createGroup,
  makeId,
  viewToDxf,
  sheetToDxf,
  writeDxf,
  dxfEncodeText,
  dxfAci,
  aciRgb,
  dxfLineweight,
  dxfSymbolName,
  dxfFileName,
  clipPolyline,
  chainSegments,
  planPlacementOrigin,
  placeModelPointOnPaper,
  drawingTitleLine,
  DXF_FALLBACK_LAYERS,
  insertRoofDemo,
  type SceneModel,
  type Id,
} from '../src/core/index';
import { underlayPrims } from '../src/core/export/dxfPrims';
import type { UnderlayPrint } from '../src/core/layout/drawings';

const CAP = 0.71;

/** One slab on a named layer, a wall, a filled region, a rotated note; a 1:100 plan view and an A1 sheet. */
const fixture = (): { m: SceneModel; viewId: Id; sheetId: Id; exId: Id; edges: Id[] } => {
  const m = emptyModel();
  m.layers['layer-slab'] = { id: 'layer-slab', name: 'A-Slab' };
  const pid = createPolygonProfile(m, [[0, 0], [5000, 0], [5000, 3000], [0, 3000]], 'P');
  const exId = makeId('extrusion');
  m.extrusions[exId] = { id: exId, name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000, layerId: 'layer-slab' };
  const edges = m.profiles[pid].edgeIds;
  m.edges[edges[0]].penId = 'pen-heavy';
  createWall(m, [[0, 5000], [4000, 5000]], 'W', { thickness: 200 });
  createFilledRegion(m, [[6000, 0], [8000, 0], [8000, 2000], [6000, 2000]], 'F', { fillId: 'fill-solid' });
  m.annotations['note'] = { id: 'note', kind: 'text', position: [2500, 1500], text: 'Area 12 m²', rotation: Math.PI / 2, height: 300, levelId: 'level-0' };
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Ground Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = {
    id: sheetId,
    name: 'Plans',
    size: 'A1',
    viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 500, h: 350 } } },
    titleBlock: { project: 'Test House', drawingNo: 'A-101' },
  };
  return { m, viewId, sheetId, exId, edges };
};

/** Group code / value pairs of a DXF text. */
const pairs = (dxf: string): [number, string][] => {
  const lines = dxf.split('\n');
  const out: [number, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) out.push([Number(lines[i]), lines[i + 1]]);
  return out;
};
const countEntities = (dxf: string, type: string): number => {
  const p = pairs(dxf);
  const start = p.findIndex(([c, v], i) => c === 2 && v === 'ENTITIES' && p[i - 1][1] === 'SECTION');
  let n = 0;
  for (let i = start; i < p.length && !(p[i][0] === 0 && p[i][1] === 'ENDSEC'); i++) if (p[i][0] === 0 && p[i][1] === type) n++;
  return n;
};
const headerVar = (dxf: string, name: string): string | undefined => {
  const p = pairs(dxf);
  const i = p.findIndex(([c, v]) => c === 9 && v === name);
  return i >= 0 ? p[i + 1][1] : undefined;
};

describe('DXF writer: plan view in model space (1:1 mm)', () => {
  const { m, viewId } = fixture();
  const dxf = viewToDxf(m, m.views[viewId]);
  const read = prepareDxf(dxf);
  const raw = new DxfParser().parseSync(dxf)!;

  it('is an AC1015 file in millimetres, with every handle unique', () => {
    expect(headerVar(dxf, '$ACADVER')).toBe('AC1015');
    expect(headerVar(dxf, '$INSUNITS')).toBe('4');
    expect(dxf.trimEnd().endsWith('EOF')).toBe(true);
    const handles = pairs(dxf).filter(([c]) => c === 5 || c === 105).map(([, v]) => v);
    expect(new Set(handles).size).toBe(handles.length);
    const seed = parseInt(headerVar(dxf, '$HANDSEED')!, 16);
    expect(Math.max(...handles.filter((h) => h !== headerVar(dxf, '$HANDSEED')).map((h) => parseInt(h, 16)))).toBeLessThan(seed);
  });

  it('names layers from the model, with a fallback per element kind', () => {
    const names = Object.keys(read.layers);
    expect(names).toEqual(expect.arrayContaining(['0', 'A-Slab', DXF_FALLBACK_LAYERS.walls, DXF_FALLBACK_LAYERS.annotation, DXF_FALLBACK_LAYERS.lines, DXF_FALLBACK_LAYERS.fills]));
    // Every entity sits on a layer the table defines.
    for (const meta of read.polylineMeta) expect(names).toContain(meta.layer);
  });

  it('writes the slab outline at model coordinates on its model layer', () => {
    const onSlab = read.polylines.filter((_, i) => read.polylineMeta[i].layer === 'A-Slab');
    const pts = onSlab.flat();
    for (const corner of [[0, 0], [5000, 0], [5000, 3000], [0, 3000]])
      expect(pts.some(([x, y]) => Math.abs(x - corner[0]) < 1e-6 && Math.abs(y - corner[1]) < 1e-6)).toBe(true);
    // The heavy pen's edge keeps its weight as the lineweight (0.5 mm = 50).
    const slab = raw.entities.filter((e) => e.layer === 'A-Slab') as unknown as { lineweight?: number }[];
    expect(slab.map((e) => e.lineweight)).toContain(50);
  });

  it('writes the filled region as one SOLID hatch and the wall as polylines', () => {
    expect(countEntities(dxf, 'HATCH')).toBe(1);
    expect(dxf).toContain('SOLID');
    expect(read.polylineMeta.filter((p) => p.layer === DXF_FALLBACK_LAYERS.walls).length).toBeGreaterThan(0);
  });

  it('writes the note as TEXT with its value, rotation and printed height at the view scale', () => {
    const t = read.textLabels.find((l) => l.text.startsWith('Area 12'));
    expect(t).toBeDefined();
    expect(t!.text).toBe('Area 12 m\\U+00B2');
    expect(t!.layer).toBe(DXF_FALLBACK_LAYERS.annotation);
    expect(t!.x).toBeCloseTo(2500, 3);
    expect(t!.y).toBeCloseTo(1500, 3);
    // prepareDxf turns degrees into radians.
    expect(Math.abs(t!.rotation)).toBeGreaterThan(0);
    const rawText = raw.entities.find((e) => e.type === 'TEXT') as unknown as { rotation: number; textHeight: number };
    expect(rawText.rotation).toBeCloseTo(90, 6);
    // A 300 mm model note prints 3 mm at 1:100; the DXF height is that cap height back in model mm.
    expect(rawText.textHeight).toBeCloseTo(300 * CAP, 6);
  });

  it('a section or elevation view writes its drawing plane; a 3D view writes nothing', () => {
    const elev = makeId('view');
    m.views[elev] = { id: elev, name: 'North', kind: 'elevation', elevationAxis: 'x', scale: 100 };
    const e = prepareDxf(viewToDxf(m, m.views[elev]));
    expect(Object.keys(e.layers)).toContain(DXF_FALLBACK_LAYERS.datums);
    expect(e.polylines.length).toBeGreaterThan(0);
    expect(viewToDxf(m, { id: 'v3', name: '3D', kind: '3d', scale: 100 })).toBe('');
  });
});

describe('DXF writer: object plan symbols', () => {
  it('writes a placed object’s symbol on its layer, else on Objects', () => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 600], [0, 600]], 'P');
    m.extrusions.ex = { id: 'ex', name: 'E', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 800 };
    const gid = createGroup(m, ['ex'], 'Fixture');
    m.groups[gid].planSymbol = { items: [{ kind: 'line', points: [[0, 0], [1000, 0], [1000, 600], [0, 600]], closed: true, fill: '#d0e4f0' }] };
    const v = { id: 'v', name: 'P', kind: 'plan' as const, levelId: 'level-0', scale: 50 };
    const dxf = viewToDxf(m, v);
    expect(countEntities(dxf, 'HATCH')).toBe(1);
    expect(Object.keys(prepareDxf(dxf).layers)).toContain(DXF_FALLBACK_LAYERS.objects);
    m.layers.furn = { id: 'furn', name: 'Furniture' };
    m.groups[gid].layerId = 'furn';
    const read = prepareDxf(viewToDxf(m, v));
    expect(read.polylineMeta.map((p) => p.layer)).toContain('Furniture');
    expect(Object.keys(read.layers)).not.toContain(DXF_FALLBACK_LAYERS.objects);
  });
});

describe('DXF writer: model layers of walls, terrain regions and roofs', () => {
  /** Layer (group 8) of every entity of `type`. */
  const layersOf = (dxf: string, type: string): string[] => {
    const p = pairs(dxf);
    const out: string[] = [];
    p.forEach(([c, v], i) => {
      if (c !== 0 || v !== type) return;
      for (let j = i + 1; j < p.length && p[j][0] !== 0; j++) if (p[j][0] === 8) { out.push(p[j][1]); break; }
    });
    return out;
  };

  it('puts a layered wall’s fill on the wall’s layer', () => {
    const m = emptyModel();
    m.layers.lw = { id: 'lw', name: 'A-Wall' };
    const wid = createWall(m, [[0, 0], [4000, 0]], 'W', { thickness: 200 });
    m.walls[wid].layerId = 'lw';
    m.walls[wid].fillId = 'fill-solid';
    const dxf = viewToDxf(m, { id: 'v', name: 'P', kind: 'plan', levelId: 'level-0', scale: 100 });
    expect(layersOf(dxf, 'HATCH')).toEqual(['A-Wall']);
    expect(layersOf(dxf, 'LWPOLYLINE')).toContain('A-Wall');
    expect(Object.keys(prepareDxf(dxf).layers)).not.toContain(DXF_FALLBACK_LAYERS.fills);
  });

  it('puts a terrain material region’s fill on the terrain’s layer', () => {
    const m = emptyModel();
    m.layers.lt = { id: 'lt', name: 'C-Site' };
    m.terrains.t = {
      id: 't',
      name: 'T',
      layerId: 'lt',
      boundary: [[0, 0, 0], [10000, 0, 0], [10000, 10000, 0], [0, 10000, 0]],
      points: {},
      contours: {},
      regions: { r: { id: 'r', outline: [[1000, 1000], [3000, 1000], [3000, 3000], [1000, 3000]], materialId: 'mat-grass', fillId: 'fill-solid' } },
    } as unknown as SceneModel['terrains'][string];
    const dxf = viewToDxf(m, { id: 'v', name: 'P', kind: 'plan', levelId: 'level-0', scale: 100 });
    const hatches = layersOf(dxf, 'HATCH');
    expect(hatches.length).toBeGreaterThan(0);
    expect(new Set(hatches)).toEqual(new Set(['C-Site']));
  });

  it('puts a layered roof’s plan symbology on the roof’s layer', () => {
    const m = emptyModel();
    const { roofId } = insertRoofDemo(m);
    m.layers.lr = { id: 'lr', name: 'A-Roof' };
    m.roofs![roofId].layerId = 'lr';
    const levelId = m.roofs![roofId].levelId ?? 'level-0';
    const dxf = viewToDxf(m, { id: 'v', name: 'R', kind: 'plan', levelId, scale: 100, roofPlan: true });
    expect(layersOf(dxf, 'HATCH')).toContain('A-Roof'); // fall arrow heads
    expect(layersOf(dxf, 'TEXT')).toContain('A-Roof'); // pitch labels
    expect(layersOf(dxf, 'LWPOLYLINE')).toContain('A-Roof');
    expect(layersOf(dxf, 'TEXT')).not.toContain(DXF_FALLBACK_LAYERS.roofs);
  });
});

describe('DXF writer: underlays', () => {
  const u: UnderlayPrint = {
    lines: [{ color: '#ffffff', points: [[0, 0], [1000, 0]] }],
    texts: [
      { text: 'Base', at: [0, 0], height: 250, rotation: 0, color: '#ffffff', anchorX: 'left', anchorY: 'bottom' },
      { text: 'Mid', at: [0, 0], height: 250, rotation: 0, color: '#ff0000', anchorX: 'left', anchorY: 'middle' },
    ],
  };

  it('prints white survey ink dark (colour 7), as the SVG and PDF do', () => {
    const up = underlayPrims(u, 100);
    expect(up.strokes[0].color).not.toBe('#ffffff');
    expect(dxfAci(up.strokes[0].color)).toBe(7);
    expect(dxfAci(up.texts[0].color)).toBe(7);
    expect(up.texts[1].color).toBe('#ff0000');
  });

  it('writes a baseline text without group 73; a middle text keeps it', () => {
    const up = underlayPrims(u, 100);
    expect(up.texts[0].valign).toBeUndefined();
    expect(up.texts[1].valign).toBe('middle');
    const dxf = writeDxf({ space: 'model', strokes: [], fills: [], texts: [up.texts[0]] });
    const p = pairs(dxf);
    const ent = p.findIndex(([c, v]) => c === 0 && v === 'TEXT');
    const body = p.slice(ent + 1, p.findIndex(([c], i) => i > ent && c === 0));
    expect(body.some(([c]) => c === 73)).toBe(false);
  });
});

describe('DXF writer: arcs and dashes', () => {
  it('keeps a model arc as a polyline bulge (tan of a quarter of the sweep)', () => {
    const m = emptyModel();
    const sweep = Math.PI / 2;
    const pid = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000]], 'arc', undefined, [sweep, 0, 0]);
    m.extrusions.x = { id: 'x', name: 'X', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 1000 };
    const v = { id: 'v', name: 'P', kind: 'plan' as const, levelId: 'level-0', scale: 50 };
    const raw = new DxfParser().parseSync(viewToDxf(m, v))!;
    const bulges = raw.entities.flatMap((e) => ((e as unknown as { vertices?: { bulge?: number }[] }).vertices ?? []).map((p) => p.bulge ?? 0));
    expect(bulges.some((b) => Math.abs(Math.abs(b) - Math.tan(sweep / 4)) < 1e-6)).toBe(true);
  });

  it('defines one linetype per dash pattern, in drawing units', () => {
    const dxf = writeDxf({
      space: 'model',
      strokes: [
        { layer: 'A', color: '#000000', weight: 0.25, dash: [200, 100], lineTypeName: 'Dashed', pts: [[0, 0], [1000, 0]] },
        { layer: 'A', color: '#000000', weight: 0.25, dash: [200, 100], lineTypeName: 'Dashed', pts: [[0, 10], [1000, 10]] },
        { layer: 'B', color: '#ff0000', weight: 0.13, dash: null, pts: [[0, 20], [1000, 20]] },
      ],
      fills: [],
      texts: [],
    });
    const raw = new DxfParser().parseSync(dxf)!;
    const lt = (raw.tables as unknown as { lineType: { lineTypes: Record<string, { pattern?: number[]; patternLength?: number }> } }).lineType.lineTypes;
    expect(Object.keys(lt)).toEqual(expect.arrayContaining(['Continuous', 'Dashed']));
    expect(lt.Dashed.pattern).toEqual([200, -100]);
    expect(lt.Dashed.patternLength).toBe(300);
    const ents = raw.entities as unknown as { lineType?: string; colorIndex: number; lineweight: number }[];
    expect(ents.filter((e) => e.lineType === 'Dashed')).toHaveLength(2);
    expect(ents[2].colorIndex).toBe(1);
    expect(ents[2].lineweight).toBe(13);
  });
});

describe('DXF writer: sheet in paper space (paper mm)', () => {
  const { m, sheetId, viewId } = fixture();
  const dxf = sheetToDxf(m, sheetId);
  const read = prepareDxf(dxf);
  const raw = new DxfParser().parseSync(dxf)!;
  const rect = m.sheets[sheetId].viewports.vp1.sheetRect;

  it('puts every entity in paper space', () => {
    expect(raw.entities.length).toBeGreaterThan(0);
    for (const e of raw.entities) expect((e as unknown as { inPaperSpace?: boolean }).inPaperSpace).toBe(true);
    expect(headerVar(dxf, '$TILEMODE')).toBe('0');
  });

  it('places the plan at its scale through the sheet placement', () => {
    const origin = planPlacementOrigin(m, m.views[viewId])!;
    const corner = placeModelPointOnPaper([5000, 3000], origin, 100, rect);
    const pts = read.polylines.filter((_, i) => read.polylineMeta[i].layer === 'A-Slab').flat();
    expect(pts.some(([x, y]) => Math.abs(x - corner[0]) < 1e-6 && Math.abs(y - corner[1]) < 1e-6)).toBe(true);
  });

  it('draws the page border, the drawing frame and its title line', () => {
    const note = read.textLabels.find((t) => t.text.startsWith('Area 12'))!;
    // Paper space: the 3 mm print height as a cap height in paper mm.
    expect(note.height).toBeCloseTo(3 * CAP, 6);
    const frames = read.polylines.filter((_, i) => read.polylineMeta[i].layer === DXF_FALLBACK_LAYERS.frame);
    expect(frames.length).toBe(2);
    // The plan drawing's scale bar (G20), on its own layer.
    expect(read.polylineMeta.some((p) => p.layer === DXF_FALLBACK_LAYERS.marks)).toBe(true);
    const title = drawingTitleLine(m, m.sheets[sheetId], m.sheets[sheetId].viewports.vp1, undefined, ' - ', 'A1')!;
    expect(read.textLabels.map((t) => t.text)).toContain(dxfEncodeText(title));
    expect(read.textLabels.some((t) => t.text === 'Test House')).toBe(true);
  });

  it('clips drawing content to its frame', () => {
    const small = fixture();
    small.m.sheets[small.sheetId].viewports.vp1.sheetRect = { x: 20, y: 60, w: 20, h: 15 };
    const r = small.m.sheets[small.sheetId].viewports.vp1.sheetRect;
    const out = prepareDxf(sheetToDxf(small.m, small.sheetId));
    const content = out.polylines.filter((_, i) => !([DXF_FALLBACK_LAYERS.frame, DXF_FALLBACK_LAYERS.title, DXF_FALLBACK_LAYERS.marks] as string[]).includes(out.polylineMeta[i].layer));
    expect(content.length).toBeGreaterThan(0);
    for (const [x, y] of content.flat()) {
      expect(x).toBeGreaterThanOrEqual(r.x - 1e-6);
      expect(x).toBeLessThanOrEqual(r.x + r.w + 1e-6);
      expect(y).toBeGreaterThanOrEqual(r.y - 1e-6);
      expect(y).toBeLessThanOrEqual(r.y + r.h + 1e-6);
    }
  });

  it('returns an empty string for a missing sheet', () => {
    expect(sheetToDxf(m, 'nope')).toBe('');
  });
});

describe('DXF encoding helpers', () => {
  it('escapes non-ASCII as \\U+XXXX and drops control characters', () => {
    expect(dxfEncodeText('Ø 12°\tC')).toBe('\\U+00D8 12\\U+00B0C');
    expect(dxfEncodeText('100%%')).toBe('100%%%%%%');
  });

  it('maps pen colours to the nearest ACI, dark inks to 7', () => {
    expect(dxfAci('#000000')).toBe(7);
    expect(dxfAci('#1e293b')).toBe(7);
    expect(dxfAci('#ff0000')).toBe(1);
    expect(dxfAci('#0000ff')).toBe(5);
    expect(dxfAci('#808080')).toBe(8);
  });

  it('builds the standard ACI palette (checked against dxf-parser’s table)', () => {
    for (let i = 1; i <= 255; i++) {
      const n = (ACI as number[])[i];
      const want = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
      const got = aciRgb(i);
      for (let k = 0; k < 3; k++) expect(Math.abs(got[k] - want[k])).toBeLessThanOrEqual(1);
    }
  });

  it('snaps weights to DXF lineweights and cleans symbol names', () => {
    expect(dxfLineweight(0.25)).toBe(25);
    expect(dxfLineweight(0.13)).toBe(13);
    expect(dxfLineweight(0.7)).toBe(70);
    expect(dxfLineweight(0.45)).toBe(40);
    expect(dxfSymbolName('A/B: walls?')).toBe('A_B_ walls_');
    expect(dxfFileName('A-101', 'Plans')).toBe('A-101 Plans.dxf');
  });

  it('writes white and near-white inks as colour 7', () => {
    expect(dxfAci('#ffffff')).toBe(7);
    expect(dxfAci('#f5f5f5')).toBe(7);
    expect(dxfAci('#ffff00')).toBe(2);
  });

  it('escapes non-ASCII layer and linetype names as \\U+XXXX (the file is ANSI_1252)', () => {
    expect(dxfSymbolName('Wände')).toBe('W\\U+00E4nde');
    expect(dxfSymbolName('a\tb\u0001c')).toBe('a b c');
    const dxf = writeDxf({
      space: 'model',
      strokes: [{ layer: 'Wände', color: '#000000', weight: 0.25, dash: [2, 1], lineTypeName: 'Strich²', pts: [[0, 0], [1, 1]] }],
      fills: [],
      texts: [],
    });
    expect(dxf).not.toMatch(/[^\x00-\x7f]/);
    const p = pairs(dxf);
    const layerTable = p.findIndex(([c, v]) => c === 2 && v === 'LAYER');
    expect(p.slice(layerTable).some(([c, v]) => c === 2 && v === 'W\\U+00E4nde')).toBe(true);
    const ent = p.findIndex(([c, v]) => c === 0 && v === 'LWPOLYLINE');
    expect(p.slice(ent).find(([c]) => c === 8)?.[1]).toBe('W\\U+00E4nde');
    expect(p.slice(ent).find(([c]) => c === 6)?.[1]).toBe('Strich\\U+00B2');
  });

  it('writes a drawing with more entities than one call can take as arguments', () => {
    // 20000 lines: their group-code pairs number far beyond the engine's
    // spread-argument limit, which once threw "Maximum call stack size exceeded".
    const strokes = Array.from({ length: 20000 }, (_, i) => ({ layer: 'A', color: '#000000', weight: 0.25, dash: null, pts: [[i, 0], [i, 1]] as [number, number][] }));
    const dxf = writeDxf({ space: 'model', strokes, fills: [], texts: [] });
    expect(dxf.split('\n').filter((l) => l === 'LWPOLYLINE')).toHaveLength(20000);
  });

  it('chains touching segments and clips polylines to a ring', () => {
    const chains = chainSegments([[[0, 0], [1, 0]], [[1, 0], [1, 1]], [[1, 1], [0, 1]], [[0, 1], [0, 0]], [[5, 5], [6, 6]]]);
    expect(chains).toHaveLength(2);
    expect(chains[0].closed).toBe(true);
    expect(chains[0].pts).toHaveLength(4);
    const box = [[[0, 0], [10, 0], [10, 10], [0, 10]]] as [number, number][][];
    const inside = clipPolyline([[1, 1], [9, 9]], false, box);
    expect(inside.whole).toBe(true);
    const cut = clipPolyline([[-5, 5], [15, 5]], false, box);
    expect(cut.whole).toBe(false);
    expect(cut.pieces).toEqual([[[0, 5], [10, 5]]]);
    expect(clipPolyline([[20, 20], [30, 30]], false, box).pieces).toHaveLength(0);
  });
});
