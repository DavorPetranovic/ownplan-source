/**
 * P8-T1/T3 — vector export: SVG pen-bucket grouping + stroke widths, scale
 * fidelity (5000mm = 50mm @ 1:100), and a structurally-valid multi-page PDF.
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

/** A model with one solid, one plan view at 1:100, and one A1 sheet/viewport. */
const sheetModel = (): { m: SceneModel; sheetId: Id; viewId: Id; edges: Id[] } => {
  const m = emptyModel();
  // A 5000×3000 rectangle on level-0.
  const pid = createPolygonProfile(m, [[0, 0], [5000, 0], [5000, 3000], [0, 3000]], 'P');
  const exId = makeId('extrusion');
  m.extrusions[exId] = { id: exId, name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000 };
  const edges = m.profiles[pid].edgeIds;
  // Give two edges different pens → two buckets.
  m.edges[edges[0]].penId = 'pen-heavy';
  m.edges[edges[1]].penId = 'pen-fine';

  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = {
    id: sheetId,
    name: 'A-101',
    size: 'A1',
    viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 500, h: 350 } } },
    titleBlock: { project: 'Test House', drawingNo: 'A-101' },
  };
  return { m, sheetId, viewId, edges };
};

describe('3D views on sheets without precomputed edges (G22)', () => {
  // A core-only caller (no HLR engine) prints an empty frame: never the old
  // placeholder caption, and never the plan the branches below would draw.
  const with3d = () => {
    const s = sheetModel();
    s.m.views[s.viewId] = { id: s.viewId, name: '3D', kind: '3d', scale: 100 };
    return s;
  };
  it('SVG: no caption, no plan linework', () => {
    const { m, sheetId } = with3d();
    const svg = sheetToSvg(m, sheetId);
    expect(svg).not.toContain('not printable');
    expect(svg).not.toMatch(/<g stroke=/);
  });
  it('PDF: no caption, no plan linework', () => {
    const { m, sheetId } = with3d();
    const text = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    expect(text).not.toContain('not printable');
    expect(text).not.toMatch(/\d m [\d.]+ [\d.]+ l\b/);
  });
});

describe('SVG sheet emitter (P8-T1)', () => {
  it('groups edges into one <g> per pen bucket with the pen weight as stroke-width', () => {
    const { m, sheetId } = sheetModel();
    const svg = sheetToSvg(m, sheetId);
    expect(svg.startsWith('<svg')).toBe(true);
    // pen-heavy (0.5mm) + pen-fine (0.13mm) + the two ByLayer edges (medium 0.25) → 3 buckets.
    expect(svg).toContain('stroke-width="0.5"');
    expect(svg).toContain('stroke-width="0.13"');
    expect(svg).toContain('stroke-width="0.25"');
    const groups = svg.match(/<g stroke=/g) ?? [];
    expect(groups.length).toBe(3);
  });

  it('viewBox + page are in paper-mm (A1 = 841×594)', () => {
    const { m, sheetId } = sheetModel();
    const svg = sheetToSvg(m, sheetId);
    expect(svg).toContain('viewBox="0 0 841 594"');
    expect(svg).toContain('Test House');
  });

  it('scale fidelity: a 5000mm edge spans 50mm on paper at 1:100 (P8-T3)', () => {
    const { m, sheetId } = sheetModel();
    const svg = sheetToSvg(m, sheetId);
    // The viewport origin is the model min (0,0) placed at (20,60); the bottom
    // edge runs 0→5000mm = 0→50mm paper, i.e. x 20.000 → 70.000.
    expect(svg).toContain('M20.000');
    expect(svg).toContain('70.000');
  });
});

describe('walls in vector export', () => {
  it('SVG: emits each wall outline at its resolved pen weight in paper-mm', () => {
    const { m, sheetId } = sheetModel();
    // A wall on level-0 with a distinct pen (Extra Heavy = 0.7mm) so it's not
    // confused with an edge bucket.
    const wId = createWall(m, [[0, 0], [5000, 0]], 'W', { thickness: 200 });
    m.walls[wId].penId = 'pen-extra';
    const svg = sheetToSvg(m, sheetId);
    // Pen weight is a paper-mm constant — it prints 0.7mm regardless of scale.
    expect(svg).toContain('stroke-width="0.7"');
    // 3 edge buckets + 1 wall path group.
    const groups = svg.match(/<g stroke=/g) ?? [];
    expect(groups.length).toBe(4);
  });

  it('PDF: strokes the wall at its pen weight (points) in the content stream', () => {
    const { m, sheetId } = sheetModel();
    const wId = createWall(m, [[0, 0], [5000, 0]], 'W', { thickness: 200 });
    m.walls[wId].penId = 'pen-extra';
    const bytes = sheetsToPdf(m, [sheetId]);
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text).toContain(`${(0.7 * MM2PT).toFixed(3)} w`);
  });
});

describe('openings in vector export (v66 stage 4a — L10)', () => {
  const wallWith = (openings: boolean) => {
    const { m, sheetId } = sheetModel();
    const wId = createWall(m, [[0, 0], [5000, 0]], 'W', { thickness: 200 });
    m.walls[wId].penId = 'pen-extra';
    if (openings) {
      createOpening(m, { wallId: wId, segIndex: 0, distance: 1_000, width: 920, kind: 'door' });
      createOpening(m, { wallId: wId, segIndex: 0, distance: 3_000, width: 1_200, kind: 'window' });
    }
    return { m, sheetId, wId };
  };

  it('SVG: opening spans cut the band strokes and symbology groups appear', () => {
    const plain = sheetToSvg(wallWith(false).m, wallWith(false).sheetId);
    const withOpenings = (() => {
      const { m, sheetId } = wallWith(true);
      return sheetToSvg(m, sheetId);
    })();

    // Door swing arc: a dashed hairline group only present with openings.
    expect(withOpenings).toContain('stroke-dasharray="2.2 1.4"');
    expect(plain).not.toContain('stroke-dasharray="2.2 1.4"');
    // Thin symbology group (glazing/faces/leaf) at the hairline weight.
    expect(withOpenings).toContain('stroke-width="0.18"');
    expect(plain).not.toContain('stroke-width="0.18"');

    // The wall-pen group gains segments: spans subtracted + jambs added.
    const wallGroup = (svg: string): string =>
      svg.split('<g stroke=').find((g) => g.startsWith('"#') && g.includes('stroke-width="0.7"')) ?? '';
    const segCount = (g: string): number => (g.match(/M/g) ?? []).length;
    expect(segCount(wallGroup(withOpenings))).toBeGreaterThan(segCount(wallGroup(plain)));
  });

  it('PDF: swing dash pattern + hairline width reach the content stream and reset', () => {
    const { m, sheetId } = wallWith(true);
    const text = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    expect(text).toContain(`[${(2.2 * MM2PT).toFixed(2)} ${(1.4 * MM2PT).toFixed(2)}] 0 d`);
    expect(text).toContain(`${(0.18 * MM2PT).toFixed(3)} w`);
    expect(text).toContain('[] 0 d'); // dash reset — never leaks into later strokes
  });
});

describe('terrain in vector export', () => {
  /** Drop a square site terrain (distinct Extra-Heavy pen) onto the model. */
  const addTerrain = (m: SceneModel): void => {
    m.terrains['t1'] = {
      id: 't1',
      name: 'Site',
      boundary: [[0, 0, 0], [6000, 0, 0], [6000, 4000, 0], [0, 4000, 0]],
      points: {},
      contours: {},
      regions: {},
      penId: 'pen-extra',
      levelId: 'level-0',
    };
  };

  it('SVG: emits the terrain boundary at its resolved pen weight in paper-mm', () => {
    const { m, sheetId } = sheetModel();
    addTerrain(m);
    const svg = sheetToSvg(m, sheetId);
    expect(svg).toContain('stroke-width="0.7"');
    // 3 edge buckets + 1 terrain boundary loop.
    const groups = svg.match(/<g stroke=/g) ?? [];
    expect(groups.length).toBe(4);
  });

  it('PDF: strokes the terrain boundary at its pen weight (points)', () => {
    const { m, sheetId } = sheetModel();
    addTerrain(m);
    const bytes = sheetsToPdf(m, [sheetId]);
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text).toContain(`${(0.7 * MM2PT).toFixed(3)} w`);
  });
});

describe('PDF emitter (P8-T2)', () => {
  it('emits a structurally-valid multi-page vector PDF', () => {
    const { m, sheetId } = sheetModel();
    // Two sheets → 2 pages.
    const second = makeId('sheet');
    m.sheets[second] = { ...m.sheets[sheetId], id: second, name: 'A-102', viewports: {} };
    const bytes = sheetsToPdf(m, [sheetId, second]);
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('/Count 2');
    expect(text).toContain('startxref');
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    // Vector stroke ops present (not a raster image).
    expect(text).toContain(' m ');
    expect(text).toContain(' l');
    expect(text).toContain(' S');
  });
});
