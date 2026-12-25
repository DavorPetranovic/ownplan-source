/**
 * Terrain as a boolean operand (terrain solid ops, 2026-11-11): checks run on
 * the open base TIN before it is closed into a solid, so a cut that cannot
 * work fails with a named reason instead of a console warning.
 *
 * - 'pinched-rim': two open-edge loops share a vertex (a hole touching the
 *   boundary or another hole). The closed body would be non-manifold there.
 * - 'not-closed': the open edges do not form closed loops, or an edge is used
 *   twice in one direction (a broken TIN).
 * - 'far-from-origin': a coordinate past 1e7 mm, where the Float32 positions
 *   the CSG engine reads lose millimetre precision (the ulp reaches 1 mm).
 */
import type { MeshData } from '../mesh/extrude';
import type { Vec3 } from '../geometry/vec3';

export type TerrainPreflightReason = 'pinched-rim' | 'not-closed' | 'far-from-origin';

/** |coordinate| (mm) past which a terrain is refused as an operand. */
export const TERRAIN_FAR_LIMIT = 1e7;

/** Welding grid (mm) for edge matching: the same as the boolean sweep's outline walk. */
const KEY = 1e-3;

export interface OpenEdgeLoops {
  /** Each open-edge loop as its vertex positions, in walk order. */
  loops: Vec3[][];
  /** A vertex starts (or ends) more than one open edge: loops touch there. */
  pinched: boolean;
  /** Every open edge sits on a closed loop and no edge repeats in one direction. */
  closed: boolean;
}

const weld = (m: MeshData): { ids: number[]; verts: Vec3[] } => {
  const p = m.positions;
  const byKey = new Map<string, number>();
  const verts: Vec3[] = [];
  const ids: number[] = [];
  for (let i = 0; i < p.length; i += 3) {
    const k = `${Math.round(p[i] / KEY)},${Math.round(p[i + 1] / KEY)},${Math.round(p[i + 2] / KEY)}`;
    let id = byKey.get(k);
    if (id === undefined) {
      id = verts.length;
      byKey.set(k, id);
      verts.push([p[i], p[i + 1], p[i + 2]]);
    }
    ids.push(id);
  }
  return { ids, verts };
};

/** Directed edge counts of a mesh over welded vertex ids. */
const directedEdges = (m: MeshData, ids: number[]): Map<string, number> => {
  const edges = new Map<string, number>();
  const idx = m.indices;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = ids[idx[t + e]];
      const b = ids[idx[t + ((e + 1) % 3)]];
      if (a === b) continue; // collapsed by the weld
      const k = `${a}>${b}`;
      edges.set(k, (edges.get(k) ?? 0) + 1);
    }
  }
  return edges;
};

/** The open (boundary and hole-rim) edge loops of a surface mesh. */
export const openEdgeLoops = (tin: MeshData): OpenEdgeLoops => {
  const { ids, verts } = weld(tin);
  const edges = directedEdges(tin, ids);
  let closed = true;
  const out = new Map<number, number[]>();
  const inCount = new Map<number, number>();
  for (const [k, count] of edges) {
    if (count > 1) closed = false;
    const [a, b] = k.split('>').map(Number);
    if (edges.has(`${b}>${a}`)) continue;
    const list = out.get(a);
    if (list) list.push(b);
    else out.set(a, [b]);
    inCount.set(b, (inCount.get(b) ?? 0) + 1);
  }
  let pinched = false;
  for (const l of out.values()) if (l.length > 1) pinched = true;
  for (const c of inCount.values()) if (c > 1) pinched = true;

  const loops: Vec3[][] = [];
  const used = new Set<string>();
  for (const [start, nexts] of out) {
    for (const first of nexts) {
      if (used.has(`${start}>${first}`)) continue;
      used.add(`${start}>${first}`);
      const loop: Vec3[] = [verts[start]];
      let cur = first;
      let guard = edges.size + 1;
      while (cur !== start && guard-- > 0) {
        loop.push(verts[cur]);
        const next = (out.get(cur) ?? []).find((n) => !used.has(`${cur}>${n}`));
        if (next === undefined) {
          closed = false; // dead end: the open edges do not form a loop
          break;
        }
        used.add(`${cur}>${next}`);
        cur = next;
      }
      loops.push(loop);
    }
  }
  return { loops, pinched, closed };
};

/** Whether every directed edge of a mesh has exactly one reverse twin (a closed, oriented 2-manifold edge set). */
export const meshIsClosed = (m: MeshData): boolean => {
  const { ids } = weld(m);
  const edges = directedEdges(m, ids);
  if (edges.size === 0) return false;
  for (const [k, count] of edges) {
    if (count !== 1) return false;
    const [a, b] = k.split('>');
    if (edges.get(`${b}>${a}`) !== 1) return false;
  }
  return true;
};

/** Why a terrain TIN cannot be closed into a CSG operand, or null when it can. */
export const terrainPreflight = (tin: MeshData): TerrainPreflightReason | null => {
  if (tin.indices.length < 3) return 'not-closed';
  for (let i = 0; i < tin.positions.length; i++) {
    if (!(Math.abs(tin.positions[i]) <= TERRAIN_FAR_LIMIT)) return 'far-from-origin';
  }
  const loops = openEdgeLoops(tin);
  if (loops.pinched) return 'pinched-rim';
  if (!loops.closed || loops.loops.length === 0) return 'not-closed';
  return null;
};
