// @vitest-environment jsdom
/**
 * Member arrays (v81, doors and windows as object types, stage 5): a member
 * with a count-driven array shows 0, 1 and n copies in the editor's 3D
 * placements, on a hosted opening (the resolver) and on a placed object (3D
 * placements and section jobs). A rotated member keeps its copies in line with
 * it; the definition hash changes when an array is added and not when a driven
 * count changes; removing an array drops the bindings that drove it.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { collectObjectDefinition, snapshotObjectType } from '@state/slices/objectSpace';
import {
  clearOpeningTypeCache,
  evaluateOpeningType,
  gatherSectionJobs,
  memberArrayOffsets,
  profileEdges,
  solidPlacements,
  emptyModel,
  type Id,
  type MeshData,
  type OpeningObjectType,
} from '@core/index';
import { closedFaults, volume } from './helpers/closedMesh';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const MODEL = { kind: 'model' } as const;

beforeEach(() => {
  useStore.setState(INITIAL_STATE, true);
  clearOpeningTypeCache();
});
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  clearOpeningTypeCache();
});

const drawRegion = (pts: [number, number][]): Id => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  return Object.keys(s().model.extrusions).filter((id) => !before.has(id))[0];
};

const varId = (name: string): Id => Object.values(s().model.variables ?? {}).find((v) => v.name === name)!.id;

/** A window type editor with one 200 x 20 glazing bar arrayed along X, count = round(Width / 400). */
const barWindow = (): { spaceId: Id; bar: Id; bars: Id } => {
  const spaceId = s().addOpeningObjectSpace('window');
  const bar = drawRegion([[0, -10], [200, -10], [200, 10], [0, 10]]);
  s().setMemberArray(bar, { axis: 'x', spacing: 400 });
  const bars = s().addVariable(MODEL, { target: 'memberArrayCount', memberId: bar }, 'Bars')!;
  s().setVariableExpr(MODEL, bars, 'round(Width / 400)');
  return { spaceId, bar, bars };
};

const minX = (mesh: MeshData): number => {
  let v = Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) v = Math.min(v, mesh.positions[i]);
  return Math.round(v * 1000) / 1000;
};

describe('member arrays', () => {
  it('a member without an array is one copy; a count of 0 is none', () => {
    const m = emptyModel();
    expect(memberArrayOffsets(m, 'nope', undefined)).toEqual([[0, 0, 0]]);
    m.memberArrays = { a: { memberId: 'a', axis: 'z', count: 0, spacing: 100 } };
    expect(memberArrayOffsets(m, 'a', undefined)).toEqual([]);
    m.memberArrays.a.count = 2.6; // rounds
    expect(memberArrayOffsets(m, 'a', undefined)).toEqual([[0, 0, 0], [0, 0, 100], [0, 0, 200]]);
  });

  it('the count variable is a count, and its formula drives 0, 1 and n copies in the editor', () => {
    const { bar, bars } = barWindow();
    expect(s().model.variables![bars].unit).toBe('count');
    const copies = () => solidPlacements(s().model).filter((p) => p.extrusionId === bar);
    const width = varId('Width');

    s().setVariableValue(MODEL, width, 1200);
    expect(copies().map((p) => p.position)).toEqual([[0, 0, 0], [400, 0, 0], [800, 0, 0]]);
    s().setVariableValue(MODEL, width, 100);
    expect(copies()).toHaveLength(0);
    s().setVariableValue(MODEL, width, 400);
    expect(copies()).toHaveLength(1);
    expect(copies()[0].copy).toBeUndefined();
    s().setVariableValue(MODEL, width, 2000);
    expect(copies()).toHaveLength(5);
    expect(copies()[4].copy).toBe(4);
  });

  it('a hosted opening draws the same copies, each a closed solid', () => {
    const { spaceId } = barWindow();
    const snap = snapshotObjectType(s().model, 'Bars')!;
    const type: OpeningObjectType = { id: spaceId, name: 'Bars', kind: 'window', rev: snap.rev, def: snap.def };
    const at = (width: number) => evaluateOpeningType(type, { width, height: 1200, thickness: 110 }, undefined, s().model.parameters);
    expect(at(100)).toHaveLength(0);
    expect(at(400)).toHaveLength(1);
    const five = at(2000);
    expect(five.map((p) => minX(p.mesh))).toEqual([0, 400, 800, 1200, 1600]);
    expect(new Set(five.map((p) => p.key)).size).toBe(5);
    for (const p of five) {
      expect(closedFaults(p.mesh, true)).toEqual([]);
      expect(volume(p.mesh)).toBeGreaterThan(0);
    }
  });

  it('a rotated member keeps its copies in line with it', () => {
    const { bar } = barWindow();
    s().setVariableValue(MODEL, varId('Width'), 1200);
    s().setMemberOffset(bar, 'rotation', 90);
    const pos = solidPlacements(s().model)
      .filter((p) => p.extrusionId === bar)
      .map((p) => p.position.map((v) => Math.round(v * 1000) / 1000));
    expect(pos).toEqual([[0, 0, 0], [0, 400, 0], [0, 800, 0]]);
    // The bar itself now runs along +Y from the origin: copies step along its length.
    const e = profileEdges(s().model, s().model.extrusions[bar].outerProfileId);
    const span = (k: 0 | 1) => {
      const v = e.map((ed) => Math.round(ed.start[k]));
      return Math.max(...v) - Math.min(...v);
    };
    expect([span(0), span(1)]).toEqual([20, 200]);
  });

  it('the definition hash changes when an array is added, not when a driven count changes', () => {
    s().addObjectSpace();
    const bar = drawRegion([[0, 0], [20, 0], [20, 20], [0, 20]]);
    const h0 = collectObjectDefinition(s().model, 'X')!.hash;
    s().setMemberArray(bar, {});
    const h1 = collectObjectDefinition(s().model, 'X')!.hash;
    expect(h1).not.toBe(h0);
    s().setMemberArray(bar, { count: 3 });
    const h2 = collectObjectDefinition(s().model, 'X')!.hash;
    expect(h2).not.toBe(h1); // a fixed count is part of the definition
    const n = s().addVariable(MODEL, { target: 'memberArrayCount', memberId: bar }, 'N')!;
    const h3 = collectObjectDefinition(s().model, 'X')!.hash;
    s().setVariableValue(MODEL, n, 7);
    expect(collectObjectDefinition(s().model, 'X')!.hash).toBe(h3);
    // Removing the array drops the binding; the variable stays.
    s().setMemberArray(bar, null);
    expect(s().model.memberArrays).toBeUndefined();
    expect(s().model.variables![n].bindings).toEqual([]);
  });

  it('unbinding the count bakes the driven value into the fixed count', () => {
    const { bar, bars } = barWindow();
    s().setVariableValue(MODEL, varId('Width'), 1600);
    s().unbindVariable(MODEL, bars, { target: 'memberArrayCount', memberId: bar });
    expect(s().model.memberArrays![bar].count).toBe(4);
  });

  it('a placed object carries the array: 3D placements and section jobs give one per copy', () => {
    const { bar } = barWindow();
    s().setVariableValue(MODEL, varId('Width'), 1200);
    const gid = s().placeObject();
    expect(gid).toBeTruthy();
    const m = s().model;
    const g = m.groups[gid!];
    const members = m.componentDefs[g.defId].memberIds;
    expect(members).toHaveLength(1);
    const placedBar = members[0];
    expect(placedBar).not.toBe(bar);
    expect(m.memberArrays?.[placedBar]).toMatchObject({ axis: 'x', spacing: 400 });
    expect(solidPlacements(m).filter((p) => p.groupId === gid)).toHaveLength(3);
    const jobs = gatherSectionJobs(m).filter((j) => j.solidId.startsWith(`${gid}/`));
    expect(jobs.map((j) => j.solidId)).toEqual([`${gid}/${placedBar}`, `${gid}/${placedBar}#c1`, `${gid}/${placedBar}#c2`]);
  });
});
