/**
 * Glass and still water that reflect: a patch on the standard material of any
 * see-through surface, whichever layer made it.
 *
 * A plain see-through material reflects through its own opacity, so clear glass
 * shows almost nothing. Here the surface is layered as it is in the world: the
 * reflection on top by Fresnel's law, what passes it goes through the tinted
 * body, and the rest of the scene behind that. The result keeps normal alpha
 * blending, so batching, sorting, tone mapping and the effects stay as they are.
 *
 * The reflection is the mirror image drawn for the plane a fragment lies in.
 * Where there is none it is what stands around: the sky of the environment as
 * far as the place sees it, and the light of the room for the rest, both too
 * soft to show a horizon that is not there; under a roof it is the picture of
 * the place (`roomShader.ts`). How much is mirrored and how much goes through:
 * `glassOptics.ts`.
 *
 * The finish patch (`realGloss.ts`) leaves the see-through blending to this one
 * (`MIRROR_GLASS`) and hands over the strength of the reflection (`SURF_FINISH`).
 *
 * Planes are given in view space: site coordinates can be kilometres from the
 * origin, where a 32 bit world position is centimetres off.
 */
import * as THREE from 'three';
import { GLASS_GLSL } from './glassOptics';
import { markMirrored } from './mirrorHooks';
import { PLANE_REACH } from './mirrorPlanes';

/** Mirror planes a picture can hold: two of glass, one of water. */
export const MAX_MIRRORS = 3;
/** Opacity from which a level see-through surface reads as water rather than glass. */
export const WATER_OPACITY = 0.5;

const num = (v: number): string => v.toFixed(1);
const four = () => Array.from({ length: MAX_MIRRORS }, () => new THREE.Vector4());

const nothing = (): THREE.DataTexture => {
  const t = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  t.needsUpdate = true;
  return t;
};

/** The uniforms every patched material of one canvas shares. */
export interface MirrorUniforms {
  /** Planes in view space: normal towards the eye, then its distance. */
  mirPlane: { value: THREE.Vector4[] };
  /** The part of each mirror image that was drawn (x0, y0, x1, y1). */
  mirPart: { value: THREE.Vector4[] };
  mirFade: { value: THREE.Vector3 };
  /** 1 makes a perfect mirror (checks only). */
  mirFull: { value: number };
  mirTex0: { value: THREE.Texture };
  mirTex1: { value: THREE.Texture };
  mirTex2: { value: THREE.Texture };
}

export const mirrorUniforms = (): MirrorUniforms & { blank: THREE.Texture } => {
  const blank = nothing();
  return {
    blank,
    mirPlane: { value: four() },
    mirPart: { value: four() },
    mirFade: { value: new THREE.Vector3() },
    mirFull: { value: 0 },
    mirTex0: { value: blank },
    mirTex1: { value: blank },
    mirTex2: { value: blank },
  };
};

/** How soft the surroundings are in glass without a mirror image of its own. */
const AROUND_ROUGHNESS = 0.35;

/** Share of the light on it that a planted bank gives back. */
const BANK = 0.12;

const PARS = /* glsl */ `
#define MIRROR_GLASS
${GLASS_GLSL}
#ifndef USE_TRANSMISSION
	uniform mat4 projectionMatrix;
#endif
uniform vec4 mirPlane[ ${MAX_MIRRORS} ];
uniform vec4 mirPart[ ${MAX_MIRRORS} ];
uniform vec3 mirFade;
uniform float mirFull;
uniform float mirWater;
// 1 where the glass is one sheet without a back face (mirrorSheets.ts).
varying float mirSheet;
uniform sampler2D mirTex0;
uniform sampler2D mirTex1;
uniform sampler2D mirTex2;

vec4 mirSample( const in int i, const in vec2 at ) {
	vec2 uv = clamp( at, mirPart[ i ].xy, mirPart[ i ].zw );
	vec4 image = vec4( 0.0 );
	if ( i == 0 ) image = texture2D( mirTex0, uv );
	else if ( i == 1 ) image = texture2D( mirTex1, uv );
	else image = texture2D( mirTex2, uv );
	return image;
}

// Value noise with its slope (I. Quilez), the waves of still water.
float mirHash( vec2 p ) {
	vec3 q = fract( vec3( p.xyx ) * 0.1031 );
	q += dot( q, q.yzx + 33.33 );
	return fract( ( q.x + q.y ) * q.z );
}
vec2 mirSlope( vec2 p ) {
	vec2 i = floor( p );
	vec2 f = p - i;
	vec2 u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
	vec2 du = 30.0 * f * f * ( f * ( f - 2.0 ) + 1.0 );
	float a = mirHash( i );
	float b = mirHash( i + vec2( 1.0, 0.0 ) );
	float c = mirHash( i + vec2( 0.0, 1.0 ) );
	float d = mirHash( i + vec2( 1.0, 1.0 ) );
	return du * ( vec2( b - a, c - a ) + ( a - b - c + d ) * u.yx );
}
// Slope of the water at a place (metres), and in z the slope too fine to show at this distance.
vec3 mirRipple( vec2 at, float pixel ) {
	vec3 sum = vec3( 0.0 );
	float size = 2.6;
	float steep = 0.011;
	vec2 p = at;
	for ( int i = 0; i < 4; i ++ ) {
		float seen = 1.0 - smoothstep( 0.15, 0.6, pixel / size );
		sum.xy += steep * seen * mirSlope( p / size );
		sum.z += steep * ( 1.0 - seen );
		p = mat2( 0.8, 0.6, -0.6, 0.8 ) * p + 17.3;
		size *= 0.47;
	}
	return sum;
}

// What a pane or water without a mirror image reflects along dir (world). The sky's brightness is that of the sky
// that shows (skyOpen.ts). Over water (level) the far bank stands low over the horizon; open: the sky there without it.
// One body for both: each of these look-ups takes a graphics card long to compile, and every one written twice counts.
vec3 mirAround( const in vec3 toEye, const in vec3 n, const in vec3 dir, const in float rough, const in bool level, out vec3 open ) {
	#if defined( USE_ENVMAP ) && defined( STANDARD )
		vec3 face = level ? viewMatrix[ 2 ].xyz : n;
		open = getIBLRadiance( toEye, n, level ? 0.1 : max( rough, ${AROUND_ROUGHNESS.toFixed(2)} ) );
		vec3 far = open;
		vec3 light = RECIPROCAL_PI * getIBLIrradiance( face );
		if ( level ) far = mix( ${BANK.toFixed(2)} * light, far, smoothstep( 0.05, 0.28, dir.z ) );
		#ifdef SKY_OPEN
			float part = skyShare( skyOpen( skyCell( inverseTransformDirection( face, viewMatrix ) ) ), dir );
			// Walls and furniture of a middling grey, lit as they are.
			far = mix( skyShade( 0.5 * light, part ), far, part );
		#endif
		return far;
	#else
		open = vec3( 0.0 );
		return open;
	#endif
}
`;

const VERTEX_PARS = /* glsl */ `
attribute float mirrorSheet;
varying float mirSheet;
`;

const BODY = /* glsl */ `
	{
		vec3 mirN = dot( nonPerturbedNormal, vViewPosition ) < 0.0 ? - nonPerturbedNormal : nonPerturbedNormal;
		vec3 mirToEye = normalize( vViewPosition );
		vec3 mirUp = viewMatrix[ 2 ].xyz;
		bool mirLevel = mirWater > 0.5 && dot( nonPerturbedNormal, mirUp ) > 0.999 && dot( mirUp, vViewPosition ) > 0.0;
		bool mirReflects = mirWater < 0.5 || mirLevel;

		int mirAt = - 1;
		float mirNear = 1e9;
		for ( int i = 0; i < ${MAX_MIRRORS}; i ++ ) {
			if ( mirFade[ i ] <= 0.0 || dot( mirPlane[ i ].xyz, mirN ) < 0.9999 ) continue;
			float off = dot( mirPlane[ i ].xyz, - vViewPosition ) - mirPlane[ i ].w;
			// In the plane, or close enough to it for the same image: the back face of the pane, a door leaf in its frame.
			if ( abs( off ) < ${num(PLANE_REACH)} && abs( off ) < mirNear ) {
				mirNear = abs( off );
				mirAt = i;
			}
		}

		vec3 mirWave = vec3( 0.0 );
		vec3 mirBent = mirN;
		if ( mirLevel ) {
			vec3 world = ( cameraPosition + ( vec4( - vViewPosition, 0.0 ) * viewMatrix ).xyz ) * 0.001;
			float pixel = max( length( dFdx( world.xy ) ), length( dFdy( world.xy ) ) );
			mirWave = mirRipple( world.xy, pixel );
			mirBent = normalize( ( viewMatrix * vec4( - mirWave.xy, 1.0, 0.0 ) ).xyz );
		}
		float mirCos = clamp( dot( mirBent, mirToEye ), 0.0, 1.0 );
		// Waves too fine to draw still keep far water from turning into a perfect mirror.
		if ( mirLevel ) mirCos = min( 1.0, mirCos + 0.02 + mirWave.z );
		float mirF = 0.0;
		if ( mirLevel ) mirF = 0.02 + 0.98 * pow( 1.0 - mirCos, 5.0 );
		else if ( mirReflects ) mirF = glassMirror( mirCos, mirSheet );
		#ifdef SURF_FINISH
			mirF = saturate( mirF * surfMirror );
		#endif
		mirF = max( mirF, mirFull );

		vec3 mirSeen = vec3( 0.0 );
		vec3 mirOpen = vec3( 0.0 );
		#if defined( USE_ENVMAP ) && defined( STANDARD )
			vec3 mirDir = inverseTransformDirection( reflect( - mirToEye, mirBent ), viewMatrix );
			mirSeen = mirAround( mirToEye, mirBent, mirDir, roughnessFactor, mirLevel, mirOpen );
			#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 2
				if ( mirF > 0.0 ) mirSeen = roomPane( mirDir, mirSeen );
			#endif
		#endif
		if ( mirAt >= 0 ) {
			vec4 clip = projectionMatrix * vec4( - vViewPosition, 1.0 );
			vec2 at = clip.xy / clip.w * vec2( - 0.5, 0.5 ) + 0.5;
			vec4 image;
			if ( mirLevel ) {
				vec3 bend = mirBent - mirN;
				float turn = 2.0 * max( mirCos, 0.15 );
				vec2 level = at;
				at += vec2( - bend.x * projectionMatrix[ 0 ][ 0 ], bend.y * projectionMatrix[ 1 ][ 1 ] ) * turn * 0.5;
				// Waves show the side they turn to the eye: far water draws its picture out towards the sky,
				// and never looks past the line of the far shore, where the image ends.
				at.y = min( at.y, level.y );
				float spread = mirWave.z * projectionMatrix[ 1 ][ 1 ] * 0.2;
				image = vec4( 0.0 );
				for ( int i = 0; i < 8; i ++ ) image += 0.125 * mirSample( mirAt, at - vec2( 0.0, spread * float( i ) / 2.0 ) );
			} else {
				image = mirSample( mirAt, at );
			}
			// Where nothing was drawn (no sky in the scene) the environment shows.
			image.rgb += ( mirLevel ? mirOpen : mirSeen ) * ( 1.0 - image.a );
			// A dull pane shows no sharp picture.
			float mirClear = mirLevel ? 1.0 : 1.0 - smoothstep( 0.1, 0.35, roughnessFactor );
			mirSeen = mix( mirSeen, image.rgb, mirFade[ mirAt ] * mirClear );
		}
		mirSeen = min( mirSeen, vec3( 24.0 ) );

		vec3 mirBody = totalDiffuse;
		float mirDepth = diffuseColor.a;
		if ( mirLevel ) {
			// Looking down into water the eye reaches deeper: the colour darkens and the bed goes.
			mirBody *= mix( 1.0, 0.5, mirCos );
			mirDepth = mix( mirDepth, 1.0, 0.6 * mirCos );
		} else if ( mirWater < 0.5 ) {
			mirBody *= glassVeil( mirDepth, roughnessFactor );
			mirDepth = glassDepth( mirDepth, mirCos, mirSheet );
		}
		#ifdef OPAQUE
			mirDepth = 1.0;
		#endif
		float mirCover = 1.0 - ( 1.0 - mirF ) * ( 1.0 - mirDepth );
		outgoingLight = ( mirSeen * mirF + reflectedLight.directSpecular + ( mirBody * mirDepth + totalEmissiveRadiance * diffuseColor.a ) * ( 1.0 - mirF ) ) / max( mirCover, 1e-3 );
		diffuseColor.a = mirCover;
	}
`;

const replaceOnce = (src: string, anchor: string, by: string): string => {
  const i = src.indexOf(anchor);
  if (i < 0 || src.indexOf(anchor, i + anchor.length) >= 0) throw new Error(`mirror shader patch: anchor not found once: ${anchor}`);
  return src.slice(0, i) + by + src.slice(i + anchor.length);
};

/** Vertex shader of a standard material whose geometry says which of its faces are single sheets. */
export const patchMirrorVertex = (src: string): string => replaceOnce(replaceOnce(src, '#include <common>', `#include <common>\n${VERTEX_PARS}`), '#include <begin_vertex>', '#include <begin_vertex>\n\tmirSheet = mirrorSheet;');

/** Fragment shader of a standard material with the reflection on top. */
export const patchMirrorFragment = (src: string): string => {
  // three's own sampler helpers (the environment) come before lights_physical.
  const s = replaceOnce(src, '#include <clipping_planes_pars_fragment>', `#include <clipping_planes_pars_fragment>\n${PARS}`);
  return replaceOnce(s, '#include <opaque_fragment>', `${BODY}\n#include <opaque_fragment>`);
};

/** What a material's own uniforms say of its faces. */
interface Faces {
  /** 1: its level faces are water. */
  mirWater: { value: number };
}

interface Patched {
  faces: Faces;
  undo: () => void;
}

/** The compile hook a material wears from its first patch on. */
interface Hook {
  on: boolean;
  uniforms: Record<string, { value: unknown }>;
  faces: Faces;
}

// When a program comes back that a material had before, three compiles nothing and draws it with the uniforms of
// the material's LAST new program. So switching mirrors off and on must meet the same uniform objects, and a
// program compiled while they are off (another set of lights) must carry them too: the hook stays on the material
// for good, and only the shader and its key say whether it mirrors.
const sceneUniforms = new WeakMap<object, ReturnType<typeof mirrorUniforms>>();
const hooksOf = new WeakMap<THREE.Material, Hook>();

const hook = (m: THREE.Material, uniforms: Hook['uniforms']): Hook => {
  const known = hooksOf.get(m);
  if (known) {
    known.uniforms = uniforms;
    return known;
  }
  const h: Hook = { on: false, uniforms, faces: { mirWater: { value: 0 } } };
  const compile = m.onBeforeCompile;
  const key = m.customProgramCacheKey;
  // The default key is the source of the hook as it was.
  const baseKey = Object.prototype.hasOwnProperty.call(m, 'customProgramCacheKey') ? () => key.call(m) : () => compile.toString();
  m.onBeforeCompile = (sh, renderer) => {
    compile.call(m, sh, renderer);
    Object.assign(sh.uniforms, h.uniforms, h.faces);
    if (!h.on) return;
    sh.vertexShader = patchMirrorVertex(sh.vertexShader);
    sh.fragmentShader = patchMirrorFragment(sh.fragmentShader);
  };
  m.customProgramCacheKey = () => (h.on ? `${baseKey()}|mirror` : baseKey());
  hooksOf.set(m, h);
  return h;
};
/** Materials patched now, by any canvas: a second patch would declare everything twice. */
const taken = new WeakSet<THREE.Material>();

/** The patched materials of one canvas (`owner`: its scene). */
export class MirrorMaterials {
  readonly uniforms: ReturnType<typeof mirrorUniforms>;
  private readonly patched = new Map<THREE.Material, Patched>();

  constructor(owner: object) {
    this.uniforms = sceneUniforms.get(owner) ?? mirrorUniforms();
    sceneUniforms.set(owner, this.uniforms);
  }

  /** Gives `m` its reflection; `water`: its level faces are water. Cheap when nothing changed. */
  patch(m: THREE.MeshStandardMaterial, water: boolean): void {
    const hit = this.patched.get(m);
    if (hit) {
      hit.faces.mirWater.value = water ? 1 : 0;
      return;
    }
    if (taken.has(m)) return;
    taken.add(m);
    const { blank: _blank, ...shared } = this.uniforms;
    const worn = hook(m, shared);
    worn.faces.mirWater.value = water ? 1 : 0;
    worn.on = true;
    const unmark = markMirrored(m);
    m.needsUpdate = true;
    const undo = () => {
      this.patched.delete(m);
      taken.delete(m);
      unmark();
      m.removeEventListener('dispose', undo);
      worn.on = false;
      m.needsUpdate = true;
    };
    // A disposed material can be drawn again (React's strict mode does); it is then patched anew.
    m.addEventListener('dispose', undo);
    this.patched.set(m, { faces: worn.faces, undo });
  }

  /**
   * A material has one set of uniforms for all programs it has had, that of the last one compiled. Where
   * that was one without mirrors (the plain style between two realistic views), it is completed here.
   */
  complete(gl: THREE.WebGLRenderer): void {
    const { blank: _blank, ...shared } = this.uniforms;
    for (const [m, { faces }] of this.patched) {
      const { uniforms } = gl.properties.get(m) as { uniforms?: Record<string, unknown> };
      if (uniforms && uniforms.mirPlane !== shared.mirPlane) Object.assign(uniforms, shared, faces);
    }
  }

  /** Every material draws as it was made. */
  release(): void {
    [...this.patched.values()].forEach((p) => p.undo());
    const u = this.uniforms;
    u.mirFade.value.set(0, 0, 0);
    u.mirTex0.value = u.mirTex1.value = u.mirTex2.value = u.blank;
  }

  get size(): number {
    return this.patched.size;
  }
}
