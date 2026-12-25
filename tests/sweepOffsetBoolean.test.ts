// @vitest-environment jsdom
import './ui/indexedDBStub'; // must load before @state/store
/**
 * G34: sweeps and lofts pick, select and delete like every other element;
 * the Offset command (polylines, region outlines, wall baselines; arcs kept);
 * the 2D region booleans (union / subtract / intersect through polyBool).
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptyModel,
  createFilledRegion,
  createOpenPathProfile,
  createPolygonProfile,
  createSweep,
  createLoft,
  createWall,
  pickCandidatesAt,
  sweepFootprint,
  loftFootprint,
  applyOffset,
  offsetPath,
  profileEdges,
  filledRegionRings,
  regionArea,
  combineRegions,
  type SceneModel,
} from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';
import { arcFromChord } from '@core/geometry/arc';
import { useStore } from '@state/store';
import { SELECTION_TABLE, TARGET_ROUTES } from '@state/selectionTable';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const square = (x: number, y: number, w: number): Vec2[] => [
  [x, y],
  [x + w, y],
  [x + w, y + w],
  [x, y + w],
];

/** A 300 wide section (a fill far away) swept along a 2 m rail on the X axis. */
const sweepModel = () => {
  const m = emptyModel();
  const fr = createFilledRegion(m, square(5000, 5000, 300), 'Section');
  const rail = createOpenPathProfile(m, [[0, 0], [2000, 0]], 'Rail');
  const id = createSweep(m, m.filledRegions[fr].outerProfileId, rail);
  return { m, id, rail, fr };
};

const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 6));

describe('sweep and loft selection (G34)', () => {
  it('a sweep footprint is its rail widened by the section width', () => {
    const { m, id } = sweepModel();
    const ring = sweepFootprint(m, m.sweeps[id]);
    const ys = ring.map((p) => p[1]);
    expect(Math.min(...ys)).toBeCloseTo(-150, 6);
    expect(Math.max(...ys)).toBeCloseTo(150, 6);
  });

  it('picks inside the footprint, not outside it', () => {
    const { m, id } = sweepModel();
    const at = (p: Vec2) => pickCandidatesAt(m, p, 20, null, null, null).map((r) => r.candidate);
    expect(at([1000, 100])[0]).toEqual({ kind: 'sweep', id });
    expect(at([1000, 400]).some((c) => c.kind === 'sweep')).toBe(false);
  });

  it('a plan click selects the sweep through the table and opens its palette; Delete removes it', () => {
    const { m, id } = sweepModel();
    useStore.setState({ model: m, hiddenLayerIds: {} });
    s().updateHoverAt([1000, 100], 20, [0, 0], { levelId: null as never, viewId: null });
    expect(s().hover?.candidates[0]).toEqual({ kind: 'sweep', id });
    s().commitPick(false, 5, 5);
    expect(s().palette?.target).toEqual({ kind: 'sweep', id });
    expect(s().selection).toEqual({ kind: 'sweep', id });
    expect(s().selectedSweepId).toBe(id);
    s().deleteSelection();
    expect(s().model.sweeps[id]).toBeUndefined();
    expect(s().selection).toBeNull();
    s().undo();
    expect(s().model.sweeps[id]).toBeDefined();
  });

  it('a 3D click goes through commitPick too', () => {
    const { m, id } = sweepModel();
    useStore.setState({ model: m });
    s().commitPick3d({ kind: 'sweep', id }, false, 10, 10);
    expect(s().palette?.target).toEqual({ kind: 'sweep', id });
    expect(s().selection).toEqual({ kind: 'sweep', id });
  });

  it('a loft picks inside the hull of its sections and deletes through its own action', () => {
    const m = emptyModel();
    const a = createPolygonProfile(m, square(0, 0, 1000), 'A');
    const b = createPolygonProfile(m, square(200, 200, 600), 'B');
    const id = createLoft(m, [a, b], { sectionHeights: [0, 1000] });
    expect(loftFootprint(m, m.lofts[id]).length).toBeGreaterThanOrEqual(3);
    useStore.setState({ model: m, hiddenLayerIds: {} });
    s().updateHoverAt([500, 500], 20, [0, 0], { levelId: null as never, viewId: null });
    s().commitPick(false, 5, 5);
    expect(s().selection).toEqual({ kind: 'loft', id });
    s().deleteSelection();
    expect(s().model.lofts[id]).toBeUndefined();
  });

  it('the table routes both kinds to their palettes with their own delete', () => {
    expect(TARGET_ROUTES.sweep).toEqual({ route: 'unit', unit: 'sweep' });
    expect(TARGET_ROUTES.loft).toEqual({ route: 'unit', unit: 'loft' });
    for (const k of ['sweep', 'loft']) {
      const row = SELECTION_TABLE.find((e) => e.kind === k)!;
      expect(row.paletteKind).toBe(k);
      expect(row.deleteBy).toBe('own');
    }
  });
});

const pathOf = (m: SceneModel, pid: string) => {
  const edges = profileEdges(m, pid);
  return [...edges.map((e) => e.start), edges[edges.length - 1].end];
};

describe('Offset (G34)', () => {
  it('offsets an L polyline by 200 mm with a mitred corner, on either side', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0], [1000, 1000]], 'L');
    const left = applyOffset(m, { kind: 'openPath', id: pid }, 200, false)!;
    const pts = pathOf(m, left);
    expect(pts).toHaveLength(3);
    near(pts[0], [0, 200]);
    near(pts[1], [800, 200]);
    near(pts[2], [800, 1000]);
    expect(m.profiles[left].type).toBe('openPath');
    const right = applyOffset(m, { kind: 'openPath', id: pid }, 200, true)!;
    const r = pathOf(m, right);
    near(r[0], [0, -200]);
    near(r[1], [1200, -200]);
    near(r[2], [1200, 1000]);
  });

  it('keeps an arc an arc (same sweep, concentric)', () => {
    const out = offsetPath({ points: [[0, 0], [1000, 0]], sweeps: [Math.PI], closed: false }, 100)!;
    expect(out.sweeps[0]).toBeCloseTo(Math.PI, 9);
    near(out.points[0], [100, 0]);
    near(out.points[1], [900, 0]);
  });

  it('refuses a distance that collapses an arc', () => {
    expect(offsetPath({ points: [[0, 0], [1000, 0]], sweeps: [Math.PI], closed: false }, 600)).toBeNull();
  });

  it('offsets a fill outline outward by default and copies its properties', () => {
    const m = emptyModel();
    const fr = createFilledRegion(m, square(0, 0, 1000), 'F');
    m.filledRegions[fr].penId = 'pen-x';
    const id = applyOffset(m, { kind: 'filledRegion', id: fr }, 200, false)!;
    const rings = filledRegionRings(m, id);
    expect(regionArea([{ outer: rings.outer, holes: [] }])).toBeCloseTo(1400 * 1400, 3);
    expect(m.filledRegions[id].penId).toBe('pen-x');
    const inner = applyOffset(m, { kind: 'filledRegion', id: fr }, 200, true)!;
    expect(regionArea([{ outer: filledRegionRings(m, inner).outer, holes: [] }])).toBeCloseTo(600 * 600, 3);
  });

  it('offsets a wall baseline into a new wall with the same thickness', () => {
    const m = emptyModel();
    const w = createWall(m, [[0, 0], [3000, 0]], 'W', { thickness: 250 });
    const id = applyOffset(m, { kind: 'wall', id: w }, 200, false)!;
    expect(m.walls[id].baseline).toEqual([[0, 200], [3000, 200]]);
    expect(m.walls[id].thickness).toBe(250);
  });

  it('the store command previews nothing in the model and applies in one undo step', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0], [1000, 1000]], 'L');
    useStore.setState({ model: m });
    const before = Object.keys(s().model.profiles).length;
    s().startOffset({ kind: 'openPath', id: pid });
    s().setOffsetDistance(200);
    expect(Object.keys(s().model.profiles).length).toBe(before);
    const id = s().commitOffset();
    expect(id).toBeTruthy();
    expect(s().offset).toBeNull();
    expect(Object.keys(s().model.profiles).length).toBe(before + 1);
    s().undo();
    expect(Object.keys(s().model.profiles).length).toBe(before);
  });
});

describe('region booleans (G34)', () => {
  const twoSquares = () => {
    const m = emptyModel();
    const a = createFilledRegion(m, square(0, 0, 1000), 'A');
    const b = createFilledRegion(m, square(500, 500, 1000), 'B', { fillId: null });
    m.filledRegions[a].penId = 'pen-a';
    return { m, a, b };
  };
  const areaOf = (m: SceneModel, id: string) => {
    const r = filledRegionRings(m, id);
    return regionArea([{ outer: r.outer, holes: r.holes }]);
  };

  it('union of two overlapping squares keeps the first region, its props and the union area', () => {
    const { m, a, b } = twoSquares();
    const fill = m.filledRegions[a].fillId;
    const r = combineRegions(m, 'filledRegion', 'union', a, [b]);
    expect(r.ok).toBe(true);
    expect(areaOf(m, a)).toBeCloseTo(1_750_000, 3);
    expect(m.filledRegions[b]).toBeUndefined();
    expect(m.filledRegions[a].penId).toBe('pen-a');
    expect(m.filledRegions[a].fillId).toBe(fill);
  });

  it('subtract and intersect', () => {
    const s1 = twoSquares();
    expect(combineRegions(s1.m, 'filledRegion', 'subtract', s1.a, [s1.b]).ok).toBe(true);
    expect(areaOf(s1.m, s1.a)).toBeCloseTo(750_000, 3);
    const s2 = twoSquares();
    expect(combineRegions(s2.m, 'filledRegion', 'intersect', s2.a, [s2.b]).ok).toBe(true);
    expect(areaOf(s2.m, s2.a)).toBeCloseTo(250_000, 3);
  });

  it('refuses a union of regions that do not touch, and leaves the model alone', () => {
    const m = emptyModel();
    const a = createFilledRegion(m, square(0, 0, 1000), 'A');
    const b = createFilledRegion(m, square(5000, 0, 1000), 'B');
    expect(combineRegions(m, 'filledRegion', 'union', a, [b])).toEqual({ ok: false, reason: 'disjoint' });
    expect(m.filledRegions[b]).toBeDefined();
  });

  it('the pick gesture combines in one undo step', () => {
    const { m, a, b } = twoSquares();
    useStore.setState({ model: m });
    s().startRegionCombine('union', 'filledRegion', a);
    useStore.setState({ hover: { candidates: [{ kind: 'filledRegion', id: b }], index: 0, screen: [0, 0], listVisible: false } });
    s().commitPick(false, 0, 0);
    expect(s().regionCombine).toBeNull();
    expect(s().model.filledRegions[b]).toBeUndefined();
    expect(areaOf(s().model, a)).toBeCloseTo(1_750_000, 3);
    s().undo();
    expect(s().model.filledRegions[b]).toBeDefined();
    expect(areaOf(s().model, a)).toBeCloseTo(1_000_000, 3);
  });

  it('works on slabs (extrusions) too', () => {
    const m = emptyModel();
    const ids = [square(0, 0, 1000), square(500, 500, 1000)].map((ring, i) => {
      const pid = createPolygonProfile(m, ring, `S${i}`);
      const id = `ex-${i}`;
      m.extrusions[id] = { id, name: `S${i}`, type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 300 } as never;
      return id;
    });
    expect(combineRegions(m, 'extrusion', 'union', ids[0], [ids[1]]).ok).toBe(true);
    expect(m.extrusions[ids[1]]).toBeUndefined();
    expect(m.extrusions[ids[0]].height).toBe(300);
  });
});

describe('?demo=sweep', () => {
  it('builds a pickable sweep and loft, and its offset targets keep their arcs', async () => {
    const { insertSweepOffsetDemo, buildSweepMesh, buildLoftMesh } = await import('@core/index');
    const m = emptyModel();
    insertSweepOffsetDemo(m);
    for (const sw of Object.values(m.sweeps)) {
      expect(buildSweepMesh(m, sw)).not.toBeNull();
      expect(sweepFootprint(m, sw).length).toBeGreaterThan(3);
    }
    for (const lf of Object.values(m.lofts)) expect(buildLoftMesh(m, lf)).not.toBeNull();
    const l = Object.values(m.profiles).find((p) => p.name === 'L polyline')!;
    const id = applyOffset(m, { kind: 'openPath', id: l.id }, 200, false)!;
    const arcs = profileEdges(m, id).filter((e) => e.sweep !== undefined);
    expect(arcs).toHaveLength(1);
    expect(arcs[0].sweep).toBeCloseTo(-Math.PI / 2, 9);
    const w = Object.values(m.walls)[0];
    const wid = applyOffset(m, { kind: 'wall', id: w.id }, 200, true)!;
    // The arc meets the straight run at a kink: it stays concentric, 200 mm further out.
    const arcs2 = m.walls[wid].baselineArcs!;
    expect(arcs2).toHaveLength(1);
    expect(arcs2[0].segment).toBe(1);
    const src = arcFromChord(w.baseline[1], w.baseline[2], Math.PI / 4)!;
    const off = arcFromChord(m.walls[wid].baseline[1], m.walls[wid].baseline[2], arcs2[0].sweep)!;
    near(off.center, src.center);
    expect(off.radius).toBeCloseTo(src.radius + 200, 6);
  });
});
