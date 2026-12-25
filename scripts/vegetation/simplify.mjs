/**
 * Index work for the bake, called by bake.py.
 *
 *   node simplify.mjs <job.json>
 *
 * job: { positions: file, jobs: [{ in, out, remap, target, error }] }
 * `positions` is float32 xyz per vertex, `in` and `out` are uint32 indices. Each job is simplified when
 * `target` is below its index count, then ordered for the vertex cache; `remap` receives the old vertex
 * number of each new vertex. Vertices are only dropped, never moved, so UVs and normals stay exact.
 */
import fs from 'node:fs';
import { MeshoptSimplifier, MeshoptEncoder } from 'meshoptimizer';

await Promise.all([MeshoptSimplifier.ready, MeshoptEncoder.ready]);

const read = (file, Type) => {
  const b = fs.readFileSync(file);
  return new Type(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
};
const write = (file, a) => fs.writeFileSync(file, Buffer.from(a.buffer, a.byteOffset, a.byteLength));

const job = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const positions = read(job.positions, Float32Array);
for (const j of job.jobs) {
  let idx = read(j.in, Uint32Array);
  // local vertex set, so each job only carries its own vertices
  const local = new Map();
  const old = [];
  idx = idx.map((v) => {
    let k = local.get(v);
    if (k === undefined) {
      k = old.length;
      local.set(v, k);
      old.push(v);
    }
    return k;
  });
  if (j.target < idx.length) {
    const p = new Float32Array(old.length * 3);
    old.forEach((v, i) => p.set(positions.subarray(v * 3, v * 3 + 3), i * 3));
    [idx] = MeshoptSimplifier.simplify(idx, p, 3, Math.floor(j.target / 3) * 3, j.error);
  }
  if (!idx.length) {
    write(j.out, new Uint32Array(0));
    write(j.remap, new Uint32Array(0));
    continue;
  }
  const [remap, unique] = MeshoptEncoder.reorderMesh(idx, true, false);
  const back = new Uint32Array(unique);
  remap.forEach((to, from) => {
    if (to !== 0xffffffff) back[to] = old[from];
  });
  write(j.out, idx);
  write(j.remap, back);
}
