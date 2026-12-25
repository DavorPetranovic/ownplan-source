/**
 * Derived 3D mesh for walls. A wall's body is its junction-resolved band pieces
 * extruded from the owning level's elevation up by the wall's height — the same
 * watertight `extrudeOutline` path extrusions use. Renderer-agnostic
 * `MeshData`, consumed by `scene3d/Walls3D` (and the section cutter).
 *
 * Openings: a wall with openings is ONE solid, built without CSG. Its plan
 * footprint is split at each opening's jamb planes into cells (polygon-boolean-2d
 * intersections with half-plane strips). A cell outside every opening is solid
 * over the whole wall height; a cell inside an opening's span is solid below the
 * sill (the spandrel) and above the head (the lintel). The heights where any
 * cell changes divide the wall into rows, and the surface is emitted face by
 * face on that grid: a side face of a cell in a row, unless the cell across
 * that edge is solid in the same row; a cap of a cell at a level, where it is
 * solid on one side of the level only. So there is no face inside the wall,
 * the faces either side of a jamb plane share whole edges (no T-junctions), and
 * a wall face around a window is one flat face with a hole, as is the wall top.
 * (Until 2026-11-16 the cells were extruded as separate prisms that touched,
 * and each prism drew its own rim on the wall faces.)
 */

import { isHostedOpening, type SceneModel, type Id, type Wall, type HostedOpening } from '../types';
import { baseZOfWall, wallHeight } from '../model';
import { normalLeft, type Vec2 } from '../geometry/vec2';
import { resolveWallLayers, type WallLayer } from './junctions';
import type { PolyWithHoles } from '../geometry/polyTypes';
import { extrudeOutline, type MeshData } from '../mesh/extrude';
import { triangulateFlat } from '../blocks/polygon-triangulation-2d';
import { isOpeningDrawable, openingsOfWall, wallSegmentLength } from './openings';
import { polyBool } from '../blocks/polygon-boolean-2d';
import { evalTopPlane, trimCells, wallRoofTop, type TopPlane, type WallRoofTop } from './roofTop';

const BIG = 1e7; // strip half-extent (mm) — larger than any plausible model

/** One cell of the footprint with the height spans it is solid over (bottom to top, disjoint). */
interface Piece {
  ring: Vec2[];
  holes: Vec2[][];
  spans: [number, number][];
  /** Roof-trimmed walls (v92): the plane the cell's top level is moved onto (see meshCells). */
  top?: TopPlane | null;
}

/** Height tolerance (mm): spans thinner than this are no material. */
const Z_EPS = 0.5;
/** Side faces thinner than this (mm) at both ends are not drawn (a top clamped onto the level below). */
const FACE_EPS = 1e-3;

/** `spans` minus the open height `lo..hi` (an opening between its sill and head). */
const cutSpans = (spans: [number, number][], lo: number, hi: number): [number, number][] => {
  const out: [number, number][] = [];
  for (const [a, b] of spans) {
    if (hi <= a || lo >= b) {
      out.push([a, b]);
      continue;
    }
    if (lo - a > Z_EPS) out.push([a, lo]);
    if (b - hi > Z_EPS) out.push([hi, b]);
  }
  return out;
};

/** Signed area (CCW positive). */
const ringArea = (r: Vec2[]): number => {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const q = r[(i + 1) % r.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};
const wound = (r: Vec2[], ccw: boolean): Vec2[] => (ringArea(r) > 0 === ccw ? r : [...r].reverse());

/** Plan key of a point, to the hundredth of a mm. */
const pointKey = (p: Vec2): string => `${Math.round(p[0] * 100)},${Math.round(p[1] * 100)}`;

/** Plan key of a directed edge, to the hundredth of a mm (cells either side of a jamb plane share the points). */
const edgeKey = (p: Vec2, q: Vec2): string =>
  `${Math.round(p[0] * 100)},${Math.round(p[1] * 100)}>${Math.round(q[0] * 100)},${Math.round(q[1] * 100)}`;

/**
 * The surface of the cells as one solid (see the module note). Rings are
 * normalised to material-on-the-left (outer CCW, holes CW), so a side face
 * looks to the right of its edge. A shared edge the lookup misses (points that
 * differ by more than the key's grain) only leaves that face pair in, as the
 * touching prisms had it.
 */
const meshCells = (cells: Piece[], sentinel?: number): MeshData | null => {
  const live = cells
    .filter((c) => c.ring.length >= 3 && c.spans.length > 0)
    .map((c) => ({
      rings: [wound(c.ring, true), ...c.holes.filter((h) => h.length >= 3).map((h) => wound(h, false))],
      spans: c.spans,
      top: c.top ?? null,
    }));
  // A trimmed wall's cells under the roof are built up to `sentinel` (above every
  // other level and every top); each vertex of such a cell is clamped to the
  // cell's top plane, so the sentinel level lands on it and a lower level the top
  // passes under collapses onto it. Where the tops either side of a shared edge
  // differ (the eave outline), the higher cell draws the step between them.
  const zAt = (top: TopPlane | null, x: number, y: number, z: number): number =>
    top && sentinel !== undefined ? Math.min(z, evalTopPlane(top, x, y)) : z;
  if (live.length === 0) return null;

  // Rows: between every pair of neighbouring heights where some cell starts or stops.
  const levels = [...new Set(live.flatMap((c) => c.spans.flat()).map((z) => Math.round(z * 1000) / 1000))].sort((a, b) => a - b);
  const solid = live.map((c) =>
    levels.slice(0, -1).map((z, r) => {
      const mid = (z + levels[r + 1]) / 2;
      return c.spans.some(([a, b]) => mid > a && mid < b);
    }),
  );

  // Which cell owns each directed edge: the cell across edge p->q owns q->p.
  const owner = new Map<string, number>();
  live.forEach((c, k) => {
    for (const ring of c.rings) for (let i = 0; i < ring.length; i++) owner.set(edgeKey(ring[i], ring[(i + 1) % ring.length]), k);
  });

  const positions: number[] = [];
  const indices: number[] = [];
  // Every height a cell's faces reach at each plan corner. A side face's vertical
  // edge is split at the ones it spans, so where two faces of one plane meet at
  // a corner (a step on the eave outline beside a lower face) their edges match
  // and no seam line is drawn. A wall without a roof trim adds nothing here.
  const cornerZ = new Map<string, number[]>();
  if (sentinel !== undefined) {
    for (const c of live) {
      if (!c.top) continue;
      for (const ring of c.rings)
        for (const v of ring) {
          const key = pointKey(v);
          const zs = cornerZ.get(key) ?? [];
          for (const z of levels) zs.push(zAt(c.top, v[0], v[1], z));
          cornerZ.set(key, zs);
        }
    }
  }
  /** One vertical edge of a side face from `lo` up to `hi`, split at the corner heights it spans. */
  const column = (v: Vec2, lo: number, hi: number): [number, number, number][] => {
    const inner = (cornerZ.get(pointKey(v)) ?? []).filter((z) => z > lo + FACE_EPS && z < hi - FACE_EPS);
    const zs = [lo, ...new Set(inner), hi].sort((a, b) => a - b);
    return zs.map((z) => [v[0], v[1], z]);
  };
  /**
   * The side face over edge p->q between `lo` and `hi` at each end (looking to
   * the right of p->q); where hi <= lo there is none, and where that happens at
   * one end only the face closes to a point there.
   */
  const sideFace = (p: Vec2, q: Vec2, loP: number, hiP: number, loQ: number, hiQ: number): void => {
    const dp = hiP - loP;
    const dq = hiQ - loQ;
    if (dp <= FACE_EPS && dq <= FACE_EPS) return;
    let P: [number, number, number][];
    let Q: [number, number, number][];
    if (dp > FACE_EPS && dq > FACE_EPS) {
      P = column(p, loP, hiP);
      Q = column(q, loQ, hiQ);
    } else if (dp > FACE_EPS) {
      const s = dq >= -FACE_EPS ? 1 : dp / (dp - dq);
      P = column(p, loP, hiP);
      Q = [[p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s, loP + (loQ - loP) * s]];
    } else {
      const s = dp >= -FACE_EPS ? 0 : dp / (dp - dq);
      P = [[p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s, loP + (loQ - loP) * s]];
      Q = column(q, loQ, hiQ);
    }
    // Ladder between the two columns, bottom to top (no zero-area triangles).
    const base = positions.length / 3;
    for (const v of P) positions.push(...v);
    for (const v of Q) positions.push(...v);
    const qi = (j: number): number => base + P.length + j;
    let i = 0;
    let j = 0;
    while (i + 1 < P.length || j + 1 < Q.length) {
      const stepQ = i + 1 >= P.length || (j + 1 < Q.length && Q[j + 1][2] <= P[i + 1][2]);
      if (stepQ) {
        indices.push(base + i, qi(j), qi(j + 1));
        j++;
      } else {
        indices.push(base + i, qi(j), base + i + 1);
        i++;
      }
    }
  };
  live.forEach((c, k) => {
    // Side faces, one quad per edge per solid row, where nothing solid is across the edge.
    for (const ring of c.rings) {
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i];
        const q = ring[(i + 1) % ring.length];
        const across = owner.get(edgeKey(q, p));
        for (let r = 0; r + 1 < levels.length; r++) {
          if (!solid[k][r]) continue;
          const t = c.top;
          let loP = zAt(t, p[0], p[1], levels[r]);
          let loQ = zAt(t, q[0], q[1], levels[r]);
          const hiP = zAt(t, p[0], p[1], levels[r + 1]);
          const hiQ = zAt(t, q[0], q[1], levels[r + 1]);
          if (across !== undefined && across !== k && solid[across][r]) {
            // Solid across: only the part of this face above the neighbour's is a surface.
            const ta = live[across].top;
            loP = Math.max(loP, zAt(ta, p[0], p[1], levels[r + 1]));
            loQ = Math.max(loQ, zAt(ta, q[0], q[1], levels[r + 1]));
          }
          sideFace(p, q, loP, hiP, loQ, hiQ);
        }
      }
    }
    // Caps: at each level where the cell is solid on one side only.
    const flat: number[] = [];
    const holeStarts: number[] = [];
    c.rings.forEach((ring, ri) => {
      if (ri > 0) holeStarts.push(flat.length / 2);
      for (const p of ring) flat.push(p[0], p[1]);
    });
    let tris: ArrayLike<number> | null = null;
    for (let l = 0; l < levels.length; l++) {
      const below = l > 0 && solid[k][l - 1];
      const above = l + 1 < levels.length && solid[k][l];
      if (below === above) continue;
      tris ??= triangulateFlat(flat, holeStarts);
      const base = positions.length / 3;
      for (let i = 0; i < flat.length; i += 2) positions.push(flat[i], flat[i + 1], zAt(c.top, flat[i], flat[i + 1], levels[l]));
      for (let i = 0; i + 2 < tris.length; i += 3) {
        // Solid below: the cap looks up (earcut winding); solid above: it looks down.
        if (below) indices.push(base + tris[i], base + tris[i + 1], base + tris[i + 2]);
        else indices.push(base + tris[i], base + tris[i + 2], base + tris[i + 1]);
      }
    }
  });
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
};

/** A rectangle covering `t0..t1` along `dir` from `origin`, ±BIG across. */
const stripRect = (origin: Vec2, dir: Vec2, t0: number, t1: number): Vec2[] => {
  const n = normalLeft(dir);
  const at = (t: number, s: number): Vec2 => [
    origin[0] + dir[0] * t + n[0] * s,
    origin[1] + dir[1] * t + n[1] * s,
  ];
  return [at(t0, BIG), at(t1, BIG), at(t1, -BIG), at(t0, -BIG)];
};

/** polygon-boolean-2d intersection → outer rings (open; the [a,b,a] rule below). */
const intersectRings = (ring: Vec2[], holes: Vec2[][], clip: Vec2[]): { ring: Vec2[]; holes: Vec2[][] }[] => {
  // polygon-clipping closes open input rings itself and skips the repeated closing point,
  // so the closed rings the adapter passes build the same segments as the old open ones.
  const r = polyBool('intersection', [{ outer: ring, holes }], [{ outer: clip, holes: [] }]);
  // A library throw propagated out of buildWallMesh before routing; keep that.
  if (!r.ok) throw new Error(r.detail ?? r.reason);
  const out: { ring: Vec2[]; holes: Vec2[][] }[] = [];
  for (const { outer, holes: outHoles } of r.value) {
    // Old rule kept: a closed [a,b,a] result survived because the duplicate was popped
    // only when length > 3. polygon-clipping always closes its output rings, so an open
    // 2-vertex ring here can only come from [a,b,a]; re-close it (a fresh point, as before).
    // robust/degenerate/aba-ring records whether it occurs.
    const pts = outer.length === 2 ? [outer[0], outer[1], [outer[0][0], outer[0][1]] as Vec2] : outer;
    if (pts.length >= 3) out.push({ ring: pts, holes: outHoles.filter((h) => h.length >= 3) });
  }
  return out;
};

/** Concatenate MeshData pieces into one buffer pair. */
const mergeMeshData = (meshes: MeshData[]): MeshData | null => {
  if (meshes.length === 0) return null;
  if (meshes.length === 1) return meshes[0];
  let vtx = 0;
  let idx = 0;
  for (const m of meshes) {
    vtx += m.positions.length;
    idx += m.indices.length;
  }
  const positions = new Float32Array(vtx);
  const indices = new Uint32Array(idx);
  let vOff = 0;
  let iOff = 0;
  for (const m of meshes) {
    positions.set(m.positions, vOff * 3);
    for (let i = 0; i < m.indices.length; i++) indices[iOff + i] = m.indices[i] + vOff;
    vOff += m.positions.length / 3;
    iOff += m.indices.length;
  }
  return { positions, indices };
};

/** Spans plus one more on top: joins it to the last span when they touch. */
const addSpan = (spans: [number, number][], s: [number, number]): [number, number][] => {
  const last = spans[spans.length - 1];
  if (last && Math.abs(last[1] - s[0]) <= Z_EPS) return [...spans.slice(0, -1), [last[0], s[1]]];
  return [...spans, s];
};

const polyArea = (p: PolyWithHoles): number =>
  Math.abs(ringArea(p.outer)) - p.holes.reduce((a, h) => a + Math.abs(ringArea(h)), 0);

/**
 * A wall's height layers (gap G32) as footprint cells with the heights each is
 * solid over: the layers' pieces overlaid, so a cell is one region of the plan
 * and its spans say which layers cover it. The cells share their edges, so
 * `meshCells` builds one solid without faces inside it. If a boolean fails the
 * layers stack as they are (still closed, with faces at the layer joins).
 */
const layerCells = (layers: WallLayer[]): Piece[] => {
  const stacked = (): Piece[] =>
    layers.flatMap((l) => l.polys.map((p) => ({ ring: p.outer, holes: p.holes, spans: [[l.z0, l.z1]] as [number, number][] })));
  let cells: { poly: PolyWithHoles; spans: [number, number][] }[] = layers[0].polys.map((p) => ({
    poly: p,
    spans: [[layers[0].z0, layers[0].z1]],
  }));
  for (const layer of layers.slice(1)) {
    const s: [number, number] = [layer.z0, layer.z1];
    const next: typeof cells = [];
    for (const c of cells) {
      const inter = polyBool('intersection', [c.poly], layer.polys);
      const diff = polyBool('difference', [c.poly], layer.polys);
      if (!inter.ok || !diff.ok) return stacked();
      for (const p of inter.value) next.push({ poly: p, spans: addSpan(c.spans, s) });
      for (const p of diff.value) next.push({ poly: p, spans: c.spans });
    }
    const rest = cells.length ? polyBool('difference', layer.polys, cells.map((c) => c.poly)) : null;
    if (rest && !rest.ok) return stacked();
    for (const p of rest ? rest.value : layer.polys) next.push({ poly: p, spans: [s] });
    cells = next.filter((c) => c.poly.outer.length >= 3 && polyArea(c.poly) > 0.01);
  }
  return cells.map((c) => ({ ring: c.poly.outer, holes: c.poly.holes, spans: c.spans }));
};

/** Build the watertight solid for a single wall, or null if degenerate. The
 *  outline is junction-resolved, so L/T joins abut cleanly in 3D; where a
 *  neighbour is shorter or starts higher, the join holds only over the heights
 *  both walls share (`resolveWallLayers`). `openings: false` leaves the
 *  wall's openings uncut (the lineless elevation draws them on their own). */
export const buildWallMesh = (model: SceneModel, wallId: Id, opts: { openings?: boolean } = {}): MeshData | null => {
  const inputs = wallMeshInputs(model, wallId, opts);
  return inputs ? buildWallMeshFrom(inputs) : null;
};

/**
 * Everything a wall's 3D body depends on (incremental scale stage 7): the wall
 * record, its junction-resolved layers, base and height, its openings and its
 * roof top. {@link buildWallMeshFrom} reads nothing else, so a cache may reuse a
 * body while these are equal (records by identity or value, the rest by value).
 * Null when the wall is missing.
 */
export interface WallMeshInputs {
  wall: Wall;
  layers: WallLayer[];
  baseZ: number;
  h: number;
  openings: HostedOpening[];
  roofTop: WallRoofTop | null;
}

export const wallMeshInputs = (model: SceneModel, wallId: Id, opts: { openings?: boolean } = {}): WallMeshInputs | null => {
  const wall = model.walls[wallId];
  if (!wall) return null;
  return {
    wall,
    layers: resolveWallLayers(model).get(wallId) ?? [],
    baseZ: baseZOfWall(model, wallId),
    h: wallHeight(model, wall),
    openings: opts.openings === false ? [] : openingsOfWall(model, wallId).filter(isHostedOpening),
    roofTop: wall.topRoofId ? wallRoofTop(model, wall) : null,
  };
};

/** Number of wall bodies built (tests: proves cache hits). */
let wallBuilds = 0;
export const wallMeshBuildCount = (): number => wallBuilds;

/** The body of one wall from its {@link WallMeshInputs} (pure: reads only them). */
export const buildWallMeshFrom = (inputs: WallMeshInputs): MeshData | null => {
  wallBuilds++;
  const { wall, baseZ, h, roofTop } = inputs;
  // A record with unusable numbers cuts nothing: the wall keeps its body and its other openings.
  const openings = inputs.openings.filter(isOpeningDrawable);
  // The resolved body pieces per height layer: a closed loop is outer + hole
  // (no seam slit), a wall cut at an X crossing is several pieces (its volume
  // excludes the crossing).
  const layers = inputs.layers
    .map((l) => ({ ...l, polys: l.polys.filter((p) => p.outer.length >= 3) }))
    .filter((l) => l.polys.length > 0);
  if (layers.length === 0) return null;
  // wallSegmentLength reads only the wall itself.
  const own = { walls: { [wall.id]: wall } } as unknown as SceneModel;
  if (openings.length === 0 && layers.length === 1 && !roofTop) {
    return mergeMeshData(
      layers[0].polys
        .map((p) => extrudeOutline(p.outer, p.holes, baseZ, h))
        .filter((mesh): mesh is MeshData => mesh !== null),
    );
  }

  const copy = (r: Vec2[]): Vec2[] => r.map((p) => [p[0], p[1]] as Vec2);
  const ownTop = baseZ + h;
  // The footprint cells: one per body piece, or (gap G32) the height layers
  // overlaid, each cell solid over the heights its layers cover.
  const cells: Piece[] =
    layers.length === 1
      ? layers[0].polys.map((p) => ({ ring: copy(p.outer), holes: p.holes.map(copy), spans: [[baseZ, ownTop]] }))
      : layerCells(layers).map((c) => ({ ring: copy(c.ring), holes: c.holes.map(copy), spans: c.spans }));
  // Roof-trimmed (v92, wall/roofTop.ts): cells under the roof are built up to a
  // sentinel level above everything else, which meshCells moves onto each
  // cell's top plane; cells outside the eave outline keep the wall's own top.
  let sentinel: number | undefined;
  let pieces: Piece[];
  if (roofTop) {
    const heads = openings.map((o) => baseZ + (o.headHeight ?? 0));
    const s = Math.ceil(Math.max(ownTop, roofTop.ridgeZ, ...heads)) + 1000;
    sentinel = s;
    // Never below the wall's own base: a roof under the wall leaves a sliver, never a body turned inside out.
    // A perimeter wall rises to the underside over max(plate, own top); any other wall is only cut down.
    const [lo, hi] = roofTop.raise
      ? [Math.max(Math.min(ownTop, roofTop.plateZ), baseZ + 1), Infinity]
      : [baseZ + 1, ownTop];
    // Only a span reaching the wall's own top follows the roof; a junction
    // layer that stops lower (a shorter neighbour, G32) keeps its own top.
    const toRoof = (spans: [number, number][]): [number, number][] =>
      spans.map(([z0, z1]): [number, number] => [z0, Math.abs(z1 - ownTop) <= Z_EPS ? s : z1]);
    pieces = cells.flatMap((cell) =>
      trimCells(roofTop, { outer: cell.ring, holes: cell.holes }, lo, hi).map(
        (c): Piece => ({ ring: c.ring, holes: c.holes, spans: c.top ? toRoof(cell.spans) : cell.spans, top: c.top }),
      ),
    );
  } else {
    pieces = cells;
  }
  /** The lowest point of a sloped top over a cell (a plane is lowest at a ring vertex). */
  const minTop = (top: TopPlane, ring: Vec2[]): number => {
    let lo = Infinity;
    for (const v of ring) lo = Math.min(lo, evalTopPlane(top, v[0], v[1]));
    return lo;
  };
  for (const o of openings) {
    const segLen = wallSegmentLength(own, wall.id, o.segIndex);
    if (segLen === null || segLen === 0) continue; // stale anchor — pruned semantics
    const a = wall.baseline[o.segIndex];
    const b = wall.baseline[o.segIndex + 1];
    const dir: Vec2 = [(b[0] - a[0]) / segLen, (b[1] - a[1]) / segLen];
    const s0 = o.distance;
    const s1 = o.distance + o.width;
    const sillZ = baseZ + (o.sillHeight ?? 0);
    // Absent head = full-height cut to the wall's own top (as openingHostFrame and
    // the elevation read it); on a trimmed wall the gable above it stays a lintel.
    const headZ = baseZ + (o.headHeight ?? h);
    const next: Piece[] = [];
    for (const piece of pieces) {
      // Outside the span: the cell keeps its own heights.
      for (const strip of [stripRect(a, dir, -BIG, s0), stripRect(a, dir, s1, BIG)]) {
        for (const r of intersectRings(piece.ring, piece.holes, strip)) next.push({ ...r, spans: piece.spans, top: piece.top });
      }
      // Inside the span: open between the sill and the head (a spandrel below, a lintel above).
      for (const r of intersectRings(piece.ring, piece.holes, stripRect(a, dir, s0, s1))) {
        // A head at or above a sloped top opens the cell up to the top (no lintel turned inside out).
        const head = piece.top && sentinel !== undefined && headZ >= minTop(piece.top, r.ring) - Z_EPS ? sentinel : headZ;
        next.push({ ...r, spans: cutSpans(piece.spans, sillZ, head), top: piece.top });
      }
    }
    pieces = next;
  }

  // One solid: cells inside and outside the eave outline share their side faces
  // up to the lower top, so only the real step along the outline is drawn.
  return meshCells(sentinel === undefined ? pieces : splitAtCorners(pieces), sentinel);
};

/**
 * Insert into every cell ring the corners of other cells that lie on its edges,
 * so cells that meet along a line share the same edges (a cell outside the eave
 * outline meets two roof-face cells along it; without the split the faces they
 * share stay in, and print as seam lines).
 */
const splitAtCorners = (pieces: Piece[]): Piece[] => {
  const corners: Vec2[] = [];
  for (const p of pieces) for (const r of [p.ring, ...p.holes]) corners.push(...r);
  const split = (ring: Vec2[]): Vec2[] => {
    const out: Vec2[] = [];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      out.push(a);
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const l2 = dx * dx + dy * dy;
      if (l2 < 1e-6) continue;
      const len = Math.sqrt(l2);
      const on: [number, Vec2][] = [];
      for (const c of corners) {
        const t = ((c[0] - a[0]) * dx + (c[1] - a[1]) * dy) / l2;
        if (t * len < 0.01 || (1 - t) * len < 0.01) continue;
        if (Math.abs((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / len > 0.005) continue;
        if (!on.some(([, v]) => Math.abs(v[0] - c[0]) < 0.01 && Math.abs(v[1] - c[1]) < 0.01)) on.push([t, c]);
      }
      on.sort((u, v) => u[0] - v[0]);
      for (const [, c] of on) out.push([c[0], c[1]]);
    }
    return out;
  };
  return pieces.map((p) => ({ ...p, ring: split(p.ring), holes: p.holes.map(split) }));
};

/** All wall solids, keyed by wall id (skips degenerate walls). */
export const wallMeshes = (model: SceneModel): Record<Id, MeshData> => {
  const out: Record<Id, MeshData> = {};
  for (const w of Object.values(model.walls)) {
    const mesh = buildWallMesh(model, w.id);
    if (mesh) out[w.id] = mesh;
  }
  return out;
};
