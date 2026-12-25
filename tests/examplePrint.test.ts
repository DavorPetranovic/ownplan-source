/**
 * Example St print items: small plan and master print gaps found drawing a
 * residential sketch set. Each check runs on the shared print primitive, so the
 * SVG, the PDF and the DXF (exportParity.test.ts) draw the same result.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createWall,
  createOpening,
  openingQuad,
  makeId,
  planUnderlayPrint,
  annotationPrintSet,
  annoShownInView,
  planPlacementOrigin,
  pickCandidatesAt,
  textNoteCandidatesAt,
  entitiesInRect,
  sheetToSvg,
  sheetsToPdf,
  viewDrawingPrims,
  DXF_FALLBACK_LAYERS,
  DEFAULT_STAIR_STYLE_ID,
  createStair,
  resolveStair,
  resolveStairStyle,
  stairPlanSymbol,
  stairStoreyRole,
  stairBreakCutZ,
  pointInPolygon,
  type SceneModel,
  type Id,
} from '../src/core/index';
import { collectFillRegions } from '../src/core/appearance/fillRegions';
import { openingBandCutRings } from '../src/core/wall/openings';
import type { Vec2 } from '../src/core/geometry/vec2';

const planView = (m: SceneModel, extra: Partial<SceneModel['views'][Id]> = {}): Id => {
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100, ...extra };
  return viewId;
};

/** Whether `p` lies inside any of the rings sets (outer minus holes). */
const covered = (regions: { outer: Vec2[]; holes: Vec2[][] }[], p: Vec2): boolean =>
  regions.some((r) => pointInPolygon(p, r.outer) && !r.holes.some((h) => pointInPolygon(p, h)));

describe('A3: wall fill stops at openings', () => {
  const build = () => {
    const m = emptyModel();
    const w = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
    m.walls[w].fillId = 'fill-solid';
    createOpening(m, { wallId: w, segIndex: 0, distance: 2000, width: 900, kind: 'door' });
    return { m, w };
  };

  it('the wall fill region leaves the door span open (canvas and print share it)', () => {
    const { m, w } = build();
    const regions = collectFillRegions(m, 'level-0', null, {}).filter((r) => r.id === w).map((r) => r.region);
    expect(regions.length).toBeGreaterThan(0);
    expect(covered(regions, [1000, 0])).toBe(true);
    expect(covered(regions, [2450, 0])).toBe(false);
    expect(covered(regions, [2450, 90])).toBe(false);
    expect(covered(regions, [4000, 0])).toBe(true);
  });

  it('the fill cut is the opening quad, a millimetre past both band faces', () => {
    const { m, w } = build();
    const o = Object.values(m.openings ?? {})[0];
    const quad = openingQuad(m, o)!;
    const [cut] = openingBandCutRings(m, w);
    const xs = (r: Vec2[]) => r.map((p) => p[0]);
    const ys = (r: Vec2[]) => r.map((p) => p[1]);
    expect(Math.min(...xs(cut))).toBeCloseTo(Math.min(...xs(quad.corners)), 6);
    expect(Math.max(...xs(cut))).toBeCloseTo(Math.max(...xs(quad.corners)), 6);
    expect(Math.min(...ys(cut))).toBeCloseTo(Math.min(...ys(quad.corners)) - 1, 6);
    expect(Math.max(...ys(cut))).toBeCloseTo(Math.max(...ys(quad.corners)) + 1, 6);
    expect(cut).toEqual([[2000, -101], [2900, -101], [2900, 101], [2000, 101]]);
  });

  it('the printed plan fill leaves the door span open', () => {
    const { m } = build();
    const view = m.views[planView(m)];
    const fills = planUnderlayPrint(m, view, 'level-0', null, 100).fills;
    const rings = fills.map((f) => ({ outer: f.rings[0], holes: f.rings.slice(1) }));
    expect(covered(rings, [1000, 0])).toBe(true);
    expect(covered(rings, [2450, 0])).toBe(false);
  });
});

describe('A5: plan annotations bound to a view print in that view only', () => {
  const build = () => {
    const m = emptyModel();
    const v1 = planView(m);
    const v2 = planView(m);
    const dim = (id: Id, viewId?: Id) => {
      m.annotations[id] = {
        id,
        kind: 'dimension',
        dimType: 'aligned',
        a: { point: [0, 0] },
        b: { point: [5000, 0] },
        offset: -600,
        ...(viewId ? { viewId } : {}),
      } as SceneModel['annotations'][string];
    };
    dim('bound', v1);
    m.annotations.note = { id: 'note', kind: 'text', position: [0, 2000], text: 'BOUND NOTE', viewId: v1 } as SceneModel['annotations'][string];
    return { m, v1, v2, dim };
  };

  it('a dimension and a note with a viewId print in their view, not in another plan of the storey', () => {
    const { m, v1, v2 } = build();
    const own = annotationPrintSet(m, m.views[v1], 'level-0');
    const other = annotationPrintSet(m, m.views[v2], 'level-0');
    expect(own.lines.length).toBe(5);
    expect(own.texts.map((t) => t.text)).toContain('BOUND NOTE');
    expect(other.lines.length).toBe(0);
    expect(other.texts.map((t) => t.text)).not.toContain('BOUND NOTE');
  });

  it('an annotation without a viewId still prints in every plan', () => {
    const { m, v2, dim } = build();
    dim('free');
    expect(annotationPrintSet(m, m.views[v2], 'level-0').lines.length).toBe(5);
  });

  it('a placed plan keeps its origin: annotations bound to other views still count for the frame fit', () => {
    // Before A5 every annotation counted; dropping the other view's
    // dimension from the bounds moved drawings inside their stored frames.
    const m = emptyModel();
    createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
    const v1 = planView(m);
    const v2 = planView(m);
    m.annotations.d = {
      id: 'd',
      kind: 'dimension',
      dimType: 'aligned',
      a: { point: [-3000, -2000] },
      b: { point: [0, -2000] },
      offset: -600,
      viewId: v2,
    } as SceneModel['annotations'][string];
    const bound = planPlacementOrigin(m, m.views[v1])!;
    delete (m.annotations.d as { viewId?: Id }).viewId;
    const unbound = planPlacementOrigin(m, m.views[v1])!;
    expect(bound[0]).toBeCloseTo(unbound[0], 6);
    expect(bound[1]).toBeCloseTo(unbound[1], 6);
    expect(bound[0]).toBeLessThan(-3000);
  });

  it('pick follows the canvas rule: click, hover and box select skip one bound to another view', () => {
    const { m, v1, v2 } = build();
    const dims = (viewId: Id | null) =>
      pickCandidatesAt(m, [2500, -600], 50, null, null, 'level-0', { viewId }).filter((r) => r.candidate.kind === 'dimension');
    expect(dims(v1).length).toBe(1);
    expect(dims(v2).length).toBe(0);
    expect(dims(null).length).toBe(1);
    const boxes = new Map<Id, readonly [number, number]>([['note', [2000, 400]]]);
    expect(textNoteCandidatesAt(m, [0, 2000], boxes, 'level-0', v1).length).toBe(1);
    expect(textNoteCandidatesAt(m, [0, 2000], boxes, 'level-0', v2).length).toBe(0);
    const boxed = (viewId: Id | null) =>
      entitiesInRect(m, [-1000, -1000], [6000, 3000], 'crossing', null, 'level-0', {}, null, viewId).annotationIds;
    expect(boxed(v1).sort()).toEqual(['bound', 'note']);
    expect(boxed(v2)).toEqual([]);
  });

  it('the canvas rule: shown in its view, and everywhere when no view is open', () => {
    const { m, v1, v2 } = build();
    const a = m.annotations.bound;
    expect(annoShownInView(a, v1)).toBe(true);
    expect(annoShownInView(a, v2)).toBe(false);
    expect(annoShownInView(a, null)).toBe(true);
  });
});

describe('A20: terrain outlines follow the view layers', () => {
  const build = (hide: boolean) => {
    const m = emptyModel();
    m.layers.ctx = { id: 'ctx', name: 'Context' };
    m.terrains.t = {
      id: 't',
      name: 'Neighbour',
      boundary: [[0, 0, 0], [8000, 0, 0], [8000, 6000, 0], [0, 6000, 0]],
      holes: [[[2000, 2000, 0], [3000, 2000, 0], [3000, 3000, 0]]],
      points: {},
      contours: {},
      regions: {},
      layerId: 'ctx',
    } as SceneModel['terrains'][string];
    // Something else to print, so the drawing is not empty either way.
    createWall(m, [[0, -2000], [8000, -2000]], 'W', { thickness: 200 });
    const viewId = planView(m, hide ? { hiddenLayers: ['ctx'] } : {});
    const sheetId = makeId('sheet');
    m.sheets[sheetId] = { id: sheetId, name: 'S', size: 'A1', viewports: { vp: { id: 'vp', viewId, sheetRect: { x: 20, y: 60, w: 700, h: 500 } } } };
    return { m, viewId, sheetId };
  };

  it('a terrain on a hidden layer strokes no boundary or hole in the SVG, the PDF or the DXF', () => {
    const shown = build(false);
    const hidden = build(true);
    const svgPaths = (s: string) => (s.match(/<path d="[^"]*"/g) ?? []).length;
    expect(svgPaths(sheetToSvg(hidden.m, hidden.sheetId))).toBe(svgPaths(sheetToSvg(shown.m, shown.sheetId)) - 2);
    const pdfOps = (b: Uint8Array) => new TextDecoder('latin1').decode(b).split('\n').filter((l) => / [ml]$/.test(l)).length;
    expect(pdfOps(sheetsToPdf(hidden.m, [hidden.sheetId]))).toBeLessThan(pdfOps(sheetsToPdf(shown.m, [shown.sheetId])));
    const terrainStrokes = (x: ReturnType<typeof build>) =>
      viewDrawingPrims(x.m, x.m.views[x.viewId])!.strokes.filter((s) => s.layer === 'Context' || s.layer === DXF_FALLBACK_LAYERS.terrain).length;
    expect(terrainStrokes(shown)).toBe(2);
    expect(terrainStrokes(hidden)).toBe(0);
  });

  it('the DXF leaves out a wall on a hidden layer too, as the SVG and the PDF do (printHiddenLayers.test.ts)', () => {
    const x = build(false);
    x.m.layers.wl = { id: 'wl', name: 'Other walls' };
    x.m.walls[Object.keys(x.m.walls)[0]].layerId = 'wl';
    const count = () => viewDrawingPrims(x.m, x.m.views[x.viewId])!.strokes.filter((s) => s.layer === 'Other walls').length;
    expect(count()).toBeGreaterThan(0);
    x.m.views[x.viewId].hiddenLayers = ['wl'];
    expect(count()).toBe(0);
  });
});

describe('A25: a stair that ends below the storey above draws whole there', () => {
  /** A default stair on level-0 (3000 storey) linked to level-1, its top `topOffset` off that floor. */
  const build = (topOffset: number) => {
    const m = emptyModel();
    m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3000 };
    const id = createStair(m, { position: [1000, 0], levelId: 'level-0' });
    if (topOffset) m.stairs![id].topOffset = topOffset;
    m.stairStyles[DEFAULT_STAIR_STYLE_ID].showAbove = true;
    const view = m.views[planView(m, { levelId: 'level-1' })];
    const stair = m.stairs![id];
    const role = stairStoreyRole(m, stair, 'level-1')!;
    const symbol = stairPlanSymbol(resolveStair(m, stair), resolveStairStyle(m, stair), {
      storey: role,
      cutZ: stairBreakCutZ(m, stair, role, 'level-1', view.cutHeight),
      planScale: 100,
    });
    return { role, roles: symbol.strokes.map((s) => s.role) };
  };

  it('a stair reaching the floor above keeps its break there (part above the break)', () => {
    const { role, roles } = build(0);
    expect(role).toBe('above');
    expect(roles).toContain('break');
    expect(roles).not.toContain('whole');
  });

  it('a stair ending 600 below that floor draws its whole flight, with no break', () => {
    const { role, roles } = build(-600);
    expect(role).toBe('above');
    expect(roles).toContain('whole');
    expect(roles).not.toContain('break');
  });
});
