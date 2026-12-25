/**
 * Mesh conversions of the manifold-3d adapter, moved verbatim from
 * `core/boolean/evaluate.ts` (design section 3.5): the weld that turns the
 * extruder's triangle soup into a connected indexed mesh, and the copy of a
 * manifold output mesh back into `MeshData`.
 */
import type { Mesh as ManifoldMesh } from 'manifold-3d';
import type { MeshData } from '../../mesh/extrude';

const WELD_GRID = 1e-4; // mm — dedup positions onto a 0.1-micron grid

/**
 * Weld coincident vertices so a triangle soup becomes a connected indexed mesh
 * (shared vertex along every edge), which manifold-3d requires to read it as a
 * closed solid. Positions are quantised to {@link WELD_GRID} before hashing.
 */
export const weldForCsg = (md: MeshData): { vertProperties: Float32Array; triVerts: Uint32Array } => {
  const n = md.positions.length / 3;
  const map = new Map<string, number>();
  const verts: number[] = [];
  const remap = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const x = md.positions[i * 3];
    const y = md.positions[i * 3 + 1];
    const z = md.positions[i * 3 + 2];
    const key = `${Math.round(x / WELD_GRID)},${Math.round(y / WELD_GRID)},${Math.round(z / WELD_GRID)}`;
    let idx = map.get(key);
    if (idx === undefined) {
      idx = verts.length / 3;
      verts.push(x, y, z);
      map.set(key, idx);
    }
    remap[i] = idx;
  }
  const triVerts = new Uint32Array(md.indices.length);
  for (let i = 0; i < md.indices.length; i++) triVerts[i] = remap[md.indices[i]];
  return { vertProperties: new Float32Array(verts), triVerts };
};

/** Copy a manifold output mesh into our `MeshData` (xyz positions + indices). */
export const fromManifoldMesh = (mesh: ManifoldMesh): MeshData => {
  const { numProp, vertProperties, triVerts } = mesh;
  const nVert = vertProperties.length / numProp;
  let positions: Float32Array;
  if (numProp === 3) {
    positions = new Float32Array(vertProperties); // copy out of WASM heap
  } else {
    positions = new Float32Array(nVert * 3);
    for (let v = 0; v < nVert; v++) {
      positions[v * 3] = vertProperties[v * numProp];
      positions[v * 3 + 1] = vertProperties[v * numProp + 1];
      positions[v * 3 + 2] = vertProperties[v * numProp + 2];
    }
  }
  return { positions, indices: new Uint32Array(triVerts) };
};
