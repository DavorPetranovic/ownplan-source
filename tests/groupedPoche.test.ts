/**
 * Grouped poché: a group's fillable members (solids / closed polylines / filled
 * regions) paint their fill in the group frame. This covers the pure collector
 * that resolves those members to fillable regions — the selection logic behind
 * the Fills2D group pass.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  createOpenPathProfile,
  createFilledRegion,
  createGroup,
  addMemberToDef,
  makeId,
  DEFAULT_FILL_ID,
  type SceneModel,
  type Id,
} from '../src/core/index';
import { collectGroupFillRegions } from '@render/scene2d/fillCollect';

const SQUARE: [number, number][] = [[0, 0], [1000, 0], [1000, 1000], [0, 1000]];

/** A solid with an explicit fill, returning its id. */
const addFilledSolid = (m: SceneModel, fillId: Id | undefined): Id => {
  const pid = createPolygonProfile(m, SQUARE, 'P');
  const exId = makeId('extrusion');
  m.extrusions[exId] = { id: exId, name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000, ...(fillId ? { fillId } : {}) };
  return exId;
};

describe('collectGroupFillRegions', () => {
  it('collects a group member solid + filled region that carry a fill', () => {
    const m = emptyModel();
    const solid = addFilledSolid(m, DEFAULT_FILL_ID);
    const gid = createGroup(m, [solid], 'G');
    const frId = createFilledRegion(m, SQUARE, 'FR', {}); // defaults to DEFAULT_FILL_ID
    addMemberToDef(m, m.groups[gid], frId);

    const regions = collectGroupFillRegions(m, m.groups[gid], null, {});
    const ids = regions.map((r) => r.id).sort();
    expect(ids).toEqual([solid, frId].sort());
    // Each resolves to a ring of >= 3 points and the model's fill.
    for (const r of regions) {
      expect(r.region.outer.length).toBeGreaterThanOrEqual(3);
      expect(r.fill.id).toBe(DEFAULT_FILL_ID);
    }
  });

  it('skips a member with no fill and one on a hidden layer', () => {
    const m = emptyModel();
    m.layers['L'] = { id: 'L', name: 'L' };
    const noFill = addFilledSolid(m, undefined); // no fillId → skipped
    const hidden = addFilledSolid(m, DEFAULT_FILL_ID);
    m.extrusions[hidden].layerId = 'L';
    const gid = createGroup(m, [noFill, hidden], 'G');

    const visible = collectGroupFillRegions(m, m.groups[gid], null, {});
    expect(visible.map((r) => r.id)).toEqual([hidden]); // noFill dropped

    const withHidden = collectGroupFillRegions(m, m.groups[gid], null, { L: true });
    expect(withHidden).toHaveLength(0); // hidden-layer member dropped too
  });

  it('collects a closed-polyline member with a fill (open runs are ignored)', () => {
    const m = emptyModel();
    const seed = addFilledSolid(m, DEFAULT_FILL_ID);
    const gid = createGroup(m, [seed], 'G');
    // A closed polyline carrying a fill.
    const closed = createOpenPathProfile(m, SQUARE, 'poly', undefined, undefined, true);
    m.profiles[closed].fillId = DEFAULT_FILL_ID;
    addMemberToDef(m, m.groups[gid], closed);
    // An open run with a fill field set is not an enclosed area → ignored.
    const open = createOpenPathProfile(m, [[0, 0], [500, 0]], 'run', undefined, undefined, false);
    m.profiles[open].fillId = DEFAULT_FILL_ID;
    addMemberToDef(m, m.groups[gid], open);

    const ids = collectGroupFillRegions(m, m.groups[gid], null, {}).map((r) => r.id);
    expect(ids).toContain(closed);
    expect(ids).not.toContain(open);
  });
});
