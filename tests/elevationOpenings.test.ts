// @vitest-environment jsdom
/**
 * Elevation projection of walls + openings (v69, visual finding V4): walls
 * were absent from elevations entirely and openings had no representation,
 * so a wall-bounded storey projected as nothing. Covers wall body bounds,
 * opening rectangles at true sill/head, the edge-on skip, and inclusion in
 * the whole-model projection.
 */
import './ui/indexedDBStub';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  clearOpeningTypeCache,
  createOpening,
  createWall,
  emptyModel,
  projectModelElevation,
  projectOpeningBodiesElevation,
  projectOpeningsElevation,
  projectWallElevation,
} from '../src/core/index';
import { buildOpeningTypeFixture, type OpeningTypeFixture } from './helpers/openingTypeFixture';

const wallModel = () => {
  const m = emptyModel();
  // A 10 m wall along +X at y=0, 2700 high, 200 thick.
  const wallId = createWall(m, [[0, 0], [10_000, 0]], 'W', { thickness: 200 });
  m.walls[wallId].height = 2_700;
  return { m, wallId };
};

const bounds = (segs: [number[], number[]][]) => {
  let hMin = Infinity;
  let hMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  for (const [a, b] of segs) {
    for (const p of [a, b]) {
      hMin = Math.min(hMin, p[0]);
      hMax = Math.max(hMax, p[0]);
      vMin = Math.min(vMin, p[1]);
      vMax = Math.max(vMax, p[1]);
    }
  }
  return { hMin, hMax, vMin, vMax };
};

describe('projectWallElevation', () => {
  it('projects the wall body from base to top across its length', () => {
    const { m, wallId } = wallModel();
    const b = bounds(projectWallElevation(m, wallId, 'x') as [number[], number[]][]);
    expect(b.hMin).toBeCloseTo(0, 6);
    expect(b.hMax).toBeCloseTo(10_000, 6);
    expect(b.vMin).toBeCloseTo(0, 6);
    expect(b.vMax).toBeCloseTo(2_700, 6);
  });

  it('honours the storey elevation as the wall base', () => {
    const { m, wallId } = wallModel();
    m.levels['level-1'] = { id: 'level-1', name: 'L1', elevation: 3_000 };
    m.walls[wallId].levelId = 'level-1';
    const b = bounds(projectWallElevation(m, wallId, 'x') as [number[], number[]][]);
    expect(b.vMin).toBeCloseTo(3_000, 6);
    expect(b.vMax).toBeCloseTo(5_700, 6);
  });
});

describe('projectOpeningsElevation', () => {
  it('draws a rectangle at the opening span × sill→head', () => {
    const { m, wallId } = wallModel();
    createOpening(m, {
      wallId,
      segIndex: 0,
      distance: 2_000,
      width: 1_800,
      kind: 'window',
      sillHeight: 900,
      headHeight: 2_100,
    });
    const segs = projectOpeningsElevation(m, 'x') as [number[], number[]][];
    expect(segs).toHaveLength(4); // one closed rectangle
    const b = bounds(segs);
    expect(b.hMin).toBeCloseTo(2_000, 6);
    expect(b.hMax).toBeCloseTo(3_800, 6);
    expect(b.vMin).toBeCloseTo(900, 6);
    expect(b.vMax).toBeCloseTo(2_100, 6);
  });

  it('defaults a door to base→wall-height and skips edge-on openings', () => {
    const { m, wallId } = wallModel();
    createOpening(m, { wallId, segIndex: 0, distance: 1_000, width: 920, kind: 'door' });
    const front = bounds(projectOpeningsElevation(m, 'x') as [number[], number[]][]);
    expect(front.vMin).toBeCloseTo(0, 6);
    expect(front.vMax).toBeCloseTo(2_700, 6);
    // Seen from the side, this wall's openings collapse to a point → skipped.
    expect(projectOpeningsElevation(m, 'y')).toHaveLength(0);
  });
});

describe('projectModelElevation', () => {
  it('includes walls and openings alongside solids', () => {
    const { m, wallId } = wallModel();
    createOpening(m, { wallId, segIndex: 0, distance: 1_000, width: 920, kind: 'door' });
    const all = projectModelElevation(m, 'x');
    const wallOnly = projectWallElevation(m, wallId, 'x');
    const openingOnly = projectOpeningsElevation(m, 'x');
    expect(all.length).toBe(wallOnly.length + openingOnly.length);
  });
});

describe('typed openings (v81)', () => {
  const INITIAL_STATE = useStore.getState();
  let fx: OpeningTypeFixture;
  beforeAll(() => {
    fx = buildOpeningTypeFixture();
    useStore.setState(INITIAL_STATE, true);
  });
  afterEach(() => clearOpeningTypeCache());

  const typedDoor = () => {
    const { m, wallId } = wallModel();
    const id = createOpening(m, { wallId, segIndex: 0, distance: 1_000, width: 920, kind: 'door', headHeight: 2_040 })!;
    m.openings![id].typeId = fx.type.id;
    m.openingTypes = { [fx.type.id]: fx.type };
    return { m, wallId, id };
  };

  it('draws frame and leaf linework inside the opening rectangle, closed', () => {
    const { m, id } = typedDoor();
    m.openings![id].values = { [fx.vars.openAngle]: 60 };
    const body = projectOpeningBodiesElevation(m, 'x') as [number[], number[]][];
    expect(body.length).toBeGreaterThan(0);
    const b = bounds(body);
    expect(b.hMin).toBeGreaterThanOrEqual(1_000 - 1e-3);
    expect(b.hMax).toBeLessThanOrEqual(1_920 + 1e-3);
    expect(b.vMin).toBeGreaterThanOrEqual(-1e-3);
    expect(b.vMax).toBeLessThanOrEqual(2_040 + 1e-3);
    // The leaf (Leaf Inset 50 from the hinge jamb, Width - 3 x 50 wide) draws
    // its own verticals, closed: open at 60 degrees it would not reach 1820.
    const verticalAt = (h: number) => body.some(([a, c]) => Math.abs(a[0] - h) < 1e-3 && Math.abs(c[0] - h) < 1e-3);
    expect(verticalAt(1_050)).toBe(true);
    expect(verticalAt(1_820)).toBe(true);
    // Untyped and edge-on openings draw no body.
    expect(projectOpeningBodiesElevation(m, 'y')).toHaveLength(0);
    delete m.openings![id].typeId;
    expect(projectOpeningBodiesElevation(m, 'x')).toHaveLength(0);
  });

  it('adds the body to the whole-model projection beside the rectangle, honouring the filter', () => {
    const { m, wallId } = typedDoor();
    const all = projectModelElevation(m, 'x');
    const parts = [
      ...projectWallElevation(m, wallId, 'x'),
      ...projectOpeningsElevation(m, 'x'),
      ...projectOpeningBodiesElevation(m, 'x'),
    ];
    expect(projectOpeningsElevation(m, 'x')).toHaveLength(4);
    expect(all.length).toBe(parts.length);
    expect(projectModelElevation(m, 'x', (eid) => eid !== wallId)).toHaveLength(0);
  });
});
