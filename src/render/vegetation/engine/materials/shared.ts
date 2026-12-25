/**
 * Shader code and uniforms that the mesh and the voxel material both use.
 * Anything that decides where a plant point is, or what colour it has, lives
 * here once, so a plant looks the same on both sides of a level switch.
 */
import type * as THREE from 'three';
import { createWindUniform, type WindUniform } from './wind';

export type UniformMap = { [name: string]: THREE.IUniform };

export interface SharedUniforms extends UniformMap {
  uVegWind: WindUniform;
  /** Height in pixels of the target being drawn. */
  uVegTargetPx: { value: number };
  /** 1 colours plants by level. */
  uVegDebug: { value: number };
  /** 1 when the target has several samples per pixel. */
  uVegSamples: { value: number };
  /** How much of a plant's shade on itself the shadow map shows: less as its texels grow. */
  uVegMapTrust: { value: number };
  uVegFarTrust: { value: number };
}

export function createSharedUniforms(): SharedUniforms {
  return {
    uVegWind: createWindUniform(),
    uVegTargetPx: { value: 1080 },
    uVegDebug: { value: 0 },
    uVegSamples: { value: 1 },
    uVegMapTrust: { value: 1 },
    uVegFarTrust: { value: 1 },
  };
}

/** Debug colours by level code: 0, 1 meshes, then voxels from finest (linear RGB). */
export const LEVEL_COLORS: readonly (readonly [number, number, number])[] = [
  [0.9, 0.9, 0.9],
  [0.85, 0.1, 0.55],
  [0.8, 0.06, 0.04],
  [0.9, 0.35, 0.02],
  [0.8, 0.72, 0.04],
  [0.1, 0.6, 0.08],
  [0.03, 0.55, 0.62],
  [0.05, 0.16, 0.8],
  [0.35, 0.08, 0.7],
];

const levelColorGlsl = LEVEL_COLORS.map(
  (c, i) =>
    `  if ( level < ${(i + 0.5).toFixed(1)} ) return vec3( ${c.map((v) => v.toFixed(3)).join(', ')} );`,
).join('\n');

/**
 * Per instance attributes (the instance layout of types.ts, with the species
 * slot holding the level code) and the functions on them.
 */
export const INSTANCE_GLSL = /* glsl */ `
attribute vec4 aPlace; // ground point xyz, scale
attribute vec4 aTrait; // yaw, seed, tint, level code
attribute vec4 aShape; // spread, lean angle, lean direction, share of the foliage left out

uniform float uVegHeight; // unscaled plant height, mm

vec3 vegYaw( vec3 v ) {
  float c = cos( aTrait.x ), s = sin( aTrait.x );
  return vec3( c * v.x - s * v.y, s * v.x + c * v.y, v.z );
}
// The whole plant tips over its foot.
vec3 vegLean( vec3 v ) {
  if ( aShape.y == 0.0 ) return v;
  vec2 to = vec2( cos( aShape.z ), sin( aShape.z ) );
  float c = cos( aShape.y ), s = sin( aShape.y );
  float along = dot( v.xy, to );
  return vec3( v.xy + to * ( along * ( c - 1.0 ) + v.z * s ), v.z * c - along * s );
}
// A direction of the plant in the world: normals turn the other way to a stretch.
vec3 vegTurn( vec3 v ) {
  return vegLean( vegYaw( vec3( v.xy / aShape.x, v.z ) ) );
}
// A point of the plant from its foot, mm.
vec3 vegRel( vec3 local ) {
  return vegLean( vegYaw( vec3( local.xy * aShape.x, local.z ) ) ) * aPlace.w;
}

// Plant space (mm) to world, wind included.
vec3 vegPlace( vec3 local, float flex, float leafPhase ) {
  vec3 rel = vegRel( local );
  return aPlace.xyz + rel + vegWindOffset( aPlace.xyz, rel, uVegHeight * aPlace.w, flex, aTrait.y, leafPhase );
}

// Slow drift through one plant, about -1..1, so boughs differ in hue. It reads
// plant space only, so every level has the same. Triangle waves: it runs per vertex.
float vegBough( vec3 local ) {
  vec3 p = local / uVegHeight;
  vec3 w = vec3( dot( p, vec3( 1.7, 2.3, 1.1 ) ), dot( p, vec3( - 2.9, 1.3, 2.1 ) ), dot( p, vec3( 0.9, - 3.1, 2.7 ) ) );
  w = abs( fract( w + aTrait.y * vec3( 6.5, 11.1, 15.0 ) ) - 0.5 );
  return 1.8 * ( w.x + w.y + w.z ) - 1.35;
}

// Colour factor of a point of this plant: brightness from tint and seed, a warm
// or cool turn from seed and bough. Wood takes a third of it, and a tone of its own.
vec3 vegInstanceTint( float isLeaf, vec3 local ) {
  float seed = aTrait.y;
  float bough = vegBough( local );
  float warm = 1.4 * ( fract( seed * 7.31 ) - 0.5 ) + 0.5 * aTrait.z + 0.35 * bough;
  float bright = 1.0 + 0.2 * ( fract( seed * 3.17 ) - 0.5 ) + 0.10 * aTrait.z + 0.06 * bough;
  vec3 tint = bright * vec3( 1.0 + 0.16 * warm, 1.0 + 0.03 * warm, 1.0 - 0.14 * warm );
  if ( isLeaf > 0.5 ) return tint;
  // Bark differs from stem to stem more than leaves do: dark and wet, grey, or brown.
  float own = fract( seed * 23.71 );
  return mix( vec3( 1.0 ), tint, 0.35 ) * mix( 0.55, 1.05, own ) * mix( vec3( 1.08, 1.0, 0.86 ), vec3( 0.97, 1.0, 1.03 ), fract( seed * 41.3 ) );
}

vec3 vegLevelColor( float level ) {
${levelColorGlsl}
  return vec3( 0.0 );
}

// Occlusion where part of the foliage is gone: light reaches further in.
float vegOpened( float occlusion ) { return mix( occlusion, 1.0, 0.6 * aShape.w ); }

// Three signed bytes in the low 24 bits of a word.
vec3 vegSigned( uint word ) {
  ivec3 b = ivec3( int( word << 24 ) >> 24, int( word << 16 ) >> 24, int( word << 8 ) >> 24 );
  return max( vec3( b ) / 127.0, vec3( - 1.0 ) );
}
`;

/** Share of the sun that leaves hand on inside a crown, where no beam of it arrives. */
const CROWN_GLOW = 0.15;
/** Share of the sky's light in the middle of a crown: under the sun, and after it has set. */
const CROWN_SKY = [0.27, 0.45];
/** Share of it that shines through a leaf from behind, on top of what its face throws back: the same two. */
const SKY_THROUGH = [0.12, 0.9];

/**
 * Lighting, used by both materials in place of three's physical model. It
 * plugs into three's light loops, so sun, hemisphere, environment, shadow
 * maps, fog, tone mapping and output colour space are three's own.
 */
export const LIGHTING_PARS_GLSL = /* glsl */ `
uniform float uVegMapTrust;
uniform float uVegFarTrust;
uniform float uVegSelfSun;

// Plants of one place and season are one family. Green leaves keep their own
// hue within it, and what lies towards blue or lime comes most of the way back;
// flowers and dry stems are no green and stay. Bark is brown grey, and pale
// bark a little darker: by itself it would outshine the crown above it.
vec3 vegFamily( vec3 c, bool leaf ) {
  const vec3 lum = vec3( 0.2126, 0.7152, 0.0722 );
  float l = dot( c, lum );
  vec3 hue = c / max( c.g, 1e-4 );
  if ( leaf ) {
    vec2 kept = clamp( hue.rb, vec2( 0.6, 0.2 ), vec2( 0.76, 0.3 ) );
    float green = 1.0 - smoothstep( 0.85, 1.0, max( hue.r, hue.b ) );
    hue.rb = mix( hue.rb, kept, 0.75 * green );
  } else {
    hue.b = mix( hue.b, min( hue.b, 0.72 ), 0.7 );
    l = min( l, 0.085 + 0.4 * max( l - 0.085, 0.0 ) );
  }
  return hue * l / dot( hue, lum );
}

struct VegSurface {
  vec3 color;
  float roughness;
  float occlusion;    // 0 dark .. 1 open
  float translucency; // 0 for wood
  float mapped;       // 1 where a shadow map answers for this point, 0 where none does
  vec3 facet;         // normal of the surface that mirrors the sun: a leaf's own when it can be seen
  float gloss;        // roughness of that surface
};

// Share of the sun that reaches a point through its own plant, for points that
// no shadow map covers: less deep inside, and less on the side away from the sun.
float vegSelfShade( float occlusion, float nl ) {
  return uVegSelfSun * mix( 0.12, 1.0, pow( occlusion, 1.2 ) ) * mix( 0.45, 1.0, smoothstep( - 0.6, 0.6, nl ) );
}

void vegDirect( const in IncidentLight light, const in vec3 position, const in vec3 normal,
    const in vec3 viewDir, const in vec3 clearcoatNormal, const in VegSurface s,
    inout ReflectedLight reflected ) {
  float nl = dot( normal, light.direction );
  float front = saturate( nl );
  // light.color already holds the shadow, so light through a leaf stops in shade.
  vec3 arriving = light.color * mix( 0.6, 1.0, s.occlusion );
  arriving *= mix( vegSelfShade( s.occlusion, nl ), 1.0, s.mapped );
  reflected.directDiffuse += arriving * front * BRDF_Lambert( s.color );

  if ( s.translucency > 0.0 ) {
    float behind = saturate( - nl );
    float into = saturate( - dot( viewDir, light.direction ) );
    float through = s.translucency * ( 0.35 + 0.9 * behind + 1.5 * into * into * into );
    // Light that went through a green leaf met its pigment twice: deeper in hue, and towards yellow.
    vec3 hue = s.color / max( s.color.g, 1e-3 );
    float green = saturate( 5.0 - 5.0 * hue.r );
    vec3 deep = s.color * mix( vec3( 1.0 ), hue, 0.6 ) * vec3( 1.5, 1.3, 0.8 );
    vec3 passed = mix( s.color * vec3( 1.05, 1.02, 0.85 ), deep, green );
    reflected.directDiffuse += arriving * through * ( 1.0 - 0.6 * front ) * BRDF_Lambert( passed );
  }

  vec3 h = normalize( light.direction + viewDir );
  float nh = saturate( dot( s.facet, h ) );
  float a = s.gloss * s.gloss;
  float d = nh * nh * ( a * a - 1.0 ) + 1.0;
  float lobe = min( a * a / max( d * d, 1e-4 ), 24.0 ) * ( 0.25 * s.gloss + 0.25 );
  float graze = 1.0 - saturate( dot( viewDir, h ) );
  float mirror = 0.04 + 0.96 * graze * graze * graze * graze * graze;
  reflected.directSpecular += arriving * saturate( dot( s.facet, light.direction ) ) * s.occlusion * RECIPROCAL_PI * mirror * lobe;
}

void vegIndirect( const in vec3 irradiance, const in vec3 normal, const in vec3 viewDir,
    const in VegSurface s, inout ReflectedLight reflected ) {
  // Light of the sky that reaches a place among plants came past others, which took much of its blue.
  // Petals keep more of it, or violet would turn to pink.
  float petal = s.translucency * 2.0 * step( s.color.g, max( s.color.r, s.color.b ) );
  vec3 sky = mix( irradiance, vec3( dot( irradiance, vec3( 0.2126, 0.7152, 0.0722 ) ) ) * vec3( 1.08, 1.0, 0.8 ), 0.7 - 0.5 * petal );
  // Leaves pass light on to each other, so the middle of a crown is dim and never black.
  // The shade in a crown is deep beside leaves in the sun. With the sky alone there is nothing to set it against, and it would be black.
  float alone = 1.0;
  #if NUM_DIR_LIGHTS > 0
    alone = dot( irradiance, vec3( 1.0 ) );
    alone = 1.0 - smoothstep( 0.1, 0.6, dot( directionalLights[ 0 ].color, vec3( 1.0 ) ) / max( alone + dot( directionalLights[ 0 ].color, vec3( 1.0 ) ), 1e-4 ) );
  #endif
  vec3 arriving = sky * mix( mix( ${CROWN_SKY[0].toFixed(3)}, ${CROWN_SKY[1].toFixed(3)}, alone ), 1.0, s.occlusion );
  #if NUM_DIR_LIGHTS > 0
  {
    // And the sun's light goes from leaf to leaf right through a crown: more on the side it comes from.
    float side = 0.5 + 0.5 * dot( normal, directionalLights[ 0 ].direction );
    vec3 passed = s.translucency > 0.0 ? vec3( 0.95, 1.0, 0.5 ) : vec3( 0.5, 0.46, 0.32 );
    arriving += directionalLights[ 0 ].color * passed * ( ${CROWN_GLOW.toFixed(3)} * mix( 0.25, 1.0, side * side ) * mix( 0.4, 1.0, s.occlusion ) );
  }
  #endif
  reflected.indirectDiffuse += arriving * ( 1.0 + 0.3 * s.translucency ) * BRDF_Lambert( s.color );
  // A leaf seen from below has the sky on its other side, and lets some of that light through.
  reflected.indirectDiffuse += sky * ( mix( ${SKY_THROUGH[0].toFixed(3)}, ${SKY_THROUGH[1].toFixed(3)}, alone ) * s.translucency * mix( 0.7, 1.0, s.occlusion ) * ( 0.6 - 0.4 * dot( normal, viewMatrix[ 2 ].xyz ) ) ) * BRDF_Lambert( s.color * vec3( 1.1, 1.15, 0.7 ) );
  float edge = 1.0 - max( abs( dot( normal, viewDir ) ), 0.25 );
  edge *= edge * edge * edge * edge;
  float fresnel = 0.04 + max( 1.0 - s.roughness - 0.04, 0.0 ) * edge;
  // A leaf mirrors other leaves more than it mirrors the sky.
  if ( s.translucency > 0.0 ) fresnel *= 0.4 * s.occlusion;
  reflected.indirectSpecular += arriving * RECIPROCAL_PI * fresnel;
}

#define RE_Direct vegDirect
#define RE_IndirectDiffuse vegIndirect
`;

/** Replaces three's lights_physical_fragment chunk. */
export const LIGHTING_SURFACE_GLSL = /* glsl */ `
VegSurface material;
material.color = diffuseColor.rgb;
material.roughness = clamp( roughnessFactor, 0.2, 1.0 );
material.occlusion = saturate( vegOcclusion ); // edge samples overshoot the triangle
material.translucency = vegTranslucency;
material.mapped = 0.0;
material.facet = vegFacet;
material.gloss = clamp( vegGloss, 0.2, 1.0 );
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1
  // Two maps of one sun: the near one, and the coarse one where that ends.
  material.mapped = mix( uVegFarTrust * sunInside( vDirectionalShadowCoord[ 1 ].xyz ), uVegMapTrust, sunInside( vDirectionalShadowCoord[ 0 ].xyz ) );
#elif defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
{
  // The map fades at its sides and at its far end, by the rule of the scene's shadow chunk.
  vec3 q = vDirectionalShadowCoord[ 0 ].xyz;
  vec2 side = abs( q.xy - 0.5 ) * 2.0;
  material.mapped = q.z < 0.0 ? 0.0
    : uVegMapTrust * ( 1.0 - smoothstep( 0.86, 0.98, max( side.x, side.y ) ) ) * ( 1.0 - smoothstep( 0.93, 0.99, q.z ) );
}
#endif
`;

/** Replaces three's lights_fragment_end chunk. */
export const LIGHTING_END_GLSL = /* glsl */ `
vegIndirect( irradiance + iblIrradiance, geometryNormal, geometryViewDir, material, reflectedLight );
`;

/**
 * Include after three's shadow chunk. Four taps, blended over one texel, in
 * place of three's wide soft edge: leaves are smaller than that edge, and the
 * lookup is the dearest part of a leaf pixel. Fades at the sides and the far
 * end of the map, as the scene's own lookup may do.
 */
export const LEAF_SHADOW_GLSL = /* glsl */ `
#define VEG_LEAF_SHADOW // for a page that changes three's light loop
#ifdef USE_SHADOWMAP
float vegGetShadow( sampler2D map, vec2 size, float intensity, float bias, float radius, vec4 coord ) {
  vec3 q = coord.xyz / coord.w;
  float side = max( abs( q.x - 0.5 ), abs( q.y - 0.5 ) ) * 2.0;
  if ( side >= 0.98 || q.z >= 0.99 || q.z < 0.0 ) return 1.0;
  vec2 p = q.xy * size - 0.5;
  ivec2 i = ivec2( p );
  vec2 f = fract( p );
  float z = q.z + bias;
  vec4 lit = vec4(
    step( z, unpackRGBAToDepth( texelFetch( map, i, 0 ) ) ),
    step( z, unpackRGBAToDepth( texelFetch( map, i + ivec2( 1, 0 ), 0 ) ) ),
    step( z, unpackRGBAToDepth( texelFetch( map, i + ivec2( 0, 1 ), 0 ) ) ),
    step( z, unpackRGBAToDepth( texelFetch( map, i + ivec2( 1, 1 ), 0 ) ) ) );
  vec2 row = mix( lit.xz, lit.yw, f.x );
  float within = ( 1.0 - smoothstep( 0.86, 0.98, side ) ) * ( 1.0 - smoothstep( 0.93, 0.99, q.z ) );
  return mix( 1.0, mix( row.x, row.y, f.y ), intensity * within );
}
#define getShadow vegGetShadow
#endif
`;

/** Replace a chunk include, and fail loudly when three no longer has it. */
export function replaceChunk(source: string, chunk: string, code: string): string {
  const include = `#include <${chunk}>`;
  if (!source.includes(include)) throw new Error(`vegetation material: shader chunk ${chunk} not found`);
  return source.replace(include, () => code);
}
