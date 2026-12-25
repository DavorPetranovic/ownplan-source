/**
 * Free doors and windows (v118, Requests cb9573c0), the pure side
 * (core/wall/freeOpenings.ts): the free tool's second click, the moves, and
 * Detach from wall / Host in wall keeping the opening where it is in the world.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createWall,
  createOpening,
  openingHostFrame,
  hostFramePoint,
  isFreeOpening,
  LEVEL_0_ID,
  type FreeOpening,
  type HostedOpening,
  type SceneModel,
  type WallJustification,
} from '../src/core/index';
import {
  detachedOpening,
  freeOpeningMovedBy,
  freeOpeningTurnedBy,
  freeToolTurn,
  hostedOpeningAt,
  snapFreeAngle,
} from '../src/core/wall/freeOpenings';

const DEG = Math.PI / 180;

/** One wall along +X (or -X), 6 m, 200 thick, raised 200 above its storey. */
const raisedWall = (justification: WallJustification = 'left', reversed = false): { m: SceneModel; wallId: string } => {
  const m = emptyModel();
  m.levels[LEVEL_0_ID].elevation = 1000;
  const line: [number, number][] = reversed ? [[6000, 0], [0, 0]] : [[0, 0], [6000, 0]];
  const wallId = createWall(m, line, 'W', { thickness: 200, justification });
  m.walls[wallId].baseOffset = 200;
  m.walls[wallId].height = 2700;
  return { m, wallId };
};

const expectSameFrame = (a: ReturnType<typeof openingHostFrame>, b: ReturnType<typeof openingHostFrame>) => {
  expect(a && b).toBeTruthy();
  for (let i = 0; i < 2; i++) {
    expect(b!.origin[i]).toBeCloseTo(a!.origin[i], 6);
    expect(b!.scale[i]).toBe(a!.scale[i]);
  }
  expect(Math.cos(b!.angle)).toBeCloseTo(Math.cos(a!.angle), 9);
  expect(Math.sin(b!.angle)).toBeCloseTo(Math.sin(a!.angle), 9);
  expect(b!.sillZ).toBeCloseTo(a!.sillZ, 6);
  expect(b!.height).toBeCloseTo(a!.height, 6);
  expect(b!.width).toBe(a!.width);
  expect(b!.thickness).toBe(a!.thickness);
};

/** The same place in the world: every local point lands on the same world point (a frame turned over counts). */
const expectSamePlace = (a: ReturnType<typeof openingHostFrame>, b: ReturnType<typeof openingHostFrame>) => {
  expect(a && b).toBeTruthy();
  for (const [x, y, z] of [
    [0, 0, 0],
    [400, 0, 0],
    [0, 300, 0],
    [250, -120, 700],
  ]) {
    const pa = hostFramePoint(a!, x, y, z);
    const pb = hostFramePoint(b!, x, y, z);
    for (let i = 0; i < 3; i++) expect(pb[i]).toBeCloseTo(pa[i], 6);
  }
  expect(b!.height).toBeCloseTo(a!.height, 6);
};

describe('the free tool second click', () => {
  it('snaps within 4 degrees of a 15 degree step and keeps other angles', () => {
    expect(snapFreeAngle(17 * DEG)).toBeCloseTo(15 * DEG, 9);
    expect(snapFreeAngle(22 * DEG)).toBeCloseTo(22 * DEG, 9);
  });

  it('turns a window towards the click', () => {
    expect(freeToolTurn('window', [0, 0], [1000, 20])).toEqual({ angle: 0, flipSwing: false });
    expect(freeToolTurn('window', [0, 0], [0, 1000])!.angle).toBeCloseTo(Math.PI / 2, 9);
    expect(freeToolTurn('window', [0, 0], [0.5, 0])).toBeNull();
  });

  it('opens a door towards the click, its width axis kept right or up', () => {
    // Clicked above: the axis runs +X and the unflipped (left) side is up.
    const up = freeToolTurn('door', [0, 0], [0, 800])!;
    expect(up.angle).toBeCloseTo(0, 9);
    expect(up.flipSwing).toBe(false);
    // Clicked below: the same axis, the swing flipped down.
    const down = freeToolTurn('door', [0, 0], [10, -800])!;
    expect(down.angle).toBeCloseTo(0, 9);
    expect(down.flipSwing).toBe(true);
    // Clicked to the right: the axis runs +Y, swing flipped to the right.
    const right = freeToolTurn('door', [0, 0], [800, 0])!;
    expect(right.angle).toBeCloseTo(Math.PI / 2, 9);
    expect(right.flipSwing).toBe(true);
  });
});

describe('moves of a free opening', () => {
  const free: FreeOpening = { id: 'o', kind: 'door', width: 900, headHeight: 2100, levelId: LEVEL_0_ID, free: { at: [1000, 0], angle: 0, thickness: 100 } };

  it('moves its centre and nothing else', () => {
    expect(freeOpeningMovedBy(free, 50, -20).free).toEqual({ at: [1050, -20], angle: 0, thickness: 100 });
  });

  it('turns about its centre, or about a pivot', () => {
    const own = freeOpeningTurnedBy(free, Math.PI / 2);
    expect(own.free.at).toEqual([1000, 0]);
    expect(own.free.angle).toBeCloseTo(Math.PI / 2, 9);
    const about = freeOpeningTurnedBy(free, Math.PI / 2, [0, 0]);
    expect(about.free.at[0]).toBeCloseTo(0, 6);
    expect(about.free.at[1]).toBeCloseTo(1000, 6);
  });
});

describe('Detach from wall', () => {
  for (const [hinge, swing] of [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ] as const) {
    it(`keeps the world frame (hinge ${hinge}, swing ${swing}) on a raised wall with no head`, () => {
      const { m, wallId } = raisedWall('left');
      const id = createOpening(m, { wallId, segIndex: 0, distance: 1000, width: 900, kind: 'door' })!;
      const o = m.openings![id] as HostedOpening;
      if (hinge) o.flipHinge = true;
      if (swing) o.flipSwing = true;
      o.typeId = 'type-a';
      o.values = { v: 1 };
      const before = openingHostFrame(m, o);
      const r = detachedOpening(m, o);
      if ('reason' in r) throw new Error(r.reason);
      const f = r.opening;
      expect(isFreeOpening(f)).toBe(true);
      expect(f).toMatchObject({ id, typeId: 'type-a', values: { v: 1 }, levelId: LEVEL_0_ID, sillHeight: 200, headHeight: 2900 });
      expect(f.free.thickness).toBe(200);
      expect('wallId' in f).toBe(false);
      expectSameFrame(before, openingHostFrame(m, f));
    });
  }

  it('takes the wall layer and renovation status', () => {
    const { m, wallId } = raisedWall();
    m.layers.lay = { id: 'lay', name: 'Lay' } as SceneModel['layers'][string];
    m.walls[wallId].layerId = 'lay';
    m.walls[wallId].renovation = 'demolition';
    const id = createOpening(m, { wallId, segIndex: 0, distance: 1000, width: 900, kind: 'window', sillHeight: 900, headHeight: 2100 })!;
    const r = detachedOpening(m, m.openings![id] as HostedOpening);
    if ('reason' in r) throw new Error(r.reason);
    expect(r.opening).toMatchObject({ layerId: 'lay', renovation: 'demolition', sillHeight: 1100, headHeight: 2300 });
  });

  it('refuses a sill that would fall below the storey floor', () => {
    const { m, wallId } = raisedWall();
    m.walls[wallId].baseOffset = -300;
    const id = createOpening(m, { wallId, segIndex: 0, distance: 1000, width: 900, kind: 'door' })!;
    const r = detachedOpening(m, m.openings![id] as HostedOpening);
    expect('reason' in r && r.reason).toMatch(/below the storey floor/);
  });
});

describe('Host in wall', () => {
  it('puts a detached opening back where it was', () => {
    const { m, wallId } = raisedWall('left');
    const id = createOpening(m, { wallId, segIndex: 0, distance: 1000, width: 900, kind: 'door' })!;
    const o = m.openings![id] as HostedOpening;
    o.flipHinge = true;
    const before = openingHostFrame(m, o);
    const d = detachedOpening(m, o);
    if ('reason' in d) throw new Error(d.reason);
    m.openings![id] = d.opening;
    const h = hostedOpeningAt(m, d.opening);
    if ('reason' in h) throw new Error(h.reason);
    expect(h.opening).toMatchObject({ id, wallId, segIndex: 0, distance: 1000, flipHinge: true, sillHeight: 0, headHeight: 2700 });
    expect(h.opening.flipSwing).toBeUndefined();
    expect('free' in h.opening).toBe(false);
    expectSameFrame(before, openingHostFrame(m, h.opening));
  });

  it('keeps the swing and hinge on their world side in a run drawn the other way', () => {
    const { m, wallId } = raisedWall('center', true);
    const free: FreeOpening = {
      id: 'f',
      kind: 'door',
      width: 900,
      sillHeight: 200,
      headHeight: 2300,
      levelId: LEVEL_0_ID,
      free: { at: [3000, 0], angle: 0, thickness: 200 },
    };
    m.openings = { f: free };
    const before = openingHostFrame(m, free);
    const h = hostedOpeningAt(m, free);
    if ('reason' in h) throw new Error(h.reason);
    expect(h.opening).toMatchObject({ wallId, flipHinge: true, flipSwing: true, sillHeight: 0, headHeight: 2100 });
    expectSamePlace(before, openingHostFrame(m, h.opening));
  });

  it('is refused off a wall, on another storey, and over another opening', () => {
    const { m, wallId } = raisedWall();
    const free: FreeOpening = { id: 'f', kind: 'window', width: 900, sillHeight: 1000, headHeight: 2300, levelId: LEVEL_0_ID, free: { at: [3000, 2000], angle: 0, thickness: 200 } };
    m.openings = { f: free };
    expect(hostedOpeningAt(m, free)).toEqual({ reason: 'its centre is over no wall of its storey' });
    m.levels.up = { id: 'up', name: 'Up', elevation: 4000 } as SceneModel['levels'][string];
    const above: FreeOpening = { ...free, levelId: 'up', free: { ...free.free, at: [3000, 0] } };
    expect(hostedOpeningAt(m, above)).toEqual({ reason: 'its centre is over no wall of its storey' });
    createOpening(m, { wallId, segIndex: 0, distance: 2800, width: 600, kind: 'window', sillHeight: 900 });
    const over: FreeOpening = { ...free, free: { ...free.free, at: [3000, 0] } };
    const r = hostedOpeningAt(m, over);
    expect('reason' in r && r.reason).toMatch(/overlaps/);
  });
});
