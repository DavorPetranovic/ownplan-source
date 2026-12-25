/**
 * Blade and flower material: every blade is grown in the vertex shader from its
 * tile, index and seed (formulas mirrored in placement.ts). Light, shadow, fog,
 * tone mapping and output colour are three's standard material.
 *
 * A meadow is made of tufts. Each tuft is of one kind (fine, arching, broad and
 * upright, wiry), with its own height and tone; between the tufts stands a low
 * sward. All of it leans a little the way the wind has combed it, and height,
 * kind and dryness drift over metres.
 */
import * as THREE from 'three';
import { addLift } from '../materials/lift';
import {
  COLOUR_GLSL, DENSITY_GLSL, FIELD_GLSL, FLOWER_KINDS_MAX, GRASS_LEAN, GRASS_SHINE, HASH_GLSL, LIGHT_GLSL, SHADE_APPLY_GLSL, SHADE_GLSL, SKY_GLSL, THROUGH_GLSL,
  type GrassMode,
} from '../ground/look';
import { WIND_GLSL } from '../materials/wind';
import { HEAD_COVER_GLSL, HEAD_GROW_GLSL, HEAD_PARS_GLSL } from './headShader';
import { SOFT } from './placement';
import { EDGE_ROW, HOLE, REF_X, REF_Y } from './tiles';

export type Layer = 'blade' | 'seed' | 'flower';
export type MeadowPart = 'tufts' | 'sward';

/** Spread of the distance at which blades sink into the ground, as a share of it. */
export const SINK = 0.5;

/** Tufts in a meadow tile; a prime, so that tufts and the low sward share the ranks evenly. */
export const TUFTS = 379;

/** Of every this many ranks of a meadow, the first ones stand in tufts and the rest are the low sward. */
export const PART_OF = 20;

/** Width of a blade at height share v. JS twin of vgTaper, for the widths of coarse shapes. */
export const TAPER: Record<GrassMode, (v: number) => number> = {
  lawn: (v) => 1 - v ** 3,
  meadow: (v) => {
    const t = Math.min(1, Math.max(0, (v - 0.28) / 0.72));
    return (0.72 + 0.28 * Math.min(1, v / 0.28)) * (1 - (t * t * (3 - 2 * t)) ** 1.25);
  },
};

const VERTEX_PARS = /* glsl */ `
attribute vec2 aTile;
attribute vec4 aGround; // ground height at the tile corners 00, 10, 01, 11
attribute vec3 aClip;   // first edge; area edges * 4096 + hole edges; areas less holes at the reference point
#ifdef VG_HEAD
attribute vec4 aHead;   // place on the head, and part: 0 stem, 1 upright card, 2 disc
#endif
uniform highp sampler2D uVgEdges;
uniform float uVgTile;
uniform float uVgFull;   // blades in a tile at full density
uniform vec4 uVgShape;   // segments, distance where the next coarser shape takes over, width gain now, then
uniform vec4 uVgLod;
uniform float uVgPx;
uniform vec2 uVgHeads;   // share of seed heads, of flowers
#ifdef VG_PART
uniform vec2 uVgPart;    // the ranks this draw holds of every ${PART_OF}: the first of them, and how many
#endif
varying vec3 vVgWorld;
varying vec3 vVgColour;
centroid varying vec3 vVgBlade; // centroid: thin blades must not read past their edges; light reaching it 0..1, flatness, 1 = flower or seed head
centroid varying vec3 vVgNormal;
centroid varying vec4 vVgFold;  // sideways direction of a blade in view space, and place across it -1..1
${HASH_GLSL}
${FIELD_GLSL}
${COLOUR_GLSL}
${DENSITY_GLSL}
${WIND_GLSL}

vec2 vgEven(uvec2 tile, uint index, uint seed, vec2 wobble) {
  uvec3 t = vgPcg(uvec3(tile, seed));
  vec2 p = vgUnit(uvec3(t.xy + index * uvec2(3242174889u, 2447445414u), 0u)).xy;
  return fract(p + (wobble - 0.5) * 0.95 / sqrt(float(index + 1u)));
}

// Inside the outline, and distance to it (mm). Mirrors clipPoint().
bool vgClip(vec2 p, out float edge) {
  edge = 1e9;
  int packed = int(aClip.y + 0.5);
  int areas = packed >> 12;
  int n = areas + (packed & 4095);
  int first = int(aClip.x + 0.5);
  float sum = aClip.z;
  for (int i = 0; i < n; i++) {
    int k = first + i;
    vec4 e = texelFetch(uVgEdges, ivec2(k % ${EDGE_ROW}, k / ${EDGE_ROW}), 0);
    float turns = 0.0;
    if ((e.x > 0.0) != (e.z > 0.0)) {
      float at = e.y + (e.w - e.y) * -e.x / (e.z - e.x);
      if ((at > 0.0) != (at > p.y)) turns += (e.z > e.x) == (p.y > 0.0) ? 1.0 : -1.0;
    }
    if ((e.y > p.y) != (e.w > p.y)) {
      float at = e.x + (e.z - e.x) * (p.y - e.y) / (e.w - e.y);
      if ((at > 0.0) != (at > p.x)) turns += (e.w > e.y) == (p.x > 0.0) ? -1.0 : 1.0;
    }
    sum += i < areas ? turns : turns * -${HOLE}.0;
    vec2 d = e.zw - e.xy;
    vec2 q = p - e.xy;
    edge = min(edge, length(q - d * clamp(dot(q, d) / dot(d, d), 0.0, 1.0)));
  }
  return sum > 0.5;
}

vec3 vgBend(float v, vec3 mid, vec3 tip) { return 2.0 * v * (1.0 - v) * mid + v * v * tip; }
float vgTaper(float v) {
#ifdef VG_MEADOW
  // Narrow at the foot, full in the lower third, then a long slender tip.
  return (0.72 + 0.28 * min(1.0, v / 0.28)) * (1.0 - pow(smoothstep(0.28, 1.0, v), 1.25));
#else
  return 1.0 - v * v * v;
#endif
}

#ifdef VG_MEADOW
struct Tuft {
  vec2 heart;   // in the tile, mm
  vec3 own;     // random
  vec4 kind;    // height, width, lean, arch
  float tall;   // height of its blades, mm
  float tone;   // 0..1
  float code;   // 0 fine, 1 arching, 2 broad, 3 wiry
};
// Height over metres: hollows and rises of the sward.
float vgRise(vec2 p) {
  uint s = uint(uVgSeed);
  return mix(0.58, 1.28, 0.5 * vgNoise(p / 8200.0, s + 903u) + 0.5 * vgNoise(p / 2300.0, s + 901u));
}
Tuft vgTuft(uvec2 tile, uint tuft, uint seed, vec2 corner) {
  Tuft t;
  t.own = vgUnit(vgPcg(uvec3(tile, tuft + 90001u + seed)));
  vec3 more = vgUnit(vgPcg(uvec3(tile, tuft + 170003u + seed)));
  t.heart = vgEven(tile, tuft, seed + 31u, t.own.xy) * uVgTile;
  // Kinds keep to their own patches, with strays.
  float k = more.x * 0.55 + 0.72 * vgNoise((corner + t.heart) / 3700.0, uint(uVgSeed) + 905u) - 0.135;
  t.code = k < 0.36 ? 0.0 : k < 0.66 ? 1.0 : k < 0.82 ? 2.0 : 3.0;
  t.kind = t.code < 0.5 ? vec4(0.66, 0.55, 0.50, 0.55)
         : t.code < 1.5 ? vec4(1.00, 0.95, 0.62, 0.95)
         : t.code < 2.5 ? vec4(1.10, 1.55, 0.30, 0.35)
         :                vec4(0.92, 0.50, 0.24, 0.20);
  t.tall = mix(uVgTall.x, uVgTall.y, 0.35 + 0.65 * more.y) * t.kind.x;
  t.tone = more.z;
  return t;
}
#endif
#ifdef VG_HEAD
uniform vec4 uVgPetal[${FLOWER_KINDS_MAX}]; // colour, end of its share
uniform vec2 uVgBloom[${FLOWER_KINDS_MAX}]; // kind, size (mm)
varying vec4 vVgHead;   // place on the head, its code, random
varying vec2 vVgCover;  // share of the pixels it should cover
${HEAD_PARS_GLSL}
#endif
`;

const VERTEX_GROW = /* glsl */ `
vec3 vgPos = vec3(0.0);
vec3 objectNormal = vec3(0.0, 0.0, 1.0);
vVgColour = vec3(0.0);
vVgBlade = vec3(0.0);
vVgFold = vec4(0.0);
#ifdef VG_HEAD
vVgHead = vec4(0.0);
vVgCover = vec2(1.0, 0.0);
#endif
{
  float v = position.x;
  float across = position.y;
  uint id = uint(position.z + 0.5);
#ifdef VG_PART
  uint part = uint(uVgPart.y + 0.5);
  id = id / part * ${PART_OF}u + uint(uVgPart.x + 0.5) + id % part;
#endif
  uvec2 tile = uvec2(ivec2(floor(aTile + 0.5)));
  uint seed = uint(uVgSeed) + VG_SALT;
  uvec3 h0 = vgPcg(uvec3(tile, id + 1u + seed * 65537u));
  uvec3 h1 = vgPcg(h0 ^ 0x9e3779b9u);
  uvec3 h2 = vgPcg(h1 ^ 0x7f4a7c15u);
  vec3 r0 = vgUnit(h0);
  vec3 r1 = vgUnit(h1);
  vec3 r2 = vgUnit(h2);
  vec2 local = vgEven(tile, id, seed, r0.xy) * uVgTile;
  float angle = r0.z * 6.2831853;
  vec2 dir = vec2(cos(angle), sin(angle));
  vec4 kind = vec4(1.0, 1.0, 1.0, 0.4);
  float clumpTone = 0.5;
  float height;
  bool low = false;
#ifdef VG_MEADOW
  // Most blades grow out of tufts; neighbours share kind, height and colour.
  // Seed heads stand in the same tufts.
  Tuft tuft = vgTuft(tile, id % ${TUFTS}u, uint(uVgSeed), aTile * uVgTile);
  #ifdef VG_LOW
  low = true;
  #endif
  #ifdef VG_SEED
  low = float(id % ${PART_OF}u) >= ${PART_OF}.0 * uVgTall.w;
  #endif
  #ifdef VG_FLOWER
  tuft.heart = local;
  #endif
  if (!low) {
    local = tuft.heart + dir * sqrt(r1.x) * mix(18.0, 85.0, tuft.own.z) * (tuft.code > 1.5 ? 0.7 : 1.0);
    kind = tuft.kind;
    clumpTone = tuft.tone;
    height = tuft.tall * mix(0.42, 1.0, sqrt(r1.y));
  } else {
    // The rest is a low sward that hides the ground between them.
    kind = vec4(1.0, 0.75, 0.75, 0.6);
    height = mix(0.45, 1.05, r1.y) * uVgTall.x;
  }
#else
  height = mix(uVgTall.x, uVgTall.y, r1.y);
#endif
  vec2 f = local / uVgTile;
  vec3 root = vec3(aTile * uVgTile + local,
    mix(mix(aGround.x, aGround.y, f.x), mix(aGround.z, aGround.w, f.x), f.y));
  vec3 up = normalize(vec3(
    (aGround.x + aGround.z - aGround.y - aGround.w) * 0.5,
    (aGround.x + aGround.y - aGround.z - aGround.w) * 0.5, uVgTile));

  float edge;
  bool inside = vgClip(local + vec2(${REF_X.toFixed(2)}, ${REF_Y.toFixed(2)}), edge);
  vec3 toEye = cameraPosition - root;
  float dist = length(toEye);
  toEye /= dist;
  float spot = uVgPx * dist;
#ifdef VG_HEAD
  float dens = uVgHeadCurve.z * (dist <= uVgHeadCurve.x ? 1.0 : pow(uVgHeadCurve.x / dist, uVgHeadCurve.y));
#else
  float dens = vgDensity(dist);
#endif
  float rank = (float(id) + 0.5) / uVgFull;
  #ifdef VG_PART
  inside = inside && rank < 1.0; // counts are rounded up
  #endif
  float grow = clamp((dens * ${(1 + SOFT).toFixed(3)} - rank) / (dens * ${SOFT.toFixed(3)}), 0.0, 1.0);
  // The last stretch: blades sink into the ground, each at its own distance.
  grow *= 1.0 - smoothstep(uVgLod.x, uVgLod.y, dist * (1.0 + ${SINK.toFixed(2)} * (r2.z - 0.5)));
  float flatten = smoothstep(uVgLod.z, uVgLod.w, dist);
  vec2 feet = vgFoot(dist, uVgPx, toEye.z);

  // What the place does to every plant on it: worn spots, trees, the edge.
  vec2 field = vgFieldAt(root.xy);
  float poor = max(vgBare(root.xy, field), 0.35 * field.y);
  float soft = smoothstep(0.0, 1.0, (min(edge, field.x) + uVgWear.w * 0.5 * (r2.y - 0.5)) / uVgWear.w);
  inside = inside && r1.z * 0.96 + 0.02 < (1.0 - poor) * mix(0.3, 1.0, soft);
  float place = (1.0 - 0.5 * poor) * mix(0.32, 1.0, soft);
  height *= place;

  uint flowSeed = uint(uVgSeed) + 921u;
#ifdef VG_MEADOW
  height *= low ? 1.0 : vgRise(root.xy);
  float lean = kind.z * mix(0.45, 1.25, r2.x);
  // Combed by the wind: one direction for tens of metres, stronger in streaks.
  float flow = 6.2831853 * fract(uVgSeed * 0.618) + 2.6 * (vgNoise(root.xy / 13000.0, flowSeed) - 0.5);
  float comb = 0.08 + 0.42 * smoothstep(0.35, 0.8, vgNoise(root.xy / 2900.0, flowSeed + 1u));
#else
  height *= mix(0.82, 1.22, vgNoise(root.xy / 620.0, uint(uVgSeed) + 901u));
  float lean = mix(0.12, 0.8, r2.x * r2.x);
  float flow = 6.2831853 * vgNoise(root.xy / 900.0, flowSeed);
  float comb = 0.22;
#endif
  vec2 bend = dir * lean * height + vec2(cos(flow), sin(flow)) * comb * height;

  float width = uVgTall.z * kind.y * mix(0.7, 1.3, r2.y);
#ifdef VG_HEAD
${HEAD_GROW_GLSL}
#else
  float halfWidth = 0.5 * vgWidth(width, dens, spot);
  #ifdef VG_MEADOW
  // Every tuft carries a few old stalks.
  bool stalk = !low && r1.x > 0.93 - 0.12 * uVgWear.x;
  if (stalk) { halfWidth *= 0.55; bend *= 0.5; height *= 1.18; }
  #endif
#endif
  height *= grow;
  bend *= grow;

  if (inside && height > 1.0) {
    if (uVegWind.z > 0.0) {
      float gust = vegGust(root.xy);
      float t = uVegWind.w;
      float sway = 0.10 + 0.42 * gust + 0.07 * sin(t * 4.1 + r2.x * 6.28) * (0.3 + gust);
      vec2 wander = vec2(-uVegWind.y, uVegWind.x) * 0.06 * sin(t * 2.7 + r2.y * 6.28);
#ifndef VG_MEADOW
      sway *= 0.4;
#endif
      bend += (uVegWind.xy * sway + wander) * uVegWind.z * height;
    }
    // Nothing reaches over the outline: lean and width both stay within half
    // the distance to it.
    float room = 0.5 * edge;
    bend *= min(1.0, min(room, 0.9 * height) / max(length(bend), 1e-3));
    halfWidth = min(halfWidth, room);
    float ratio = length(bend) / height;
    // Stiff blades lean from the foot; arching ones rise first, then hang over.
    vec3 tip = vec3(bend, height * (1.0 - 0.42 * ratio * ratio - 0.5 * kind.w * ratio));
    vec3 mid = vec3(bend * mix(0.34, 0.16, kind.w), height * mix(0.6, 0.62 + 0.45 * ratio, kind.w));

    // Far blades turn their width to the eye, near ones stand as they grew.
    vec2 side2 = normalize(vec2(-bend.y, bend.x) + vec2(-dir.y, dir.x) * 0.35 * height * (r2.z + 0.1));
    float plan = length(toEye.xy);
    if (plan > 0.05) {
      vec2 facing = vec2(-toEye.y, toEye.x) / plan;
      if (dot(facing, side2) < 0.0) facing = -facing;
      side2 = normalize(mix(side2, facing, 0.15 + 0.7 * flatten * smoothstep(0.05, 0.3, plan)));
    }
    vec3 side = vec3(side2, 0.0);
    float own = 1.0 - flatten;
    vec3 face;
    vec3 p;

#ifdef VG_HEAD
    vec3 centre = vgBend(v, mid, tip);
    vec3 along = normalize(tip - mid);
    face = normalize(vec3(toEye.xy, 0.6));
    p = centre + cross(along, toEye) / max(length(cross(along, toEye)), 0.05) * across * halfWidth;
    vgHeadShape(p, face, tip, along, vec3(dir, 0.0), toEye, grow, spot);
    objectNormal = normalize(mix(up, face, 0.45));
#else
    vec3 centre = vgBend(v, mid, tip);
    float w = vgTaper(v) * uVgShape.z;
    // Slide onto the next coarser shape before the swap, so the swap is exact.
    float coarse = uVgShape.x * 0.5;
    if (coarse >= 1.0) {
      float g = v * coarse;
      float a = floor(g) / coarse;
      float b = ceil(g) / coarse;
      float m = smoothstep(0.72, 0.96, dist / uVgShape.y);
      centre = mix(centre, mix(vgBend(a, mid, tip), vgBend(b, mid, tip), fract(g)), m);
      w = mix(w, mix(vgTaper(a), vgTaper(b), fract(g)) * uVgShape.w, m);
    }
    p = centre + side * across * min(halfWidth * w, room);
    vec3 along = normalize(2.0 * (1.0 - v) * mid + 2.0 * v * (tip - mid));
    face = normalize(cross(side, along));
    if (dot(face, toEye) < 0.0) face = -face;
    objectNormal = normalize(mix(up, face, mix(0.36, 0.58, 1.0 - smoothstep(1500.0, 5000.0, dist)) * own)
      + vec3(toEye.xy * ${GRASS_LEAN.toFixed(2)} * flatten, 0.0));
    // A blade is folded along its middle: its halves face two ways.
    vVgFold = vec4((viewMatrix * vec4(side, 0.0)).xyz * 0.42 * own, across);
#endif
    vgPos = root + p;

    vec3 colour = vgGrassColour(root.xy, feet, toEye);
    float spread = mix(1.0, VG_SPREAD_FAR, flatten);
    float tone = 1.0 + (r2.y - 0.5) * VG_SPREAD * spread;
    float lit = clamp(p.z / max(tip.z, 1.0), 0.0, 1.0);
#ifdef VG_MEADOW
    tone *= 1.0 + (clumpTone - 0.5) * 0.45 * spread;
    // Fine tufts run to yellow, broad ones to blue green, wiry ones to brown.
    vec3 hue = low ? vec3(0.96, 1.02, 0.94) : tuft.code < 0.5 ? vec3(1.10, 1.03, 0.86) : tuft.code < 1.5 ? vec3(1.0) : tuft.code < 2.5 ? vec3(0.84, 0.97, 1.10) : vec3(1.16, 1.0, 0.82);
    colour *= mix(vec3(1.0), hue * mix(vec3(0.93, 0.98, 1.05), vec3(1.08, 1.02, 0.93), tuft.own.x), spread);
    float straw = smoothstep(0.75, 1.0, fract(clumpTone * 3.0 + 0.4 * r1.x)) * mix(0.25, 0.85, uVgWear.x);
  #ifndef VG_HEAD
    if (stalk) straw = 1.0;
    // Tips dry first.
    straw = max(straw, uVgWear.x * smoothstep(0.55, 1.0, v) * r0.x);
  #endif
    // Light reaches down into the sward by height above ground, whatever blade it meets.
    lit = mix(lit, clamp(p.z / (0.62 * mix(uVgTall.x, uVgTall.y, 0.6)), 0.0, 1.0), 0.75);
#else
    float straw = step(1.0 - 0.25 * uVgWear.x, r1.x) * 0.7;
#endif
    // Where blades stand thin, light reaches their feet.
    lit = mix(max(lit, 0.42), lit, smoothstep(0.2, 0.9, vgKept(uVgTall.z, dist, spot)));
    // Along the sward only bright tips show, from above the dark base too: even it out.
    tone *= mix(1.0, mix(0.86, 1.08, smoothstep(0.0, 0.7, toEye.z)), own);
    colour = mix(colour, uVgDry * 1.15, straw * spread) * tone;
    vVgBlade = vec3(lit, flatten, 0.0);
#ifdef VG_HEAD
    vgHeadColour(colour, r1, r2);
#endif
    vVgColour = colour;
  }
  vVgWorld = vgPos;
}
`;

const FRAGMENT_PARS = /* glsl */ `
varying vec3 vVgWorld;
varying vec3 vVgColour;
centroid varying vec3 vVgBlade;
centroid varying vec3 vVgNormal;
centroid varying vec4 vVgFold;
#ifdef VG_HEAD
varying vec4 vVgHead;
varying vec2 vVgCover;
uniform float uVgSamples;
uniform float uVgHold;   // how many times wider a pixel is than at rest
${HASH_GLSL}
${HEAD_COVER_GLSL}
#endif
${SHADE_GLSL}
`;

const FRAGMENT_COLOUR = /* glsl */ `
{
  // Dark base, light tip; flat mean colour once a blade is a pixel wide.
  float lift = pow(saturate(vVgBlade.x), 0.75);
  vec3 near = mix(VG_ROOT, VG_TIP, lift);
  vec3 gradient = mix(near, vec3(1.0), max(vVgBlade.y, vVgBlade.z));
  diffuseColor.rgb = vVgColour * gradient;
#ifdef VG_HEAD
  vgHeadCover(diffuseColor);
#else
  // A paler line along the fold.
  float rib = 1.0 - smoothstep(0.08, 0.2, abs(vVgFold.w));
  diffuseColor.rgb *= 1.0 + 0.16 * rib * step(1e-4, dot(vVgFold.xyz, vVgFold.xyz)) * (1.0 - vVgBlade.y);
#endif
  vgThrough = diffuseColor.rgb * VG_THROUGH * mix(mix(0.2, 0.65, lift), 1.0, vVgBlade.y);
}
`;

const ROOT: Record<GrassMode, string> = {
  lawn: 'vec3(0.62, 0.55, 0.56)',
  meadow: 'vec3(0.30, 0.27, 0.25)',
};
/** Tip brightness; with ROOT and the dark ground between blades the near mean equals the far colour. */
const TIP: Record<GrassMode, string> = { lawn: 'vec3(1.76, 1.94, 1.86)', meadow: 'vec3(1.62, 1.74, 1.60)' };

export interface BladeMaterialOptions {
  mode: GrassMode;
  layer: Layer;
  /** Which blades of a meadow it draws. */
  part?: MeadowPart;
  uniforms: Record<string, THREE.IUniform>;
}

export function bladeMaterial(o: BladeMaterialOptions): THREE.MeshStandardMaterial {
  const head = o.layer !== 'blade';
  const m = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.92, metalness: 0, side: THREE.DoubleSide,
    // Heads are drawn by their own outline, soft over one pixel.
    alphaToCoverage: head,
  });
  m.name = `grass-${o.mode}-${o.layer}`;
  const salt = { blade: 0, seed: 4001, flower: 8009 }[o.layer];
  m.defines = {
    ...m.defines,
    VG_SALT: `${salt}u`,
    VG_ROOT: ROOT[o.mode],
    VG_TIP: TIP[o.mode],
    VG_SPREAD_FAR: o.mode === 'lawn' ? '0.8' : '0.45',
    VG_SPREAD: o.mode === 'lawn' ? '0.6' : '0.5',
    VG_THROUGH: THROUGH_GLSL[o.mode],
    VG_SKY: SKY_GLSL[o.mode],
    ...(o.mode === 'meadow' ? { VG_MEADOW: 1 } : {}),
    // Many blades lie over one another in a pixel, so each takes the scene's cheap shadow look-up.
    SUN_SHADOW_QUICK: 1,
    ...(head ? { VG_HEAD: 1 } : {}),
    ...(o.layer === 'flower' ? { VG_FLOWER: 1 } : {}),
    ...(o.layer === 'seed' ? { VG_SEED: 1 } : {}),
    ...(o.part ? { VG_PART: 1 } : {}),
    ...(o.part === 'sward' ? { VG_LOW: 1 } : {}),
  };
  if (head) {
    // The coverage must not leak into the alpha of a canvas that shows the page behind.
    m.blending = THREE.CustomBlending;
    m.blendSrc = THREE.OneFactor;
    m.blendDst = THREE.ZeroFactor;
    m.blendEquationAlpha = THREE.MaxEquation;
    m.blendSrcAlpha = THREE.OneFactor;
    m.blendDstAlpha = THREE.OneFactor;
  }
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, o.uniforms);
    const swap = (src: string, chunk: string, code: string) => {
      const include = `#include <${chunk}>`;
      if (!src.includes(include)) throw new Error(`grass material: shader chunk ${chunk} not found`);
      return src.replace(include, () => code);
    };
    const after = (src: string, chunk: string, code: string) => swap(src, chunk, `#include <${chunk}>\n${code}`);
    let v = after(s.vertexShader, 'common', VERTEX_PARS + (head ? `uniform vec3 uVgHeadCurve;\n` : ''));
    v = swap(v, 'beginnormal_vertex', VERTEX_GROW);
    v = after(v, 'normal_vertex', 'vVgNormal = transformedNormal;');
    s.vertexShader = swap(v, 'begin_vertex', 'vec3 transformed = vgPos;');
    let f = after(s.fragmentShader, 'common', FRAGMENT_PARS);
    f = after(f, 'lights_physical_pars_fragment', LIGHT_GLSL);
    f = swap(f, 'map_fragment', FRAGMENT_COLOUR);
    // Near blades are glossier than the sward as a whole.
    f = after(f, 'roughnessmap_fragment', 'roughnessFactor = mix(0.62, roughnessFactor, max(vVgBlade.y, vVgBlade.z));');
    // Both faces keep the normal the vertex shader chose.
    f = after(f, 'normal_fragment_begin', 'normal = normalize(vVgNormal + vVgFold.xyz * clamp(vVgFold.w * 5.0, -1.0, 1.0));');
    f = after(f, 'lights_physical_fragment', `material.specularColor *= ${GRASS_SHINE}; material.specularF90 = ${GRASS_SHINE};`);
    s.fragmentShader = after(f, 'aomap_fragment', SHADE_APPLY_GLSL);
    addLift(s);
  };
  m.customProgramCacheKey = () => `vg-${o.mode}-${o.layer}-${o.part ?? ''}`;
  return m;
}
