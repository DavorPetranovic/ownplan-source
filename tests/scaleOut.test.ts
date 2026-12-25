/**
 * Stage 17 guard: the scale-out generator (core/stress/replicate.ts) builds a
 * coherent model. On medium repeated three times:
 * - the commit pipeline's settle changes nothing (no link, glue, host or
 *   member placement disagrees with what the copy carries);
 * - every copy draws the source's walls, solids (slabs, group members, fit-out),
 *   roofs, stairs and terrain moved by its offset, vertex for vertex, and its
 *   rooms resolve to the source's outlines moved the same way;
 * - every per-copy reference points inside its own copy or at a shared table.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { resolveRoomBoundary, serializeModel, stairSite, terrainMesh, type Id, type SceneModel } from '@core/index';
import { settleStressModel } from '@core/stress/generate';
import { copyOffset, copySuffix, replicateModel } from '@core/stress/replicate';
import { generateStressProject } from '@state/stress/catalog';
import { ElementMeshCache } from '@core/mesh/elementMeshCache';
import { BodyLease, BodyStore } from '../src/render/scene3d/bodyStore';
import { extrusionItems3d, wallItems3d, WallSeamCache, type SolidItem3d } from '../src/render/scene3d/drawItems3d';
import { roofParts3d } from '../src/render/scene3d/roofParts3d';
import { stairParts3dIn } from '../src/render/scene3d/stairParts3d';

const N = 3;
const source = generateStressProject('medium', 1);
const campus = replicateModel(source, N);

/** World vertices of a drawn solid (its placement applied). */
const worldOf = (it: SolidItem3d): Float32Array => {
  const pos = it.body.geom.getAttribute('position') as THREE.BufferAttribute;
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(...(it.position ?? [0, 0, 0])),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(...(it.rotation ?? [0, 0, 0]))),
    new THREE.Vector3(1, 1, 1),
  );
  const v = new THREE.Vector3();
  const out = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(m);
    out.set([v.x, v.y, v.z], i * 3);
  }
  return out;
};

/** Largest coordinate difference between `copy` and `src` moved by `d` (Infinity when the counts differ). */
const worstShift = (src: ArrayLike<number>, copy: ArrayLike<number>, d: readonly number[], stride = 3): number => {
  if (src.length !== copy.length) return Infinity;
  let worst = 0;
  for (let i = 0; i < src.length; i++) {
    const c = i % stride;
    const want = src[i] + (c < 2 ? d[c] : 0);
    worst = Math.max(worst, Math.abs(copy[i] - want));
  }
  return worst;
};

/** Source id of a copied id and the copy number (0 for the source). */
const copyOf = (id: string): [string, number] => {
  const m = /^(.*)_c(\d+)$/.exec(id);
  return m ? [m[1], Number(m[2])] : [id, 0];
};

describe('scale-out generator (stage 17)', () => {
  const cols = Math.ceil(Math.sqrt(N));
  // The pitch the generator used, read back from a copied wall.
  const wid = Object.keys(source.walls)[0];
  const pitch = (k: number): [number, number] => {
    const a = source.walls[wid].baseline[0];
    const b = campus.walls[wid + copySuffix(k)].baseline[0];
    return [b[0] - a[0], b[1] - a[1]];
  };

  it('repeats every per-copy table n times and keeps shared tables single', () => {
    for (const t of ['walls', 'edges', 'extrusions', 'groups', 'componentDefs', 'links', 'glues', 'rooms', 'stairs', 'railings', 'openings', 'terrains'] as const) {
      expect(Object.keys(campus[t] ?? {}).length, t).toBe(N * Object.keys(source[t] ?? {}).length);
    }
    for (const t of ['levels', 'parameters', 'materials', 'openingTypes', 'views', 'sheets', 'sectionLines'] as const) {
      expect(Object.keys(campus[t] ?? {}).length, t).toBe(Object.keys(source[t] ?? {}).length);
    }
    // Offsets are a grid of non-overlapping sites.
    expect(pitch(1)[0]).toBeGreaterThan(0);
    for (let k = 1; k < N; k++) {
      const p1 = pitch(1)[0];
      const rowStep = pitch(cols)[1] ?? 0;
      const want = copyOffset(k, cols, [p1, rowStep || 1]);
      expect(pitch(k)[0]).toBeCloseTo(want[0], 6);
    }
    expect(source.walls[wid].baseline[0]).toEqual(generateStressProject('medium', 1).walls[wid].baseline[0]);
  });

  it('every reference in a copy stays in its copy or points at a shared table', () => {
    const shared = new Set<string>();
    for (const t of ['levels', 'parameters', 'materials', 'openingTypes', 'slabTypes', 'pens', 'lineTypes', 'fills', 'hatchPatterns', 'textStyles', 'dimStyles', 'stairStyles', 'views', 'sectionProfiles'] as const) {
      for (const id of Object.keys((campus as unknown as Record<string, Record<string, unknown>>)[t] ?? {})) shared.add(id);
    }
    const allIds = new Set<string>();
    const c = campus as unknown as Record<string, unknown>;
    for (const v of Object.values(c)) if (v && typeof v === 'object' && !Array.isArray(v)) for (const id of Object.keys(v)) allIds.add(id);
    let checked = 0;
    const bad: string[] = [];
    const walk = (v: unknown, k: number, where: string) => {
      if (typeof v === 'string') {
        if (!allIds.has(v) || shared.has(v)) return;
        checked++;
        if (copyOf(v)[1] !== k) bad.push(`${where} -> ${v}`);
      } else if (Array.isArray(v)) v.forEach((x) => walk(x, k, where));
      else if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x, k, where);
    };
    for (const t of ['walls', 'edges', 'profiles', 'extrusions', 'groups', 'componentDefs', 'links', 'glues', 'filletLinks', 'rooms', 'stairs', 'railings', 'openings', 'annotations', 'memberPlacements', 'revolves']) {
      for (const [id, rec] of Object.entries((c[t] as Record<string, unknown>) ?? {})) walk(rec, copyOf(id)[1], `${t}/${id}`);
    }
    expect(bad.slice(0, 5)).toEqual([]);
    expect(checked).toBeGreaterThan(1000);
  });

  it('settling the campus changes nothing (numbers to 1e-6)', () => {
    const settled = settleStressModel(structuredClone(campus) as SceneModel);
    // The fillet solver re-derives an arc's sweep from the moved corner: equal to about 1e-11 rad, not bit for bit.
    const diffs: string[] = [];
    const cmp = (a: unknown, b: unknown, path: string) => {
      if (diffs.length > 5) return;
      if (typeof a === 'number' && typeof b === 'number') {
        if (Math.abs(a - b) > 1e-6) diffs.push(`${path}: ${a} != ${b}`);
      } else if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) diffs.push(`${path}: length`);
        else a.forEach((x, i) => cmp(x, b[i], `${path}[${i}]`));
      } else if (a && b && typeof a === 'object' && typeof b === 'object') {
        const ka = Object.keys(a).sort();
        const kb = Object.keys(b).sort();
        if (ka.join() !== kb.join()) diffs.push(`${path}: keys`);
        else for (const k of ka) cmp((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`);
      } else if (a !== b) diffs.push(`${path}: ${String(a)} != ${String(b)}`);
    };
    cmp(JSON.parse(serializeModel(campus)), JSON.parse(serializeModel(settled)), '');
    expect(diffs).toEqual([]);
  }, 120_000);

  it('every copy draws the source moved by its offset', () => {
    const view = { reno: null, hiddenLayerIds: {}, smoothAngle: 30 };
    const items = (m: SceneModel) => {
      const store = new BodyStore();
      const meshes = new ElementMeshCache();
      return [
        ...wallItems3d(m, view, { meshes, lease: new BodyLease(store), seams: new WallSeamCache() }),
        ...extrusionItems3d(m, view, { meshes, lease: new BodyLease(store) }),
      ];
    };
    const byKey = (xs: SolidItem3d[]) => new Map(xs.map((x) => [x.key, x]));
    const src = byKey(items(source));
    const all = items(campus);
    expect(all.length).toBe(N * src.size);
    let worst = 0;
    let compared = 0;
    for (const it of all) {
      // Keys hold ids anywhere (a wall's layer key, a member under its group): every id of a copy carries its suffix.
      const k = Number(/_c(\d+)/.exec(it.key)?.[1] ?? 0);
      const s = src.get(it.key.replace(/_c\d+/g, ''));
      expect(s, it.key).toBeTruthy();
      const d = k ? pitch(k) : [0, 0];
      worst = Math.max(worst, worstShift(worldOf(s!), worldOf(it), d));
      compared++;
    }
    expect(compared).toBe(N * src.size);
    expect(worst).toBeLessThan(0.05);

    // Roofs, stairs and the terrain, through their own derives.
    let partWorst = 0;
    const partLog: string[] = [];
    const note = (what: string, w: number) => {
      if (w >= 0.05) partLog.push(`${what} ${w}`);
      partWorst = Math.max(partWorst, w);
    };
    for (const [id, r] of Object.entries(campus.roofs ?? {})) {
      const [sid, k] = copyOf(id);
      const a = roofParts3d(source, source.roofs![sid]);
      const b = roofParts3d(campus, r);
      expect(b.length).toBe(a.length);
      a.forEach((p, i) => note(`roof ${id} ${p.key}`, worstShift(p.mesh.positions, b[i].mesh.positions, k ? pitch(k) : [0, 0])));
    }
    for (const [id, st] of Object.entries(campus.stairs ?? {})) {
      const [sid, k] = copyOf(id);
      const a = stairParts3dIn(stairSite(source, source.stairs![sid]), source.stairs![sid]);
      const b = stairParts3dIn(stairSite(campus, st), st);
      expect(b.length).toBe(a.length);
      a.forEach((p, i) => note(`stair ${id} ${p.key}`, worstShift(p.mesh.positions, b[i].mesh.positions, k ? pitch(k) : [0, 0])));
    }
    // The terrain's triangulation is not translation-exact (a moved copy can pick other diagonals in
    // flat spots), so the surface is compared by what it covers: plan area, volume under it, and box.
    const surface = (pos: Float32Array, idx: Uint32Array | undefined, d: readonly number[]) => {
      let area = 0;
      let vol = 0;
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      const n = idx ? idx.length : pos.length / 3;
      const at = (i: number) => (idx ? idx[i] : i) * 3;
      for (let i = 0; i + 2 < n; i += 3) {
        const [p, q, r] = [at(i), at(i + 1), at(i + 2)];
        const ax = pos[q] - pos[p];
        const ay = pos[q + 1] - pos[p + 1];
        const bx = pos[r] - pos[p];
        const by = pos[r + 1] - pos[p + 1];
        const A = Math.abs(ax * by - ay * bx) / 2;
        area += A;
        vol += (A * (pos[p + 2] + pos[q + 2] + pos[r + 2])) / 3;
      }
      for (let i = 0; i < pos.length; i += 3) for (let c = 0; c < 3; c++) {
        const v = pos[i + c] - (c < 2 ? d[c] : 0);
        lo[c] = Math.min(lo[c], v);
        hi[c] = Math.max(hi[c], v);
      }
      return { area, vol, lo, hi };
    };
    for (const [id, t] of Object.entries(campus.terrains)) {
      const [sid, k] = copyOf(id);
      const a = terrainMesh(source.terrains[sid]);
      const b = terrainMesh(t);
      expect(!!b).toBe(!!a);
      if (!a || !b) continue;
      const sa = surface(a.positions, a.indices, [0, 0]);
      const sb = surface(b.positions, b.indices, k ? pitch(k) : [0, 0]);
      expect(Math.abs(sb.area - sa.area) / sa.area, `terrain ${id} area`).toBeLessThan(1e-6);
      expect(Math.abs(sb.vol - sa.vol) / Math.abs(sa.vol || 1), `terrain ${id} volume`).toBeLessThan(1e-4);
      for (let c = 0; c < 3; c++) {
        note(`terrain ${id} box`, Math.abs(sb.lo[c] - sa.lo[c]));
        note(`terrain ${id} box`, Math.abs(sb.hi[c] - sa.hi[c]));
      }
    }
    expect(partWorst, partLog.join('; ')).toBeLessThan(0.05);

    // Rooms resolve from the copy's walls to the source outline, moved.
    let roomWorst = 0;
    for (const [id, r] of Object.entries(campus.rooms ?? {})) {
      const [sid, k] = copyOf(id);
      const a = resolveRoomBoundary(source, source.rooms![sid]);
      const b = resolveRoomBoundary(campus, r);
      expect(b.source).toBe(a.source);
      roomWorst = Math.max(roomWorst, worstShift(a.outer.flat(), b.outer.flat(), k ? pitch(k) : [0, 0], 2));
    }
    expect(roomWorst).toBeLessThan(0.05);
  }, 120_000);

  it('a table with records and no copy rule throws', () => {
    const m = structuredClone(source) as SceneModel & Record<string, unknown>;
    (m as Record<string, unknown>).planRegions = { pr_x: { id: 'pr_x' } as unknown as Id };
    expect(() => replicateModel(m, 2)).toThrow(/planRegions/);
  });
});
