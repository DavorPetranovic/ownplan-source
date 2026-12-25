/**
 * Resolve an extrusion's effective height: the instance 'height' variable
 * (v46) wins, then the model-wide parameter, then the fixed value. A typed
 * slab (v89) takes its slab type's total thickness before all of these.
 */

import { type SceneModel, type Extrusion } from '../types';
import { variableFor, effectiveVariableValue } from '../variables';

export const resolveHeight = (model: SceneModel, extrusion: Extrusion): number => {
  // A typed slab (v89) is as thick as its type's layers.
  const type = extrusion.slabTypeId ? model.slabTypes?.[extrusion.slabTypeId] : undefined;
  if (type) {
    const total = type.layers.reduce((a, l) => a + l.thickness, 0);
    if (total > 0) return total;
  }
  const v = variableFor(extrusion.variables, 'height');
  // Effective value: a calculated or limited variable's formula result (v53/v54).
  if (v) return effectiveVariableValue(model, extrusion.variables, v.id) ?? v.value;
  if (extrusion.heightParameterId) {
    const p = model.parameters[extrusion.heightParameterId];
    if (p) return p.value;
  }
  return extrusion.height;
};

/**
 * Resolve a tilted extrusion's effective lean (radians): its instance
 * 'tiltAngle' variable (v46, degrees) wins, then `tilt.angleParameterId`
 * (degrees), else the fixed `tilt.angle` (radians) — the same precedence as
 * {@link resolveHeight}. The single consumption point for the angle: both
 * `buildExtrusionMesh` and `projectExtrusionElevation` call this rather than
 * reading `extrusion.tilt.angle` directly, so a parameter/variable-driven
 * tilt stays in sync everywhere. Returns 0 for an untilted extrusion — a
 * caller that needs to know WHETHER a solid is tilted checks `extrusion.tilt`
 * itself, not this. No angle bound: `rotateAboutHinge` is a proper rigid
 * rotation for any angle (including past 90°, a solid lying on its back), so
 * there is no geometric reason to clamp — the v1 ±89° guardrail was dropped
 * as unnecessary caution.
 */
export const resolveTiltAngle = (model: SceneModel, extrusion: Extrusion): number => {
  if (!extrusion.tilt) return 0;
  const v = variableFor(extrusion.variables, 'tiltAngle');
  if (v) return ((effectiveVariableValue(model, extrusion.variables, v.id) ?? v.value) * Math.PI) / 180;
  if (extrusion.tilt.angleParameterId) {
    const p = model.parameters[extrusion.tilt.angleParameterId];
    if (p) return (p.value * Math.PI) / 180;
  }
  return extrusion.tilt.angle;
};
