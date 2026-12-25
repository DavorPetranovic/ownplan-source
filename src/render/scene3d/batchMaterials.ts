/**
 * Materials of the palette buckets (incremental scale stage 9, design section 5
 * "Element to paint"). No React.
 *
 * Every bucket vertex (face) or segment (edge) carries its slot's palette
 * index; the bucket's palette texture holds per slot the linear RGB colour and
 * a flag (`solidBatch.ts` FLAG_*). Three patches read it:
 * - (a) MeshStandardMaterial: the slot colour replaces the `diffuse` uniform;
 *   a slot not shown (hidden, ghost, dead) is moved outside the clip volume,
 *   so its triangles are clipped. The bucket's custom depth material (shadow
 *   pass) drops the same slots, so a hidden or ghosted solid casts no shadow.
 * - (b) LineMaterial (the fat edge lines, three-stdlib as drei's `<Line>`):
 *   the slot colour replaces `diffuse`; non-shown segments are clipped.
 * - (c) the ghost pass: a MeshBasicMaterial with SolidMesh's ghost look that
 *   draws only the slots flagged ghost.
 * The rest of each material is what SolidMesh (faces) and drei `<Line>`
 * (edges) set, so a shown slot draws the pixels its own mesh drew.
 */
import * as THREE from 'three';
import { LineMaterial } from 'three-stdlib';
import { COLORS } from '../edgeStyle';
import { FLAG_GHOST, FLAG_SHOWN, PALETTE_WIDTH, type FaceBucketOut, type FaceClass, type EdgeBucketOut } from './solidBatch';
import { finishPatch, finishUniforms, GLOSS_UNIFORMS, patchBehind, registerToneEdge } from './realGloss';
import { drawMaps, type DrawnMaps } from './materialMapSet';
import { CLEAR_COAT_ROUGHNESS } from '@core/index';

/** Object Editor member focus ghost opacity (SolidMesh's GHOST_OPACITY). */
export const GHOST_OPACITY = 0.15;

const VERTEX_ANCHOR = '#include <clipping_planes_vertex>';
const COMMON_ANCHOR = '#include <common>';
const DIFFUSE_LINE = 'vec4 diffuseColor = vec4( diffuse, opacity );';

const fetchPalette = (slotExpr: string, show: number, setColor: boolean) => `
	{
		int batchI = int( ${slotExpr} + 0.5 );
		vec4 batchP = texelFetch( batchPalette, ivec2( batchI % ${PALETTE_WIDTH}, batchI / ${PALETTE_WIDTH} ), 0 );
		${setColor ? 'vBatchColor = batchP.rgb;' : ''}
		if ( abs( batchP.a - ${show.toFixed(1)} ) > 0.5 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
	}`;

const replaceOnce = (src: string, anchor: string, by: string): string => {
  const i = src.indexOf(anchor);
  if (i < 0 || src.indexOf(anchor, i + anchor.length) >= 0) throw new Error(`batch shader patch: anchor not found once: ${anchor}`);
  return src.slice(0, i) + by + src.slice(i + anchor.length);
};

/** Vertex shader of a mesh material (standard, basic, depth): palette fetch and clip. */
export const patchMeshVertex = (src: string, show: number, setColor: boolean): string => {
  let s = replaceOnce(
    src,
    COMMON_ANCHOR,
    `${COMMON_ANCHOR}\nattribute float batchSlot;\nuniform highp sampler2D batchPalette;\n${setColor ? 'varying vec3 vBatchColor;\n' : ''}`,
  );
  s = replaceOnce(s, VERTEX_ANCHOR, `${VERTEX_ANCHOR}${fetchPalette('batchSlot', show, setColor)}`);
  return s;
};

/** Fragment shader of a mesh material: the slot colour replaces `diffuse`. */
export const patchMeshFragment = (src: string): string => {
  let s = replaceOnce(src, COMMON_ANCHOR, `${COMMON_ANCHOR}\nvarying vec3 vBatchColor;\n`);
  s = replaceOnce(s, DIFFUSE_LINE, 'vec4 diffuseColor = vec4( vBatchColor, opacity );');
  return s;
};

/** LineMaterial vertex shader: palette fetch and clip per segment. */
export const patchLineVertex = (src: string): string => {
  let s = replaceOnce(
    src,
    'attribute vec3 instanceEnd;',
    'attribute vec3 instanceEnd;\nattribute float instanceSlot;\nuniform highp sampler2D batchPalette;\nvarying vec3 vBatchColor;',
  );
  s = replaceOnce(s, 'gl_Position = clip;', `gl_Position = clip;${fetchPalette('instanceSlot', FLAG_SHOWN, true)}`);
  return s;
};

/** LineMaterial fragment shader: the slot colour replaces `diffuse`. */
export const patchLineFragment = (src: string): string => {
  let s = replaceOnce(src, 'uniform vec3 diffuse;', 'uniform vec3 diffuse;\nvarying vec3 vBatchColor;');
  s = replaceOnce(s, 'vec4 diffuseColor = vec4( diffuse, alpha );', 'vec4 diffuseColor = vec4( vBatchColor, alpha );');
  return s;
};

/** What a face material reads of a bucket: its class and its palette (a face bucket or an instanced class, stage 16). */
export type PaletteLook = Pick<FaceBucketOut, 'look' | 'palette'>;

type Shader = { uniforms: Record<string, THREE.IUniform>; vertexShader: string; fragmentShader: string };

const usePalette = <M extends THREE.Material>(m: M, palette: THREE.Texture, key: string, patch: (sh: Shader) => void): M => {
  m.onBeforeCompile = (sh) => {
    sh.uniforms.batchPalette = { value: palette };
    patch(sh as unknown as Shader);
  };
  // One program per patch (every bucket shares it); the palette is a uniform.
  m.customProgramCacheKey = () => key;
  m.userData.batchPalette = palette;
  return m;
};

/** The flat face material props SolidMesh gives an untextured, unselected solid of this class. */
export const batchedFaceMaterialProps = (look: FaceClass) => {
  const transparent = look.opacity < 1;
  return {
    map: null,
    alphaTest: 0,
    // The colour comes from the palette; the uniform is not read.
    color: '#ffffff',
    emissive: '#000000',
    emissiveIntensity: 0,
    side: THREE.DoubleSide,
    metalness: look.metalness,
    roughness: look.roughness,
    transparent,
    opacity: transparent ? Math.max(0, look.opacity) : 1,
    depthWrite: !transparent,
    polygonOffset: look.polygonOffset,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  };
};

/**
 * (a) The main pass of a face bucket. `maps`: the material images of a class
 * that has them (v116, v122), sampled at the bucket's `uv`; the colour image is
 * multiplied over the slot colour by three's own map code (such a slot's colour
 * is white, or its renovation tint). A clear coat makes it three's physical
 * material, which has the same shader source.
 */
export const makeFaceMaterial = (out: PaletteLook, maps: DrawnMaps | null = null): THREE.MeshStandardMaterial => {
  const p = batchedFaceMaterialProps(out.look);
  const props = { ...p, color: new THREE.Color(p.color), emissive: new THREE.Color(p.emissive) };
  const { surface } = out.look;
  const m = surface?.clearCoat
    ? new THREE.MeshPhysicalMaterial({ ...props, clearcoat: surface.clearCoat, clearcoatRoughness: surface.clearCoatRoughness ?? CLEAR_COAT_ROUGHNESS })
    : new THREE.MeshStandardMaterial(props);
  if (maps) Object.assign(m, drawMaps(maps));
  const finish = finishPatch(finishUniforms(out.look));
  usePalette(m, out.palette, 'batch-face', (sh) => {
    sh.vertexShader = patchMeshVertex(sh.vertexShader, FLAG_SHOWN, true);
    sh.fragmentShader = patchMeshFragment(sh.fragmentShader);
    finish(sh);
  });
  // What the reflection effect reads (ssrReflectPass.ts).
  m.userData.finish = out.look;
  return m;
};

/** Draw order of a glass tint: after the opaque faces, before the glass itself. */
export const TINT_ORDER = 0.9;

/** How a tinted pane darkens what is behind it: multiplied by its colour, once per solid (front faces). */
export const tintMaterialProps = {
  transparent: true,
  blending: THREE.MultiplyBlending,
  premultipliedAlpha: true,
  depthWrite: false,
  toneMapped: false,
  side: THREE.FrontSide,
} as const;

/** `onBeforeCompile` of a tint: behind a cloth it darkens what the cloth then covers (clothLayers.ts). */
export const tintPatch = (sh: { uniforms: Record<string, THREE.IUniform>; fragmentShader: string }): void => {
  Object.assign(sh.uniforms, { surfBehind: GLOSS_UNIFORMS.surfBehind, surfClothDepth: GLOSS_UNIFORMS.surfClothDepth });
  sh.fragmentShader = patchBehind(sh.fragmentShader);
};

/** (d) The tint pass of a see-through bucket whose material has a tint. */
export const makeTintMaterial = (out: PaletteLook, tint: number): THREE.MeshBasicMaterial => {
  const m = new THREE.MeshBasicMaterial({ ...tintMaterialProps });
  return usePalette(m, out.palette, 'batch-tint', (sh) => {
    sh.uniforms.batchTint = { value: tint };
    sh.vertexShader = patchMeshVertex(sh.vertexShader, FLAG_SHOWN, true);
    sh.fragmentShader = replaceOnce(
      patchMeshFragment(sh.fragmentShader),
      'vec4 diffuseColor = vec4( vBatchColor, opacity );',
      'vec4 diffuseColor = vec4( mix( vec3( 1.0 ), vBatchColor, batchTint ), 1.0 );',
    ).replace('varying vec3 vBatchColor;', () => 'varying vec3 vBatchColor;\nuniform float batchTint;');
    tintPatch(sh);
  });
};

/** (a) The shadow pass of a face bucket: three's depth material, dropping non-shown slots. */
export const makeDepthMaterial = (out: PaletteLook): THREE.MeshDepthMaterial => {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  return usePalette(m, out.palette, 'batch-depth', (sh) => {
    sh.vertexShader = patchMeshVertex(sh.vertexShader, FLAG_SHOWN, false);
  });
};

/** (c) The ghost pass: SolidMesh's ghost look, only the ghost slots. */
export const makeGhostMaterial = (out: PaletteLook): THREE.MeshBasicMaterial => {
  const m = new THREE.MeshBasicMaterial({
    color: new THREE.Color(COLORS.gridMajor),
    transparent: true,
    opacity: GHOST_OPACITY,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  return usePalette(m, out.palette, 'batch-ghost', (sh) => {
    sh.vertexShader = patchMeshVertex(sh.vertexShader, FLAG_GHOST, false);
  });
};

/** (b) The fat edge lines of an edge bucket (drei `<Line segments>` defaults, palette colour). */
export const makeEdgeMaterial = (out: EdgeBucketOut, width: number, height: number): LineMaterial => {
  const m = new LineMaterial();
  m.color = new THREE.Color('#ffffff');
  m.linewidth = out.look.width;
  m.vertexColors = false;
  m.dashed = false;
  m.transparent = false;
  m.resolution.set(width, height);
  delete (m.defines as Record<string, unknown>).USE_DASH;
  usePalette(m, out.palette, 'batch-edge', (sh) => {
    sh.vertexShader = patchLineVertex(sh.vertexShader);
    sh.fragmentShader = patchLineFragment(sh.fragmentShader);
  });
  registerToneEdge(m);
  return m;
};
