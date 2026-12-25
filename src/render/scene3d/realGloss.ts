/**
 * What a material's finish looks like under the 3D view's light. No React.
 *
 * A face draws with its material's own roughness and metalness; this patch of
 * three's standard (and physical) fragment shader adds what those two numbers
 * do not say ({@link patchFinishFragment}):
 * - glow: the face shines in its own colour, its image included;
 * - reflection: the strength of everything the face mirrors, sun and sky;
 * - glass: see-through faces blend by Fresnel. The pane lets the room through
 *   straight on and mirrors the sky at a grazing angle, and what it mirrors is
 *   added at full strength instead of being dimmed by its opacity
 *   (`glassOptics.ts`; a pane with mirrors blends in `mirrorMaterial.ts`);
 * - a hairline face keeps the side its normal shows;
 * - a highlight smaller than a pixel spreads over it ({@link SPREAD_GLSL});
 * - cloth: a see-through face whose material says so ({@link isCloth}) mirrors nothing.
 *   It is lit as any dull face is, and some of the light that falls on its back
 *   comes through, the sun's and the sky's. clothLayers.ts gives it its place
 *   among the other see-through faces ({@link patchBehind});
 * - without realistic light there is no environment to reflect and a metal
 *   would draw almost black, so metalness is held at {@link PLAIN_METAL_MAX};
 * - "All floors glossy" (a display preference, off by default) polishes every
 *   upward face, for a look at a model whose materials have no finish yet.
 *
 * Every switch is a uniform: the shared ones ({@link GLOSS_UNIFORMS}) reach all
 * materials on the next frame, so no bucket is re-keyed and no shader
 * recompiles when realistic light goes on or off.
 */
import * as THREE from 'three';
import { LOOK_BASE, startsUnset, type SurfaceExtras } from '@core/index';
import { GLASS_GLSL } from './glassOptics';

/** Most metalness a face shows without an environment to reflect. */
export const PLAIN_METAL_MAX = 0.4;
/** Roughness of glass whose finish nobody set, and of upward faces under "All floors glossy". */
export const GLASS_ROUGHNESS = 0.04;
export const FLOOR_ROUGHNESS = 0.22;

/** Share of the light on the back of a cloth that comes through it, against what its front gives back. */
export const CLOTH_THROUGH = 0.35;
/** A full glow under realistic light, whose exposure is lower. */
export const LIT_GLOW = 4;

/** The finish of a drawn face. */
export interface Finish {
  roughness: number;
  metalness: number;
  opacity: number;
  surface?: Pick<SurfaceExtras, 'reflection' | 'clearCoat' | 'clearCoatRoughness' | 'glow' | 'tint' | 'cloth' | 'finishSet'>;
}

/**
 * Shared uniforms, one object for every face material (three uploads a
 * material's uniforms on each draw, so a write here reaches every bucket on
 * the next frame).
 */
export const GLOSS_UNIFORMS = {
  /** 1 while realistic light is on. */
  realLit: { value: 0 },
  /** 1 while "All floors glossy" is on under realistic light. */
  realFloorGloss: { value: 0 },
  realFloorRoughness: { value: FLOOR_ROUGHNESS },
  /** 1 while see-through faces draw only where they lie behind the cloth of `surfClothDepth` (clothLayers.ts). */
  surfBehind: { value: 0 },
  surfClothDepth: { value: null as THREE.Texture | null },
};

/**
 * Whether a see-through finish is cloth rather than glass: its material says so
 * (`SurfaceMaterial.cloth`). Nothing is read from its numbers, which start the
 * same for both.
 */
export const isCloth = (f: { opacity?: number; surface?: Pick<SurfaceExtras, 'cloth'> }): boolean => (f.opacity ?? 1) < 1 && !!f.surface?.cloth;

/**
 * The roughness a face draws with. Glass whose finish nobody set is clear: a
 * material left at its starting value, or a part of a model without one. Any
 * other number was stated, and from smooth to rough it only gets more frosted.
 */
export const drawnRoughness = (f: Pick<Finish, 'roughness' | 'opacity' | 'surface'> & Partial<Finish>): number => {
  if (f.opacity >= 1 || isCloth(f)) return f.roughness;
  const unset = startsUnset({ roughness: f.roughness, finishSet: f.surface?.finishSet }) || (f.roughness === LOOK_BASE.roughness && f.metalness === LOOK_BASE.metalness && !f.surface?.finishSet);
  return unset ? GLASS_ROUGHNESS : f.roughness;
};

/** A material's own finish uniforms. */
export interface FinishUniforms {
  surfGlow: { value: number };
  surfReflect: { value: number };
  /** 1 for a see-through class. */
  surfGlass: { value: number };
  /** 1 for glass whose finish nobody set ({@link drawnRoughness}). */
  surfUnset: { value: number };
  /** Cloth: the share of the light behind it that comes through; 0 for anything else. */
  surfCloth: { value: number };
  /** 1 when the material's `emissive` is its own light (a selection highlight is not). */
  surfEmits: { value: number };
  /** 0 for the ground, which "All floors glossy" leaves alone. */
  surfFloor: { value: number };
}

/** What the uniforms read of a finish. */
type UniformFinish = Pick<Finish, 'opacity' | 'surface'> & Partial<Finish>;

export const finishUniforms = (f: UniformFinish, emits = false): FinishUniforms =>
  setFinishUniforms({ surfGlow: { value: 0 }, surfReflect: { value: 1 }, surfGlass: { value: 0 }, surfUnset: { value: 0 }, surfCloth: { value: 0 }, surfEmits: { value: 0 }, surfFloor: { value: 1 } }, f, emits);

/** Write a finish into its uniforms (the next frame draws it). */
export const setFinishUniforms = (u: FinishUniforms, f: UniformFinish, emits = false): FinishUniforms => {
  u.surfGlow.value = f.surface?.glow ?? 0;
  u.surfReflect.value = f.surface?.reflection ?? 1;
  u.surfGlass.value = f.opacity < 1 ? 1 : 0;
  u.surfUnset.value = f.roughness !== undefined && drawnRoughness({ ...f, roughness: f.roughness }) !== f.roughness ? 1 : 0;
  u.surfCloth.value = isCloth(f) ? CLOTH_THROUGH : 0;
  u.surfEmits.value = emits ? 1 : 0;
  return u;
};

const num = (v: number): string => v.toFixed(3);

/**
 * How far the normal `n` turns inside a pixel, to add to the square of a GGX width (the roughness squared), after
 * A. Kaplanyan and Y. Tokuyoshi. On a thin tube or a bevel a highlight is smaller than a pixel: one ray in the
 * middle hits it or not, and it flickers as dashes that crawl while the camera moves. The wider highlight holds
 * the same light over the pixel. A flat face adds nothing, and a curved one seen close up next to nothing.
 */
export const SPREAD_GLSL = /* glsl */ `
float surfTurn( const in vec3 n ) {
	vec3 dx = dFdx( n );
	vec3 dy = dFdy( n );
	return min( 0.18, 0.5 * ( dot( dx, dx ) + dot( dy, dy ) ) );
}
float surfWiden( const in float roughness, const in float turn ) {
	float a = roughness * roughness;
	return min( 1.0, sqrt( sqrt( a * a + turn ) ) );
}
`;

const insertAfter = (src: string, anchor: string, add: string): string => {
  const i = src.indexOf(anchor);
  if (i < 0 || src.indexOf(anchor, i + anchor.length) >= 0) throw new Error(`finish shader patch: anchor not found once: ${anchor}`);
  return src.slice(0, i + anchor.length) + add + src.slice(i + anchor.length);
};

const insertBefore = (src: string, anchor: string, add: string): string => insertAfter(src, anchor, '').replace(anchor, () => add + anchor);

/**
 * Fragment patch of any see-through material of the model, standard or basic:
 * while `surfBehind` is on, what is in front of the cloth, or beside it, waits
 * for its own turn. Opaque faces stay as they are: a discard would cost them
 * the early depth test.
 */
export const patchBehind = (src: string): string =>
  insertAfter(
    insertAfter(
      src,
      '#include <common>',
      `
#ifndef OPAQUE
uniform float surfBehind;
uniform highp sampler2D surfClothDepth;
#endif
`,
    ),
    '#include <clipping_planes_fragment>',
    `
	#ifndef OPAQUE
		if ( surfBehind > 0.5 && gl_FragCoord.z <= texelFetch( surfClothDepth, ivec2( gl_FragCoord.xy ), 0 ).r ) discard;
	#endif`,
  );

/** Fragment patch of three's standard or physical material (both share one source). */
export const patchFinishFragment = (src: string): string => {
  let s = insertAfter(
    patchBehind(src),
    '#include <common>',
    `
#define SURF_FINISH
${GLASS_GLSL}
uniform float realLit;
uniform float realFloorGloss;
uniform float realFloorRoughness;
uniform float surfGlow;
uniform float surfReflect;
uniform float surfGlass;
uniform float surfUnset;
uniform float surfCloth;
uniform float surfEmits;
uniform float surfFloor;
`,
  );
  // Every light also lights cloth from behind, with the shadow it has already been given. Its highlight spreads
  // over the pixel; the surroundings need no more than three's own measure, or thin chrome would turn dull.
  s = insertAfter(
    s,
    '#include <lights_physical_pars_fragment>',
    `
${SPREAD_GLSL}
float surfThrough = 0.0;
float surfSpread = 0.0;
void surfDirect( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
	PhysicalMaterial spread = material;
	spread.roughness = surfWiden( material.roughness, surfSpread );
	#ifdef USE_CLEARCOAT
		spread.clearcoatRoughness = surfWiden( material.clearcoatRoughness, surfSpread );
	#endif
	RE_Direct_Physical( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, spread, reflectedLight );
	reflectedLight.directDiffuse += surfThrough * saturate( - dot( geometryNormal, directLight.direction ) ) * directLight.color * BRDF_Lambert( material.diffuseColor );
}
#undef RE_Direct
#define RE_Direct surfDirect
`,
  );
  // +Z is up in the model. `normal` is in view space and faces the viewer on a back face (DoubleSide).
  s = insertAfter(
    s,
    '#include <normal_fragment_maps>',
    `
	{
		surfThrough = surfCloth * realLit;
		surfSpread = realLit * surfTurn( nonPerturbedNormal );
		#ifndef USE_ROUGHNESSMAP
			// An image says where the pane is smooth and where it is frosted: that is a finish, whatever the number beside it.
			if ( surfUnset * realLit > 0.5 ) roughnessFactor = ${num(GLASS_ROUGHNESS)};
		#endif
		float realUp = inverseTransformDirection( normal, viewMatrix ).z;
		roughnessFactor = mix( roughnessFactor, min( roughnessFactor, realFloorRoughness ), realFloorGloss * surfFloor * step( 0.9, realUp ) );
		metalnessFactor = min( metalnessFactor, mix( ${num(PLAIN_METAL_MAX)}, 1.0, realLit ) );
	}`,
  );
  // A face seen from behind turns its normal round. One thinner than a hair, as closes the seams of a
  // modelled body, reads as seen from behind at any time: its normal says which side it shows.
  s = insertAfter(
    s,
    '#include <normal_fragment_begin>',
    `
	#if defined( DOUBLE_SIDED ) && ! defined( FLAT_SHADED )
		if ( ! gl_FrontFacing && dot( normal, isOrthographic ? vec3( 0.0, 0.0, 1.0 ) : vViewPosition ) < 0.0 ) {
			normal = - normal;
			nonPerturbedNormal = - nonPerturbedNormal;
			#if defined( USE_NORMALMAP_TANGENTSPACE ) || defined( USE_CLEARCOAT_NORMALMAP ) || defined( USE_ANISOTROPY )
				tbn[ 2 ] = - tbn[ 2 ];
			#endif
		}
	#endif`,
  );
  // The surroundings' light on the back: their own chunk once more, facing the other way.
  s = insertAfter(
    s,
    '#include <lights_fragment_maps>',
    `
	if ( surfThrough > 0.0 ) {
		vec3 geometryNormal = - normal;
		vec3 irradiance = getAmbientLightIrradiance( ambientLightColor );
		vec3 iblIrradiance = vec3( 0.0 );
		vec3 radiance = vec3( 0.0 );
		vec3 clearcoatRadiance = vec3( 0.0 );
		#include <lights_fragment_maps>
		reflectedLight.indirectDiffuse += surfThrough * ( irradiance + iblIrradiance ) * BRDF_Lambert( material.diffuseColor );
	}`,
  );
  s = insertAfter(s, '#include <emissivemap_fragment>', `
	totalEmissiveRadiance *= mix( 1.0, ${num(LIT_GLOW)}, realLit * surfEmits );
	totalEmissiveRadiance += diffuseColor.rgb * ( surfGlow * mix( 1.0, ${num(LIT_GLOW)}, realLit ) );`);
  s = insertAfter(
    s,
    '#include <aomap_fragment>',
    `
	float surfMirror = mix( 1.0, surfReflect, realLit );
	reflectedLight.directSpecular *= surfMirror;
	reflectedLight.indirectSpecular *= surfMirror;
	#ifdef USE_CLEARCOAT
		clearcoatSpecularDirect *= surfMirror;
		clearcoatSpecularIndirect *= surfMirror;
	#endif`,
  );
  return insertBefore(
    s,
    '#include <opaque_fragment>',
    `#ifndef MIRROR_GLASS
		if ( surfGlass * realLit > 0.5 && surfThrough == 0.0 ) {
			float surfCos = saturate( dot( normal, normalize( vViewPosition ) ) );
			float surfF = saturate( glassMirror( surfCos, 0.0 ) * surfMirror );
			float surfDepth = glassDepth( diffuseColor.a, surfCos, 0.0 );
			float surfCover = max( 1.0 - ( 1.0 - surfF ) * ( 1.0 - surfDepth ), 0.001 );
			// What lies on top of the body: the highlights, and a clear coat with its own.
			vec3 surfTop = max( outgoingLight - totalDiffuse - totalEmissiveRadiance, vec3( 0.0 ) );
			vec3 surfBody = totalDiffuse * surfDepth * glassVeil( diffuseColor.a, roughnessFactor ) + totalEmissiveRadiance * diffuseColor.a;
			outgoingLight = ( surfTop + surfBody * ( 1.0 - surfF ) ) / surfCover;
			diffuseColor.a = surfCover;
		}
	#endif
	`,
  );
};

/**
 * Vertex patch: cloth reads the sun's shadow a little way towards the sun, past
 * its own outer face, which would otherwise keep the light off its inner one.
 * Only where it faces away from the sun: a fold turned to it inside the room
 * is shaded by the cloth in front, as anything is. The third map is no shadow (skyOpen.ts) and stays as it is.
 */
export const patchFinishVertex = (src: string): string => {
  // The depth row of the map's matrix points away from its light.
  const lift = (i: number): string =>
    `surfAway = vec3( directionalShadowMatrix[ ${i} ][ 0 ].z, directionalShadowMatrix[ ${i} ][ 1 ].z, directionalShadowMatrix[ ${i} ][ 2 ].z );
			if ( dot( surfAway, shadowWorldNormal ) > 0.0 ) vDirectionalShadowCoord[ ${i} ].z -= ( 8.0 + 2.0 * directionalLightShadows[ ${i} ].shadowNormalBias ) * length( surfAway );`;
  return insertAfter(
    insertAfter(src, '#include <common>', '\nuniform float surfCloth;\n'),
    '#include <shadowmap_vertex>',
    `
	#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
		if ( surfCloth > 0.0 ) {
			vec3 surfAway;
			${lift(0)}
			#if NUM_DIR_LIGHT_SHADOWS > 1
				${lift(1)}
			#endif
		}
	#endif`,
  );
};

/** `onBeforeCompile` of a face drawn outside the buckets. Every closure has one source, so they share a program. */
export const finishPatch =
  (u: FinishUniforms) =>
  (sh: { uniforms: Record<string, THREE.IUniform>; vertexShader?: string; fragmentShader: string }): void => {
    Object.assign(sh.uniforms, GLOSS_UNIFORMS, u);
    if (sh.vertexShader) sh.vertexShader = patchFinishVertex(sh.vertexShader);
    sh.fragmentShader = patchFinishFragment(sh.fragmentShader);
  };

const ramp = (from: number, to: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/** Roughness at which the mirror image starts to fade, and at which it is gone. */
export const GLOSS_FROM = 0.08;
export const GLOSS_TO = 0.65;

/**
 * How strongly a finish mirrors the scene seen straight on, 0..1 (the
 * reflection effect, ssrReflectPass.ts, which raises it towards grazing
 * angles). Matte is 0; polished stone and glass 0.04, what every smooth
 * non-metal reflects; a mirror 1. Glass counts as smooth as it draws
 * ({@link drawnRoughness}), and cloth mirrors nothing.
 */
export const finishReflectivity = (f: Finish): number => {
  if (isCloth(f)) return 0;
  const gloss = 1 - ramp(GLOSS_FROM, GLOSS_TO, drawnRoughness(f));
  const base = gloss * (0.04 + 0.96 * Math.min(1, Math.max(0, f.metalness)));
  return Math.min(1, Math.max(base, 0.04 * (f.surface?.clearCoat ?? 0)) * (f.surface?.reflection ?? 1));
};

const edges = new Set<THREE.Material>();
let edgesUntoned = false;

const applyEdge = (m: THREE.Material) => {
  const toneMapped = !edgesUntoned;
  if (m.toneMapped === toneMapped) return;
  m.toneMapped = toneMapped;
  m.needsUpdate = true; // tone mapping is part of the program
};

/** A bucket's edge material: drawn untoned while realistic light is on, so line colours stay as in 2D. */
export const registerToneEdge = (m: THREE.Material): void => {
  edges.add(m);
  m.addEventListener('dispose', () => edges.delete(m));
  if (edgesUntoned) applyEdge(m);
};

/** Realistic light on or off, and whether every floor is polished (all face materials, next frame). */
export const setFinishLight = (on: boolean, allFloorsGlossy: boolean): void => {
  GLOSS_UNIFORMS.realLit.value = on ? 1 : 0;
  GLOSS_UNIFORMS.realFloorGloss.value = on && allFloorsGlossy ? 1 : 0;
};

/** Draw edge lines without tone mapping (realistic light on) or as before. */
export const setEdgesUntoned = (on: boolean): void => {
  if (edgesUntoned === on) return;
  edgesUntoned = on;
  edges.forEach(applyEdge);
};

let users = 0;

/** A realistic canvas takes the shared look (its edges untoned); the last one to leave gives every material back. */
export const holdGloss = (): (() => void) => {
  users++;
  setEdgesUntoned(true);
  return () => {
    if (--users > 0) return;
    setFinishLight(false, false);
    setEdgesUntoned(false);
  };
};
