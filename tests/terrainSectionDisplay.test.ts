// @vitest-environment jsdom
/**
 * `Terrain.sectionDisplay`: how sections draw a terrain. Ground fill full (default: closed down to the
 * drawing's baseline), as a band of a set depth that follows the surface with no bottom line, or none (the
 * cut line only); and cut only (no body, so nothing of the terrain beyond the cut plane). Every printer fills
 * the rings of `groundPocheRings`, so one test of the rings covers the canvas, SVG, PDF, DXF and hatch.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { applyRampGeometry } from '../src/core/parts/ramp';
import {
  DEFAULT_TERRAIN_BAND_DEPTH,
  buildSectionScene,
  createPolygonProfile,
  createWall,
  deserializeModel,
  emptyModel,
  groundPocheRings,
  makeId,
  serializeModel,
  type SceneModel,
  type SectionLine,
  type TerrainSectionDisplay,
} from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const line: SectionLine = { id: 'sl', name: 'S-01', a: [-1000, 5000], b: [11000, 5000], side: 1, viewId: 'v' } as SectionLine;

const withTerrain = (sectionDisplay?: TerrainSectionDisplay): SceneModel => {
  const m = emptyModel();
  m.terrains.t1 = {
    id: 't1',
    name: 'Ground',
    boundary: [
      [0, 0, 0],
      [10000, 0, 1000],
      [10000, 10000, 1000],
      [0, 10000, 0],
    ],
    points: {},
    contours: {},
    regions: {},
    ...(sectionDisplay ? { sectionDisplay } : {}),
  };
  return m;
};
const cutOf = (m: SceneModel) => buildSectionScene(m, line).cuts.find((c) => c.solidId === 't1')!;

describe('terrain section display', () => {
  it('fills down to the baseline by default', () => {
    const cut = cutOf(withTerrain());
    const rings = groundPocheRings(cut, -5000);
    expect(rings.length).toBe(cut.chains.length);
    expect(Math.min(...rings.flat().map((p) => p[1]))).toBe(-5000);
  });

  it('fills a band of the set depth under the surface', () => {
    const cut = cutOf(withTerrain({ poche: 'band', bandDepth: 600 }));
    expect(cut.groundBand).toBe(600);
    for (const [i, ring] of groundPocheRings(cut, -5000).entries()) {
      const chain = cut.chains[i];
      // The chain, then the same points 600 lower in reverse: a band that follows the surface.
      expect(ring.length).toBe(chain.length * 2);
      chain.forEach(([h, v], k) => expect(ring[ring.length - 1 - k]).toEqual([h, v - 600]));
    }
  });

  it('uses the default band depth when none is set', () => {
    expect(cutOf(withTerrain({ poche: 'band' })).groundBand).toBe(DEFAULT_TERRAIN_BAND_DEPTH);
  });

  it('draws the cut line only with no fill', () => {
    const cut = cutOf(withTerrain({ poche: 'none' }));
    expect(cut.open).toBe(true);
    expect(groundPocheRings(cut, -5000)).toEqual([]);
  });

  it('cut only leaves no body, so nothing is drawn beyond', () => {
    expect(buildSectionScene(withTerrain(), line).bodies.some((b) => b.solidId === 't1')).toBe(true);
    const scene = buildSectionScene(withTerrain({ cutOnly: true }), line);
    expect(scene.bodies.some((b) => b.solidId === 't1')).toBe(false);
    expect(scene.cuts.some((c) => c.solidId === 't1')).toBe(true);
    // An elevation's plane lies outside the site: there the terrain is seen as usual.
    const elev = buildSectionScene(withTerrain({ cutOnly: true }), { ...line, a: [-1000, -2000], b: [11000, -2000], marker: 'elevation' } as SectionLine);
    expect(elev.bodies.some((b) => b.solidId === 't1')).toBe(true);
  });

  // ── The ground as built, read off the poché the printers fill: is there earth at (plan x, v)? On this line h = x + 1000.
  const BASE = -6000;
  const inRing = (ring: number[][], h: number, v: number) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [hi, vi] = ring[i];
      const [hj, vj] = ring[j];
      if (vi > v !== vj > v && h < ((hj - hi) * (v - vi)) / (vj - vi) + hi) inside = !inside;
    }
    return inside;
  };
  const earth = (m: SceneModel, id = 't1') => {
    const cut = buildSectionScene(m, line).cuts.find((c) => c.solidId === id)!;
    const rings = groundPocheRings(cut, BASE);
    return { cut, at: (x: number, v: number) => rings.some((r) => inRing(r, x + 1000, v)) };
  };
  /** Another terrain over plan x a..b of the same site, flat at `z`. */
  const finishedOver = (m: SceneModel, a: number, b: number, z: number, sectionDisplay?: TerrainSectionDisplay) => {
    m.terrains.t2 = {
      id: 't2',
      name: 'Finished',
      ground: 'finished',
      boundary: [
        [a, 0, z],
        [b, 0, z],
        [b, 10000, z],
        [a, 10000, z],
      ],
      points: {},
      contours: {},
      regions: {},
      ...(sectionDisplay ? { sectionDisplay } : {}),
    };
  };
  // A flat existing ground at 0 over the whole site (full fill), so depths read directly.
  const flat = (): SceneModel => {
    const m = withTerrain();
    for (const p of m.terrains.t1.boundary) p[2] = 0;
    return m;
  };
  /** A slab (extrusion) over plan x a..b across the whole site depth, bottom at `base`, `t` thick. */
  const slab = (m: SceneModel, a: number, b: number, base: number, t = 200, extra: Record<string, unknown> = {}) => {
    const pid = createPolygonProfile(m, [[a, 0], [b, 0], [b, 10000], [a, 10000]], 'Floor');
    const id = makeId('extrusion');
    m.extrusions[id] = { id, name: 'Floor', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: t, baseOffset: base, ...extra } as SceneModel['extrusions'][string];
    return id;
  };

  it('an existing ground gives up what lies at and above a finished fill; its line stays whole', () => {
    // Both bands; the finished one (over x 0..5000 at +500) reaches 2 m down to -1500, below the existing band's bottom.
    const m = withTerrain({ poche: 'band' });
    finishedOver(m, 0, 5000, 500, { poche: 'band', bandDepth: 2000 });
    const ex = earth(m);
    const fin = earth(m, 't2');
    expect(ex.at(2500, -100)).toBe(false);
    expect(fin.at(2500, 0)).toBe(true);
    expect(ex.at(8000, 400)).toBe(true);
    expect(ex.cut.chains.flat().some((p) => p[0] < 2000)).toBe(true);
  });

  it('a shallower finished band leaves the existing earth below its bottom; a line-only finished ground takes nothing', () => {
    const m = flat();
    finishedOver(m, 0, 5000, 500, { poche: 'band', bandDepth: 600 });
    const ex = earth(m);
    expect(ex.at(2500, -50)).toBe(false); // inside the finished band's depth: finished earth only
    expect(ex.at(2500, -500)).toBe(true); // below the finished band's bottom (-100): the existing earth stays
    const line_ = flat();
    finishedOver(line_, 0, 5000, 500, { poche: 'none' });
    expect(earth(line_).at(2500, -50)).toBe(true);
    // Cut and fill on equal bands: where the finished ground is cut below the existing, no existing earth is left above it.
    const cutFill = withTerrain({ poche: 'band' });
    for (const p of cutFill.terrains.t1.boundary) p[2] = 0;
    finishedOver(cutFill, 0, 10000, -400, { poche: 'band' });
    expect(earth(cutFill).at(5000, -200)).toBe(false);
  });

  it('a buried footing stays in the earth', () => {
    const m = flat();
    const w = createWall(m, [[5500, 0], [5500, 10000]], 'Footing wall', { thickness: 600 });
    m.walls[w].baseOffset = -1000;
    m.walls[w].height = 500;
    slab(m, 3000, 6000, -1000, 300, { part: 'footing' });
    const ex = earth(m);
    expect(ex.at(4500, -300)).toBe(true);
    expect(ex.at(5500, -200)).toBe(true);
  });

  it('a floor below the ground clears the earth above it only, for an existing and a finished ground alike', () => {
    for (const withFinished of [false, true]) {
      const m = flat();
      for (const x of [2000, 6000]) {
        const w = createWall(m, [[x, 0], [x, 10000]], 'Wall', { thickness: 200 });
        m.walls[w].baseOffset = -3000;
        m.walls[w].height = 3500;
      }
      slab(m, 2000, 6000, -3000);
      if (withFinished) finishedOver(m, 0, 10000, 0);
      const g = earth(m, withFinished ? 't2' : 't1');
      expect(g.at(4000, -1000)).toBe(false); // the garage
      expect(g.at(4000, -3500)).toBe(true); // under its floor
      expect(g.at(8000, -1000)).toBe(true); // beside it
      expect(g.cut.chains.flat().every((p) => Math.abs(p[1]) < 1)).toBe(true); // the line runs on at 0
    }
  });

  it('digs every room over a floor, whatever stands on it or beside it', () => {
    // An off-centre partition, a floor in two pieces, and no wall at all on the east side (a door or open front).
    const m = flat();
    const p = createWall(m, [[3000, 0], [3000, 10000]], 'Partition', { thickness: 100 });
    m.walls[p].baseOffset = -2800;
    m.walls[p].height = 3300;
    slab(m, 2000, 4000, -3000);
    slab(m, 4000, 7000, -3000);
    const ex = earth(m);
    for (const x of [2500, 3500, 5000, 6800]) expect(ex.at(x, -1500)).toBe(false);
    expect(ex.at(7500, -1500)).toBe(true);
  });

  it('follows a ramp, a set-down, a mound over a floor and two floors that cross', () => {
    // A ramp rising from -2000 at x 2000 to +500 at x 6000.
    const ramp = flat();
    const pid = createPolygonProfile(ramp, [[2000, 0], [6000, 0], [6000, 10000], [2000, 10000]], 'Ramp');
    const id = makeId('extrusion');
    ramp.extrusions[id] = { id, name: 'Ramp', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 200, part: 'ramp', ramp: { dir: [1, 0], from: -2000, to: 500 } } as SceneModel['extrusions'][string];
    expect(applyRampGeometry(ramp, id)).toBe(true);
    const r = earth(ramp);
    expect(r.at(2500, -1000)).toBe(false); // above the low end
    expect(r.at(5500, -1000)).toBe(true); // under the high end, inside the ramp's own depth or below it
    // A set-down: a floor with its top at -2800 either side of a piece 500 lower (top -3300) in the middle.
    const sd = flat();
    slab(sd, 2000, 4000, -3000);
    slab(sd, 4000, 5000, -3500);
    slab(sd, 5000, 7000, -3000);
    const s = earth(sd);
    expect(s.at(4500, -3100)).toBe(false); // above the set-down's top: dug to it, not to the higher floor's level
    expect(s.at(4500, -3700)).toBe(true); // below it
    expect(s.at(3000, -3100)).toBe(true); // under the higher floor beside it
    // A mound rising over a floor whose ends sit above the ground: the earth over the floor's middle goes.
    const mound = flat();
    mound.terrains.t1.contours = { c: { id: 'c', points: [[3000, 0, 2500], [3000, 10000, 2500]] } } as any;
    slab(mound, 1000, 9000, 1800);
    expect(earth(mound).at(3000, 2200)).toBe(false);
    // Two floors whose tops cross (a ramp past a slab): earth stays below both.
    const cross = flat();
    slab(cross, 2000, 8000, -2500);
    const rp = createPolygonProfile(cross, [[2000, 0], [8000, 0], [8000, 10000], [2000, 10000]], 'Ramp');
    const rid = makeId('extrusion');
    cross.extrusions[rid] = { id: rid, name: 'Ramp', type: 'extrudeRegion', outerProfileId: rp, holeProfileIds: [], height: 200, part: 'ramp', ramp: { dir: [1, 0], from: -3000, to: -2000 } } as SceneModel['extrusions'][string];
    applyRampGeometry(cross, rid);
    expect(earth(cross).at(5000, -3600)).toBe(true);
  });

  it("a terrain's own section pen colours its line, not its hatch", () => {
    const m = withTerrain({ poche: 'band', penId: 'p-blue', lineTypeId: 'line-dashed' });
    m.pens['p-blue'] = { id: 'p-blue', name: 'Blue', color: '#0080ff', weight: 0.25 };
    const cut = cutOf(m);
    expect(cut.ink).toBe('#0080ff');
    expect(cut.lineTypeId).toBe('line-dashed');
    expect(cut.inkLinesOnly).toBe(true);
  });

  it('survives a save and load; the load drops malformed fields', () => {
    const m = withTerrain({ poche: 'band', bandDepth: 800, cutOnly: true, lineTypeId: 'line-dashed' });
    expect(deserializeModel(serializeModel(m)).terrains.t1.sectionDisplay).toEqual({ poche: 'band', bandDepth: 800, cutOnly: true, lineTypeId: 'line-dashed' });
    const bad = withTerrain({ poche: 'wavy', bandDepth: -5, cutOnly: 'yes', penId: 3 } as any);
    expect(deserializeModel(serializeModel(bad)).terrains.t1.sectionDisplay).toBeUndefined();
    const notObject = withTerrain('band' as any);
    expect(deserializeModel(serializeModel(notObject)).terrains.t1.sectionDisplay).toBeUndefined();
  });

  it('the store action merges and clears fields, keeping defaults absent', () => {
    useStore.setState({ model: withTerrain() } as any);
    const set = useStore.getState().setTerrainSectionDisplay;
    set('t1', { poche: 'band', bandDepth: 800 });
    expect(useStore.getState().model.terrains.t1.sectionDisplay).toEqual({ poche: 'band', bandDepth: 800 });
    set('t1', { cutOnly: true, bandDepth: null });
    expect(useStore.getState().model.terrains.t1.sectionDisplay).toEqual({ poche: 'band', cutOnly: true });
    set('t1', { poche: 'full', cutOnly: false });
    expect(useStore.getState().model.terrains.t1.sectionDisplay).toBeUndefined();
  });
});
