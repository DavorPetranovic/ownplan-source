// @vitest-environment jsdom
/**
 * Stage 12 behaviour fixes at the store (incremental scale, design section 3,
 * decision 1). The solver-side fixes (1 idempotent cells, 2 same-commit
 * settle) are checked against frozen oracles in tests/oracle; this file holds
 * the fixes that live in the store and the UI:
 *
 * - fix 3: an open glue is reported beside the link warnings (report only);
 * - fix 4: an edge push-pull goes through commit (glue, passes, history,
 *   warnings, ChangeSet), checked against the reference commit;
 * - fix 5: a Space parked with other parameter values is resolved against
 *   the current ones when it becomes active (switch, or the active Space
 *   deleted), with no undo step;
 * - fix 6: undo and redo set the link and glue warnings of the model they
 *   restore (up to stage 11 they kept the last commit's).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { StatusBar } from '@ui/StatusBar';
import { createPolygonProfile, emptyModel, pushPullEdge, resolveModel, serializeModel, splitEdgeCascade, vec2, type SceneModel } from '@core/index';
import { generateStressProject } from '@state/stress/catalog';
import { sampleModel } from '@core/sampleModel';
import { createGlue } from '@core/solver/glue';
import { glueViolations } from '@core/solver/glueViolations';
import { oracleGlueViolations } from './oracle/glueOracle';
import { glueBehindLink, slowPanel } from './oracle/fixtures';
import { withCommitEquivalence } from './helpers/commitEquivalence';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

describe('fix 3: glue behind a link is reported', () => {
  it('a parameter that moves a glued edge by its link sets glueWarnings, the status bar shows it, geometry is unchanged', () => {
    const f = glueBehindLink();
    useStore.setState({ model: f.model, history: { past: [], future: [] }, linkWarnings: null, glueWarnings: null });
    const r = withCommitEquivalence(() => {
      s().setParameterValue('P', 2200);
    });
    expect(r.mismatches).toEqual([]);
    expect(r.changed).toBe(1);
    expect(s().linkWarnings).toBeNull();
    expect(s().glueWarnings).toEqual([{ glueId: 'g', error: expect.closeTo(200, 9) }]);
    // The follower stayed where it was: the glue is reported, not moved.
    expect(s().model.edges[f.ids.cBottom]).toEqual(f.model.edges[f.ids.cBottom]);
    render(<StatusBar />);
    expect(screen.getByText(/1 open glue/)).toBeInTheDocument();
    // Setting the depth back closes it on that commit.
    s().setParameterValue('P', 2000);
    expect(s().glueWarnings).toBeNull();
  });

  it('review fix: a glue between lines that are not parallel holds when made, and still reports a link-driven move', () => {
    // The glue tool accepts any two lines and captures the gap at the follower's midpoint (detectOffset).
    const m = emptyModel();
    m.parameters.P = { id: 'P', name: 'Box A depth', value: 2000, unit: 'mm' };
    const rPid = createPolygonProfile(m, [[-500, 3000], [1500, 3000], [1500, 3100], [-500, 3100]], 'R');
    const R = m.profiles[rPid].edgeIds[0];
    const aPid = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'A');
    const aTop = m.profiles[aPid].edgeIds[2];
    const c = Math.cos(Math.PI / 6);
    const sn = Math.sin(Math.PI / 6);
    const rot = (x: number, y: number): [number, number] => [x * c - y * sn, x * sn + y * c + 1500];
    const bPid = createPolygonProfile(m, [rot(0, 0), rot(1000, 0), rot(1000, 400), rot(0, 400)], 'B');
    const bBottom = m.profiles[bPid].edgeIds[0];
    m.links.top = { id: 'top', type: 'parallelOffset', referenceEdgeId: R, dependentEdgeId: aTop, distance: 2000, distanceParameterId: 'P', side: 'right' };
    const settled = resolveModel(m);
    expect(settled.edges[aTop]).toEqual(m.edges[aTop]);
    createGlue(settled, { kind: 'edge', edgeId: aTop }, { kind: 'edge', edgeId: bBottom }, 'g');
    // Nothing moved: no open glue, from the core check and the oracle.
    expect(glueViolations(settled)).toEqual([]);
    expect(oracleGlueViolations(settled)).toEqual([]);
    useStore.setState({ model: settled, history: { past: [], future: [] }, linkWarnings: null, glueWarnings: null });
    const r = withCommitEquivalence(() => {
      // An unrelated edit commits and sets the warnings: still none.
      s().addParameter('Unrelated', 1);
      expect(s().glueWarnings).toBeNull();
      expect(s().model.edges[bBottom]).toEqual(settled.edges[bBottom]);
      // The link moves A's top 200 mm away: the glue opens by 200, reported against the oracle.
      s().setParameterValue('P', 1800);
      expect(s().glueWarnings).toEqual([{ glueId: 'g', error: expect.closeTo(200, 9) }]);
      s().setParameterValue('P', 2000);
      expect(s().glueWarnings).toBeNull();
    });
    expect(r.mismatches).toEqual([]);
    expect(r.changed).toBe(3);
  });
});

describe('fix 4: an edge push-pull goes through commit', () => {
  const load = (m: SceneModel) => useStore.setState({ model: m, history: { past: [], future: [] }, linkWarnings: null, glueWarnings: null });
  const pushPull = (edgeId: string, d: number) => {
    s().startPushPull(edgeId);
    s().setPushPullDistance(d);
    s().commitPushPull();
  };

  it('a jog push-pull is one checked commit: one undo step, the reference result, no jog left to ask', () => {
    let m = sampleModel();
    splitEdgeCascade(m, 'edge_outer_01', [3000, 0]);
    m = resolveModel(m);
    const mid = Object.values(m.edges).find((e) => e.profileId === 'outer_profile' && vec2.equals(e.start, [3000, 0], 1))!;
    splitEdgeCascade(m, mid.id, [5000, 0]);
    m = resolveModel(m);
    load(m);
    const r = withCommitEquivalence(() => pushPull(mid.id, -1000));
    // Up to stage 11 the model changed outside commit here (the harness reported it).
    expect(r.mismatches).toEqual([]);
    expect(r.changed).toBe(1);
    expect(s().history.past).toHaveLength(1);
    expect(s().history.past[0]).toBe(m);
    expect(s().pushpull).toBeNull();
    expect(s().jog).toBeNull();
    // The harness above replayed the push on a full copy with the same ids and ran the frozen
    // reference commit on it (0 mismatches). The geometry: the jog's inner connector sits 300 in.
    const out = s().model;
    const outerConn = Object.values(out.edges).find((e) => e.profileId === 'outer_profile' && vec2.equals(e.start, [3000, 0], 1))!;
    const link = Object.values(out.links).find((l) => l.referenceEdgeId === outerConn.id)!;
    expect(out.edges[link.dependentEdgeId].start[0]).toBeCloseTo(3300, 6);
    // Undo restores the model as it was.
    s().undo();
    expect(s().model).toBe(m);
  });

  it('glue now follows a pushed edge (it was skipped before)', () => {
    const m = emptyModel();
    const a = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'A');
    const b = createPolygonProfile(m, [[0, 1100], [1000, 1100], [1000, 1500], [0, 1500]], 'B');
    const aTop = m.profiles[a].edgeIds[2];
    const bBottom = m.profiles[b].edgeIds[0];
    createGlue(m, { kind: 'edge', edgeId: aTop }, { kind: 'edge', edgeId: bBottom }, 'g');
    load(m);
    // The stage 11 path: push, then a bare resolve; glue never ran, B stayed.
    const old = resolveModel(pushPullEdge(structuredClone(m), aTop, -50).model);
    expect(old.edges[bBottom].start[1]).toBe(1100);
    const r = withCommitEquivalence(() => pushPull(aTop, -50));
    expect(r.mismatches).toEqual([]);
    expect(s().model.edges[aTop].start[1]).toBeCloseTo(1050, 9);
    expect(s().model.edges[bBottom].start[1]).toBeCloseTo(1150, 9);
    expect(s().glueWarnings).toBeNull();
  });
});

describe('fix 5: resolve on Space switch', () => {
  const medium = serializeModel(generateStressProject('medium', 1));
  const param = () => Object.values(s().model.parameters).find((x) => x.name === 'Overhead cupboard depth')!;
  /** Depth (y extent) of every overhead cupboard in `m`. */
  const depths = (m: SceneModel) =>
    Object.values(m.extrusions)
      .filter((e) => e.name === 'Overhead cupboard')
      .map((e) => {
        const ys = m.profiles[e.outerProfileId].edgeIds.flatMap((id) => [m.edges[id].start[1], m.edges[id].end[1]]);
        return Math.round((Math.max(...ys) - Math.min(...ys)) * 1e6) / 1e6;
      });

  it('a switch back to a Space parked before a parameter edit shows its geometry resolved, with no undo step', () => {
    s().loadJson(medium);
    const home = s().activeSpaceId;
    const start = param().value;
    expect(new Set(depths(s().model))).toEqual(new Set([start]));
    let other = '';
    const r = withCommitEquivalence((h) => {
      h.bypass('addSpace', () => {
        other = s().addSpace('Second', '2d3d');
      });
      s().setParameterValue(param().id, start + 60);
      const parked = s().inactiveSpaceData[home];
      h.switchSpace(home);
      // Up to stage 11 the cupboards kept the parked depth until the next edit; now the
      // switch resolves them against the current parameter as a history-less commit.
      expect(s().model.parameters[param().id].value).toBe(start + 60);
      expect(new Set(depths(s().model))).toEqual(new Set([start + 60]));
      expect(new Set(depths(parked.model))).toEqual(new Set([start]));
      expect(s().history).toBe(parked.history);
      expect(s().linkWarnings).toBeNull();
      // Undo goes to the step before the switch's resolve, as the history holds it.
      h.switchSpace(other);
      h.switchSpace(home);
      expect(new Set(depths(s().model))).toEqual(new Set([start + 60]));
    });
    expect(r.mismatches).toEqual([]);
    // One resolve on the first return; the second return carried equal parameters, so no commit.
    expect(r.commits).toBe(2);
    expect(r.changed).toBe(2);
  });

  it('deleting the active Space resolves the fallback the same way', () => {
    s().loadJson(medium);
    const home = s().activeSpaceId;
    const start = param().value;
    let other = '';
    const r = withCommitEquivalence((h) => {
      h.bypass('addSpace', () => {
        other = s().addSpace('Second', '2d3d');
      });
      s().setParameterValue(param().id, start - 40);
      h.bypass('deleteSpace', () => s().deleteSpace(other));
    });
    expect(s().activeSpaceId).toBe(home);
    expect(new Set(depths(s().model))).toEqual(new Set([start - 40]));
    expect(r.mismatches).toEqual([]);
  });

  // Review fix: definition Spaces keep the stage 11 behaviour. Their parked model
  // feeds a definition hash; resolving it on entry made a plain round trip back
  // to the host rebuild every placed instance (new ids, an extra undo step).
  /** Draw a 1000-wide square from x0 in the active Space, its sides linked to a 'Width' parameter. */
  const parametricSquare = (x0: number): string => {
    s().startDrawRegion('polygon');
    for (const p of [[x0, 0], [x0 + 1000, 0], [x0 + 1000, 1000], [x0, 1000]] as [number, number][]) s().addDrawPoint(p);
    s().closeDraw();
    const ex = Object.values(s().model.extrusions)[0];
    const edges = s().model.profiles[ex.outerProfileId].edgeIds.map((id) => s().model.edges[id]);
    const left = edges.find((e) => e.start[0] === x0 && e.end[0] === x0)!;
    const right = edges.find((e) => e.start[0] === x0 + 1000 && e.end[0] === x0 + 1000)!;
    s().createParallelLink(left.id, right.id);
    const paramId = s().addParameter('Width', 1000);
    s().assignLinkParameter(Object.keys(s().model.links)[0], paramId);
    return paramId;
  };

  it.each([
    ['an object editor', 'object'],
    ['a revolve editor', 'revolve'],
  ] as const)('a round trip host -> %s -> host after a parameter edit adds no host undo step and keeps every id', (_, kind) => {
    s().loadJson(serializeModel(emptyModel()));
    const host = s().activeSpaceId;
    let editor = '';
    let paramId = '';
    if (kind === 'object') {
      s().addObjectSpace();
      editor = s().activeSpaceId;
      paramId = parametricSquare(0);
      s().placeObject();
    } else {
      editor = s().addRevolveSpace();
      paramId = parametricSquare(100);
      s().switchSpace(host);
      s().placeRevolve(editor);
    }
    if (s().activeSpaceId !== host) s().switchSpace(host);
    const placed = kind === 'object' ? Object.keys(s().model.groups).length : Object.keys(s().model.revolves).length;
    expect(placed).toBe(1);
    s().setParameterValue(paramId, 1500);
    const edited = s().model;
    const parkedEditor = s().inactiveSpaceData[editor].model;
    const steps = s().history.past.length;
    s().switchSpace(editor);
    // The editor is shown as parked (stage 11): no resolve commit replaced it.
    expect(serializeModel(s().model)).toBe(serializeModel({ ...parkedEditor, parameters: edited.parameters }));
    s().switchSpace(host);
    expect(s().history.past.length).toBe(steps);
    expect(serializeModel(s().model)).toBe(serializeModel(edited));
  });
});

describe('fix 6: warnings on undo and redo', () => {
  it('undo and redo set the warnings of the restored model (link and glue), checked against the frozen measures', () => {
    // A link warning: the slow panel's edit stops short of the cap (a 38 mm warning).
    const f = slowPanel();
    useStore.setState({ model: f.model, history: { past: [], future: [] }, linkWarnings: null, glueWarnings: null });
    const r = withCommitEquivalence((h) => {
      s().setLinkDistance('depth', 700);
      expect(s().linkWarnings?.map((w) => w.linkId)).toEqual(['depth']);
      h.undo();
      // Up to stage 11 the 38 mm warning stayed after the undo; the restored model has none.
      expect(s().linkWarnings).toBeNull();
      h.redo();
      expect(s().linkWarnings?.map((w) => w.linkId)).toEqual(['depth']);
    });
    expect(r.mismatches).toEqual([]);
    expect(r.steps).toBe(2);
  });

  it('final review: a load and a Space switch set the warnings of the model they show (the idle verify has nothing to replace)', () => {
    // Up to the final review a load and a switch cleared both lists, and the
    // idle verify put them back about a second later as a "warnings on screen
    // differ from a full measure" fix (a false missed-dependency report).
    const f = glueBehindLink();
    useStore.setState({ model: f.model, history: { past: [], future: [] }, linkWarnings: null, glueWarnings: null });
    s().setParameterValue('P', 2200);
    expect(s().glueWarnings?.map((w) => w.glueId)).toEqual(['g']);
    const saved = s().exportJson();
    useStore.setState(INITIAL_STATE, true);
    s().loadJson(saved);
    expect(s().glueWarnings?.map((w) => w.glueId)).toEqual(['g']);
    expect(s().glueWarnings).toEqual(glueViolations(s().model).length ? glueViolations(s().model) : null);
    // Park it in another Space and come back: the warning follows the model.
    const home = s().activeSpaceId;
    const other = s().addSpace('Other', '2d3d');
    s().switchSpace(other);
    expect(s().glueWarnings).toBeNull();
    s().switchSpace(home);
    expect(s().glueWarnings?.map((w) => w.glueId)).toEqual(['g']);
  });

  it('a glue warning leaves with the undo and comes back with the redo', () => {
    const f = glueBehindLink();
    useStore.setState({ model: f.model, history: { past: [], future: [] }, linkWarnings: null, glueWarnings: null });
    const r = withCommitEquivalence((h) => {
      s().setParameterValue('P', 2200);
      expect(s().glueWarnings?.map((w) => w.glueId)).toEqual(['g']);
      h.undo();
      expect(s().glueWarnings).toBeNull();
      h.redo();
      expect(s().glueWarnings?.map((w) => w.glueId)).toEqual(['g']);
    });
    expect(r.mismatches).toEqual([]);
  });
});
