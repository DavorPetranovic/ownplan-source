/**
 * One wind field for the whole world: trees, shrubs and grass read the same
 * gusts, so a gust crosses a lawn and then the tree beside it.
 *
 * Include WIND_GLSL in a vertex shader and bind `uVegWind` to the uniform that
 * `setWindUniform` fills. With strength 0 every function returns exactly zero.
 */
import * as THREE from 'three';

/** Wind direction on the ground plane, unit length. */
const DIR_X = 0.8;
const DIR_Y = 0.6;

export interface WindUniform {
  /** xy direction, z strength (0 still, 1 fresh breeze), w time in seconds. */
  value: THREE.Vector4;
}

export function createWindUniform(): WindUniform {
  return { value: new THREE.Vector4(DIR_X, DIR_Y, 0, 0) };
}

export function setWindUniform(wind: WindUniform, strength: number, timeS: number): void {
  wind.value.set(DIR_X, DIR_Y, Math.max(0, strength), strength > 0 ? timeS : 0);
}

/** Largest offset of any plant point as a share of plant height at strength 1 (for culling). */
export const WIND_REACH = 0.08;

export const WIND_GLSL = /* glsl */ `
#ifndef VEG_WIND_GLSL
#define VEG_WIND_GLSL
uniform vec4 uVegWind; // xy direction, z strength, w time (s)

// Gust level 0..1 at a world point (mm): waves travelling with the wind.
float vegGust( vec2 worldXY ) {
  float along = dot( worldXY, uVegWind.xy );
  float across = dot( worldXY, vec2( - uVegWind.y, uVegWind.x ) );
  float t = uVegWind.w;
  float a = sin( along * 0.00035 - t * 1.6 + 0.9 * sin( across * 0.00021 + t * 0.23 ) );
  float b = sin( along * 0.00093 + across * 0.00037 - t * 2.9 );
  return clamp( 0.5 + 0.34 * a + 0.16 * b, 0.0, 1.0 );
}

// Offset in mm, world axes, of one plant point.
//   root       ground point of the plant, world
//   rel        the point from the root, already scaled and turned, mm
//   heightMm   plant height after scale
//   flex       0 rigid .. 1 twig tip
//   seed       per plant, 0..1
//   leafPhase  extra flutter phase per leaf element, radians (0 when unknown)
vec3 vegWindOffset( vec3 root, vec3 rel, float heightMm, float flex, float seed, float leafPhase ) {
  float strength = uVegWind.z;
  if ( strength <= 0.0 ) return vec3( 0.0 );
  float t = uVegWind.w;
  float phase = seed * 6.2832;
  vec2 dir = uVegWind.xy;
  vec2 side = vec2( - dir.y, dir.x );
  float gust = vegGust( root.xy );
  float h = clamp( rel.z / heightMm, 0.0, 1.0 );

  // Trunk: leans with the gust and swings at its own slow rate (taller is slower).
  float rate = 2.4 / sqrt( max( heightMm, 400.0 ) / 3000.0 );
  float lean = gust * 0.65 + 0.35 * gust * sin( t * rate + phase );
  float swing = 0.22 * sin( t * rate * 0.83 + phase * 1.7 );
  vec2 sway = ( dir * lean + side * swing ) * ( 0.022 * heightMm * h * h );

  // Branches: waves running through the crown, so neighbours move alike.
  float crown = flex * min( heightMm * 0.016, 130.0 );
  float p = dot( rel, vec3( 0.0011, 0.0014, 0.0017 ) ) + phase;
  vec3 branch = vec3(
    dir * ( gust * ( 0.55 + 0.45 * sin( t * 2.3 + p ) ) ) + side * ( 0.35 * sin( t * 1.9 + p * 1.3 ) ),
    0.35 * sin( t * 2.7 + p * 1.6 ) ) * crown;

  // Leaves: small and quick, under the size of any drawn voxel.
  float quick = flex * flex * min( heightMm * 0.004, 9.0 ) * ( 0.35 + 0.65 * gust );
  float q = dot( rel, vec3( 0.011, 0.013, 0.009 ) ) + leafPhase;
  vec3 flutter = vec3( sin( t * 7.1 + q ), sin( t * 8.3 + q * 1.4 ), sin( t * 9.7 + q * 0.8 ) ) * quick;

  return strength * ( vec3( sway, 0.0 ) + branch + flutter );
}
#endif
`;
