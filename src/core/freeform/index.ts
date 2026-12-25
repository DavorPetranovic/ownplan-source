/**
 * Free form geometry: public API. The generic vector helpers (add, sub, dot,
 * length ...) come as the `vec3` namespace, like `vec2` in the core index, so
 * a star re-export of this module adds no bare one-word names.
 */
export type { FreeformFace, FreeformGeometry, Plane3, Ray3 } from './types';
export * as vec3 from './math3';
export {
  closestOnLineToRay,
  distancePointSegment3,
  distanceToPlane,
  faceNormal,
  facePlane,
  faceVertexIndices,
  fromPlane2d,
  loopPoints,
  newellNormal,
  planeBasis,
  pointInFace,
  projectToPlane,
  rayPlane,
  toPlane2d,
} from './math3';
export * from './mesh';
export * from './ops';
export * from './edgeMove';
export * from './edgeSplit';
export * from './facePose';
export * from './planePick';
export * from './raycast';
export * from './snap';
