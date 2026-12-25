import { isLineTriangleEdge } from './triangleLineUtils.js';
import { trimToBeneathTriPlane } from './trimToBeneathTriPlane.js';
import { getProjectedLineOverlap } from './getProjectedLineOverlap.js';
import { appendOverlapRange, insertOverlap } from './getProjectedOverlaps.js';
import { BackSide, DoubleSide, Line3, Vector3 } from 'three';
import { ExtendedTriangle } from 'three-mesh-bvh';

const UP_VECTOR = new Vector3( 0, 1, 0 );
const DIST_THRESHOLD = 1e-10;
const _beneathLine = /* @__PURE__ */ new Line3();
const _overlapLine = /* @__PURE__ */ new Line3();
const _tri = /* @__PURE__ */ new ExtendedTriangle();
_tri.update = () => {

	// override the "update" function so we only calculate the piece we need
	_tri.plane.setFromCoplanarPoints( ..._tri.points );

};

// Ownplan vendor mod (README-VENDOR.md, "boundary rule"): `tolerance` (world units,
// default 0 = upstream behaviour) is the plan distance within which an edge
// counts as running along an occluding triangle's edge; `depthTolerance` (world
// units, defaults to `tolerance`) is the depth an occluder must clear above an
// edge to hide it. `sideOverlapMap` (optional) collects, per
// edge, the ranges covered by a triangle on one side of the edge only; the
// caller hides the ranges covered on both sides (an edge beneath the shared
// edge of two occluding triangles).
export function bvhcastEdges( edgesBvh, bvh, mesh, hiddenOverlapMap, tolerance = 0, sideOverlapMap = null, depthTolerance = tolerance ) {

	const { geometry, matrixWorld, material } = mesh;
	const side = material.side;
	const inverted = matrixWorld.determinant() < 0;
	const edges = edgesBvh.lines;

	edgesBvh.bvhcast( bvh, matrixWorld, {

		intersectsRanges: ( edgeOffset, edgeCount, meshOffset, meshCount ) => {

			for ( let i = meshOffset, l = meshCount + meshOffset; i < l; i ++ ) {

				let i0 = 3 * i + 0;
				let i1 = 3 * i + 1;
				let i2 = 3 * i + 2;
				if ( geometry.index ) {

					i0 = geometry.index.getX( i0 );
					i1 = geometry.index.getX( i1 );
					i2 = geometry.index.getX( i2 );

				}

				// Transform mesh triangle to world space
				const { a, b, c } = _tri;
				a.fromBufferAttribute( geometry.attributes.position, i0 ).applyMatrix4( matrixWorld );
				b.fromBufferAttribute( geometry.attributes.position, i1 ).applyMatrix4( matrixWorld );
				c.fromBufferAttribute( geometry.attributes.position, i2 ).applyMatrix4( matrixWorld );
				_tri.needsUpdate = true;
				_tri.update();

				// back face culling
				if ( side !== DoubleSide ) {

					const faceUp = _tri.plane.normal.dot( UP_VECTOR ) !== inverted;
					if ( faceUp === ( side === BackSide ) ) {

						continue;

					}

				}

				const triMaxY = Math.max( a.y, b.y, c.y );
				const triMinY = Math.min( a.y, b.y, c.y );
				for ( let e = edgeOffset, le = edgeCount + edgeOffset; e < le; e ++ ) {

					const _line = edges[ e ];

					// Calculate edge and triangle bounds
					const lineMinY = Math.min( _line.start.y, _line.end.y );
					const lineMaxY = Math.max( _line.start.y, _line.end.y );

					// Skip if triangle is completely below the line
					if ( triMaxY <= lineMinY + depthTolerance ) {

						continue;

					}

					// Skip if this line lies on a triangle edge
					if ( isLineTriangleEdge( _tri, _line ) ) {

						continue;

					}

					// Retrieve the portion of line that is below the triangle plane
					if ( lineMaxY < triMinY - depthTolerance ) {

						_beneathLine.copy( _line );

					} else if ( ! trimToBeneathTriPlane( _tri, _line, _beneathLine, depthTolerance ) ) {

						continue;

					}

					// Cull overly small edges
					if ( _beneathLine.distance() < DIST_THRESHOLD ) {

						continue;

					}

					// Calculate projected overlap and store in hiddenOverlapMap
					if ( getProjectedLineOverlap( _beneathLine, _tri, _overlapLine ) ) {

						appendOverlapRange( _line, _overlapLine, hiddenOverlapMap[ e ] );

					} else if ( sideOverlapMap !== null ) {

						appendSideOverlap( _line, _beneathLine, _tri, tolerance, e, sideOverlapMap );

					}

				}

			}

		},

	} );

}

const SIDE_EPSILON = 1e-16;

// Ownplan vendor mod: if the plan of `line` runs along one edge of `tri` (both
// ends of that edge within `tolerance` of the line's carrier, the third vertex
// clear of it), record the range of the beneath part the edge spans, on the
// triangle's side: sideOverlapMap[ e ] = { left, right }, each a sorted,
// merged overlap list like hiddenOverlapMap[ e ]. Plan coordinates are x and z
// (the projection runs along +y).
function appendSideOverlap( line, beneathLine, tri, tolerance, e, sideOverlapMap ) {

	const sx = line.start.x;
	const sz = line.start.z;
	const dx = line.end.x - sx;
	const dz = line.end.z - sz;
	const len2 = dx * dx + dz * dz;
	if ( len2 === 0 ) {

		return false;

	}

	const len = Math.sqrt( len2 );
	const points = tri.points;
	for ( let i = 0; i < 3; i ++ ) {

		const p = points[ i ];
		const q = points[ ( i + 1 ) % 3 ];
		const dp = ( dx * ( p.z - sz ) - dz * ( p.x - sx ) ) / len;
		const dq = ( dx * ( q.z - sz ) - dz * ( q.x - sx ) ) / len;
		if ( Math.abs( dp ) > tolerance || Math.abs( dq ) > tolerance ) {

			continue;

		}

		const r = points[ ( i + 2 ) % 3 ];
		const dr = ( dx * ( r.z - sz ) - dz * ( r.x - sx ) ) / len;
		if ( Math.abs( dr ) <= tolerance ) {

			// a sliver in plan covers no side
			return false;

		}

		const tp = ( dx * ( p.x - sx ) + dz * ( p.z - sz ) ) / len2;
		const tq = ( dx * ( q.x - sx ) + dz * ( q.z - sz ) ) / len2;
		const b0 = ( dx * ( beneathLine.start.x - sx ) + dz * ( beneathLine.start.z - sz ) ) / len2;
		const b1 = ( dx * ( beneathLine.end.x - sx ) + dz * ( beneathLine.end.z - sz ) ) / len2;
		const lo = Math.max( Math.min( tp, tq ), Math.min( b0, b1 ), 0 );
		const hi = Math.min( Math.max( tp, tq ), Math.max( b0, b1 ), 1 );
		if ( hi - lo <= SIDE_EPSILON ) {

			return false;

		}

		let sides = sideOverlapMap[ e ];
		if ( ! sides ) {

			sides = { left: [], right: [] };
			sideOverlapMap[ e ] = sides;

		}

		insertOverlap( [ lo, hi ], dr > 0 ? sides.left : sides.right );
		return true;

	}

	return false;

}

// Ownplan vendor mod: inserts the ranges covered on both sides of an edge
// (`sides.left` and `sides.right` are sorted and disjoint) into its hidden
// overlaps.
export function appendBothSidesOverlaps( sides, overlapsTarget ) {

	const { left, right } = sides;
	let i = 0;
	let j = 0;
	while ( i < left.length && j < right.length ) {

		const lo = Math.max( left[ i ][ 0 ], right[ j ][ 0 ] );
		const hi = Math.min( left[ i ][ 1 ], right[ j ][ 1 ] );
		if ( hi - lo > SIDE_EPSILON ) {

			insertOverlap( [ lo, hi ], overlapsTarget );

		}

		if ( left[ i ][ 1 ] < right[ j ][ 1 ] ) {

			i ++;

		} else {

			j ++;

		}

	}

}
