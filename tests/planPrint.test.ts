/**
 * G13 plan print parity: a printed plan carries what the canvas draws beyond
 * edges, walls, stairs and annotations. Each primitive comes from core
 * (export/planPrint.ts) and both emitters draw it, so every check runs on the
 * SVG and on the PDF of the same small model.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  createFilledRegion,
  createGroup,
  makeId,
  sheetToSvg,
  sheetsToPdf,
  applyTransform,
  planPrintEdges,
  planUnderlayPrint,
  planCutSolidRoles,
  planPlacementOrigin,
  OVERHEAD_PRINT_DASH,
  PROJECTION_PRINT_WEIGHT,
  planProjectionJobs,
  projectionJobMeshes,
  materialHatches,
  blendHexColors,
  HATCH_PRINT_WEIGHT,
  PLAN_CUT_POCHE,
  PLAN_CUT_LINE,
  PROJECTION_INK,
  type SceneModel,
  type Id,
  type SheetRenderOptions,
} from '../src/core/index';

const MM2PT = 72 / 25.4;
const SQUARE = (x: number, y: number, s = 1000): [number, number][] => [
  [x, y],
  [x + s, y],
  [x + s, y + s],
  [x, y + s],
];

/** One solid, with an optional fill, returning its id. */
const addSolid = (m: SceneModel, ring: [number, number][], extra: Partial<SceneModel['extrusions'][Id]> = {}): Id => {
  const pid = createPolygonProfile(m, ring, 'P');
  const exId = makeId('extrusion');
  m.extrusions[exId] = { id: exId, name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000, ...extra };
  return exId;
};

/** A plan view at 1:100 on level-0 and an A1 sheet showing it. */
const withSheet = (m: SceneModel): { sheetId: Id; viewId: Id } => {
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = {
    id: sheetId,
    name: 'A-101',
    size: 'A1',
    viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 700, h: 500 } } },
    titleBlock: { project: 'Test', drawingNo: 'A-101' },
  };
  return { sheetId, viewId };
};

const svgOf = (m: SceneModel, sheetId: Id, opts: SheetRenderOptions = {}) => sheetToSvg(m, sheetId, undefined, undefined, opts);
const pdfOf = (m: SceneModel, sheetId: Id, opts: SheetRenderOptions = {}) =>
  new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId], undefined, undefined, opts));
const rgb = (hex: string, op: 'rg' | 'RG'): string => {
  const n = parseInt(hex.slice(1), 16);
  return `${(((n >> 16) & 255) / 255).toFixed(3)} ${(((n >> 8) & 255) / 255).toFixed(3)} ${((n & 255) / 255).toFixed(3)} ${op}`;
};
const pdfWeight = (mm: number) => `${(mm * MM2PT).toFixed(3)} w`;

describe('fills and filled regions print (G13 1)', () => {
  const model = () => {
    const m = emptyModel();
    m.fills['f-red'] = { id: 'f-red', name: 'Red', pattern: 'solid', color: '#ff0000', opacity: 1 };
    m.fills['f-hatch'] = { id: 'f-hatch', name: 'Hatch', pattern: 'hatch45', color: '#0000ff', opacity: 1, spacing: 100 };
    addSolid(m, SQUARE(0, 0), { fillId: 'f-red' });
    createFilledRegion(m, SQUARE(3000, 0), 'FR', { fillId: 'f-hatch' });
    return { m, ...withSheet(m) };
  };

  it('a solid fill prints as an even-odd filled area in both emitters', () => {
    const { m, sheetId } = model();
    expect(svgOf(m, sheetId)).toMatch(/<path d="M[^"]+Z" fill="#ff0000" fill-rule="evenodd" stroke="none"\/>/);
    const pdf = pdfOf(m, sheetId);
    expect(pdf).toContain(rgb('#ff0000', 'rg'));
    expect(pdf).toMatch(/1\.000 0\.000 0\.000 rg\n[\d.]+ [\d.]+ m\n(?:[\d.]+ [\d.]+ l\n)+h\nf\*/);
  });

  it("a filled region's hatch prints as thin lines in the fill colour", () => {
    const { m, sheetId } = model();
    expect(svgOf(m, sheetId)).toContain(`<g stroke="#0000ff" stroke-width="${HATCH_PRINT_WEIGHT}" fill="none">`);
    const pdf = pdfOf(m, sheetId);
    expect(pdf).toContain(`${rgb('#0000ff', 'RG')}\n${pdfWeight(HATCH_PRINT_WEIGHT)}`);
  });

  it('a translucent fill prints pre-blended on white, the same colour in SVG and PDF', () => {
    const { m, sheetId } = model();
    m.fills['f-red'].opacity = 0.5;
    const blended = blendHexColors('#ffffff', '#ff0000', 0.5);
    expect(svgOf(m, sheetId)).toContain(`fill="${blended}"`);
    expect(pdfOf(m, sheetId)).toContain(rgb(blended, 'rg'));
  });
});

describe('material hatches print (G13 2)', () => {
  it("a solid's material hatch prints in both emitters", () => {
    const m = emptyModel();
    m.materials['mat-brick'] = { id: 'mat-brick', name: 'Brick', color: '#884422', roughness: 0.8, metalness: 0, hatchId: 'brick' };
    addSolid(m, SQUARE(0, 0, 2000), { materialId: 'mat-brick' });
    const { sheetId, viewId } = withSheet(m);
    expect(materialHatches(m, 'level-0', null).length).toBe(1);
    const ink = blendHexColors('#ffffff', '#884422', 0.7);
    expect(svgOf(m, sheetId)).toContain(`<g stroke="${ink}" stroke-width="${HATCH_PRINT_WEIGHT}" fill="none">`);
    expect(pdfOf(m, sheetId)).toContain(`${rgb(ink, 'RG')}\n${pdfWeight(HATCH_PRINT_WEIGHT)}`);
    // The plan cut drops the material hatch, as on the canvas.
    const under = planUnderlayPrint(m, m.views[viewId], 'level-0', null, 100, { planCut: true });
    expect(under.strokes.some((s) => s.color === ink)).toBe(false);
  });
});

describe('group instances print through their transform (G13 3)', () => {
  const model = () => {
    const m = emptyModel();
    const ex = addSolid(m, SQUARE(0, 0));
    const gid = createGroup(m, [ex], 'G');
    m.groups[gid].transform = { position: [5000, 2000], rotation: Math.PI / 2 };
    // A second instance of the same definition.
    m.groups['g2'] = { ...m.groups[gid], id: 'g2', transform: { position: [9000, 0], rotation: 0 } };
    return { m, gid, ex, ...withSheet(m) };
  };

  it('each instance prints its members at the transformed position', () => {
    const { m, gid, ex, viewId } = model();
    const edges = planPrintEdges(m, m.views[viewId], 'level-0', null);
    // Four edges of the square, once per instance.
    expect(edges).toHaveLength(8);
    const local = m.edges[m.profiles[m.extrusions[ex].outerProfileId].edgeIds[0]];
    const starts = edges.map((e) => e.edge.start.map((v) => Math.round(v)).join(','));
    for (const t of [m.groups[gid].transform, m.groups['g2'].transform]) {
      const w = applyTransform(t, local.start);
      expect(starts).toContain(w.map((v) => Math.round(v)).join(','));
    }
    // The stored (local) geometry is untouched.
    expect(m.edges[local.id].start).toEqual(local.start);
  });

  it('SVG and PDF draw both instances (8 segments)', () => {
    const { m, sheetId } = model();
    const svg = svgOf(m, sheetId);
    const path = svg.match(/<g stroke="[^"]+" stroke-width="0.25" fill="none"><path d="([^"]+)"/);
    expect(path).not.toBeNull();
    expect((path![1].match(/M/g) ?? []).length).toBe(8);
    const pdf = pdfOf(m, sheetId);
    const run = pdf.split(pdfWeight(0.25))[1].split('\nS\n')[0];
    expect((run.match(/ m /g) ?? []).length).toBe(8);
  });

  it("a member's material hatch prints in each instance's frame", () => {
    const { m, ex, viewId } = model();
    m.materials['mat-brick'] = { id: 'mat-brick', name: 'Brick', color: '#884422', roughness: 0.8, metalness: 0, hatchId: 'brick' };
    m.extrusions[ex].materialId = 'mat-brick';
    // Not hatched at top level: it hatches in its group frame instead.
    expect(materialHatches(m, 'level-0', null)).toHaveLength(0);
    const under = planUnderlayPrint(m, m.views[viewId], 'level-0', null, 100);
    const hatches = under.strokes.filter((s) => s.color === blendHexColors('#ffffff', '#884422', 0.7));
    expect(hatches).toHaveLength(2);
    // The second instance sits at x 9000 with no rotation: its hatch lies in [9000, 10000].
    for (const [a, b] of hatches[1].segments) for (const p of [a, b]) expect(p[0]).toBeGreaterThanOrEqual(8999);
  });

  it("a group's fill prints in its frame, once per instance", () => {
    const { m, sheetId, ex } = model();
    m.fills['f-red'] = { id: 'f-red', name: 'Red', pattern: 'solid', color: '#ff0000', opacity: 1 };
    m.extrusions[ex].fillId = 'f-red';
    expect((svgOf(m, sheetId).match(/fill="#ff0000"/g) ?? []).length).toBe(2);
    expect((pdfOf(m, sheetId).match(/1\.000 0\.000 0\.000 rg/g) ?? []).length).toBe(2);
  });
});

describe('plan cut prints its poché when asked (G13 1)', () => {
  const model = () => {
    const m = emptyModel();
    addSolid(m, SQUARE(0, 0, 2000));
    return { m, ...withSheet(m) };
  };

  it('cut poché and the heavy cut line print in both emitters', () => {
    const { m, sheetId } = model();
    const svg = svgOf(m, sheetId, { planCut: true });
    expect(svg).toContain(`fill="${PLAN_CUT_POCHE}" fill-rule="evenodd"`);
    expect(svg).toContain(`<g stroke="${PLAN_CUT_LINE}" stroke-width="0.35" fill="none">`);
    const pdf = pdfOf(m, sheetId, { planCut: true });
    expect(pdf).toContain(rgb(PLAN_CUT_POCHE, 'rg'));
    expect(pdf).toContain(`${rgb(PLAN_CUT_LINE, 'RG')}\n${pdfWeight(0.35)}`);
  });

  it('without the switch, nothing of the cut prints', () => {
    const { m, sheetId } = model();
    expect(svgOf(m, sheetId)).not.toContain(PLAN_CUT_POCHE);
    expect(pdfOf(m, sheetId)).not.toContain(rgb(PLAN_CUT_POCHE, 'rg'));
  });

  it('a solid wholly above the cut has no poché', () => {
    const { m, viewId } = model();
    for (const ex of Object.values(m.extrusions)) ex.baseOffset = 2500;
    expect(planUnderlayPrint(m, m.views[viewId], 'level-0', null, 100, { planCut: true }).fills).toHaveLength(0);
  });
});

describe('hidden-line projections print from the supplied segments (G13 4)', () => {
  const model = () => {
    const m = emptyModel();
    const ex = addSolid(m, SQUARE(0, 0, 2000), {
      tilt: { pivot: [0, 0], pivotZ: 0, axisDir: [1, 0], angle: 0.2 },
    });
    return { m, ex, ...withSheet(m) };
  };

  it('a tilted extrusion is a projection job', () => {
    const { m, ex } = model();
    const jobs = planProjectionJobs(m, { levelId: 'level-0', reno: null, hidden: {} });
    expect(jobs.top.map((j) => j.id)).toEqual([ex]);
    expect(projectionJobMeshes(jobs).get(ex)?.length).toBe(1);
  });

  it('the segments print as thin projection lines in both emitters', () => {
    const { m, ex, sheetId } = model();
    const planProjections = { [ex]: Float32Array.from([0, 0, 2000, 0, 2000, 0, 2000, 1500]) };
    const svg = svgOf(m, sheetId, { planProjections });
    const g = svg.match(new RegExp(`<g stroke="${PROJECTION_INK}" stroke-width="0.18" fill="none"><path d="([^"]+)"`));
    expect(g).not.toBeNull();
    expect((g![1].match(/M/g) ?? []).length).toBe(2);
    const pdf = pdfOf(m, sheetId, { planProjections });
    expect(pdf).toContain(`${rgb(PROJECTION_INK, 'RG')}\n${pdfWeight(0.18)}`);
    // No segments supplied: nothing prints.
    expect(svgOf(m, sheetId)).not.toContain(`stroke="${PROJECTION_INK}" stroke-width="0.18"`);
  });
});

describe('terrain contours and spot levels stay off the print (review)', () => {
  it('the canvas shows them only inside an entered terrain, so a plan prints neither', () => {
    const m = emptyModel();
    m.terrains['t'] = {
      id: 't',
      name: 'Site',
      boundary: [[0, 0, 0], [20000, 0, 0], [20000, 10000, 0], [0, 10000, 0]],
      points: { s1: { id: 's1', position: [5000, 5000, 23010] } },
      contours: { c1: { id: 'c1', points: [[1000, 1000, 22500], [8000, 2000, 22500], [15000, 1500, 22500]] } },
      regions: {},
    };
    const { sheetId } = withSheet(m);
    const svg = svgOf(m, sheetId);
    for (const label of ['23.01', '22.50', '23010', '22500']) expect(svg).not.toContain(`>${label}</text>`);
    const pdf = pdfOf(m, sheetId);
    for (const label of ['23.01', '22.50', '23010', '22500']) expect(pdf).not.toContain(`(${label}) Tj`);
  });
});

/** Paper x of every `M x y` / `L x y` point in the SVG edge paths at `weight`. */
const edgePaperXs = (svg: string, weight: number): number[] => {
  const xs: number[] = [];
  const re = new RegExp(`<g stroke="[^"]+" stroke-width="${weight}" fill="none"><path d="([^"]+)"`, 'g');
  for (const g of svg.matchAll(re)) for (const p of g[1].matchAll(/[ML]([-\d.]+) /g)) xs.push(Number(p[1]));
  return xs;
};

describe('a group placed away from its definition prints inside its frame (review 1)', () => {
  const model = (position: [number, number]) => {
    const m = emptyModel();
    const ex = addSolid(m, SQUARE(0, 0));
    const gid = createGroup(m, [ex], 'G');
    m.groups[gid].transform = { position, rotation: 0 };
    const ids = withSheet(m);
    m.sheets[ids.sheetId].viewports.vp1.sheetRect = { x: 20, y: 60, w: 100, h: 100 };
    return { m, gid, ex, ...ids };
  };

  it('the placement origin follows the placed group', () => {
    const { m, viewId, ex } = model([50000, 50000]);
    const local = m.edges[m.profiles[m.extrusions[ex].outerProfileId].edgeIds[0]].start;
    const o = planPlacementOrigin(m, m.views[viewId])!;
    expect(o[0]).toBeCloseTo(50000 + Math.min(0, local[0]), 3);
    expect(o[1]).toBeCloseTo(50000 + Math.min(0, local[1]), 3);
  });

  it('SVG prints the group inside the frame (paper x 20..120)', () => {
    const { m, sheetId } = model([50000, 50000]);
    const xs = edgePaperXs(svgOf(m, sheetId), 0.25);
    expect(xs.length).toBeGreaterThan(0);
    for (const x of xs) {
      expect(x).toBeGreaterThanOrEqual(20 - 1e-6);
      expect(x).toBeLessThanOrEqual(120 + 1e-6);
    }
  });

  it('a group at the identity keeps the plain origin, so existing sheets stay still', () => {
    const { m, viewId } = model([0, 0]);
    const o = planPlacementOrigin(m, m.views[viewId])!;
    const edges = Object.values(m.edges);
    expect(o[0]).toBe(Math.min(...edges.flatMap((e) => [e.start[0], e.end[0]])));
    expect(o[1]).toBe(Math.min(...edges.flatMap((e) => [e.start[1], e.end[1]])));
  });
});

describe('plan cut print order and outlines (review 2, 3)', () => {
  /** A solid crossing the cut, one above it, one below it, on a filled terrain. */
  const model = () => {
    const m = emptyModel();
    m.fills['f-grass'] = { id: 'f-grass', name: 'Grass', pattern: 'solid', color: '#00aa00', opacity: 1 };
    m.terrains['t'] = {
      id: 't',
      name: 'Site',
      boundary: [[-5000, -5000, 0], [20000, -5000, 0], [20000, 10000, 0], [-5000, 10000, 0]],
      points: {},
      contours: {},
      regions: {},
      fillId: 'f-grass',
    };
    const crossing = addSolid(m, SQUARE(0, 0, 2000), { height: 2000 });
    const above = addSolid(m, SQUARE(5000, 0), { baseOffset: 2500, height: 300 });
    const below = addSolid(m, SQUARE(9000, 0), { height: 400 });
    return { m, crossing, above, below, ...withSheet(m) };
  };

  it('the poché prints after an opaque terrain fill in SVG and PDF', () => {
    const { m, sheetId } = model();
    const svg = svgOf(m, sheetId, { planCut: true });
    const grass = svg.indexOf('fill="#00aa00"');
    const poche = svg.indexOf(`fill="${PLAN_CUT_POCHE}"`);
    expect(grass).toBeGreaterThan(-1);
    expect(poche).toBeGreaterThan(grass);
    const pdf = pdfOf(m, sheetId, { planCut: true });
    const pGrass = pdf.indexOf(rgb('#00aa00', 'rg'));
    const pPoche = pdf.indexOf(rgb(PLAN_CUT_POCHE, 'rg'));
    expect(pGrass).toBeGreaterThan(-1);
    expect(pPoche).toBeGreaterThan(pGrass);
  });

  it('classifies each solid against the cut', () => {
    const { m, viewId, crossing, above, below } = model();
    const roles = planCutSolidRoles(m, m.views[viewId], 'level-0');
    expect(roles.get(crossing)).toBe('cut');
    expect(roles.get(above)).toBe('above');
    expect(roles.has(below)).toBe(false);
  });

  it('under the plan cut only the solid below the cut keeps its outline', () => {
    const { m, viewId, below } = model();
    const view = m.views[viewId];
    expect(planPrintEdges(m, view, 'level-0', null)).toHaveLength(12);
    const cutEdges = planPrintEdges(m, view, 'level-0', null, { planCut: true });
    const belowEdges = new Set(m.profiles[m.extrusions[below].outerProfileId].edgeIds);
    expect(cutEdges).toHaveLength(4);
    for (const e of cutEdges) expect(belowEdges.has(e.edge.id)).toBe(true);
  });

  it('a solid above the cut prints its outline dashed, as overhead, in SVG and PDF', () => {
    const { m, sheetId } = model();
    const svg = svgOf(m, sheetId, { planCut: true });
    const g = svg.match(
      new RegExp(`<g stroke="${PROJECTION_INK}" stroke-width="${PROJECTION_PRINT_WEIGHT}" fill="none" stroke-dasharray="${OVERHEAD_PRINT_DASH.join(' ')}"><path d="([^"]+)"`),
    );
    expect(g).not.toBeNull();
    expect((g![1].match(/M/g) ?? []).length).toBe(4);
    // Two solids (8 outline segments, 16 path points) drop their outline under the cut.
    const pdf = pdfOf(m, sheetId, { planCut: true });
    expect(pdf).toContain(`${rgb(PROJECTION_INK, 'RG')}\n${pdfWeight(PROJECTION_PRINT_WEIGHT)}`);
    // Without the switch nothing dashed prints and every outline does.
    const plain = svgOf(m, sheetId);
    expect(plain).not.toContain(`stroke-dasharray="${OVERHEAD_PRINT_DASH.join(' ')}"`);
    expect(edgePaperXs(plain, 0.25).length - edgePaperXs(svg, 0.25).length).toBe(16);
  });
});
