/**
 * Parameters slice: named numeric parameters that can drive a link's offset
 * distance or an extrusion's height (see `assignLinkParameter`,
 * `setExtrusionHeight`'s `heightParameterId` sibling). Also carries a few small,
 * single-field model edits (`moveEdge`, `setExtrusionHeight`,
 * `setExtrusionBaseOffset`) that lived alongside parameters in the store's
 * "model edits" section with no more specific home.
 */
import {
  makeId,
  translateEdgeShared,
  sweepForRadius,
  isArc,
  profileRing,
  polygonCentroid,
  compileExpr,
  exprRefs,
  wouldParameterCycle,
  parameterInUse,
  applyRampGeometry,
  type Id,
} from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';
import { slabTypeOf } from '@core/slabs';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

type ParametersSlice = Pick<
  AppState,
  | 'setParameterValue'
  | 'addParameter'
  | 'renameParameter'
  | 'deleteParameter'
  | 'setParameterExpr'
  | 'setEdgeSweep'
  | 'setEdgeRadius'
  | 'setEdgeRadiusParameter'
  | 'setEdgeSweepParameter'
  | 'moveEdge'
  | 'setExtrusionHeight'
  | 'setExtrusionBaseOffset'
  | 'setExtrusionAreaClass'
  | 'setExtrusionSurfaceClass'
  | 'setExtrusionBuilding'
  | 'setExtrusionTaper'
  | 'setExtrusionTilt'
  | 'setExtrusionTiltAngle'
  | 'setExtrusionTiltPivotZ'
>;

/** Direction of a profile ring's longest edge — a sensible default hinge axis
 *  when the user tilts a solid with no hinge drawn yet (they can drag it
 *  elsewhere afterwards). Falls back to world +X for a degenerate ring. */
const dominantEdgeDirection = (ring: Vec2[]): Vec2 => {
  let best: Vec2 = [1, 0];
  let bestLen2 = -1;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    if (len2 > bestLen2) {
      bestLen2 = len2;
      best = [dx, dy];
    }
  }
  return best;
};

/** Chord length of an edge (mm). */
const chordOf = (e: { start: [number, number]; end: [number, number] }): number =>
  Math.hypot(e.end[0] - e.start[0], e.end[1] - e.start[1]);

export const createParametersSlice: StoreSlice<ParametersSlice> = (_set, get, commit) => ({
  setParameterValue: (parameterId, value) => {
    if (!Number.isFinite(value)) return;
    // A calculated parameter (v74) is read-only: its formula owns the value.
    if (get().model.parameters[parameterId]?.expr) return;
    commit((m) => {
      const p = m.parameters[parameterId];
      if (p) p.value = value;
      return m;
    });
  },

  addParameter: (name, value, kind = 'distance') => {
    const id = makeId('param');
    const params = get().model.parameters;
    // Names stay unique (formulas are typed by name), suffixed like the load-time merge.
    const wanted = name.trim() || `Parameter ${Object.keys(params).length + 1}`;
    const taken = new Set(Object.values(params).map((p) => p.name));
    let trimmed = wanted;
    for (let n = 2; taken.has(trimmed); n++) trimmed = `${wanted} (${n})`;
    // originSpaceId (v58): provenance for the "[Space]" suffix shown when this
    // parameter is later referenced from a different Space — stamped once at
    // creation, never touched by rename/value edits.
    const originSpaceId = get().activeSpaceId;
    commit((m) => {
      m.parameters[id] = {
        id,
        name: trimmed,
        value: Number.isFinite(value) ? value : 0,
        unit: kind === 'angle' ? 'deg' : 'mm',
        ...(kind === 'angle' ? { kind } : {}),
        originSpaceId,
      };
      return m;
    });
    return id;
  },

  renameParameter: (parameterId, name) => {
    const trimmed = name.trim();
    const params = get().model.parameters;
    if (!params[parameterId] || !trimmed || params[parameterId].name === trimmed) return;
    // Names stay unique: a formula typed by name must resolve to one parameter.
    if (Object.values(params).some((o) => o.id !== parameterId && o.name === trimmed))
      return get().setNotice(`A parameter named ${trimmed} already exists.`);
    commit((m) => {
      const p = m.parameters[parameterId];
      if (p) p.name = trimmed;
      return m;
    });
  },

  deleteParameter: (parameterId: Id) => {
    // Keep a parameter that anything still uses: a binding slot, a variable
    // formula or another parameter's formula, in ANY Space (parameters are
    // project-global, v58). The panel disables delete with the same reason.
    const st = get();
    const models = [st.model, ...Object.values(st.inactiveSpaceData ?? {}).map((d) => d.model)];
    if (parameterInUse(models, parameterId)) return;
    commit((m) => {
      delete m.parameters[parameterId];
      return m;
    });
  },

  // Set (or clear) a parameter's calculation formula (v74). `input` is NAME
  // based and compiles to the stored id form; it may reference other
  // parameters only. Clearing keeps the last computed value (stored in
  // `value`), so nothing moves. A syntax error, unknown name or cycle is
  // surfaced and no-ops.
  setParameterExpr: (parameterId, input) => {
    const params = get().model.parameters;
    const p = params[parameterId];
    if (!p) return;
    if (input == null || input.trim() === '') {
      if (!p.expr) return;
      commit((m) => {
        const pp = m.parameters[parameterId];
        if (pp) delete pp.expr;
        return m;
      });
      return;
    }
    const resolve = (name: string): Id | undefined =>
      Object.values(params).find((o) => o.id !== parameterId && o.name === name)?.id;
    const compiled = compileExpr(input, resolve);
    if ('error' in compiled) return get().setNotice(compiled.error);
    // A typed or pasted @id must name another parameter (never a variable or a stale id).
    const stray = exprRefs(compiled.src).find((r) => !params[r]);
    if (stray) return get().setNotice('A parameter formula can only use other parameters.');
    if (wouldParameterCycle(params, parameterId, compiled.src))
      return get().setNotice('That formula would create a cycle.');
    if (compiled.src === p.expr) return;
    commit((m) => {
      const pp = m.parameters[parameterId];
      if (pp) pp.expr = compiled.src;
      return m;
    });
  },

  setEdgeSweep: (edgeId, sweep) =>
    commit((m) => {
      const e = m.edges[edgeId];
      if (!e) return m;
      delete e.radiusParameterId;
      delete e.sweepParameterId;
      if (isArc(sweep)) e.sweep = sweep;
      else delete e.sweep;
      return m;
    }),

  setEdgeRadius: (edgeId, radius) =>
    commit((m) => {
      const e = m.edges[edgeId];
      if (!e) return m;
      delete e.radiusParameterId;
      delete e.sweepParameterId;
      const sweep = sweepForRadius(chordOf(e), radius, e.sweep ?? 0);
      if (isArc(sweep)) e.sweep = sweep;
      else delete e.sweep;
      return m;
    }),

  setEdgeRadiusParameter: (edgeId, parameterId) =>
    commit((m) => {
      const e = m.edges[edgeId];
      if (!e) return m;
      if (parameterId) {
        e.radiusParameterId = parameterId;
        delete e.sweepParameterId; // mutually exclusive
      } else {
        // Detach: the resolved sweep already sits on the edge, so just drop the
        // driver — the arc keeps its current shape as a fixed value.
        delete e.radiusParameterId;
      }
      return m;
    }),

  setEdgeSweepParameter: (edgeId, parameterId) =>
    commit((m) => {
      const e = m.edges[edgeId];
      if (!e) return m;
      if (parameterId) {
        e.sweepParameterId = parameterId;
        delete e.radiusParameterId; // mutually exclusive
      } else {
        delete e.sweepParameterId; // the resolved sweep stays as the fixed value
      }
      return m;
    }),

  moveEdge: (edgeId, [dx, dy]) =>
    // Shared-vertex move: connected edges sharing endpoints are reshaped too.
    commit((m) => translateEdgeShared(m, edgeId, dx, dy)),

  setExtrusionHeight: (extrusionId, height) =>
    commit((m) => {
      const ex = m.extrusions[extrusionId];
      // A typed slab's thickness is set by its build-up (v89): refused.
      if (ex && !slabTypeOf(m, ex)) {
        ex.height = height;
        // A ramp's hinge sits on its top surface: re-derive it for the new thickness.
        if (ex.part === 'ramp') applyRampGeometry(m, extrusionId);
      }
      return m;
    }),

  setExtrusionBaseOffset: (extrusionId, offset) =>
    commit((m) => {
      const ex = m.extrusions[extrusionId];
      // A ramp's base follows its heights: shift both ends by the same amount.
      if (ex?.part === 'ramp' && ex.ramp) {
        const delta = offset - (ex.ramp.from - ex.height);
        ex.ramp = { ...ex.ramp, from: ex.ramp.from + delta, to: ex.ramp.to + delta };
        applyRampGeometry(m, extrusionId);
        return m;
      }
      // 0 = flush with the storey: drop the field so it stays absent (default).
      if (ex) {
        if (offset === 0) delete ex.baseOffset;
        else ex.baseOffset = offset;
      }
      return m;
    }),

  setExtrusionAreaClass: (extrusionId, areaClass) =>
    commit((m) => {
      const ex = m.extrusions[extrusionId];
      // 'living' = the GFA-counted default: drop the field so it stays absent.
      if (ex) {
        if (areaClass === 'living') delete ex.areaClass;
        else ex.areaClass = areaClass;
      }
      return m;
    }, 'solid.areaClass'),

  setExtrusionSurfaceClass: (extrusionId, surfaceClass) =>
    commit((m) => {
      const ex = m.extrusions[extrusionId];
      if (ex) {
        if (surfaceClass) ex.surfaceClass = surfaceClass;
        else delete ex.surfaceClass;
      }
      return m;
    }, 'solid.surfaceClass'),

  setExtrusionBuilding: (extrusionId, building) =>
    commit((m) => {
      const ex = m.extrusions[extrusionId];
      // Empty/whitespace = unassigned: drop the field (the v68 idiom).
      if (ex) {
        const label = building.trim();
        if (label === '') delete ex.building;
        else ex.building = label;
      }
      return m;
    }, 'solid.building'),

  setExtrusionTaper: (extrusionId, angle) =>
    commit((m) => {
      const ex = m.extrusions[extrusionId];
      // 0 = straight prism: drop the field so it stays absent (default).
      if (ex) {
        if (angle === 0) delete ex.taperAngle;
        else ex.taperAngle = angle;
      }
      return m;
    }),

  // v59 tilt (hinge + lean). `setExtrusionTilt` is the full-replace form the elevation
  // rotate gesture drives (pivot/pivotZ/axisDir/angle set together, or `null`
  // to go plumb); `setExtrusionTiltAngle`/`setExtrusionTiltPivotZ` back the
  // settings-panel numeric fields.
  setExtrusionTilt: (extrusionId, tilt) =>
    commit((m) => {
      const ex = m.extrusions[extrusionId];
      if (!ex) return m;
      if (!tilt || tilt.angle === 0) delete ex.tilt;
      else ex.tilt = tilt;
      return m;
    }),

  setExtrusionTiltAngle: (extrusionId, angle) =>
    commit((m) => {
      const ex = m.extrusions[extrusionId];
      if (!ex) return m;
      // 0 = plumb: drop the field so it stays absent (default), same
      // convention as taper/baseOffset.
      if (angle === 0) {
        delete ex.tilt;
        return m;
      }
      if (ex.tilt) {
        ex.tilt.angle = angle;
        return m;
      }
      // No hinge drawn yet: default one from the profile so the numeric field
      // alone is enough to see a result — centroid pivot at the base, axis
      // along the profile's longest edge. The user can drag the hinge
      // elsewhere afterwards (graphical rotate gesture, Stage 3).
      const ring = profileRing(m, ex.outerProfileId);
      const pivot = ring.length > 0 ? polygonCentroid(ring) : ([0, 0] as Vec2);
      ex.tilt = { pivot, pivotZ: 0, axisDir: dominantEdgeDirection(ring), angle };
      return m;
    }),

  setExtrusionTiltPivotZ: (extrusionId, pivotZ) =>
    commit((m) => {
      const ex = m.extrusions[extrusionId];
      if (ex?.tilt) ex.tilt.pivotZ = pivotZ;
      return m;
    }),
});
