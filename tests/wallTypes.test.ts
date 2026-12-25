/**
 * Wall types (v96, gap G09): the data (total thickness = sum of skins,
 * validation, load normalisation, schedule rows), the skin geometry in plan
 * (bands follow the junction-resolved body), the plan cut print and the
 * section split into skins, both in SVG and PDF, and old saves loading
 * unchanged.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createWall,
  makeId,
  wallThickness,
  wallTypeThickness,
  wallTypeOf,
  normalizeWallTypes,
  patchedWallType,
  wallTypeScheduleRows,
  wallTypeSkinsText,
  wallSkinGeometry,
  wallSkinPlanLines,
  planCutWallSkins,
  planUnderlayPrint,
  buildSectionScene,
  sectionCutPaint,
  sheetToSvg,
  sheetsToPdf,
  annotationPrintSet,
  showsWallSkins,
  movedSkin,
  removedSkin,
  toggledCore,
  serializeModel,
  deserializeModel,
  createOpening,
  insertWallTypesDemo,
  resolveWallBands,
  SCHEMA_VERSION,
  transformSelection,
  emptySelectionRefs,
  SKIN_LINE_WEIGHT,
  SKIN_CORE_LINE_WEIGHT,
  PLAN_CUT_POCHE,
  type SceneModel,
  type WallType,
  type Id,
  type SectionLine,
  type SheetRenderOptions,
} from '../src/core/index';
import type { PolyWithHoles } from '../src/core/geometry/polyTypes';

const MM2PT = 72 / 25.4;

const ringArea = (r: [number, number][]): number => {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const q = r[(i + 1) % r.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a / 2);
};
const area = (ps: readonly PolyWithHoles[]): number =>
  ps.reduce((s, p) => s + ringArea(p.outer) - p.holes.reduce((h, r) => h + ringArea(r), 0), 0);

/** Brick 110 | cavity 40 | insulation 90 | board 10 = 250, core = the insulation skin. */
const VENEER = (id = 'wt-veneer'): WallType => ({
  id,
  name: 'Brick veneer',
  mark: 'WT1',
  skins: [
    { name: 'Brick', thickness: 110, function: 'structure', materialId: 'mat-brick' },
    { name: 'Cavity', thickness: 40, function: 'cavity' },
    { name: 'Stud', thickness: 90, function: 'insulation' },
    { name: 'Board', thickness: 10, function: 'finish' },
  ],
  core: [2, 2],
});

const model = (): SceneModel => {
  const m = emptyModel();
  m.materials['mat-brick'] = { id: 'mat-brick', name: 'Brick', color: '#aa5533', roughness: 1, metalness: 0 };
  m.wallTypes = { 'wt-veneer': VENEER() };
  return m;
};

const typedWall = (m: SceneModel, a: [number, number], b: [number, number], opts: { flipped?: boolean; name?: string } = {}): Id => {
  const id = createWall(m, [a, b], opts.name ?? 'W', { thickness: 200 });
  m.walls[id].wallTypeId = 'wt-veneer';
  if (opts.flipped) m.walls[id].typeFlipped = true;
  return id;
};

describe('wall type data', () => {
  it('the total thickness is the sum of the skins and sets the wall thickness', () => {
    const m = model();
    const t = m.wallTypes!['wt-veneer'];
    expect(wallTypeThickness(t)).toBe(110 + 40 + 90 + 10);
    const id = typedWall(m, [0, 0], [4000, 0]);
    expect(wallThickness(m, m.walls[id])).toBe(250);
    // A thickness parameter does not override the type.
    m.parameters['p'] = { id: 'p', name: 'T', value: 300, unit: 'mm' } as SceneModel['parameters'][string];
    m.walls[id].thicknessParameterId = 'p';
    expect(wallThickness(m, m.walls[id])).toBe(250);
    // A wall naming no type is a plain wall.
    m.walls[id].wallTypeId = 'missing';
    expect(wallTypeOf(m, m.walls[id])).toBeNull();
    expect(wallThickness(m, m.walls[id])).toBe(300);
  });

  it('an edit without skins or with a skin of no thickness is refused', () => {
    const t = VENEER();
    expect(patchedWallType(t, { skins: [] })).toBeNull();
    expect(patchedWallType(t, { skins: [{ name: 'x', thickness: 0, function: 'finish' }] })).toBeNull();
    const ok = patchedWallType(t, { skins: t.skins.slice(0, 2) })!;
    expect(ok.skins).toHaveLength(2);
    expect(ok.core).toEqual([1, 1]); // clamped to the skins left
  });

  it('load normalisation drops broken types and skins and clamps the core', () => {
    const out = normalizeWallTypes({
      a: { name: 'A', mark: 'WT1', skins: [{ name: 'x', thickness: 100, function: 'structure' }, { thickness: -5 }], core: [0, 9] },
      b: { name: 'B', skins: [] },
      c: { name: 'C', skins: [{ thickness: 50, function: 'bogus' }] },
    });
    expect(Object.keys(out)).toEqual(['a', 'c']);
    expect(out.a.skins).toHaveLength(1);
    expect(out.a.core).toEqual([0, 0]);
    expect(out.c.skins[0].function).toBe('structure');
    expect(out.c.mark).toBe('');
  });

  it('moving and removing skins keeps the core on its skins', () => {
    const t = VENEER();
    const up = movedSkin(t, 2, -1);
    expect(up.skins[1].name).toBe('Stud');
    expect(up.core).toEqual([1, 1]);
    const gone = removedSkin(t, 0);
    expect(gone.skins.map((k) => k.name)).toEqual(['Cavity', 'Stud', 'Board']);
    expect(gone.core).toEqual([1, 1]);
    expect(toggledCore([2, 2], 0)).toEqual([0, 2]);
    expect(toggledCore([0, 2], 0)).toEqual([1, 2]);
    expect(toggledCore([1, 1], 1)).toEqual([1, 1]);
  });
});

describe('wall type schedule', () => {
  it('lists every type with mark, name, total thickness, skins and wall count, sorted by mark', () => {
    const m = model();
    m.wallTypes!['wt-b'] = { id: 'wt-b', name: 'Stud', mark: 'WT10', skins: [{ name: 'Stud', thickness: 90, function: 'structure' }], core: [0, 0] };
    m.wallTypes!['wt-c'] = { id: 'wt-c', name: 'Block', mark: 'WT2', skins: [{ name: 'Block', thickness: 190, function: 'structure' }], core: [0, 0] };
    typedWall(m, [0, 0], [4000, 0]);
    typedWall(m, [0, 3000], [4000, 3000]);
    const rows = wallTypeScheduleRows(m);
    expect(rows.map((r) => r.mark)).toEqual(['WT1', 'WT2', 'WT10']);
    expect(rows[0]).toMatchObject({ name: 'Brick veneer', thickness: 250, count: 2 });
    expect(rows[0].skins).toBe('Brick 110 / Cavity 40 / [Stud 90] / Board 10');
    expect(wallTypeSkinsText(m.wallTypes!['wt-c'])).toBe('[Block 190]');
  });

  it('prints as a table on a plan drawing', () => {
    const m = model();
    const viewId = makeId('view');
    m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
    m.annotations['s'] = { id: 's', kind: 'schedule', position: [0, 0], table: 'wallTypes' };
    const texts = annotationPrintSet(m, m.views[viewId], 'level-0').texts.map((t) => t.text);
    expect(texts).toContain('Wall type schedule');
    expect(texts).toContain('Thickness');
    expect(texts).toContain('WT1');
    expect(texts).toContain('Brick veneer');
    expect(texts).toContain('250');
  });
});

describe('skin bands in plan', () => {
  it('a straight typed wall splits into one band per skin, each its thickness wide', () => {
    const m = model();
    const id = typedWall(m, [0, 0], [4000, 0]);
    const g = wallSkinGeometry(m, id)!;
    expect(g.bands.map((b) => b.skin.name)).toEqual(['Brick', 'Cavity', 'Stud', 'Board']);
    for (const b of g.bands) expect(area(b.polys)).toBeCloseTo(b.skin.thickness * 4000, 0);
    const body = resolveWallBands(m).get(id)!.polys;
    expect(g.bands.reduce((s, b) => s + area(b.polys), 0)).toBeCloseTo(area(body), 0);
    // Three lines between four skins: one plain, two on the core's faces.
    expect(g.lines).toHaveLength(1);
    expect(g.coreLines).toHaveLength(2);
    // Centre justified: the left face is at y = +125, the brick takes y 15..125.
    const brickYs = g.bands[0].polys[0].outer.map((p) => p[1]);
    expect(Math.max(...brickYs)).toBeCloseTo(125, 6);
    expect(Math.min(...brickYs)).toBeCloseTo(15, 6);
    // Bands take the material colour, else the function colour.
    expect(g.bands[0].color).toBe('#aa5533');
  });

  it('a flipped wall lays the first skin on its right face', () => {
    const m = model();
    const id = typedWall(m, [0, 0], [4000, 0], { flipped: true });
    const brick = wallSkinGeometry(m, id)!.bands.find((b) => b.skin.name === 'Brick')!;
    expect(Math.min(...brick.polys[0].outer.map((p) => p[1]))).toBeCloseTo(-125, 6);
  });

  it('mirroring a typed wall moves its first skin to the reflected face', () => {
    let m = model();
    const id = typedWall(m, [0, 0], [4000, 0]);
    // Skin geometry caches per model object; the store hands out a new one per edit.
    const brickYs = () => wallSkinGeometry(m, id)!.bands.find((b) => b.skin.name === 'Brick')!.polys[0].outer.map((p) => p[1]);
    const mirror = () => {
      m = structuredClone(m);
      transformSelection(m, { ...emptySelectionRefs(), wallIds: [id] }, { kind: 'mirror', a: [0, 0], b: [1, 0] });
    };
    expect(Math.max(...brickYs())).toBeCloseTo(125, 6);
    mirror();
    expect(m.walls[id].typeFlipped).toBe(true);
    expect(Math.min(...brickYs())).toBeCloseTo(-125, 6);
    expect(Math.max(...brickYs())).toBeCloseTo(-15, 6);
    // Mirroring back restores the original order.
    mirror();
    expect(m.walls[id].typeFlipped).toBeUndefined();
    expect(Math.max(...brickYs())).toBeCloseTo(125, 6);
  });

  it('at an L corner of two walls of one type the skins meet along the miter and cover the body', () => {
    const m = model();
    const a = typedWall(m, [0, 0], [4000, 0], { name: 'A' });
    const b = typedWall(m, [4000, 0], [4000, 3000], { name: 'B' });
    for (const id of [a, b]) {
      const g = wallSkinGeometry(m, id)!;
      const body = resolveWallBands(m).get(id)!.polys;
      expect(g.bands.reduce((s, x) => s + area(x.polys), 0)).toBeCloseTo(area(body), 0);
    }
    // Both walls' brick reaches the miter: the outer corner point is on both bricks.
    const corner = (id: Id) => wallSkinGeometry(m, id)!.bands[0].polys.flatMap((p) => p.outer);
    const hasPoint = (pts: [number, number][], x: number, y: number) => pts.some((p) => Math.hypot(p[0] - x, p[1] - y) < 0.5);
    // Walls drawn CCW have their left face inside: the brick (first skin) is the inner skin at (3875, 125).
    expect(hasPoint(corner(a), 3875, 125)).toBe(true);
    expect(hasPoint(corner(b), 3875, 125)).toBe(true);
  });

  it('skin lines in the symbolic plan break at openings', () => {
    const m = model();
    const id = typedWall(m, [0, 0], [4000, 0]);
    expect(createOpening(m, { wallId: id, segIndex: 0, distance: 1000, width: 1000, kind: 'window' })).toBeTruthy();
    const { lines, coreLines } = wallSkinPlanLines(m, id);
    expect(lines).toHaveLength(2); // the one line, cut in two
    expect(coreLines).toHaveLength(4);
  });

  it('a plain wall has no skins', () => {
    const m = model();
    const id = createWall(m, [[0, 0], [4000, 0]], 'Plain', { thickness: 200 });
    expect(wallSkinGeometry(m, id)).toBeNull();
    expect(wallSkinPlanLines(m, id)).toEqual({ lines: [], coreLines: [] });
  });

  it('skins draw at 1:100 and larger only', () => {
    expect(showsWallSkins(50)).toBe(true);
    expect(showsWallSkins(100)).toBe(true);
    expect(showsWallSkins(200)).toBe(false);
  });
});

/** A typed wall, a plan view at `scale` and a sheet showing it. */
const planSheet = (scale: number) => {
  const m = model();
  const wallId = typedWall(m, [0, 0], [4000, 0]);
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: 'level-0', scale };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = {
    id: sheetId,
    name: 'A-101',
    size: 'A1',
    viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 700, h: 500 } } },
  };
  return { m, wallId, viewId, sheetId };
};
const svgOf = (m: SceneModel, sheetId: Id, opts: SheetRenderOptions = {}) => sheetToSvg(m, sheetId, undefined, undefined, opts);
const pdfOf = (m: SceneModel, sheetId: Id, opts: SheetRenderOptions = {}) =>
  new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId], undefined, undefined, opts));
const rgb = (hex: string, op: 'rg' | 'RG'): string => {
  const n = parseInt(hex.slice(1), 16);
  return `${(((n >> 16) & 255) / 255).toFixed(3)} ${(((n >> 8) & 255) / 255).toFixed(3)} ${((n & 255) / 255).toFixed(3)} ${op}`;
};

describe('plan cut print: skin bands', () => {
  it('the cut of a typed wall fills skin by skin at 1:50 (core helper)', () => {
    const { m, wallId } = planSheet(50);
    const body = resolveWallBands(m).get(wallId)!.polys;
    const paint = planCutWallSkins(m, wallId, body, 50)!;
    expect(paint.fills.map((f) => f.color)).toEqual(['#aa5533', '#ffffff', '#f1e3a0', '#e2e8f0']);
    expect(paint.lines.length + paint.coreLines.length).toBe(3);
  });

  it('prints skin fills and skin lines in SVG and PDF at 1:50', () => {
    const { m, sheetId, viewId } = planSheet(50);
    const under = planUnderlayPrint(m, m.views[viewId], 'level-0', null, 50, { planCut: true });
    expect(under.fills.map((f) => f.color)).toEqual(['#aa5533', '#ffffff', '#f1e3a0', '#e2e8f0']);
    expect(under.strokes.some((s) => s.weight === SKIN_LINE_WEIGHT)).toBe(true);
    expect(under.strokes.some((s) => s.weight === SKIN_CORE_LINE_WEIGHT)).toBe(true);
    const svg = svgOf(m, sheetId, { planCut: true });
    expect(svg).toContain('fill="#aa5533" fill-rule="evenodd"');
    expect(svg).toContain(`stroke-width="${SKIN_CORE_LINE_WEIGHT}"`);
    const pdf = pdfOf(m, sheetId, { planCut: true });
    expect(pdf).toContain(rgb('#aa5533', 'rg'));
    expect(pdf).toContain(`${(SKIN_CORE_LINE_WEIGHT * MM2PT).toFixed(3)} w`);
  });

  it('at 1:200 the cut prints as one poché, outline only', () => {
    const { m, sheetId, viewId } = planSheet(200);
    const under = planUnderlayPrint(m, m.views[viewId], 'level-0', null, 200, { planCut: true });
    expect(under.fills.map((f) => f.color)).toEqual([PLAN_CUT_POCHE]);
    expect(under.strokes.some((s) => s.weight === SKIN_LINE_WEIGHT)).toBe(false);
    expect(svgOf(m, sheetId, { planCut: true })).not.toContain('#aa5533');
    expect(pdfOf(m, sheetId, { planCut: true })).not.toContain(rgb('#aa5533', 'rg'));
  });

  it('under the plan cut the skin lines print once, from the cut, in SVG and PDF', () => {
    const svgSkin = `stroke-width="${SKIN_LINE_WEIGHT}" fill="none"`;
    const pdfSkin = `${(SKIN_LINE_WEIGHT * MM2PT).toFixed(3)} w`;
    const count = (s: string, needle: string) => s.split(needle).length - 1;
    // A full-height wall is cut: the skin lines come from the cut print only.
    const cut = planSheet(50);
    const under = planUnderlayPrint(cut.m, cut.m.views[cut.viewId], 'level-0', null, 50, { planCut: true });
    const cutSets = under.strokes.filter((s) => s.weight === SKIN_LINE_WEIGHT).length;
    expect(cutSets).toBeGreaterThan(0);
    expect(count(svgOf(cut.m, cut.sheetId), svgSkin)).toBe(1);
    expect(count(svgOf(cut.m, cut.sheetId, { planCut: true }), svgSkin)).toBe(cutSets);
    expect(count(pdfOf(cut.m, cut.sheetId, { planCut: true }), pdfSkin)).toBe(cutSets);
    // A wall below the cut: the canvas draws no skins, and neither does the print.
    const low = planSheet(50);
    low.m.walls[low.wallId].height = 900;
    expect(count(svgOf(low.m, low.sheetId, { planCut: true }), svgSkin)).toBe(0);
    expect(count(pdfOf(low.m, low.sheetId, { planCut: true }), pdfSkin)).toBe(0);
  });

  it('the symbolic plan prints the skin lines at 1:50 in SVG and PDF', () => {
    const { m, sheetId } = planSheet(50);
    expect(svgOf(m, sheetId)).toContain(`stroke-width="${SKIN_LINE_WEIGHT}" fill="none"><path`);
    expect(pdfOf(m, sheetId)).toContain(`${(SKIN_LINE_WEIGHT * MM2PT).toFixed(3)} w`);
  });
});

describe('sections: skin bands', () => {
  const sectionModel = (scale: number) => {
    const m = model();
    typedWall(m, [0, 0], [4000, 0]);
    const viewId = makeId('view');
    const lineId = makeId('secline');
    // Across the wall at x = 2000, looking along +x.
    const line: SectionLine = { id: lineId, name: 'S-01', a: [2000, -1000], b: [2000, 1000], side: 1, viewId };
    m.sectionLines[lineId] = line;
    m.views[viewId] = { id: viewId, name: 'S-01', kind: 'section', scale, sectionLineId: lineId };
    const sheetId = makeId('sheet');
    m.sheets[sheetId] = { id: sheetId, name: 'A-201', size: 'A1', viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 500, h: 350 } } } };
    return { m, line, sheetId };
  };

  it('a section across a typed wall splits its cut into one band per skin', () => {
    const { m, line } = sectionModel(50);
    const scene = buildSectionScene(m, line);
    const cut = scene.cuts.find((c) => m.walls[c.solidId])!;
    expect(cut.skins!.bands).toHaveLength(4);
    const height = 3000; // the level height the wall takes
    const widths = cut.skins!.bands.map((b) => area(b.polys) / height);
    expect([...widths].sort((p, q) => p - q)).toEqual([10, 40, 90, 110].map((w) => expect.closeTo(w, 0)));
    const paint = sectionCutPaint(cut, 50);
    expect(paint.fills).toHaveLength(4);
    expect(paint.lines.length + paint.coreLines.length).toBe(3);
    // Smaller than 1:100: the cut fills whole, no skin lines.
    const plain = sectionCutPaint(cut, 200);
    expect(plain.fills).toHaveLength(cut.regions.length);
    expect(plain.lines).toHaveLength(0);
  });

  it('prints the skins in SVG and PDF', () => {
    const { m, sheetId } = sectionModel(50);
    const svg = svgOf(m, sheetId);
    expect(svg).toContain('fill="#aa5533" fill-rule="evenodd"');
    expect(svg).toContain(`stroke-width="${SKIN_CORE_LINE_WEIGHT}"`);
    const pdf = pdfOf(m, sheetId);
    expect(pdf).toContain(rgb('#aa5533', 'rg'));
    expect(pdf).toContain(`${(SKIN_CORE_LINE_WEIGHT * MM2PT).toFixed(3)} w`);
  });
});

describe('persistence', () => {
  it('a typed wall round-trips with its type', () => {
    const m = model();
    const id = typedWall(m, [0, 0], [4000, 0], { flipped: true });
    const back = deserializeModel(serializeModel(m));
    expect(back.version).toBe(SCHEMA_VERSION);
    expect(back.wallTypes).toEqual(m.wallTypes);
    expect(back.walls[id].wallTypeId).toBe('wt-veneer');
    expect(back.walls[id].typeFlipped).toBe(true);
  });

  it('an old save without wall types loads unchanged', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [4000, 0]], 'Old', { thickness: 230 });
    const raw = JSON.parse(serializeModel(m));
    raw.version = 86;
    const back = deserializeModel(JSON.stringify(raw));
    expect(back.wallTypes).toBeUndefined();
    expect(back.walls[id]).toEqual(m.walls[id]);
    expect(wallThickness(back, back.walls[id])).toBe(230);
  });

  it('a wall naming a type the file does not have loads as a plain wall', () => {
    const m = emptyModel();
    const id = createWall(m, [[0, 0], [4000, 0]], 'W', { thickness: 230 });
    m.walls[id].wallTypeId = 'gone';
    const back = deserializeModel(serializeModel(m));
    expect(back.walls[id].wallTypeId).toBeUndefined();
    expect(wallThickness(back, back.walls[id])).toBe(230);
  });
});

describe('demo', () => {
  it('?demo=wallTypes builds typed walls, an opening each way and the schedule', () => {
    const m = emptyModel();
    const r = insertWallTypesDemo(m);
    expect(r.typeIds).toHaveLength(2);
    expect(r.wallIds.every((id) => wallSkinGeometry(m, id))).toBe(true);
    expect(Object.keys(m.openings ?? {})).toHaveLength(2);
    expect(m.annotations[r.scheduleId]).toMatchObject({ kind: 'schedule', table: 'wallTypes' });
  });
});
