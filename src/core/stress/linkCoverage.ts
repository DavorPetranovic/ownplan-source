/**
 * Link coverage for the stress projects (incremental scale, stage 3).
 *
 * The generator's catalog objects carry only one link kind (variable-driven
 * parallel offsets inside each object). The solver work of later stages
 * (cells, cone solve, idle verify) must be checked against every kind the
 * solver knows, so this step adds a realistic fit-out that exercises them, at
 * rates a real project might have:
 *
 * - **ceiling bulkheads** (living, dining, study, bedroom, unit cells): a
 *   rounded corner kept live (a fillet link: fixed, parameter- or
 *   variable-driven radius); every second one has a corner pinned by a vertex
 *   link, with a set-out line snapped onto the pinned corner (so the corner's
 *   coincident endpoints span two profiles); every third has a light track
 *   held by a rigid link (some scaled by a parameter);
 * - **overhead cupboards** (kitchen, laundry, unit, bathroom cells): a
 *   parameter-driven depth (one global parameter drives every cupboard),
 *   glued to the spine wall by a line glue, with a pelmet chained to the
 *   cupboard front (a cross-object chain three links deep) and point-glued to
 *   its corner;
 * - **ceiling coffers** (every fourth cell): an arc edge driven by a radius
 *   parameter, a sweep parameter or a radius variable on the coffer;
 * - **planters** (living, dining, unit cells): an upright revolve whose wall
 *   thickness is a link driven by a variable on the revolve;
 * - per storey, one **angled ceiling panel** whose corner is pinned against a
 *   datum at 30 degrees to its driven edge: the two constraints converge by
 *   alternating projections, over tens of passes after an edit (a slowly
 *   converging cell). The panels stand in the same plan spot on every storey,
 *   and the solver moves every endpoint on a pinned corner whatever its
 *   storey, so the stack forms one cell through all floors;
 * - per storey, one **legacy linked shelf**: two links driving each other (a
 *   two-link cycle the creation guard would refuse today, as an old file may
 *   carry it), consistent, so it settles;
 * - **scribe strips** on every fourth placed object whose member is moved by
 *   a memberOffset variable: a new member linked to that member's edge (the
 *   reference is moved after the solver, by repositionMembers), with a second
 *   link chained on it;
 * - **mirrored doors**: every third door hinged on the far jamb, every fifth
 *   opening to the other side.
 *
 * Shared component defs (linked copies of a tree or shrub, identical values)
 * are made in the generator's landscape step, where the plants are placed.
 *
 * Every link is created satisfied or is settled by the generator's settle
 * pass, and the result is a fixed point of the commit passes
 * (tests/linkCoverage.test.ts checks both on medium). Cases that never settle
 * (an inconsistent two-link cycle, shared defs with conflicting values) live
 * in the synthetic fixtures instead (tests/oracle/fixtures.ts), so the stress
 * models stay settled.
 */
import type { Edge, FilletLink, Id, Link, OffsetSide, SceneModel, Variable } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { createOpenPathProfile, createPolygonProfile, createRevolve, filletProfileVertex, makeId } from '../model';
import { createGlue } from '../solver/glue';
import { signedOffset } from '../geometry/offset';
import { instancesOfDef } from '../group';

/** One room cell as the generator lays it out (lines in model mm). */
export interface CoverageCell {
  levelId: Id;
  use: string;
  x0: number;
  x1: number;
  /** The wall line on the facade side (a bathroom's is its partition) and on the spine side. */
  yFacade: number;
  ySpine: number;
}

export interface CoverageInput {
  cells: CoverageCell[];
  storeyHeight: number;
  /** Half thicknesses of the facade and spine walls, so features sit on their faces. */
  facadeHalf: number;
  spineHalf: number;
}

/** Names of the free-standing extrusions the fit-out adds (the census counts them apart from slabs). */
export const FITOUT_EXTRUSION_NAMES: ReadonlySet<string> = new Set(['Bulkhead', 'Light track', 'Overhead cupboard', 'Pelmet', 'Coffer', 'Ceiling panel', 'Shelf']);

const CEILING_USES = new Set(['living', 'dining', 'study', 'bedroom', 'unit']);
const CUPBOARD_USES = new Set(['kitchen', 'laundry', 'unit', 'bathroom']);
const PLANTER_USES = new Set(['living', 'dining', 'unit']);

/** Side + distance of `p` from the reference segment, in the solver's convention (signedOffset >= 0 is 'left'). */
const sideOf = (ref: Edge, p: Vec2): { side: OffsetSide; distance: number } => {
  const s = signedOffset({ start: ref.start, end: ref.end }, p);
  return { side: s >= 0 ? 'left' : 'right', distance: Math.abs(s) };
};

const mid = (e: Edge): Vec2 => [(e.start[0] + e.end[0]) / 2, (e.start[1] + e.end[1]) / 2];

/** CCW rectangle: edges in order bottom (y0), right (x1), top (y1), left (x0). */
const rectPts = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

/**
 * Add the link coverage fit-out to `m` (before the generator settles it).
 * Mutates `m`. Deterministic: it reads only `input` and `m`, in insertion order.
 */
export const addLinkCoverage = (m: SceneModel, input: CoverageInput): void => {
  const H = input.storeyHeight;

  // --- Materials and the global parameters the fit-out reads. ---
  const mat = (name: string, color: string): Id => {
    const id = makeId('mat');
    m.materials[id] = { id, name, color, roughness: 0.7, metalness: 0 };
    return id;
  };
  const joinery = mat('Joinery', '#d9cbb3');
  const board = mat('Plasterboard', '#f1eee8');
  const pot = mat('Planter', '#8c6f5a');
  const param = (name: string, value: number, unit: 'mm' | 'deg' = 'mm'): Id => {
    const id = makeId('param');
    m.parameters[id] = { id, name, value, unit, ...(unit === 'deg' ? { kind: 'angle' as const } : { kind: 'distance' as const }) };
    return id;
  };
  const overheadDepth = param('Overhead cupboard depth', 350);
  const bulkheadRadius = param('Bulkhead corner radius', 300);
  const cofferRadius = param('Coffer radius', 3000);
  const cofferSweep = param('Coffer sweep', 40, 'deg');
  const trackOffset = param('Light track offset', 450);

  const extrusion = (name: string, pid: Id, levelId: Id, baseOffset: number, height: number, materialId: Id): Id => {
    const id = makeId('extrusion');
    m.extrusions[id] = { id, name, type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height, levelId, baseOffset, materialId };
    return id;
  };
  const edgesOf = (pid: Id): Edge[] => m.profiles[pid].edgeIds.map((id) => m.edges[id]);
  /** A parallel link from `ref` to `dep` holding their current distance (or `distance` when given). */
  const parallel = (ref: Edge, dep: Edge, extra: Partial<Pick<Extract<Link, { type: 'parallelOffset' }>, 'distance' | 'distanceParameterId' | 'distanceVariable'>> = {}): Id => {
    const id = makeId('link');
    const { side, distance } = sideOf(ref, mid(dep));
    m.links[id] = { id, type: 'parallelOffset', referenceEdgeId: ref.id, dependentEdgeId: dep.id, distance, side, ...extra };
    return id;
  };

  /** The wall segment on `levelId` lying on the line y = `y` over x = `x`, as a glue anchor. */
  const wallOn = (levelId: Id, y: number, x: number): { wallId: Id; segIndex: number } | null => {
    for (const w of Object.values(m.walls)) {
      if ((w.levelId ?? 'level-0') !== levelId || w.siteKind) continue;
      for (let i = 0; i < w.baseline.length - 1; i++) {
        const [a, b] = [w.baseline[i], w.baseline[i + 1]];
        if (Math.abs(a[1] - y) < 1e-6 && Math.abs(b[1] - y) < 1e-6 && x > Math.min(a[0], b[0]) && x < Math.max(a[0], b[0])) return { wallId: w.id, segIndex: i };
      }
    }
    return null;
  };

  const levelOrder = new Map<Id, number>();
  for (const c of input.cells) if (!levelOrder.has(c.levelId)) levelOrder.set(c.levelId, levelOrder.size);
  const levelIndex = (id: Id): number => levelOrder.get(id) ?? 0;
  const panelLevels = new Set<Id>();
  const shelfLevels = new Set<Id>();
  let bulkheads = 0;

  input.cells.forEach((c, i) => {
    const inward = Math.sign(c.ySpine - c.yFacade) || 1;
    const width = c.x1 - c.x0;
    if (width < 2400) return;
    // y of a point `v` mm into the room from the facade face, and from the spine face.
    const fromFacade = (v: number): number => c.yFacade + inward * (input.facadeHalf + v);
    const fromSpine = (v: number): number => c.ySpine - inward * (input.spineHalf + v);
    const ys = (a: number, b: number): [number, number] => [Math.min(a, b), Math.max(a, b)];

    // --- Ceiling bulkhead: fillet, vertex pin + snapped set-out line, rigid light track. ---
    if (CEILING_USES.has(c.use)) {
      const k = bulkheads++;
      // Stepped 25 mm per storey: the storeys share one plan, and the solver moves
      // every endpoint coincident with a pinned corner whatever its storey, so
      // unstepped bulkheads would pin each other's corners through all floors.
      // The ceiling panels below stay stacked on purpose (one such cell per storey
      // column).
      const step = 25 * levelIndex(c.levelId);
      const bx0 = c.x0 + 400 + step;
      const bx1 = c.x1 - 400 + step;
      const [by0, by1] = ys(fromFacade(150), fromFacade(750));
      const pid = createPolygonProfile(m, rectPts(bx0, by0, bx1, by1), 'Bulkhead outline');
      const exId = extrusion('Bulkhead', pid, c.levelId, H - 450, 250, board);
      const [e0, e1, e2] = edgesOf(pid);
      // The rounded corner: bottom right (e0 end = e1 start).
      const radius = k % 3 === 1 ? m.parameters[bulkheadRadius].value : 200 + 50 * (k % 3);
      const f = filletProfileVertex(m, pid, [bx1, by0], radius);
      if (f.ok) {
        const fid = makeId('fillet');
        const link: FilletLink = { id: fid, type: 'fillet', arcEdgeId: f.arcEdgeId!, edge1Id: f.incomingId!, end1: 'end', edge2Id: f.outgoingId!, end2: 'start', radius };
        if (k % 3 === 1) link.radiusParameterId = bulkheadRadius;
        if (k % 3 === 2) {
          const vid = makeId('var');
          const v: Variable = { id: vid, name: 'Corner radius', value: radius, unit: 'mm', bindings: [{ target: 'filletRadius', filletId: fid }] };
          m.extrusions[exId].variables = { [vid]: v };
          link.radiusVariable = { ownerId: exId, varId: vid };
        }
        (m.filletLinks ??= {})[fid] = link;
      }
      // A pinned corner (top left: e2 end = e3 start) held from the right edge, and a set-out line snapped onto it.
      if (k % 2 === 0) {
        const corner: Vec2 = [bx0, by1];
        const id = makeId('link');
        const { side, distance } = sideOf(m.edges[e1.id], corner);
        m.links[id] = { id, type: 'vertexOffset', referenceEdgeId: e1.id, dependentEdgeId: e2.id, dependentEnd: 'end', distance, side };
        createOpenPathProfile(m, [corner, [bx0, by1 + inward * 600]], 'Bulkhead set-out', c.levelId);
      }
      // A light track at 20 degrees, held rigidly from the bulkhead's back edge. On a front
      // cell that edge is the fillet's neighbour, so an edited corner radius reaches the
      // track one commit late, as it does today.
      if (k % 3 === 0) {
        const back = inward > 0 ? m.edges[e0.id] : m.edges[e2.id];
        const cx = (bx0 + bx1) / 2;
        const cy = (by0 + by1) / 2 + inward * 900;
        const a = (20 * Math.PI) / 180;
        const [ux, uy] = [Math.cos(a), Math.sin(a)];
        const [nx, ny] = [-uy, ux];
        const L = 700;
        const T = 40;
        const pts: Vec2[] = [
          [cx - ux * L - nx * T, cy - uy * L - ny * T],
          [cx + ux * L - nx * T, cy + uy * L - ny * T],
          [cx + ux * L + nx * T, cy + uy * L + ny * T],
          [cx - ux * L + nx * T, cy - uy * L + ny * T],
        ];
        const tid = createPolygonProfile(m, pts, 'Light track outline');
        extrusion('Light track', tid, c.levelId, H - 120, 40, joinery);
        const dep = edgesOf(tid)[0];
        const rm = mid(back);
        const dm = mid(dep);
        const id = makeId('link');
        const offset: Vec2 = [dm[0] - rm[0], dm[1] - rm[1]];
        m.links[id] = { id, type: 'rigidOffset', referenceEdgeId: back.id, dependentEdgeId: dep.id, offset };
        // Every second track scales its offset by a parameter (direction kept).
        if (Math.floor(k / 3) % 2 === 1) {
          (m.links[id] as Extract<Link, { type: 'rigidOffset' }>).distanceParameterId = trackOffset;
        }
      }
    }

    // --- Overhead cupboard on the spine wall: parameter depth, line glue, pelmet chain, point glue. ---
    if (CUPBOARD_USES.has(c.use)) {
      const cx0 = c.x0 + 500;
      const cx1 = Math.min(c.x1 - 500, cx0 + 2400);
      const yBack = fromSpine(0);
      const yFront = fromSpine(m.parameters[overheadDepth].value);
      const [cy0, cy1] = ys(yBack, yFront);
      const pid = createPolygonProfile(m, rectPts(cx0, cy0, cx1, cy1), 'Overhead cupboard outline');
      extrusion('Overhead cupboard', pid, c.levelId, 1500, 700, joinery);
      const [e0, , e2] = edgesOf(pid);
      const back = inward > 0 ? e2 : e0;
      const front = inward > 0 ? e0 : e2;
      parallel(back, front, { distanceParameterId: overheadDepth });
      const wall = wallOn(c.levelId, c.ySpine, (cx0 + cx1) / 2);
      if (wall) createGlue(m, { kind: 'wall', wallId: wall.wallId, segIndex: wall.segIndex }, { kind: 'edge', edgeId: back.id });
      // The pelmet: its back face on the cupboard front, 20 deep.
      const [py0, py1] = ys(yFront, fromSpine(m.parameters[overheadDepth].value + 20));
      const ppid = createPolygonProfile(m, rectPts(cx0, py0, cx1, py1), 'Pelmet outline');
      extrusion('Pelmet', ppid, c.levelId, 1450, 60, joinery);
      const [p0, , p2] = edgesOf(ppid);
      const pNear = inward > 0 ? p2 : p0;
      const pFar = inward > 0 ? p0 : p2;
      parallel(front, pNear, { distance: 0 });
      parallel(pNear, pFar, { distance: 20 });
      createGlue(m, { kind: 'vertex', edgeId: front.id, field: 'start' }, { kind: 'vertex', edgeId: pNear.id, field: 'end' });
    }

    // --- Ceiling coffer with a driven arc edge (not in bathrooms). ---
    if (c.use !== 'bathroom' && i % 4 === 3) {
      const ox0 = c.x0 + (width - 1800) / 2;
      const ox1 = ox0 + 1800;
      const [oy0, oy1] = ys(fromFacade(1300), fromFacade(2300));
      // Edge 2 (the top) bulges.
      const pid = createPolygonProfile(m, rectPts(ox0, oy0, ox1, oy1), 'Coffer outline', undefined, [0, 0, 0.6, 0]);
      const exId = extrusion('Coffer', pid, c.levelId, H - 300, 100, board);
      const arc = edgesOf(pid)[2];
      const mode = Math.floor(i / 4) % 3;
      if (mode === 0) arc.radiusParameterId = cofferRadius;
      else if (mode === 1) arc.sweepParameterId = cofferSweep;
      else {
        const vid = makeId('var');
        m.extrusions[exId].variables = { [vid]: { id: vid, name: 'Coffer radius', value: 2500, unit: 'mm', bindings: [{ target: 'arcRadius', edgeId: arc.id }] } };
      }
    }

    // --- Planter: an upright revolve, its wall thickness a link driven by a variable on the revolve. ---
    if (PLANTER_USES.has(c.use)) {
      const ax: Vec2 = [c.x1 - 700, fromFacade(500)];
      const R = 300;
      const wall = 40;
      const pid = createPolygonProfile(m, rectPts(ax[0] + R - wall, ax[1], ax[0] + R, ax[1] + 600), 'Planter section');
      const rid = createRevolve(m, [{ profileId: pid }], { axisOrigin: ax, axisDir: [0, 1], upright: true, levelId: c.levelId, name: 'Planter', materialId: pot });
      const [, e1, , e3] = edgesOf(pid);
      const vid = makeId('var');
      const lid = parallel(e3, e1, { distance: wall, distanceVariable: { ownerId: rid, varId: vid } });
      m.revolves[rid].variables = { [vid]: { id: vid, name: 'Wall thickness', value: wall, unit: 'mm', bindings: [{ target: 'linkDistance', linkId: lid }] } };
    }

    // --- One angled ceiling panel per storey: a slowly converging cell. ---
    if (!panelLevels.has(c.levelId) && CEILING_USES.has(c.use)) {
      panelLevels.add(c.levelId);
      const px0 = c.x0 + 600;
      const [py0, py1] = ys(fromSpine(1400), fromSpine(800));
      const pid = createPolygonProfile(m, rectPts(px0, py0, px0 + 1500, py1), 'Ceiling panel outline');
      extrusion('Ceiling panel', pid, c.levelId, H - 200, 30, board);
      const [e0, , e2] = edgesOf(pid);
      parallel(e0, e2, { distance: py1 - py0 });
      // Pin the top left corner (e2 end) 800 from a datum at 30 degrees. The panel is
      // drawn settled (the pin line passes through the corner); an edit that moves
      // either line makes the vertex link and the parallel link meet by alternating
      // projections, about 60 passes on medium (tests/linkCoverage.test.ts). Drawn
      // unsettled, today's resolve is not idempotent on it (the left edge's start is
      // left behind by the parallel link, and each later commit closes about a third
      // of the gap), so the stress model would not be a fixed point.
      const a = (30 * Math.PI) / 180;
      const u: Vec2 = [Math.cos(a), Math.sin(a)];
      const n: Vec2 = [-u[1], u[0]];
      const d = 800;
      const target: Vec2 = [px0, py1];
      const d0: Vec2 = [target[0] - n[0] * d, target[1] - n[1] * d];
      const datum = createOpenPathProfile(m, [[d0[0] - u[0] * 400, d0[1] - u[1] * 400], [d0[0] + u[0] * 400, d0[1] + u[1] * 400]], 'Panel datum', c.levelId);
      const ref = edgesOf(datum)[0];
      const id = makeId('link');
      m.links[id] = { id, type: 'vertexOffset', referenceEdgeId: ref.id, dependentEdgeId: e2.id, dependentEnd: 'end', distance: d, side: sideOf(ref, target).side };
    }

    // --- One legacy linked shelf per storey: two links driving each other (consistent). ---
    if (!shelfLevels.has(c.levelId) && (c.use === 'study' || c.use === 'bedroom' || c.use === 'unit')) {
      shelfLevels.add(c.levelId);
      const sx0 = c.x0 + 300;
      const [sy0, sy1] = ys(fromSpine(0), fromSpine(300));
      const pid = createPolygonProfile(m, rectPts(sx0, sy0, sx0 + 900, sy1), 'Shelf outline');
      extrusion('Shelf', pid, c.levelId, 1200, 25, joinery);
      const [e0, , e2] = edgesOf(pid);
      parallel(e0, e2, { distance: 300 });
      parallel(e2, e0, { distance: 300 });
    }
  });

  // --- Scribe strips on placed objects whose member a memberOffset variable moves. ---
  let eligible = 0;
  for (const g of Object.values(m.groups)) {
    if (!g.variables || instancesOfDef(m, g.defId).length > 1) continue;
    const def = m.componentDefs[g.defId];
    if (!def) continue;
    // member id -> the axis its offset moves it along (X first).
    const moved = new Map<Id, 0 | 1>();
    for (const v of Object.values(g.variables))
      for (const b of v.bindings)
        if ((b.target === 'memberOffsetX' || b.target === 'memberOffsetY') && 'memberId' in b && moved.get(b.memberId) !== 0) moved.set(b.memberId, b.target === 'memberOffsetX' ? 0 : 1);
    const memberId = def.memberIds.find((id) => moved.has(id) && m.extrusions[id]);
    if (!memberId) continue;
    const ex = m.extrusions[memberId];
    const ring = edgesOf(ex.outerProfileId);
    // The straight edge most across the offset axis, so the offset moves its line
    // (an edge along the axis would only slide along itself).
    const axis = moved.get(memberId)!;
    const across = (e: Edge): number => {
      const l = Math.hypot(e.end[0] - e.start[0], e.end[1] - e.start[1]);
      return e.sweep || l < 50 ? -1 : Math.abs(e.end[1 - axis] - e.start[1 - axis]) / l;
    };
    const E = ring.reduce((best, e) => (across(e) > across(best) ? e : best), ring[0]);
    const len = Math.hypot(E.end[0] - E.start[0], E.end[1] - E.start[1]);
    if (across(E) < 0.5 || ring.length < 3) continue;
    if (eligible++ % 4 !== 0) continue;
    const u: Vec2 = [(E.end[0] - E.start[0]) / len, (E.end[1] - E.start[1]) / len];
    let n: Vec2 = [-u[1], u[0]];
    const c = ring.reduce<Vec2>((s, e) => [s[0] + e.start[0] / ring.length, s[1] + e.start[1] / ring.length], [0, 0]);
    if ((c[0] - E.start[0]) * n[0] + (c[1] - E.start[1]) * n[1] > 0) n = [-n[0], -n[1]];
    const at = (p: Vec2, k: number): Vec2 => [p[0] + n[0] * k, p[1] + n[1] * k];
    const pid = createPolygonProfile(m, [at(E.start, 10), at(E.end, 10), at(E.end, 30), at(E.start, 30)], 'Scribe outline');
    const sid = makeId('extrusion');
    m.extrusions[sid] = {
      id: sid,
      name: 'Scribe',
      type: 'extrudeRegion',
      outerProfileId: pid,
      holeProfileIds: [],
      height: Math.max(10, ex.height),
      ...(ex.baseOffset !== undefined ? { baseOffset: ex.baseOffset } : {}),
      ...(ex.levelId ? { levelId: ex.levelId } : {}),
      ...(ex.materialId ? { materialId: ex.materialId } : {}),
    };
    def.memberIds.push(sid);
    const [s0, , s2] = edgesOf(pid);
    parallel(E, s0, { distance: 10 });
    parallel(s0, s2, { distance: 20 });
  }

  // --- Mirrored doors. ---
  let doors = 0;
  for (const o of Object.values(m.openings ?? {})) {
    if (o.kind !== 'door') continue;
    const k = doors++;
    if (k % 3 === 2) o.flipHinge = true;
    if (k % 5 === 4) o.flipSwing = true;
  }
};

/** Counts of every link kind the coverage exercises (for the generator's census and the coverage test). */
export const stressLinkCensus = (m: SceneModel): Record<string, number> => {
  const links = Object.values(m.links);
  const dependents = new Map<Id, Link[]>();
  for (const l of links) dependents.set(l.dependentEdgeId, [...(dependents.get(l.dependentEdgeId) ?? []), l]);
  const memberOffsetMembers = new Set<Id>();
  for (const g of Object.values(m.groups))
    for (const v of Object.values(g.variables ?? {}))
      for (const b of v.bindings) if (b.target.startsWith('memberOffset') && 'memberId' in b) memberOffsetMembers.add(b.memberId);
  const memberOfProfile = new Map<Id, Id>();
  for (const ex of Object.values(m.extrusions)) memberOfProfile.set(ex.outerProfileId, ex.id);
  const profileOf = (edgeId: Id): Id | undefined => m.edges[edgeId]?.profileId;
  const near = (a: Vec2, b: Vec2): boolean => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;
  const edges = Object.values(m.edges);
  const driver = (l: Link): string => (l.distanceVariable ? 'variable' : l.distanceParameterId ? 'parameter' : 'fixed');
  const n = (pred: (l: Link) => boolean): number => links.filter(pred).length;
  const fillets = Object.values(m.filletLinks ?? {});
  const defUse = new Map<Id, number>();
  for (const g of Object.values(m.groups)) defUse.set(g.defId, (defUse.get(g.defId) ?? 0) + 1);
  const pairKey = (l: Link): string => `${l.referenceEdgeId}|${l.dependentEdgeId}`;
  const keys = new Set(links.map(pairKey));
  let arcParam = 0;
  let arcVar = 0;
  for (const e of edges) if (e.radiusParameterId || e.sweepParameterId) arcParam++;
  for (const ex of Object.values(m.extrusions))
    for (const v of Object.values(ex.variables ?? {})) for (const b of v.bindings) if (b.target === 'arcRadius' || b.target === 'arcSweep') arcVar++;
  return {
    parallelFixed: n((l) => l.type === 'parallelOffset' && driver(l) === 'fixed'),
    parallelParameter: n((l) => l.type === 'parallelOffset' && driver(l) === 'parameter'),
    parallelVariable: n((l) => l.type === 'parallelOffset' && driver(l) === 'variable'),
    rigidFixed: n((l) => l.type === 'rigidOffset' && driver(l) === 'fixed'),
    rigidParameter: n((l) => l.type === 'rigidOffset' && driver(l) === 'parameter'),
    vertex: n((l) => l.type === 'vertexOffset'),
    // A vertex link whose corner also carries an endpoint of another profile (a snap onto a pinned corner).
    vertexSnapped: n((l) => {
      if (l.type !== 'vertexOffset') return false;
      const dep = m.edges[l.dependentEdgeId];
      if (!dep) return false;
      const p = l.dependentEnd === 'start' ? dep.start : dep.end;
      return edges.some((e) => e.profileId !== dep.profileId && (near(e.start, p) || near(e.end, p)));
    }),
    // A vertex link on a corner whose edge a parallel link also drives (alternating projections).
    vertexOnDrivenEdge: n((l) => l.type === 'vertexOffset' && (dependents.get(l.dependentEdgeId) ?? []).some((o) => o.type === 'parallelOffset')),
    filletFixed: fillets.filter((f) => !f.radiusParameterId && !f.radiusVariable).length,
    filletParameter: fillets.filter((f) => f.radiusParameterId && !f.radiusVariable).length,
    filletVariable: fillets.filter((f) => f.radiusVariable).length,
    arcParameter: arcParam,
    arcVariable: arcVar,
    glueLine: Object.values(m.glues).filter((g) => g.type === 'line').length,
    gluePoint: Object.values(m.glues).filter((g) => g.type === 'point').length,
    revolves: Object.keys(m.revolves).length,
    revolveLinks: n((l) => !!l.distanceVariable?.ownerId && !!m.revolves[l.distanceVariable.ownerId]),
    // A link whose reference another link drives, in a different profile (a chain across objects or members).
    crossObjectChains: n((l) => (dependents.get(l.referenceEdgeId) ?? []).length > 0 && profileOf(l.referenceEdgeId) !== profileOf(l.dependentEdgeId)),
    // A link whose reference edge belongs to a member that a memberOffset variable moves.
    memberEdgeReferences: n((l) => {
      const pid = profileOf(l.referenceEdgeId);
      const member = pid ? memberOfProfile.get(pid) : undefined;
      return !!member && memberOffsetMembers.has(member) && profileOf(l.dependentEdgeId) !== pid;
    }),
    twoLinkCycles: n((l) => keys.has(`${l.dependentEdgeId}|${l.referenceEdgeId}`)) / 2,
    sharedDefs: [...defUse.values()].filter((k) => k > 1).length,
    sharedInstances: [...defUse.values()].filter((k) => k > 1).reduce((a, k) => a + k, 0),
    mirroredDoors: Object.values(m.openings ?? {}).filter((o) => o.flipHinge || o.flipSwing).length,
  };
};
