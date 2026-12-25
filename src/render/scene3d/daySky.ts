/**
 * The visible daylight sky and the environment light made from it. No React.
 *
 * The atmosphere of `core/solar/daylight.ts` is integrated into a small
 * panorama when the sun moves; the dome (sky, soft clouds, sun disc and the
 * land that runs on to the horizon past the end of the model) and the
 * environment map both read that panorama, so what reflects and fills the
 * shade is the sky that shows. Nothing here runs per frame but the dome's own
 * pixels.
 */
import * as THREE from 'three';
import { AIR, NIGHT_SKY, SOLAR, TWILIGHT_BLUE, TWILIGHT_SHARE, TWILIGHT_UNTIL, skyFill, type Daylight } from '@core/index';
import { installSkyFill } from './skyOpen';

const PANO_W = 512;
const PANO_H = 256;

/** Haze over distance, per mm (three's squared exponential: 8 % at 300 m, 60 % at 1 km). */
export const HAZE_DENSITY = 9.5e-7;

/**
 * The haze for an eye at `eye` with the model in `box`. Close round the model
 * it is that of the air; an eye well outside, where a view fitted to a wide
 * site stands, looks through thinner air, so the middle of the model keeps
 * about 85 % of its own colour.
 */
export const hazeAt = (eye: THREE.Vector3, box: THREE.Box3): number => {
  if (box.isEmpty()) return HAZE_DENSITY;
  const middle = box.getCenter(new THREE.Vector3());
  const radius = middle.distanceTo(box.max);
  const out = THREE.MathUtils.smoothstep(box.distanceToPoint(eye), 0.1 * radius, 0.5 * radius);
  return THREE.MathUtils.lerp(HAZE_DENSITY, Math.min(HAZE_DENSITY, 0.4 / eye.distanceTo(middle)), out);
};

/** Share of the sun's bounce that stays once it is drawn through `skyFill`: some of that fill is for it too. */
export const SUN_BOUNCE = 0.6;

/**
 * What the sunlit land sends back up, as light for the faces turned down to
 * it: one bounce off a colour halfway to its grey, since the next bounce
 * mixes in everything else that stands around.
 */
export const landBounce = (land: readonly [number, number, number], sun: readonly number[], sky: readonly number[]): [number, number, number] => {
  const grey = 0.2126 * land[0] + 0.7152 * land[1] + 0.0722 * land[2];
  return [0, 1, 2].map((i) => ((0.5 * (land[i] + grey)) * (SUN_BOUNCE * sun[i] + sky[i])) / Math.PI) as [number, number, number];
};

const num = (n: number): string => n.toExponential(6);
const vec = (v: readonly number[]): string => `vec3(${v.map(num).join(', ')})`;

const ATMOSPHERE_GLSL = /* glsl */ `
const float R0 = ${AIR.planet.toFixed(1)};
const float R1 = ${(AIR.planet + AIR.shell).toFixed(1)};
const vec3 BR = ${vec(AIR.rayleigh)};
const vec3 BO = ${vec(AIR.ozone)};
const float BMS = ${num(AIR.mieScatter)};
const float BME = ${num(AIR.mieExtinct)};
float shell(vec3 p, vec3 d, float r) {
  float b = dot(p, d);
  float q = b * b - dot(p, p) + r * r;
  return q < 0.0 ? -1.0 : -b + sqrt(q);
}
vec3 density(float h) {
  h = max(h, 0.0);
  return vec3(exp(-h / ${AIR.rayleighHeight.toFixed(1)}), exp(-h / ${AIR.mieHeight.toFixed(1)}), max(0.0, 1.0 - abs(h - 25000.0) / 15000.0));
}
vec3 fade(vec3 depth) { return exp(-(BR * depth.x + BME * depth.y + BO * depth.z)); }
// Air between a point and the sun. Rising rays cross the thick air first; a
// sinking one has it anywhere, and the ground ends it.
vec3 toSun(vec3 p, vec3 s) {
  float t = shell(p, s, R1);
  bool rising = dot(p, s) > 0.0;
  float prev = 0.0;
  vec3 sum = vec3(0.0);
  for (int i = 1; i <= 24; i++) {
    float k = float(i) / 24.0;
    float at = t * (rising ? k * k : k);
    float h = length(p + s * 0.5 * (at + prev)) - R0;
    if (h < -1.0) return vec3(1e9);
    sum += density(h) * (at - prev);
    prev = at;
  }
  return sum;
}
vec3 sky(vec3 d, vec3 s, vec3 ambient) {
  vec3 p = vec3(0.0, 0.0, R0 + ${AIR.eye.toFixed(1)});
  float end = shell(p, d, R1);
  float mu = dot(d, s);
  float pr = 0.0596831 * (1.0 + mu * mu);
  float g = ${AIR.mieG.toFixed(3)};
  float pm = 0.1193662 * (1.0 - g * g) * (1.0 + mu * mu) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
  vec3 depth = vec3(0.0);
  vec3 light = vec3(0.0);
  float prev = 0.0;
  const int N = 32;
  for (int i = 1; i <= N; i++) {
    float k = float(i) / float(N);
    float at = end * k * k;
    float dt = at - prev;
    vec3 q = p + d * (prev + 0.5 * dt);
    vec3 m = density(length(q) - R0) * dt;
    vec3 seen = fade(depth + 0.5 * m);
    light += ${SOLAR.toFixed(3)} * seen * fade(toSun(q, s)) * (m.x * BR * (pr + ${vec(AIR.evenRayleigh)}) + m.y * BMS * (pm + ${AIR.evenMie.toFixed(3)}));
    light += seen * (m.x * BR + m.y * BMS) * ambient;
    depth += m;
    prev = at;
  }
  float blue = ${num(TWILIGHT_SHARE)} * (1.0 - smoothstep(0.0, ${num(TWILIGHT_UNTIL)}, s.z)) * max(1.0 - exp(-5.0 * d.z), smoothstep(-0.8, 0.6, -mu));
  return mix(light, dot(light, vec3(0.2126, 0.7152, 0.0722)) * ${vec(TWILIGHT_BLUE)}, blue) + ${vec(NIGHT_SKY)};
}
`;

const PANO_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform vec3 uSun;
uniform vec3 uAmbient;
uniform vec3 uBalance;
${ATMOSPHERE_GLSL}
void main() {
  // Half of the rows go to the first 10 degrees above the horizon.
  float el = 1.5707963 * vUv.y * vUv.y;
  float az = 6.2831853 * vUv.x;
  vec3 d = vec3(cos(el) * cos(az), cos(el) * sin(az), sin(el) + 0.0005);
  gl_FragColor = vec4(uBalance * sky(normalize(d), uSun, uAmbient), 1.0);
}`;

const DOME_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * vDir, 1.0);
  gl_Position = p.xyww;
}`;

export const DOME_FRAG = /* glsl */ `
precision highp float;
varying vec3 vDir;
uniform sampler2D uPano;
uniform vec3 uSun;
uniform vec3 uSunColor;
uniform vec3 uBounce;
uniform sampler2D uLand;
uniform float uLandZ;
uniform vec3 uAir;
uniform vec3 uOvercast;
uniform float uCover;
uniform float uHaze;
uniform float uDisc;
uniform float uClouds;
float hash(vec2 p) {
  uvec2 q = uvec2(ivec2(p)) * uvec2(1597334673u, 3812015801u);
  uint n = (q.x ^ q.y) * 1597334673u;
  n ^= n >> 15u; n *= 2246822519u; n ^= n >> 13u;
  return float(n >> 8u) * 5.9604645e-8;
}
float noise(vec2 p) {
  vec2 f = floor(p); vec2 u = p - f; u = u * u * u * (u * (u * 6.0 - 15.0) + 10.0);
  return mix(mix(hash(f), hash(f + vec2(1, 0)), u.x), mix(hash(f + vec2(0, 1)), hash(f + vec2(1, 1)), u.x), u.y);
}
float cover(vec2 p) {
  vec2 w = vec2(noise(p * 0.7 + 11.0), noise(p * 0.7 + 47.0)) - 0.5;
  p += 1.1 * w;
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 6; i++) { s += a * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 3.1; a *= 0.5; }
  return s;
}
void main() {
  vec3 d = normalize(vDir);
  float el = asin(clamp(d.z, 0.0, 1.0));
  // The panorama wraps at u = 0: take the derivative-free level so no seam shows.
  vec2 uv = vec2(fract(atan(d.y, d.x) / 6.2831853), sqrt(el / 1.5707963));
  vec3 c = textureLod(uPano, uv, 0.0).rgb;
  // A closed layer of cloud: even and grey, three times as bright overhead as at the horizon.
  vec3 grey = uOvercast * (1.0 + 2.0 * max(d.z, 0.0)) / 3.0;
  c = mix(c, grey, uCover);
  if (uClouds > 0.0 && d.z > 0.015) {
    vec2 p = d.xy / (d.z + 0.1) * vec2(0.85, 1.35);
    float k = cover(p);
    float body = smoothstep(0.66 - 0.32 * uClouds, 0.96 - 0.32 * uClouds, k);
    float toSun = cover(p + normalize(uSun.xy + 1e-4) * 0.16);
    float lit = clamp(0.62 + 2.4 * (k - toSun), 0.25, 1.0);
    float mu = max(dot(d, uSun), 0.0);
    vec3 white = uSunColor * (0.135 * lit + 0.12 * pow(mu, 8.0)) + textureLod(uPano, vec2(uv.x, 0.8), 0.0).rgb * 0.55 + c * 0.35;
    white = mix(white, grey * (0.62 + 0.55 * lit), uCover);
    c = mix(c, white, 0.9 * min(1.0, 2.0 * uClouds) * body * smoothstep(0.015, 0.22, d.z));
  }
  float mu = dot(d, uSun);
  c += uDisc * uSunColor * (60.0 * smoothstep(0.99996, 0.999975, mu));
  if (uDisc > 0.0) {
    if (d.z < 0.0 && cameraPosition.z > uLandZ) {
      // The land past the end of the model, flat, fading into the air of its direction.
      float far = max(cameraPosition.z - uLandZ, 500.0) / max(-d.z, 1e-6);
      float h = min(far * uHaze, 10.0);
      vec2 seen = vec2(uv.x, sqrt(asin(min(-d.z, 1.0)) / 1.5707963));
      // Near by, the same even haze as the model's; far off, the air of this direction.
      vec3 air = mix(uAir, c, smoothstep(0.4, 1.6, h));
      c = mix(textureLod(uLand, seen, 0.0).rgb, air, 1.0 - exp(-h * h));
    }
  } else {
    // As light: the land below too.
    c = mix(c, uBounce, smoothstep(0.0, -0.02, d.z));
  }
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** The land around the model: its colour (linear) and height (mm). */
export interface Land {
  colour: THREE.Color;
  z: number;
}

export interface DaySky {
  /** The sky to show: one mesh, drawn after everything opaque. */
  readonly dome: THREE.Mesh;
  /** The same sky as light, once `update` has run. */
  readonly environment: THREE.Texture | null;
  update(day: Daylight, clouds: number, land: Land): void;
  /** The haze over the land that runs on past the model ({@link hazeAt}). */
  haze(density: number): void;
  dispose(): void;
}

const LAND_W = 64;
const LAND_H = 16;
const LIGHTS_ANCHOR = '#include <lights_fragment_begin>';

/** A standard material on level ground whose view turns with the pixel: x round the compass, y from the horizon down (pure). */
export const landFragment = (src: string): string => {
  const lights = THREE.ShaderChunk.lights_fragment_begin;
  const view = /vec3 geometryViewDir = [^;]+;/;
  if (!src.includes(LIGHTS_ANCHOR) || !view.test(lights)) throw new Error('sky land patch: anchor not found');
  const own = `vec2 landUv = gl_FragCoord.xy / vec2( ${LAND_W.toFixed(1)}, ${LAND_H.toFixed(1)} );
	float landDown = 1.5707963 * landUv.y * landUv.y;
	vec3 geometryViewDir = vec3( - cos( landDown ) * vec2( cos( 6.2831853 * landUv.x ), sin( 6.2831853 * landUv.x ) ), sin( landDown ) );`;
  return src.replace(LIGHTS_ANCHOR, lights.replace(view, own));
};

const noRaycast = (): void => {};

export const createDaySky = (renderer: THREE.WebGLRenderer): DaySky => {
  installSkyFill();
  const pano = new THREE.WebGLRenderTarget(PANO_W, PANO_H, {
    type: THREE.HalfFloatType,
    wrapS: THREE.RepeatWrapping,
    depthBuffer: false,
  });
  const sun = new THREE.Vector3(0, 0, 1);
  const panoMat = new THREE.ShaderMaterial({
    uniforms: { uSun: { value: sun }, uAmbient: { value: new THREE.Vector3() }, uBalance: { value: new THREE.Vector3(1, 1, 1) } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: PANO_FRAG,
    depthTest: false,
    toneMapped: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), panoMat);
  quad.frustumCulled = false;
  const panoScene = new THREE.Scene().add(quad);
  const camera = new THREE.Camera();

  // Level land by the direction it is looked at in (round the compass, and down), lit as the model's own
  // ground is, so the land past its end goes on without a seam.
  const patch = new THREE.WebGLRenderTarget(LAND_W, LAND_H, { type: THREE.HalfFloatType, wrapS: THREE.RepeatWrapping, depthBuffer: false });
  const patchMat = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0.02 });
  patchMat.onBeforeCompile = (sh) => {
    sh.fragmentShader = landFragment(sh.fragmentShader);
  };
  patchMat.customProgramCacheKey = () => 'sky-land';
  const patchSun = new THREE.DirectionalLight();
  const patchGeometry = new THREE.PlaneGeometry(2, 2);
  const patchScene = new THREE.Scene().add(new THREE.Mesh(patchGeometry, patchMat), patchSun);
  const patchCamera = new THREE.OrthographicCamera();
  patchCamera.position.z = 1;

  const shared = {
    uPano: { value: pano.texture },
    uSun: { value: sun },
    uSunColor: { value: new THREE.Vector3() },
    uBounce: { value: new THREE.Vector3() },
    uLand: { value: patch.texture },
    uLandZ: { value: 0 },
    uAir: { value: new THREE.Vector3() },
    uOvercast: { value: new THREE.Vector3() },
    uCover: { value: 0 },
    uHaze: { value: HAZE_DENSITY },
    uClouds: { value: 0 },
  };
  const domeMat = (disc: number): THREE.ShaderMaterial =>
    new THREE.ShaderMaterial({
      uniforms: { ...shared, uDisc: { value: disc } },
      vertexShader: DOME_VERT,
      fragmentShader: DOME_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
    });
  const ball = new THREE.SphereGeometry(1, 48, 24);
  const dome = new THREE.Mesh(ball, domeMat(1));
  dome.name = 'sky';
  dome.frustumCulled = false;
  dome.renderOrder = 1000; // after everything opaque: only the open sky is shaded
  dome.raycast = noRaycast;
  dome.userData.notModel = true;
  const envDome = new THREE.Mesh(ball, domeMat(0));
  envDome.frustumCulled = false;
  const envScene = new THREE.Scene().add(envDome);
  const pmrem = new THREE.PMREMGenerator(renderer);
  let env: THREE.WebGLRenderTarget | null = null;

  return {
    dome,
    get environment() {
      return env?.texture ?? null;
    },
    update(day, clouds, land) {
      sun.set(...day.direction);
      (panoMat.uniforms.uAmbient.value as THREE.Vector3).set(...day.ambient);
      (panoMat.uniforms.uBalance.value as THREE.Vector3).set(...day.balance);
      shared.uSunColor.value.set(...day.colour).multiplyScalar(day.intensity);
      const level = shared.uSunColor.value.clone().multiplyScalar(Math.max(0, day.direction[2]));
      shared.uBounce.value.set(...landBounce(land.colour.toArray() as [number, number, number], level.toArray(), day.sky));
      shared.uOvercast.value.set(...day.overcast);
      shared.uCover.value = day.cover;
      shared.uAir.value.set(...day.haze);
      shared.uLandZ.value = land.z;
      shared.uClouds.value = clouds;
      const before = renderer.getRenderTarget();
      const { autoClear } = renderer;
      renderer.autoClear = true;
      renderer.setRenderTarget(pano);
      renderer.render(panoScene, camera);
      renderer.setRenderTarget(before);
      const next = pmrem.fromScene(envScene, 0, 0.1, 10);
      patchMat.color.copy(land.colour);
      patchScene.environment = next.texture;
      patchScene.environmentIntensity = skyFill(day.cover, day.direction[2]);
      patchSun.position.copy(sun);
      patchSun.color.setRGB(...day.colour);
      patchSun.intensity = day.intensity;
      renderer.setRenderTarget(patch);
      renderer.render(patchScene, patchCamera);
      renderer.setRenderTarget(before);
      renderer.autoClear = autoClear;
      env?.dispose();
      env = next;
    },
    haze(density) {
      shared.uHaze.value = density;
    },
    dispose() {
      env?.dispose();
      pano.dispose();
      patch.dispose();
      patchGeometry.dispose();
      patchMat.dispose();
      pmrem.dispose();
      ball.dispose();
      quad.geometry.dispose();
      panoMat.dispose();
      (dome.material as THREE.Material).dispose();
      (envDome.material as THREE.Material).dispose();
    },
  };
};
