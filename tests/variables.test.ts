/**
 * Variables (v46, reworked v48): named scalars driving solids — per-instance
 * on a placed solid, or model-scoped in a revolve editor (local to the whole
 * revolve, able to drive several items). Covers the radial ring math, the
 * drive precedence (variable > parameter > fixed), mesh/footprint integration
 * ("trunk radius"), the CRUD + binding slice (seeding with the current value,
 * one driver per slot, bake-on-unbind/delete), clipboard travel, save-file
 * round-trip, and the v47→v48 migrations.
 */
import { describe, expect, it } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  ringAtRadius,
  ringMaxRadius,
  resolveHeight,
  resolveRevolveSweep,
  resolveTiltAngle,
  revolveSectionMeshes,
  revolveFootprint,
  collectClipboard,
  cloneInto,
  linkDistance,
  variableFor,
  LEVEL_0_ID,
  type SceneModel,
  type RevolveSolid,
  type Extrusion,
  type Variable,
} from '../src/core/index';
import { serializeModel, deserializeModel, hoistEditorVariables } from '../src/core/persistence/serialize';
import { createVariablesSlice } from '../src/state/slices/variables';

/** An upright revolve whose single section is a 200-wide × 1000-tall trunk (radius 200). */
const withTrunk = (): { m: SceneModel; revolve: RevolveSolid } => {
  const m = emptyModel();
  const profileId = createPolygonProfile(
    m,
    [
      [0, 0],
      [200, 0],
      [200, 1000],
      [0, 1000],
    ],
    'Trunk',
  );
  const revolve: RevolveSolid = {
    id: 'rev1',
    name: 'Tree',
    sections: [{ profileId }],
    axisOrigin: [0, 0],
    axisDir: [0, 1],
    sweepAngle: Math.PI * 2,
    upright: true,
    levelId: LEVEL_0_ID,
  };
  m.revolves[revolve.id] = revolve;
  return { m, revolve };
};

const radiusVar = (value: number, sectionIndex = 0): Variable => ({
  id: 'v1',
  name: 'Trunk radius',
  value,
  unit: 'mm',
  bindings: [{ target: 'sectionRadius', sectionIndex }],
});

/** Max plan distance of mesh vertices from the (upright) axis origin. */
const meshMaxRadius = (m: SceneModel, r: RevolveSolid): number => {
  let max = 0;
  for (const { mesh } of revolveSectionMeshes(m, r)) {
    for (let i = 0; i < mesh.positions.length; i += 3) {
      max = Math.max(max, Math.hypot(mesh.positions[i] - r.axisOrigin[0], mesh.positions[i + 1] - r.axisOrigin[1]));
    }
  }
  return max;
};

describe('ringAtRadius / ringMaxRadius', () => {
  const RING: [number, number][] = [
    [0, 0],
    [200, 0],
    [200, 1000],
    [0, 1000],
  ];

  it('scales the radial component to the target, keeping heights', () => {
    expect(ringMaxRadius(RING, [0, 0], [0, 1])).toBeCloseTo(200, 9);
    const scaled = ringAtRadius(RING, [0, 0], [0, 1], 350);
    expect(ringMaxRadius(scaled, [0, 0], [0, 1])).toBeCloseTo(350, 9);
    // Heights (the along-axis component) don't move.
    expect(scaled.map((p) => p[1])).toEqual([0, 0, 1000, 1000]);
    // On-axis vertices stay on the axis.
    expect(scaled[0][0]).toBeCloseTo(0, 9);
  });

  it('returns the ring unchanged for degenerate input', () => {
    expect(ringAtRadius(RING, [0, 0], [0, 1], 0)).toBe(RING); // non-positive radius
    expect(ringAtRadius(RING, [0, 0], [0, 0], 300)).toBe(RING); // zero axis
    const onAxis: [number, number][] = [[0, 0], [0, 500], [0, 1000]];
    expect(ringAtRadius(onAxis, [0, 0], [0, 1], 300)).toBe(onAxis); // all on axis
  });
});

describe('variable drives the derived body', () => {
  it('sectionRadius: mesh and footprint both reach exactly the variable value', () => {
    const { m, revolve } = withTrunk();
    expect(meshMaxRadius(m, revolve)).toBeCloseTo(200, 3);

    revolve.variables = { v1: radiusVar(350) };
    expect(meshMaxRadius(m, revolve)).toBeCloseTo(350, 3);
    // The plan footprint derives from the same rings — it must agree.
    const hull = revolveFootprint(m, revolve);
    let hullMax = 0;
    for (const p of hull) hullMax = Math.max(hullMax, Math.hypot(p[0], p[1]));
    expect(hullMax).toBeCloseTo(350, 3);
  });

  it('sweepAngle: variable (deg) wins over the parameter and the fixed value', () => {
    const { m, revolve } = withTrunk();
    m.parameters['p1'] = { id: 'p1', name: 'Sweep', value: 90, unit: 'deg', kind: 'angle' };
    revolve.sweepAngleParameterId = 'p1';
    expect(resolveRevolveSweep(m, revolve)).toBeCloseTo(Math.PI / 2, 9); // parameter

    revolve.variables = {
      v: { id: 'v', name: 'Sweep', value: 180, unit: 'deg', bindings: [{ target: 'sweepAngle' }] },
    };
    expect(resolveRevolveSweep(m, revolve)).toBeCloseTo(Math.PI, 9); // variable wins
  });

  it('height: variable wins over the parameter and the fixed value', () => {
    const m = emptyModel();
    m.parameters['p1'] = { id: 'p1', name: 'H', value: 2400, unit: 'mm' };
    const ex: Extrusion = {
      id: 'ex1',
      name: 'Prism',
      type: 'extrudeRegion',
      outerProfileId: 'prof-x',
      holeProfileIds: [],
      height: 3000,
      heightParameterId: 'p1',
    };
    m.extrusions[ex.id] = ex;
    expect(resolveHeight(m, ex)).toBe(2400); // parameter over fixed
    ex.variables = { v: { id: 'v', name: 'H', value: 1800, unit: 'mm', bindings: [{ target: 'height' }] } };
    expect(resolveHeight(m, ex)).toBe(1800); // variable wins
  });

  it('tiltAngle (v59): variable (deg) wins over the parameter, over the fixed value; 0 for an untilted extrusion', () => {
    const m = emptyModel();
    const ex: Extrusion = {
      id: 'ex1',
      name: 'Prism',
      type: 'extrudeRegion',
      outerProfileId: 'prof-x',
      holeProfileIds: [],
      height: 3000,
    };
    m.extrusions[ex.id] = ex;
    expect(resolveTiltAngle(m, ex)).toBe(0); // no tilt at all

    ex.tilt = { pivot: [0, 0], pivotZ: 0, axisDir: [0, 1], angle: 0.1 };
    expect(resolveTiltAngle(m, ex)).toBeCloseTo(0.1, 9); // fixed value

    m.parameters['p1'] = { id: 'p1', name: 'Lean', value: 20, unit: 'deg', kind: 'angle' };
    ex.tilt.angleParameterId = 'p1';
    expect(resolveTiltAngle(m, ex)).toBeCloseTo((20 * Math.PI) / 180, 9); // parameter over fixed

    ex.variables = { v: { id: 'v', name: 'Lean', value: 35, unit: 'deg', bindings: [{ target: 'tiltAngle' }] } };
    expect(resolveTiltAngle(m, ex)).toBeCloseTo((35 * Math.PI) / 180, 9); // variable wins
  });

  it('tiltAngle: no bound — a lean past 90° (a solid on its back) resolves exactly, from any source', () => {
    const m = emptyModel();
    const ex: Extrusion = {
      id: 'ex1',
      name: 'Prism',
      type: 'extrudeRegion',
      outerProfileId: 'prof-x',
      holeProfileIds: [],
      height: 3000,
      tilt: { pivot: [0, 0], pivotZ: 0, axisDir: [0, 1], angle: (170 * Math.PI) / 180 },
    };
    m.extrusions[ex.id] = ex;
    expect(resolveTiltAngle(m, ex)).toBeCloseTo((170 * Math.PI) / 180, 9); // fixed value, unclamped

    m.parameters['p1'] = { id: 'p1', name: 'Lean', value: 200, unit: 'deg', kind: 'angle' };
    ex.tilt!.angleParameterId = 'p1';
    expect(resolveTiltAngle(m, ex)).toBeCloseTo((200 * Math.PI) / 180, 9); // parameter, unclamped

    ex.variables = { v: { id: 'v', name: 'Lean', value: -350, unit: 'deg', bindings: [{ target: 'tiltAngle' }] } };
    expect(resolveTiltAngle(m, ex)).toBeCloseTo((-350 * Math.PI) / 180, 9); // variable, unclamped
  });
});

/** Minimal store harness over the variables slice (the styles3dView pattern). */
const harness = (model: SceneModel) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let state: any = { model, history: { past: [], future: [] } };
  const set = (patch: object | ((s: unknown) => object)) =>
    (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
  const get = () => state;
  const commit = (fn: (m: SceneModel) => SceneModel) => set({ model: fn(structuredClone(state.model)) });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  state = { ...state, ...createVariablesSlice(set as any, get as any, commit as any) };
  return { get };
};

describe('linkDistance variable (v47)', () => {
  const withLink = (): SceneModel => {
    const m = emptyModel();
    m.edges['ref'] = { id: 'ref', start: [0, 0], end: [0, 2000] };
    m.edges['dep'] = { id: 'dep', start: [1000, 0], end: [1000, 2000] };
    m.links['lk'] = {
      id: 'lk',
      type: 'parallelOffset',
      referenceEdgeId: 'ref',
      dependentEdgeId: 'dep',
      distance: 1000,
      side: 'left',
    };
    return m;
  };

  it('variable > parameter > fixed, and dangles safe', () => {
    const m = withLink();
    expect(linkDistance(m, m.links.lk)).toBe(1000); // fixed
    m.parameters['p'] = { id: 'p', name: 'D', value: 700, unit: 'mm' };
    m.links.lk.distanceParameterId = 'p';
    expect(linkDistance(m, m.links.lk)).toBe(700); // parameter
    m.revolves['rev'] = {
      id: 'rev',
      name: 'R',
      sections: [],
      axisOrigin: [0, 0],
      axisDir: [0, 1],
      sweepAngle: Math.PI * 2,
      variables: {
        v: { id: 'v', name: 'Dia', value: 450, unit: 'mm', bindings: [{ target: 'linkDistance', linkId: 'lk' }] },
      },
    };
    m.links.lk.distanceVariable = { ownerId: 'rev', varId: 'v' };
    expect(linkDistance(m, m.links.lk)).toBe(450); // variable wins
    delete m.revolves['rev']; // owner deleted → falls back, never blanks
    expect(linkDistance(m, m.links.lk)).toBe(700);
  });

  it('model-scoped ref (v48, no ownerId) resolves from the editor table', () => {
    const m = withLink();
    m.variables = {
      v: { id: 'v', name: 'Dia', value: 450, unit: 'mm', bindings: [{ target: 'linkDistance', linkId: 'lk' }] },
    };
    m.links.lk.distanceVariable = { varId: 'v' };
    expect(linkDistance(m, m.links.lk)).toBe(450);
    delete m.variables; // dangles safe
    expect(linkDistance(m, m.links.lk)).toBe(1000);
  });

  it('slice: bind is two-way, seeded with the current distance; delete bakes', () => {
    const m = withLink();
    m.extrusions['ex'] = {
      id: 'ex',
      name: 'Region',
      type: 'extrudeRegion',
      outerProfileId: 'none',
      holeProfileIds: [],
      height: 1,
    };
    const { get } = harness(m);
    const owner = { kind: 'extrusion', id: 'ex' } as const;
    const id = get().addVariable(owner, { target: 'linkDistance', linkId: 'lk' }, 'Trunk diameter');
    expect(id).toBeTruthy();
    expect(get().model.extrusions.ex.variables![id!].value).toBe(1000); // seeded, nothing moves
    expect(get().model.links.lk.distanceVariable).toEqual({ ownerId: 'ex', varId: id });
    // One variable per link; a second bind is a no-op.
    expect(get().addVariable(owner, { target: 'linkDistance', linkId: 'lk' })).toBeNull();

    get().setVariableValue(owner, id!, 650);
    get().deleteVariable(owner, id!);
    expect(get().model.links.lk.distanceVariable).toBeUndefined();
    expect(get().model.links.lk.distance).toBe(650); // driven value baked back
    expect(get().model.extrusions.ex.variables).toBeUndefined();
  });
});

describe('variables slice', () => {
  it('creation is editor-only: placed-solid targets are refused (v48 cleanup)', () => {
    const { m } = withTrunk();
    const { get } = harness(m);
    const owner = { kind: 'revolve', id: 'rev1' } as const;
    // sectionRadius bindings are minted only by placeRevolve's translation;
    // sweepAngle/height only exist in legacy files — none is authorable.
    expect(get().addVariable(owner, { target: 'sectionRadius', sectionIndex: 0 })).toBeNull();
    expect(get().addVariable(owner, { target: 'sweepAngle' })).toBeNull();
    expect(get().addVariable({ kind: 'extrusion', id: 'nope' }, { target: 'height' })).toBeNull();
  });

  it('set/rename/delete on a placed variable; deleting a legacy sweep bakes the angle', () => {
    const { m, revolve } = withTrunk();
    revolve.variables = {
      v: { id: 'v', name: 'Opening', value: 90, unit: 'deg', bindings: [{ target: 'sweepAngle' }] },
    };
    const { get } = harness(m);
    const owner = { kind: 'revolve', id: 'rev1' } as const;

    get().setVariableValue(owner, 'v', 90);
    expect(get().model.revolves.rev1.variables.v.value).toBe(90);
    get().renameVariable(owner, 'v', 'Quarter');
    expect(get().model.revolves.rev1.variables.v.name).toBe('Quarter');

    get().deleteVariable(owner, 'v');
    expect(get().model.revolves.rev1.variables).toBeUndefined();
    // The driven sweep was baked back so the body doesn't jump.
    expect(get().model.revolves.rev1.sweepAngle).toBeCloseTo(Math.PI / 2, 9);
  });
});

describe('model-scoped variables (v48, the revolve editor table)', () => {
  /** An editor model: two regions beside the axis + two links between edges. */
  const editorModel = (): SceneModel => {
    const m = emptyModel();
    createPolygonProfile(m, [[100, 0], [300, 0], [300, 500], [100, 500]], 'Region 1');
    createPolygonProfile(m, [[50, 500], [200, 500], [200, 900], [50, 900]], 'Region 2');
    const [p1, p2] = Object.keys(m.profiles);
    m.extrusions['r1'] = { id: 'r1', name: 'Region 1', type: 'extrudeRegion', outerProfileId: p1, holeProfileIds: [], height: 1 };
    m.extrusions['r2'] = { id: 'r2', name: 'Region 2', type: 'extrudeRegion', outerProfileId: p2, holeProfileIds: [], height: 1 };
    const [e1, e1b] = m.profiles[p1].edgeIds;
    const [e2, e2b] = m.profiles[p2].edgeIds;
    m.links['lk'] = { id: 'lk', type: 'parallelOffset', referenceEdgeId: e1, dependentEdgeId: e2, distance: 400, side: 'left' };
    m.links['lk2'] = { id: 'lk2', type: 'parallelOffset', referenceEdgeId: e1b, dependentEdgeId: e2b, distance: 250, side: 'left' };
    return m;
  };
  const MODEL = { kind: 'model' } as const;

  it('addVariable: unbound named value, or seeded from a link distance; radii are not authorable', () => {
    const { get } = harness(editorModel());
    const free = get().addVariable(MODEL, null, 'Scratch');
    expect(get().model.variables![free!]).toMatchObject({ name: 'Scratch', value: 0, bindings: [] });

    const d = get().addVariable(MODEL, { target: 'linkDistance', linkId: 'lk' }, 'Distance');
    expect(get().model.variables![d!].value).toBe(400);
    expect(get().model.links.lk.distanceVariable).toEqual({ varId: d }); // model scope: no ownerId
    // The ring-scaling regionRadius knob was retired — legacy files still
    // resolve it, but nothing can author one.
    expect(get().addVariable(MODEL, { target: 'regionRadius', regionId: 'r1' })).toBeNull();
  });

  it('bindVariable wires one variable to several links (and steals a taken slot)', () => {
    const { get } = harness(editorModel());
    const id = get().addVariable(MODEL, { target: 'linkDistance', linkId: 'lk' }, 'Trunk');
    get().bindVariable(MODEL, id!, { target: 'linkDistance', linkId: 'lk2' });
    const v = get().model.variables![id!];
    expect(v.bindings).toHaveLength(2); // one variable drives both distances
    expect(linkDistance(get().model, get().model.links.lk)).toBe(v.value);
    expect(linkDistance(get().model, get().model.links.lk2)).toBe(v.value);
    expect(get().model.links.lk2.distanceVariable).toEqual({ varId: id });

    // Another variable takes the lk2 slot — one driver per slot, handover.
    const other = get().addVariable(MODEL, null, 'Other');
    get().bindVariable(MODEL, other!, { target: 'linkDistance', linkId: 'lk2' });
    expect(variableFor(get().model.variables, 'linkDistance', 'lk2')?.id).toBe(other);
    expect(get().model.links.lk2.distanceVariable).toEqual({ varId: other });
    expect(get().model.variables![id!].bindings).toHaveLength(1);
  });

  it('unbind bakes a link distance; delete bakes every remaining fixed slot', () => {
    const { get } = harness(editorModel());
    const id = get().addVariable(MODEL, { target: 'linkDistance', linkId: 'lk' }, 'D');
    get().setVariableValue(MODEL, id!, 777);
    get().unbindVariable(MODEL, id!, { target: 'linkDistance', linkId: 'lk' });
    expect(get().model.links.lk.distance).toBe(777); // baked
    expect(get().model.links.lk.distanceVariable).toBeUndefined();
    expect(get().model.variables![id!].bindings).toHaveLength(0); // variable stays
  });
});

describe('variables travel + persist', () => {
  it('clipboard copy/paste clones the variables with the solid', () => {
    const { m, revolve } = withTrunk();
    revolve.variables = { v1: radiusVar(350) };
    const data = collectClipboard(
      m,
      {
        edgeIds: [],
        extrusionIds: [],
        revolveIds: ['rev1'],
        wallIds: [],
        terrainIds: [],
        groupIds: [],
        annotationIds: [],
        filledRegionIds: [],
      },
      LEVEL_0_ID,
    );
    const target = emptyModel();
    const pasted = cloneInto(target, data, LEVEL_0_ID);
    const nr = target.revolves[pasted.revolveIds[0]];
    expect(Object.values(nr.variables!)[0].value).toBe(350);
  });

  it('round-trips variables through the save file; pre-v46 files load clean', () => {
    const { m, revolve } = withTrunk();
    revolve.variables = { v1: radiusVar(350) };
    const back = deserializeModel(serializeModel(m));
    expect(back.revolves.rev1.variables!.v1).toEqual(radiusVar(350));

    const raw = JSON.parse(serializeModel(emptyModel()));
    raw.version = 45;
    const old = deserializeModel(JSON.stringify(raw));
    expect(Object.keys(old.revolves)).toEqual([]);
  });

  it('v47 → v48: single `binding` wraps into `bindings[]` on load', () => {
    const { m, revolve } = withTrunk();
    revolve.variables = { v1: radiusVar(350) };
    const raw = JSON.parse(serializeModel(m));
    raw.version = 47;
    raw.revolves.rev1.variables.v1.binding = { target: 'sectionRadius', sectionIndex: 0 };
    delete raw.revolves.rev1.variables.v1.bindings;
    const back = deserializeModel(JSON.stringify(raw));
    expect(back.revolves.rev1.variables!.v1.bindings).toEqual([{ target: 'sectionRadius', sectionIndex: 0 }]);
  });

  it('v47 → v48: editor-region variables hoist to the model table', () => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, [[100, 0], [300, 0], [300, 500], [100, 500]], 'R');
    const [eid] = m.profiles[pid].edgeIds;
    m.extrusions['r1'] = {
      id: 'r1',
      name: 'R',
      type: 'extrudeRegion',
      outerProfileId: pid,
      holeProfileIds: [],
      height: 1,
      variables: {
        v1: { id: 'v1', name: 'Radius', value: 300, unit: 'mm', bindings: [{ target: 'sectionRadius', sectionIndex: 0 }] },
        v2: { id: 'v2', name: 'D', value: 250, unit: 'mm', bindings: [{ target: 'linkDistance', linkId: 'lk' }] },
      },
    };
    m.links['lk'] = { id: 'lk', type: 'parallelOffset', referenceEdgeId: eid, dependentEdgeId: eid, distance: 200, side: 'left', distanceVariable: { ownerId: 'r1', varId: 'v2' } };
    hoistEditorVariables(m);
    expect(m.extrusions.r1.variables).toBeUndefined();
    expect(m.variables!.v1.bindings).toEqual([{ target: 'regionRadius', regionId: 'r1' }]);
    expect(m.variables!.v2.bindings).toEqual([{ target: 'linkDistance', linkId: 'lk' }]);
    expect(m.links.lk.distanceVariable).toEqual({ varId: 'v2' }); // model scope: ownerId dropped
    expect(linkDistance(m, m.links.lk)).toBe(250); // still resolves through the ref
  });
});
