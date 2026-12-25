/**
 * The coarse grid of light round the lamps (`lampLight.ts`): how fine it is,
 * what stands between its points, and how one light is added to it. No React.
 *
 * A grid lies in its block of the texture as three runs of layers:
 *   the light that meets at a point: rgb, and how much of it comes from above;
 *   how much of it comes from each of the four sides: x up, x down, y up, y down;
 *   the walls round the point, so that a frame never blends light through one, and how much comes from below.
 * Each side has its own, so light from behind a face takes nothing off what lights it.
 */
import * as THREE from 'three';
import { CASTER_LAYER, type CasterDepth } from './casterDepth';
import { LAMP_REACH, OCTA } from './lampShader';

/** Side of the folded picture round a light that the grid is lit from. */
export const ROUND = 128;

/** The finest grid that fits: even steps, three times its layers in the texture (pure). */
export const fitLampGrid = (box: THREE.Box3, [width, height]: [number, number]): [number, number, number] => {
  const size = box.getSize(new THREE.Vector3());
  const counts = (step: number): [number, number, number] => [Math.ceil(size.x / step), Math.ceil(size.y / step), Math.max(2, Math.ceil(size.z / (0.75 * step)))];
  let step = 120;
  for (; ; step *= 1.04) {
    const [x, y, z] = counts(step);
    if (x <= width && Math.ceil((3 * z) / Math.floor(width / x)) * y <= height) break;
  }
  return counts(step);
};

/** Pieces a cut has across one step of the grid: no wider than half of a light wall, and even. */
export const cutPieces = (step: number): number => Math.min(8, Math.max(2, 2 * Math.ceil(step / 120)));

/** The grid's points in a layer, from the pixel that holds one. */
const CELL = /* glsl */ `
uniform vec3 uCount;
uniform float uAcross;
// The point in x and y, and its layer over all runs; z < 0 past the last one.
ivec3 cellAt( ivec2 px, int runs ) {
	ivec2 n = ivec2( uCount.xy + 0.5 );
	ivec2 cell = px / n;
	int across = int( uAcross + 0.5 );
	int k = cell.y * across + cell.x;
	return ivec3( px - cell * n, px.y < 0 || cell.x >= across || k >= runs * int( uCount.z + 0.5 ) ? - 1 : k );
}
ivec2 texelOf( ivec3 c ) {
	int across = int( uAcross + 0.5 );
	return ivec2( c.z % across, c.z / across ) * ivec2( uCount.xy + 0.5 ) + c.xy;
}
`;

/**
 * One layer of walls: how far from each point the first solid thing is at most,
 * down and up each axis, in fifteenths of a step (15: none before the next
 * point). Of a point inside one (less than 0), how far it is out of it at least.
 * The four pictures are the model cut level through the points: down and up,
 * each to the faces that look at the point and to those that look away. A point
 * that sees the back of a face first both ways is inside something, also where
 * that face lies on another one, as a wall does on its floor. One way is not
 * enough: the thin sheet of a chair has no inside, and shows its back to one side.
 */
const wallsFragment = /* glsl */ `
precision highp float;
#include <packing>
uniform highp sampler2D uFront;
uniform highp sampler2D uBack;
uniform highp sampler2D uFrontUp;
uniform highp sampler2D uBackUp;
uniform vec2 uAt;
uniform int uPieces;
uniform ivec2 uPixels;
// The depth of the pictures as steps between layers.
uniform float uDeep;
float far( sampler2D cut, ivec2 t ) { return unpackRGBAToDepth( texelFetch( cut, t, 0 ) ); }
// The pictures up lie the other way round in y.
ivec2 over( ivec2 t ) { return ivec2( t.x, uPixels.y - 1 - t.y ); }
bool solid( ivec2 t ) {
	t = clamp( t, ivec2( 0 ), uPixels - 1 );
	float back = far( uBack, t );
	if ( back > 0.9999 || back > far( uFront, t ) + 0.0003 ) return false;
	back = far( uBackUp, over( t ) );
	return back < 0.9999 && back < far( uFrontUp, over( t ) ) + 0.0003;
}
// How far it stays as it is here, going one way.
float same( ivec2 from, ivec2 way, bool inside ) {
	for ( int i = 0; i < uPieces; i ++ ) {
		if ( solid( from + way * i ) != inside ) return max( 0.0, ( float( i ) + ( inside ? - 0.5 : 0.5 ) ) / float( uPieces ) );
	}
	return 1.0;
}
// The point lies where four pixels meet: the row beside its own counts too, unless it starts in something else.
float way( ivec2 mid, ivec2 side, ivec2 go, bool inside ) {
	ivec2 from = go.x + go.y < 0 ? mid + go : mid;
	float own = same( from, go, inside );
	return solid( mid - side ) == inside ? min( own, same( from - side, go, inside ) ) : own;
}
vec3 fifteenths( vec3 v, bool inside ) {
	if ( inside ) return floor( min( v, 1.0 ) * 15.0 );
	return mix( vec3( 15.0 ), clamp( ceil( v * 15.0 ), 1.0, 14.0 ), step( v, vec3( 0.999 ) ) );
}
void main() {
	ivec2 mid = ivec2( gl_FragCoord.xy - uAt ) * uPieces + uPieces / 2;
	bool inside = solid( mid );
	const ivec2 X = ivec2( 1, 0 );
	const ivec2 Y = ivec2( 0, 1 );
	vec3 low = vec3( way( mid, Y, - X, inside ), way( mid, X, - Y, inside ), 0.0 );
	vec3 high = vec3( way( mid, Y, X, inside ), way( mid, X, Y, inside ), 0.0 );
	low.z = min( 1.0, ( inside ? far( uBack, mid ) : far( uFront, mid ) ) * uDeep );
	high.z = min( 1.0, ( inside ? far( uBackUp, over( mid ) ) : far( uFrontUp, over( mid ) ) ) * uDeep );
	vec3 packed = fifteenths( low, inside ) + 16.0 * fifteenths( high, inside );
	gl_FragColor = vec4( inside ? - 1.0 - packed : packed, 0.0 );
}`;

/** One light added to the points of the grid that see it. */
const gatherFragment = /* glsl */ `
precision highp float;
uniform highp sampler2D uRound;
uniform highp sampler2D uWalls;
uniform vec3 uSize;
uniform float uRow;
uniform vec4 uPlace;
uniform vec4 uTint;
uniform vec4 uAim;
${CELL}
${OCTA}
${LAMP_REACH}
float seen( ivec2 at, float r ) { return step( r, texelFetch( uRound, at, 0 ).x ); }
void main() {
	gl_FragColor = vec4( 0.0 );
	ivec3 c = cellAt( ivec2( gl_FragCoord.xy ) - ivec2( 0, int( uRow ) ), 3 );
	if ( c.z < 0 ) return;
	int layers = int( uCount.z + 0.5 );
	int part = c.z / layers;
	c.z -= part * layers;
	vec3 grain = uSize / uCount;
	vec3 v = uPlace.xyz - ( vec3( c ) + 0.5 ) * grain;
	vec4 reach;
	if ( uTint.w > 2.5 ) {
		// A patch: its light leaves it on one side, most of it straight ahead.
		float r2 = dot( v, v );
		vec3 l = v / sqrt( max( r2, 1e-6 ) );
		reach = vec4( l, max( 0.0, - dot( l, uAim.xyz ) ) / ( r2 + uAim.w ) );
	} else {
		reach = lampReach( v, uPlace.w, uTint.w, uAim );
		// Closer to it than the grid is fine, a lamp is as large as a step.
		float r2 = dot( v, v );
		reach.w *= ( r2 + 1e-4 ) / ( r2 + 0.25 * grain.x * grain.y );
	}
	if ( reach.w <= 0.0 ) return;
	float r = length( v );
	// A point a little way inside a face counts as on it, but not one that has a wall between itself and the light.
	vec3 walls = texelFetch( uWalls, texelOf( c ), 0 ).xyz;
	if ( walls.x < 0.0 ) walls = - 1.0 - walls;
	vec3 past = floor( walls / 16.0 + 0.01 );
	vec3 far = mix( walls - 16.0 * past, past, step( vec3( 0.0 ), v ) ) / 15.0;
	bvec3 near = lessThan( far, vec3( 0.99 ) );
	bvec3 beyond = greaterThan( abs( v ), ( far + 0.1 ) * grain );
	bool shut = near.x && beyond.x || near.y && beyond.y || near.z && beyond.z;
	float z = shut ? r * 0.985 - 0.02 : r * 0.98 - 0.6 * max( grain.x, grain.z );
	vec2 t = ( lampFold( - v ) * 0.5 + 0.5 ) * ${(ROUND - 2).toFixed(1)} + 0.5;
	vec2 f = fract( t );
	ivec2 a = ivec2( floor( t ) );
	float lit = mix( mix( seen( a, z ), seen( a + ivec2( 1, 0 ), z ), f.x ), mix( seen( a + ivec2( 0, 1 ), z ), seen( a + ivec2( 1, 1 ), z ), f.x ), f.y );
	vec3 light = uTint.rgb * ( reach.w * lit );
	float all = light.r + light.g + light.b;
	vec3 from = max( reach.xyz, 0.0 ) * all;
	vec3 back = max( - reach.xyz, 0.0 ) * all;
	gl_FragColor = part == 0 ? vec4( light, from.z ) : part == 1 ? vec4( from.x, back.x, from.y, back.y ) : vec4( 0.0, 0.0, 0.0, back.z );
}`;

const VERTEX = 'void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }';
const FLAT = { depthTest: false, depthWrite: false, toneMapped: false, vertexShader: VERTEX };

/** The grid of one space being lit: its size and corner in metres, its counts and layers side by side. */
export interface LampGrid {
  low: THREE.Vector3;
  size: THREE.Vector3;
  n: [number, number, number];
  across: number;
  row: number;
}

export interface GridLight {
  /** In the space, m. */
  at: THREE.Vector3;
  range: number;
  light: readonly [number, number, number];
  kind: number;
  aim: THREE.Vector3;
  cut: number;
}

type Paint = (material: THREE.Material, target: THREE.WebGLRenderTarget, x: number, y: number, w: number, h: number) => void;

/** The grid's two passes; `paint` fills a part of a target with one. */
export const createLampGrid = (gl: THREE.WebGLRenderer, paint: Paint) => {
  const walls = new THREE.ShaderMaterial({
    ...FLAT,
    fragmentShader: wallsFragment,
    uniforms: {
      uFront: { value: null },
      uBack: { value: null },
      uFrontUp: { value: null },
      uBackUp: { value: null },
      uAt: { value: new THREE.Vector2() },
      uPieces: { value: 2 },
      uPixels: { value: new THREE.Vector2() },
      uDeep: { value: 1 },
    },
  });
  const gather = new THREE.ShaderMaterial({
    ...FLAT,
    fragmentShader: gatherFragment,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    uniforms: {
      uRound: { value: null },
      uWalls: { value: null },
      uSize: { value: new THREE.Vector3() },
      uCount: { value: new THREE.Vector3() },
      uAcross: { value: 1 },
      uRow: { value: 0 },
      uPlace: { value: new THREE.Vector4() },
      uTint: { value: new THREE.Vector4() },
      uAim: { value: new THREE.Vector4() },
    },
  });
  const cam = new THREE.OrthographicCamera();
  cam.matrixAutoUpdate = false;
  cam.layers.set(CASTER_LAYER);
  const nearest = { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter } as const;

  return {
    /** Cuts the model at every layer of `box` (mm) and draws the walls: into a picture of their own, which the caller lets go, and into the third run of the grid in `atlas`. */
    cut(grid: LampGrid, box: THREE.Box3, casters: readonly THREE.Mesh[], depth: CasterDepth, atlas: THREE.WebGLRenderTarget): THREE.WebGLRenderTarget {
      const [nx, ny, nz] = grid.n;
      const size = box.getSize(new THREE.Vector3());
      const pieces = cutPieces(Math.max(size.x / nx, size.y / ny));
      const px = [nx * pieces, ny * pieces] as const;
      const cuts = [0, 1, 2, 3].map(() => new THREE.WebGLRenderTarget(px[0], px[1], nearest));
      const own = new THREE.WebGLRenderTarget(grid.across * nx, Math.ceil(nz / grid.across) * ny, { ...nearest, type: THREE.HalfFloatType, depthBuffer: false });
      // Deep enough to see the foot of a wall from inside it.
      const deep = size.z + 6000;
      Object.assign(cam, { left: -size.x / 2, right: size.x / 2, bottom: -size.y / 2, top: size.y / 2, near: 0, far: deep });
      cam.updateProjectionMatrix();
      // Off by part of a pixel: a face seen along itself just at the middle of a pixel comes and goes.
      const middle = box.getCenter(new THREE.Vector3()).add(new THREE.Vector3((0.23 * size.x) / px[0], (0.31 * size.y) / px[1], 0));
      const x = new THREE.Vector3(1, 0, 0);
      const look = (stage: THREE.Scene, target: THREE.WebGLRenderTarget, z: number, way: 1 | -1): void => {
        const back = new THREE.Vector3(0, 0, -way);
        cam.matrix.makeBasis(x, new THREE.Vector3().crossVectors(back, x), back).setPosition(middle.x, middle.y, z);
        cam.matrixWorld.copy(cam.matrix);
        cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
        gl.setRenderTarget(target);
        gl.render(stage, cam);
      };
      const u = walls.uniforms;
      [u.uFront.value, u.uBack.value, u.uFrontUp.value, u.uBackUp.value] = cuts.map((t) => t.texture);
      u.uPieces.value = pieces;
      (u.uPixels.value as THREE.Vector2).set(px[0], px[1]);
      u.uDeep.value = deep / (size.z / nz);
      for (let k = 0; k < nz; k++) {
        const z = box.min.z + ((k + 0.5) * size.z) / nz;
        gl.setClearColor(0xffffff, 1);
        gl.autoClear = true;
        [THREE.FrontSide, THREE.BackSide].forEach((side, i) =>
          depth.borrow(
            casters,
            (stage) => {
              look(stage, cuts[i], z, -1);
              look(stage, cuts[2 + i], z, 1);
            },
            side,
          ),
        );
        gl.autoClear = false;
        for (const [target, layer, row] of [
          [own, k, 0],
          [atlas, k + 2 * nz, grid.row],
        ] as const) {
          const at = [(layer % grid.across) * nx, row + Math.floor(layer / grid.across) * ny] as const;
          (u.uAt.value as THREE.Vector2).set(at[0], at[1]);
          paint(walls, target, at[0], at[1], nx, ny);
        }
      }
      u.uFront.value = u.uBack.value = u.uFrontUp.value = u.uBackUp.value = null;
      cuts.forEach((t) => t.dispose());
      return own;
    },
    /** Adds a light whose surroundings are folded in `round` to the first two runs of the grid. */
    add(grid: LampGrid, l: GridLight, round: THREE.Texture, own: THREE.Texture, atlas: THREE.WebGLRenderTarget): void {
      const g = gather.uniforms;
      (g.uSize.value as THREE.Vector3).copy(grid.size);
      (g.uCount.value as THREE.Vector3).set(...grid.n);
      g.uAcross.value = grid.across;
      g.uRow.value = grid.row;
      (g.uPlace.value as THREE.Vector4).set(l.at.x, l.at.y, l.at.z, l.range);
      (g.uTint.value as THREE.Vector4).set(l.light[0], l.light[1], l.light[2], l.kind);
      (g.uAim.value as THREE.Vector4).set(l.aim.x, l.aim.y, l.aim.z, l.cut);
      g.uRound.value = round;
      g.uWalls.value = own;
      gl.autoClear = false;
      paint(gather, atlas, 0, grid.row, grid.across * grid.n[0], Math.ceil((3 * grid.n[2]) / grid.across) * grid.n[1]);
      gl.autoClear = true;
      g.uRound.value = g.uWalls.value = null;
    },
    dispose(): void {
      walls.dispose();
      gather.dispose();
    },
  };
};
