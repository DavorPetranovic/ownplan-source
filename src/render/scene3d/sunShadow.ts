/**
 * The sun's shadow maps under realistic light. No React.
 *
 * Two directional lights: the sun itself, whose map covers a ball round what
 * the camera looks at and stays on its own texels, and a second one that gives
 * no light and whose coarse map covers the whole model. Where the first ends,
 * the second goes on. Both maps are drawn only when the sun, the casters or
 * the fitted ball change (`SunShadow3D.tsx`).
 *
 * The shader part is three's own chunks with a branch for "two directional
 * shadow maps" (`NUM_DIR_LIGHT_SHADOWS > 1`). The plain 3D view has one, so
 * its programs read the code they always did. A third light carries what
 * `skyOpen.ts` knows about the open sky.
 *
 * For materials of one's own (instanced plants and the like): a lit material
 * that includes three's chunks receives the two maps without doing anything.
 * GLSL free to call in a fragment shader after `<shadowmap_pars_fragment>`,
 * inside `#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1`:
 *   float sunShadow()  1 in the sun, 0 in shade, both maps, soft edge;
 *   float sunShadowQuick()  the same from one look-up in each map, for leaves;
 *   float sunReach()  1 where a map answers, 0 past the last one.
 */
import * as THREE from 'three';
import { installSkyOpen } from './skyOpen';

/** Half the sun's apparent width, as a slope: how fast a shadow's edge softens with distance. */
const SUN_HALF_WIDTH = 0.0047;

/** 1 well inside a map, 0 at its sides. */
const inside = (q: string): string => `( 1.0 - smoothstep( 0.88, 0.98, 2.0 * max( abs( ${q}.x - 0.5 ), abs( ${q}.y - 0.5 ) ) ) )`;

export const SUN_PARS = /* glsl */ `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1

	float sunDepth( sampler2D map, vec2 uv ) { return unpackRGBAToDepth( textureLod( map, uv, 0.0 ) ); }

	// Share of the four texels round uv that the light reaches at depth z, blended by position.
	float sunTap( sampler2D map, vec2 size, vec2 uv, float z ) {
		vec2 p = uv * size - 0.5;
		vec2 f = fract( p );
		vec2 a = ( floor( p ) + 0.5 ) / size;
		vec2 b = a + 1.0 / size;
		vec4 lit = step( vec4( z ), vec4( sunDepth( map, a ), sunDepth( map, vec2( b.x, a.y ) ), sunDepth( map, vec2( a.x, b.y ) ), sunDepth( map, b ) ) );
		return mix( mix( lit.x, lit.y, f.x ), mix( lit.z, lit.w, f.x ), f.y );
	}

	// Depth per uv of the surface being lit, so a wide filter follows it and does not shade it with itself.
	vec2 sunSlope( vec3 dx, vec3 dy ) {
		float det = dx.x * dy.y - dx.y * dy.x;
		if ( abs( det ) < 1e-20 ) return vec2( 0.0 );
		return clamp( vec2( dy.y * dx.z - dx.y * dy.z, dx.x * dy.z - dy.x * dx.z ) / det, vec2( - 6.0 ), vec2( 6.0 ) );
	}

	vec2 sunDisc( int i, float n ) {
		float r = sqrt( ( float( i ) + 0.5 ) / n );
		float a = 2.39996323 * float( i );
		return r * vec2( cos( a ), sin( a ) );
	}

	// The part of a map one screen pixel covers: far off it is many texels, and a thin
	// shadow read from a few of them would flicker as the view turns.
	mat2 sunPixel( vec3 dx, vec3 dy, vec2 size ) {
		float widest = 48.0 / size.x;
		vec2 a = 0.6 * dx.xy;
		vec2 b = 0.6 * dy.xy;
		return mat2( a * min( 1.0, widest / max( length( a ), 1e-9 ) ), b * min( 1.0, widest / max( length( b ), 1e-9 ) ) );
	}

	// The near map: edges as wide as the sun's disc makes them at the caster's distance, and never finer than the pixel.
	// spread: uv of half-shade per unit of depth between caster and surface; 0 = a plain small filter,
	// below 0 = the same width from half the look-ups.
	float sunSoft( sampler2D map, vec2 size, float bias, float spread, vec3 q, vec2 slope, mat2 pixel ) {
		float texel = 1.0 / size.x;
		float z = q.z + bias;
		float s = 0.0;
		if ( spread == 0.0 ) {
			for ( int i = 0; i < 4; i ++ ) {
				vec2 c = vec2( float( i & 1 ), float( i >> 1 ) ) - 0.5;
				vec2 o = c * 1.2 * texel + pixel * c;
				s += 0.25 * sunTap( map, size, q.xy + o, z + dot( o, slope ) );
			}
		} else if ( spread < 0.0 ) {
			float look = 5.0 * texel;
			float found = 0.0;
			float depth = 0.0;
			for ( int i = 0; i < 8; i ++ ) {
				vec2 c = sunDisc( i, 8.0 );
				vec2 o = look * c + pixel * c;
				float d = sunDepth( map, q.xy + o );
				float hit = step( d, z + dot( o, slope ) );
				found += hit;
				depth += hit * ( z - d );
			}
			if ( found < 0.5 ) {
				s = 1.0;
			} else {
				float r = clamp( - spread * max( depth / found, 0.0 ), 0.9 * texel, look );
				for ( int i = 0; i < 12; i ++ ) {
					vec2 c = sunDisc( i, 12.0 );
					vec2 o = r * c + pixel * c;
					s += sunTap( map, size, q.xy + o, z + dot( o, slope ) ) / 12.0;
				}
			}
		} else {
			float look = 9.0 * texel;
			float found = 0.0;
			float depth = 0.0;
			for ( int i = 0; i < 16; i ++ ) {
				vec2 c = sunDisc( i, 16.0 );
				vec2 o = look * c + pixel * c;
				float d = sunDepth( map, q.xy + o );
				float hit = step( d, z + dot( o, slope ) );
				found += hit;
				depth += hit * ( z - d );
			}
			if ( found < 0.5 ) {
				s = 1.0;
			} else {
				float r = clamp( spread * max( depth / found, 0.0 ), 0.9 * texel, look );
				for ( int i = 0; i < 24; i ++ ) {
					vec2 c = sunDisc( i, 24.0 );
					vec2 o = r * c + pixel * c;
					s += sunTap( map, size, q.xy + o, z + dot( o, slope ) ) / 24.0;
				}
			}
		}
		return s;
	}

	float sunInside( vec3 q ) { return q.z > 1.0 ? 0.0 : ${inside('q')}; }

	float sunReach() { return max( sunInside( vDirectionalShadowCoord[ 0 ].xyz ), sunInside( vDirectionalShadowCoord[ 1 ].xyz ) ); }

	float sunShadow() {
		vec3 a = vDirectionalShadowCoord[ 0 ].xyz;
		vec3 b = vDirectionalShadowCoord[ 1 ].xyz;
		vec3 ax = dFdx( a ), ay = dFdy( a ), bx = dFdx( b ), by = dFdy( b );
		float near = sunInside( a );
		float s = 1.0;
		if ( near < 1.0 ) {
			float far = sunInside( b );
			if ( far > 0.0 ) s = mix( 1.0, sunSoft( directionalShadowMap[ 1 ], directionalLightShadows[ 1 ].shadowMapSize, directionalLightShadows[ 1 ].shadowBias, 0.0, b, sunSlope( bx, by ), sunPixel( bx, by, directionalLightShadows[ 1 ].shadowMapSize ) ), far );
		}
		if ( near > 0.0 ) s = mix( s, sunSoft( directionalShadowMap[ 0 ], directionalLightShadows[ 0 ].shadowMapSize, directionalLightShadows[ 0 ].shadowBias, directionalLightShadows[ 0 ].shadowRadius, a, sunSlope( ax, ay ), sunPixel( ax, ay, directionalLightShadows[ 0 ].shadowMapSize ) ), near );
		return s;
	}

	float sunShadowQuick() {
		vec3 a = vDirectionalShadowCoord[ 0 ].xyz;
		vec3 b = vDirectionalShadowCoord[ 1 ].xyz;
		float near = sunInside( a );
		float s = 1.0;
		if ( near < 1.0 ) s = mix( 1.0, sunTap( directionalShadowMap[ 1 ], directionalLightShadows[ 1 ].shadowMapSize, b.xy, b.z + directionalLightShadows[ 1 ].shadowBias ), sunInside( b ) );
		if ( near > 0.0 ) s = mix( s, sunTap( directionalShadowMap[ 0 ], directionalLightShadows[ 0 ].shadowMapSize, a.xy, a.z + directionalLightShadows[ 0 ].shadowBias ), near );
		return s;
	}

#endif
`;

const MARK = '/* two sun maps */';

const replaceOnce = (chunk: string, from: string, to: string): string => {
  const i = chunk.indexOf(from);
  if (i < 0 || chunk.indexOf(from, i + from.length) >= 0) throw new Error(`sun shadow patch: anchor not found once: ${from.slice(0, 50)}`);
  return chunk.slice(0, i) + to + chunk.slice(i + from.length);
};

/** three's `lights_fragment_begin` with the two-map branch (pure). A material may define SUN_SHADOW_QUICK. */
export const patchLightsFragment = (chunk: string): string => {
  const s = replaceOnce(
    chunk,
    '#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS )',
    `${MARK}
		#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1 && UNROLLED_LOOP_INDEX == 0
			#ifdef SUN_SHADOW_QUICK
			directLight.color *= receiveShadow ? sunShadowQuick() : 1.0;
			#else
			directLight.color *= receiveShadow ? sunShadow() : 1.0;
			#endif
		#elif defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS ) && NUM_DIR_LIGHT_SHADOWS < 2`,
  );
  // The lights after the first carry only their maps: no shading for them. The call follows the patch above.
  const at = s.indexOf(MARK);
  const from = s.indexOf('RE_Direct(', at);
  const to = s.indexOf(';', from) + 1;
  if (from < 0 || to <= from) throw new Error('sun shadow patch: no RE_Direct after the shadow look-up');
  return `${s.slice(0, from)}
		#if ! ( defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1 && UNROLLED_LOOP_INDEX > 0 && UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS )
		${s.slice(from, to)}
		#endif
		${s.slice(to)}`;
};

/** Adds the two-map branch to three's chunks, once. Programs already compiled stay as they are. */
export const installSunShadows = (): void => {
  const chunk = THREE.ShaderChunk as unknown as Record<string, string>;
  if (chunk.lights_fragment_begin.includes(MARK)) return;
  chunk.lights_fragment_begin = patchLightsFragment(chunk.lights_fragment_begin);
  chunk.shadowmap_pars_fragment += SUN_PARS;
  installSkyOpen();
};

// --- Fitting ---------------------------------------------------------------------

export interface ShadowBall {
  centre: THREE.Vector3;
  radius: number;
}

/** The smallest ball worth a map of its own, mm. */
const MIN_RADIUS = 10000;

/**
 * The ball round what the camera looks at: from near the eye to somewhat past
 * the orbit target. A target close by with the building further off reaches
 * the building. Its radius moves in steps, so the map holds while the view
 * turns or drifts.
 */
export const viewBall = (eye: THREE.Vector3, target: THREE.Vector3, casters: THREE.Box3, whole: ShadowBall): ShadowBall => {
  const toTarget = new THREE.Vector3().subVectors(target, eye);
  let d = Math.max(toTarget.length(), 1);
  const dir = toTarget.divideScalar(d);
  if (!casters.isEmpty()) {
    const gap = casters.distanceToPoint(eye);
    const mid = casters.getCenter(new THREE.Vector3()).sub(eye);
    if (gap > d && gap < 150000 && mid.dot(dir) > 0) d = gap + Math.min(15000, casters.getSize(new THREE.Vector3()).length() / 3);
  }
  const wanted = Math.max(MIN_RADIUS, d * 0.7 + 4000);
  const radius = MIN_RADIUS * 2 ** (Math.ceil(Math.log2(wanted / MIN_RADIUS) * 2) / 2);
  if (radius >= whole.radius) return { centre: whole.centre.clone(), radius: whole.radius };
  return { centre: eye.clone().addScaledVector(dir, d * 0.75), radius };
};

/** How far round the buildings the sun on the ground counts for their rooms, mm. */
const ROOM_SUN = 20000;
/** The ball for the light of rooms: a map of a whole wide site is coarser than a roof is high, and sun would come through. */
export const roomBall = (built: THREE.Box3, whole: ShadowBall): ShadowBall => {
  const ball = built.getBoundingSphere(new THREE.Sphere());
  const radius = Math.max(ball.radius, 0) + ROOM_SUN;
  return built.isEmpty() || radius >= whole.radius ? whole : { centre: ball.center, radius };
};

const UP = new THREE.Vector3(0, 0, 1);
const NORTH = new THREE.Vector3(0, 1, 0);

/** What a fit depends on, as text: the map needs drawing again only when it changes. */
export const fitKey = (f: SunFit): string => [f.at.x, f.at.y, f.at.z, f.radius, f.near, f.far, f.dir.x, f.dir.y, f.dir.z].map((v) => v.toPrecision(9)).join(',');

export interface SunFit {
  dir: THREE.Vector3;
  /** Centre of the map, on whole steps of its own texels. */
  at: THREE.Vector3;
  radius: number;
  /** Depths along the sun's direction from `at`, toward the sun positive, that hold everything that can cast. */
  near: number;
  far: number;
}

/**
 * Where the sun's map of `size` texels stands for a ball. It moves in steps of
 * whole texels, many at a time, so shadow edges stay put and a moving view
 * keeps its map for a while.
 */
export const fitSun = (dir: THREE.Vector3, ball: ShadowBall, size: number, casters: THREE.Box3): SunFit => {
  const right = new THREE.Vector3().crossVectors(Math.abs(dir.z) > 0.999 ? NORTH : UP, dir).normalize();
  const up = new THREE.Vector3().crossVectors(dir, right);
  const step = ((2 * ball.radius) / size) * Math.round(size / 24);
  const a = Math.round(ball.centre.dot(right) / step) * step;
  const b = Math.round(ball.centre.dot(up) / step) * step;
  // Every caster's depth, so nothing between the sun and the ball is missed.
  let lo = Infinity;
  let hi = -Infinity;
  const p = new THREE.Vector3();
  for (let i = 0; i < 8; i++) {
    p.set(i & 1 ? casters.max.x : casters.min.x, i & 2 ? casters.max.y : casters.min.y, i & 4 ? casters.max.z : casters.min.z);
    const d = p.dot(dir);
    lo = Math.min(lo, d);
    hi = Math.max(hi, d);
  }
  const c = (lo + hi) / 2;
  const at = new THREE.Vector3().addScaledVector(right, a).addScaledVector(up, b).addScaledVector(dir, c);
  const half = (hi - lo) / 2 + 1000;
  return { dir: dir.clone(), at, radius: ball.radius + step / 2, near: half, far: -half };
};

/** How a map's edges are read: all as narrow, or as wide as the sun makes them, from many look-ups or from few. */
export type EdgeRead = 'plain' | 'few' | 'many';

/** Put a light and its shadow camera on a fit. */
export const applySunFit = (light: THREE.DirectionalLight, fit: SunFit, edges: EdgeRead): void => {
  light.position.copy(fit.at).addScaledVector(fit.dir, fit.near);
  light.target.position.copy(fit.at);
  const cam = light.shadow.camera;
  cam.up.copy(Math.abs(fit.dir.z) > 0.999 ? NORTH : UP);
  cam.left = cam.bottom = -fit.radius;
  cam.right = cam.top = fit.radius;
  cam.near = 0;
  cam.far = fit.near - fit.far;
  cam.updateProjectionMatrix();
  const texel = (2 * fit.radius) / light.shadow.mapSize.x;
  light.shadow.normalBias = texel;
  light.shadow.bias = (-0.8 * texel) / cam.far;
  // three hands `radius` to the shader as it is: uv of half-shade per unit of depth, and its sign.
  light.shadow.radius = edges === 'plain' ? 0 : ((edges === 'few' ? -1 : 1) * SUN_HALF_WIDTH * cam.far) / (2 * fit.radius);
  light.updateMatrixWorld();
  light.target.updateMatrixWorld();
};

export const setShadowSize = (light: THREE.DirectionalLight, size: number): void => {
  if (light.shadow.mapSize.x === size) return;
  light.shadow.mapSize.set(size, size);
  light.shadow.map?.dispose();
  light.shadow.map = null;
};

const NOWHERE = new THREE.PerspectiveCamera(1, 1, 1, 2);
NOWHERE.position.set(0, 0, 1e9);
NOWHERE.updateMatrixWorld();

/** Draws the maps of `lights` ahead of the frame; `wait` keep theirs for it. The picture itself shows nothing and goes nowhere. */
export const drawShadowMaps = (gl: THREE.WebGLRenderer, scene: THREE.Scene, lights: readonly THREE.DirectionalLight[], wait: readonly THREE.DirectionalLight[]): void => {
  const was = wait.map((l) => l.shadow.needsUpdate);
  wait.forEach((l) => (l.shadow.needsUpdate = false));
  lights.forEach((l) => (l.shadow.needsUpdate = true));
  const before = gl.getRenderTarget();
  const speck = new THREE.WebGLRenderTarget(1, 1);
  try {
    gl.setRenderTarget(speck);
    gl.render(scene, NOWHERE);
  } finally {
    gl.setRenderTarget(before);
    speck.dispose();
    wait.forEach((l, i) => (l.shadow.needsUpdate = was[i]));
  }
};

// --- What casts ------------------------------------------------------------------

export interface CasterScan {
  /** Changes whenever something that casts appears, goes, moves or is redrawn. */
  key: string;
  /** Everything of the model. */
  all: THREE.Box3;
  /** What stands on the ground (no terrain, no plants), whether it casts or not. */
  solid: THREE.Box3;
  /** The part of that which casts: its bounds, its meshes and a key of its own. */
  built: THREE.Box3;
  casters: THREE.Mesh[];
  builtKey: string;
  /** Changes when anything in the model stands elsewhere or looks different in shape, whatever the sun and the eye do. */
  placeKey: string;
  /** The terrains that cast: what the buildings stand on. */
  ground: THREE.Mesh[];
  meshes: number;
}

const instanceBoxes = new WeakMap<THREE.InstancedMesh, { version: number; count: number; box: THREE.Box3 }>();

const localBox = (mesh: THREE.Mesh): THREE.Box3 | null => {
  const own = mesh.userData.shadowBox as THREE.Box3 | undefined;
  if (own) return own;
  const inst = mesh as THREE.InstancedMesh;
  if (inst.isInstancedMesh) {
    // One that has bounds keeps them itself, over the instances it shows. They are its owner's: read, never refilled.
    if (inst.boundingBox) return inst.boundingBox;
    const hit = instanceBoxes.get(inst);
    if (hit && hit.version === inst.instanceMatrix.version && hit.count === inst.count) return hit.box;
    inst.computeBoundingBox();
    const box = inst.boundingBox!;
    inst.boundingBox = null;
    instanceBoxes.set(inst, { version: inst.instanceMatrix.version, count: inst.count, box });
    return box;
  }
  const g = mesh.geometry;
  if (!g.boundingBox) g.computeBoundingBox();
  return g.boundingBox;
};

const version = (a: unknown): number => (a as { version?: number } | null | undefined)?.version ?? 0;

/**
 * Walks the visible meshes once: their bounds, and a key made of what a shadow
 * map depends on. Cheap enough for every drawn frame (bounds are cached on the
 * geometries). A mesh may carry in `userData`:
 *   notModel       left out (the sky);
 *   shadowVersion  a number to raise when its shader moves or swaps what it casts;
 *   placedVersion  the same for where it stands, when shadowVersion also follows the sun;
 *   shadowBox      its bounds, when the shader places the vertices;
 *   shadowLoose    true for plants and other things that do not size the near map.
 */
export const scanCasters = (scene: THREE.Object3D): CasterScan => {
  const all = new THREE.Box3();
  const solid = new THREE.Box3();
  const built = new THREE.Box3();
  const tmp = new THREE.Box3();
  const casters: THREE.Mesh[] = [];
  const ground: THREE.Mesh[] = [];
  let meshes = 0;
  // Two hashes over everything that casts, two over where it all stands, two over what is built.
  const h = [0, 0, 0, 0, 0, 0];
  let own = false;
  const mix = (v: number, placed = v): void => {
    for (let i = 0; i < (own ? 6 : 4); i += 2) {
      const a = Math.round(i === 2 ? placed : v) | 0;
      const b = Math.round((i === 2 ? placed : v) * 7) | 0;
      h[i] = (Math.imul(h[i], 31) + a) | 0;
      h[i + 1] = (Math.imul(h[i + 1], 1000003) ^ b) | 0;
    }
  };
  const walk = (o: THREE.Object3D): void => {
    if (!o.visible || o.userData.notModel) return;
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && !(mesh as { isLineSegments2?: boolean }).isLineSegments2) {
      const local = localBox(mesh);
      const land = mesh.userData.ssr === 'ground';
      // The ground counts in the key: the sky and the lamps reach it. It does not size what is built.
      own = !mesh.userData.shadowLoose;
      if (local && !local.isEmpty()) {
        tmp.copy(local).applyMatrix4(mesh.matrixWorld);
        all.union(tmp);
        if (own && !land) solid.union(tmp);
        if (own && !land && mesh.castShadow) {
          built.union(tmp);
          casters.push(mesh);
        }
        if (land && mesh.castShadow) ground.push(mesh);
      }
      if (mesh.castShadow) {
        meshes++;
        mix(mesh.id);
        mix(mesh.geometry.id);
        mix(version(mesh.geometry.index));
        mix(version(mesh.geometry.attributes.position));
        mix(version((mesh as THREE.InstancedMesh).instanceMatrix));
        mix((mesh as THREE.InstancedMesh).count ?? 0);
        mix(version(mesh.customDepthMaterial?.userData.batchPalette));
        const cast = Number(mesh.userData.shadowVersion ?? 0);
        mix(cast, Number(mesh.userData.placedVersion ?? cast));
        const e = mesh.matrixWorld.elements;
        for (const i of [0, 1, 4, 5, 10]) mix(e[i] * 1e4);
        for (const i of [12, 13, 14]) mix(e[i]);
      }
    }
    for (const c of o.children) walk(c);
  };
  walk(scene);
  return { key: `${meshes}:${h[0]}:${h[1]}`, all, solid, built, casters, ground, builtKey: `${casters.length + ground.length}:${h[4]}:${h[5]}`, placeKey: `${meshes}:${h[2]}:${h[3]}`, meshes };
};
