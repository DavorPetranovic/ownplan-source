/**
 * The light of rooms in the light shader (`roomLight.ts` draws what it reads).
 * No React.
 *
 * Light that came off floors, walls, terraces and lawns lies on the points of
 * the sky's grid (`skyOpen.ts`), in the same texture, so every lit material
 * that includes three's chunks answers to it without uniforms of its own:
 *   the first block   the sky each point sees (`skyOpen.ts`);
 *   two more blocks   what comes from everything else: its mean colour, and how
 *                     it differs up and down (in colour) and round the compass;
 *   pictures          what stands round a few places, from sharp to blurred,
 *                     for everything that mirrors under a roof;
 *   the last row      the size of the space, the layout, the places.
 * Until the first picture of the rooms is complete the last row says so, and a
 * frame reads the sky alone, as it does outside the grid.
 */

/** Most places with a picture for mirrors. */
export const ROOM_MIRRORS = 10;
/** Where they start in the last row. */
export const ROOM_HEAD = 2;
/** Texels round each picture that repeat what lies past its edge. */
export const ROOM_GUARD = 2;
/** Sizes of one picture, sharp to blurred, as parts of its side; they lie side by side. */
export const ROOM_LEVELS = [1, 0.5, 0.25, 0.125] as const;
/** Roughness each of them stands for. */
export const ROOM_ROUGH = [0.15, 0.3, 0.5, 0.75] as const;
/** Where nothing stands in the way, m. */
export const ROOM_FAR = 1000;

/** Unit vector to the folded square, -1 to 1, and back (the sides of an octahedron folded open). */
export const ROOM_FOLD = /* glsl */ `
vec2 roomFold( vec3 d ) {
	d /= abs( d.x ) + abs( d.y ) + abs( d.z );
	return d.z >= 0.0 ? d.xy : ( 1.0 - abs( d.yx ) ) * vec2( d.x >= 0.0 ? 1.0 : - 1.0, d.y >= 0.0 ? 1.0 : - 1.0 );
}
vec3 roomUnfold( vec2 o ) {
	vec3 d = vec3( o, 1.0 - abs( o.x ) - abs( o.y ) );
	if ( d.z < 0.0 ) d.xy = ( 1.0 - abs( d.yx ) ) * vec2( d.x >= 0.0 ? 1.0 : - 1.0, d.y >= 0.0 ? 1.0 : - 1.0 );
	return normalize( d );
}
// The place past the edge of the square that a texel of the guard repeats.
vec2 roomWrap( vec2 o ) {
	if ( abs( o.x ) > 1.0 ) o = vec2( sign( o.x ) * 2.0 - o.x, - o.y );
	if ( abs( o.y ) > 1.0 ) o = vec2( - o.x, sign( o.y ) * 2.0 - o.y );
	return o;
}
`;

const num = (v: number): string => v.toFixed(4);
const [R0, R1, R2, R3] = ROOM_ROUGH;

/** Which of the pictures a roughness reads, as a number between them (the same in the shader). */
export const roomLevel = (rough: number): number => {
  const at = ROOM_ROUGH.findIndex((r) => rough < r);
  if (at === 0) return 0;
  if (at < 0) return ROOM_ROUGH.length - 1;
  return at - 1 + (rough - ROOM_ROUGH[at - 1]) / (ROOM_ROUGH[at] - ROOM_ROUGH[at - 1]);
};

export const ROOM_PARS = /* glsl */ `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 2
${ROOM_FOLD}
	vec4 roomHead( int i ) { return texelFetch( directionalShadowMap[ 2 ], ivec2( i, int( directionalLightShadows[ 2 ].shadowMapSize.y ) - 1 ), 0 ); }

	// Light from everything but the sky on a surface that faces n, as the radiance of an even surround (pure numbers: L0 and L1 of a sphere).
	vec3 roomBounce( vec4 a, vec4 b, vec3 n ) {
		float level = max( dot( a.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-7 );
		vec3 turn = b.rgb * n.z + a.rgb * ( dot( vec2( a.a, b.a ), n.xy ) / level );
		return max( a.rgb + 2.0 * turn, 0.08 * a.rgb );
	}

	vec4 roomTile( vec3 d, vec2 at, float side ) {
		vec2 t = at + ${num(ROOM_GUARD)} + ( roomFold( d ) * 0.5 + 0.5 ) * ( side - ${num(2 * ROOM_GUARD)} );
		return textureLod( directionalShadowMap[ 2 ], t / directionalLightShadows[ 2 ].shadowMapSize, 0.0 );
	}

	// What a face at p (m, in the box) mirrors along r, from the pictures of the places that see it: rgb times its weight, and the weight.
	vec4 roomMirror( vec3 p, vec3 r, float rough ) {
		vec4 form = roomHead( 1 );
		int count = int( form.w + 0.5 );
		float side = form.z;
		float across = floor( directionalLightShadows[ 2 ].shadowMapSize.x / ( 2.0 * side ) + 1e-4 );
		float level = rough < ${num(R1)} ? max( 0.0, ( rough - ${num(R0)} ) / ${num(R1 - R0)} ) : rough < ${num(R2)} ? 1.0 + ( rough - ${num(R1)} ) / ${num(R2 - R1)} : min( 3.0, 2.0 + ( rough - ${num(R2)} ) / ${num(R3 - R2)} );
		float low = min( floor( level ), 2.0 );
		float lowSide = side * exp2( - low );
		vec4 sum = vec4( 0.0 );
		for ( int i = 0; i < ${ROOM_MIRRORS}; i ++ ) {
			if ( i >= count ) break;
			vec4 place = roomHead( ${ROOM_HEAD} + i );
			vec3 v = p - place.xyz;
			float d2 = dot( v, v );
			float reach = 1.0 - d2 / ( place.w * place.w );
			if ( reach <= 0.0 ) continue;
			float row = floor( ( float( i ) + 0.5 ) / across );
			vec2 at = vec2( ( float( i ) - row * across ) * 2.0 * side, form.y + row * side );
			float d = sqrt( d2 );
			float seen = smoothstep( 0.7, 0.95, ( roomTile( v, at, side ).a + 0.1 ) / max( d, 0.01 ) );
			float weight = seen * reach * reach / ( d2 * d2 + 0.05 );
			if ( weight < 0.02 * sum.a || weight <= 0.0 ) continue;
			// The ray starts at the face, not at the place: walk to where it ends, seen from there.
			float t = min( roomTile( r, at, side ).a, 60.0 );
			for ( int k = 0; k < 2; k ++ ) {
				vec3 q = v + r * t;
				t = clamp( t + min( roomTile( q, at, side ).a, 60.0 ) - length( q ), 0.05, 60.0 );
			}
			vec3 q = v + r * t;
			// Where the picture ends the ray well short of that or far past it, the place saw something else there: the others count, or it fades into them.
			float off = abs( min( roomTile( q, at, side ).a, 60.0 ) - length( q ) ) / ( 0.12 * length( q ) + 0.05 );
			weight *= 0.02 + 0.98 / ( 1.0 + off * off );
			vec2 lowAt = at + vec2( 2.0 * ( side - lowSide ), 0.0 );
			vec3 c = mix( roomTile( q, lowAt, lowSide ).rgb, roomTile( q, lowAt + vec2( lowSide, 0.0 ), 0.5 * lowSide ).rgb, level - low );
			sum += vec4( c, 1.0 ) * weight;
		}
		return sum;
	}

	// What a pane or a glass top mirrors along d (world) where it stands: open under the open sky, else what is round it there.
	vec3 roomPane( vec3 d, vec3 open ) {
		vec4 size = roomHead( 0 );
		SkyCell c = skyCell( vec3( 0.0 ) );
		if ( size.w < 0.5 || c.edge >= 1.0 || roomHead( 1 ).w < 0.5 ) return open;
		float outside = max( c.edge, smoothstep( 0.55, 0.9, skyOpen( c ).w ) );
		if ( outside >= 1.0 ) return open;
		// Softly: pictures taken from a few places cannot give every edge its place, and a sharp one out of place reads as a smear on the glass.
		vec4 seen = roomMirror( vDirectionalShadowCoord[ 2 ].xyz * size.xyz, d, ${num(R2)} );
		return mix( seen.rgb / max( seen.a, 1e-9 ), open, max( outside, 2e-4 / ( seen.a + 2e-4 ) ) );
	}
#endif
`;

/**
 * Goes into the sky's part of `lights_fragment_maps`, where `skyOwn` is the
 * light the surroundings give without it. The sky comes from the grid's share
 * of it, everything else from the two blocks of the rooms.
 */
export const ROOM_LIGHTS = /* glsl */ `
		#if defined( USE_ENVMAP ) && defined( STANDARD ) && defined( ENVMAP_TYPE_CUBE_UV )
			vec4 roomSize = roomHead( 0 );
			if ( roomSize.w > 0.5 && skyHere.edge < 1.0 ) {
				vec4 roomForm = roomHead( 1 );
				vec4 roomA = skyRead( skyHere, roomForm.x );
				vec4 roomB = skyRead( skyHere, 2.0 * roomForm.x );
				// The sky alone, without the ground below it: looked up above the horizon, and as much of it as is seen.
				vec3 roomSky = getIBLIrradiance( ( viewMatrix * vec4( normalize( vec3( skyNormal.xy, max( skyNormal.z, 0.0 ) + 0.8 ) ), 0.0 ) ).xyz );
				vec3 roomOwn = roomSky * saturate( 0.5 * skySeen.w + dot( skySeen.xyz, skyNormal ) ) + PI * roomBounce( roomA, roomB, skyNormal );
				skyOwn = mix( roomOwn, skyOwn, skyHere.edge );
				#if defined( RE_IndirectSpecular )
				{
					// Where the sky stands open it is what a face mirrors; under a roof, what stands round there.
					float roomOut = max( skyHere.edge, smoothstep( 0.55, 0.9, skySeen.w ) );
					if ( roomOut < 1.0 ) {
						vec3 roomAt = vDirectionalShadowCoord[ 2 ].xyz * roomSize.xyz;
						vec3 roomTurn = normalize( mix( skyBack, skyNormal, material.roughness * material.roughness ) );
						vec3 roomDull = roomSky * ( RECIPROCAL_PI / max( envMapIntensity, 1.0 ) ) * saturate( 0.5 * skySeen.w + dot( skySeen.xyz, roomTurn ) ) + roomBounce( roomA, roomB, roomTurn );
						vec4 roomSeen = vec4( 0.0 );
						if ( material.roughness < 0.65 && roomForm.w > 0.5 ) roomSeen = roomMirror( roomAt, roomTurn, material.roughness );
						float roomSharp = ( 1.0 - smoothstep( 0.5, 0.65, material.roughness ) ) * roomSeen.a / ( roomSeen.a + 2e-4 );
						radiance = mix( mix( roomDull, roomSeen.rgb / max( roomSeen.a, 1e-9 ), roomSharp ), radiance, roomOut );
						#ifdef USE_CLEARCOAT
							vec3 roomCoat = inverseTransformDirection( reflect( - geometryViewDir, geometryClearcoatNormal ), viewMatrix );
							vec4 roomGlaze = roomForm.w > 0.5 ? roomMirror( roomAt, roomCoat, material.clearcoatRoughness ) : vec4( 0.0 );
							clearcoatRadiance = mix( mix( roomDull, roomGlaze.rgb / max( roomGlaze.a, 1e-9 ), roomGlaze.a / ( roomGlaze.a + 2e-4 ) ), clearcoatRadiance, roomOut );
						#endif
					}
				}
				#endif
			}
		#endif`;
