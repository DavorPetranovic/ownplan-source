/**
 * How much of the sky each place in the model sees, so rooms, soffits and the
 * ground under a building are darker than the open lawn. No React.
 *
 * When something that casts shadows changes, the model is drawn as depth from
 * a few dozen directions over the sky, and a coarse grid of points round the
 * buildings is tested against all of them in one pass. A point keeps the share
 * of the sky it sees and the direction that share comes from, so a wall that
 * faces a window is lighter than one that does not. A drawn frame reads the
 * grid twice per pixel: no noise, nothing that settles.
 *
 * The grid reaches the shaders as the shadow map of a third black directional
 * light (`SunShadow3D.tsx`), so every lit material that includes three's
 * chunks answers to it without uniforms of its own. Only the light of the
 * surroundings (environment map, hemisphere, ambient) is scaled; the sun and
 * lamps have their own shadows.
 */
import * as THREE from 'three';
import type { Quality3D } from '@state/realLight';
import { ROOM_LIGHTS, ROOM_PARS } from './roomShader';
import { CASTER_LAYER, createCasterDepth, keepRenderer } from './casterDepth';

/**
 * By quality: views over the sky, the side of the picture each is drawn into, and the part of the texture that
 * holds the grid (the number of points follows from it). `roomLight.ts` keeps more on the same points below it.
 */
const COST: Record<Quality3D, { views: number; tile: number; grid: [number, number] }> = {
  high: { views: 64, tile: 512, grid: [2048, 512] },
  laptop: { views: 32, tile: 256, grid: [1024, 256] },
};
/** Views side by side in the depth picture. */
const TILES = 8;

/**
 * Unit vectors toward the sky, each for the same solid angle, in pairs turned
 * half round, so the open sky adds up to exactly straight up (pure).
 */
export const skyDirections = (n: number): THREE.Vector3[] => {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < n / 2; i++) {
    const z = (i + 0.5) / (n / 2);
    const r = Math.sqrt(1 - z * z);
    const a = i * 2.39996323;
    for (const s of [1, -1]) out.push(new THREE.Vector3(s * r * Math.cos(a), s * r * Math.sin(a), z));
  }
  return out;
};

export interface SkyGrid {
  /** The space the grid fills, mm. */
  box: THREE.Box3;
  /** Points along x, y and z. */
  n: [number, number, number];
  /** Size of the texture that holds it, its z layers side by side. */
  width: number;
  height: number;
}

/** The finest grid round `built` that fits the texture; its points lie a little closer upward than across (pure). */
export const fitSkyGrid = (built: THREE.Box3, [width, height]: [number, number]): SkyGrid => {
  const size = built.getSize(new THREE.Vector3());
  const side = Math.min(8000, Math.max(2500, 0.12 * Math.max(size.x, size.y)));
  const box = new THREE.Box3(
    new THREE.Vector3(built.min.x - side, built.min.y - side, built.min.z - 300),
    new THREE.Vector3(built.max.x + side, built.max.y + side, built.max.z + 1500),
  );
  box.getSize(size);
  const counts = (step: number): [number, number, number] => [Math.ceil(size.x / step), Math.ceil(size.y / step), Math.max(2, Math.ceil(size.z / (0.75 * step)))];
  let step = 100;
  for (; ; step *= 1.04) {
    const [x, y, z] = counts(step);
    if (x <= width && Math.ceil(z / Math.floor(width / x)) * y <= height) break;
  }
  return { box, n: counts(step), width, height };
};

// --- The sky as light and as a reflection --------------------------------------------

/** What is left of the sky's colour in the light on matte faces: a camera balanced for daylight, and light that has gone from wall to wall. */
export const SHADE_COLOUR = 0.3;

const FILL_MARK = '/* sky fill */';

/**
 * three's environment functions with the strength of the surroundings above 1
 * kept to the light on matte faces (pure). A mirror, a clear coat or a pane
 * shows the sky as bright as it stands there.
 */
export const patchEnvironment = (chunk: string): string => {
  const light = 'return PI * envMapColor.rgb * envMapIntensity;';
  const mirror = 'return envMapColor.rgb * envMapIntensity;';
  if (chunk.split(light).length !== 2 || chunk.split(mirror).length !== 2) throw new Error('sky fill patch: anchor not found');
  return chunk
    .replace(
      light,
      `${FILL_MARK}
			vec3 envLight = PI * envMapColor.rgb * envMapIntensity;
			return envMapIntensity > 1.0 ? mix( vec3( dot( envLight, vec3( 0.2126, 0.7152, 0.0722 ) ) ), envLight, ${SHADE_COLOUR.toFixed(2)} ) : envLight;`,
    )
    .replace(mirror, 'return envMapColor.rgb * min( envMapIntensity, 1.0 );');
};

/** Adds it to three's chunks, once. Surroundings no stronger than 1 (the studio, a plain scene) light as they always did. */
export const installSkyFill = (): void => {
  const chunk = THREE.ShaderChunk as unknown as Record<string, string>;
  if (!chunk.envmap_physical_pars_fragment.includes(FILL_MARK)) chunk.envmap_physical_pars_fragment = patchEnvironment(chunk.envmap_physical_pars_fragment);
};

// --- In the light shader -----------------------------------------------------------

/** What is left of the surroundings' light where no sky is seen: light that came in over floors and walls. */
const LEAST = 0.5;

/** Uniform slots of the third light, as three names them: mapSize = the texture, intensity, bias and radius = the counts. */
export const SKY_OPEN_PARS = /* glsl */ `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 2
	#define SKY_OPEN

	// A point just off the surface in the grid: its place in the two layers of points round it, in texels, how far
	// it lies from the first to the second, and how near the end of the grid (1 from there on).
	struct SkyCell { vec2 a; vec2 b; float f; float edge; };
	SkyCell skyCell( vec3 worldNormal ) {
		SkyCell c = SkyCell( vec2( 0.0 ), vec2( 0.0 ), 0.0, 1.0 );
		vec3 n = vec3( directionalLightShadows[ 2 ].shadowIntensity, directionalLightShadows[ 2 ].shadowBias, directionalLightShadows[ 2 ].shadowRadius );
		if ( n.z < 1.0 ) return c;
		vec3 q = vDirectionalShadowCoord[ 2 ].xyz;
		float edge = 2.0 * max( max( abs( q.x - 0.5 ), abs( q.y - 0.5 ) ), q.z - 0.5 );
		if ( edge > 1.0 ) return c;
		vec2 size = directionalLightShadows[ 2 ].shadowMapSize;
		vec3 g = clamp( q * n + worldNormal, vec3( 0.5 ), n - 0.5 );
		float z = g.z - 0.5;
		float k = floor( z );
		// Some cards divide a little short, so a whole quotient needs room before it is cut.
		float across = floor( size.x / n.x + 1e-4 );
		float m = min( k + 1.0, n.z - 1.0 );
		vec2 a = vec2( 0.0, floor( ( k + 0.5 ) / across ) );
		vec2 b = vec2( 0.0, floor( ( m + 0.5 ) / across ) );
		a.x = k - a.y * across;
		b.x = m - b.y * across;
		return SkyCell( a * n.xy + g.xy, b * n.xy + g.xy, z - k, smoothstep( 0.85, 1.0, edge ) );
	}

	// What is kept for that point, so many rows further down.
	vec4 skyRead( SkyCell c, float row ) {
		vec2 size = directionalLightShadows[ 2 ].shadowMapSize;
		return mix( textureLod( directionalShadowMap[ 2 ], ( c.a + vec2( 0.0, row ) ) / size, 0.0 ), textureLod( directionalShadowMap[ 2 ], ( c.b + vec2( 0.0, row ) ) / size, 0.0 ), c.f );
	}

	// Where the open sky is seen from there: xyz its direction times its share, w its share.
	vec4 skyOpen( SkyCell c ) {
		vec4 open = vec4( 0.0, 0.0, 0.5, 1.0 );
		return c.edge >= 1.0 ? open : mix( skyRead( c, 0.0 ), open, c.edge );
	}

	// Light on a surface facing d, as a share of what it gets in the open: the sky it sees,
	// and below it the ground, which is itself as bright as the sky seen round here.
	float skyShare( vec4 s, vec3 d ) {
		return clamp( 0.5 * s.w + dot( s.xyz, d ) + 0.5 * ( 1.0 - d.z ) * s.w, 0.0, 1.0 );
	}

	// Light that has gone over floors and walls has lost the blue of the sky and the green of the lawn.
	vec3 skyShade( vec3 light, float share ) {
		return mix( vec3( dot( light, vec3( 0.2126, 0.7152, 0.0722 ) ) ), light, 0.15 + 0.85 * share ) * mix( ${LEAST.toFixed(2)}, 1.0, share );
	}

#endif
`;

const MARK = '/* open sky */';

/** three's `lights_fragment_maps` with the surroundings' light scaled by the sky a place sees (pure). */
export const patchLightsMaps = (chunk: string): string => {
  if (!/\biblIrradiance \+=/.test(chunk) || !/\bradiance \+=/.test(chunk)) throw new Error('open sky patch: the surroundings are not read here');
  return `${chunk}
${MARK}
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 2 && defined( RE_IndirectDiffuse )
	{
		vec3 skyNormal = inverseTransformDirection( geometryNormal, viewMatrix );
		SkyCell skyHere = skyCell( skyNormal );
		vec4 skySeen = skyOpen( skyHere );
		float skyPart = skyShare( skySeen, skyNormal );
		irradiance = skyShade( irradiance, skyPart );
		#if defined( RE_IndirectSpecular )
			vec3 skyBack = inverseTransformDirection( reflect( - geometryViewDir, geometryNormal ), viewMatrix );
			float skyMirror = 0.5 + 0.5 * skyShare( skySeen, skyBack );
			radiance *= skyMirror;
			clearcoatRadiance *= skyMirror;
		#endif
		vec3 skyOwn = skyShade( iblIrradiance, skyPart );
		${ROOM_LIGHTS}
		iblIrradiance = skyOwn;
	}
#endif
`;
};

/** Adds it to three's chunks, once. Scenes with fewer than three shadow maps read the code they always did. */
export const installSkyOpen = (): void => {
  const chunk = THREE.ShaderChunk as unknown as Record<string, string>;
  if (chunk.lights_fragment_maps.includes(MARK)) return;
  chunk.lights_fragment_maps = patchLightsMaps(chunk.lights_fragment_maps);
  chunk.shadowmap_pars_fragment += SKY_OPEN_PARS + ROOM_PARS;
};

// --- Drawing the grid --------------------------------------------------------------

const gatherFragment = (views: number): string => /* glsl */ `
precision highp float;
#include <packing>
uniform highp sampler2D uDepth;
uniform vec3 uLow;
uniform vec3 uStep;
uniform vec3 uCount;
uniform float uAcross;
uniform float uTile;
uniform vec3 uDir[ ${views} ];
uniform vec3 uRight[ ${views} ];
uniform vec3 uUp[ ${views} ];
// Half width, half height, half depth of each view, and the depth a point stands clear of its own surface.
uniform vec4 uHalf[ ${views} ];
float seen( ivec2 at, float z ) { return step( z, unpackRGBAToDepth( texelFetch( uDepth, at, 0 ) ) ); }
void main() {
	ivec2 px = ivec2( gl_FragCoord.xy );
	ivec2 n = ivec2( uCount.xy + 0.5 );
	ivec2 cell = px / n;
	int across = int( uAcross + 0.5 );
	int k = cell.y * across + cell.x;
	gl_FragColor = vec4( 0.0, 0.0, 0.5, 1.0 );
	if ( cell.x >= across || k >= int( uCount.z + 0.5 ) ) return;
	// From the middle of the box.
	vec3 p = uLow + ( vec3( px - cell * n, k ) + 0.5 ) * uStep;
	vec4 sum = vec4( 0.0 );
	for ( int i = 0; i < ${views}; i ++ ) {
		vec4 h = uHalf[ i ];
		vec2 uv = 0.5 + 0.5 * vec2( dot( p, uRight[ i ] ), dot( p, uUp[ i ] ) ) / h.xy;
		float z = 0.5 - 0.5 * ( dot( p, uDir[ i ] ) + h.w ) / h.z;
		vec2 t = clamp( uv * uTile - 0.5, vec2( 0.0 ), vec2( uTile - 1.001 ) );
		vec2 f = fract( t );
		ivec2 a = ivec2( t ) + ivec2( i % ${TILES}, i / ${TILES} ) * int( uTile );
		float lit = mix( mix( seen( a, z ), seen( a + ivec2( 1, 0 ), z ), f.x ), mix( seen( a + ivec2( 0, 1 ), z ), seen( a + ivec2( 1, 1 ), z ), f.x ), f.y );
		sum += lit * vec4( uDir[ i ], 1.0 );
	}
	gl_FragColor = sum / ${views.toFixed(1)};
}`;

const CAMERA_UP = new THREE.Vector3(0, 0, 1);

export interface SkyOpen {
  /** The texture a frame reads, `roomRows` longer than the grid; the rows of the grid, and its fit once drawn. */
  readonly atlas: THREE.WebGLRenderTarget;
  readonly rows: number;
  readonly grid: SkyGrid | null;
  /** Draw the grid anew from what casts (meshes with their world matrices up to date), and hand it to the light. */
  update(light: THREE.DirectionalLight, casters: readonly THREE.Mesh[], built: THREE.Box3): void;
  dispose(): void;
}

export const createSkyOpen = (gl: THREE.WebGLRenderer, quality: Quality3D, roomRows: (grid: [number, number]) => number = () => 0): SkyOpen => {
  const {
    views,
    tile,
    grid: [width, height],
  } = COST[quality];
  const dirs = skyDirections(views);
  const rights = dirs.map((d) => new THREE.Vector3().crossVectors(CAMERA_UP, d).normalize());
  const ups = dirs.map((d, i) => new THREE.Vector3().crossVectors(d, rights[i]));
  const halves = dirs.map(() => new THREE.Vector4());
  const gather = new THREE.ShaderMaterial({
    uniforms: {
      uDepth: { value: null },
      uLow: { value: new THREE.Vector3() },
      uStep: { value: new THREE.Vector3() },
      uCount: { value: new THREE.Vector3() },
      uAcross: { value: 1 },
      uTile: { value: tile },
      uDir: { value: dirs },
      uRight: { value: rights },
      uUp: { value: ups },
      uHalf: { value: halves },
    },
    vertexShader: 'void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
    fragmentShader: gatherFragment(views),
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), gather);
  quad.frustumCulled = false;
  const flat = new THREE.Scene().add(quad);
  const flatCamera = new THREE.Camera();
  const depthOf = createCasterDepth();
  const cam = new THREE.OrthographicCamera();
  cam.matrixAutoUpdate = false;
  cam.layers.set(CASTER_LAYER);
  const rows = height + roomRows([width, height]);
  const atlas = new THREE.WebGLRenderTarget(width, rows, { type: THREE.HalfFloatType, depthBuffer: false });
  atlas.viewport.set(0, 0, width, height);
  atlas.scissor.copy(atlas.viewport);
  let fit: SkyGrid | null = null;

  const drawDepth = (casters: readonly THREE.Mesh[], target: THREE.WebGLRenderTarget, middle: THREE.Vector3): void => {
    target.scissorTest = true;
    depthOf.borrow(casters, (stage) =>
      dirs.forEach((d, i) => {
        const h = halves[i];
        cam.left = -h.x;
        cam.right = h.x;
        cam.bottom = -h.y;
        cam.top = h.y;
        cam.near = 0;
        cam.far = 2 * h.z;
        cam.updateProjectionMatrix();
        cam.matrix.makeBasis(rights[i], ups[i], d).setPosition(d.x * h.z + middle.x, d.y * h.z + middle.y, d.z * h.z + middle.z);
        cam.matrixWorld.copy(cam.matrix);
        cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
        target.viewport.set((i % TILES) * tile, Math.floor(i / TILES) * tile, tile, tile);
        target.scissor.copy(target.viewport);
        gl.setRenderTarget(target);
        gl.render(stage, cam);
      }),
    );
  };

  return {
    atlas,
    rows: height,
    get grid() {
      return fit;
    },
    update(light, casters, built) {
      const { shadow } = light;
      shadow.autoUpdate = false;
      shadow.needsUpdate = false;
      shadow.normalBias = 0;
      shadow.map = atlas;
      shadow.mapSize.set(width, rows);
      if (!casters.length || built.isEmpty()) {
        fit = null;
        shadow.radius = 0;
        return;
      }
      const g = fitSkyGrid(built, [width, height]);
      fit = g;
      const size = g.box.getSize(new THREE.Vector3());
      const middle = g.box.getCenter(new THREE.Vector3());
      const u = gather.uniforms;
      (u.uCount.value as THREE.Vector3).set(...g.n);
      const step = (u.uStep.value as THREE.Vector3).copy(size).divide(u.uCount.value as THREE.Vector3);
      (u.uLow.value as THREE.Vector3).copy(size).multiplyScalar(-0.5);
      u.uAcross.value = Math.floor(width / g.n[0]);
      const along = (d: THREE.Vector3): number => 0.5 * (Math.abs(d.x) * size.x + Math.abs(d.y) * size.y + Math.abs(d.z) * size.z);
      dirs.forEach((d, i) => {
        const h = halves[i].set(along(rights[i]), along(ups[i]), along(d), 0);
        // A floor seen at a low angle deepens fast from texel to texel: a point just over it has to clear that.
        h.w = 0.5 * Math.max(step.x, step.y, step.z) + (h.y / tile) * (Math.hypot(d.x, d.y) / d.z);
      });

      const depth = new THREE.WebGLRenderTarget(tile * TILES, (tile * views) / TILES, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      keepRenderer(gl, () => {
        gl.setClearColor(0xffffff, 1);
        gl.autoClear = true;
        drawDepth(casters, depth, middle);
        u.uDepth.value = depth.texture;
        // Only its own rows: what lies below stays.
        atlas.viewport.set(0, 0, width, height);
        atlas.scissor.copy(atlas.viewport);
        atlas.scissorTest = true;
        gl.setRenderTarget(atlas);
        gl.render(flat, flatCamera);
      });
      u.uDepth.value = null;
      depth.dispose();
      // World to the box's own 0 to 1, where a frame looks up.
      shadow.matrix.makeScale(1 / size.x, 1 / size.y, 1 / size.z).setPosition(-g.box.min.x / size.x, -g.box.min.y / size.y, -g.box.min.z / size.z);
      [shadow.intensity, shadow.bias, shadow.radius] = g.n;
    },
    dispose() {
      atlas.dispose();
      gather.dispose();
      depthOf.dispose();
      quad.geometry.dispose();
    },
  };
};
