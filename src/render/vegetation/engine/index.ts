/** Vegetation engine: everything a host page needs. */
export * from './types';
export { createVegetation } from './vegetation';
export { loadPlant, parseManifest, type DecodeStrip } from './format/packLoader';
export { createSyntheticPlant, type SyntheticOptions } from './synthetic/plant';
export { LEVEL_COLORS } from './materials/shared';
export { WIND_GLSL, WIND_REACH, createWindUniform, setWindUniform, type WindUniform } from './materials/wind';
export { readyLeaves } from './mesh/crownGaps';
