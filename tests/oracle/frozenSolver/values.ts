/**
 * FROZEN ORACLE COPY (incremental scale, stage 3 review fix). Do not edit.
 *
 * Verbatim copy of the value functions of src/core/model.ts (linkDistance, filletRadius, effectiveRigidOffset, syncTerrainRegionOutlines) at stream/scale f1af428d, sliced verbatim. The frozen solver
 * (./resolve.ts) reads link distances, fillet radii and variable values
 * through this copy, so a later cache or memo in the live value functions
 * (stage 6, stage 10) cannot feed the same stale value to the oracle and the
 * store. Its content hash is pinned by tests/oracle/frozenResolve.test.ts.
 */
import type { FilletLink, Id, Link, RigidOffsetLink, SceneModel, Terrain, TerrainRegion } from '../../../src/core/types';
import type { Vec2 } from '../../../src/core/geometry/vec2';
import { linkVariableValue, filletVariableValue } from './variables';

/** Resolve the effective distance for a link (variable > parameter > fixed). */
export const linkDistance = (m: SceneModel, link: Link): number => {
  if (link.type === 'rigidOffset') {
    const o = effectiveRigidOffset(m, link);
    return Math.hypot(o[0], o[1]);
  }
  const vv = linkVariableValue(m, link);
  if (vv !== undefined) return vv;
  if (link.distanceParameterId) {
    const p = m.parameters[link.distanceParameterId];
    if (p) return p.value;
  }
  return link.distance ?? 0;
};


/** Resolve the effective radius for a fillet link (variable > parameter > fixed). */
export const filletRadius = (m: SceneModel, link: FilletLink): number => {
  const vv = filletVariableValue(m, link);
  if (vv !== undefined) return vv;
  if (link.radiusParameterId) {
    const p = m.parameters[link.radiusParameterId];
    if (p) return p.value;
  }
  return link.radius ?? 0;
};


/**
 * The effective offset vector for a rigid link: the stored `offset`, or — when
 * an instance variable (v47) or a parameter is assigned — that offset rescaled
 * to the driven value while keeping its direction. A zero-length stored offset
 * has no direction to keep, so drivers are ignored.
 */
export const effectiveRigidOffset = (m: SceneModel, link: RigidOffsetLink): Vec2 => {
  const [ox, oy] = link.offset;
  const len = Math.hypot(ox, oy);
  if (len <= 1e-9) return [ox, oy];
  const vv = linkVariableValue(m, link);
  if (vv !== undefined) return [(ox / len) * vv, (oy / len) * vv];
  if (link.distanceParameterId) {
    const p = m.parameters[link.distanceParameterId];
    if (p) return [(ox / len) * p.value, (oy / len) * p.value];
  }
  return [ox, oy];
};


/**
 * Mirror every region's `outline` from its profile edges. Immutable-when-changed:
 * untouched regions/terrains keep their object identity (memo-friendly); a model
 * with no drifted region is returned as-is. Ran at the end of `resolveModel`, so
 * every path that moves edges (edge move, links, push-pull) reshapes the owning
 * region's polygon too — the one invariant that keeps the mirror honest.
 */
export const syncTerrainRegionOutlines = (m: SceneModel): SceneModel => {
  let terrainsOut: Record<Id, Terrain> | null = null;
  for (const terrain of Object.values(m.terrains)) {
    let regionsOut: Record<Id, TerrainRegion> | null = null;
    for (const region of Object.values(terrain.regions ?? {})) {
      const p = region.outlineProfileId ? m.profiles[region.outlineProfileId] : undefined;
      if (!p || p.edgeIds.length < 3) continue;
      const ring: Vec2[] = [];
      let intact = true;
      for (const eid of p.edgeIds) {
        const e = m.edges[eid];
        if (!e) {
          intact = false;
          break;
        }
        ring.push([e.start[0], e.start[1]]);
      }
      if (!intact) continue;
      const same =
        ring.length === region.outline.length &&
        ring.every((pt, i) => pt[0] === region.outline[i][0] && pt[1] === region.outline[i][1]);
      if (same) continue;
      regionsOut ??= { ...terrain.regions };
      regionsOut[region.id] = { ...region, outline: ring };
    }
    if (regionsOut) {
      terrainsOut ??= { ...m.terrains };
      terrainsOut[terrain.id] = { ...terrain, regions: regionsOut };
    }
  }
  return terrainsOut ? { ...m, terrains: terrainsOut } : m;
};
