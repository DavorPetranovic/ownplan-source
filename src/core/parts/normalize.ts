/**
 * Load-time normalisation of the building part fields (v99). A part record
 * that does not read is dropped, which leaves a plain solid; a ramp's tilt is
 * re-derived from its record; `View.partsPlan` survives only on a plan view
 * that is not a roof plan.
 */
import type { SceneModel } from '../types';
import { finite, readVec2 } from './common';
import { applyRampGeometry } from './ramp';

const PARTS = new Set(['ceiling', 'ramp', 'footing']);

export const normalizeParts = (m: SceneModel): void => {
  for (const ex of Object.values(m.extrusions ?? {})) {
    if (!ex) continue;
    if (ex.part !== undefined && !PARTS.has(ex.part as string)) delete ex.part;
    // Ramp record: a direction that is not zero and two finite heights.
    const r = ex.ramp as unknown as Record<string, unknown> | undefined;
    const dir = r ? readVec2(r.dir) : null;
    if (ex.part === 'ramp' && r && dir && Math.hypot(dir[0], dir[1]) > 1e-9 && finite(r.from) && finite(r.to)) {
      ex.ramp = { dir, from: r.from, to: r.to };
      applyRampGeometry(m, ex.id);
    } else {
      delete ex.ramp;
      if (ex.part === 'ramp') delete ex.part;
    }
    // Footing record: a wall or column host and two positive sizes.
    const f = ex.footing as unknown as Record<string, unknown> | undefined;
    if (
      ex.part === 'footing' &&
      f &&
      (f.host === 'wall' || f.host === 'column') &&
      typeof f.hostId === 'string' &&
      finite(f.width) &&
      f.width > 0 &&
      finite(f.depth) &&
      f.depth > 0
    ) {
      ex.footing = { host: f.host, hostId: f.hostId, width: f.width, depth: f.depth };
    } else {
      delete ex.footing;
      if (ex.part === 'footing') delete ex.part;
    }
  }
  for (const v of Object.values(m.views ?? {})) {
    if (!v) continue;
    if (!(v.kind === 'plan' && v.roofPlan !== true && (v.partsPlan === 'ceiling' || v.partsPlan === 'footing'))) delete v.partsPlan;
  }
};
