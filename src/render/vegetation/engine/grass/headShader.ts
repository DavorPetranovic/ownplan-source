/**
 * Seed heads and flowers. Each is one small card (a spike or a plume, turned to
 * the eye about its own axis) or one shallow disc (a daisy, an umbel), and its
 * outline is worked out per pixel: soft over exactly one pixel, as coverage. A
 * head smaller than a pixel is drawn a pixel wide and covers its true share, so
 * it fades with distance and never breaks into dots.
 *
 * Codes: 0 daisy, 1 umbel, 2 flower spike, 3 flower plume; 10 fine airy panicle,
 * 11 fingered spike, 12 open panicle, 13 bristly foxtail.
 */
import { FLOWER_KINDS_MAX } from '../ground/look';

/** Globals and functions of the vertex shader, heads only. Needs the varyings of bladeShader.ts. */
export const HEAD_PARS_GLSL = /* glsl */ `
float vgHeadCode = 0.0;
float vgHeadSize = 0.0;
float vgHeadRandom = 0.0;
vec3 vgPetal = vec3(0.0);

void vgHeadShape(inout vec3 p, inout vec3 face, vec3 tip, vec3 bent, vec3 away, vec3 toEye, float grow, float spot) {
  float part = aHead.w;
  vec3 along = bent;
  if (part < 0.5) {
    vVgHead = vec4(position.y, position.x, -1.0, 0.5);
    return;
  }
  if (part > 2.5) {
    // A leaf on the stem: out, then hanging over.
    float t = aHead.x;
    float turn = 6.2831853 * vgHeadRandom + 2.4 * aHead.z;
    vec2 d = vec2(cos(turn), sin(turn));
    float len = mix(105.0, 45.0, position.x) * mix(0.7, 1.25, fract(vgHeadRandom * 5.0 + 0.37 * aHead.z)) * grow;
    p += vec3(d * t, 0.5 * t - 0.75 * t * t) * len + vec3(-d.y, d.x, 0.0) * aHead.y * 0.13 * len;
    vVgHead = vec4(aHead.xy, -1.0, 0.5);
    vVgCover = vec2(1.0, 0.0);
    face = normalize(vec3(d * (1.5 * t - 0.4) + vec2(-d.y, d.x) * aHead.y * 0.5, 1.0));
    return;
  }
  // Heads stand up straighter than their stems.
  along = normalize(along + vec3(0.0, 0.0, 0.8));
  bool disc = vgHeadCode < 1.5;
  if ((part > 1.5) != disc) {
    p = tip;
    return;
  }
  float size = vgHeadSize * min(1.0, 1.5 * grow);
  vVgHead = vec4(aHead.xy, vgHeadCode, vgHeadRandom);
  if (disc) {
    float real = 0.5 * size;
    float drawn = max(real, 0.75 * spot);
    vec3 n = normalize(vec3(away.xy * 0.85 * vgHeadRandom, 1.0) + along * 0.4);
    vec3 s1 = normalize(cross(n, vec3(away.y, -away.x, 0.2)));
    vec3 s2 = cross(n, s1);
    float r2 = dot(aHead.xy, aHead.xy);
    // From a cup that still opens to rays that hang.
    float droop = vgHeadCode < 0.5 ? mix(-0.75, 0.85, fract(vgHeadRandom * 7.0)) : mix(-0.25, 0.45, fract(vgHeadRandom * 7.0));
    p = tip + (s1 * aHead.x + s2 * aHead.y) * drawn * (1.0 - 0.25 * max(droop, 0.0) * r2) - n * droop * drawn * r2;
    vVgCover = vec2(min(1.0, real * real / (drawn * drawn)), 0.0);
    face = normalize(n + 0.5 * (s1 * aHead.x + s2 * aHead.y));
    return;
  }
  float slim = vgHeadCode < 2.5 ? 0.085 : vgHeadCode < 3.5 ? 0.40 : vgHeadCode < 10.5 ? 0.15 : vgHeadCode < 11.5 ? 0.30 : vgHeadCode < 12.5 ? 0.27 : 0.085;
  float wide = slim * size;
  float drawnWide = max(wide, 0.75 * spot);
  float drawnLong = max(size, 1.5 * spot);
  vec3 s = cross(along, toEye);
  s /= max(length(s), 0.08);
  // Plumes nod, the more the longer they are.
  vec3 hang = (away * 0.30 - vec3(0.0, 0.0, 0.16)) * (vgHeadCode < 2.5 || vgHeadCode > 12.5 ? 0.4 : 1.0);
  p = tip + s * aHead.x * drawnWide + (along * (aHead.y - 0.12) + hang * aHead.y * aHead.y) * drawnLong;
  vVgCover = vec2(min(1.0, wide * size / (drawnWide * drawnLong)), 0.0);
  face = normalize(toEye + vec3(0.0, 0.0, 0.8) + s * aHead.x * 0.7);
}

void vgHeadColour(inout vec3 colour, vec3 r1, vec3 r2) {
  float part = aHead.w;
#ifdef VG_FLOWER
  if (part > 2.5) colour *= vec3(0.80, 0.98, 0.95) * mix(0.8, 1.2, r1.z);
  if (part < 0.5 || part > 2.5) return;
  // No two heads are of one colour: some fresh, some bleached by the sun, some going over to straw.
  float lum = dot(vgPetal, vec3(0.2126, 0.7152, 0.0722));
  float age = r2.z;
  vec3 petal = mix(vgPetal, vec3(lum * 1.45, lum * 1.35, lum * 1.25), 0.45 * smoothstep(0.25, 0.8, r1.z));
  petal = mix(petal, vec3(1.15, 0.85, 0.5) * lum, 0.8 * smoothstep(0.78, 1.0, age));
  colour = petal * mix(0.62, 1.2, fract(r1.z * 5.3 + age));
#else
  vec3 husk = vgHeadCode < 10.5 ? vec3(0.37, 0.28, 0.17) : vgHeadCode < 11.5 ? vec3(0.27, 0.175, 0.12) : vgHeadCode < 12.5 ? vec3(0.39, 0.29, 0.15) : vec3(0.33, 0.25, 0.13);
  // Fresh heads are still greenish.
  husk = mix(mix(colour * 1.4, husk, 0.45 + 0.55 * uVgWear.x), husk, r1.z);
  if (part < 0.5) {
    colour = mix(colour, husk, 0.35 + 0.65 * position.x);
    return;
  }
  colour = husk * mix(0.72, 1.28, r2.z);
#endif
  vVgBlade.z = 1.0;
}
`;

/**
 * In the body of the vertex shader, after the place is known: which head, how
 * tall, how thick its stem.
 */
export const HEAD_GROW_GLSL = /* glsl */ `
  vgHeadRandom = r1.x;
  #ifdef VG_FLOWER
  // Flowers of one kind stand together, in drifts with strays.
  float drift = smoothstep(0.34, 0.66, vgNoise(root.xy / 5600.0, uint(uVgSeed) + 911u));
  inside = inside && r0.y < uVgHeads.y * (0.08 + 0.92 * drift);
  float pick = fract(2.6 * vgNoise(root.xy / 4300.0, uint(uVgSeed) + 913u) + 0.45 * r1.x);
  for (int i = 0; i < ${FLOWER_KINDS_MAX}; i++) {
    if (pick <= uVgPetal[i].w) {
      vgPetal = uVgPetal[i].rgb;
      vgHeadCode = uVgBloom[i].x;
      // Buds and half open ones among the full heads, few of them large.
      vgHeadSize = uVgBloom[i].y * mix(0.38, 1.25, pow(r1.y, vgHeadCode < 1.5 ? 0.8 : 0.6));
      break;
    }
  }
  height = uVgTall.y * mix(0.36, 1.06, r2.x) * (vgHeadCode < 0.5 ? 0.86 : vgHeadCode < 2.5 ? 0.98 : 1.12) * vgRise(root.xy) * place;
  #else
  inside = inside && r2.y < uVgHeads.x * mix(0.4, 1.0, tuft.own.y);
  vgHeadCode = 10.0 + tuft.code;
  vgHeadSize = (tuft.code < 0.5 ? 95.0 : tuft.code < 1.5 ? 75.0 : tuft.code < 2.5 ? 170.0 : 75.0) * mix(0.7, 1.25, r1.y);
  height = tuft.tall * mix(1.05, 1.55, r2.x) * vgRise(root.xy) * place;
  #endif
  bend = (dir * mix(0.04, 0.22, r1.z) + vec2(cos(flow), sin(flow)) * comb * 0.45) * height;
  kind.w = 0.5;
  float stem = 0.5 * mix(1.3, 2.4, r1.y);
  float halfWidth = max(stem, 0.5 * spot);
  vVgCover = vec2(stem / halfWidth, 0.0);
`;

/** Fragment side: how much of the pixel the head covers, and its colour there. */
export const HEAD_COVER_GLSL = /* glsl */ `
// Small grains on a grid, g in cells: coverage, and a tone per grain. Once a
// cell is under a pixel the mean takes over.
float vgGrains(vec2 g, float radius, float share, float stretch, uint salt, float px, out float tone) {
  vec2 i = floor(g);
  vec2 f = g - i - 0.5;
  vec3 h = vgUnit(vgPcg(uvec3(uvec2(ivec2(i) + 512), salt)));
  vec2 d = f - (h.xy - 0.5) * 0.62;
  d.y *= stretch;
  float r = radius * (0.65 + 0.7 * h.z);
  float a = step(fract(h.x * 13.0 + h.y * 7.0), share) * clamp((r - length(d)) / max(px, 1e-3) + 0.5, 0.0, 1.0);
  float gone = smoothstep(0.45, 1.1, px);
  tone = mix(0.72 + 0.56 * h.z, 1.0, gone);
  return mix(a, min(1.0, share * 3.2 * radius * radius / stretch), gone);
}
float vgWithin(float d, float px) { return clamp(d / max(px, 1e-4) + 0.5, 0.0, 1.0); }

void vgHeadCover(inout vec4 c) {
  float code = vVgHead.z;
  float cover = vVgCover.x;
  vec2 q = vVgHead.xy;
  vec2 dx = dFdx(q), dy = dFdy(q);
  vec2 foot = sqrt(dx * dx + dy * dy);
  float px = max(foot.x, foot.y);
  if (code > -0.5) {
    uint salt = uint(vVgHead.w * 65535.0);
    // No head grows straight: each is bent its own way.
    if (code > 1.5) q.x += 0.13 * sin(q.y * (4.0 + 3.0 * vVgHead.w) + vVgHead.w * 40.0) * q.y * (1.0 - abs(q.x));
    float r = length(q);
    float u = abs(q.x);
    float far = smoothstep(0.03, 0.1, px);
    float tone = 1.0;
    float a = 0.0;
    if (code < 0.5) {
      // Daisy: rays round a dark eye.
      float n = 9.0 + floor(fract(vVgHead.w * 11.0) * 7.0);
      float turn = atan(q.y, q.x) * n / 6.2831853 + vVgHead.w;
      float ray = floor(turn);
      float f = abs(turn - ray - 0.5) * 2.0;
      float own = vgUnit(vgPcg(uvec3(uint(int(ray) + 64), salt, 5u))).x;
      float end = 0.82 + 0.18 * own;
      float t = clamp((r - 0.25) / (end - 0.25), 0.0, 1.0);
      float limit = 0.9 * sqrt(max(0.0, 1.0 - pow(t, 5.0))) * (0.72 + 0.28 * t);
      a = vgWithin((limit - f) * r * 3.14159 / n, px) * vgWithin(end - r, px);
      a = mix(a, 0.72 * vgWithin(0.92 - r, px), smoothstep(0.12, 0.4, px));
      tone = (0.82 + 0.24 * own) * mix(0.8, 1.06, t) * (1.0 - 0.1 * step(f, 0.12));
      float eye = vgWithin(0.27 - r, px);
      a = max(a, eye);
      c.rgb = mix(c.rgb * tone, vec3(0.055, 0.028, 0.014) * (0.8 + 0.8 * r), eye);
      tone = 1.0;
    } else if (code < 1.5) {
      // Umbel: clusters of white florets on spokes.
      float t2;
      float cluster = vgGrains(q * 2.3 + 0.5, 0.56, 1.0, 1.0, salt, px * 2.3, t2);
      a = vgGrains(q * 8.5, 0.46, 0.92, 1.0, salt + 9u, px * 8.5, tone) * cluster;
      float spoke = vgWithin(0.025 - abs(sin(atan(q.y, q.x) * 5.0)) * r * 0.2, px) * 0.5;
      a = max(a, spoke * step(r, 0.9)) * vgWithin(0.97 - r, px);
      tone *= 0.9 + 0.15 * t2;
    } else if (code < 2.5) {
      // Flower spike: florets in whorls, opening from below.
      // No two whorls reach out alike, and green shows between them and at the tip.
      float row = q.y * 17.0 + 0.35 * q.x;
      vec3 own = vgUnit(vgPcg(uvec3(uint(int(floor(row)) + 64), salt, q.x > 0.0 ? 7u : 8u)));
      float inRow = abs(fract(row) - 0.5) * 2.0;
      float near = 1.0 - smoothstep(0.02, 0.05, foot.y);
      float w = mix(0.85, 0.3, q.y) * smoothstep(-0.02, 0.07, q.y) * smoothstep(1.0, 0.86, q.y) * (0.55 + 0.75 * own.x) * (1.0 - 0.5 * near * inRow * inRow);
      a = vgGrains(vec2(q.x * 3.5, q.y * 36.0), 0.5, 0.85, 0.9, salt, max(foot.x * 3.5, foot.y * 36.0), tone);
      a = max(a, 0.75 * vgWithin(0.22 - u, foot.x)) * smoothstep(-0.25, 0.35, w - u);
      float bud = max(smoothstep(0.55, 0.95, q.y), 0.55 * smoothstep(0.5, 1.0, inRow) * near);
      c.rgb = mix(c.rgb, vec3(0.075, 0.095, 0.035), bud * 0.8);
      tone *= (0.7 + 0.5 * own.y) * (1.1 - 0.45 * u);
    } else if (code < 3.5) {
      // Flower plume: arching side branches full of tiny heads.
      // Each branch leaves the stem, climbs, and hangs over at its end. Two sets
      // at their own angles cross, so no comb shows.
      float side = q.x > 0.0 ? 1.0 : 2.0;
      float at = 1.0;
      vec3 own = vec3(0.5);
      for (int k = 0; k < 2; k++) {
        float other = float(k);
        float wave = 0.022 * sin(u * 21.0 + side * 5.0 + other * 2.0 + vVgHead.w * 60.0);
        float foot1 = q.y - mix(0.3, 0.62, fract(other * 0.62 + vVgHead.w * 3.0)) * u + 0.45 * u * u + wave;
        float pitch = 7.3 - 1.9 * other;
        float row = foot1 * pitch + 0.47 * side + 0.31 * other;
        vec3 mine = vgUnit(vgPcg(uvec3(uint(int(floor(row)) + 64), salt, uint(side) + uint(k) * 4u)));
        float from = (floor(row) + 0.5 + 0.5 * (mine.z - 0.5) - 0.47 * side - 0.31 * other) / pitch;
        float reach = pow(clamp(1.0 - from, 0.0, 1.0), 0.85) * smoothstep(-0.16, 0.2, from) * (0.35 + 0.85 * mine.x);
        float across = abs(fract(row) - 0.5 - 0.3 * (mine.z - 0.5)) * 2.0;
        float thick = mix(0.35, 0.78, smoothstep(0.0, 0.2, u)) * (1.0 - 0.5 * u / max(reach, 0.05));
        float branch = clamp((thick - across) / max(0.35, foot.y * 2.0 * pitch) + 0.5, 0.0, 1.0);
        branch = mix(branch, 0.4, smoothstep(0.05, 0.12, foot.y)) * smoothstep(0.0, 0.16, reach - u);
        float spark;
        float grain = vgGrains(vec2(q.x * 19.0, foot1 * 46.0), 0.5, 0.8, 0.9, salt + uint(k), max(foot.x * 19.0, foot.y * 46.0), spark);
        if (branch * grain > a) {
          a = branch * grain;
          tone = spark;
          at = from;
          own = mine;
        }
      }
      a = max(a, vgWithin(0.018 - u, foot.x) * 0.7) * smoothstep(1.02, 0.97, q.y);
      // Flowers sit on top of a branch; below and at the foot it is green.
      c.rgb = mix(c.rgb, vec3(0.10, 0.115, 0.03), 0.55 * smoothstep(0.35, 0.0, at) + 0.25 * own.y);
    } else if (code < 10.5) {
      // Fine panicle: a narrow, airy cloud.
      float w = sin(3.14159 * pow(clamp(q.y * 0.97 + 0.02, 0.0, 1.0), 0.75));
      float share = 0.62 * (1.0 - smoothstep(0.35, 1.0, u / max(w, 0.05)));
      a = vgGrains(vec2(q.x * 8.0, (q.y - u * 0.3) * 30.0), 0.30, share, 0.45, salt, max(foot.x * 8.0, foot.y * 30.0), tone);
      float twig = vgWithin(0.02 - abs(fract(q.y * 11.0 - u * 2.4 + 0.4 * step(0.0, q.x)) - 0.5) * 0.12, px) * 0.4;
      a = max(max(a, twig), vgWithin(0.03 - u, foot.x)) * vgWithin(w - u, foot.x);
    } else if (code < 11.5) {
      // Three fingers, each a thin hairy spike.
      float best = 1e3;
      for (int i = 0; i < 3; i++) {
        float k = float(i) - 1.0 + 0.6 * (vVgHead.w - 0.5);
        float at = k * 0.75 * q.y * (1.0 - 0.3 * q.y);
        float end = 1.0 - 0.22 * abs(k) - 0.12 * vVgHead.w;
        best = min(best, max(abs(q.x - at), (q.y - end) * 2.0));
      }
      float joint = abs(fract(q.y * 13.0 + step(0.0, q.x) * 0.5) - 0.5) * 2.0;
      float near = 1.0 - smoothstep(0.03, 0.08, foot.y);
      a = vgWithin(0.085 * (1.0 + 0.22 * near * (joint - 0.5)) - best, foot.x);
      // Hairs stand off the joints.
      float hair = abs(fract(q.y * 41.0 + q.x * 9.0) - 0.5) * 2.0;
      a = max(a, near * 0.5 * smoothstep(0.55, 0.95, hair) * vgWithin(0.17 - best, 0.05)) * smoothstep(-0.01, 0.04, q.y);
      tone = mix(0.98, 0.82 + 0.32 * joint, near);
    } else if (code < 12.5) {
      // Open panicle: long thin branches with small spikelets along them.
      float w = pow(1.0 - q.y, 0.65) * smoothstep(-0.05, 0.28, q.y);
      float out1 = u / max(w, 0.05);
      float share = 0.42 * smoothstep(0.02, 0.35, out1) * (1.0 - 0.75 * smoothstep(0.7, 1.0, out1));
      a = vgGrains(vec2(q.x * 12.0, (q.y - u * 0.34) * 40.0), 0.28, share, 0.5, salt, max(foot.x * 12.0, foot.y * 40.0), tone);
      float line = abs(fract(q.y * 7.0 - u * 2.4 + 0.31 * step(0.0, q.x) + 0.1 * sin(q.y * 23.0)) - 0.5);
      float twig = vgWithin(0.012 - line * 0.13, px) * 0.6;
      a = max(max(a, twig * step(out1, 0.85)), vgWithin(0.02 - u, foot.x)) * mix(vgWithin(w - u, foot.x), 1.4 * (1.0 - smoothstep(0.0, 1.0, out1)), far);
    } else {
      // Foxtail: a dense core with bristles standing off it.
      float w = sin(3.14159 * pow(clamp(q.y, 0.0, 1.0), 0.6)) * 0.42 + 0.06;
      float hair = abs(fract(q.y * 44.0 - u * 9.0 + step(0.0, q.x) * 0.5) - 0.5) * 2.0;
      float bristle = mix(smoothstep(0.5, 0.9, hair), 0.3, smoothstep(0.008, 0.025, foot.y)) * (1.0 - smoothstep(w, w + 0.5, u));
      a = max(vgWithin(w - u, foot.x), 0.8 * bristle) * smoothstep(0.0, 0.02, q.y) * smoothstep(1.0, 0.97, q.y);
      tone = 0.75 + 0.2 * hair + 0.25 * vgUnit(vgPcg(uvec3(uint(int(q.y * 26.0) + 64), uint(int(q.x * 4.0) + 64), salt))).x;
    }
    c.rgb *= tone;
    cover *= a;
  }
  // While the picture has fewer pixels, what is thinner than one keeps the weight it had at rest,
  // and a stem is whole: in dots it would leave its plume floating. What it hides then shows in its tone.
  if (uVgHold > 1.0) {
    cover = max(cover, min(cover * uVgHold, 0.8));
    if (code < -0.5) {
      c.rgb *= mix(vec3(0.42, 0.6, 0.35), vec3(1.0), min(1.0, cover));
      cover = max(cover, 0.5 * smoothstep(0.1, 0.18, cover));
    }
  }
  // Four samples give five steps of coverage: part them by plant, never by frame.
  cover += (vVgHead.w - 0.5) * 0.16 * cover * (1.0 - cover);
  c.a = uVgSamples > 0.5 ? cover : step(0.42, cover);
  if (c.a < 0.03) discard;
}
`;

/** One head: stem, card and disc in one strip; the shader folds away what its kind does not use. */
export interface HeadShape {
  /** (height share, side) per vertex. */
  position: number[];
  /** (x, y, 0, part) per vertex. */
  head: number[];
  index: number[];
}

export function headShape(layer: 'seed' | 'flower', simple: boolean): HeadShape {
  const position: number[] = [];
  const head: number[] = [];
  const index: number[] = [];
  const rows = simple ? [0, 1] : [0, 0.4, 0.75, 1];
  for (const v of rows) {
    for (const s of [-1, 1]) {
      position.push(v, s);
      head.push(0, 0, 0, 0);
    }
  }
  for (let r = 0; r + 1 < rows.length; r++) index.push(2 * r, 2 * r + 1, 2 * r + 3, 2 * r, 2 * r + 3, 2 * r + 2);
  const add = (x: number, y: number, part: number): number => {
    position.push(1, 0);
    head.push(x, y, 0, part);
    return position.length / 2 - 1;
  };
  if (layer === 'flower' && !simple) {
    // Leaves along the stem, largest below.
    for (let k = 0; k < 7; k++) {
      const v = 0.16 + 0.1 * k;
      const leaf = (t: number, s: number): number => {
        position.push(v, 0);
        head.push(t, s, k, 3);
        return position.length / 2 - 1;
      };
      const [foot, l, r, tip] = [leaf(0, 0), leaf(0.4, -1), leaf(0.4, 1), leaf(1, 0)];
      index.push(foot, l, r, l, tip, r);
    }
  }
  // The card, in rows so that it can nod.
  const steps = simple ? 1 : 3;
  let below = [add(-1, 0, 1), add(1, 0, 1)];
  for (let r = 1; r <= steps; r++) {
    const above = [add(-1, r / steps, 1), add(1, r / steps, 1)];
    index.push(below[0], below[1], above[1], below[0], above[1], above[0]);
    below = above;
  }
  if (layer === 'flower') {
    const sides = simple ? 6 : 12;
    const mid = add(0, 0, 2);
    const inner = simple ? [] : Array.from({ length: sides }, (_, k) => add(0.55 * Math.cos((k * 2 * Math.PI) / sides), 0.55 * Math.sin((k * 2 * Math.PI) / sides), 2));
    const out = 1 / Math.cos(Math.PI / sides);
    const outer = Array.from({ length: sides }, (_, k) => add(out * Math.cos((k * 2 * Math.PI) / sides), out * Math.sin((k * 2 * Math.PI) / sides), 2));
    for (let k = 0; k < sides; k++) {
      const n = (k + 1) % sides;
      if (simple) index.push(mid, outer[k], outer[n]);
      else index.push(mid, inner[k], inner[n], inner[k], outer[k], outer[n], inner[k], outer[n], inner[n]);
    }
  }
  return { position, head, index };
}
