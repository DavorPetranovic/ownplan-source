/**
 * Applying a 2D region boolean to a FilledRegion. Unlike the extrusion mapper this
 * stores raw outer + holes, so the boolean maps back with a plain assignment: the
 * largest piece reshapes it in place (props preserved), extras become siblings, and
 * an interior subtract carves a native hole.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createFilledRegion,
  applyRegionBoolean,
  filledRegionRings,
  polygonArea,
  type SceneModel,
  type Id,
  type Ring,
} from '@core/index';

type Pt = [number, number];
const rect = (x: number, y: number, w: number, h: number): Pt[] => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];

/** A 100×100 filled region at the origin with a distinctive fill to check preservation. */
const addRegion = (m: SceneModel): Id =>
  createFilledRegion(m, rect(0, 0, 100, 100), 'Fill 1', { fillId: 'fill-earth', levelId: 'level-2' });

const outerArea = (m: SceneModel, id: Id): number => polygonArea(filledRegionRings(m, id).outer);

describe('applyRegionBoolean — filledRegion', () => {
  it('reshapes in place, preserving id + fill + level', () => {
    const m = emptyModel();
    const id = addRegion(m);
    const res = applyRegionBoolean(m, { kind: 'filledRegion', id }, 'subtract', rect(80, 80, 40, 40) as Ring);

    expect(res.ok).toBe(true);
    expect(res.createdIds).toHaveLength(0);
    const fr = m.filledRegions[id];
    expect(fr.fillId).toBe('fill-earth');
    expect(fr.levelId).toBe('level-2');
    expect(fr.holeProfileIds).toHaveLength(0);
    expect(outerArea(m, id)).toBeCloseTo(10000 - 20 * 20, 6);
  });

  it('an interior subtract carves a native hole', () => {
    const m = emptyModel();
    const id = addRegion(m);
    const res = applyRegionBoolean(m, { kind: 'filledRegion', id }, 'subtract', rect(40, 40, 20, 20) as Ring);

    expect(res.ok).toBe(true);
    const fr = m.filledRegions[id];
    expect(fr.holeProfileIds).toHaveLength(1);
    expect(outerArea(m, id)).toBeCloseTo(10000, 6);
    expect(polygonArea(filledRegionRings(m, id).holes[0])).toBeCloseTo(400, 6);
  });

  it('a cut straight through spawns a sibling region cloning the props', () => {
    const m = emptyModel();
    const id = addRegion(m);
    const res = applyRegionBoolean(m, { kind: 'filledRegion', id }, 'subtract', rect(40, -10, 20, 120) as Ring);

    expect(res.ok).toBe(true);
    expect(res.createdIds).toHaveLength(1);
    const sib = m.filledRegions[res.createdIds[0]];
    expect(sib.fillId).toBe('fill-earth');
    expect(sib.levelId).toBe('level-2');
    expect(outerArea(m, id)).toBeCloseTo(4000, 6);
    expect(polygonArea(filledRegionRings(m, res.createdIds[0]).outer)).toBeCloseTo(4000, 6);
  });

  it('rejects a no-op subtract and leaves the region untouched', () => {
    const m = emptyModel();
    const id = addRegion(m);
    const res = applyRegionBoolean(m, { kind: 'filledRegion', id }, 'subtract', rect(200, 200, 10, 10) as Ring);
    expect(res).toMatchObject({ ok: false, reason: 'noop' });
    expect(outerArea(m, id)).toBeCloseTo(10000, 6);
  });

  it('add merges an overlapping area; a detached add is rejected', () => {
    const m = emptyModel();
    const id = addRegion(m);
    expect(applyRegionBoolean(m, { kind: 'filledRegion', id }, 'add', rect(50, 50, 100, 100) as Ring).ok).toBe(true);
    expect(outerArea(m, id)).toBeCloseTo(17500, 6);

    const id2 = createFilledRegion(m, rect(0, 0, 100, 100), 'Fill 2', {});
    const res = applyRegionBoolean(m, { kind: 'filledRegion', id: id2 }, 'add', rect(300, 300, 10, 10) as Ring);
    expect(res).toMatchObject({ ok: false, reason: 'disjoint' });
  });
});
