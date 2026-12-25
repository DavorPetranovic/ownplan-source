/**
 * Lamps in the light shader (`lampLight.ts` draws what it reads). No React.
 *
 * Everything a frame needs lies in one texture, the shadow map of a fourth
 * black directional light, so every lit material that includes three's chunks
 * answers to the lamps without uniforms of its own:
 *   the first row   the layout, up to four spaces the lamps light, and three
 *                   texels a light;
 *   square tiles    how far each light gets, every way round it (the eight
 *                   sides of an octahedron folded open into a square);
 *   a grid a space  light that came off ceilings, walls and floors, and the
 *                   lamps beyond the fixed number. Lamps far apart have each
 *                   their own, so one changes nothing round the other.
 * Scenes with fewer than four shadow maps read the code they always did.
 *
 * At Laptop a lamp's edge comes from one look-up and its light is matte. That
 * is a shader of its own, picked by a hemisphere light without light beside
 * the four: a choice at run time would cost as much as the full one.
 */
import * as THREE from 'three';
import { SPOT_EDGE } from '@core/index';

/** The most lights with a shadow of their own, at any quality: the shader is the same for all. */
export const LAMP_SLOTS = 12;
/** The most spaces with a grid of their own. */
export const LAMP_SPACES = 4;
/** Where the lights start in the first row (two texels of layout and three a space come before), and the texels each takes. */
export const LAMP_HEAD = 2 + 3 * LAMP_SPACES;
export const LAMP_TEXELS = 3;
/** Texels round the picture of a light that repeat what lies past its edge. */
export const LAMP_GUARD = 2;

/** Unit vector to the folded square, -1 to 1, and back. */
export const OCTA = /* glsl */ `
vec2 lampFold( vec3 d ) {
	d /= abs( d.x ) + abs( d.y ) + abs( d.z );
	return d.z >= 0.0 ? d.xy : ( 1.0 - abs( d.yx ) ) * vec2( d.x >= 0.0 ? 1.0 : - 1.0, d.y >= 0.0 ? 1.0 : - 1.0 );
}
vec3 lampUnfold( vec2 o ) {
	vec3 d = vec3( o, 1.0 - abs( o.x ) - abs( o.y ) );
	if ( d.z < 0.0 ) d.xy = ( 1.0 - abs( d.yx ) ) * vec2( d.x >= 0.0 ? 1.0 : - 1.0, d.y >= 0.0 ? 1.0 : - 1.0 );
	return normalize( d );
}
`;

/**
 * The light of one lamp at a point `v` metres away from it (pointing to the
 * lamp): its direction in xyz and its strength in w. `kind` 0 point, 1 spot, 2 line.
 */
export const LAMP_REACH = /* glsl */ `
vec4 lampReach( vec3 v, float range, float kind, vec4 aim ) {
	float r2 = max( dot( v, v ), 1e-4 );
	float far = r2 / ( range * range );
	if ( far >= 1.0 ) return vec4( 0.0 );
	float window = ( 1.0 - far * far ) * ( 1.0 - far * far );
	if ( kind > 1.5 ) {
		// Every point of the line added up: no highlight from its middle alone.
		float s = dot( v, aim.xyz );
		vec3 side = v - aim.xyz * s;
		float h = max( length( side ), 0.02 );
		float a = s - aim.w;
		float b = s + aim.w;
		float ra = sqrt( h * h + a * a );
		float rb = sqrt( h * h + b * b );
		vec3 f = side * ( ( b / rb - a / ra ) / ( h * h ) ) + aim.xyz * ( 1.0 / ra - 1.0 / rb );
		float e = max( length( f ), 1e-6 );
		return vec4( f / e, e * window );
	}
	vec3 l = v / sqrt( r2 );
	float e = window / max( r2, 0.0025 );
	if ( kind > 0.5 ) e *= smoothstep( aim.w, mix( aim.w, 1.0, ${SPOT_EDGE.toFixed(3)} ), - dot( l, aim.xyz ) );
	return vec4( l, e );
}
`;

const MAP = 'directionalShadowMap[ 3 ]';

/** How light past the knee still grows, as a power of what it is. */
const KNEE_SLOPE = 0.4;
/** The light on a surface where a camera's knee sits: what shows a pale one a little under white at this exposure. */
export const lampKneeAt = (exposure: number): number => 2.4 / Math.max(exposure, 1e-6);

export const LAMP_PARS = /* glsl */ `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 3
${OCTA}
${LAMP_REACH}
	// Share of one texel that sees as far as r: all of it, the part past an edge, or none.
	// The coarser picture of Laptop fades a little before it, or a wall would bite into the ceiling it meets.
	float lampPast( vec3 z, float r ) {
		#if NUM_HEMI_LIGHTS > 0
			float near = r - min( 0.06 * r, 0.08 );
			return max( smoothstep( near, r, z.x ), z.z * smoothstep( near, r, z.y ) );
		#else
			return r <= z.x ? 1.0 : r <= z.y ? z.z : 0.0;
		#endif
	}

	// Share of the light that gets to d, seen from the lamp, past everything in its way.
	float lampFree( vec3 d, vec2 tile, float n ) {
		float r = 0.985 * length( d ) - 0.01;
		vec2 t = ( lampFold( d ) * 0.5 + 0.5 ) * ( n - ${(2 * LAMP_GUARD).toFixed(1)} ) + ${(LAMP_GUARD - 0.5).toFixed(1)};
		#if NUM_HEMI_LIGHTS > 0
			// Four texels, blended by how much of each sees past: an edge read from blended distances would be a saw.
			ivec2 a = ivec2( tile + floor( t ) );
			vec2 f = smoothstep( 0.0, 1.0, fract( t ) );
			return mix( mix( lampPast( texelFetch( ${MAP}, a, 0 ).xyz, r ), lampPast( texelFetch( ${MAP}, a + ivec2( 1, 0 ), 0 ).xyz, r ), f.x ),
				mix( lampPast( texelFetch( ${MAP}, a + ivec2( 0, 1 ), 0 ).xyz, r ), lampPast( texelFetch( ${MAP}, a + ivec2( 1, 1 ), 0 ).xyz, r ), f.x ), f.y );
		#else
		vec2 k = floor( t );
		vec2 f = t - k;
		vec2 g = 1.0 - f;
		ivec2 a = ivec2( tile + k ) - 1;
		float free = 0.0;
		// Four by four texels under one smooth hill: no steps where the light falls at a low angle.
		vec4 wx = vec4( g.x * g.x * g.x, 4.0 + f.x * f.x * ( 3.0 * f.x - 6.0 ), 4.0 + g.x * g.x * ( 3.0 * g.x - 6.0 ), f.x * f.x * f.x ) / 6.0;
		vec4 wy = vec4( g.y * g.y * g.y, 4.0 + f.y * f.y * ( 3.0 * f.y - 6.0 ), 4.0 + g.y * g.y * ( 3.0 * g.y - 6.0 ), f.y * f.y * f.y ) / 6.0;
		for ( int j = 0; j < 4; j ++ ) {
			ivec2 b = a + ivec2( 0, j );
			free += wy[ j ] * dot( wx, vec4(
				lampPast( texelFetch( ${MAP}, b, 0 ).xyz, r ), lampPast( texelFetch( ${MAP}, b + ivec2( 1, 0 ), 0 ).xyz, r ),
				lampPast( texelFetch( ${MAP}, b + ivec2( 2, 0 ), 0 ).xyz, r ), lampPast( texelFetch( ${MAP}, b + ivec2( 3, 0 ), 0 ).xyz, r ) ) );
		}
		return free;
		#endif
	}

	// One of the spaces the lamps light: the point in it and its size (m), its grid, its lights, how near its end (1 there), and the side of a light's picture and how many lie side by side.
	struct LampSpace { vec3 at; vec3 size; vec3 n; float across; float row; int first; int count; float edge; vec2 tiles; };
	vec4 lampHead( int i ) { return texelFetch( ${MAP}, ivec2( i, 0 ), 0 ); }
	bool lampSpace( vec3 q, out LampSpace s ) {
		if ( directionalLightShadows[ 3 ].shadowRadius < 0.5 || any( lessThan( q, vec3( 0.0 ) ) ) || any( greaterThan( q, vec3( 1.0 ) ) ) ) return false;
		vec4 form = lampHead( 0 );
		vec4 all = lampHead( 1 );
		for ( int i = 0; i < ${LAMP_SPACES}; i ++ ) {
			if ( i >= int( form.x + 0.5 ) ) break;
			vec4 low = lampHead( 2 + 3 * i );
			vec4 size = lampHead( 3 + 3 * i );
			vec3 at = q * all.xyz - low.xyz;
			vec3 e = abs( at / size.xyz - 0.5 );
			float edge = 2.0 * max( max( e.x, e.y ), e.z );
			if ( edge >= 1.0 ) continue;
			vec4 grid = lampHead( 4 + 3 * i );
			s = LampSpace( at, size.xyz, grid.xyz, grid.w, form.w + float( i ) * all.w, int( low.w + 0.5 ), int( size.w + 0.5 ), edge, form.yz );
			return true;
		}
		return false;
	}
	// The picture of light i: its corner and its side.
	vec3 lampTile( vec2 tiles, int i ) {
		float row = floor( ( float( i ) + 0.5 ) / tiles.y );
		return vec3( ( float( i ) - row * tiles.y ) * tiles.x, 1.0 + row * tiles.x, tiles.x );
	}

	// Past what a camera holds light is pressed together, not cut off: the factor for a surface that gets this much.
	float lampKnee( vec3 light ) {
		float x = dot( light, vec3( 0.2126, 0.7152, 0.0722 ) ) / max( directionalLightShadows[ 3 ].shadowBias, 1e-9 );
		return pow( 1.0 + x * x, ${((KNEE_SLOPE - 1) / 2).toFixed(3)} );
	}

	// Light from all round on a surface that faces n.
	vec3 lampRound( LampSpace s, vec3 n ) {
		vec2 size = directionalLightShadows[ 3 ].shadowMapSize;
		vec3 g = clamp( s.at / s.size * s.n + n, vec3( 0.5 ), s.n - 0.5 );
		// What stands between the points of the grid round it: light does not come through it.
		vec3 c = min( floor( g ), s.n - 1.0 );
		vec3 f, far, up;
		bool inside;
		for ( int i = 0; i < 2; i ++ ) {
			f = g - c - 0.5;
			up = step( vec3( 0.0 ), f );
			float layer = c.z + 2.0 * s.n.z;
			float down = floor( ( layer + 0.5 ) / s.across );
			vec3 walls = texelFetch( ${MAP}, ivec2( vec2( layer - down * s.across, down ) * s.n.xy + c.xy + vec2( 0.5, s.row + 0.5 ) ), 0 ).xyz;
			inside = walls.x < 0.0;
			if ( inside ) walls = - 1.0 - walls;
			vec3 high = floor( walls / 16.0 + 0.01 );
			far = mix( walls - 16.0 * high, high, up ) / 15.0;
			// The nearest point lies in a wall or past one: the next one is on our side.
			// A face is never in a wall itself.
			vec3 over = abs( f ) - far;
			float most = max( max( over.x, over.y ), over.z );
			if ( i > 0 || ( ! inside && most <= 0.0 ) ) break;
			c = clamp( c + step( vec3( most ), over ) * ( 2.0 * up - 1.0 ), vec3( 0.0 ), s.n - 1.0 );
		}
		if ( ! inside ) g = mix( g, c + 0.5, step( far, vec3( 0.99 ) ) );
		g = clamp( g, vec3( 0.5 ), s.n - 0.5 );
		float z = g.z - 0.5;
		float k = floor( z );
		float m = min( k + 1.0, s.n.z - 1.0 );
		vec4 at = vec4( k, m, k + s.n.z, m + s.n.z );
		vec4 row = floor( ( at + 0.5 ) / s.across );
		vec4 col = ( at - row * s.across ) * s.n.x + g.x;
		row = row * s.n.y + g.y + s.row;
		vec4 a = mix( textureLod( ${MAP}, vec2( col.x, row.x ) / size, 0.0 ), textureLod( ${MAP}, vec2( col.y, row.y ) / size, 0.0 ), z - k );
		vec4 b = mix( textureLod( ${MAP}, vec2( col.z, row.z ) / size, 0.0 ), textureLod( ${MAP}, vec2( col.w, row.w ) / size, 0.0 ), z - k );
		float below = 0.0;
		// Only what faces down needs the third.
		if ( n.z < - 0.01 ) {
			vec2 l = vec2( k, m ) + 2.0 * s.n.z;
			vec2 r = floor( ( l + 0.5 ) / s.across );
			l = ( l - r * s.across ) * s.n.x + g.x;
			r = r * s.n.y + g.y + s.row;
			below = mix( textureLod( ${MAP}, vec2( l.x, r.x ) / size, 0.0 ).a, textureLod( ${MAP}, vec2( l.y, r.y ) / size, 0.0 ).a, z - k );
		}
		// What comes from each side lights what faces that side. A face askew also meets light from past its edge there: half of that is taken off.
		vec3 to = max( n, 0.0 );
		vec3 fro = max( - n, 0.0 );
		float met = dot( to, vec3( b.x, b.z, a.a ) ) + dot( fro, vec3( b.y, b.w, below ) );
		float net = max( 0.0, met - dot( fro, vec3( b.x, b.z, a.a ) ) - dot( to, vec3( b.y, b.w, below ) ) );
		met = mix( met, net, min( 0.5, 1.7 * ( 1.0 - max( max( abs( n.x ), abs( n.y ) ), abs( n.z ) ) ) ) );
		return a.rgb * ( met / max( a.r + a.g + a.b, 1e-7 ) );
	}

#endif
`;

const MARK = '/* lamps */';

/** three's `lights_fragment_maps` with the lamps after the light of the surroundings (pure). */
export const patchLampLights = (chunk: string): string => `${chunk}
${MARK}
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 3 && defined( RE_Direct )
	{
		LampSpace lampIn;
		if ( lampSpace( vDirectionalShadowCoord[ 3 ].xyz, lampIn ) ) {
			vec3 lampNormal = inverseTransformDirection( geometryNormal, viewMatrix );
			float lampPart = ( 1.0 - smoothstep( 0.85, 1.0, lampIn.edge ) ) * directionalLightShadows[ 3 ].shadowIntensity;
			vec3 lampSum = vec3( 0.0 );
			vec3 lampBefore = reflectedLight.directDiffuse;
			#if NUM_HEMI_LIGHTS > 0
				const float lampOff = 0.02;
			#else
				const float lampOff = 0.012;
			#endif
			IncidentLight lamp;
			lamp.visible = true;
			for ( int i = 0; i < ${LAMP_SLOTS}; i ++ ) {
				if ( i >= lampIn.count ) break;
				int x = ${LAMP_HEAD} + ${LAMP_TEXELS} * ( lampIn.first + i );
				vec4 place = lampHead( x );
				vec3 v = place.xyz - lampIn.at;
				if ( dot( v, v ) >= place.w * place.w ) continue;
				vec4 tint = lampHead( x + 1 );
				vec4 reach = lampReach( v, place.w, tint.w, lampHead( x + 2 ) );
				if ( reach.w <= 0.0 || dot( reach.xyz, lampNormal ) <= 0.0 ) continue;
				// A little off the surface, so that it does not shade itself.
				vec3 d = lampNormal * ( 0.012 + lampOff * length( v ) ) - v;
				vec3 tile = lampTile( lampIn.tiles, lampIn.first + i );
				float free = lampFree( d, tile.xy, tile.z );
				if ( free <= 0.0 ) continue;
				lamp.color = tint.rgb * ( reach.w * free * lampPart );
				lampSum += lamp.color * dot( reach.xyz, lampNormal );
				#if ! ( NUM_HEMI_LIGHTS > 0 && defined( RE_IndirectDiffuse ) )
				vec3 lampShine = reflectedLight.directSpecular;
				#ifdef USE_CLEARCOAT
					vec3 lampCoat = clearcoatSpecularDirect;
				#endif
				lamp.direction = normalize( ( viewMatrix * vec4( reach.xyz, 0.0 ) ).xyz );
				RE_Direct( lamp, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
				#ifdef STANDARD
				// A line has no one place to shine from: what is smooth enough to show a spot of light shows none.
				if ( tint.w > 1.5 ) {
					reflectedLight.directSpecular = mix( lampShine, reflectedLight.directSpecular, smoothstep( 0.3, 0.75, material.roughness ) );
					#ifdef USE_CLEARCOAT
						clearcoatSpecularDirect = mix( lampCoat, clearcoatSpecularDirect, smoothstep( 0.3, 0.75, material.clearcoatRoughness ) );
					#endif
				}
				#endif
				#endif
			}
			#if defined( RE_IndirectDiffuse )
				vec3 lampOver = lampPart * lampRound( lampIn, lampNormal );
				float lampHold = lampKnee( lampSum + lampOver );
				#if NUM_HEMI_LIGHTS > 0
				lampOver += lampSum;
				#endif
				irradiance += lampHold * lampOver;
			#else
				float lampHold = lampKnee( lampSum );
			#endif
			reflectedLight.directDiffuse = lampBefore + lampHold * ( reflectedLight.directDiffuse - lampBefore );
		}
	}
#endif
`;

/** Adds it to three's chunks, once. Call it after the sun's and the sky's parts (`installSunShadows`). */
export const installLampLights = (): void => {
  const chunk = THREE.ShaderChunk as unknown as Record<string, string>;
  if (chunk.lights_fragment_maps.includes(MARK)) return;
  chunk.lights_fragment_maps = patchLampLights(chunk.lights_fragment_maps);
  chunk.shadowmap_pars_fragment += LAMP_PARS;
};
