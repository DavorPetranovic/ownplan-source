/**
 * The GLSL of `roomLight.ts`: how pictures of the surroundings become light on
 * the grid. Each pass fills its part of a texture in one draw. No React.
 *
 * Distances in these textures are metres; world positions come in metres too.
 */
import { LAMP_SLOTS, LAMP_HEAD, LAMP_PARS, LAMP_TEXELS } from './lampShader';
import { ROOM_FAR, ROOM_FOLD, ROOM_GUARD, ROOM_PARS } from './roomShader';
import { SHADE_COLOUR, SKY_OPEN_PARS } from './skyOpen';
import { SUN_PARS } from './sunShadow';

export const FLAT_VERTEX = 'void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }';

const FAR = ROOM_FAR.toFixed(1);
/** What is left of a face's colour in the light it gives on (as `landBounce`, daySky.ts). */
const BOUNCE_COLOUR = 0.5;

/**
 * Six views of one place folded into one square. `uFacing` 0: the colour of
 * what stands there and how far off it is; 1: the way it faces.
 */
export const foldFragment = /* glsl */ `
precision highp float;
uniform highp sampler2D uColour;
uniform highp sampler2D uDepth;
uniform vec2 uAt;
uniform float uSide;
uniform int uPixels;
uniform vec2 uRange;
uniform vec3 uDir[ 6 ];
uniform vec3 uRight[ 6 ];
uniform vec3 uUp[ 6 ];
uniform int uFacing;
${ROOM_FOLD}
float alongAt( ivec2 t, int face ) {
	float z = texelFetch( uDepth, clamp( t, ivec2( 0 ), ivec2( uPixels - 1 ) ) + ivec2( face % 3, face / 3 ) * uPixels, 0 ).r;
	return z >= 0.9999999 ? ${FAR} : uRange.x * uRange.y / ( uRange.y - z * ( uRange.y - uRange.x ) );
}
vec3 placeAt( ivec2 t, int face ) {
	vec2 q = 2.0 * ( vec2( t ) + 0.5 ) / float( uPixels ) - 1.0;
	return ( uDir[ face ] + uRight[ face ] * q.x + uUp[ face ] * q.y ) * alongAt( t, face );
}
// Towards the neighbour that lies on the same face: across an edge the other one is far off.
vec3 across( vec3 here, vec3 a, vec3 b ) {
	vec3 u = a - here;
	vec3 v = here - b;
	return dot( u, u ) < dot( v, v ) ? u : v;
}
void main() {
	vec3 d = roomUnfold( 2.0 * ( gl_FragCoord.xy - uAt ) / uSide - 1.0 );
	vec3 a = abs( d );
	int face = a.x >= a.y && a.x >= a.z ? ( d.x > 0.0 ? 0 : 1 ) : a.y >= a.z ? ( d.y > 0.0 ? 2 : 3 ) : ( d.z > 0.0 ? 4 : 5 );
	float ahead = dot( d, uDir[ face ] );
	vec2 q = 0.5 + 0.5 * vec2( dot( d, uRight[ face ] ), dot( d, uUp[ face ] ) ) / ahead;
	ivec2 t = ivec2( clamp( q, 0.0, 0.9999 ) * float( uPixels ) );
	float far = alongAt( t, face );
	if ( uFacing == 0 ) {
		vec4 sum = vec4( 0.0 );
		ivec2 low = ivec2( clamp( q * float( uPixels ) - 0.5, 0.0, float( uPixels ) - 2.0 ) );
		for ( int i = 0; i < 4; i ++ ) {
			ivec2 at = low + ivec2( i & 1, i >> 1 );
			if ( alongAt( at, face ) < 0.5 * ${FAR} ) sum += vec4( texelFetch( uColour, at + ivec2( face % 3, face / 3 ) * uPixels, 0 ).rgb, 1.0 );
		}
		// Nothing sends back all the light it gets.
		gl_FragColor = vec4( clamp( sum.rgb / max( sum.a, 1.0 ), 0.0, 0.9 ), far >= 0.5 * ${FAR} ? ${FAR} : far / ahead );
		return;
	}
	vec3 here = placeAt( t, face );
	vec3 n = cross( across( here, placeAt( t + ivec2( 1, 0 ), face ), placeAt( t - ivec2( 1, 0 ), face ) ), across( here, placeAt( t + ivec2( 0, 1 ), face ), placeAt( t - ivec2( 0, 1 ), face ) ) );
	n = dot( n, n ) > 1e-16 ? normalize( n ) : - d;
	gl_FragColor = vec4( dot( n, d ) > 0.0 ? - n : n, 1.0 );
}`;

/** A point's eight places, their shares, and what it sees of the sky and of the nearest place. */
const OUTS = /* glsl */ `
layout( location = 0 ) out vec4 outPlace;
layout( location = 1 ) out vec4 outShare;
layout( location = 2 ) out vec4 outPlace2;
layout( location = 3 ) out vec4 outShare2;
layout( location = 4 ) out vec4 outOpen;
`;

/** Points of the grid: the place of one in the box, 0 to 1, from the texel that holds it. */
const GRID = /* glsl */ `
uniform vec3 uLow;
uniform vec3 uSize;
uniform vec3 uCount;
uniform float uAcross;
bool gridPoint( ivec2 px, out vec3 p ) {
	ivec2 n = ivec2( uCount.xy + 0.5 );
	ivec2 cell = px / n;
	int across = int( uAcross + 0.5 );
	int k = cell.y * across + cell.x;
	p = uLow + ( vec3( px - cell * n, k ) + 0.5 ) * uSize / uCount;
	return cell.x < across && k < int( uCount.z + 0.5 );
}
`;

/**
 * For every point of the grid the eight places that light it best: near ones it
 * can see. The ninth's weight is taken off all, so one comes in or drops out
 * without a step. What is left to the eight of the whole goes to open ground.
 */
export const weighFragment = (most: number, reach: number): string => /* glsl */ `
precision highp float;
${OUTS}uniform highp sampler2D uSkin;
uniform highp sampler2D uPlaces;
uniform highp sampler2D uSky;
uniform int uMost;
uniform int uTile;
uniform int uCols;
${GRID}
${ROOM_FOLD}
float seen( ivec2 at, float r ) { return smoothstep( 0.92 * r, r, texelFetch( uSkin, at, 0 ).a ); }
void main() {
	ivec2 px = ivec2( gl_FragCoord.xy );
	outPlace = outPlace2 = outShare = outShare2 = vec4( 0.0 );
	outOpen = vec4( texelFetch( uSky, px, 0 ).w, 0.0, 0.0, 1.0 );
	vec3 p;
	if ( ! gridPoint( px, p ) ) return;
	vec3 grain = uSize / uCount;
	float best[ 9 ];
	int which[ 9 ];
	for ( int k = 0; k < 9; k ++ ) { best[ k ] = 0.0; which[ k ] = 0; }
	for ( int i = 0; i < ${most}; i ++ ) {
		if ( i >= uMost ) break;
		vec3 v = p - texelFetch( uPlaces, ivec2( i, 0 ), 0 ).xyz;
		float d2 = dot( v, v );
		float part = 1.0 - d2 * ${(1 / (reach * reach)).toFixed(6)};
		if ( part <= 0.0 ) continue;
		float w = part * part / ( d2 + 1.5 );
		if ( w <= best[ 8 ] ) continue;
		float r = sqrt( d2 );
		// A point a little way inside a face still counts as on it.
		float z = 0.98 * r - 0.35 * max( grain.x, grain.z );
		vec2 t = clamp( ( roomFold( v ) * 0.5 + 0.5 ) * float( uTile ) - 0.5, vec2( 0.0 ), vec2( float( uTile ) - 1.001 ) );
		vec2 f = fract( t );
		ivec2 a = ivec2( t ) + ivec2( i % uCols, i / uCols ) * uTile;
		w *= mix( mix( seen( a, z ), seen( a + ivec2( 1, 0 ), z ), f.x ), mix( seen( a + ivec2( 0, 1 ), z ), seen( a + ivec2( 1, 1 ), z ), f.x ), f.y );
		// Into its place, and the ones after it one down.
		int id = i;
		for ( int k = 0; k < 9; k ++ ) {
			if ( w <= best[ k ] ) continue;
			float next = best[ k ];
			int after = which[ k ];
			best[ k ] = w;
			which[ k ] = id;
			w = next;
			id = after;
		}
	}
	vec4 w = max( vec4( best[ 0 ], best[ 1 ], best[ 2 ], best[ 3 ] ) - best[ 8 ], 0.0 );
	vec4 w2 = max( vec4( best[ 4 ], best[ 5 ], best[ 6 ], best[ 7 ] ) - best[ 8 ], 0.0 );
	float sum = dot( w + w2, vec4( 1.0 ) );
	float part = 1.0 / ( sum + 0.004 );
	outPlace = vec4( which[ 0 ], which[ 1 ], which[ 2 ], which[ 3 ] ) / 255.0;
	outPlace2 = vec4( which[ 4 ], which[ 5 ], which[ 6 ], which[ 7 ] ) / 255.0;
	outShare = w * part;
	outShare2 = w2 * part;
	outOpen.y = min( 1.0, best[ 0 ] * 8.0 );
}`;

/**
 * Points that lie inside a wall or a slab see no place and no sky: they take
 * what the best point beside them has, so that a corner between them and the
 * room does not read the light of open ground.
 */
export const healFragment = /* glsl */ `
precision highp float;
${OUTS}uniform highp sampler2D uPlace;
uniform highp sampler2D uShare;
uniform highp sampler2D uPlace2;
uniform highp sampler2D uShare2;
uniform highp sampler2D uOpen;
${GRID}
void main() {
	ivec2 px = ivec2( gl_FragCoord.xy );
	ivec2 from = px;
	vec4 own = texelFetch( uOpen, px, 0 );
	vec3 p;
	if ( own.x < 0.04 && own.y < 0.02 && gridPoint( px, p ) ) {
		ivec3 n = ivec2( uCount.xy + 0.5 ).xyy;
		n.z = int( uCount.z + 0.5 );
		int across = int( uAcross + 0.5 );
		ivec2 cell = px / n.xy;
		ivec3 here = ivec3( px - cell * n.xy, cell.y * across + cell.x );
		float best = own.y;
		for ( int i = 0; i < 27; i ++ ) {
			ivec3 q = here + ivec3( i % 3, ( i / 3 ) % 3, i / 9 ) - 1;
			if ( any( lessThan( q, ivec3( 0 ) ) ) || any( greaterThanEqual( q, n ) ) ) continue;
			ivec2 at = ivec2( q.z % across, q.z / across ) * n.xy + q.xy;
			float w = texelFetch( uOpen, at, 0 ).y;
			if ( w > best ) { best = w; from = at; }
		}
	}
	outPlace = texelFetch( uPlace, from, 0 );
	outShare = texelFetch( uShare, from, 0 );
	outPlace2 = texelFetch( uPlace2, from, 0 );
	outShare2 = texelFetch( uShare2, from, 0 );
	outOpen = texelFetch( uOpen, from, 0 );
}`;

/** The light shader's own look-ups, with what three hands to a lit material given by hand. */
const LIT = (lamps: boolean): string =>
  // three would fill in the lights of the pass's own scene, which has none.
  LOOKUPS(lamps).replace(/NUM_DIR_LIGHT_SHADOWS/g, lamps ? '4' : '3').replace(/NUM_HEMI_LIGHTS/g, '1');
const LOOKUPS = (lamps: boolean): string => /* glsl */ `
#include <common>
#include <packing>
#include <cube_uv_reflection_fragment>
#define USE_SHADOWMAP
struct DirectionalLightShadow { float shadowIntensity; float shadowBias; float shadowNormalBias; float shadowRadius; vec2 shadowMapSize; };
uniform DirectionalLightShadow directionalLightShadows[ NUM_DIR_LIGHT_SHADOWS ];
uniform sampler2D directionalShadowMap[ NUM_DIR_LIGHT_SHADOWS ];
vec4 vDirectionalShadowCoord[ NUM_DIR_LIGHT_SHADOWS ];
uniform mat4 uShadow[ NUM_DIR_LIGHT_SHADOWS ];
${SUN_PARS}
${SKY_OPEN_PARS}
${ROOM_PARS}
${lamps ? LAMP_PARS : ''}
uniform sampler2D envMap;
uniform mat3 envMapRotation;
uniform float envMapIntensity;
vec3 surround( vec3 d, float rough ) { return textureCubeUV( envMap, envMapRotation * d, rough ).rgb; }
// As the surroundings light a matte face (patchEnvironment, skyOpen.ts).
vec3 surroundLight( vec3 n ) {
	vec3 c = PI * envMapIntensity * surround( n, 1.0 );
	return envMapIntensity > 1.0 ? mix( vec3( dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ) ), c, ${SHADE_COLOUR.toFixed(2)} ) : c;
}
`;

/** What each piece of the surroundings of each place sends back to it, under the light of now. */
export const relightFragment = (lamps: boolean): string => /* glsl */ `
precision highp float;
${LIT(lamps)}
uniform highp sampler2D uSkin;
uniform highp sampler2D uFacing;
uniform highp sampler2D uPlaces;
uniform int uMost;
uniform int uTile;
uniform int uCols;
uniform vec3 uSun;
uniform vec3 uSunLight;
uniform float uShadows;
uniform float uBounce;
uniform float uRow;
// 1 for the pictures mirrors read: the sky shows in them, and the lamps.
uniform float uPicture;
void main() {
	ivec2 px = ivec2( gl_FragCoord.xy );
	ivec2 cell = px / uTile;
	int i = cell.y * uCols + cell.x;
	gl_FragColor = vec4( 0.0, 0.0, 0.0, ${FAR} );
	if ( cell.x >= uCols || i >= uMost ) return;
	vec3 d = roomUnfold( 2.0 * ( vec2( px - cell * uTile ) + 0.5 ) / float( uTile ) - 1.0 );
	vec4 skin = texelFetch( uSkin, px, 0 );
	if ( skin.a > 0.5 * ${FAR} ) {
		// The sky is counted where it is seen (skyOpen.ts); the land past the end of the model is not in it.
		if ( uPicture > 0.5 ) gl_FragColor.rgb = surround( d, 0.1 ) * min( envMapIntensity, 1.0 );
		else if ( d.z < 0.0 ) gl_FragColor.rgb = surroundLight( d ) * RECIPROCAL_PI;
		return;
	}
	vec3 n = texelFetch( uFacing, px, 0 ).xyz;
	vec3 p = 1000.0 * ( texelFetch( uPlaces, ivec2( i, 0 ), 0 ).xyz + d * skin.a );
	for ( int k = 0; k < 2; k ++ ) vDirectionalShadowCoord[ k ] = uShadow[ k ] * vec4( p + n * ( 40.0 + 1.5 * directionalLightShadows[ k ].shadowNormalBias ), 1.0 );
	vDirectionalShadowCoord[ 2 ] = uShadow[ 2 ] * vec4( p, 1.0 );
	vec3 light = uSunLight * max( dot( n, uSun ), 0.0 );
	if ( uShadows > 0.5 && light.r + light.g + light.b > 0.0 ) light *= sunShadowQuick();
	SkyCell c = skyCell( n );
	if ( c.edge < 1.0 ) {
		vec4 s = skyOpen( c );
		vec3 own = surroundLight( normalize( vec3( n.xy, max( n.z, 0.0 ) + 0.8 ) ) ) * saturate( 0.5 * s.w + dot( s.xyz, n ) );
		if ( uBounce > 0.5 ) own += PI * roomBounce( skyRead( c, uRow ), skyRead( c, 2.0 * uRow ), n );
		light += mix( own, surroundLight( n ), c.edge );
	} else light += surroundLight( n );
	${
    lamps
      ? /* glsl */ `
	vDirectionalShadowCoord[ 3 ] = uShadow[ 3 ] * vec4( p, 1.0 );
	LampSpace lamps;
	if ( uPicture > 0.5 && lampSpace( vDirectionalShadowCoord[ 3 ].xyz, lamps ) ) {
		vec3 sum = lampRound( lamps, n );
		for ( int k = 0; k < ${LAMP_SLOTS}; k ++ ) {
			if ( k >= lamps.count ) break;
			int x = ${LAMP_HEAD} + ${LAMP_TEXELS} * ( lamps.first + k );
			vec4 place = lampHead( x );
			vec3 v = place.xyz - lamps.at;
			vec4 tint = lampHead( x + 1 );
			vec4 reach = lampReach( v, place.w, tint.w, lampHead( x + 2 ) );
			float turned = dot( reach.xyz, n );
			if ( reach.w <= 0.0 || turned <= 0.0 ) continue;
			vec3 tile = lampTile( lamps.tiles, lamps.first + k );
			sum += tint.rgb * ( reach.w * turned * lampFree( n * ( 0.012 + 0.02 * length( v ) ) - v, tile.xy, tile.z ) );
		}
		sum *= directionalLightShadows[ 3 ].shadowIntensity;
		light += sum * lampKnee( sum );
	}`
      : ''
  }
	// What goes on from face to face mixes with all the rest of the room: it keeps half its colour.
	vec3 back = uPicture > 0.5 ? skin.rgb : mix( vec3( dot( skin.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ) ), skin.rgb, ${BOUNCE_COLOUR.toFixed(2)} );
	gl_FragColor = vec4( back * light * RECIPROCAL_PI, skin.a );
}`;

/**
 * The light that meets at each place, as the two numbers a direction needs:
 * row 0 its mean colour and its lean to x, row 1 its lean up in colour and to y.
 */
export const gatherFragment = /* glsl */ `
precision highp float;
uniform highp sampler2D uLit;
uniform int uTile;
uniform int uCols;
${ROOM_FOLD}
void main() {
	int i = int( gl_FragCoord.x );
	ivec2 at = ivec2( i % uCols, i / uCols ) * uTile;
	vec4 mean = vec4( 0.0 );
	vec3 up = vec3( 0.0 );
	vec2 round = vec2( 0.0 );
	for ( int y = 0; y < uTile; y ++ ) for ( int x = 0; x < uTile; x ++ ) {
		vec2 o = 2.0 * ( vec2( x, y ) + 0.5 ) / float( uTile ) - 1.0;
		vec3 flat3 = vec3( o, 1.0 - abs( o.x ) - abs( o.y ) );
		if ( flat3.z < 0.0 ) flat3.xy = ( 1.0 - abs( o.yx ) ) * vec2( o.x >= 0.0 ? 1.0 : - 1.0, o.y >= 0.0 ? 1.0 : - 1.0 );
		float len = length( flat3 );
		float w = 1.0 / ( len * len * len );
		vec3 d = flat3 / len;
		vec3 c = texelFetch( uLit, at + ivec2( x, y ), 0 ).rgb * w;
		mean += vec4( c, w );
		up += c * d.z;
		round += d.xy * dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
	}
	gl_FragColor = gl_FragCoord.y < 1.0 ? vec4( mean.rgb, round.x ) / mean.a : vec4( up, round.y ) / mean.a;
}`;

/** The light of the places on the points of the grid. */
export const spreadFragment = /* glsl */ `
precision highp float;
${LIT(false)}
uniform highp sampler2D uPlace;
uniform highp sampler2D uShare;
uniform highp sampler2D uPlace2;
uniform highp sampler2D uShare2;
uniform highp sampler2D uOpen;
uniform highp sampler2D uMeet;
uniform int uRows;
void main() {
	ivec2 px = ivec2( gl_FragCoord.xy );
	int part = px.y / uRows - 1;
	px.y -= ( part + 1 ) * uRows;
	vec4 place = texelFetch( uPlace, px, 0 ) * 255.0;
	vec4 share = texelFetch( uShare, px, 0 );
	vec4 place2 = texelFetch( uPlace2, px, 0 ) * 255.0;
	vec4 share2 = texelFetch( uShare2, px, 0 );
	vec4 sum = vec4( 0.0 );
	for ( int k = 0; k < 4; k ++ ) sum += share[ k ] * texelFetch( uMeet, ivec2( int( place[ k ] + 0.5 ), part ), 0 ) + share2[ k ] * texelFetch( uMeet, ivec2( int( place2[ k ] + 0.5 ), part ), 0 );
	// Open ground round here, as bright as the sky it sees makes it.
	vec3 land = surroundLight( vec3( 0.0, 0.0, - 1.0 ) ) * ( RECIPROCAL_PI * texelFetch( uOpen, px, 0 ).x * max( 0.0, 1.0 - dot( share + share2, vec4( 1.0 ) ) ) );
	gl_FragColor = sum + ( part == 0 ? vec4( 0.5 * land, 0.0 ) : vec4( - 0.25 * land, 0.0 ) );
}`;

/** How light it is round coarse points of the grid's box, against open ground: what a camera that stands there sees (`lightAt`, roomLight.ts). */
export const meterFragment = /* glsl */ `
precision highp float;
${LIT(false)}
uniform vec3 uCoarse;
uniform float uRow;
void main() {
	ivec3 k = ivec3( gl_FragCoord.x, mod( gl_FragCoord.y, uCoarse.y ), gl_FragCoord.y / uCoarse.y );
	vDirectionalShadowCoord[ 2 ] = vec4( ( vec3( k ) + 0.5 ) / uCoarse, 1.0 );
	SkyCell c = skyCell( vec3( 0.0 ) );
	vec3 sky = surroundLight( vec3( 0.0, 0.0, 1.0 ) ) * RECIPROCAL_PI;
	vec3 open = 0.5 * ( sky + surroundLight( vec3( 0.0, 0.0, - 1.0 ) ) * RECIPROCAL_PI );
	vec3 here = 0.5 * skyOpen( c ).w * sky + skyRead( c, uRow ).rgb;
	float part = dot( here, vec3( 0.2126, 0.7152, 0.0722 ) ) / max( dot( open, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-9 );
	gl_FragColor = vec4( mix( part, 1.0, c.edge ), 0.0, 0.0, 1.0 );
}`;

const BLUR_TAPS = 48;

/** The pictures for mirrors, sharp to blurred side by side, with the guard round each. */
export const pictureFragment = /* glsl */ `
precision highp float;
uniform highp sampler2D uLit;
uniform int uMost;
uniform int uTile;
uniform int uCols;
uniform int uAcross;
uniform float uRow;
${ROOM_FOLD}
vec4 litAt( vec3 d, ivec2 at ) {
	vec2 t = clamp( ( roomFold( d ) * 0.5 + 0.5 ) * float( uTile ) - 0.5, vec2( 0.0 ), vec2( float( uTile ) - 1.001 ) );
	vec2 f = fract( t );
	ivec2 a = at + ivec2( t );
	return mix( mix( texelFetch( uLit, a, 0 ), texelFetch( uLit, a + ivec2( 1, 0 ), 0 ), f.x ), mix( texelFetch( uLit, a + ivec2( 0, 1 ), 0 ), texelFetch( uLit, a + ivec2( 1, 1 ), 0 ), f.x ), f.y );
}
void main() {
	vec2 px = gl_FragCoord.xy - vec2( 0.0, uRow );
	float side = float( uTile );
	int i = int( px.y / side ) * uAcross + int( px.x / ( 2.0 * side ) );
	gl_FragColor = vec4( 0.0 );
	if ( i >= uMost || px.x >= float( uAcross ) * 2.0 * side ) return;
	px = mod( px, vec2( 2.0 * side, side ) );
	float own = side;
	float from = 0.0;
	int level = 0;
	for ( int k = 0; k < 3; k ++ ) if ( px.x >= from + own ) { from += own; own *= 0.5; level ++; }
	if ( px.x >= from + own || px.y >= own ) return;
	vec2 o = 2.0 * ( px - vec2( from, 0.0 ) - ${ROOM_GUARD.toFixed(1)} ) / ( own - ${(2 * ROOM_GUARD).toFixed(1)} ) - 1.0;
	vec3 d = roomUnfold( roomWrap( o ) );
	ivec2 at = ivec2( i % uCols, i / uCols ) * uTile;
	gl_FragColor = litAt( d, at );
	if ( level == 0 ) return;
	float wide = level == 1 ? 0.12 : level == 2 ? 0.32 : 0.75;
	vec3 u = normalize( cross( d, abs( d.z ) < 0.9 ? vec3( 0.0, 0.0, 1.0 ) : vec3( 1.0, 0.0, 0.0 ) ) );
	vec3 v = cross( d, u );
	vec4 sum = vec4( 0.0 );
	for ( int k = 0; k < ${BLUR_TAPS}; k ++ ) {
		float r = sqrt( ( float( k ) + 0.5 ) / ${BLUR_TAPS.toFixed(1)} );
		float a = 2.39996323 * float( k );
		float w = exp( - 2.0 * r * r );
		sum += vec4( litAt( d + ( 2.0 * wide * r ) * ( cos( a ) * u + sin( a ) * v ), at ).rgb, 1.0 ) * w;
	}
	gl_FragColor.rgb = sum.rgb / sum.a;
}`;

export const copyFragment = /* glsl */ `
precision highp float;
uniform highp sampler2D uFrom;
void main() { gl_FragColor = texelFetch( uFrom, ivec2( int( gl_FragCoord.x ), 0 ), 0 ); }`;
