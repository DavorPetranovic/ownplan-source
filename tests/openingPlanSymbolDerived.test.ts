// @vitest-environment jsdom
/**
 * Doors and windows as object types (v81): a typed opening's plan symbol is
 * derived from its type's own 3D model (openingObjects/planSymbol.ts), so plan
 * and 3D cannot disagree. Leaves are the parts that turn with OpenAngle about
 * one vertical hinge, drawn opened at 90 degrees with a dashed quarter arc;
 * the rest of the closed type is cut in plan. Untyped openings keep the coded
 * symbol.
 */
import { catalogOpeningModel, catalogOpeningType, catalogPartName, LEAF_WIDTH_SLACK, leafOutlineStray, leafOutlineWidth } from './helpers/catalogFlex'; // first: loads the indexedDB stub
import { describe, expect, it } from 'vitest';
import {
  clearOpeningPlanCache,
  clearOpeningTypeCache,
  convexHull,
  unionOutlines,
  createOpening,
  createWall,
  doorSwings,
  emptyModel,
  hostFrameLocal,
  openingHostFrame,
  openingJambSegments,
  openingPlanDerivationCount,
  openingPlanSymbol,
  openingSpanPoints,
  openingTypePlanLocal,
  pickCandidatesAt,
  typedOpeningPlanSymbol,
  type SceneModel,
  type WallOpening,
  type OpeningKind,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import type { OpeningTypeDefinition } from '@state/slices/openingCatalog/kit';
import { catalogDefinitions } from '@state/slices/openingCatalog';
import sixPanel from '@state/slices/openingCatalog/types/door-six-panel';
import frenchPair from '@state/slices/openingCatalog/types/door-french-pair';
import entry from '@state/slices/openingCatalog/types/door-entry-sidelights-transom';
import dutch from '@state/slices/openingCatalog/types/door-dutch-stable';
import patio from '@state/slices/openingCatalog/types/door-sliding-patio';
import flush from '@state/slices/openingCatalog/types/door-flush-grooved';
import modern from '@state/slices/openingCatalog/types/door-modern-strips-sidelights';
import casement from '@state/slices/openingCatalog/types/window-casement-pair-open';
import { symbolModel } from './helpers/openingSymbolFixture';

const dist = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Area of an open ring (mm2). */
const ringArea = (r: Vec2[]): number => {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const q = r[(i + 1) % r.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a) / 2;
};

/** The derived symbol of a catalog type placed at its nominal size, with its local derivation. */
const placed = (def: OpeningTypeDefinition, hand: Parameters<typeof catalogOpeningModel>[2] = {}) => {
  const fx = catalogOpeningModel(def, {}, hand);
  const f = openingHostFrame(fx.m, fx.o)!;
  const local = openingTypePlanLocal(fx.type, { width: f.width, height: f.height, thickness: f.thickness }, fx.o.values, fx.m.parameters, fx.o.kind);
  const sym = typedOpeningPlanSymbol(fx.m, fx.o)!;
  const toLocal = (p: Vec2) => hostFrameLocal(f, p);
  return { ...fx, f, local, sym, toLocal };
};

/** The names of the body parts cut in plan. */
const bodyNames = (p: ReturnType<typeof placed>): string[] => p.local.body.map((b) => catalogPartName(p.type, b.key));

describe('a typed door draws its leaves from the 3D', () => {
  it('single hinged door: one leaf on the hinge the 3D turns about, inset by the frame, the leaf width long', () => {
    const p = placed(sixPanel);
    expect(p.sym.swings).toHaveLength(1);
    const [leaf] = p.local.leaves;
    // Hinge at the leaf's hinge edge ([Leaf X0] = Frame + Gap) on its +Y face, not at the jamb on the baseline.
    expect(leaf.pivot[0]).toBeCloseTo(33, 3);
    expect(leaf.pivot[1]).toBeCloseTo(17.5, 3);
    expect(leaf.radius).toBeLessThan(p.width - 2 * 30);
    expect(leaf.radius).toBeGreaterThan(p.width - 2 * 40);
    // The world leaf: hinge to open tip, square to the wall on the swing side.
    const swing = p.sym.swings[0];
    expect(dist(p.toLocal(swing.leaf[0]), leaf.pivot)).toBeLessThan(1e-6);
    const tip = p.toLocal(swing.leaf[1]);
    expect(tip[0]).toBeCloseTo(leaf.pivot[0], 6);
    expect(tip[1]).toBeCloseTo(leaf.pivot[1] + leaf.radius, 6);
    // The arc: 13 points, open tip to closed tip, every point on the radius.
    expect(swing.arc).toHaveLength(13);
    expect(dist(swing.arc[0], swing.leaf[1])).toBeLessThan(1e-6);
    expect(dist(p.toLocal(swing.arc[12]), leaf.closedTip)).toBeLessThan(1e-6);
    for (const q of swing.arc) expect(dist(q, swing.leaf[0])).toBeCloseTo(leaf.radius, 6);
    // The leaf drawn as its open outline: a closed loop as thick as the leaf.
    expect(leaf.outlines).toHaveLength(1);
    const xs = leaf.outlines[0].map((q) => q[0]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(30);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(80);
    // Body: the frame cut at 1000, no leaf.
    expect(bodyNames(p)).toEqual(expect.arrayContaining(['Jamb Left', 'Jamb Right']));
    expect(bodyNames(p).some((n) => /Stile|Rail|Panel/.test(n))).toBe(false);
    // openingPlanSymbol carries the same lines; doorSwings the same swings.
    expect(openingPlanSymbol(p.m, p.o)).toEqual({ solid: p.sym.solid, dashed: p.sym.dashed });
    expect(doorSwings(p.m, p.o)).toEqual(p.sym.swings);
  });

  it('French pair: two leaves, one on each jamb, meeting in the middle', () => {
    const p = placed(frenchPair);
    expect(p.local.leaves).toHaveLength(2);
    const [a, b] = [...p.local.leaves].sort((l, r) => l.pivot[0] - r.pivot[0]);
    expect(a.sign).toBe(1);
    expect(b.sign).toBe(-1);
    expect(a.pivot[0]).toBeCloseTo(50, 3);
    expect(b.pivot[0]).toBeCloseTo(p.width - 50, 3);
    expect(Math.abs(a.closedTip[0] - b.closedTip[0])).toBeLessThan(5);
    for (const l of [a, b]) expect(l.openTip[1]).toBeGreaterThan(l.pivot[1] + 500);
  });

  it('entry door with sidelights: both leaves between the sidelights, narrower than the opening', () => {
    const p = placed(entry);
    expect(p.width).toBe(2500);
    expect(p.local.leaves).toHaveLength(2);
    const [a, b] = [...p.local.leaves].sort((l, r) => l.pivot[0] - r.pivot[0]);
    // The coded symbol drew two 1250 swings from the jambs; the 3D leaves hang on the mullions.
    expect(a.radius + b.radius).toBeLessThan(p.width * 0.7);
    const glass = p.local.body.filter((x) => catalogPartName(p.type, x.key) === 'Sidelight Glass');
    expect(glass).toHaveLength(2);
    const glassX = glass.flatMap((g) => g.loops.flat().map((q) => q[0]));
    const leftGlass = Math.max(...glassX.filter((x) => x < p.width / 2));
    const rightGlass = Math.min(...glassX.filter((x) => x > p.width / 2));
    expect(a.pivot[0]).toBeGreaterThan(leftGlass);
    expect(b.pivot[0]).toBeLessThan(rightGlass);
    expect(a.closedTip[0]).toBeLessThan(b.closedTip[0] + 5);
    expect(bodyNames(p)).toEqual(expect.arrayContaining(['Mullion Lower', 'Sidelight Stile Outer', 'Sidelight Stile Inner']));
  });

  it('Dutch door: the top and bottom leaves share a hinge, so they draw as one leaf', () => {
    const p = placed(dutch);
    expect(p.local.leaves).toHaveLength(1);
    const names = p.local.leaves[0].partKeys.map((k) => catalogPartName(p.type, k));
    expect(names).toEqual(expect.arrayContaining(['Bottom Slab', 'Top Slab Left', 'Glass']));
    expect(p.sym.swings).toHaveLength(1);
  });

  it('a leaf with a lever draws as its slab plus a small bump, never a hull across the handle', () => {
    for (const def of [flush, frenchPair, entry, modern, dutch]) {
      const p = placed(def);
      for (const leaf of p.local.leaves) {
        expect(leafOutlineStray(leaf), `${def.id}: outline ink where no part is`).toBeNull();
        const w = leafOutlineWidth(leaf);
        expect(w.excess, `${def.id}: leaf drawn ${w.drawn.toFixed(1)} mm across where its parts span ${w.parts.toFixed(1)}`).toBeLessThan(LEAF_WIDTH_SLACK);
      }
    }
    // Flush grooved door: the 40 mm slab is a 40 mm band from hinge to tip; the lever adds a bump only near the tip.
    const [leaf] = placed(flush).local.leaves;
    const w = leafOutlineWidth(leaf);
    expect(w.parts).toBeCloseTo(40, 0);
    expect(w.drawn).toBeCloseTo(40, 0);
    const xs = leaf.outlines.flat().map((q) => q[0]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(100); // the lever is still drawn
    // Area: the slab plus the levers, far below the 95,584 mm2 the hull across the lever drew.
    expect(leaf.outlines.reduce((s, r) => s + ringArea(r), 0)).toBeLessThan(50_000);
    // The gate catches the old drawing: one hull across every part of the leaf.
    const kite = { ...leaf, outlines: [convexHull(Object.values(leaf.openFootprints).flat())] };
    expect(leafOutlineStray(kite)).not.toBeNull();
    expect(leafOutlineWidth(kite).excess).toBeGreaterThan(30);
  });

  it('unionOutlines merges overlapping footprints, keeps apart ones apart and drops duplicates', () => {
    const sq = (x: number, y: number, s: number): Vec2[] => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
    const merged = unionOutlines([sq(0, 0, 10), sq(5, 5, 10), sq(5, 5, 10)]);
    expect(merged).toHaveLength(1);
    expect(ringArea(merged[0])).toBeCloseTo(175, 6);
    expect(unionOutlines([sq(0, 0, 10), sq(20, 0, 10)])).toHaveLength(2);
    expect(unionOutlines([sq(0, 0, 10), [[0, 0], [1, 1]]])).toHaveLength(1);
  });

  it('Dutch door with its top held open: each leaf draws where the 3D holds it, under one arc', () => {
    const base = placed(dutch).local.leaves[0];
    const baseArea = base.outlines.reduce((s, r) => s + ringArea(r), 0);
    for (const topOpen of [60, 90, 180]) {
      const fx = catalogOpeningModel(dutch, { values: { 'Top Open': topOpen } });
      const f = openingHostFrame(fx.m, fx.o)!;
      const local = openingTypePlanLocal(fx.type, { width: f.width, height: f.height, thickness: f.thickness }, fx.o.values, fx.m.parameters, fx.o.kind);
      expect(local.leaves, `Top Open ${topOpen}`).toHaveLength(1);
      const [leaf] = local.leaves;
      expect(leafOutlineStray(leaf), `Top Open ${topOpen}: outline ink where no part is`).toBeNull();
      // Two slabs, never the solid triangle between them: at most the two leaves' own areas.
      const area = leaf.outlines.reduce((s, r) => s + ringArea(r), 0);
      expect(area, `Top Open ${topOpen}`).toBeLessThan(2.2 * baseArea);
      // The arc and the closed tip follow the bottom leaf, which closes along the opening.
      expect(dist(leaf.closedTip, base.closedTip)).toBeLessThan(1e-6);
      expect(leaf.openTip[1] - leaf.pivot[1]).toBeGreaterThan(leaf.radius / 2);
    }
  });

  it('sliding patio door: no swing; both panels cut on their own tracks', () => {
    const p = placed(patio);
    expect(p.sym.swings).toEqual([]);
    expect(p.sym.dashed).toEqual([]);
    const yOf = (name: string) => p.local.body.filter((x) => catalogPartName(p.type, x.key) === name).flatMap((x) => x.loops.flat().map((q) => q[1]));
    const sliding = yOf('Sliding Glass');
    const fixed = yOf('Fixed Glass Upper');
    expect(sliding.length).toBeGreaterThan(0);
    expect(fixed.length).toBeGreaterThan(0);
    expect(Math.max(...sliding)).toBeLessThan(0);
    expect(Math.min(...fixed)).toBeGreaterThan(0);
  });
});

describe('a typed window', () => {
  it('draws no swing even with hinged sashes; keeps the two wall face lines and cuts its body at half height', () => {
    const p = placed(casement);
    expect(p.sym.swings).toEqual([]);
    expect(p.sym.dashed).toEqual([]);
    expect(p.local.cutZ).toBeCloseTo(p.height / 2, 6);
    const t = p.thickness / 2;
    const [faceA, faceB] = p.sym.solid.map((pl) => pl.map(p.toLocal));
    expect(faceA[0][1]).toBeCloseTo(t, 6);
    expect(faceA[1][0]).toBeCloseTo(p.width, 6);
    expect(faceB[0][1]).toBeCloseTo(-t, 6);
    // The closed sashes are in the body, where the 3D has them.
    expect(bodyNames(p)).toEqual(expect.arrayContaining(['Left Lite', 'Right Lite', 'Mullion Post']));
    // Every other solid is a closed loop (the cut), none is the coded glazing centre line.
    for (const pl of p.sym.solid.slice(2)) expect(dist(pl[0], pl[pl.length - 1])).toBeLessThan(1e-9);
  });
});

describe('handing and justification follow the host frame', () => {
  it('all four flips mirror the local symbol', () => {
    const base = placed(sixPanel);
    const span = openingSpanPoints(base.m, base.o)!;
    for (const flipHinge of [false, true])
      for (const flipSwing of [false, true]) {
        const p = placed(sixPanel, { flipHinge, flipSwing });
        const [leaf] = p.local.leaves;
        const swing = p.sym.swings[0];
        const hingeX = flipHinge ? span.end[0] - leaf.pivot[0] : span.start[0] + leaf.pivot[0];
        expect(swing.leaf[0][0]).toBeCloseTo(hingeX, 6);
        expect(swing.leaf[0][1]).toBeCloseTo(flipSwing ? -leaf.pivot[1] : leaf.pivot[1], 6);
        // Open tip on the swing side, the closed tip toward the far jamb.
        expect(Math.sign(swing.leaf[1][1])).toBe(flipSwing ? -1 : 1);
        const closed = swing.arc[12];
        expect(Math.sign(closed[0] - swing.leaf[0][0])).toBe(flipHinge ? -1 : 1);
        // Same local symbol whatever the hand.
        expect(p.local).toBe(base.local);
      }
  });

  it('a left- or right-justified wall moves the symbol with the band centre', () => {
    for (const justification of ['left', 'right'] as const) {
      const p = placed(sixPanel, { justification });
      const T = p.thickness;
      const centre = justification === 'left' ? T / 2 : -T / 2;
      const [leaf] = p.local.leaves;
      expect(p.sym.swings[0].leaf[0][1]).toBeCloseTo(centre + leaf.pivot[1], 6);
      // The first body loop (the hinge jamb) cuts across the whole band.
      expect(catalogPartName(p.type, p.local.body[0].key)).toBe('Jamb Left');
      const ys = p.sym.solid[0].map((q) => q[1]);
      expect(Math.min(...ys)).toBeCloseTo(centre - T / 2, 3);
      expect(Math.max(...ys)).toBeCloseTo(centre + T / 2, 3);
    }
  });
});

describe('fallback and consumers', () => {
  it('an untyped opening, or one whose type is gone, draws the coded symbol', () => {
    const fx = symbolModel([{ kind: 'door', distance: 2000, width: 1600, style: 'double' }]);
    const o = fx.m.openings![fx.ids[0]];
    expect(typedOpeningPlanSymbol(fx.m, o)).toBeNull();
    const coded = openingPlanSymbol(fx.m, o)!;
    expect(coded.solid).toHaveLength(2);
    expect(dist(coded.solid[0][0], coded.solid[0][1])).toBeCloseTo(800, 6);
    const missing: WallOpening = { ...o, typeId: 'no-such-type' };
    expect(typedOpeningPlanSymbol(fx.m, missing)).toBeNull();
    expect(openingPlanSymbol(fx.m, missing)).toEqual(coded);
  });

  it('the hover-pick and the snap follow the derived leaf', () => {
    const p = placed(sixPanel);
    const [hinge, tip] = p.sym.swings[0].leaf;
    const mid: Vec2 = [(hinge[0] + tip[0]) / 2, (hinge[1] + tip[1]) / 2];
    const hits = pickCandidatesAt(p.m, mid, 20, null, null, null);
    expect(hits.some((h) => h.candidate.kind === 'opening' && h.candidate.id === p.o.id)).toBe(true);
    const segs = openingJambSegments(p.m, p.o.wallId);
    expect(segs.some(([a, b]) => dist(a, hinge) < 1e-9 && dist(b, tip) < 1e-9)).toBe(true);
  });
});

describe('performance', () => {
  it('200 typed openings redraw twice; the warm pass derives nothing', { retry: 3 }, () => {
    const defs = catalogDefinitions().filter((d) => d.kind !== 'skylight');
    const m: SceneModel = emptyModel();
    m.openingTypes = {};
    const ids: string[] = [];
    defs.forEach((def, row) => {
      const type = catalogOpeningType(def);
      m.openingTypes![type.id] = type;
      const wallId = createWall(m, [[0, row * 5000], [60_000, row * 5000]], `W${row}`, { thickness: row % 2 ? 110 : 270 });
      m.walls[wallId].height = 3400;
      const sill = def.kind === 'window' ? 900 : 0;
      for (let i = 0; i < 10; i++) {
        const width = Math.round(def.nominal.width + (i % 5) * 40);
        const id = createOpening(m, { wallId, segIndex: 0, distance: 500 + i * 5800, width, kind: def.kind as OpeningKind, sillHeight: sill, headHeight: sill + def.nominal.height });
        if (!id) throw new Error(`${def.id}: opening ${i} did not fit`);
        m.openings![id].typeId = type.id;
        if (i % 2) m.openings![id].flipHinge = true;
        if (i % 3 === 0) m.openings![id].flipSwing = true;
        ids.push(id);
      }
    });
    expect(ids).toHaveLength(defs.length * 10);
    clearOpeningTypeCache();
    clearOpeningPlanCache();
    const redraw = () => {
      const t0 = performance.now();
      for (const id of ids) {
        const o = m.openings![id];
        expect(openingPlanSymbol(m, o)).not.toBeNull();
        doorSwings(m, o);
      }
      return performance.now() - t0;
    };
    const d0 = openingPlanDerivationCount();
    const cold = redraw();
    const d1 = openingPlanDerivationCount();
    const warm = redraw();
    const d2 = openingPlanDerivationCount();
    console.log(
      `plan symbols: ${ids.length} typed openings (${d1 - d0} distinct derivations): cold ${cold.toFixed(1)} ms, warm ${warm.toFixed(2)} ms (${((1000 * warm) / ids.length).toFixed(1)} us per opening)`,
    );
    expect(d2).toBe(d1);
    expect(warm).toBeLessThan(cold);
  });
});
