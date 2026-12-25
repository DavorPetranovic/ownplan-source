/**
 * Converts an Object Editor elevation-gesture pivot + angle into a full
 * `Extrusion.tilt` spec (v59, hinge + lean). This is the one
 * place that shape gets built: the `objectTilt` store slice's commit and its
 * live-drag preview overlay both call it, so the ghost the user drags and the
 * tilt that actually gets written are guaranteed to match.
 */
import { type SceneModel, type Id, type Extrusion } from '../types';
import { profileRing, baseZOfExtrusion } from '../model';
import { polygonCentroid } from '../geometry/polygon';
import { elevationWorldH, type ElevationPlane } from './objectElevation';

export type { ElevationPlane };

/**
 * Per-plane world hinge axis. Front's natural depth axis (world Y, `[0,1]`)
 * already agrees with a raw atan2-from-vertical measured in elevation space;
 * Side's is stored **negated** (`[-1,0]` rather than the "natural" `[1,0]`)
 * so the same raw-atan2 gesture formula works for both views with no
 * per-plane sign flip in the interaction code (verified by hand against
 * `rotateAboutHinge`'s Rodrigues formula: a point at elevation `(0,1)`
 * relative to the pivot — straight up — must land at `(sinθ, cosθ)` after a
 * `+θ` lean, in both views).
 */
export const ELEVATION_AXIS_DIR: Record<ElevationPlane, [number, number]> = {
  front: [0, 1],
  side: [-1, 0],
  // Left draws world +Y to the left (h = -y), so the lean that carries "straight
  // up" toward +h must carry it toward -Y: the opposite hinge direction to Side.
  left: [1, 0],
};

/**
 * Build a full `Extrusion.tilt` from an elevation-space pivot click
 * (`[inPlaneHorizontal, worldZ]`) plus a signed lean angle (radians). The
 * click only gives the in-plane horizontal + world Z; the *other* plan
 * coordinate is free — any point along the infinite hinge line gives the
 * identical rotation — so it defaults to the member's own profile centroid,
 * which makes the hinge visually thread through the body in the other
 * elevation too. Returns null if the extrusion doesn't exist.
 */
export const elevationTiltSpec = (
  m: SceneModel,
  exId: Id,
  plane: ElevationPlane,
  pivotHZ: readonly [number, number],
  angleRad: number,
): NonNullable<Extrusion['tilt']> | null => {
  const ex = m.extrusions[exId];
  if (!ex) return null;
  const baseZ = baseZOfExtrusion(m, exId);
  const ring = profileRing(m, ex.outerProfileId);
  const centroid: [number, number] = ring.length > 0 ? polygonCentroid(ring) : [0, 0];
  const [h, z] = pivotHZ;
  const w = elevationWorldH(plane, h);
  const pivot: [number, number] = plane === 'front' ? [w, centroid[1]] : [centroid[0], w];
  return { pivot, pivotZ: z - baseZ, axisDir: ELEVATION_AXIS_DIR[plane], angle: angleRad };
};
