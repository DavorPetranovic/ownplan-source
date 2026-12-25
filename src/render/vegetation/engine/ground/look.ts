/**
 * The look shared by grass blades and the ground under them: one colour
 * function, one light model, one set of uniforms. Blades flatten towards this
 * function with distance, and the ground is drawn with it, so the place where
 * the blades end cannot be seen.
 */
import * as THREE from 'three';
import { SOFT } from '../grass/placement';

export type GrassMode = 'lawn' | 'meadow';

export type FlowerKind = 'daisy' | 'umbel' | 'spike' | 'plume';
export interface FlowerShare {
  kind: FlowerKind;
  /** Linear albedo of the petals. */
  colour: [number, number, number];
  /** Size of the head, mm: across a daisy or an umbel, along a spike or a plume. */
  sizeMm: number;
  /** Share among the flowers; any positive number. */
  share: number;
}
/** Kinds of flower one area can hold. */
export const FLOWER_KINDS_MAX = 6;

/** What grows on an area. Everything here can change while it is drawn. */
export interface GrassStyle {
  /** Short and tall blades, mm. */
  heightMm?: [number, number];
  /** Width of a middling blade, mm. */
  widthMm?: number;
  /** 0 an even sward .. 1 all blades in tufts (meadow). */
  clumps?: number;
  /** 0 fresh .. 1 straw. */
  dryness?: number;
  /** 0 .. 1: spots where the soil shows. */
  bare?: number;
  /** 0 .. 1: fallen leaves, under trees only (see GrassField). */
  litter?: number;
  /** Height and density fall off over this distance to the outline, mm. */
  edgeSoftnessMm?: number;
  /** 0 .. 1 (meadow). */
  seedHeads?: number;
  flowers?: number;
  flowerMix?: readonly FlowerShare[];
}

export const STYLE: Record<GrassMode, Required<GrassStyle>> = {
  lawn: {
    heightMm: [30, 52], widthMm: 2.6, clumps: 0, dryness: 0.3, bare: 0, litter: 0.12, edgeSoftnessMm: 120,
    seedHeads: 0, flowers: 0, flowerMix: [],
  },
  meadow: {
    heightMm: [260, 820], widthMm: 5.4, clumps: 0.6, dryness: 0.45, bare: 0.12, litter: 0.5, edgeSoftnessMm: 700,
    seedHeads: 0.6, flowers: 0.3,
    flowerMix: [
      { kind: 'plume', colour: [0.5, 0.37, 0.03], sizeMm: 190, share: 3 },
      { kind: 'daisy', colour: [0.66, 0.42, 0.02], sizeMm: 58, share: 2 },
      { kind: 'umbel', colour: [0.62, 0.62, 0.54], sizeMm: 85, share: 2 },
      { kind: 'daisy', colour: [0.37, 0.18, 0.285], sizeMm: 66, share: 1 },
      { kind: 'spike', colour: [0.23, 0.11, 0.31], sizeMm: 190, share: 1 },
    ],
  },
};

export interface GrassLookOptions {
  seed?: number;
  /** Mowing lane width, mm. */
  mowWidthMm?: number;
  /** Direction the mower drives, radians from +X. */
  mowAngle?: number;
  /** 0 = no stripes (default), 1 = sports ground. */
  mowStrength?: number;
  /** Linear albedo of healthy and of dry grass. */
  lush?: [number, number, number];
  dry?: [number, number, number];
  style?: GrassStyle;
}

type U<T> = { value: T };

export interface GrassLook {
  readonly mode: GrassMode;
  readonly uniforms: {
    uVgSeed: U<number>;
    uVgMow: U<THREE.Vector4>;
    uVgLush: U<THREE.Vector3>;
    uVgDry: U<THREE.Vector3>;
    /** Dryness, bare spots, fallen leaves, softness of the edge (mm). */
    uVgWear: U<THREE.Vector4>;
    /** Short and tall blades (mm), blade width (mm), share in tufts. */
    uVgTall: U<THREE.Vector4>;
    /** Share of seed heads and of flowers. */
    uVgHeads: U<THREE.Vector2>;
    /** Per kind of flower: petal colour and where its share ends; kind and size. */
    uVgPetal: U<THREE.Vector4[]>;
    uVgBloom: U<THREE.Vector2[]>;
    uVgField: U<THREE.Texture>;
    uVgFieldRect: U<THREE.Vector4>;
  };
  setStyle(s: GrassStyle): void;
  /** Distance to the outline and cover by trees; null = none known. */
  setField(f: { texture: THREE.Texture; rect: THREE.Vector4 } | null): void;
  readonly style: Required<GrassStyle>;
}

const PALETTE: Record<GrassMode, { lush: [number, number, number]; dry: [number, number, number] }> = {
  lawn: { lush: [0.092, 0.130, 0.034], dry: [0.178, 0.172, 0.07] },
  meadow: { lush: [0.084, 0.114, 0.028], dry: [0.222, 0.178, 0.086] },
};

const FLOWER_CODE: Record<FlowerKind, number> = { daisy: 0, umbel: 1, spike: 2, plume: 3 };

export function createGrassLook(mode: GrassMode, o: GrassLookOptions = {}): GrassLook {
  const a = o.mowAngle ?? 0.35;
  const p = PALETTE[mode];
  const style = { ...STYLE[mode] };
  const look: GrassLook = {
    mode,
    style,
    uniforms: {
      uVgSeed: { value: (o.seed ?? 1) >>> 0 & 0xffff },
      uVgMow: {
        value: new THREE.Vector4(Math.cos(a), Math.sin(a), o.mowWidthMm ?? 560, mode === 'lawn' ? o.mowStrength ?? 0 : 0),
      },
      uVgLush: { value: new THREE.Vector3(...(o.lush ?? p.lush)) },
      uVgDry: { value: new THREE.Vector3(...(o.dry ?? p.dry)) },
      uVgWear: { value: new THREE.Vector4() },
      uVgTall: { value: new THREE.Vector4() },
      uVgHeads: { value: new THREE.Vector2() },
      uVgPetal: { value: Array.from({ length: FLOWER_KINDS_MAX }, () => new THREE.Vector4(0, 0, 0, 2)) },
      uVgBloom: { value: Array.from({ length: FLOWER_KINDS_MAX }, () => new THREE.Vector2()) },
      uVgField: { value: noField() },
      uVgFieldRect: { value: new THREE.Vector4(0, 0, 0, 0) },
    },
    setStyle(s) {
      for (const k of Object.keys(s) as (keyof GrassStyle)[]) if (s[k] !== undefined) Object.assign(style, { [k]: s[k] });
      const u = look.uniforms;
      const [low, high] = style.heightMm;
      u.uVgWear.value.set(style.dryness, style.bare, style.litter, Math.max(1, style.edgeSoftnessMm));
      u.uVgTall.value.set(Math.min(low, high), Math.max(low, high), style.widthMm, style.clumps);
      u.uVgHeads.value.set(style.seedHeads, style.flowerMix.length ? style.flowers : 0);
      const mix = style.flowerMix.slice(0, FLOWER_KINDS_MAX);
      const sum = mix.reduce((n, f) => n + Math.max(0, f.share), 0) || 1;
      let end = 0;
      for (let i = 0; i < FLOWER_KINDS_MAX; i++) {
        const f = mix[i];
        end += f ? Math.max(0, f.share) / sum : 0;
        u.uVgPetal.value[i].set(...(f?.colour ?? [0, 0, 0]), i >= mix.length - 1 ? 2 : end);
        u.uVgBloom.value[i].set(f ? FLOWER_CODE[f.kind] : 0, f?.sizeMm ?? 0);
      }
    },
    setField(f) {
      look.uniforms.uVgField.value = f?.texture ?? noField();
      if (f) look.uniforms.uVgFieldRect.value.copy(f.rect);
      else look.uniforms.uVgFieldRect.value.set(0, 0, 0, 0);
    },
  };
  look.setStyle(o.style ?? {});
  return look;
}

let blank: THREE.DataTexture | null = null;
/** One texel, shared; the rectangle of size 0 says that it answers for nothing. */
function noField(): THREE.DataTexture {
  if (!blank) {
    blank = new THREE.DataTexture(new Uint16Array(2), 1, 1, THREE.RGFormat, THREE.HalfFloatType);
    blank.needsUpdate = true;
  }
  return blank;
}

/** Distances the blades and the ground agree on; written by grass.update(). */
export interface GrassLod {
  readonly uniforms: {
    /** Shrink start, shrink end, flatten start, flatten end; mm from the eye. */
    uVgLod: U<THREE.Vector4>;
    /** Size of one device pixel at distance 1, i.e. mm per mm. */
    uVgPx: U<number>;
    /** 1 while blades stand on the ground, 0 when there are none. */
    uVgBlades: U<number>;
    /** Density curve of the blades: near (mm), power, share at the eye; and the widest blade, pixels. */
    uVgCurve: U<THREE.Vector4>;
  };
}

export function createGrassLod(): GrassLod {
  return {
    uniforms: {
      uVgLod: { value: new THREE.Vector4(8800, 12000, 2600, 11000) },
      uVgPx: { value: 0.00077 },
      uVgBlades: { value: 0 },
      uVgCurve: { value: new THREE.Vector4(2400, 1, 1, 2) },
    },
  };
}

/** Hash and value noise on integers: exact at any world coordinate. */
export const HASH_GLSL = /* glsl */ `
uvec3 vgPcg(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 vgUnit(uvec3 v) { return vec3(v >> 8u) * 5.9604644775390625e-8; }
// Slope noise: smoother and less square than blending cell values.
float vgSlope(ivec2 c, uint salt, vec2 d) {
  float a = vgUnit(vgPcg(uvec3(uvec2(c), salt))).x * 6.2831853;
  return dot(vec2(cos(a), sin(a)), d);
}
// About 0..1, mean 0.5.
float vgNoise(vec2 p, uint salt) {
  vec2 f = floor(p);
  ivec2 c = ivec2(f);
  f = p - f;
  vec2 w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n = mix(
    mix(vgSlope(c, salt, f), vgSlope(c + ivec2(1, 0), salt, f - vec2(1.0, 0.0)), w.x),
    mix(vgSlope(c + ivec2(0, 1), salt, f - vec2(0.0, 1.0)), vgSlope(c + ivec2(1, 1), salt, f - 1.0), w.x), w.y);
  return clamp(0.5 + 0.78 * n, 0.0, 1.0);
}
`;

/**
 * Blades at a distance, and how wide they may be. Thinned blades grow wider so
 * that cover stays, but never wider than a few pixels: then the rest of the
 * cover is the ground's, which shows its own strands instead (vgKept).
 * Mirrored in placement.ts.
 */
export const DENSITY_GLSL = /* glsl */ `
uniform vec4 uVgCurve; // near (mm), power, share at the eye, widest blade in pixels
float vgDensity(float d) {
  return uVgCurve.z * (d <= uVgCurve.x ? 1.0 : pow(uVgCurve.x / d, uVgCurve.y));
}
float vgCover(float dens) {
  float b = dens * ${(1 + SOFT).toFixed(3)};
  if (dens >= 1.0) return 1.0;
  if (b <= 1.0) return 0.5 * (dens + b);
  float s = b - dens;
  return dens + 0.5 * s - (b - 1.0) * (b - 1.0) / (2.0 * s);
}
// Width of a blade of real width w at distance d, where dens is left of the blades. spot = size of a pixel there, mm.
float vgWidth(float w, float dens, float spot) {
  return min(w / vgCover(dens), max(1.15 * w, uVgCurve.w * spot));
}
// Share of the full cover that the blades keep at distance d.
float vgKept(float w, float d, float spot) {
  float dens = vgDensity(d);
  return vgWidth(w, dens, spot) * vgCover(dens) / w;
}
`;

/** vgFieldAt(p): distance to the outline (mm, inside positive) and cover by trees. Baked by field.ts. */
export const FIELD_GLSL = /* glsl */ `
uniform vec4 uVgWear; // dryness, bare spots, fallen leaves, softness of the edge (mm)
uniform sampler2D uVgField;
uniform vec4 uVgFieldRect;
vec2 vgFieldAt(vec2 p) {
  if (uVgFieldRect.z <= 0.0) return vec2(1e6, 0.0);
  vec2 uv = clamp((p - uVgFieldRect.xy) * uVgFieldRect.zw, 0.0, 1.0);
  vec2 f = textureLod(uVgField, uv, 0.0).rg;
  return vec2(f.x * 1000.0, f.y);
}
`;

/**
 * vgGrassColour(p, feet, toEye): linear albedo of the grass at ground point p.
 * feet = vgFoot(), size of a pixel on the ground in mm; detail finer than that is left
 * out, so it cannot flicker. toEye = unit vector to the eye.
 */
export const COLOUR_GLSL = /* glsl */ `
uniform float uVgSeed;
uniform vec4 uVgMow;
uniform vec3 uVgLush;
uniform vec3 uVgDry;
uniform vec4 uVgTall; // short and tall blades (mm), blade width (mm), share in tufts
// Octaves are turned against each other so that no grid shows.
vec2 vgTurn(vec2 p, float c, float s) { return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }
// 0 under a closed sward .. 1 where the soil shows. field = vgFieldAt(p). Towards
// the outline the sward closes, so a worn area beside a sound one shows no line.
float vgBare(vec2 p, vec2 field) {
  float share = (uVgWear.y + 0.2 * field.y * uVgWear.z) * smoothstep(0.0, 1800.0, field.x);
  if (share <= 0.0) return 0.0;
  uint salt = uint(uVgSeed) * 16u;
  float n = 0.45 * vgNoise(vgTurn(p, 0.809, 0.588) / 2300.0, salt + 7u) + 0.35 * vgNoise(vgTurn(p, 0.309, 0.951) / 640.0, salt + 8u)
    + 0.2 * vgNoise(p / 170.0, salt + 9u);
  float from = 0.74 - 0.46 * share;
  return smoothstep(from, from + 0.2, n);
}
float vgBand(float size, float foot) { return 1.0 - smoothstep(0.22 * size, 0.75 * size, foot); }
// Size of a pixel on the ground: a middling one for fine detail, and its true
// length for broad patches, which would otherwise draw lines at the horizon.
vec2 vgFoot(float dist, float px, float lift) {
  return dist * px / vec2(pow(max(lift, 0.03), 0.6), max(lift, 0.004));
}
vec3 vgGrassColour(vec2 p, vec2 feet, vec3 toEye) {
  float foot = feet.x;
  uint salt = uint(uVgSeed) * 16u;
  float vast = vgNoise(vgTurn(p, 0.276, 0.961) / 31000.0, salt + 5u) - 0.5;
  float big = (vgNoise(vgTurn(p, 0.891, 0.454) / 9300.0, salt + 1u) - 0.5) * vgBand(9300.0, feet.y);
  float mid = (vgNoise(vgTurn(p, 0.545, 0.839) / 2700.0, salt + 2u) - 0.5) * vgBand(2700.0, feet.y);
  float small = (vgNoise(vgTurn(p, 0.974, -0.225) / 620.0, salt + 3u) - 0.5) * vgBand(620.0, foot);
  float clump = (vgNoise(vgTurn(p, 0.707, 0.707) / 130.0, salt + 4u) - 0.5) * vgBand(130.0, foot);
#ifdef VG_MEADOW
  float tone = 1.0 + 0.20 * vast + 0.24 * big + 0.30 * mid + 0.26 * small + 0.30 * clump;
  float late = 1.3 * (uVgWear.x - 0.45);
  float dry = smoothstep(-0.62, 0.95, vast + 0.8 * big + 0.55 * mid + 0.4 * small + late) * mix(0.45, 1.0, uVgWear.x);
#else
  float tone = 1.0 + 0.16 * vast + 0.24 * big + 0.32 * mid + 0.36 * small + 0.40 * clump;
  float late = 1.3 * (uVgWear.x - 0.3);
  float dry = smoothstep(-0.15, 0.95, 0.8 * vast + 0.8 * big + 0.8 * mid + 0.6 * small + late) * mix(0.35, 1.0, uVgWear.x);
#endif
  // A mown lane lies towards or away from the eye: light one way, dark the other.
  if (uVgMow.w > 0.0) {
    float across = (dot(p, vec2(-uVgMow.y, uVgMow.x)) + 130.0 * mid) / uVgMow.z;
    float lane = sin(across * 3.14159265);
    float soft = clamp(foot / uVgMow.z, 0.18, 2.0);
    lane = clamp(lane / soft, -1.0, 1.0) * (1.0 - smoothstep(0.35, 1.0, foot / uVgMow.z));
    tone += uVgMow.w * lane * (0.06 + 0.40 * dot(uVgMow.xy, toEye.xy));
  }
  // Seen from above more of the shaded base shows.
  tone *= mix(1.05, 0.90, clamp(toEye.z, 0.0, 1.0));
  return mix(uVgLush, uVgDry, dry) * tone;
}
`;

/** Baked contact shade; returns (under crown, at trunk), 1 = open sky. */
export const SHADE_GLSL = /* glsl */ `
uniform sampler2D uVgShade;
uniform vec4 uVgShadeRect;
uniform float uVgShadeDirect;
vec2 vgShade(vec2 p) {
  vec2 uv = (p - uVgShadeRect.xy) * uVgShadeRect.zw;
  if (uv.x <= 0.0 || uv.y <= 0.0 || uv.x >= 1.0 || uv.y >= 1.0) return vec2(1.0);
  return texture2D(uVgShade, uv).rg;
}
`;

/**
 * Fragment light model on top of three's: less mirror shine than the standard
 * 4 %, and sunlight that comes through thin leaves when looking at the sun.
 * It sits inside RE_Direct, so it takes three's shadow with it.
 */
export const LIGHT_GLSL = /* glsl */ `
vec3 vgThrough = vec3(0.0);
void vgDirect(const in IncidentLight directLight, const in vec3 geometryPosition,
    const in vec3 geometryNormal, const in vec3 geometryViewDir,
    const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material,
    inout ReflectedLight reflectedLight) {
  RE_Direct_Physical(directLight, geometryPosition, geometryNormal, geometryViewDir,
    geometryClearcoatNormal, material, reflectedLight);
  float facing = saturate(-dot(geometryViewDir, directLight.direction));
  reflectedLight.directDiffuse += directLight.color * vgThrough * facing * facing * RECIPROCAL_PI;
}
#undef RE_Direct
#define RE_Direct vgDirect
`;

export interface ShadeUniforms {
  uVgShade: U<THREE.Texture>;
  uVgShadeRect: U<THREE.Vector4>;
  uVgShadeDirect: U<number>;
}

/** Share of the sky light left in the deepest contact shade. */
const SKY_FLOOR = 0.62;

let white: THREE.DataTexture | null = null;

/** One open-sky texel, shared; used until a contact shade is set. */
export function openSky(): THREE.DataTexture {
  if (!white) {
    white = new THREE.DataTexture(new Uint8Array([255, 255]), 1, 1, THREE.RGFormat);
    white.needsUpdate = true;
  }
  return white;
}

export function createShadeUniforms(): ShadeUniforms {
  return {
    uVgShade: { value: openSky() },
    // A rectangle that no point falls in.
    uVgShadeRect: { value: new THREE.Vector4(0, 0, 0, 0) },
    uVgShadeDirect: { value: 0 },
  };
}

/**
 * Include after three's shadow chunk. Where a pixel covers several texels of
 * the sun's map, as far ground does, the lookup is spread over the pixel's
 * length: else thin shadows break into hard bars.
 */
export const SOFT_SHADOW_GLSL = /* glsl */ `
#ifdef USE_SHADOWMAP
float vgGetShadow(sampler2D map, vec2 size, float intensity, float bias, float radius, vec4 coord) {
  vec3 dx = dFdx(coord.xyz);
  vec3 dy = dFdy(coord.xyz);
  vec3 run = dot(dx.xy, dx.xy) > dot(dy.xy, dy.xy) ? dx : dy;
  float texels = length(run.xy * size);
  float wide = smoothstep(1.5, 4.0, texels);
  float lit = wide < 1.0 ? getShadow(map, size, intensity, bias, radius, coord) : 1.0;
  if (wide <= 0.0) return lit;
  vec2 aside = 0.75 * vec2(-run.y, run.x) / max(length(run.xy), 1e-9) / size;
  float sum = 0.0;
  for (int i = 0; i < 8; i++) {
    vec3 c = coord.xyz + run * ((float(i) + 0.5) / 8.0 - 0.5);
    c.xy += (i & 1) == 0 ? aside : -aside;
    c.z += bias;
    bool on = all(greaterThanEqual(c.xy, vec2(0.0))) && all(lessThanEqual(c, vec3(1.0)));
    sum += on ? step(c.z, unpackRGBAToDepth(textureLod(map, c.xy, 0.0))) : 1.0;
  }
  // Faded at the sides and the far end of the map, as a page may do in three's own lookup.
  float rim = 2.0 * max(abs(coord.x - 0.5), abs(coord.y - 0.5));
  float within = (1.0 - smoothstep(0.86, 0.98, rim)) * (1.0 - smoothstep(0.93, 0.99, coord.z));
  float far = mix(1.0, sum / 8.0, intensity * within);
  return mix(lit, far, wide);
}
#define getShadow vgGetShadow
#endif
`;

/**
 * Applied after three's lights: contact shade on the sky light, and on the sun
 * as asked. The sky light keeps a floor, since light also comes in from the
 * side, and under leaves some of it is green.
 */
export const SHADE_APPLY_GLSL = /* glsl */ `
{
  vec2 vgS = vgShade(vVgWorld.xy);
  float vgOpen = vgS.x * vgS.y;
  float vgSun = mix(1.0, vgOpen, uVgShadeDirect);
  float vgSky = sqrt(sqrt(vgOpen * vgOpen * vgOpen * vgOpen + ${(SKY_FLOOR ** 4).toFixed(5)}));
  reflectedLight.indirectDiffuse *= vgSky * VG_SKY + (1.0 - vgS.x) * vec3(0.17, 0.27, 0.05);
  reflectedLight.indirectSpecular *= vgOpen;
  reflectedLight.directDiffuse *= vgSun;
  reflectedLight.directSpecular *= vgSun;
}
`;

export function setShade(
  u: ShadeUniforms,
  s: { texture: THREE.Texture; rect: THREE.Vector4 } | null,
  direct: number,
): void {
  u.uVgShade.value = s?.texture ?? openSky();
  if (s) u.uVgShadeRect.value.copy(s.rect);
  else u.uVgShadeRect.value.set(0, 0, 0, 0);
  u.uVgShadeDirect.value = direct;
}

/**
 * Sky light on a surface, against three's. Blades pass it on to each other, so
 * a sward in shade is green and not blue-black; tall grass does so most.
 */
export const SKY_GLSL: Record<GrassMode | 'flat', string> = {
  lawn: 'vec3(1.42, 1.28, 0.92)',
  meadow: 'vec3(1.75, 1.58, 1.05)',
  flat: 'vec3(1.35, 1.24, 1.0)',
};
/** Base of the sward between blades, relative to the mean colour. */
export const UNDER_GLSL: Record<GrassMode, string> = {
  lawn: 'vec3(0.80, 0.74, 0.72)',
  meadow: 'vec3(0.58, 0.56, 0.52)',
};
/** Sunlight passed on through blades, relative to the albedo. */
export const THROUGH_GLSL: Record<GrassMode, string> = {
  lawn: 'vec3(0.75, 0.95, 0.35)',
  meadow: 'vec3(1.15, 1.2, 0.6)',
};
/** Upright blades show the eye the side it stands on: the sward's mean normal leans that way. */
export const GRASS_LEAN = 0.42;
/** Share of three's dielectric reflection that a sward keeps. */
export const GRASS_SHINE = 0.35;
