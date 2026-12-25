// @vitest-environment jsdom
/**
 * Wall openings (v66, stage 1 data spine) — the reproduction loop's
 * top-ranked platform gap begins here. Covers: creation + validation
 * (segment bounds, arc refusal, overlap), span geometry, the prune
 * invariant, persistence round-trip (+ absent-safe default), and the
 * labeled slice actions on the real store.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  buildWallMesh,
  createOpening,
  createWall,
  deserializeModel,
  emptyModel,
  openingSpanPoints,
  openingDocRows,
  openingQuad,
  openingsOfWall,
  pruneOpenings,
  subtractOpeningsFromStrokes,
  serializeModel,
  validateOpening,
  wallSegmentLength,
} from '@core/index';
import { _resetActionLogForTests, enableActionLog, pendingActionEvents } from '@state/actionLog';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  _resetActionLogForTests();
});

const modelWithWall = () => {
  const m = emptyModel();
  const wallId = createWall(
    m,
    [
      [0, 0],
      [10_000, 0],
      [10_000, 6_000],
    ],
    'W',
  );
  return { m, wallId };
};

describe('pure layer', () => {
  it('measures straight segments and refuses bad indices/arcs', () => {
    const { m, wallId } = modelWithWall();
    expect(wallSegmentLength(m, wallId, 0)).toBeCloseTo(10_000, 6);
    expect(wallSegmentLength(m, wallId, 1)).toBeCloseTo(6_000, 6);
    expect(wallSegmentLength(m, wallId, 2)).toBeNull(); // no third segment
    m.walls[wallId].baselineArcs = [{ segment: 0, sweep: Math.PI / 4 }];
    expect(wallSegmentLength(m, wallId, 0)).toBeNull(); // arc refused (stage 1)
  });

  it('creates a validated opening; windows default a 900 sill', () => {
    const { m, wallId } = modelWithWall();
    const door = createOpening(m, { wallId, segIndex: 0, distance: 1_000, width: 920, kind: 'door' });
    const win = createOpening(m, { wallId, segIndex: 0, distance: 5_000, width: 1_800, kind: 'window' });
    expect(door).not.toBeNull();
    expect(win).not.toBeNull();
    expect(m.openings![door!].sillHeight).toBeUndefined();
    expect(m.openings![win!].sillHeight).toBe(900);
    expect(openingsOfWall(m, wallId)).toHaveLength(2);
  });

  it('rejects out-of-segment spans and overlaps', () => {
    const { m, wallId } = modelWithWall();
    expect(validateOpening(m, { wallId, segIndex: 0, distance: 9_500, width: 920, kind: 'door' })).toContain(
      'exceeds',
    );
    createOpening(m, { wallId, segIndex: 0, distance: 1_000, width: 1_000, kind: 'door' });
    expect(validateOpening(m, { wallId, segIndex: 0, distance: 1_500, width: 900, kind: 'window' })).toContain(
      'overlaps',
    );
    // Same span on the OTHER segment is fine.
    expect(validateOpening(m, { wallId, segIndex: 1, distance: 1_500, width: 900, kind: 'window' })).toBeNull();
  });

  it('resolves world span points along the segment', () => {
    const { m, wallId } = modelWithWall();
    const id = createOpening(m, { wallId, segIndex: 1, distance: 2_000, width: 900, kind: 'door' })!;
    const span = openingSpanPoints(m, m.openings![id])!;
    expect(span.start[0]).toBeCloseTo(10_000, 6);
    expect(span.start[1]).toBeCloseTo(2_000, 6);
    expect(span.end[1]).toBeCloseTo(2_900, 6);
  });

  it('prunes openings whose anchor vanished or shrank', () => {
    const { m, wallId } = modelWithWall();
    const id = createOpening(m, { wallId, segIndex: 0, distance: 8_000, width: 1_500, kind: 'window' })!;
    m.walls[wallId].baseline[1] = [9_000, 0]; // segment shrinks under the span
    pruneOpenings(m);
    expect(m.openings![id]).toBeUndefined();
  });

  it('openingQuad spans the band cross-section (center justification)', () => {
    const { m, wallId } = modelWithWall();
    m.walls[wallId].thickness = 230;
    m.walls[wallId].justification = 'center';
    const id = createOpening(m, { wallId, segIndex: 0, distance: 1_000, width: 920, kind: 'door' })!;
    const q = openingQuad(m, m.openings![id])!;
    // Wall runs +X from (0,0): left normal is +Y — quad corners at y ±115.
    const ys = q.corners.map((c) => c[1]);
    expect(Math.max(...ys)).toBeCloseTo(115, 6);
    expect(Math.min(...ys)).toBeCloseTo(-115, 6);
    const xs = q.corners.map((c) => c[0]);
    expect(Math.min(...xs)).toBeCloseTo(1_000, 6);
    expect(Math.max(...xs)).toBeCloseTo(1_920, 6);
    // Jambs cross the band at the span ends.
    expect(q.jambs[0][0][0]).toBeCloseTo(1_000, 6);
    expect(q.jambs[1][0][0]).toBeCloseTo(1_920, 6);
  });

  it('subtractOpeningsFromStrokes cuts face strokes and keeps perpendicular ends', () => {
    const { m, wallId } = modelWithWall();
    m.walls[wallId].thickness = 230;
    m.walls[wallId].justification = 'center';
    createOpening(m, { wallId, segIndex: 0, distance: 1_000, width: 920, kind: 'door' });
    const strokes: [[number, number], [number, number]][] = [
      [[0, 115], [10_000, 115]], // left face
      [[0, -115], [10_000, -115]], // right face
      [[0, 115], [0, -115]], // end cap (perpendicular — must survive)
    ];
    const cut = subtractOpeningsFromStrokes(m, wallId, strokes);
    // Each face splits into two spans; the end cap passes through: 5 strokes.
    expect(cut).toHaveLength(5);
    const spansOnLeftFace = cut
      .filter(([a, b]) => a[1] === 115 && b[1] === 115)
      .map(([a, b]) => [Math.min(a[0], b[0]), Math.max(a[0], b[0])])
      .sort((s1, s2) => s1[0] - s2[0]);
    expect(spansOnLeftFace).toEqual([
      [0, 1_000],
      [1_920, 10_000],
    ]);
  });

  it('derives door/window schedule rows grouped by mark', () => {
    const { m, wallId } = modelWithWall();
    createOpening(m, { wallId, segIndex: 0, distance: 500, width: 920, kind: 'door' });
    createOpening(m, { wallId, segIndex: 0, distance: 2_000, width: 920, kind: 'door' });
    createOpening(m, { wallId, segIndex: 0, distance: 4_000, width: 1_800, kind: 'window' });
    createOpening(m, { wallId, segIndex: 1, distance: 1_000, width: 1_800, kind: 'window' });
    createOpening(m, { wallId, segIndex: 1, distance: 3_500, width: 600, kind: 'window', sillHeight: 1_500 });
    const rows = openingDocRows(m);
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.mark === 'D1')).toMatchObject({ width: 920, count: 2 });
    expect(rows.find((r) => r.mark === 'W1')).toMatchObject({ width: 1_800, sill: 900, count: 2 });
    expect(rows.find((r) => r.mark === 'W2')).toMatchObject({ width: 600, sill: 1_500, count: 1 });
  });

  it('round-trips through persistence; pre-v66 files default the collection', () => {
    const { m, wallId } = modelWithWall();
    const id = createOpening(m, { wallId, segIndex: 0, distance: 1_000, width: 920, kind: 'door' })!;
    const back = deserializeModel(serializeModel(m));
    expect(back.openings![id]).toMatchObject({ wallId, distance: 1_000, width: 920, kind: 'door' });

    const legacy = JSON.parse(serializeModel(emptyModel())) as Record<string, unknown>;
    delete legacy.openings;
    expect(deserializeModel(JSON.stringify(legacy)).openings).toEqual({});
  });
});

describe('3D mesh cut (stage 4 — piece decomposition)', () => {
  const vertsInSpan = (mesh: { positions: Float32Array }, x0: number, x1: number) => {
    const zs: number[] = [];
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const x = mesh.positions[i];
      if (x > x0 + 1 && x < x1 - 1) zs.push(mesh.positions[i + 2]);
    }
    return zs;
  };

  it('a door cuts a clean full-height gap', () => {
    const { m, wallId } = modelWithWall();
    m.walls[wallId].thickness = 230;
    m.walls[wallId].height = 2_700;
    createOpening(m, { wallId, segIndex: 0, distance: 1_500, width: 920, kind: 'door' });
    const mesh = buildWallMesh(m, wallId)!;
    expect(mesh).not.toBeNull();
    // No geometry strictly inside the span — the gap goes floor to top.
    expect(vertsInSpan(mesh, 1_500, 2_420)).toHaveLength(0);
  });

  it('a window leaves a spandrel below the sill and a lintel above the head', () => {
    const { m, wallId } = modelWithWall();
    m.walls[wallId].thickness = 230;
    m.walls[wallId].height = 2_700;
    createOpening(m, {
      wallId,
      segIndex: 0,
      distance: 4_000,
      width: 1_800,
      kind: 'window',
      sillHeight: 900,
      headHeight: 2_100,
    });
    const mesh = buildWallMesh(m, wallId)!;
    // Pieces are boxes — their vertices sit exactly ON the jamb planes, so the
    // structural evidence lives AT x = 4000: spandrel top (z 900) and lintel
    // bottom (z 2100) corners must exist there.
    const zsAtJamb: number[] = [];
    for (let i = 0; i < mesh.positions.length; i += 3) {
      if (Math.abs(mesh.positions[i] - 4_000) < 1) zsAtJamb.push(mesh.positions[i + 2]);
    }
    expect(zsAtJamb.length).toBeGreaterThan(0);
    expect(zsAtJamb.some((z) => Math.abs(z - 900) < 1)).toBe(true); // spandrel top
    expect(zsAtJamb.some((z) => Math.abs(z - 2_100) < 1)).toBe(true); // lintel bottom
    // And no stray geometry strictly inside the glazed void.
    expect(
      vertsInSpan(mesh, 4_000, 5_800).filter((z) => z > 901 && z < 2_099),
    ).toHaveLength(0);
  });

  it('a wall without openings keeps the single-prism path', () => {
    const { m, wallId } = modelWithWall();
    m.walls[wallId].thickness = 230;
    const mesh = buildWallMesh(m, wallId)!;
    expect(mesh).not.toBeNull();
    expect(mesh.indices.length % 3).toBe(0);
  });
});

describe('store slice', () => {
  it('addOpening/updateOpening/deleteOpening commit with labels', () => {
    const s = () => useStore.getState();
    const { m, wallId } = modelWithWall();
    useStore.setState({ model: m });
    enableActionLog();

    const id = s().addOpening({ wallId, segIndex: 0, distance: 1_000, width: 920, kind: 'door' });
    expect(id).not.toBeNull();
    expect(s().model.openings![id!]).toBeDefined();

    s().updateOpening(id!, { width: 1_020 });
    expect(s().model.openings![id!].width).toBe(1_020);

    // An invalid edit is a no-op (would overrun the segment).
    s().updateOpening(id!, { distance: 9_900 });
    expect(s().model.openings![id!].distance).toBe(1_000);

    s().deleteOpening(id!);
    expect(s().model.openings![id!]).toBeUndefined();

    const labels = pendingActionEvents().map((e) => e.label);
    expect(labels).toEqual(['opening.add', 'opening.update', 'opening.update', 'opening.delete']);
  });

  it('addSchedule places an openings-table annotation (area stays the absent default)', () => {
    const s = () => useStore.getState();
    const openingsTable = s().addSchedule([0, 0], 'Door + window schedule', 'openings');
    const areaTable = s().addSchedule([0, 5_000], 'Area schedule');
    const annos = s().model.annotations;
    expect(annos[openingsTable]).toMatchObject({ kind: 'schedule', table: 'openings' });
    expect(annos[areaTable].kind).toBe('schedule');
    expect('table' in annos[areaTable]).toBe(false);
  });

  it('rejects an invalid spec synchronously with null', () => {
    const s = () => useStore.getState();
    const { m, wallId } = modelWithWall();
    useStore.setState({ model: m });
    expect(s().addOpening({ wallId, segIndex: 5, distance: 0, width: 900, kind: 'door' })).toBeNull();
  });
});
