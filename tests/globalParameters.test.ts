// @vitest-environment jsdom
/**
 * Parameters go project-global (v58, dev-note design discussion 2026-07-15):
 * one shared `Parameter` table usable from any Space, with a `[Space]` suffix
 * disambiguating provenance when shown away from home. Covers the three sync
 * points (Space activation, save, load-time migration), the two included
 * side-fixes (object-placement no longer strips `*ParameterId`, `deleteParameter`
 * checks every binding site), and the pure `parameterOriginSuffix` label helper.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  emptyModel,
  profileEdges,
  parameterOriginSuffix,
  type Parameter,
  type SceneModel,
} from '@core/index';
import { mergeGlobalParameters } from '../src/core/persistence/serialize';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();

const drawRegion = (pts: [number, number][]): string => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  const added = Object.keys(s().model.extrusions).filter((id) => !before.has(id));
  expect(added).toHaveLength(1);
  return added[0];
};

// --- migration: mergeGlobalParameters -------------------------------------

describe('mergeGlobalParameters (v57→v58 migration)', () => {
  it('unions two Spaces\' parameter tables, auto-suffixing a name collision, preserving both ids and values', () => {
    const a = emptyModel();
    a.parameters['p1'] = { id: 'p1', name: 'Height', value: 3000, unit: 'mm' };
    const b = emptyModel();
    b.parameters['p2'] = { id: 'p2', name: 'Height', value: 2400, unit: 'mm' }; // same NAME, different id+value
    const models: Record<string, SceneModel> = { spaceA: a, spaceB: b };

    mergeGlobalParameters(models, ['spaceA', 'spaceB']);

    // Both ids survive — no silent merge/drop (the user's explicit call).
    expect(Object.keys(models.spaceA.parameters).sort()).toEqual(['p1', 'p2']);
    // Every Space ends up with the SAME merged table.
    expect(models.spaceB.parameters).toBe(models.spaceA.parameters);
    // First occurrence keeps its name; the second is auto-suffixed.
    expect(models.spaceA.parameters['p1'].name).toBe('Height');
    expect(models.spaceA.parameters['p2'].name).toBe('Height (2)');
    // Values are untouched — this is a rename-only disambiguation, not a merge.
    expect(models.spaceA.parameters['p1'].value).toBe(3000);
    expect(models.spaceA.parameters['p2'].value).toBe(2400);
    // Origin back-filled from whichever Space each was found in.
    expect(models.spaceA.parameters['p1'].originSpaceId).toBe('spaceA');
    expect(models.spaceA.parameters['p2'].originSpaceId).toBe('spaceB');
  });

  it('is idempotent — re-running on an already-merged/consistent set is a no-op', () => {
    const a = emptyModel();
    a.parameters['p1'] = { id: 'p1', name: 'Width', value: 500, unit: 'mm', originSpaceId: 'spaceA' };
    const b = emptyModel();
    b.parameters['p1'] = { id: 'p1', name: 'Width', value: 500, unit: 'mm', originSpaceId: 'spaceA' };
    const models: Record<string, SceneModel> = { spaceA: a, spaceB: b };

    mergeGlobalParameters(models, ['spaceA', 'spaceB']);
    expect(Object.keys(models.spaceA.parameters)).toEqual(['p1']);
    expect(models.spaceA.parameters['p1'].name).toBe('Width'); // NOT suffixed — same id, not a collision
  });

  it('three-way name collision suffixes each subsequent occurrence distinctly', () => {
    const a = emptyModel();
    a.parameters['p1'] = { id: 'p1', name: 'Radius', value: 100, unit: 'mm' };
    const b = emptyModel();
    b.parameters['p2'] = { id: 'p2', name: 'Radius', value: 200, unit: 'mm' };
    const c = emptyModel();
    c.parameters['p3'] = { id: 'p3', name: 'Radius', value: 300, unit: 'mm' };
    const models: Record<string, SceneModel> = { a, b, c };

    mergeGlobalParameters(models, ['a', 'b', 'c']);
    expect(models.a.parameters['p1'].name).toBe('Radius');
    expect(models.a.parameters['p2'].name).toBe('Radius (2)');
    expect(models.a.parameters['p3'].name).toBe('Radius (3)');
  });
});

// --- store sync: Space activation ------------------------------------------

describe('parameters carry across Space activation (addSpace / switchSpace / deleteSpace)', () => {
  it('a brand-new Space sees the existing parameter set immediately, not empty', () => {
    const id = s().addParameter('Height', 3000);
    const newSpaceId = s().addSpace('New Space', '2d3d');
    expect(s().activeSpaceId).toBe(newSpaceId);
    expect(s().model.parameters[id]?.name).toBe('Height');
  });

  it('switchSpace refreshes a parked (possibly stale) Space with the current set on activation', () => {
    const source = s().activeSpaceId;
    const revolveId = s().addRevolveSpace(); // a second Space, parked once we switch away
    s().switchSpace(source);
    // Created AFTER leaving the revolve editor — it never visited there.
    const id = s().addParameter('Diameter', 150);
    s().switchSpace(revolveId);
    expect(s().activeSpaceId).toBe(revolveId);
    expect(s().model.parameters[id]?.name).toBe('Diameter');
  });

  it('deleting the active Space carries its current parameters onto the fallback, even when the fallback\'s own parked copy is stale', () => {
    // sourceId's PARKED copy must never get a chance to refresh via switchSpace
    // (that would confound this test with the switchSpace fix) — leave sourceId
    // exactly once, add the parameter only in the new Space, then delete that
    // Space without ever switching back first. Only deleteSpace's own
    // carry-forward can make the fallback correct here.
    const sourceId = s().activeSpaceId;
    const newId = s().addSpace('Temp', '2d3d'); // parks sourceId's CURRENT (parameter-less) model
    expect(s().activeSpaceId).toBe(newId);
    const id = s().addParameter('Thickness', 200); // only on newId's live model
    s().deleteSpace(newId); // active Space deleted — falls back without a prior switch to sourceId
    expect(s().activeSpaceId).toBe(sourceId);
    expect(s().model.parameters[id]?.name).toBe('Thickness');
  });
});

describe('per-Space undo is unaffected by cross-Space parameter carry (accepted behaviour)', () => {
  it('undoing a rename in Space B reverts B\'s own history correctly, even after visiting A in between', () => {
    const spaceA = s().activeSpaceId;
    const spaceB = s().addRevolveSpace();
    const id = s().addParameter('Radius', 100);
    s().renameParameter(id, 'Trunk Radius'); // committed in B's own history
    s().switchSpace(spaceA);
    s().switchSpace(spaceB);
    expect(s().model.parameters[id]?.name).toBe('Trunk Radius'); // carried correctly
    s().undo(); // undoes B's OWN last commit (the rename) — per-Space undo, unchanged
    expect(s().model.parameters[id]?.name).toBe('Radius');
  });
});

// --- save: exportJson --------------------------------------------------------

describe('exportJson keeps every Space consistent regardless of navigation history', () => {
  it('a parameter added in the active Space appears in a parked Space\'s exported model, without ever visiting it', () => {
    const parkedId = s().addRevolveSpace();
    const activeId = s().activeSpaceId;
    s().switchSpace(activeId === parkedId ? Object.keys(s().spaces)[0] : activeId); // ensure parkedId is inactive
    const id = s().addParameter('Height', 3000);
    const json = JSON.parse(s().exportJson());
    expect(json.models[parkedId].parameters[id]?.name).toBe('Height');
  });
});

// --- side-fix 1: object placement no longer strips parameter refs -----------

describe('object placement keeps parameter bindings (cloneMembersInto no longer strips *ParameterId)', () => {
  it('a link bound to a parameter keeps that binding after Place Object', () => {
    s().addObjectSpace();
    const ex = drawRegion([[0, 0], [1000, 0], [1000, 1000], [0, 1000]]);
    const edges = profileEdges(s().model, s().model.extrusions[ex].outerProfileId);
    const left = edges.find((e) => e.start[0] === 0 && e.end[0] === 0)!;
    const right = edges.find((e) => e.start[0] === 1000 && e.end[0] === 1000)!;
    s().createParallelLink(left.id, right.id);
    const linkId = Object.keys(s().model.links)[0];
    const paramId = s().addParameter('Width', 1000);
    s().assignLinkParameter(linkId, paramId);

    s().placeObject();

    const placedLink = Object.values(s().model.links).find((l) => l.distanceParameterId === paramId);
    expect(placedLink).toBeDefined();
  });
});

// --- side-fix 2: deleteParameter's widened "in use" guard --------------------

describe('deleteParameter blocks deletion for every binding site, not just link/extrusion/edge', () => {
  const setup = (
    patch: (m: SceneModel, paramId: string) => void,
  ): { id: string; clear: () => void } => {
    const id = s().addParameter('Shared', 300);
    const m = structuredClone(s().model);
    patch(m, id);
    useStore.setState({ model: m });
    return {
      id,
      clear: () => {
        const cleared = structuredClone(s().model);
        patch(cleared, undefined as unknown as string); // re-run with no id to clear the field
        useStore.setState({ model: cleared });
      },
    };
  };

  it('wall thickness blocks delete until reassigned', () => {
    const wId = 'wall_test';
    const { id } = setup((m, paramId) => {
      m.walls[wId] = { id: wId, name: 'W', baseline: [[0, 0], [1000, 0]], justification: 'center', ...(paramId ? { thicknessParameterId: paramId } : {}) };
    });
    s().deleteParameter(id);
    expect(s().model.parameters[id]).toBeDefined();
    s().setWallThicknessParameter(wId, null);
    s().deleteParameter(id);
    expect(s().model.parameters[id]).toBeUndefined();
  });

  it('fillet radius blocks delete until reassigned', () => {
    const fId = 'fillet_test';
    const { id } = setup((m, paramId) => {
      m.filletLinks = {
        ...(m.filletLinks ?? {}),
        [fId]: { id: fId, type: 'fillet', arcEdgeId: 'e1', edge1Id: 'e2', end1: 'start', edge2Id: 'e3', end2: 'start', ...(paramId ? { radiusParameterId: paramId } : {}) },
      };
    });
    s().deleteParameter(id);
    expect(s().model.parameters[id]).toBeDefined();
    s().assignFilletParameter(fId, null);
    s().deleteParameter(id);
    expect(s().model.parameters[id]).toBeUndefined();
  });

  it('line-glue gap blocks delete until reassigned', () => {
    const gId = 'glue_test';
    const { id } = setup((m, paramId) => {
      m.glues[gId] = { id: gId, type: 'line', a: { kind: 'edge', edgeId: 'e2' }, b: { kind: 'edge', edgeId: 'e3' }, gap: 0, sideA: 'left', sideB: 'right', ...(paramId ? { gapParameterId: paramId } : {}) };
    });
    s().deleteParameter(id);
    expect(s().model.parameters[id]).toBeDefined();
    // No dedicated UI action to clear a glue's gapParameterId — patch directly.
    const m2 = structuredClone(s().model);
    delete (m2.glues[gId] as { gapParameterId?: string }).gapParameterId;
    useStore.setState({ model: m2 });
    s().deleteParameter(id);
    expect(s().model.parameters[id]).toBeUndefined();
  });

  it('revolve sweep-angle parameter blocks delete until reassigned', () => {
    const rId = 'revolve_test';
    const { id } = setup((m, paramId) => {
      m.revolves[rId] = { id: rId, name: 'R', sections: [], axisOrigin: [0, 0], axisDir: [0, 1], sweepAngle: Math.PI, ...(paramId ? { sweepAngleParameterId: paramId } : {}) };
    });
    s().deleteParameter(id);
    expect(s().model.parameters[id]).toBeDefined();
    s().setRevolveSweepParameter(rId, null);
    s().deleteParameter(id);
    expect(s().model.parameters[id]).toBeUndefined();
  });

  it('tilt angle parameter (v59) blocks delete until reassigned', () => {
    const exId = 'ex_test';
    const { id } = setup((m, paramId) => {
      m.extrusions[exId] = {
        id: exId,
        name: 'Solid',
        type: 'extrudeRegion',
        outerProfileId: 'prof-x',
        holeProfileIds: [],
        height: 3000,
        tilt: { pivot: [0, 0], pivotZ: 0, axisDir: [0, 1], angle: 0.2, ...(paramId ? { angleParameterId: paramId } : {}) },
      };
    });
    s().deleteParameter(id);
    expect(s().model.parameters[id]).toBeDefined();
    // No dedicated UI action to clear just angleParameterId — patch directly
    // (setExtrusionTilt replaces the whole hinge, matching the line-glue case above).
    const m2 = structuredClone(s().model);
    delete m2.extrusions[exId].tilt!.angleParameterId;
    useStore.setState({ model: m2 });
    s().deleteParameter(id);
    expect(s().model.parameters[id]).toBeUndefined();
  });

  it('reference-plane offset blocks delete until reassigned', () => {
    const id = s().addParameter('Shared', 300);
    const planeId = s().addReferencePlane('z', 0)!;
    expect(planeId).toBeTruthy();
    s().assignPlaneParameter(planeId, id);
    s().deleteParameter(id);
    expect(s().model.parameters[id]).toBeDefined();
    s().assignPlaneParameter(planeId, null);
    s().deleteParameter(id);
    expect(s().model.parameters[id]).toBeUndefined();
  });
});

// --- parameterOriginSuffix (pure) --------------------------------------------

describe('parameterOriginSuffix', () => {
  const p = (originSpaceId?: string): Parameter => ({ id: 'p1', name: 'Height', value: 100, unit: 'mm', originSpaceId });

  it('returns "" when the parameter has no origin (predates v58)', () => {
    expect(parameterOriginSuffix(p(undefined), 'spaceA', () => 'Whatever')).toBe('');
  });

  it('returns "" when viewed from its own origin Space', () => {
    expect(parameterOriginSuffix(p('spaceA'), 'spaceA', (id) => (id === 'spaceA' ? 'Model' : undefined))).toBe('');
  });

  it('returns " [Name]" when viewed from a different Space', () => {
    expect(parameterOriginSuffix(p('spaceA'), 'spaceB', (id) => (id === 'spaceA' ? 'Revolve 1' : undefined))).toBe(' [Revolve 1]');
  });

  it('returns "" when the origin Space no longer exists (dangling id, no cleanup needed)', () => {
    expect(parameterOriginSuffix(p('deletedSpace'), 'spaceB', () => undefined)).toBe('');
  });
});
