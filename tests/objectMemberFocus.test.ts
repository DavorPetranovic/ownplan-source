// @vitest-environment jsdom
/**
 * Object Editor member focus (v60): opening an extrusion/filled-region member
 * isolates it for editing (transient `objectMemberFocus`, same family as
 * `objectSketchPlane`). Revolve members don't use this state — they "open"
 * via `switchSpace` to their own revolve editor.
 */
import './ui/indexedDBStub';
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { getCommand, isEnabled } from '@ui/commands';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();

const enabled = (id: string) => {
  const cmd = getCommand(id);
  expect(cmd, `command ${id} must exist`).toBeTruthy();
  return isEnabled(cmd!, s());
};

const drawRegion = (pts: [number, number][]): string => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  return Object.keys(s().model.extrusions).filter((id) => !before.has(id))[0];
};

const drawFilledRegion = (pts: [number, number][]): string => {
  const before = new Set(Object.keys(s().model.filledRegions));
  s().startDrawFilledRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  return Object.keys(s().model.filledRegions).filter((id) => !before.has(id))[0];
};

describe('focusObjectMember', () => {
  it('is a no-op outside an object editor Space', () => {
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().focusObjectMember(ex, 'extrusion');
    expect(s().objectMemberFocus).toBeNull();
  });

  it('focuses an extrusion member: sets state, selects it, snaps the sketch plane to top', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().setObjectSketchPlane('front');

    s().focusObjectMember(ex, 'extrusion');

    expect(s().objectMemberFocus).toEqual({ memberId: ex, kind: 'extrusion' });
    expect(s().selectedExtrusionId).toBe(ex);
    expect(s().objectSketchPlane).toBe('top');
  });

  it('focuses a filled-region member and clears any prior extrusion selection', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    const fr = drawFilledRegion([[2000, 0], [2500, 0], [2500, 500], [2000, 500]]);
    s().toggleInSelection({ kind: 'extrusion', id: ex });

    s().focusObjectMember(fr, 'filledRegion');

    expect(s().objectMemberFocus).toEqual({ memberId: fr, kind: 'filledRegion' });
    expect(s().selectedFilledRegionId).toBe(fr);
    expect(s().selectedExtrusionId).toBeNull();
  });

  it('exitObjectMemberFocus clears focus without touching selection', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().focusObjectMember(ex, 'extrusion');

    s().exitObjectMemberFocus();

    expect(s().objectMemberFocus).toBeNull();
    expect(s().selectedExtrusionId).toBe(ex); // selection itself is untouched
  });

  it('cleared by exitObjectMemberFocus, and by focusing a different member directly', () => {
    s().addObjectSpace();
    const a = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    const b = drawRegion([[2000, 0], [2500, 0], [2500, 500], [2000, 500]]);
    s().focusObjectMember(a, 'extrusion');
    s().focusObjectMember(b, 'extrusion');
    expect(s().objectMemberFocus).toEqual({ memberId: b, kind: 'extrusion' });
    expect(s().selectedExtrusionId).toBe(b);
  });

  it('is cleared by a space swap (clearedTransient)', () => {
    const targetId = s().activeSpaceId;
    const objId = s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().focusObjectMember(ex, 'extrusion');
    expect(s().objectMemberFocus).not.toBeNull();

    s().switchSpace(targetId);
    expect(s().objectMemberFocus).toBeNull();

    s().switchSpace(objId);
    expect(s().objectMemberFocus).toBeNull(); // parked/restored Spaces don't resurrect it either
  });
});

/** Midpoint of an extrusion's outer profile's first edge — a reliable hover target. */
const outerEdgeMidpoint = (exId: string): [number, number] => {
  const ex = s().model.extrusions[exId];
  const profile = s().model.profiles[ex.outerProfileId];
  const edge = s().model.edges[profile.edgeIds[0]];
  return [(edge.start[0] + edge.end[0]) / 2, (edge.start[1] + edge.end[1]) / 2];
};

describe('hover/pick filtered to the focused member', () => {
  it('a non-focused sibling extrusion is not a hover candidate', () => {
    s().addObjectSpace();
    const a = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    const b = drawRegion([[2000, 0], [2500, 0], [2500, 500], [2000, 500]]);
    s().focusObjectMember(a, 'extrusion');

    s().updateHoverAt(outerEdgeMidpoint(b), 50, [0, 0]);
    expect(s().hover?.candidates ?? []).toHaveLength(0);
  });

  it('the focused member itself stays a hover candidate', () => {
    s().addObjectSpace();
    const a = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().focusObjectMember(a, 'extrusion');

    s().updateHoverAt(outerEdgeMidpoint(a), 50, [0, 0]);
    const candidates = s().hover?.candidates ?? [];
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((c) => c.kind === 'edge' || c.kind === 'vertex' || c.kind === 'face')).toBe(true);
  });

  it('with no focus active, the sibling is a normal hover candidate (control)', () => {
    s().addObjectSpace();
    const a = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    const b = drawRegion([[2000, 0], [2500, 0], [2500, 500], [2000, 500]]);
    void a;

    s().updateHoverAt(outerEdgeMidpoint(b), 50, [0, 0]);
    expect((s().hover?.candidates ?? []).length).toBeGreaterThan(0);
  });
});

describe('verb gating while a member is focused', () => {
  it('grays out new-member and place-object verbs, keeps the profile tools', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    expect(enabled('draw.polygon')).toBe(true); // control: enabled before focus

    s().focusObjectMember(ex, 'extrusion');

    expect(enabled('draw.polygon')).toBe(false);
    expect(enabled('draw.fillRegion')).toBe(false);
    expect(enabled('draw.referenceLine')).toBe(false);
    expect(enabled('space.newRevolve')).toBe(false);
    expect(enabled('solid.placeObject')).toBe(false);
    // Editing tools untouched by focus (still gated only by their own rules).
    expect(enabled('draw.polyline')).toBe(true);
  });

  it('re-enables every gated verb on exit', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    s().focusObjectMember(ex, 'extrusion');
    expect(enabled('draw.polygon')).toBe(false);

    s().exitObjectMemberFocus();

    expect(enabled('draw.polygon')).toBe(true);
    expect(enabled('draw.fillRegion')).toBe(true);
    expect(enabled('solid.placeObject')).toBe(true);
  });
});
