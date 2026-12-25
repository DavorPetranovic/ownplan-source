// @vitest-environment jsdom
/**
 * Doors and windows as object types (v81): opening lines and sliding arrows,
 * derived from the operable panels (openingObjects/motion.ts).
 *
 * - Opening lines: two lines on a leaf or sash face that meet at the middle of
 *   the hinge side ('converge', the default) or of the opening side
 *   ('diverge', Archicad's "inverse"); a slider draws an arrow the way it
 *   opens in both conventions; 'off' draws nothing. 3D draws them on both
 *   faces and moves them with the panel; legacy elevations draw the closed
 *   panel's lines solid when it opens toward the viewer, dashed when it opens
 *   away, on screen, in SVG and in PDF; sections looking at a wall do the
 *   same for the openings beyond their plane, hidden behind nearer bodies.
 * - The plan draws each panel that slides along the opening with an arrow on
 *   its own track, pointing the way it opens, for every flip.
 * - The convention is a project setting (DocSettings.openingLines) a view may
 *   override (View.openingLines), read through resolveViewSettings.
 */
import { catalogOpeningModel } from './helpers/catalogFlex'; // first: loads the indexedDB stub
import { describe, expect, it } from 'vitest';
import {
  buildSectionDrawingContent,
  buildSectionScene,
  createOpening,
  createPolygonProfile,
  createWall,
  sectionOpeningLines,
  DEFAULT_OPENING_LINES,
  OPENING_LINE_OFFSET,
  PLAN_ARROW_SHARE,
  hostFrameLocal,
  openingHostFrame,
  openingTypeMotion,
  panelOpeningLines,
  projectOpeningLines,
  projectOpeningLinesElevation,
  resolveViewSettings,
  sheetToSvg,
  sheetsToPdf,
  typedOpeningPlanSymbol,
  type OperablePanel,
  type SceneModel,
  type SectionLine,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { openingItem3d } from '../src/render/scene3d/openingParts3d';
import { useStore } from '@state/store';
import type { OpeningTypeDefinition } from '@state/slices/openingCatalog/kit';
import sixPanel from '@state/slices/openingCatalog/types/door-six-panel';
import flushGrooved from '@state/slices/openingCatalog/types/door-flush-grooved';
import entrySidelights from '@state/slices/openingCatalog/types/door-entry-sidelights-transom';
import modernStrips from '@state/slices/openingCatalog/types/door-modern-strips-sidelights';
import awning from '@state/slices/openingCatalog/types/window-awning-over-fixed';
import casement from '@state/slices/openingCatalog/types/window-casement-pair-open';
import patio from '@state/slices/openingCatalog/types/door-sliding-patio';
import slidingWindow from '@state/slices/openingCatalog/types/window-sliding-two-panel';
import storefront from '@state/slices/openingCatalog/types/window-storefront-grid';

type Hand = Parameters<typeof catalogOpeningModel>[2];

const placed = (def: OpeningTypeDefinition, hand: Hand = {}, values?: Record<string, number>) => {
  const fx = catalogOpeningModel(def, values ? { values } : {}, hand);
  const f = openingHostFrame(fx.m, fx.o)!;
  const motion = openingTypeMotion(fx.type, { width: f.width, height: f.height, thickness: f.thickness }, fx.o.values, fx.m.parameters);
  return { ...fx, f, motion };
};

const near = (a: number[], b: number[], tol = 1e-6) => a.every((v, i) => Math.abs(v - b[i]) < tol);

describe('opening lines of one panel', () => {
  it('a side-hung door: converge meets at the middle of the hinge edge, diverge at the middle of the free edge', () => {
    const [leaf] = placed(sixPanel).motion.panels;
    const { x, z } = leaf.face;
    const zm = (z[0] + z[1]) / 2;
    expect(leaf.hingeEdge).toBe(x[0]);
    const [conv] = panelOpeningLines(leaf, 'converge', 7);
    expect(conv).toHaveLength(3);
    expect(near(conv[0], [x[1], 7, z[0]])).toBe(true);
    expect(near(conv[1], [x[0], 7, zm])).toBe(true);
    expect(near(conv[2], [x[1], 7, z[1]])).toBe(true);
    const [div] = panelOpeningLines(leaf, 'diverge', 7);
    expect(near(div[0], [x[0], 7, z[0]])).toBe(true);
    expect(near(div[1], [x[1], 7, zm])).toBe(true);
    expect(near(div[2], [x[0], 7, z[1]])).toBe(true);
  });

  it('an awning: converge meets at the middle of the top, diverge at the middle of the bottom', () => {
    const [sash] = placed(awning).motion.panels;
    const { x, z } = sash.face;
    const xm = (x[0] + x[1]) / 2;
    const [conv] = panelOpeningLines(sash, 'converge', 0);
    expect(near(conv[0], [x[0], 0, z[0]])).toBe(true);
    expect(near(conv[1], [xm, 0, z[1]])).toBe(true);
    expect(near(conv[2], [x[1], 0, z[0]])).toBe(true);
    const [div] = panelOpeningLines(sash, 'diverge', 0);
    expect(near(div[1], [xm, 0, z[0]])).toBe(true);
    expect(near(div[0], [x[0], 0, z[1]])).toBe(true);
  });

  it('a slider: an arrow across the face the way it opens, the same in both conventions', () => {
    const [panel] = placed(patio).motion.panels;
    const conv = panelOpeningLines(panel, 'converge', 0);
    expect(conv).toEqual(panelOpeningLines(panel, 'diverge', 0));
    const [shaft, head] = conv;
    expect(shaft).toHaveLength(2);
    expect(head).toHaveLength(3);
    // Toward x = 0 (travel -1), level, through the middle of the face.
    expect(shaft[1][0]).toBeLessThan(shaft[0][0]);
    expect(shaft[0][2]).toBeCloseTo((panel.face.z[0] + panel.face.z[1]) / 2, 6);
    expect(near(head[1], shaft[1])).toBe(true);
  });

  it("'off' draws nothing", () => {
    for (const p of [...placed(sixPanel).motion.panels, ...placed(patio).motion.panels]) expect(panelOpeningLines(p, 'off', 0)).toEqual([]);
  });
});

/** The apex h of each chevron in an elevation's solid or dashed list (the shared point of two consecutive segments). */
const apexes = (segs: [Vec2, Vec2][]): number[] => {
  const out: number[] = [];
  for (let i = 0; i + 1 < segs.length; i += 2) out.push(Math.round(segs[i][1][0]));
  return out.sort((a, b) => a - b);
};

describe('opening lines in a legacy elevation (looking toward +Y on axis x)', () => {
  it('a casement pair, converging: apexes on the hinge jambs, in all four flips; dashed when the sashes open away from the viewer', () => {
    const base = placed(casement);
    const W = base.width;
    const local = base.motion.panels.map((p) => p.hingeEdge!);
    for (const flipHinge of [false, true])
      for (const flipSwing of [false, true]) {
        const p = placed(casement, { flipHinge, flipSwing });
        const ol = projectOpeningLinesElevation(p.m, 'x', 'converge');
        // Local +Y is world +Y unless the swing is flipped: then the sashes open toward the viewer.
        const [mine, other] = flipSwing ? [ol.solid, ol.dashed] : [ol.dashed, ol.solid];
        expect(other).toEqual([]);
        expect(mine).toHaveLength(4);
        const want = local.map((x) => Math.round(2000 + (flipHinge ? W - x : x))).sort((a, b) => a - b);
        expect(apexes(mine), `flipHinge ${flipHinge}, flipSwing ${flipSwing}`).toEqual(want);
      }
  });

  it('diverging puts the apexes on the opening sides instead', () => {
    const p = placed(casement);
    const ol = projectOpeningLinesElevation(p.m, 'x', 'diverge');
    const want = p.motion.panels.map((q) => Math.round(2000 + (q.hingeEdge === q.face.x[0] ? q.face.x[1] : q.face.x[0]))).sort((a, b) => a - b);
    expect(apexes(ol.dashed)).toEqual(want);
  });

  it("a slider's arrow is solid whichever way it faces; 'off' and fixed windows draw nothing", () => {
    for (const flipSwing of [false, true]) {
      const ol = projectOpeningLinesElevation(placed(slidingWindow, { flipSwing }).m, 'x', 'converge');
      expect(ol.dashed).toEqual([]);
      expect(ol.solid).toHaveLength(3); // shaft and two head strokes
    }
    expect(projectOpeningLinesElevation(placed(casement).m, 'x', 'off')).toEqual({ solid: [], dashed: [] });
    expect(projectOpeningLinesElevation(placed(storefront).m, 'x', 'converge')).toEqual({ solid: [], dashed: [] });
  });

  it('openings seen edge-on draw none', () => {
    expect(projectOpeningLinesElevation(placed(casement).m, 'y', 'converge')).toEqual({ solid: [], dashed: [] });
  });

  /** The casement on a sheet: one legacy elevation along x at 1:50. */
  const sheet = (flipSwing: boolean, mode?: 'off' | 'diverge') => {
    const { m } = placed(casement, { flipSwing });
    m.views.vEl = { id: 'vEl', name: 'South', kind: 'elevation', scale: 50, elevationAxis: 'x', ...(mode ? { openingLines: mode } : {}) };
    m.sheets.sh = { id: 'sh', name: 'A-201', size: 'A1', viewports: { vp: { id: 'vp', viewId: 'vEl', sheetRect: { x: 20, y: 60, w: 500, h: 350 } } } };
    return m;
  };
  const DASH_GROUP = '<g stroke="#1e293b" stroke-width="0.18" stroke-dasharray="1.5 1" fill="none">';
  const SOLID_GROUP = '<g stroke="#1e293b" stroke-width="0.18" fill="none">';

  it('SVG: dashed when the sashes open away, solid when they open toward the viewer, none when the view sets Off', () => {
    const away = sheetToSvg(sheet(false), 'sh');
    expect(away).toContain(DASH_GROUP);
    expect(away).not.toContain(SOLID_GROUP);
    const toward = sheetToSvg(sheet(true), 'sh');
    expect(toward).toContain(SOLID_GROUP);
    expect(toward).not.toContain(DASH_GROUP);
    const off = sheetToSvg(sheet(false, 'off'), 'sh');
    expect(off).not.toContain(DASH_GROUP);
    expect(off).not.toContain(SOLID_GROUP);
  });

  it('PDF: the dashed lines set a dash and clear it after', () => {
    const text = new TextDecoder('latin1').decode(sheetsToPdf(sheet(false), ['sh']));
    expect(text).toMatch(/\[4\.25 2\.83\] 0 d/);
    const toward = new TextDecoder('latin1').decode(sheetsToPdf(sheet(true), ['sh']));
    expect(toward).not.toMatch(/\[4\.25 2\.83\] 0 d/);
  });
});

describe('opening lines in a section looking at the wall', () => {
  /** A section line 1 m off the wall: from the -Y side looking toward +Y, or from the +Y side looking toward -Y. */
  const section = (m: SceneModel, fromMinusY: boolean): SectionLine => {
    const line: SectionLine = fromMinusY
      ? { id: 'sl', name: 'S-01', a: [0, -1000], b: [10000, -1000], side: 1, viewId: 'vs' }
      : { id: 'sl', name: 'S-01', a: [10000, 1000], b: [0, 1000], side: 1, viewId: 'vs' };
    m.sectionLines.sl = line;
    return line;
  };
  it('dashed when the sashes open away from the viewer, solid when toward, apexes on the hinge jambs; the cut opening draws none', () => {
    const p = placed(casement);
    for (const fromMinusY of [true, false]) {
      const line = section(p.m, fromMinusY);
      const scene = buildSectionScene(p.m, line);
      const ol = sectionOpeningLines(p.m, line, 'converge', scene);
      const [mine, other] = fromMinusY ? [ol.dashed, ol.solid] : [ol.solid, ol.dashed];
      expect(other).toEqual([]);
      expect(mine).toHaveLength(4);
      // h runs to the viewer's right from the line's start: world x from -Y, 10000 - x from +Y.
      const want = p.motion.panels.map((q) => Math.round(fromMinusY ? 2000 + q.hingeEdge! : 10000 - (2000 + q.hingeEdge!))).sort((a, b) => a - b);
      expect(apexes(mine)).toEqual(want);
      expect(sectionOpeningLines(p.m, line, 'off', scene)).toEqual({ solid: [], dashed: [] });
    }
    // A plane through the wall cuts the opening: no lines.
    const cut: SectionLine = { id: 'sl', name: 'S-01', a: [0, 0], b: [10000, 0], side: 1, viewId: 'vs' };
    p.m.sectionLines.sl = cut;
    expect(sectionOpeningLines(p.m, cut, 'converge', buildSectionScene(p.m, cut))).toEqual({ solid: [], dashed: [] });
  });

  it('nearer geometry hides them', () => {
    const p = placed(casement);
    // A block between the plane and the wall, in front of the left sash.
    const pid = createPolygonProfile(p.m, [[2000, -700], [2700, -700], [2700, -400], [2000, -400]], 'Block');
    p.m.extrusions.blk = { id: 'blk', name: 'Block', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3200 };
    const line = section(p.m, true);
    const ol = sectionOpeningLines(p.m, line, 'converge', buildSectionScene(p.m, line));
    expect(ol.dashed.length).toBeGreaterThan(0);
    for (const [a, b] of ol.dashed) {
      expect(Math.min(a[0], b[0])).toBeGreaterThan(2700 - 1);
    }
  });

  it("a nearer run of the opening's own wall hides it; its own reveal does not", () => {
    // A U-shaped wall, the door on the far run (segment 2), seen 8 degrees off square: the near run's
    // own door-wide cut (the wall mesh cuts the span through every run) no longer lines up with the door.
    const U: Vec2[] = [[0, 0], [6000, 0], [6000, 4000], [0, 4000]];
    const t = (8 * Math.PI) / 180;
    const line: SectionLine = { id: 'sl', name: 'S-01', a: [-1000, -2000], b: [-1000 + 9000 * Math.cos(t), -2000 + 9000 * Math.sin(t)], side: 1, viewId: 'vs' };
    const total = (ol: { solid: [Vec2, Vec2][]; dashed: [Vec2, Vec2][] }) =>
      [...ol.solid, ...ol.dashed].reduce((s, [a, b]) => s + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);
    /** The door on the last run of a wall along `runs` (a fresh model: the wall bands are cached per model). */
    const build = (runs: Vec2[]) => {
      const p = placed(sixPanel);
      p.m.walls[p.o.wallId].baseline = runs.map((q) => [q[0], q[1]] as Vec2);
      p.o.segIndex = runs.length - 2;
      p.o.distance = 2000;
      p.m.sectionLines.sl = line;
      return { p, ol: sectionOpeningLines(p.m, line, 'converge', buildSectionScene(p.m, line)) };
    };
    // The far run alone: the whole chevron, the host wall's reveal hides none of it.
    const { p: one, ol: alone } = build([U[2], U[3]]);
    const [leaf] = one.motion.panels;
    const full = 2 * Math.hypot((leaf.face.x[1] - leaf.face.x[0]) * Math.cos(t), (leaf.face.z[1] - leaf.face.z[0]) / 2);
    expect(total(alone)).toBeGreaterThan(full * 0.95);
    // The whole U: the near run, part of the same wall, hides part of it.
    const { ol: u } = build(U);
    expect(total(u)).toBeGreaterThan(0);
    expect(total(u)).toBeLessThan(total(alone) * 0.8);
  });

  it('many walls and openings: only the nearest wall\'s windows show, the others hide behind it', () => {
    const p = placed(casement);
    const W = p.width;
    const typeId = p.o.typeId!;
    const head = p.o.headHeight;
    const sill = p.o.sillHeight;
    delete p.m.openings![p.o.id];
    delete p.m.walls[p.o.wallId];
    const COUNT = 20;
    const len = COUNT * 3 * W + 4 * W + 2000;
    for (let r = 0; r < 4; r++) {
      const wid = createWall(p.m, [[0, r * 1500], [len, r * 1500]], `Run ${r}`, { justification: 'center', thickness: p.thickness });
      p.m.walls[wid].height = 3200;
      for (let k = 0; k < COUNT; k++) {
        // Each run shifts its windows by a window width, so no hole lines up with a nearer one.
        const oid = createOpening(p.m, { wallId: wid, segIndex: 0, distance: 1000 + k * 3 * W + r * W, width: W, kind: 'window', sillHeight: sill, headHeight: head })!;
        p.m.openings![oid].typeId = typeId;
      }
    }
    const line: SectionLine = { id: 'sl', name: 'S-01', a: [-500, -1000], b: [len + 500, -1000], side: 1, viewId: 'vs' };
    p.m.sectionLines.sl = line;
    const ol = sectionOpeningLines(p.m, line, 'converge', buildSectionScene(p.m, line));
    expect(ol.solid).toEqual([]);
    // Two sashes of two segments each, unbroken, for the 20 windows of the nearest run only.
    expect(ol.dashed).toHaveLength(COUNT * 4);
    // h = x + 500: every line lies across a window of the nearest run (x from 1000 + 3kW to 1000 + 3kW + W).
    for (const [a] of ol.dashed) {
      const x = a[0] - 500;
      const k = Math.floor((x - 1000) / (3 * W));
      expect(x - (1000 + k * 3 * W)).toBeLessThanOrEqual(W + 1);
    }
  });

  it('SVG and PDF sheets carry them through the section content', () => {
    const p = placed(casement);
    const line = section(p.m, true);
    const content = buildSectionDrawingContent(p.m, line, {}, undefined, 'converge')!;
    expect(content.openingLines.dashed).toHaveLength(4);
    expect(buildSectionDrawingContent(p.m, line)!.openingLines).toEqual({ solid: [], dashed: [] });
  });
});

describe('opening lines in 3D', () => {
  it('both faces of the leaf, 1 mm off it, closed; they turn with the leaf when it opens', () => {
    const closed = placed(sixPanel, {}, { OpenAngle: 0 });
    const item = openingItem3d(closed.m, closed.o, 'converge')!;
    const [leaf] = closed.motion.panels;
    // Two faces, a chevron (two segments) each: four segments of six numbers.
    expect(item.lines.length).toBe(4 * 6);
    const ys = new Set<number>();
    for (let i = 1; i < item.lines.length; i += 3) ys.add(Math.round(item.lines[i] * 1000) / 1000);
    expect([...ys].sort((a, b) => a - b)).toEqual([leaf.slab[0] - OPENING_LINE_OFFSET, leaf.slab[1] + OPENING_LINE_OFFSET].map((v) => Math.round(v * 1000) / 1000));
    const open = placed(sixPanel, {}, { OpenAngle: 90 });
    const openItem = openingItem3d(open.m, open.o, 'converge')!;
    // Turned 90 degrees about the hinge: every point is near the hinge line across X, and reaches out along +Y.
    let maxY = -Infinity;
    for (let i = 0; i < openItem.lines.length; i += 3) {
      expect(Math.abs(openItem.lines[i] - leaf.hinge![0])).toBeLessThan(leaf.face.y[1] - leaf.face.y[0] + 2 * OPENING_LINE_OFFSET + 1);
      maxY = Math.max(maxY, openItem.lines[i + 1]);
    }
    expect(maxY).toBeGreaterThan(leaf.face.x[1] - leaf.face.x[0] - 50);
  });

  it('on the leaf itself, not at handle depth: 1 mm off the flush leaf (faces at y = +-20, levers out to +-76)', () => {
    const p = placed(flushGrooved, {}, { OpenAngle: 0 });
    const [leaf] = p.motion.panels;
    expect(leaf.face.y[1]).toBeGreaterThan(70); // the levers widen the union box
    expect(leaf.slab).toEqual([-20, 20]);
    const ys = new Set<number>();
    const lines = openingItem3d(p.m, p.o, 'converge')!.lines;
    for (let i = 1; i < lines.length; i += 3) ys.add(Math.round(lines[i] * 1000) / 1000);
    expect([...ys].sort((a, b) => a - b)).toEqual([-21, 21]);
    // The handle sets of the entry and strips doors stay out of the slab too.
    for (const def of [entrySidelights, modernStrips]) {
      const [l] = placed(def).motion.panels;
      expect(l.face.y[1] - l.slab[1], def.id).toBeGreaterThan(50);
      expect(l.slab[1] - l.slab[0], def.id).toBeLessThan(60);
    }
  });

  it("'off' and a type with nothing operable draw none", () => {
    const p = placed(sixPanel);
    expect(openingItem3d(p.m, p.o, 'off')!.lines.length).toBe(0);
    const s = placed(storefront);
    expect(openingItem3d(s.m, s.o, 'converge')!.lines.length).toBe(0);
  });

  it('the patio panel carries its arrow along when it slides', () => {
    const shut = placed(patio, {}, { OpenSlide: 0 });
    const slid = placed(patio, {}, { OpenSlide: 400 });
    const a = openingItem3d(shut.m, shut.o, 'converge')!.lines;
    const b = openingItem3d(slid.m, slid.o, 'converge')!.lines;
    expect(a.length).toBe(b.length);
    expect(a.length).toBeGreaterThan(0);
    for (let i = 0; i < a.length; i += 3) expect(b[i] - a[i]).toBeCloseTo(-400, 3);
  });
});

describe('the sliding arrow in plan', () => {
  it('the patio door: on the sliding panel, along its own track, toward x = 0, about 40 % of the panel long, for all four flips', () => {
    for (const flipHinge of [false, true])
      for (const flipSwing of [false, true]) {
        const p = placed(patio, { flipHinge, flipSwing });
        const [panel] = p.motion.panels as [OperablePanel];
        const sym = typedOpeningPlanSymbol(p.m, p.o)!;
        // The arrow closes the solid list: the shaft, then the head.
        const [shaft, head] = sym.solid.slice(-2).map((pl) => pl.map((q) => hostFrameLocal(p.f, q)));
        const y = (panel.face.y[0] + panel.face.y[1]) / 2;
        const cx = (panel.face.x[0] + panel.face.x[1]) / 2;
        const len = PLAN_ARROW_SHARE * (panel.face.x[1] - panel.face.x[0]);
        const hand = `flipHinge ${flipHinge}, flipSwing ${flipSwing}`;
        expect(near(shaft[0], [cx + len / 2, y], 1e-6), hand).toBe(true);
        expect(near(shaft[1], [cx - len / 2, y], 1e-6), hand).toBe(true);
        expect(head).toHaveLength(3);
        expect(near(head[1], shaft[1], 1e-6), hand).toBe(true);
        // An open head: both strokes reach back the way the arrow came, one each side of the track.
        expect(head[0][0]).toBeGreaterThan(shaft[1][0]);
        expect(head[2][0]).toBeGreaterThan(shaft[1][0]);
        expect(Math.sign(head[0][1] - y)).toBe(-Math.sign(head[2][1] - y));
        // The track is the sliding panel's (interior, -Y).
        expect(y).toBeLessThan(0);
        expect(sym.dashed).toEqual([]);
      }
  });

  it('a hinged door and a fixed window draw no arrow', () => {
    for (const def of [sixPanel, storefront]) {
      const p = placed(def);
      const sym = typedOpeningPlanSymbol(p.m, p.o)!;
      // Every solid of a door or fixed window is a closed loop, or one of the window's two face lines.
      for (const pl of sym.solid.slice(def.kind === 'window' ? 2 : 0)) expect(near(pl[0], pl[pl.length - 1], 1e-9)).toBe(true);
    }
  });
});

describe('the setting', () => {
  const view = { id: 'v', name: 'E', kind: 'elevation' as const, scale: 100 };
  it('the project default is converge; the project setting applies; a view may override it', () => {
    const m = placed(casement).m as SceneModel;
    expect(DEFAULT_OPENING_LINES).toBe('converge');
    expect(projectOpeningLines(m)).toBe('converge');
    expect(resolveViewSettings(view, m).openingLines).toBe('converge');
    m.docSettings = { ...m.docSettings, openingLines: 'diverge' };
    expect(resolveViewSettings(view, m).openingLines).toBe('diverge');
    expect(resolveViewSettings({ ...view, openingLines: 'off' }, m).openingLines).toBe('off');
    // An unknown stored value reads as the default.
    m.docSettings = { ...m.docSettings, openingLines: 'sideways' as never };
    expect(projectOpeningLines(m)).toBe('converge');
  });

  it('the store sets the project value and a view override, and clears them', () => {
    const s = () => useStore.getState();
    s().setOpeningLines('diverge');
    expect(s().model.docSettings.openingLines).toBe('diverge');
    s().setOpeningLines(null);
    expect(s().model.docSettings.openingLines).toBeUndefined();
    const initial = s();
    useStore.setState({ model: { ...s().model, views: { ...s().model.views, vX: { ...view, id: 'vX' } } } });
    s().setOpeningLines('off', 'vX');
    expect(s().model.views.vX.openingLines).toBe('off');
    expect(resolveViewSettings(s().model.views.vX, s().model).openingLines).toBe('off');
    s().setOpeningLines(null, 'vX');
    expect(s().model.views.vX.openingLines).toBeUndefined();
    useStore.setState(initial, true);
  });
});
