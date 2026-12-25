/**
 * Synthetic solver fixtures (incremental scale, stage 3): small models that
 * each isolate one ordering or convergence behaviour of today's commit, so the
 * later solver stages (cells, cone solve, idempotent cells) are checked
 * against today's outputs on exactly the cases where a partial recompute
 * could drift.
 *
 * The three order cases of the design (section 3, "Behaviour fixes"):
 *   1. a rigid link whose reference is healed after the link loop lags one
 *      commit (`healedRigidReference`);
 *   2. glue runs before the solver, so a link-driven move leaves its glue
 *      partner behind (`glueBehindLink`);
 *   3. a link whose reference is a member edge that repositionMembers moves
 *      after the solver lags one commit (`memberEdgeReference`).
 * Plus the convergence cases: a legacy two-link cycle that never settles
 * (`oscillatingCycle`), a slowly converging cell (`slowPanel`), a loose edge
 * snapped onto a pinned corner and off it again (`snapOntoPinnedCorner`), and
 * a shared component def whose instances carry different values
 * (`sharedDefConflict`).
 *
 * Each builder returns the model as drawn, already satisfying its links (the
 * oscillating cycle excepted, which never settles), plus the edit that
 * exercises it, as a draft transform.
 */
import { createOpenPathProfile, createPolygonProfile, emptyModel, type Edge, type Id, type SceneModel } from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { signedOffset } from '@core/geometry/offset';
import { createGlue } from '@core/solver/glue';

export interface SolverFixture {
  name: string;
  model: SceneModel;
  /** The edit that exercises the case (mutates the draft, as a commit transform does). */
  edit: (draft: SceneModel) => SceneModel;
  /** Ids the tests read. */
  ids: Record<string, Id>;
}

const rectPts = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

/** Edge ids of a CCW rectangle profile: bottom, right, top, left. */
const box = (m: SceneModel, x0: number, y0: number, x1: number, y1: number, name: string): { pid: Id; e: Id[] } => {
  const pid = createPolygonProfile(m, rectPts(x0, y0, x1, y1), name);
  const exId = `ex_${pid}`;
  m.extrusions[exId] = { id: exId, name, type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 100 };
  return { pid, e: [...m.profiles[pid].edgeIds] };
};

const sideOf = (ref: Edge, p: Vec2): 'left' | 'right' => (signedOffset({ start: ref.start, end: ref.end }, p) >= 0 ? 'left' : 'right');
const mid = (e: Edge): Vec2 => [(e.start[0] + e.end[0]) / 2, (e.start[1] + e.end[1]) / 2];

const line = (m: SceneModel, a: Vec2, b: Vec2, name: string): Id => m.profiles[createOpenPathProfile(m, [a, b], name)].edgeIds[0];

/**
 * Case 1: box A's top edge follows a reference line R at a parameter distance;
 * a rigid link holds box B's bottom edge from A's right edge. Moving A's top
 * up 1000 lengthens A's right edge only in corner healing, after the link
 * loop, so B lands 500 short and catches up on the next commit.
 */
export const healedRigidReference = (): SolverFixture => {
  const m = emptyModel();
  m.parameters.P = { id: 'P', name: 'Box A depth', value: 2000, unit: 'mm' };
  const R = line(m, [-500, 3000], [1500, 3000], 'R');
  const A = box(m, 0, 0, 1000, 1000, 'A');
  const B = box(m, 1500, 400, 2500, 600, 'B');
  m.links.top = { id: 'top', type: 'parallelOffset', referenceEdgeId: R, dependentEdgeId: A.e[2], distance: 2000, distanceParameterId: 'P', side: sideOf(m.edges[R], mid(m.edges[A.e[2]])) };
  const rm = mid(m.edges[A.e[1]]);
  const dm = mid(m.edges[B.e[0]]);
  m.links.rigid = { id: 'rigid', type: 'rigidOffset', referenceEdgeId: A.e[1], dependentEdgeId: B.e[0], offset: [dm[0] - rm[0], dm[1] - rm[1]] };
  return {
    name: 'healed rigid reference',
    model: m,
    edit: (d) => {
      d.parameters.P = { ...d.parameters.P, value: 1000 };
      return d;
    },
    ids: { R, aRight: A.e[1], aTop: A.e[2], bBottom: B.e[0] },
  };
};

/**
 * Case 2: box A's top edge follows R at a parameter distance and is glued
 * (line glue, gap 100) to box C's bottom edge above it. Moving A's top down
 * 200 by the parameter leaves C where it was: glue ran before the solver, and
 * the edit moved no edge in the draft, so glue saw no master. The gap is 300.
 */
export const glueBehindLink = (): SolverFixture => {
  const m = emptyModel();
  m.parameters.P = { id: 'P', name: 'Box A depth', value: 2000, unit: 'mm' };
  const R = line(m, [-500, 3000], [1500, 3000], 'R');
  const A = box(m, 0, 0, 1000, 1000, 'A');
  const C = box(m, 0, 1100, 1000, 1500, 'C');
  m.links.top = { id: 'top', type: 'parallelOffset', referenceEdgeId: R, dependentEdgeId: A.e[2], distance: 2000, distanceParameterId: 'P', side: sideOf(m.edges[R], mid(m.edges[A.e[2]])) };
  createGlue(m, { kind: 'edge', edgeId: A.e[2] }, { kind: 'edge', edgeId: C.e[0] }, 'g');
  return {
    name: 'glue behind link',
    model: m,
    edit: (d) => {
      d.parameters.P = { ...d.parameters.P, value: 2200 };
      return d;
    },
    ids: { aTop: A.e[2], cBottom: C.e[0] },
  };
};

/**
 * Case 3: a placed object whose member A is moved by a memberOffsetX
 * variable, and a link from A's right edge to member B's left edge (300).
 * Setting the variable to 200 moves A in repositionMembers, after the solver,
 * so B's edge is 200 short until the next commit.
 */
export const memberEdgeReference = (): SolverFixture => {
  const m = emptyModel();
  const A = box(m, 0, 0, 1000, 500, 'A');
  const B = box(m, 1300, 0, 2000, 500, 'B');
  const exA = `ex_${A.pid}`;
  const exB = `ex_${B.pid}`;
  m.componentDefs.d = { id: 'd', name: 'Object', memberIds: [exA, exB] };
  m.groups.g = {
    id: 'g',
    name: 'Object',
    transform: { position: [0, 0], rotation: 0 },
    defId: 'd',
    variables: { W: { id: 'W', name: 'Shift', value: 0, unit: 'mm', bindings: [{ target: 'memberOffsetX', memberId: exA }] } },
  };
  m.memberPlacements = { [exA]: { memberId: exA, appliedX: 0, appliedY: 0, appliedZ: 0, appliedRotation: 0 } };
  m.links.l = { id: 'l', type: 'parallelOffset', referenceEdgeId: A.e[1], dependentEdgeId: B.e[3], distance: 300, side: sideOf(m.edges[A.e[1]], mid(m.edges[B.e[3]])) };
  return {
    name: 'member edge reference',
    model: m,
    edit: (d) => {
      const g = d.groups.g;
      g.variables = { ...g.variables, W: { ...g.variables!.W, value: 200 } };
      return d;
    },
    ids: { aRight: A.e[1], bLeft: B.e[3] },
  };
};

/**
 * A legacy two-link cycle that cannot settle: S's top follows its bottom at
 * 300 while the bottom follows the top at 500. The creation guard refuses
 * this today; an old file may still carry it. Each resolve runs to the cap
 * (links + 8 passes) and stops wherever the parity leaves it, so the model
 * moves on every commit.
 */
export const oscillatingCycle = (): SolverFixture => {
  const m = emptyModel();
  const S = box(m, 0, 0, 900, 300, 'S');
  const [b, , t] = S.e;
  m.links.up = { id: 'up', type: 'parallelOffset', referenceEdgeId: b, dependentEdgeId: t, distance: 300, side: sideOf(m.edges[b], mid(m.edges[t])) };
  m.links.down = { id: 'down', type: 'parallelOffset', referenceEdgeId: t, dependentEdgeId: b, distance: 500, side: sideOf(m.edges[t], mid(m.edges[b])) };
  return { name: 'oscillating two-link cycle', model: m, edit: (d) => d, ids: { bottom: b, top: t } };
};

/**
 * A slowly converging cell (as the stress fit-out's ceiling panel): the top
 * edge follows the bottom at 600 while its left corner is pinned 800 from a
 * datum at 30 degrees. Raising the depth to 700 makes the two constraints
 * meet by alternating projections, over tens of passes.
 */
export const slowPanel = (): SolverFixture => {
  const m = emptyModel();
  const P = box(m, 0, 0, 1500, 600, 'Panel');
  const [e0, , e2] = P.e;
  m.links.depth = { id: 'depth', type: 'parallelOffset', referenceEdgeId: e0, dependentEdgeId: e2, distance: 600, side: sideOf(m.edges[e0], mid(m.edges[e2])) };
  const a = (30 * Math.PI) / 180;
  const u: Vec2 = [Math.cos(a), Math.sin(a)];
  const n: Vec2 = [-u[1], u[0]];
  const corner: Vec2 = [0, 600];
  const d0: Vec2 = [corner[0] - n[0] * 800, corner[1] - n[1] * 800];
  const datum = line(m, [d0[0] - u[0] * 400, d0[1] - u[1] * 400], [d0[0] + u[0] * 400, d0[1] + u[1] * 400], 'Datum');
  m.links.pin = { id: 'pin', type: 'vertexOffset', referenceEdgeId: datum, dependentEdgeId: e2, dependentEnd: 'end', distance: 800, side: sideOf(m.edges[datum], corner) };
  return {
    name: 'slow panel',
    model: m,
    edit: (d) => {
      const l = d.links.depth;
      if (l.type === 'parallelOffset') d.links.depth = { ...l, distance: 700 };
      return d;
    },
    ids: { top: e2, left: P.e[3], datum },
  };
};

/**
 * A loose line whose end the edit snaps exactly onto a pinned corner, in the
 * same edit that changes the pin's distance (1000 to 800): the solver moves
 * the line's end with the corner, since its endpoint is now coincident. This
 * is the geometric partition the cells must follow. `ids.loose` is the line.
 */
export const snapOntoPinnedCorner = (): SolverFixture => {
  const m = emptyModel();
  m.parameters.D = { id: 'D', name: 'Pin', value: 1000, unit: 'mm' };
  const Q = box(m, 500, 0, 1500, 2000, 'Q');
  const [, e1, e2, e3] = Q.e;
  m.links.pin = { id: 'pin', type: 'vertexOffset', referenceEdgeId: e3, dependentEdgeId: e2, dependentEnd: 'start', distance: 1000, distanceParameterId: 'D', side: sideOf(m.edges[e3], [1500, 2000]) };
  const loose = line(m, [2500, 2500], [1600, 2100], 'Loose');
  return {
    name: 'snap onto pinned corner',
    model: m,
    edit: (d) => {
      d.edges[loose] = { ...d.edges[loose], end: [1500, 2000] };
      d.parameters.D = { ...d.parameters.D, value: 800 };
      return d;
    },
    ids: { loose, top: e2, right: e1 },
  };
};

/**
 * Two instances of one component def whose member height each binds to its
 * own variable, with different values (500 and 800). Today the last instance
 * in the groups table writes last and wins.
 */
export const sharedDefConflict = (): SolverFixture => {
  const m = emptyModel();
  const A = box(m, 0, 0, 400, 400, 'Leg');
  const ex = `ex_${A.pid}`;
  m.extrusions[ex].height = 800;
  m.componentDefs.d = { id: 'd', name: 'Stool', memberIds: [ex] };
  const inst = (id: Id, x: number, h: number) => {
    m.groups[id] = {
      id,
      name: 'Stool',
      transform: { position: [x, 0], rotation: 0 },
      defId: 'd',
      variables: { H: { id: 'H', name: 'Height', value: h, unit: 'mm', bindings: [{ target: 'memberHeight', memberId: ex }] } },
    };
  };
  inst('g1', 0, 500);
  inst('g2', 2000, 800);
  return {
    name: 'shared def with conflicting values',
    model: m,
    edit: (d) => {
      const g = d.groups.g1;
      g.variables = { H: { ...g.variables!.H, value: 650 } };
      return d;
    },
    ids: { member: ex },
  };
};

export const SOLVER_FIXTURES = [
  healedRigidReference,
  glueBehindLink,
  memberEdgeReference,
  oscillatingCycle,
  slowPanel,
  snapOntoPinnedCorner,
  sharedDefConflict,
];
