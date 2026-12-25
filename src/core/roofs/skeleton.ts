/**
 * Roof solver 'roof-skeleton-2d@1' (roof stage 7): any simple footprint, with a
 * pitch per edge, through the `roof-skeleton-2d` block. It takes the
 * footprints the rect-envelope solver refuses (splayed walls, angled bays) and
 * every roof with a per-edge pitch.
 *
 * Eaves sit at one height. The roof's own pitch and overhang set it
 * (plateZ - overhang x tan(pitch)); an edge with its own pitch gets the
 * horizontal overhang that brings its plane down to that height, so every
 * plane still passes through the plate line. Gable edges take the verge
 * overhang and speed 0 in the skeleton.
 *
 * The skeleton's answer is checked before use, and a miss is 'unsupported'
 * with the reason: the faces sum to the eave outline, each face holds its own
 * eave edge (and each pitched edge is covered end to end), every vertex has one
 * height across the faces that meet there, and no point lies below the eaves.
 */
import type { Vec2 } from '../geometry/vec2';
import type { Vec3 } from '../geometry/vec3';
import { fail, ok, type Result } from '../blocks/port';
import { straightSkeleton } from '../blocks/roof-skeleton-2d';
import { polygonTriangulation2D } from '../blocks/polygon-triangulation-2d';
import { ringCrossesItself } from '../geometry/ringCrossing';
import { pointInPolygon } from '../geometry/pointInPolygon';
import type { RoofFace, RoofLineKind, RoofPart, RoofReason, RoofSolveInput, SolvedRoof } from './solve';

export const ROOF_SKELETON_SOLVER_ID = 'roof-skeleton-2d@1';

const MAX_PITCH = (80 * Math.PI) / 180;
const AREA_TOL = 1; // mm^2

interface Edge {
  a: Vec2;
  b: Vec2;
  orig: number;
  gable: boolean;
  pitch: number;
}

const signedArea = (r: readonly Vec2[]): number => {
  let s = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return s / 2;
};

const segDist = (q: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const s = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(a[0] + s * dx - q[0], a[1] + s * dy - q[1]);
};

const ringDist = (q: Vec2, ring: readonly Vec2[]): number => {
  let d = Infinity;
  for (let i = 0; i < ring.length; i++) d = Math.min(d, segDist(q, ring[i], ring[(i + 1) % ring.length]));
  return d;
};

/** Drop zero-length edges and merge collinear runs; a string is the refusal. */
const cleanEdges = (edges: Edge[]): Edge[] | string => {
  let es = edges.filter((e) => Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]) > 1e-3);
  for (let i = 0; i < es.length; i++) es[i] = { ...es[i], a: es[(i - 1 + es.length) % es.length].b };
  let changed = true;
  while (changed && es.length >= 3) {
    changed = false;
    for (let i = 0; i < es.length; i++) {
      const e = es[i];
      const f = es[(i + 1) % es.length];
      const d1: Vec2 = [e.b[0] - e.a[0], e.b[1] - e.a[1]];
      const d2: Vec2 = [f.b[0] - f.a[0], f.b[1] - f.a[1]];
      const l1 = Math.hypot(d1[0], d1[1]);
      const l2 = Math.hypot(d2[0], d2[1]);
      const cr = (d1[0] * d2[1] - d1[1] * d2[0]) / (l1 * l2);
      if (Math.abs(cr) > 1e-9) continue;
      if (d1[0] * d2[0] + d1[1] * d2[1] < 0) return 'the outline folds back on itself';
      if (e.gable !== f.gable) return `edges ${e.orig} and ${f.orig} are in line but only one is a gable`;
      if (!e.gable && Math.abs(e.pitch - f.pitch) > 1e-9) return `edges ${e.orig} and ${f.orig} are in line with different pitches`;
      const merged: Edge = { ...e, b: f.b, orig: Math.min(e.orig, f.orig) };
      const j = (i + 1) % es.length;
      es = es.filter((_, k) => k !== i && k !== j);
      es.splice(j === 0 ? es.length : i, 0, merged);
      changed = true;
      break;
    }
  }
  return es.length >= 3 ? es : 'fewer than three edges';
};

export const solveRoofSkeleton = (input: RoofSolveInput): Result<SolvedRoof, RoofReason> => {
  const { pitch, plateZ, overhang, thickness } = input;
  const verge = input.vergeOverhang ?? 0;
  const overrides = (input.pitches ?? []).filter((p): p is number => p !== undefined && p !== null);
  const nums = [pitch, plateZ, overhang, verge, thickness, ...overrides, ...input.footprint.flat()];
  if (!nums.every(Number.isFinite)) return fail('invalid-input', 'a value is not a finite number');
  if (!(pitch > 0 && pitch < MAX_PITCH)) return fail('invalid-input', 'pitch must be between 0 and 80 degrees');
  if (!overrides.every((p) => p > 0 && p < MAX_PITCH)) return fail('invalid-input', 'an edge pitch must be between 0 and 80 degrees');
  if (overhang < 0 || verge < 0) return fail('invalid-input', 'overhangs cannot be negative');
  if (!(thickness > 0)) return fail('invalid-input', 'thickness must be above zero');
  const fp = input.footprint;
  if (fp.length < 3) return fail('invalid-input', 'fewer than three corners');

  let edges: Edge[] = fp.map((a, i) => ({
    a: [a[0], a[1]] as Vec2,
    b: [fp[(i + 1) % fp.length][0], fp[(i + 1) % fp.length][1]] as Vec2,
    orig: i,
    gable: !!input.gable?.[i],
    pitch: input.pitches?.[i] ?? pitch,
  }));
  const cleaned = cleanEdges(edges);
  if (typeof cleaned === 'string') return fail('invalid-input', cleaned);
  edges = cleaned;
  const area0 = signedArea(edges.map((e) => e.a));
  if (Math.abs(area0) < AREA_TOL) return fail('invalid-input', 'the outline has no area');
  if (area0 < 0) edges = edges.reverse().map((e) => ({ ...e, a: e.b, b: e.a }));
  if (!edges.some((e) => !e.gable)) return fail('no-pitched-edge', 'every edge is a gable');
  if (ringCrossesItself(edges.map((e) => e.a))) return fail('invalid-input', 'the outline crosses itself');

  // Eave outline: every edge line pushed out so its plane meets the common eave height.
  const rise = overhang * Math.tan(pitch);
  const eaveZ = plateZ - rise;
  const n = edges.length;
  const dirs: Vec2[] = edges.map((e) => {
    const l = Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]);
    return [(e.b[0] - e.a[0]) / l, (e.b[1] - e.a[1]) / l];
  });
  const normals: Vec2[] = dirs.map((d) => [-d[1], d[0]]); // inward on a counter-clockwise ring
  const bases: Vec2[] = edges.map((e, i) => {
    const off = e.gable ? verge : rise / Math.tan(e.pitch);
    return [e.a[0] - normals[i][0] * off, e.a[1] - normals[i][1] * off];
  });
  const eave: Vec2[] = [];
  for (let k = 0; k < n; k++) {
    const p = (k - 1 + n) % n;
    const det = dirs[p][0] * dirs[k][1] - dirs[p][1] * dirs[k][0];
    if (Math.abs(det) < 1e-9) return fail('invalid-input', `edges ${edges[p].orig} and ${edges[k].orig} are in line`);
    const wx = bases[k][0] - bases[p][0];
    const wy = bases[k][1] - bases[p][1];
    const s = (wx * dirs[k][1] - wy * dirs[k][0]) / det;
    eave.push([bases[p][0] + s * dirs[p][0], bases[p][1] + s * dirs[p][1]]);
  }
  for (let k = 0; k < n; k++) {
    const a = eave[k];
    const b = eave[(k + 1) % n];
    if ((b[0] - a[0]) * dirs[k][0] + (b[1] - a[1]) * dirs[k][1] <= 1e-3)
      return fail('invalid-input', `the overhang swallows edge ${edges[k].orig}`);
  }
  if (ringCrossesItself(eave)) return fail('invalid-input', 'the overhang makes the eave outline cross itself');
  const outlineArea = signedArea(eave);

  const sk = straightSkeleton({ ring: eave, speeds: edges.map((e) => (e.gable ? 0 : 1 / Math.tan(e.pitch))) });
  if (!sk.ok) {
    const reason: RoofReason = sk.reason === 'invalid-input' || sk.reason === 'engine-error' ? sk.reason : 'unsupported';
    // The wavefront numbers edges along the cleaned eave ring; name the footprint edges instead.
    const orig = (k: string): number => edges[Number(k)]?.orig ?? Number(k);
    const detail = (sk.detail ?? sk.reason).replace(/\bedges? (\d+)(?: and (\d+))?/g, (_w, a: string, b?: string) =>
      b !== undefined ? `edges ${orig(a)} and ${orig(b)}` : `edge ${orig(a)}`,
    );
    return fail(reason, `straight skeleton: ${detail}`);
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of eave) {
    minX = Math.min(minX, p[0]);
    maxX = Math.max(maxX, p[0]);
    minY = Math.min(minY, p[1]);
    maxY = Math.max(maxY, p[1]);
  }
  const span = Math.hypot(maxX - minX, maxY - minY);
  const tolLen = Math.max(1e-3, 1e-6 * span);
  const tolZ = Math.max(0.05, 2e-6 * span);

  const planeZ = (k: number, q: Vec2): number =>
    eaveZ + Math.tan(edges[k].pitch) * (normals[k][0] * (q[0] - eave[k][0]) + normals[k][1] * (q[1] - eave[k][1]));

  interface LocalFace {
    k: number;
    outer: Vec2[];
    holes: Vec2[][];
    area: number;
  }
  const faces: LocalFace[] = sk.value.faces.map((f) => ({
    k: f.edge,
    outer: f.outer,
    holes: f.holes,
    area: Math.abs(signedArea(f.outer)) - f.holes.reduce((s, h) => s + Math.abs(signedArea(h)), 0),
  }));

  // Check 1: the faces tile the eave outline.
  const faceArea = faces.reduce((s, f) => s + f.area, 0);
  if (Math.abs(faceArea - outlineArea) > Math.max(AREA_TOL * 4, outlineArea * 1e-6))
    return fail('unsupported', `the roof faces cover ${faceArea.toFixed(0)} of ${outlineArea.toFixed(0)} mm2`);

  // Check 2: every face holds its own eave edge, and every pitched edge is covered end to end.
  const onEdge = (k: number, a: Vec2, b: Vec2): number => {
    const p = eave[k];
    const q = eave[(k + 1) % n];
    if (segDist(a, p, q) > tolLen || segDist(b, p, q) > tolLen) return 0;
    return Math.hypot(b[0] - a[0], b[1] - a[1]);
  };
  const covered = new Array<number>(n).fill(0);
  for (const f of faces) {
    let held = 0;
    for (let i = 0; i < f.outer.length; i++) held += onEdge(f.k, f.outer[i], f.outer[(i + 1) % f.outer.length]);
    if (held <= tolLen) return fail('unsupported', `a roof plane of edge ${edges[f.k].orig} does not reach its eave`);
    covered[f.k] += held;
  }
  for (let k = 0; k < n; k++) {
    if (edges[k].gable) continue;
    const len = Math.hypot(eave[(k + 1) % n][0] - eave[k][0], eave[(k + 1) % n][1] - eave[k][1]);
    if (Math.abs(covered[k] - len) > 4 * tolLen)
      return fail('unsupported', `the eave of edge ${edges[k].orig} is covered for ${covered[k].toFixed(0)} of ${len.toFixed(0)} mm`);
  }

  // Check 3: one height per vertex across the faces meeting there, none below the eaves.
  for (const f of faces)
    for (const v of [f.outer, ...f.holes].flat()) {
      const z = planeZ(f.k, v);
      if (z < eaveZ - tolZ) return fail('unsupported', `a roof plane of edge ${edges[f.k].orig} drops below the eaves`);
      for (const g of faces) {
        if (g === f || ringDist(v, g.outer) > tolLen) continue;
        const zg = planeZ(g.k, v);
        if (Math.abs(zg - z) > tolZ)
          return fail('unsupported', `the planes of edges ${edges[f.k].orig} and ${edges[g.k].orig} meet ${Math.abs(zg - z).toFixed(1)} mm apart`);
      }
    }

  const inFace = (f: LocalFace, q: Vec2): boolean =>
    (pointInPolygon(q, f.outer) || ringDist(q, f.outer) <= 1e-4) && !f.holes.some((h) => pointInPolygon(q, h) && ringDist(q, h) > 1e-4);
  const inOutline = (q: Vec2): boolean => pointInPolygon(q, eave) || ringDist(q, eave) <= 1e-4;
  const heightAt = (q: Vec2): number | null => {
    if (!inOutline(q)) return null;
    for (const f of faces) if (inFace(f, q)) return planeZ(f.k, q);
    let best: LocalFace | null = null;
    let bestD = Infinity;
    for (const f of faces) {
      const d = ringDist(q, f.outer);
      if (d < bestD) {
        bestD = d;
        best = f;
      }
    }
    return best ? planeZ(best.k, q) : null;
  };

  // Lines: face boundaries split at every face vertex, deduped, classified from the surface.
  const verts: Vec2[] = faces.flatMap((f) => [f.outer, ...f.holes].flat());
  const keyOf = (p: Vec2): string => `${p[0].toFixed(3)},${p[1].toFixed(3)}`;
  const segs = new Map<string, [Vec2, Vec2]>();
  for (const f of faces)
    for (const r of [f.outer, ...f.holes])
      for (let i = 0; i < r.length; i++) {
        const a = r[i];
        const b = r[(i + 1) % r.length];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len2 = dx * dx + dy * dy;
        if (len2 < 1e-6) continue;
        const cuts = [0, 1];
        for (const v of verts) {
          const s = ((v[0] - a[0]) * dx + (v[1] - a[1]) * dy) / len2;
          if (s <= 1e-9 || s >= 1 - 1e-9) continue;
          if (Math.hypot(a[0] + s * dx - v[0], a[1] + s * dy - v[1]) < tolLen) cuts.push(s);
        }
        cuts.sort((p, q) => p - q);
        for (let c = 0; c + 1 < cuts.length; c++) {
          const p: Vec2 = [a[0] + cuts[c] * dx, a[1] + cuts[c] * dy];
          const q: Vec2 = [a[0] + cuts[c + 1] * dx, a[1] + cuts[c + 1] * dy];
          const ka = keyOf(p);
          const kb = keyOf(q);
          if (ka === kb) continue;
          const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
          if (!segs.has(key)) segs.set(key, [p, q]);
        }
      }

  const local: { kind: RoofLineKind; a: Vec2; b: Vec2 }[] = [];
  for (const [a, b] of segs.values()) {
    const m: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    let on = -1;
    for (let k = 0; k < n && on < 0; k++) if (segDist(a, eave[k], eave[(k + 1) % n]) <= tolLen && segDist(b, eave[k], eave[(k + 1) % n]) <= tolLen) on = k;
    if (on >= 0) {
      const za = heightAt(a) ?? eaveZ;
      const zb = heightAt(b) ?? eaveZ;
      const flat = Math.abs(za - eaveZ) < tolZ && Math.abs(zb - eaveZ) < tolZ;
      local.push({ kind: edges[on].gable && !flat ? 'verge' : 'eave', a, b });
      continue;
    }
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    const eps = Math.min(0.5, len / 8);
    const nrm: Vec2 = [(-dy / len) * eps, (dx / len) * eps];
    const z0 = heightAt(m);
    const zl = heightAt([m[0] + nrm[0], m[1] + nrm[1]]);
    const zr = heightAt([m[0] - nrm[0], m[1] - nrm[1]]);
    if (z0 === null || zl === null || zr === null) continue;
    const bend = z0 - (zl + zr) / 2;
    if (Math.abs(bend) < 1e-6 * Math.max(1, eps)) continue; // a seam between coplanar planes
    const za = heightAt(a) ?? z0;
    const zb = heightAt(b) ?? z0;
    const kind: RoofLineKind = bend < 0 ? 'valley' : Math.abs(za - zb) < tolZ ? 'ridge' : 'hip';
    local.push({ kind, a, b });
  }

  // Merge collinear runs of one kind through vertices where exactly two of that kind meet.
  let merging = true;
  while (merging) {
    merging = false;
    const ends = new Map<string, number[]>();
    local.forEach((l, i) => {
      for (const p of [l.a, l.b]) {
        const k = `${l.kind}@${keyOf(p)}`;
        ends.set(k, [...(ends.get(k) ?? []), i]);
      }
    });
    for (const [k, ids] of ends) {
      if (ids.length !== 2) continue;
      const [i, j] = ids;
      const l1 = local[i];
      const l2 = local[j];
      const at = k.slice(k.indexOf('@') + 1);
      const p1 = keyOf(l1.a) === at ? l1.b : l1.a;
      const p2 = keyOf(l2.a) === at ? l2.b : l2.a;
      const mid = keyOf(l1.a) === at ? l1.a : l1.b;
      const span2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
      if (span2 < 1e-9) continue;
      const cr = (mid[0] - p1[0]) * (p2[1] - p1[1]) - (mid[1] - p1[1]) * (p2[0] - p1[0]);
      if (Math.abs(cr) > tolLen * span2) continue;
      const z1 = heightAt(p1);
      const z2 = heightAt(p2);
      const zm = heightAt(mid);
      if (z1 === null || z2 === null || zm === null) continue;
      const s = Math.hypot(mid[0] - p1[0], mid[1] - p1[1]) / span2;
      if (Math.abs(zm - (z1 + s * (z2 - z1))) > tolZ) continue;
      local[i] = { kind: l1.kind, a: p1, b: p2 };
      local.splice(j, 1);
      merging = true;
      break;
    }
  }

  // Parts and faces.
  const parts: RoofPart[] = [];
  const outFaces: RoofFace[] = [];
  let ridgeZ = -Infinity;
  for (const f of faces) {
    const edgePitch = edges[f.k].pitch;
    const vertical = thickness / Math.cos(edgePitch);
    const rings = [f.outer, ...f.holes];
    const flat: number[] = [];
    const holeStarts: number[] = [];
    for (let r = 0; r < rings.length; r++) {
      if (r > 0) holeStarts.push(flat.length / 2);
      for (const p of rings[r]) flat.push(p[0], p[1]);
    }
    const tri = polygonTriangulation2D.get().triangulate(flat, holeStarts);
    if (!tri.ok) return fail('engine-error', `triangulation: ${tri.reason}`);
    const nv = flat.length / 2;
    const positions: number[] = [];
    for (let v = 0; v < nv; v++) {
      const p: Vec2 = [flat[2 * v], flat[2 * v + 1]];
      const z = planeZ(f.k, p);
      ridgeZ = Math.max(ridgeZ, z);
      positions.push(p[0], p[1], z);
    }
    for (let v = 0; v < nv; v++) positions.push(positions[3 * v], positions[3 * v + 1], positions[3 * v + 2] - vertical);
    const indices: number[] = [];
    const ids = tri.value;
    for (let t = 0; t + 2 < ids.length; t += 3) {
      let [i0, i1, i2] = [ids[t], ids[t + 1], ids[t + 2]];
      const c =
        (flat[2 * i1] - flat[2 * i0]) * (flat[2 * i2 + 1] - flat[2 * i0 + 1]) -
        (flat[2 * i1 + 1] - flat[2 * i0 + 1]) * (flat[2 * i2] - flat[2 * i0]);
      if (c < 0) [i1, i2] = [i2, i1];
      indices.push(i0, i1, i2);
      indices.push(i0 + nv, i2 + nv, i1 + nv);
    }
    let base = 0;
    for (const r of rings) {
      for (let v = 0; v < r.length; v++) {
        const a = base + v;
        const b = base + ((v + 1) % r.length);
        indices.push(a, a + nv, b + nv, a, b + nv, b);
      }
      base += r.length;
    }
    const orig = edges[f.k].orig;
    parts.push({ edge: orig, positions, indices });
    const lift = (p: Vec2): Vec3 => [p[0], p[1], planeZ(f.k, p)];
    outFaces.push({
      edge: orig,
      outer: f.outer.map((p) => [p[0], p[1]] as Vec2),
      holes: f.holes.map((h) => h.map((p) => [p[0], p[1]] as Vec2)),
      outer3: f.outer.map(lift),
      holes3: f.holes.map((h) => h.map(lift)),
      fall: [-normals[f.k][0], -normals[f.k][1]],
      area: f.area,
      pitch: edgePitch,
    });
  }

  return ok({
    solver: ROOF_SKELETON_SOLVER_ID,
    faces: outFaces,
    lines: local.map((l) => ({
      kind: l.kind,
      a: [l.a[0], l.a[1], heightAt(l.a) ?? eaveZ] as Vec3,
      b: [l.b[0], l.b[1], heightAt(l.b) ?? eaveZ] as Vec3,
    })),
    eaveOutline: eave.map((p) => [p[0], p[1]] as Vec2),
    eaveZ,
    ridgeZ,
    parts,
    heightAt,
  });
};
