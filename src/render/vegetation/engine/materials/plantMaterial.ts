/**
 * Materials for meshes and voxels.
 *
 * Both colour materials are three's MeshStandardMaterial with the same
 * replacement lighting, on a Mesh and on Points. The renderer feeds them
 * lights, environment, shadow maps, fog, tone mapping and output colour space
 * as it does any standard material. Depth materials use the same placement, so
 * shadows move with the wind.
 */
import * as THREE from 'three';
import { addLift } from './lift';
import { VOXEL_STRIDE, type PackMaterial, type PackVoxelLevel, type PlantManifest } from '../types';
import {
  INSTANCE_GLSL,
  LEAF_SHADOW_GLSL,
  LIGHTING_END_GLSL,
  LIGHTING_PARS_GLSL,
  LIGHTING_SURFACE_GLSL,
  replaceChunk,
  type SharedUniforms,
  type UniformMap,
} from './shared';
import { GAP_GLSL, measureGaps, picturesTwigs } from '../mesh/crownGaps';
import { WIND_GLSL } from './wind';

/** How far a leaf's own facing turns the crown normal (0 crown only, 1 leaf only): seen small, and seen large. */
const LEAF_FACING = [0.35, 0.75] as const;
/** Size of a leaf on screen, pixels, between which the two meet. */
const LEAF_PX = [3, 9] as const;
/** Roughness of a leaf's surface where single leaves are seen. The mirror of a whole bough is the rougher one. */
const LEAF_GLOSS = 0.42;
/**
 * Cosine between the eye and the face of a card that pictures a twig, below
 * which it is gone: at the first every such card, at the second the last of
 * them. A card is whole or gone, each at a limit of its own.
 */
const CARD_EDGE = [0.1, 0.24] as const;
/** Leaf size where a pack does not say, as a share of plant height. */
const LEAF_SHARE = 0.008;
/** How far the average leaf of a voxel turns to the viewer, as mesh leaves do. */
const VOXEL_FACING = 0.15;
/** The same for a wood cell as wide as the trunk: its normals cancel, so the viewer's side decides. */
const TRUNK_FACING = 0.8;

/**
 * A coarse cell stands for a bough of leaves but is one flat square, so a small
 * crown drawn with them has more contrast than the real one and crawls when the
 * view moves. This draws the cells of a crown towards the facing and the occlusion of a
 * smooth ball at their place and towards its mean colour, so that a single cell of
 * blossom or pale bark does not sparkle. Measured on forests seen from the air.
 */
export const COARSE_SOFTEN = 0.5;
/** Cell size over plant height between which that comes in: levels 128 and 32 of a tree. */
const COARSE_CELL = [0.009, 0.032] as const;
/** What the light and the colour reach from level 32 on, where a cell is a share of the crown. */
const SPARSE_SOFTEN = 0.9;
const SPARSE_COLOUR = 0.85;
const SPARSE_CELL = [0.012, 0.034] as const;

const COMMON_VERTEX = /* glsl */ `
#include <common>
${WIND_GLSL}
${INSTANCE_GLSL}
uniform float uVegTargetPx;
uniform float uVegPush; // mm away from the light, depth pass only
`;

const MESH_VERTEX_PARS = /* glsl */ `
attribute uvec4 aVertexA; // position and occlusion (4 x 16 bit), two normals with a byte each
attribute uvec2 aVertexB; // uv as float bits
uniform vec3 uVegMin;
uniform vec3 uVegSize;

vec3 vegMeshLocal() {
  vec3 q = vec3( aVertexA.x & 0xffffu, aVertexA.x >> 16, aVertexA.y & 0xffffu ) / 65535.0;
  return uVegMin + q * uVegSize;
}
float vegMeshFlex() { return float( aVertexA.z >> 24 ) / 255.0; }
float vegMeshLeaf() { return float( aVertexA.w >> 24 ) / 255.0; }

// A leaf card that this plant leaves out; all corners of a card agree.
bool vegMeshGone() { return float( ( aVertexA.y >> 16 ) & 0xffu ) < aShape.w * 254.0; }

// Pixels per mm at a point of this plant.
float vegPxPerMm( vec3 local ) {
  vec4 view = viewMatrix * vec4( aPlace.xyz + vegRel( local ), 1.0 );
  float w = projectionMatrix[ 2 ][ 3 ] * view.z + projectionMatrix[ 3 ][ 3 ];
  return abs( projectionMatrix[ 1 ][ 1 ] ) * 0.5 * uVegTargetPx / max( w, 1.0 );
}

// Wood thinner than a pixel would be caught by some samples and missed by the
// next: it is drawn a pixel wide, and covers the share of it that it should.
// Graphics cards drop coverage under an eighth, so it grows four times at most.
uniform float uVegTwigs; // 1 when the crown normal slot holds the wood's radius
vec3 vegWidenTwig( vec3 local, out float cover ) {
  cover = 1.0;
  int code = int( aVertexA.w << 24 ) >> 24;
  if ( uVegTwigs < 0.5 || code <= -127 ) return local;
  float radius = 0.2 * exp2( float( code + 126 ) / 19.0 );
  float least = min( 0.55 / ( vegPxPerMm( local ) * aPlace.w ), 4.0 * radius );
  if ( radius >= least ) return local;
  cover = radius / least;
  return local + normalize( vegSigned( aVertexA.z ) ) * ( least - radius );
}

vec2 vegMeshUv() {
  // The contract puts v = 0 at the bottom of the picture; the texture is stored top first.
  return vec2( uintBitsToFloat( aVertexB.x ), 1.0 - uintBitsToFloat( aVertexB.y ) );
}
`;

/** Needs MESH_VERTEX_PARS. All corners of a card work out the same, from its middle. */
const CARD_PARS = /* glsl */ `
#ifdef VEG_CARDS
attribute uvec2 aCard; // LeafCards.faces of crownGaps.ts
bool vegCardGone() {
  vec3 face = vegSigned( aCard.y );
  if ( dot( face, face ) < 0.5 ) return false;
  vec3 middle = uVegMin + vec3( aCard.x & 2047u, ( aCard.x >> 11 ) & 2047u, aCard.x >> 22 ) / vec3( 2047.0, 2047.0, 1023.0 ) * uVegSize;
  vec3 toEye = normalize( cameraPosition - aPlace.xyz - vegRel( middle ) );
  // Seen close by only: far off the streaks are leaves like others, and the crown needs them.
  float seen = smoothstep( ${LEAF_PX[0].toFixed(1)}, ${LEAF_PX[1].toFixed(1)}, uVegLeafMm * aPlace.w * vegPxPerMm( middle ) );
  float limit = mix( ${CARD_EDGE[0].toFixed(2)}, ${CARD_EDGE[1].toFixed(2)}, float( aCard.y >> 24 ) / 255.0 );
  return abs( dot( normalize( vegTurn( face ) ), toEye ) ) < limit * seen;
}
#else
bool vegCardGone() { return false; }
#endif
`;

const VOXEL_VERTEX_PARS = /* glsl */ `
attribute uvec3 aVoxel; // the 12 byte record of types.ts
uniform vec3 uVegOrigin;
uniform float uVegCell;
uniform float uVegPoint; // point size multiplier of this level

bool vegVoxelWood() { return ( aVoxel.y >> 24 ) == 0u; }

// 0..1, fixed for a cell.
float vegVoxelHash() {
  uint h = ( aVoxel.x & 0xffffffu ) * 2654435769u;
  h = ( h ^ ( h >> 15 ) ) * 2246822519u;
  return float( h >> 16 ) / 65535.0;
}
// Cells in layers line up at eye height, and the gaps between leaf squares with
// them. A fixed shift per cell breaks the layers; wood stays where it is.
float vegVoxelShift() { return vegVoxelWood() ? 0.0 : vegVoxelHash() - 0.5; }

vec3 vegVoxelLocal() {
  uvec3 cell = uvec3( aVoxel.x, aVoxel.x >> 8, aVoxel.x >> 16 ) & 0xffu;
  return uVegOrigin + ( vec3( cell ) + vec3( 0.5, 0.5, 0.5 + vegVoxelShift() ) ) * uVegCell;
}
float vegVoxelFlex() { return float( aVoxel.z >> 24 ) / 255.0; }
${GAP_GLSL}

// Size of the square that stands for one cell. Below one pixel the hardware
// draws a full pixel, so voxels are left out instead, by the area they lack.
// The choice depends on the plant and the voxel only, never on the frame. Wood
// stays whole over the sizes its level is meant for.
void vegVoxelSize() {
  // Wood squares always meet their neighbours, up the trunk and across it: a trunk has no gaps in a narrow plant or a wide one.
  float size = vegVoxelWood() ? max( uVegPoint, 1.05 ) * max( aShape.x, 1.0 ) : uVegPoint * ( 2.0 * aShape.x + 1.0 ) / 3.0;
  float px = uVegCell * size * aPlace.w * abs( projectionMatrix[ 1 ][ 1 ] ) * 0.5 * uVegTargetPx / gl_Position.w;
  gl_PointSize = max( px, 1.0 );
  float share = px * px * ( vegVoxelWood() ? 2.0 : 1.0 );
  if ( share < 1.0 && fract( aTrait.y * 97.0 + float( gl_VertexID ) * 0.618034 ) > share || !vegVoxelWood() && vegGap( vegVoxelLocal(), fract( 7.0 * vegVoxelHash() ) ) ) {
    gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 );
  }
}
`;

const FRAGMENT_PARS = /* glsl */ `
varying vec3 vVegTint;
varying vec4 vVegInfo; // occlusion, translucency, roughness, and for leaves how large one is seen (0..1), for wood its coverage
uniform float uVegDebug;
uniform float uVegSamples;
`;

/**
 * Alpha edge one pixel wide for alpha to coverage; a plain cut when there is one
 * sample. Blending texels pulls alpha towards its mean, so leaves thin out (or
 * fill up) as they shrink: uVegMipAlpha, measured per plant, puts that back.
 * Cards of bare twigs (no translucency) are all edge. Cut at a threshold they
 * break into dots, so once they shrink their mean alpha is their coverage.
 * Plumes of grasses are soft all over: the same holds for them from close by,
 * with the steps of coverage broken up by a pattern fixed to the plume.
 */
const ALPHA_GLSL = /* glsl */ `
#ifdef USE_ALPHATEST
  float vegTwigs = 0.0;
  #ifdef USE_MAP
  {
    vec2 texels = vec2( textureSize( map, 0 ) );
    vec2 dx = dFdx( vMapUv ) * texels, dy = dFdy( vMapUv ) * texels;
    float lx = dot( dx, dx ), ly = dot( dy, dy );
    // Squared texels per pixel along the short side, or the long side over the anisotropy.
    float span = max( min( lx, ly ), max( lx, ly ) / 16.0 );
    float mip = max( 0.0, 0.5 * log2( max( span, 1e-6 ) ) );
    if ( vVegInfo.y > 0.0 ) diffuseColor.a *= 1.0 + uVegMipAlpha * mip;
    else vegTwigs = min( mip, 1.0 );
    if ( uVegFeather > 0.5 ) {
      vegTwigs = clamp( mip + 0.4, 0.25, 1.0 );
      vec2 cell = floor( vMapUv * texels / max( 1.0, exp2( mip ) ) );
      float dither = fract( 52.9829189 * fract( dot( cell, vec2( 0.06711056, 0.00583715 ) ) ) ) - 0.5;
      diffuseColor.a += 0.22 * dither * diffuseColor.a * ( 1.0 - diffuseColor.a );
    }
  }
  #endif
  #ifdef ALPHA_TO_COVERAGE
  {
    float vegThin = uVegTwigs > 0.5 ? vVegInfo.w : 1.0;
    float vegEdge = clamp( fwidth( diffuseColor.a ), 1e-4, 0.25 );
    float vegCover = clamp( ( diffuseColor.a - alphaTest ) / vegEdge + 0.5, 0.0, 1.0 );
    vegCover = mix( vegCover, diffuseColor.a, vegTwigs );
    diffuseColor.a = uVegSamples > 0.5 ? vegCover * vegThin : step( alphaTest, diffuseColor.a ) * step( 0.35, vegThin );
    if ( diffuseColor.a <= 0.0 ) discard;
  }
  #else
    if ( diffuseColor.a < alphaTest ) discard;
  #endif
#elif defined( ALPHA_TO_COVERAGE )
  // Thin wood. With one sample per pixel it is drawn or left out.
  diffuseColor.a = uVegSamples > 0.5 ? vVegInfo.w : step( 0.35, vVegInfo.w );
  if ( diffuseColor.a <= 0.0 ) discard;
#endif
`;

type Shader = THREE.WebGLProgramParametersWithUniforms;

function patch(
  material: THREE.Material,
  key: string,
  uniforms: UniformMap,
  edit: (shader: Shader) => void,
): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    edit(shader);
  };
  // Leaves lie many deep, so each takes the scene's cheap shadow look-up.
  material.defines = { ...material.defines, SUN_SHADOW_QUICK: 1 };
  // Species differ by uniforms only, so they share programs.
  material.customProgramCacheKey = () => key;
}

function patchLighting(shader: Shader, isMesh: boolean): void {
  let f = shader.fragmentShader;
  f = replaceChunk(f, 'lights_physical_pars_fragment', LIGHTING_PARS_GLSL);
  f = replaceChunk(f, 'lights_physical_fragment', LIGHTING_SURFACE_GLSL);
  f = replaceChunk(f, 'lights_fragment_end', LIGHTING_END_GLSL);
  f = replaceChunk(f, 'common', `#include <common>\n${isMesh ? 'varying vec3 vVegCrown;\nuniform float uVegMipAlpha;\nuniform float uVegTwigs;\nuniform float uVegFeather;' : ''}${FRAGMENT_PARS}`);
  f = replaceChunk(
    f,
    'color_fragment',
    /* glsl */ `
    diffuseColor.rgb = uVegDebug > 0.5 ? vVegTint : vegFamily( diffuseColor.rgb * vVegTint, vVegInfo.y > 0.002 );
    float vegOcclusion = vVegInfo.x;
    float vegTranslucency = vVegInfo.y;`,
  );
  f = replaceChunk(f, 'shadowmap_pars_fragment', `#include <shadowmap_pars_fragment>\n${LEAF_SHADOW_GLSL}`);
  f = replaceChunk(f, 'alphatest_fragment', ALPHA_GLSL);
  f = replaceChunk(f, 'roughnessmap_fragment', 'float roughnessFactor = vVegInfo.z;');
  f = replaceChunk(
    f,
    'normal_fragment_begin',
    isMesh
      ? /* glsl */ `
    float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;
    vec3 vegFace = normalize( vNormal ) * faceDirection;
    bool vegLeaf = vVegInfo.y > 0.0;
    // Wood holds its radius in the crown normal's place, so only leaves read it.
    vec3 normal = vegLeaf ? normalize( mix( normalize( vVegCrown ), vegFace,
      mix( ${LEAF_FACING[0].toFixed(2)}, ${LEAF_FACING[1].toFixed(2)}, vVegInfo.w ) ) ) : vegFace;
    vec3 nonPerturbedNormal = normal;
    vec3 vegFacet = vegLeaf ? mix( normal, vegFace, vVegInfo.w ) : normal;
    float vegGloss = vegLeaf ? mix( vVegInfo.z, ${LEAF_GLOSS.toFixed(2)}, vVegInfo.w ) : vVegInfo.z;`
      : /* glsl */ `
    vec3 normal = normalize( vNormal );
    vec3 nonPerturbedNormal = normal;
    vec3 vegFacet = normal;
    float vegGloss = vVegInfo.z;`,
  );
  shader.fragmentShader = f;
  addLift(shader);
}

/** Keep the target's alpha: coverage must not leak into a canvas that shows the page behind. */
function keepTargetAlpha(m: THREE.Material): void {
  m.blending = THREE.CustomBlending;
  m.blendEquation = THREE.AddEquation;
  m.blendSrc = THREE.OneFactor;
  m.blendDst = THREE.ZeroFactor;
  m.blendEquationAlpha = THREE.MaxEquation;
  m.blendSrcAlpha = THREE.OneFactor;
  m.blendDstAlpha = THREE.OneFactor;
}

function meshUniforms(shared: SharedUniforms, m: PlantManifest): UniformMap {
  const { min, max } = m.boundsMm;
  return {
    ...shared,
    uVegHeight: { value: m.heightMm },
    uVegMin: { value: new THREE.Vector3(...min) },
    uVegSize: { value: new THREE.Vector3(max[0] - min[0], max[1] - min[1], max[2] - min[2]) },
    uVegPush: { value: 0 },
  };
}

const MESH_UV = /* glsl */ `
#ifdef USE_MAP
  vMapUv = vegMeshUv();
#endif
`;

const MESH_PLACE = /* glsl */ `
vec3 transformed = vegPlace( vegMeshLocal(), vegMeshFlex(), vegMeshLeaf() * 6.2832 );
`;
const MESH_PLACE_VISIBLE = /* glsl */ `
float vegCovered;
vec3 vegShape = vegWidenTwig( vegMeshLocal(), vegCovered );
vec3 transformed = vegPlace( vegShape, vegMeshFlex(), vegMeshLeaf() * 6.2832 );
`;

export function createMeshMaterial(
  shared: SharedUniforms,
  manifest: PlantManifest,
  pack: PackMaterial,
  map: THREE.Texture | null,
  cardMm = 0,
): THREE.MeshStandardMaterial {
  const cutout = map !== null && pack.alphaCutoff > 0;
  const twigs = pack.role === 'wood' && manifest.woodRadius === true;
  const material = new THREE.MeshStandardMaterial({
    map,
    color: new THREE.Color().setRGB(...pack.color),
    roughness: 1,
    metalness: 0,
    side: THREE.DoubleSide,
    alphaTest: cutout ? pack.alphaCutoff : 0,
    alphaToCoverage: cutout || twigs,
  });
  if (cutout || twigs) keepTargetAlpha(material);
  const leaf = pack.role === 'wood' ? 0 : 1;
  const uniforms: UniformMap = {
    ...meshUniforms(shared, manifest),
    uVegSurface: { value: new THREE.Vector3(leaf, pack.translucency, pack.roughness) },
    uVegLeafMm: { value: pack.leafMm ?? manifest.heightMm * LEAF_SHARE },
    uVegTwigs: { value: twigs ? 1 : 0 },
    uVegFeather: { value: cutout && pack.role === 'flower' && manifest.kind === 'grass' ? 1 : 0 },
    uVegMipAlpha: { value: manifest.mipAlpha ?? 0 },
    uVegSelfSun: { value: manifest.selfSun ?? 1 },
  };
  const cards = map !== null && picturesTwigs(pack, cardMm);
  if (cards) material.defines = { ...material.defines, VEG_CARDS: 1 };
  patch(material, cards ? 'veg-mesh-cards' : 'veg-mesh', uniforms, (shader) => {
    let v = shader.vertexShader;
    v = replaceChunk(
      v,
      'common',
      `${COMMON_VERTEX}${MESH_VERTEX_PARS}
      uniform float uVegDebug;
      uniform vec3 uVegSurface; // leaf flag, translucency, roughness
      uniform float uVegLeafMm;
      ${CARD_PARS}
      varying vec3 vVegCrown;
      varying vec3 vVegTint;
      varying vec4 vVegInfo;`,
    );
    v = replaceChunk(v, 'uv_vertex', MESH_UV);
    v = replaceChunk(
      v,
      'beginnormal_vertex',
      /* glsl */ `
      vec3 objectNormal = normalize( vegTurn( vegSigned( aVertexA.z ) ) + vec3( 0.0, 0.0, 1e-5 ) );
      vVegCrown = normalMatrix * vegTurn( vegSigned( aVertexA.w ) );
      vVegInfo = vec4( vegOpened( float( aVertexA.y >> 16 ) / 65535.0 ), uVegSurface.y, uVegSurface.z, 0.0 );`,
    );
    // Shadow lookups step out along the crown for leaves, as voxels do.
    v = replaceChunk(
      v,
      'normal_vertex',
      /* glsl */ `
      #include <normal_vertex>
      if ( uVegSurface.x > 0.5 ) transformedNormal = vVegCrown;`,
    );
    v = replaceChunk(v, 'begin_vertex', MESH_PLACE_VISIBLE);
    v = replaceChunk(
      v,
      'project_vertex',
      /* glsl */ `
      #include <project_vertex>
      // Leaves part in facing, gloss and tone where the eye can tell them apart; smaller ones merge, as in voxels.
      float vegLeafPx = uVegLeafMm * aPlace.w * abs( projectionMatrix[ 1 ][ 1 ] ) * 0.5 * uVegTargetPx / max( gl_Position.w, 1.0 );
      float vegSeen = uVegSurface.x * smoothstep( ${LEAF_PX[0].toFixed(1)}, ${LEAF_PX[1].toFixed(1)}, vegLeafPx );
      vVegInfo.w = uVegTwigs > 0.5 ? vegCovered : vegSeen;
      vVegTint = uVegDebug > 0.5 ? vegLevelColor( aTrait.w )
        : vegInstanceTint( uVegSurface.x, vegMeshLocal() )
          * ( 1.0 + uVegSurface.x * mix( 0.08, 0.3, vegSeen ) * ( vegMeshLeaf() - 0.5 ) );
      if ( vegMeshGone() || vegCardGone() ) gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 );`,
    );
    shader.vertexShader = v;
    patchLighting(shader, true);
  });
  return material;
}

/** Depth material for shadow meshes. three copies map and alphaTest from the colour material. */
export function createMeshDepthMaterial(
  shared: SharedUniforms,
  manifest: PlantManifest,
): { material: THREE.MeshDepthMaterial; push: { value: number } } {
  const material = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  const uniforms = meshUniforms(shared, manifest);
  const push = uniforms.uVegPush as { value: number };
  patch(material, 'veg-mesh-depth', uniforms, (shader) => {
    let v = shader.vertexShader;
    v = replaceChunk(v, 'common', `${COMMON_VERTEX}${MESH_VERTEX_PARS}`);
    v = replaceChunk(v, 'uv_vertex', MESH_UV);
    v = replaceChunk(v, 'begin_vertex', MESH_PLACE);
    v = replaceChunk(v, 'project_vertex', `${DEPTH_PROJECT}\n      if ( vegMeshGone() ) gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 );`);
    shader.vertexShader = v;
  });
  return { material, push };
}

const DEPTH_PROJECT = /* glsl */ `
vec4 mvPosition = modelViewMatrix * vec4( transformed, 1.0 );
mvPosition.z -= uVegPush;
gl_Position = projectionMatrix * mvPosition;
`;

const VOXEL_PLACE = /* glsl */ `
vec3 transformed = vegPlace( vegVoxelLocal(), vegVoxelFlex(), 0.0 );
`;

/** Uniforms that change when a caster switches level. */
export interface VoxelLevelUniforms {
  uVegCell: { value: number };
  uVegPoint: { value: number };
  uVegPush: { value: number };
  uVegGaps: { value: THREE.Vector2 };
}

function voxelUniforms(
  shared: SharedUniforms,
  manifest: PlantManifest,
  level: PackVoxelLevel,
  gaps: THREE.Vector2,
): UniformMap & VoxelLevelUniforms {
  return {
    ...shared,
    uVegHeight: { value: manifest.heightMm },
    uVegOrigin: { value: new THREE.Vector3(...manifest.voxelOriginMm) },
    uVegCell: { value: level.cellMm },
    uVegPoint: { value: level.sizeScale },
    uVegPush: { value: 0 },
    uVegGaps: { value: gaps },
  };
}

/** Mean roughness of the pack's wood and of its leaves: voxels only know which of the two they are. */
function roughnessByRole(m: PlantManifest): THREE.Vector2 {
  const mean = (wood: boolean) => {
    const of = m.materials.filter((x) => (x.role === 'wood') === wood);
    return of.length ? of.reduce((sum, x) => sum + x.roughness, 0) / of.length : 0.8;
  };
  return new THREE.Vector2(mean(true), mean(false));
}

/** Of the leaf cells of one level: mean linear colour, middle (xyz) and reach (w), in cells. */
function measureCrown(voxels: ArrayBuffer, level: PackVoxelLevel): { colour: THREE.Vector3; crown: THREE.Vector4 } {
  const bytes = new Uint8Array(voxels, level.byteOffset, level.count * VOXEL_STRIDE);
  const c = new THREE.Color();
  const colour = new THREE.Vector3();
  const mid = new THREE.Vector3();
  let square = 0;
  let leaves = 0;
  for (let o = 0; o < bytes.length; o += VOXEL_STRIDE) {
    if (!bytes[o + 7]) continue; // wood
    c.setRGB(bytes[o + 8] / 255, bytes[o + 9] / 255, bytes[o + 10] / 255, THREE.SRGBColorSpace);
    colour.set(colour.x + c.r, colour.y + c.g, colour.z + c.b);
    const [x, y, z] = [bytes[o] + 0.5, bytes[o + 1] + 0.5, bytes[o + 2] + 0.5];
    mid.set(mid.x + x, mid.y + y, mid.z + z);
    square += x * x + y * y + z * z;
    leaves++;
  }
  mid.divideScalar(Math.max(1, leaves));
  // An even ball reaches 1.29 times its mean square distance.
  const reach = 1.29 * Math.sqrt(Math.max(1, square / Math.max(1, leaves) - mid.lengthSq()));
  return { colour: colour.divideScalar(Math.max(1, leaves)), crown: new THREE.Vector4(mid.x, mid.y, mid.z, reach) };
}

export function createVoxelMaterial(
  shared: SharedUniforms,
  manifest: PlantManifest,
  level: PackVoxelLevel,
  voxels: ArrayBuffer,
): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 });
  const across = Math.min(1, level.cellMm / Math.max(2 * manifest.baseRadiusMm, 1));
  const share = level.cellMm / manifest.heightMm;
  const coarse = THREE.MathUtils.smoothstep(share, COARSE_CELL[0], COARSE_CELL[1]);
  const sparse = THREE.MathUtils.smoothstep(share, SPARSE_CELL[0], SPARSE_CELL[1]);
  const { colour, crown } = measureCrown(voxels, level);
  const uniforms: UniformMap = {
    ...voxelUniforms(shared, manifest, level, new THREE.Vector2(...measureGaps(voxels, level, manifest))),
    uVegGain: { value: level.gain },
    uVegSelfSun: { value: manifest.selfSun ?? 1 },
    uVegRough: { value: roughnessByRole(manifest) },
    uVegFacing: { value: new THREE.Vector2(VOXEL_FACING, TRUNK_FACING * across) },
    uVegSoften: { value: new THREE.Vector2(THREE.MathUtils.lerp(COARSE_SOFTEN * coarse, SPARSE_SOFTEN, sparse), SPARSE_COLOUR * sparse) },
    uVegMean: { value: colour },
    uVegCrown: { value: crown },
  };
  patch(material, 'veg-voxel', uniforms, (shader) => {
    let v = shader.vertexShader;
    v = replaceChunk(
      v,
      'common',
      `${COMMON_VERTEX}${VOXEL_VERTEX_PARS}
      uniform float uVegDebug;
      uniform float uVegGain;
      uniform vec2 uVegRough;
      uniform vec2 uVegFacing;
      uniform vec2 uVegSoften; // light of leaf cells, colour of cells in the crown
      uniform vec3 uVegMean;
      uniform vec4 uVegCrown; // middle and reach of the leaf cells, in cells
      varying vec3 vVegTint;
      varying vec4 vVegInfo;

      vec3 vegLinear( vec3 c ) {
        return mix( c / 12.92, pow( ( c + 0.055 ) / 1.055, vec3( 2.4 ) ), step( 0.04045, c ) );
      }`,
    );
    v = replaceChunk(
      v,
      'beginnormal_vertex',
      /* glsl */ `
      // A cell holds surfaces that face many ways, and the viewer sees those that
      // face him. In a wood cell as wide as the trunk the normals cancel and only
      // an up or down rest is left, which says nothing about the bark.
      vec3 objectNormal = vegTurn( vegSigned( aVoxel.y ) );
      float through = float( aVoxel.y >> 24 ) / 255.0;
      float isLeaf = step( 0.002, through );
      vec3 vegToEye = normalize( cameraPosition - aPlace.xyz - vegRel( vegVoxelLocal() ) );
      if ( isLeaf < 0.5 ) objectNormal.z *= 1.0 - uVegFacing.y;
      objectNormal = normalize( objectNormal + vegToEye * ( isLeaf > 0.5 ? uVegFacing.x : uVegFacing.y ) );
      vec3 ball = vegTurn( ( vegVoxelLocal() - uVegOrigin ) / uVegCell - uVegCrown.xyz ) / uVegCrown.w;
      // A bough inside the crown goes with its leaves; the trunk below stays as it is.
      float within = uVegCrown.w > 0.0 ? max( isLeaf, 1.0 - smoothstep( 1.0, 1.2, length( ball ) ) ) : 0.0;
      float soften = uVegSoften.x * within;
      // The crown as a ball, at the point of it before this cell: cells seen through
      // the gaps of others then match them, where dark ones would sparkle.
      ball -= vegToEye * dot( ball, vegToEye );
      ball += vegToEye * sqrt( max( 0.0, 1.0 - dot( ball, ball ) ) );
      objectNormal = normalize( mix( objectNormal, ball + vec3( 0.0, 0.0, 1.0 ), soften ) );
      float open = clamp( 0.55 + 0.12 * ball.z, 0.1, 1.0 ); // the underside sees less sky
      vVegInfo = vec4( vegOpened( mix( float( aVoxel.x >> 24 ) / 255.0, open, soften ) ), through, mix( uVegRough.x, uVegRough.y, isLeaf ), 0.0 );
      uvec3 rgb = uvec3( aVoxel.z, aVoxel.z >> 8, aVoxel.z >> 16 ) & 0xffu;
      vVegTint = uVegDebug > 0.5 ? vegLevelColor( aTrait.w )
        : mix( vegLinear( vec3( rgb ) / 255.0 ), uVegMean, uVegSoften.y * within ) * vegInstanceTint( isLeaf, vegVoxelLocal() ) * uVegGain;`,
    );
    v = replaceChunk(v, 'begin_vertex', VOXEL_PLACE);
    v = replaceChunk(v, 'project_vertex', `#include <project_vertex>\n      vegVoxelSize();`);
    // The middle of a coarse cell can lie inside the trunk it stands for: look
    // the shadow up from the face the lighting is for.
    v = replaceChunk(
      v,
      'worldpos_vertex',
      /* glsl */ `
      #include <worldpos_vertex>
      #ifdef USE_SHADOWMAP
        worldPosition.xyz += objectNormal * ( 0.5 * uVegCell * aPlace.w );
      #endif`,
    );
    shader.vertexShader = v;
    patchLighting(shader, false);
  });
  return material;
}

/** Depth material for shadow voxels; its level may change through the returned uniforms. `gaps`: measured at the finest level, for all. */
export function createVoxelDepthMaterial(
  shared: SharedUniforms,
  manifest: PlantManifest,
  level: PackVoxelLevel,
  gaps: readonly [number, number],
): { material: THREE.MeshDepthMaterial; level: VoxelLevelUniforms } {
  const material = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  const uniforms = voxelUniforms(shared, manifest, level, new THREE.Vector2(...gaps));
  patch(material, 'veg-voxel-depth', uniforms, (shader) => {
    let v = shader.vertexShader;
    v = replaceChunk(v, 'common', `${COMMON_VERTEX}${VOXEL_VERTEX_PARS}`);
    v = replaceChunk(v, 'begin_vertex', VOXEL_PLACE);
    v = replaceChunk(v, 'project_vertex', `${DEPTH_PROJECT}\n      vegVoxelSize();`);
    shader.vertexShader = v;
  });
  return { material, level: uniforms };
}
