// @vitest-environment jsdom
/**
 * Reference lines + object-variable-driven links (v56):
 *  - a model edge can be linked to a standalone polyline (a reference line);
 *  - an object variable can drive that link's distance;
 *  - both the reference line and the driving variable survive Place Object, and
 *    the placed instance re-solves the link live when its variable is edited —
 *    so a table top grows/shrinks from its centre.
 */
import './ui/indexedDBStub';
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { profileEdges } from '@core/index';
import type { VariableOwner } from '@state/slices/variables';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();
const MODEL: VariableOwner = { kind: 'model' };

const drawRegion = (pts: [number, number][]): string => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  return Object.keys(s().model.extrusions).filter((id) => !before.has(id))[0];
};

/** Draw an open polyline (reference line); returns its single-segment edge id. */
const drawRefLine = (pts: [number, number][]): string => {
  const isOpen = (id: string) => s().model.profiles[id]?.type === 'openPath';
  const before = new Set(Object.keys(s().model.profiles).filter(isOpen));
  s().startDrawPolyline();
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  const pid = Object.keys(s().model.profiles).find((id) => isOpen(id) && !before.has(id))!;
  return s().model.profiles[pid].edgeIds[0];
};

const linkOf = (depId: string) => Object.values(s().model.links).find((l) => l.dependentEdgeId === depId)!.id;
const edgesOf = (exId: string) => profileEdges(s().model, s().model.extrusions[exId].outerProfileId);
const vEdge = (exId: string, x: number) => edgesOf(exId).find((e) => e.start[0] === x && e.end[0] === x)!;
const maxX = (exId: string) => Math.max(...edgesOf(exId).map((e) => e.start[0]));
const minXof = (exId: string) => Math.min(...edgesOf(exId).map((e) => e.start[0]));

describe('object variable drives an edge link (editor)', () => {
  it('moves the linked region edge when the variable changes', () => {
    s().addObjectSpace();
    const ex = drawRegion([[-500, 0], [500, 0], [500, 1000], [-500, 1000]]);
    const ref = drawRefLine([[0, -100], [0, 1100]]); // vertical centre line at x=0
    s().createParallelLink(ref, vEdge(ex, 500).id); // reference = centre line, dependent = right edge
    const hw = s().addVariable(MODEL, { target: 'linkDistance', linkId: linkOf(vEdge(ex, 500).id) }, 'HalfWidth')!;
    expect(maxX(ex)).toBe(500);
    s().setVariableValue(MODEL, hw, 700);
    expect(maxX(ex)).toBe(700);
  });
});

describe('reference line + driven link survive placement', () => {
  const buildAndPlace = () => {
    const targetId = s().activeSpaceId;
    s().addObjectSpace();
    const ex = drawRegion([[-500, 0], [500, 0], [500, 1000], [-500, 1000]]);
    const ref = drawRefLine([[0, -100], [0, 1100]]);
    s().createParallelLink(ref, vEdge(ex, 500).id);
    const hw = s().addVariable(MODEL, { target: 'linkDistance', linkId: linkOf(vEdge(ex, 500).id) }, 'HalfWidth')!;
    s().placeObject();
    return { targetId, hw };
  };

  it('carries the reference line as a member and keeps the link live', () => {
    const { hw } = buildAndPlace();
    const g = Object.values(s().model.groups).find((x) => x.source)!;
    const members = s().model.componentDefs[g.defId].memberIds;
    // The reference line carried (an open-path member).
    expect(members.some((id) => s().model.profiles[id]?.type === 'openPath')).toBe(true);
    const placedEx = members.find((id) => s().model.extrusions[id])!;
    expect(maxX(placedEx)).toBe(500); // carried at the editor value

    // Editing the placed object's variable re-solves the link live (no rebuild).
    const defId0 = g.defId;
    s().setVariableValue({ kind: 'group', id: g.id }, hw, 300);
    expect(maxX(placedEx)).toBe(300);
    expect(s().model.groups[g.id].defId).toBe(defId0);
  });
});

describe('construction / reference line', () => {
  it('marks the profile and carries the flag through placement', () => {
    s().addObjectSpace();
    const ex = drawRegion([[-500, 0], [500, 0], [500, 1000], [-500, 1000]]);
    s().startDrawReferenceLine();
    s().addDrawPoint([0, -100]);
    s().addDrawPoint([0, 1100]);
    s().closeDraw();
    const ref = Object.values(s().model.profiles).find((p) => p.type === 'openPath' && p.construction)!;
    expect(ref.construction).toBe(true);
    s().createParallelLink(ref.edgeIds[0], vEdge(ex, 500).id);
    s().placeObject();
    const g = Object.values(s().model.groups).find((x) => x.source)!;
    const carried = s().model.componentDefs[g.defId].memberIds
      .map((id) => s().model.profiles[id])
      .find((p) => p?.type === 'openPath');
    expect(carried?.construction).toBe(true);
  });
});

describe('symmetric growth from the centre', () => {
  it('one variable driving two links moves both edges symmetrically, and survives placement', () => {
    s().addObjectSpace();
    const ex = drawRegion([[-500, 0], [500, 0], [500, 1000], [-500, 1000]]);
    const ref = drawRefLine([[0, -100], [0, 1100]]);
    s().createParallelLink(ref, vEdge(ex, 500).id); // right edge
    s().createParallelLink(ref, vEdge(ex, -500).id); // left edge
    const hw = s().addVariable(MODEL, { target: 'linkDistance', linkId: linkOf(vEdge(ex, 500).id) }, 'HalfWidth')!;
    s().bindVariable(MODEL, hw, { target: 'linkDistance', linkId: linkOf(vEdge(ex, -500).id) });
    s().setVariableValue(MODEL, hw, 800);
    expect(maxX(ex)).toBe(800);
    expect(minXof(ex)).toBe(-800); // symmetric about the centre line

    s().placeObject();
    const g = Object.values(s().model.groups).find((x) => x.source)!;
    const placedEx = s().model.componentDefs[g.defId].memberIds.find((id) => s().model.extrusions[id])!;
    s().setVariableValue({ kind: 'group', id: g.id }, hw, 1200);
    expect(maxX(placedEx)).toBe(1200);
    expect(minXof(placedEx)).toBe(-1200);
  });
});
