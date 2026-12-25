/**
 * Single-frame screen-space reflections for the 3D effects composer. The ray march and the blur are three r169's own
 * `SSRShader` and `SSRBlurShader` (the shaders of `examples/jsm` `SSRPass`),
 * driven by a postprocessing `Pass` instead of `SSRPass` itself, because:
 * - `SSRPass` renders the scene again for its beauty image; this pass reads the
 *   composer's colour (after AO), so one scene render is saved;
 * - `SSRPass` selects whole meshes, but a palette bucket (`solidBatch.ts`) holds
 *   many elements of one material class, so floors cannot be picked by mesh.
 *   Here a G-buffer pass writes, per pixel, the view normal and a
 *   reflectivity, which comes from the material's finish (`finishReflectivity`
 *   in realGloss.ts): polished stone reflects, carpet does not;
 * - the G-buffer has its own 32-bit float depth with glass in it, so a ray
 *   starts on the pane rather than on the room behind it (glass draws without
 *   depth in the main pass), and the depth keeps its precision over a
 *   10 mm..100 m camera range (`SSRPass` uses 16 bits).
 * Lines (fat edges, the grid) and ghosts are left out of the G-buffer; edges
 * still show in the reflections, since the reflected colour is the frame's.
 *
 * Complete on the first frame: nothing accumulates between frames.
 */
import * as THREE from 'three';
import { Pass } from 'postprocessing';
import { SSRShader, SSRBlurShader } from 'three/examples/jsm/shaders/SSRShader.js';
import { CopyShader } from 'three/examples/jsm/shaders/CopyShader.js';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { patchMeshVertex } from './batchMaterials';
import { GLOSS_FROM, GLOSS_TO, GLOSS_UNIFORMS, SPREAD_GLSL, finishReflectivity, isCloth, type Finish } from './realGloss';
import { FLAG_SHOWN } from './solidBatch';
import { isMirrored } from './mirrorHooks';

/** Tunables, in model units (mm). */
export interface SsrSettings {
  /** Reflectivity of up-facing faces while "All floors glossy" is on (0..1). */
  floor: number;
  /** Longest reflected ray, mm. */
  maxDistance: number;
  /** Thickness a depth sample is assumed to have, mm. */
  thickness: number;
  /** Soften the reflections with SSRPass's two blur passes. */
  blur: boolean;
}

export const DEFAULT_SSR: SsrSettings = { floor: 0.5, maxDistance: 12000, thickness: 60, blur: true };

const replaceOnce = (src: string, anchor: string, by: string): string => {
  const i = src.indexOf(anchor);
  if (i < 0 || src.indexOf(anchor, i + anchor.length) >= 0) throw new Error(`ssr shader patch: anchor not found once: ${anchor}`);
  return src.slice(0, i) + by + src.slice(i + anchor.length);
};

/**
 * The brightest a reflected pixel counts, well over sunlit white. The sun's own highlight is far brighter in a few
 * pixels, and one ray that met it left a white fleck on a thin bright edge near it.
 */
const BRIGHTEST = 4;

/**
 * SSRShader as used here: reflectivity read from the G-buffer's alpha scales
 * the reflection (SSRPass only gates on it) and rises towards grazing angles,
 * to a full mirror where the surface is smooth, and a pixel with no hit writes
 * zero (the original leaves the output unwritten, undefined in GLSL). A ray
 * looks at every pixel where it starts, at every second one further on: the
 * blur after it is wider than that.
 */
const ssrFragment = (): string => {
  let s = SSRShader.fragmentShader;
  s = replaceOnce(s, 'void main(){', 'void main(){\n\t\t\tgl_FragColor=vec4(0.0);');
  s = replaceOnce(s, 'i<float(MAX_STEP);i++', 'i<float(MAX_STEP);i+=i<24.?1.:2.');
  s = replaceOnce(s, 'float metalness=texture2D(tMetalness,vUv).r;', 'float metalness=texture2D(tMetalness,vUv).a;');
  s = replaceOnce(s, 'gl_FragColor.xyz=reflectColor.xyz;', `gl_FragColor.xyz=min(reflectColor.xyz,vec3(${BRIGHTEST.toFixed(1)}));`);
  s = replaceOnce(s, 'gl_FragColor.a=op;', 'gl_FragColor.a=op*mix(metalness,metalness>.09?metalness:metalness*11.,pow(1.-clamp(dot(-viewIncidentDir,viewNormal),0.,1.),5.));');
  return s;
};

/** SSRBlurShader without its divide by zero where no reflection landed. */
const blurFragment = (): string =>
  replaceOnce(SSRBlurShader.fragmentShader, ')/a;', ')/max(a,1e-4);');

/** A ray-march bound; the loop stops at the ray's own pixel length first. */
const MAX_STEP = 4096;

/**
 * A face reflects as its material's finish says. The upward faces of a solid
 * also take the "All floors glossy" strength; glass and the ground do not.
 */
type GbufKind = 'solid' | 'glass' | 'ground';
const MASK: Record<GbufKind, string> = {
  solid: 'max( ssrStrength, ssrFloor * smoothstep( 0.9, 0.98, ssrWorldN.z ) )',
  glass: 'ssrStrength',
  ground: 'ssrStrength',
};

const finishOf = (m: THREE.MeshStandardMaterial): Finish =>
  (m.userData.finish as Finish | undefined) ?? { roughness: m.roughness, metalness: m.metalness, opacity: m.transparent ? m.opacity : 1 };

/**
 * The roughness image of a pane, or null. It says where the pane is smooth and
 * where it is frosted, so there the reflection follows it, pixel by pixel.
 */
export const paneRoughness = (src: THREE.Material): THREE.Texture | null => {
  const m = src as THREE.MeshStandardMaterial;
  return m.isMeshStandardMaterial && m.transparent && finishOf(m).opacity < 1 && !isCloth(finishOf(m)) ? m.roughnessMap : null;
};

/** The reflectivity of a drawn material: of the finish its bucket or solid carries, else of its own values; of a pane with a roughness image, where that is smooth. One that mirrors by plane already holds its reflection. */
export const strengthOf = (src: THREE.Material): number => {
  if (isMirrored(src)) return 0;
  const m = src as THREE.MeshStandardMaterial;
  if (!m.isMeshStandardMaterial && !src.userData.finish) return 0;
  return finishReflectivity(paneRoughness(src) ? { ...finishOf(m), roughness: 0 } : finishOf(m));
};

/** Scales the reflectivity of a pane by its roughness image, as {@link finishReflectivity} does with a number. */
export const patchPaneRoughness = (sh: { uniforms: Record<string, THREE.IUniform>; vertexShader: string; fragmentShader: string }, map: THREE.Texture, roughness: { value: number }): void => {
  sh.uniforms.ssrRoughMap = { value: map };
  sh.uniforms.ssrRoughUv = { value: map.matrix };
  sh.uniforms.ssrRough = roughness;
  sh.vertexShader = replaceOnce(sh.vertexShader, 'void main() {', 'varying vec2 vSsrUv;\nuniform mat3 ssrRoughUv;\nvoid main() {\n\tvSsrUv = ( ssrRoughUv * vec3( uv, 1.0 ) ).xy;');
  sh.fragmentShader = replaceOnce(sh.fragmentShader, 'void main() {', 'varying vec2 vSsrUv;\nuniform sampler2D ssrRoughMap;\nuniform float ssrRough;\nvoid main() {');
  sh.fragmentShader = replaceOnce(
    sh.fragmentShader,
    'gl_FragColor = vec4( packNormalToRGB( normal ), ssrMask );',
    `ssrMask *= 1.0 - smoothstep( ${GLOSS_FROM}, ${GLOSS_TO}, ssrRough * texture2D( ssrRoughMap, vSsrUv ).g );
	gl_FragColor = vec4( packNormalToRGB( normal ), ssrMask );`,
  );
};

const DEBUG_VIEWS = ['off', 'mask', 'normals', 'reflections'] as const;
export type DebugView = (typeof DEBUG_VIEWS)[number];

type Swapped = { obj: THREE.Mesh; material: THREE.Material | THREE.Material[] };

export class SsrReflectPass extends Pass {
  readonly settings: SsrSettings;
  private readonly sceneRef: THREE.Scene;
  private readonly gbuffer: THREE.WebGLRenderTarget;
  private readonly ssrTarget: THREE.WebGLRenderTarget;
  private readonly blurA: THREE.WebGLRenderTarget;
  private readonly blurB: THREE.WebGLRenderTarget;
  private readonly ssrMaterial: THREE.ShaderMaterial;
  private readonly blurMaterial1: THREE.ShaderMaterial;
  private readonly blurMaterial2: THREE.ShaderMaterial;
  private readonly copyBase: THREE.ShaderMaterial;
  private readonly copyBlend: THREE.ShaderMaterial;
  private readonly quad = new FullScreenQuad();
  private readonly floorUniform = { value: DEFAULT_SSR.floor };
  /** One G-buffer material per source material (a bucket's palette is a uniform of its material). */
  private readonly gbufMaterials = new WeakMap<THREE.Material, Partial<Record<GbufKind, { m: THREE.Material; strength: { value: number }; roughness: { value: number } }>>>();
  private readonly made: THREE.Material[] = [];
  private readonly swapped: Swapped[] = [];
  private readonly hidden: THREE.Object3D[] = [];
  private readonly clearColor = new THREE.Color();
  /** Dev: show the reflectivity mask, the normals or the reflections alone instead of the frame. */
  debugView: DebugView = 'off';
  private readonly debugMaterial = new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: null }, view: { value: 0 } },
    vertexShader: CopyShader.vertexShader,
    fragmentShader: `
      uniform sampler2D tDiffuse;
      uniform int view;
      varying vec2 vUv;
      void main() {
        vec4 t = texture2D( tDiffuse, vUv );
        if ( view == 1 ) gl_FragColor = vec4( vec3( t.a ), 1.0 );
        else if ( view == 2 ) gl_FragColor = vec4( t.rgb, 1.0 );
        else gl_FragColor = vec4( t.rgb * t.a, 1.0 );
      }`,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });

  constructor(scene: THREE.Scene, camera: THREE.Camera, settings: Partial<SsrSettings> = {}) {
    super('SsrReflectPass', scene, camera);
    this.sceneRef = scene;
    this.settings = { ...DEFAULT_SSR, ...settings };
    this.needsSwap = true;

    const depthTexture = new THREE.DepthTexture(1, 1, THREE.FloatType);
    depthTexture.minFilter = THREE.NearestFilter;
    depthTexture.magFilter = THREE.NearestFilter;
    this.gbuffer = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
      depthTexture,
    });
    const colourTarget = () =>
      new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
    this.ssrTarget = colourTarget();
    this.blurA = colourTarget();
    this.blurB = colourTarget();

    this.ssrMaterial = new THREE.ShaderMaterial({
      name: 'SsrReflect',
      defines: { ...SSRShader.defines, MAX_STEP, SELECTIVE: true },
      uniforms: THREE.UniformsUtils.clone(SSRShader.uniforms),
      vertexShader: SSRShader.vertexShader,
      fragmentShader: ssrFragment(),
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });
    this.ssrMaterial.uniforms.tNormal.value = this.gbuffer.texture;
    this.ssrMaterial.uniforms.tMetalness.value = this.gbuffer.texture;
    this.ssrMaterial.uniforms.tDepth.value = this.gbuffer.depthTexture;

    const blur = (src: THREE.Texture) => {
      const m = new THREE.ShaderMaterial({
        uniforms: THREE.UniformsUtils.clone(SSRBlurShader.uniforms),
        vertexShader: SSRBlurShader.vertexShader,
        fragmentShader: blurFragment(),
        blending: THREE.NoBlending,
        depthTest: false,
        depthWrite: false,
      });
      m.uniforms.tDiffuse.value = src;
      return m;
    };
    this.blurMaterial1 = blur(this.ssrTarget.texture);
    this.blurMaterial2 = blur(this.blurA.texture);

    const copy = (blending: THREE.Blending) =>
      new THREE.ShaderMaterial({
        uniforms: THREE.UniformsUtils.clone(CopyShader.uniforms),
        vertexShader: CopyShader.vertexShader,
        fragmentShader: CopyShader.fragmentShader,
        blending,
        transparent: blending !== THREE.NoBlending,
        depthTest: false,
        depthWrite: false,
      });
    this.copyBase = copy(THREE.NoBlending);
    this.copyBlend = copy(THREE.NormalBlending);
  }

  override setSize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    for (const t of [this.gbuffer, this.ssrTarget, this.blurA, this.blurB]) t.setSize(w, h);
    this.ssrMaterial.uniforms.resolution.value.set(w, h);
    this.blurMaterial1.uniforms.resolution.value.set(w, h);
    this.blurMaterial2.uniforms.resolution.value.set(w, h);
  }

  /** The G-buffer material standing in for `src`: view normal in rgb, reflectivity in alpha. */
  private gbufMaterial(src: THREE.Material, kind: GbufKind): THREE.Material {
    let byKind = this.gbufMaterials.get(src);
    if (!byKind) this.gbufMaterials.set(src, (byKind = {}));
    const cached = byKind[kind];
    if (cached) {
      cached.strength.value = strengthOf(src);
      cached.roughness.value = (src as THREE.MeshStandardMaterial).roughness;
      return cached.m;
    }
    const palette = src.userData.batchPalette as THREE.Texture | undefined;
    const m = new THREE.MeshNormalMaterial({ side: src.side });
    m.polygonOffset = src.polygonOffset;
    m.polygonOffsetFactor = src.polygonOffsetFactor;
    m.polygonOffsetUnits = src.polygonOffsetUnits;
    // Not OPAQUE, so the shader keeps the alpha it writes; nothing blends.
    m.transparent = true;
    m.blending = THREE.NoBlending;
    m.depthWrite = true;
    const floor = this.floorUniform;
    const strength = { value: strengthOf(src) };
    const roughness = { value: (src as THREE.MeshStandardMaterial).roughness };
    const rough = paneRoughness(src);
    m.onBeforeCompile = (sh) => {
      sh.uniforms.ssrFloor = floor;
      sh.uniforms.ssrStrength = strength;
      if (palette) {
        sh.uniforms.batchPalette = { value: palette };
        sh.vertexShader = patchMeshVertex(sh.vertexShader, FLAG_SHOWN, false);
      }
      sh.fragmentShader = replaceOnce(
        sh.fragmentShader,
        'uniform float opacity;',
        `uniform float opacity;\nuniform float ssrFloor;\nuniform float ssrStrength;\n${SPREAD_GLSL}`,
      );
      // +Z is the model's up.
      sh.fragmentShader = replaceOnce(
        sh.fragmentShader,
        'gl_FragColor = vec4( packNormalToRGB( normal ), diffuseColor.a );',
        `vec3 ssrWorldN = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
	// One ray cannot speak for a pixel in which the face turns: there the reflection fades as it does on a rougher face.
	float ssrMask = ${MASK[kind]} * ( 1.0 - smoothstep( ${GLOSS_FROM}, ${GLOSS_TO}, surfWiden( 0.0, surfTurn( normal ) ) ) );
	gl_FragColor = vec4( packNormalToRGB( normal ), ssrMask );`,
      );
      if (rough) patchPaneRoughness(sh, rough, roughness);
    };
    m.customProgramCacheKey = () => `ssr-gbuf-${palette ? 'batch' : 'plain'}-${kind}${rough ? '-rough' : ''}`;
    byKind[kind] = { m, strength, roughness };
    this.made.push(m);
    return m;
  }

  /** Swap every face mesh to its G-buffer material; hide lines, sprites and ghosts. */
  private prepareScene(): void {
    this.sceneRef.traverseVisible((o) => {
      const mesh = o as THREE.Mesh & { isLine2?: boolean; isLineSegments2?: boolean };
      // `ssr: 'skip'`: its own shader places it, so it cannot wear another material.
      if (o.userData.ssr === 'skip') {
        this.hidden.push(o);
        return;
      }
      if (!mesh.isMesh || mesh.isLine2 || mesh.isLineSegments2 || Array.isArray(mesh.material)) {
        if ((o as THREE.Line).isLine || (o as THREE.Points).isPoints || (o as THREE.Sprite).isSprite || mesh.isLineSegments2 || mesh.isLine2) {
          this.hidden.push(o);
        } else if (mesh.isMesh) {
          this.hidden.push(o); // multi-material meshes: none in the 3D view today
        }
        return;
      }
      const src = mesh.material as THREE.Material;
      const key = src.customProgramCacheKey?.();
      const opacity = (src as THREE.MeshStandardMaterial).opacity ?? 1;
      // The sky, ghosts (member focus) and near-invisible faces stay out.
      const lit = (src as THREE.MeshStandardMaterial).isMeshStandardMaterial === true;
      if (mesh.userData.notModel || mesh.userData.ssr === 'skip' || key === 'batch-ghost' || (src.transparent && opacity < 0.2 && !src.userData.finish) || src.colorWrite === false) {
        this.hidden.push(o);
        return;
      }
      const seeThrough = src.transparent && opacity < 0.95;
      // See-through helpers (reference planes, previews) are not glass: they stay out.
      if (seeThrough && !lit) {
        this.hidden.push(o);
        return;
      }
      const kind: GbufKind = mesh.userData.ssr === 'ground' ? 'ground' : mesh.userData.batch === 'glass' || seeThrough ? 'glass' : 'solid';
      this.swapped.push({ obj: mesh, material: mesh.material });
      mesh.material = this.gbufMaterial(src, kind);
    });
    for (const o of this.hidden) o.visible = false;
  }

  private restoreScene(): void {
    for (const s of this.swapped) s.obj.material = s.material;
    for (const o of this.hidden) o.visible = true;
    this.swapped.length = 0;
    this.hidden.length = 0;
  }

  private drawQuad(renderer: THREE.WebGLRenderer, material: THREE.Material, target: THREE.WebGLRenderTarget | null): void {
    this.quad.material = material;
    renderer.setRenderTarget(target);
    this.quad.render(renderer);
  }

  override render(
    renderer: THREE.WebGLRenderer,
    inputBuffer: THREE.WebGLRenderTarget,
    outputBuffer: THREE.WebGLRenderTarget,
  ): void {
    const camera = this.camera as THREE.PerspectiveCamera;
    const s = this.settings;
    this.floorUniform.value = s.floor * GLOSS_UNIFORMS.realFloorGloss.value;

    // 1. G-buffer: normals, reflectivity, depth (glass included, lines out).
    const background = this.sceneRef.background;
    const autoClear = renderer.autoClear;
    const clearAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this.clearColor);
    this.sceneRef.background = null;
    this.prepareScene();
    try {
      renderer.setRenderTarget(this.gbuffer);
      renderer.setClearColor(0x000000, 0);
      renderer.autoClear = false;
      renderer.clear(true, true, false);
      renderer.render(this.sceneRef, camera);
    } finally {
      this.restoreScene();
      this.sceneRef.background = background;
      renderer.setClearColor(this.clearColor, clearAlpha);
      renderer.autoClear = autoClear;
    }

    // 2. Ray march (SSRShader), reading the colour the composer has so far.
    const u = this.ssrMaterial.uniforms;
    u.tDiffuse.value = inputBuffer.texture;
    u.opacity.value = 1;
    u.maxDistance.value = s.maxDistance;
    u.thickness.value = s.thickness;
    u.cameraNear.value = camera.near;
    u.cameraFar.value = camera.far;
    u.cameraProjectionMatrix.value.copy(camera.projectionMatrix);
    u.cameraInverseProjectionMatrix.value.copy(camera.projectionMatrixInverse);
    const perspective = !!camera.isPerspectiveCamera;
    if (this.ssrMaterial.defines.PERSPECTIVE_CAMERA !== perspective) {
      this.ssrMaterial.defines.PERSPECTIVE_CAMERA = perspective;
      this.ssrMaterial.needsUpdate = true;
    }
    this.drawQuad(renderer, this.ssrMaterial, this.ssrTarget);

    // 3. SSRPass's blur, then the reflections over the frame.
    let reflections = this.ssrTarget.texture;
    if (s.blur) {
      this.drawQuad(renderer, this.blurMaterial1, this.blurA);
      this.drawQuad(renderer, this.blurMaterial2, this.blurB);
      reflections = this.blurB.texture;
    }
    const target = this.renderToScreen ? null : outputBuffer;
    if (this.debugView !== 'off') {
      this.debugMaterial.uniforms.tDiffuse.value = this.debugView === 'reflections' ? reflections : this.gbuffer.texture;
      this.debugMaterial.uniforms.view.value = DEBUG_VIEWS.indexOf(this.debugView);
      this.drawQuad(renderer, this.debugMaterial, target);
      return;
    }
    this.copyBase.uniforms.tDiffuse.value = inputBuffer.texture;
    this.drawQuad(renderer, this.copyBase, target);
    this.copyBlend.uniforms.tDiffuse.value = reflections;
    this.drawQuad(renderer, this.copyBlend, target);
  }

  override dispose(): void {
    for (const t of [this.gbuffer, this.ssrTarget, this.blurA, this.blurB]) t.dispose();
    for (const m of [this.ssrMaterial, this.blurMaterial1, this.blurMaterial2, this.copyBase, this.copyBlend, this.debugMaterial, ...this.made]) m.dispose();
    this.quad.dispose();
    super.dispose();
  }
}
