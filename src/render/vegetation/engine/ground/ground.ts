/**
 * Ground surfaces for planting scenes: lawn, meadow, bed, gravel, paving. A
 * standard three material with its colour and fine relief replaced, so sun
 * shadow, sky light, fog, tone mapping and output colour stay three's.
 */
import * as THREE from 'three';
import { carpetOf, carpetTexture, type GroundKind } from './carpet';
import { addLift } from '../materials/lift';
import type { ContactShade } from './contactShade';
import {
  COLOUR_GLSL, DENSITY_GLSL, FIELD_GLSL, GRASS_LEAN, GRASS_SHINE, HASH_GLSL, LIGHT_GLSL, SHADE_APPLY_GLSL, SHADE_GLSL, SKY_GLSL, SOFT_SHADOW_GLSL, THROUGH_GLSL, UNDER_GLSL,
  createGrassLod, createGrassLook, createShadeUniforms, setShade, type GrassLod, type GrassLook,
} from './look';
import { toPolygon, type Area } from './polygon';

export type { GroundKind } from './carpet';

type Rgb = [number, number, number];

export interface GroundOptions {
  kind: GroundKind;
  /** Flat outline to build a mesh from. Leave out to use the material on your own terrain mesh. */
  area?: Area;
  holes?: readonly Area[];
  /** Level of the flat mesh, mm. */
  z?: number;
  /** The grass standing on this ground: shares its colours and its distances. */
  grass?: { look: GrassLook; lod: GrassLod };
  look?: GrassLook;
  /** Two linear albedos the pieces of a bed, gravel or paving vary between. */
  colours?: [Rgb, Rgb];
  /**
   * The mesh reaches beyond the outline, and the field of the look cuts it: the
   * edge frays over the softness of the look, strand by strand.
   */
  frayed?: boolean;
}

export interface Ground {
  readonly material: THREE.MeshStandardMaterial;
  /** Take the scene's cheap shadow look-up, for a weak graphics card. */
  setQuickShadow(on: boolean): void;
  /** Present when an area was given. Receives shadow, casts none. */
  readonly mesh: THREE.Mesh | null;
  /**
   * Place among surfaces that lie in one plane, 0 = lowest: it wins over those
   * below it and over the terrain. By distance alone: an offset that grows with
   * the slope would bring far ground, seen at a low angle, before what stands on it.
   */
  setLayer(n: number): void;
  /** `direct` = share of the shade that also dims the sun: 0 where a shadow map covers the plants. */
  setContactShade(shade: ContactShade | null, direct?: number): void;
  dispose(): void;
}

const FLAT: Record<'bed' | 'gravel' | 'paving', [Rgb, Rgb]> = {
  bed: [[0.066, 0.043, 0.028], [0.132, 0.088, 0.057]],
  gravel: [[0.25, 0.215, 0.17], [0.4, 0.37, 0.32]],
  paving: [[0.33, 0.315, 0.285], [0.37, 0.35, 0.32]],
};

/** How strongly the carpet shows (tone, relief), per surface. */
const CARPET: Record<GroundKind, [number, number]> = {
  lawn: [0.85, 0.5],
  meadow: [0.8, 0.5],
  bed: [1, 1],
  gravel: [1, 1],
  paving: [1, 1],
};

/**
 * How much nearer to the eye each layer counts, as a share of its distance.
 * The depth buffer is the finer the closer, so close by a small part of it is
 * enough: a step between two layers wider than a pixel reads as a ledge, and
 * the shade of corners draws it as a row of black specks.
 * Plain faces go by the same measure (../../groundMesh.ts).
 */
const LAYER_PULL = 0.00015;
const PULL_GLSL = /* glsl */ `
{
  float pull = uVgPull * clamp(length(mvPosition.xyz) / 100000.0, 0.08, 1.0);
  vec4 nearer = projectionMatrix * vec4(mvPosition.xyz * (1.0 - pull), 1.0);
  gl_Position.z = nearer.z * gl_Position.w / nearer.w;
}
`;

const FRAGMENT_PARS = /* glsl */ `
varying vec3 vVgWorld;
uniform sampler2D uVgCarpet;
uniform float uVgCarpetSize;
uniform vec2 uVgCarpetShow;
uniform vec3 uVgColA;
uniform vec3 uVgColB;
uniform vec4 uVgLod;
uniform float uVgPx;
uniform float uVgBlades;
${HASH_GLSL}
${FIELD_GLSL}
#ifdef VG_GRASS
${COLOUR_GLSL}
${DENSITY_GLSL}
#endif
${SHADE_GLSL}
// Two turned copies of the carpet, swapped by noise: no repeat to see.
vec4 vgCarpet(vec2 p) {
  vec2 uv = p / uVgCarpetSize;
  vec4 a = texture2D(uVgCarpet, uv);
  mat2 turn = mat2(0.7986, 0.6018, -0.6018, 0.7986);
  vec4 b = texture2D(uVgCarpet, turn * uv * 0.91 + vec2(0.37, 0.71));
  b.ba = transpose(turn) * (b.ba - 0.5) + 0.5;
  float k = smoothstep(0.42, 0.58, vgNoise(p / (uVgCarpetSize * 0.8), 77u));
  return mix(a, b, k);
}
// Fallen leaves: colour and how much of the ground they cover. spot = size of a pixel there, mm.
vec4 vgLitter(vec2 p, float share, float spot) {
  vec4 sum = vec4(0.0);
  for (int k = 0; k < 2; k++) {
    float size = k == 0 ? 74.0 : 103.0;
    vec2 g = (k == 0 ? p : vec2(0.7 * p.x - 0.71 * p.y, 0.71 * p.x + 0.7 * p.y)) / size;
    vec2 i = floor(g);
    uvec3 key = vgPcg(uvec3(uvec2(ivec2(i)), 4711u + uint(k)));
    vec3 h = vgUnit(key);
    vec3 m = vgUnit(vgPcg(key));
    vec2 f = g - i - 0.5 - (h.xy - 0.5) * 0.4;
    float turn = h.z * 6.2831853;
    f = vec2(cos(turn) * f.x + sin(turn) * f.y, cos(turn) * f.y - sin(turn) * f.x);
    // Pointed at one end, lobed along its sides.
    float along = clamp(f.x / 0.6 + 0.5, 0.0, 1.0);
    float wide = 0.2 * sqrt(along) * (1.0 - along * along) * 2.0 * (1.0 + 0.25 * sin(along * 22.0 + m.y * 6.0));
    float a = step(m.x, share) * clamp((wide - abs(f.y)) * size / max(spot, 1.0) + 0.5, 0.0, 1.0);
    float mean = share * 0.16;
    float gone = smoothstep(0.1, 0.35, spot / size);
    vec3 c = mix(vec3(0.20, 0.125, 0.06), vec3(0.33, 0.24, 0.11), m.y) * mix(0.6, 1.15, m.z) * (0.85 + 0.3 * step(0.0, f.y));
    c = mix(c, vec3(0.25, 0.175, 0.085), gone);
    a = mix(a, mean, gone);
    sum = vec4(mix(sum.rgb, c, a), max(sum.a, a));
  }
  return sum;
}
`;

const FRAGMENT_COLOUR = /* glsl */ `
#ifdef VG_FRAYED
// Beyond the furthest strand of the fringe (below) there is nothing to work out.
float vgOver = vgFieldAt(vVgWorld.xy).x;
if (vgOver < -1.1 * min(uVgWear.w, 1600.0) - 2.0 * length(fwidth(vVgWorld.xy))) discard;
#endif
vec4 vgTex = vgCarpet(vVgWorld.xy);
vec3 vgToEye = cameraPosition - vVgWorld;
float vgDist = length(vgToEye);
vgToEye /= vgDist;
float vgTone = mix(1.0, vgTex.r * 2.0, uVgCarpetShow.x);
#ifdef VG_GRASS
{
  vec3 c = vgGrassColour(vVgWorld.xy, vgFoot(vgDist, uVgPx, vgToEye.z), vgToEye);
  // Between standing blades the ground is the dark base of the sward. Where the
  // blades are too thin to cover it, it shows its own strands.
  float spot = vgDist * uVgPx;
  vec2 field = vgFieldAt(vVgWorld.xy);
  float bare = vgBare(vVgWorld.xy, field);
  float under = uVgBlades * (1.0 - smoothstep(uVgLod.z, uVgLod.w, vgDist)) * smoothstep(0.15, 0.95, vgKept(uVgTall.z, vgDist, spot)) * (1.0 - 0.85 * bare) * smoothstep(0.0, 1.0, field.x / uVgWear.w);
  // Straw and fresh strands, around the same mean.
  vec3 strand = mix(vec3(0.92, 1.0, 0.94), vec3(1.08, 1.0, 1.06), vgTex.g);
  // Past the pixel limit of the carpet, the same strands as tufts and then as
  // clumps: the grain stays as fine as the picture can show.
  float px = spot;
  vec2 q = vVgWorld.xy / uVgCarpetSize;
  float tufts = texture2D(uVgCarpet, mat2(0.9553, 0.2955, -0.2955, 0.9553) * q / 5.3).r * 2.0 - 1.0;
  float clumps = texture2D(uVgCarpet, mat2(0.6216, -0.7833, 0.7833, 0.6216) * q / 23.0).r * 2.0 - 1.0;
  vgTone *= 1.0 + VG_GRAIN * (tufts * smoothstep(2.0, 9.0, px) + 0.45 * clumps * smoothstep(9.0, 40.0, px));
  diffuseColor.rgb = c * mix(vec3(1.0), VG_UNDER, under) * vgTone * strand;
  // Soil between thin strands.
  float crumb = vgNoise(vVgWorld.xy / 34.0, 91u);
  vec3 soil = vec3(0.118, 0.088, 0.058) * (0.62 + 0.45 * crumb + 0.28 * vgTex.r);
  float open = bare * smoothstep(1.25, 0.55, vgTex.r * 2.0 - 0.8 * bare);
#ifndef VG_MEADOW
  // A mown lawn wears thin before it wears off: moss and short grass stay on the soil.
  open *= 0.6;
#endif
  diffuseColor.rgb = mix(diffuseColor.rgb, soil, open);
  vgThrough = diffuseColor.rgb * VG_THROUGH * (1.0 - open);
  float fallen = uVgWear.z * field.y;
  if (fallen > 0.01) {
    vec4 leaf = vgLitter(vVgWorld.xy, fallen * 0.7, spot);
    diffuseColor.rgb = mix(diffuseColor.rgb, leaf.rgb, leaf.a);
    vgThrough *= 1.0 - leaf.a;
  }
}
#else
{
  float broad = vgNoise(vVgWorld.xy / 1900.0, 5u) - 0.5;
  float near = vgNoise(vVgWorld.yx / 340.0, 6u) - 0.5;
  diffuseColor.rgb = mix(uVgColA, uVgColB, vgTex.g) * vgTone * (1.0 + 0.14 * broad + 0.08 * near);
}
#endif
#ifdef VG_FRAYED
{
  // Long strands reach out furthest; broad waves keep the edge from being a line.
  float fray = (vgTex.r - 0.5) * 0.9 + 0.6 * (vgNoise(vVgWorld.xy / 420.0, 63u) - 0.5) + 0.5 * (vgNoise(vVgWorld.xy / 1500.0, 64u) - 0.5);
  // The middle of the fringe lies a little outside: two areas that meet leave no strip between them.
  float at = vgOver + (0.35 + fray * 0.7) * min(uVgWear.w, 1600.0);
  diffuseColor.a = clamp(at / max(fwidth(at), 1.0) + 0.5, 0.0, 1.0);
  if (diffuseColor.a <= 0.0) discard;
}
#endif
`;

const FRAGMENT_NORMAL = /* glsl */ `
vec2 vgTip = (vgTex.ba - 0.5) * 2.0 * uVgCarpetShow.y;
#ifdef VG_GRASS
vgTip += vgToEye.xy * ${GRASS_LEAN.toFixed(2)};
#endif
normal = normalize(normal + (viewMatrix * vec4(vgTip, 0.0, 0.0)).xyz);
`;

export function createGround(o: GroundOptions): Ground {
  const grassKind = o.kind === 'lawn' || o.kind === 'meadow' ? o.kind : null;
  const look = o.grass?.look ?? o.look ?? createGrassLook(grassKind ?? 'lawn');
  const lod = o.grass?.lod ?? createGrassLod();
  const pixels = carpetOf(o.kind);
  const carpet = carpetTexture(pixels);
  const shade = createShadeUniforms();
  const flat = o.colours ?? FLAT[o.kind === 'gravel' || o.kind === 'paving' ? o.kind : 'bed'];
  const uniforms = {
    ...look.uniforms,
    ...lod.uniforms,
    ...shade,
    uVgCarpet: { value: carpet },
    uVgCarpetSize: { value: pixels.sizeMm },
    uVgCarpetShow: { value: new THREE.Vector2(...CARPET[o.kind]) },
    uVgColA: { value: new THREE.Vector3(...flat[0]) },
    uVgColB: { value: new THREE.Vector3(...flat[1]) },
    uVgPull: { value: 0 },
  };
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0, alphaToCoverage: o.frayed === true });
  material.name = `ground-${o.kind}`;
  material.defines = { ...material.defines, VG_SKY: SKY_GLSL[grassKind ?? 'flat'], ...(o.frayed ? { VG_FRAYED: 1 } : {}) };
  if (grassKind) {
    material.defines = {
      ...material.defines,
      VG_GRASS: 1,
      VG_UNDER: UNDER_GLSL[grassKind],
      VG_GRAIN: grassKind === 'lawn' ? '0.38' : '0.5',
      VG_THROUGH: THROUGH_GLSL[grassKind],
      ...(grassKind === 'meadow' ? { VG_MEADOW: 1 } : {}),
    };
  }
  if (o.frayed) {
    // The coverage of the rim must not leak into the alpha of a canvas that shows the page behind.
    material.blending = THREE.CustomBlending;
    material.blendSrc = THREE.OneFactor;
    material.blendDst = THREE.ZeroFactor;
    material.blendEquationAlpha = THREE.MaxEquation;
    material.blendSrcAlpha = THREE.OneFactor;
    material.blendDstAlpha = THREE.OneFactor;
  }
  const shine = grassKind ? `material.specularColor *= ${GRASS_SHINE}; material.specularF90 = ${GRASS_SHINE};` : '';
  material.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms);
    const after = (src: string, chunk: string, code: string) =>
      src.replace(`#include <${chunk}>`, `#include <${chunk}>\n${code}`);
    s.vertexShader = after(s.vertexShader, 'common', 'varying vec3 vVgWorld;\nuniform float uVgPull;');
    s.vertexShader = after(s.vertexShader, 'project_vertex', `vVgWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;${PULL_GLSL}`);
    let f = after(s.fragmentShader, 'common', FRAGMENT_PARS);
    f = after(f, 'lights_physical_pars_fragment', LIGHT_GLSL);
    f = after(f, 'shadowmap_pars_fragment', SOFT_SHADOW_GLSL);
    f = f.replace('#include <map_fragment>', FRAGMENT_COLOUR).replace('#include <normal_fragment_maps>', FRAGMENT_NORMAL);
    f = after(f, 'lights_physical_fragment', shine);
    s.fragmentShader = after(f, 'aomap_fragment', SHADE_APPLY_GLSL);
    addLift(s);
  };
  material.customProgramCacheKey = () => `vg-ground-${grassKind ?? 'flat'}${o.frayed ? '-frayed' : ''}`;

  let mesh: THREE.Mesh | null = null;
  if (o.area) {
    const points = (a: Area) => toPolygon(a).map(([x, y]) => new THREE.Vector2(x, y));
    const shape = new THREE.Shape(points(o.area));
    for (const h of o.holes ?? []) shape.holes.push(new THREE.Path(points(h)));
    mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), material);
    mesh.position.z = o.z ?? 0;
    mesh.receiveShadow = true;
    mesh.name = material.name;
  }
  return {
    material,
    mesh,
    setContactShade: (s, direct = 0) => setShade(shade, s, direct),
    setLayer: (n) => void (uniforms.uVgPull.value = LAYER_PULL * (n + 2)),
    setQuickShadow(on) {
      const defines = material.defines as Record<string, unknown>;
      if (on === 'SUN_SHADOW_QUICK' in defines) return;
      if (on) defines.SUN_SHADOW_QUICK = 1;
      else delete defines.SUN_SHADOW_QUICK;
      material.needsUpdate = true;
    },
    dispose() {
      mesh?.geometry.dispose();
      mesh?.removeFromParent();
      material.dispose();
      carpet.dispose();
    },
  };
}
