/**
 * Creasing without string hashing (incremental scale stage 17, hub edits at
 * 10x). No React, no store, no DOM, no three: importable in the crease worker.
 *
 * three's `EdgesGeometry` and `toCreasedNormals` find coincident vertices by
 * building a string per triangle corner (`"x,y,z"`, and for EdgesGeometry a
 * second string per edge and direction); in a 10x hub-edit profile they took
 * 264 and 121 ms of self time, most of it in those strings and their garbage.
 * The two functions here compute the same arrays, value for value and in the
 * same order: the same quantised keys (`Math.round(v * 1e4)` for edges,
 * `~~(v * (1 + 1e-10) * 1e2)` for normals), the same float operations in the
 * same order, the same first-come edge pairing, and the unmatched edges in
 * the order they were first met. The keys are interned once per vertex index
 * in a numeric hash table, and edges are keyed by a pair of interned ids.
 *
 * Oracle: tests/creaseFast.test.ts compares both with three's functions on
 * every wall, slab, extrusion and opening mesh of the medium and large stress
 * models and on hand-made degenerate meshes, element for element.
 */

/** The mesh a crease reads (core's MeshData, structurally). */
export interface CreaseMesh {
  positions: Float32Array;
  indices: Uint32Array | Uint16Array;
}

/** three's `MathUtils.DEG2RAD`. */
const DEG2RAD = Math.PI / 180;

/**
 * Dense ids for the vertices of `positions` by quantised key: two vertices
 * get the same id when their keys are equal. `mode` 0 is EdgesGeometry's key
 * (`Math.round(v * 1e4)`), 1 is toCreasedNormals' (`~~(v * hashMultiplier)`).
 * Returns null when a key is not a finite number (the string keys would treat
 * NaN as equal to NaN; the callers then use three's own code).
 */
const internVertices = (positions: Float32Array, mode: 0 | 1): Int32Array | null => {
  const n = (positions.length / 3) | 0;
  const ids = new Int32Array(n);
  let cap = 16;
  while (cap < n * 2) cap <<= 1;
  const mask = cap - 1;
  const table = new Int32Array(cap).fill(-1);
  const keys = new Float64Array(n * 3);
  let count = 0;
  const precision = 1e4;
  const hashMultiplier = (1 + 1e-10) * 1e2;
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    let kx: number;
    let ky: number;
    let kz: number;
    if (mode === 0) {
      kx = Math.round(x * precision);
      ky = Math.round(y * precision);
      kz = Math.round(z * precision);
      if (!Number.isFinite(kx) || !Number.isFinite(ky) || !Number.isFinite(kz)) return null;
      // -0 prints as "0": the same key as 0.
      if (kx === 0) kx = 0;
      if (ky === 0) ky = 0;
      if (kz === 0) kz = 0;
    } else {
      kx = ~~(x * hashMultiplier);
      ky = ~~(y * hashMultiplier);
      kz = ~~(z * hashMultiplier);
    }
    // Low and high 32 bits of each integer key, mixed.
    let h = Math.imul(kx | 0, 0x9e3779b1) ^ Math.imul((kx / 4294967296) | 0, 0x85ebca77);
    h = Math.imul(h ^ (ky | 0), 0xc2b2ae3d) ^ Math.imul((ky / 4294967296) | 0, 0x27d4eb2f);
    h = Math.imul(h ^ (kz | 0), 0x165667b1) ^ Math.imul((kz / 4294967296) | 0, 0x9e3779b1);
    h ^= h >>> 15;
    let s = h & mask;
    for (;;) {
      const id = table[s];
      if (id < 0) {
        table[s] = count;
        keys[count * 3] = kx;
        keys[count * 3 + 1] = ky;
        keys[count * 3 + 2] = kz;
        ids[i] = count++;
        break;
      }
      if (keys[id * 3] === kx && keys[id * 3 + 1] === ky && keys[id * 3 + 2] === kz) {
        ids[i] = id;
        break;
      }
      s = (s + 1) & mask;
    }
  }
  return ids;
};

/**
 * The crease-edge segments of `mesh` at `thresholdAngle` degrees, flat
 * (x, y, z per endpoint, pairs in order): the position array of
 * `new THREE.EdgesGeometry(indexed mesh, thresholdAngle)` (three 0.169), or
 * null when the mesh has a non-finite coordinate.
 */
export const fastEdgeSegments = (mesh: CreaseMesh, thresholdAngle: number): Float32Array | null => {
  const pos = mesh.positions;
  const idx = mesh.indices;
  const vid = internVertices(pos, 0);
  if (!vid) return null;
  const thresholdDot = Math.cos(DEG2RAD * thresholdAngle);
  const nVerts = vid.length;
  // Edge records, in the order they were first stored: corner indices and the triangle normal.
  const tris = (idx.length / 3) | 0;
  const recI0 = new Int32Array(tris * 3);
  const recI1 = new Int32Array(tris * 3);
  const recN = new Float64Array(tris * 9);
  const live = new Uint8Array(tris * 3);
  let recs = 0;
  // Directed edge key (id0 * nVerts + id1) -> record, or -1 once matched (kept, like three's null).
  const edges = new Map<number, number>();
  const out: number[] = [];
  const ia = [0, 0, 0];
  const hv = [0, 0, 0];
  const cx = [0, 0, 0];
  const cy = [0, 0, 0];
  const cz = [0, 0, 0];
  for (let t = 0; t < tris; t++) {
    ia[0] = idx[t * 3];
    ia[1] = idx[t * 3 + 1];
    ia[2] = idx[t * 3 + 2];
    for (let k = 0; k < 3; k++) {
      cx[k] = pos[ia[k] * 3];
      cy[k] = pos[ia[k] * 3 + 1];
      cz[k] = pos[ia[k] * 3 + 2];
      hv[k] = vid[ia[k]];
    }
    // Triangle.getNormal: (c - b) x (a - b), scaled by 1 / sqrt(lengthSq), or zero.
    const ux = cx[2] - cx[1];
    const uy = cy[2] - cy[1];
    const uz = cz[2] - cz[1];
    const vx = cx[0] - cx[1];
    const vy = cy[0] - cy[1];
    const vz = cz[0] - cz[1];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const lsq = nx * nx + ny * ny + nz * nz;
    if (lsq > 0) {
      const s = 1 / Math.sqrt(lsq);
      nx *= s;
      ny *= s;
      nz *= s;
    } else {
      nx = 0;
      ny = 0;
      nz = 0;
    }
    if (hv[0] === hv[1] || hv[1] === hv[2] || hv[2] === hv[0]) continue;
    for (let j = 0; j < 3; j++) {
      const jn = (j + 1) % 3;
      const key = hv[j] * nVerts + hv[jn];
      const rkey = hv[jn] * nVerts + hv[j];
      const r = edges.get(rkey);
      if (r !== undefined && r >= 0) {
        if (nx * recN[r * 3] + ny * recN[r * 3 + 1] + nz * recN[r * 3 + 2] <= thresholdDot) {
          out.push(cx[j], cy[j], cz[j], cx[jn], cy[jn], cz[jn]);
        }
        live[r] = 0;
        edges.set(rkey, -1);
      } else if (!edges.has(key)) {
        recI0[recs] = ia[j];
        recI1[recs] = ia[jn];
        recN[recs * 3] = nx;
        recN[recs * 3 + 1] = ny;
        recN[recs * 3 + 2] = nz;
        live[recs] = 1;
        edges.set(key, recs++);
      }
    }
  }
  // Unmatched edges in the order they were stored (three's object key order).
  for (let r = 0; r < recs; r++) {
    if (!live[r]) continue;
    const a = recI0[r] * 3;
    const b = recI1[r] * 3;
    out.push(pos[a], pos[a + 1], pos[a + 2], pos[b], pos[b + 1], pos[b + 2]);
  }
  return Float32Array.from(out);
};

/**
 * The creased faces of `mesh` at `creaseAngleDeg` degrees: the non-indexed
 * positions and the normals of `toCreasedNormals(indexed mesh, degToRad(angle))`
 * (three 0.169).
 */
export const fastCreasedFaces = (mesh: CreaseMesh, creaseAngleDeg: number): { position: Float32Array; normal: Float32Array } => {
  const pos = mesh.positions;
  const idx = mesh.indices;
  const creaseDot = Math.cos(creaseAngleDeg * DEG2RAD);
  const corners = idx.length;
  const tris = (corners / 3) | 0;
  // toNonIndexed: one position per corner.
  const position = new Float32Array(corners * 3);
  for (let c = 0; c < corners; c++) {
    const s = idx[c] * 3;
    position[c * 3] = pos[s];
    position[c * 3 + 1] = pos[s + 1];
    position[c * 3 + 2] = pos[s + 2];
  }
  // Interned on the non-indexed copy (equal values per corner as per index).
  const vid = internVertices(position, 1)!;
  // Face normals: crossVectors(c - b, a - b).normalize().
  const fn = new Float64Array(tris * 3);
  for (let t = 0; t < tris; t++) {
    const a = t * 9;
    const ax = position[a], ay = position[a + 1], az = position[a + 2];
    const bx = position[a + 3], by = position[a + 4], bz = position[a + 5];
    const cx = position[a + 6], cy = position[a + 7], cz = position[a + 8];
    const ux = cx - bx, uy = cy - by, uz = cz - bz;
    const vx = ax - bx, vy = ay - by, vz = az - bz;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    const s = 1 / len;
    nx *= s;
    ny *= s;
    nz *= s;
    fn[t * 3] = nx;
    fn[t * 3 + 1] = ny;
    fn[t * 3 + 2] = nz;
  }
  // The normals pushed to each key, in push order (triangle, then corner): CSR lists.
  let groups = 0;
  for (let c = 0; c < corners; c++) if (vid[c] + 1 > groups) groups = vid[c] + 1;
  const start = new Int32Array(groups + 1);
  for (let c = 0; c < corners; c++) start[vid[c] + 1]++;
  for (let g = 0; g < groups; g++) start[g + 1] += start[g];
  const fill = start.slice(0, groups);
  const list = new Int32Array(corners);
  for (let c = 0; c < corners; c++) list[fill[vid[c]]++] = (c / 3) | 0;
  const normal = new Float32Array(corners * 3);
  for (let c = 0; c < corners; c++) {
    const t = (c / 3) | 0;
    const tx = fn[t * 3], ty = fn[t * 3 + 1], tz = fn[t * 3 + 2];
    let sx = 0;
    let sy = 0;
    let sz = 0;
    const g = vid[c];
    for (let k = start[g], e = start[g + 1]; k < e; k++) {
      const o = list[k] * 3;
      const ox = fn[o], oy = fn[o + 1], oz = fn[o + 2];
      if (tx * ox + ty * oy + tz * oz > creaseDot) {
        sx += ox;
        sy += oy;
        sz += oz;
      }
    }
    const len = Math.sqrt(sx * sx + sy * sy + sz * sz) || 1;
    const s = 1 / len;
    normal[c * 3] = sx * s;
    normal[c * 3 + 1] = sy * s;
    normal[c * 3 + 2] = sz * s;
  }
  return { position, normal };
};
