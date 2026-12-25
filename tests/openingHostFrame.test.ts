/**
 * Doors and windows as object types (v81), stage 1: the host frame of a wall
 * opening (where the type's local frame sits in the world).
 */
import { describe, expect, it } from 'vitest';
import {
  createOpening,
  createWall,
  emptyModel,
  hostFramePoint,
  LEVEL_0_ID,
  openingHostFrame,
  type SceneModel,
  type WallJustification,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { hosted } from './helpers/hostedOpening';

const wallModel = (justification: WallJustification, baseline: Vec2[] = [[0, 0], [6000, 0]]) => {
  const m: SceneModel = emptyModel();
  const wallId = createWall(m, baseline, 'W', { justification, thickness: 200 });
  m.walls[wallId].height = 2700;
  return { m, wallId };
};

const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 6));

describe('openingHostFrame', () => {
  it('puts the origin on the band centre for each justification', () => {
    const expected: Record<WallJustification, number> = { left: 100, center: 0, right: -100 };
    for (const j of ['left', 'center', 'right'] as const) {
      const { m, wallId } = wallModel(j);
      const id = createOpening(m, { wallId, segIndex: 0, distance: 1000, width: 900, kind: 'door' })!;
      const f = openingHostFrame(m, m.openings![id])!;
      close(f.origin, [1000, expected[j]]);
      expect(f.angle).toBeCloseTo(0, 9);
      expect(f.scale).toEqual([1, 1]);
      expect(f.thickness).toBe(200);
      expect(f.width).toBe(900);
    }
  });

  it('takes sill and head the way the wall cut does', () => {
    const { m, wallId } = wallModel('center');
    m.walls[wallId].baseOffset = 150;
    m.levels[LEVEL_0_ID].elevation = 1000;
    const win = createOpening(m, { wallId, segIndex: 0, distance: 500, width: 1200, kind: 'window' })!;
    const f = openingHostFrame(m, m.openings![win])!;
    expect(f.sillZ).toBe(1000 + 150 + 900); // default window sill
    expect(f.height).toBe(2700 - 900); // absent head = the wall's full height
    const door = createOpening(m, { wallId, segIndex: 0, distance: 3000, width: 900, kind: 'door', headHeight: 2100 })!;
    const g = openingHostFrame(m, m.openings![door])!;
    expect(g.sillZ).toBe(1150);
    expect(g.height).toBe(2100);
  });

  it('moves the origin to the far jamb on flipHinge and mirrors each axis', () => {
    const { m, wallId } = wallModel('center', [[0, 0], [0, 6000]]); // run along +Y
    const id = createOpening(m, { wallId, segIndex: 0, distance: 1000, width: 900, kind: 'door' })!;
    const o = m.openings![id];
    const f0 = openingHostFrame(m, o)!;
    expect(f0.angle).toBeCloseTo(Math.PI / 2, 9);
    // +X runs along the wall, +Y to the left of it (normalLeft = -X world here).
    close(hostFramePoint(f0, 900, 0, 0), [0, 1900, 0]);
    close(hostFramePoint(f0, 0, 50, 10), [-50, 1000, 10]);

    o.flipHinge = true;
    const f1 = openingHostFrame(m, o)!;
    close(f1.origin, [0, 1900]);
    expect(f1.scale).toEqual([-1, 1]);
    close(hostFramePoint(f1, 900, 0, 0), [0, 1000, 0]);

    o.flipSwing = true;
    const f2 = openingHostFrame(m, o)!;
    expect(f2.scale).toEqual([-1, -1]);
    close(hostFramePoint(f2, 0, 50, 0), [50, 1900, 0]);
  });

  it('is null for an opening on a missing wall or a bad segment', () => {
    const { m, wallId } = wallModel('center');
    const id = createOpening(m, { wallId, segIndex: 0, distance: 1000, width: 900, kind: 'door' })!;
    expect(openingHostFrame(m, { ...hosted(m.openings![id]), segIndex: 3 })).toBeNull();
    expect(openingHostFrame(m, { ...hosted(m.openings![id]), wallId: 'nope' })).toBeNull();
  });
});
