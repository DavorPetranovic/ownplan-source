/**
 * Realistic light in one 3D canvas, loaded on demand by `Light3D`: one sun
 * (`@state/sunLight`) from the style's date and hour or its fixed direction,
 * the daylight sky it makes (shown, as environment light and as haze over
 * distance) or three's studio room, the tone-mapping operator and exposure,
 * and how finishes show (`realGloss.ts`).
 *
 * Everything is complete on the first frame, without accumulation, and is
 * rebuilt only when the light changes, or when the browser has dropped the
 * canvas's graphics memory. On leaving, the renderer and the scene get back
 * what they had.
 */
import { useEffect, useMemo, useState } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  LOOK_BASE,
  daylight,
  resolveOwnLook,
  shadowGroundZ,
  skyFill,
  sunDirection3d,
  type ResolvedLight3D,
  type SceneModel,
  type ToneMapping3D,
} from '@core/index';
import { useStore } from '@state/store';
import { useQuality3d } from '@state/realLight';
import { setSunLight, useSunLight } from '@state/sunLight';
import { HAZE_DENSITY, createDaySky, hazeAt, type Land } from './daySky';
import { isFarEye } from './farEye';
import { programGateOf } from './programGate';
import { holdGloss, setFinishLight } from './realGloss';
import { SunShadow3D } from './SunShadow3D';

const TONE_MAPPING: Record<ToneMapping3D, THREE.ToneMapping> = {
  aces: THREE.ACESFilmicToneMapping,
  agx: THREE.AgXToneMapping,
  neutral: THREE.NeutralToneMapping,
};
/** Brings the three operators to the same mid grey; ACES is the one the light is tuned with. */
const TONE_TRIM: Record<ToneMapping3D, number> = { aces: 1, agx: 1.35, neutral: 1.15 };

const STUDIO = { exposure: 0.55, environment: 0.5, sun: 3.2 };

/**
 * RoomEnvironment is +Y up; the model is +Z up. three applies the negated
 * rotation to the lookup, so +PI/2 about X sends world +Z to the room's ceiling.
 */
const STUDIO_ROTATION = new THREE.Euler(Math.PI / 2, 0, 0);

const studioCache = new WeakMap<THREE.WebGLRenderer, THREE.Texture>();
const studioEnvironment = (gl: THREE.WebGLRenderer): THREE.Texture => {
  let tex = studioCache.get(gl);
  if (!tex) {
    const pmrem = new THREE.PMREMGenerator(gl);
    const room = new RoomEnvironment();
    tex = pmrem.fromScene(room, 0.04).texture;
    pmrem.dispose();
    room.dispose();
    studioCache.set(gl, tex);
  }
  return tex;
};

/**
 * Counts the times the browser gave a canvas new graphics memory. What was
 * drawn once and kept (sky, environment, shadow maps) is empty then, so it is
 * made again under the new number.
 */
export const onRestored = (canvas: HTMLElement, again: () => void): (() => void) => {
  canvas.addEventListener('webglcontextrestored', again);
  return () => canvas.removeEventListener('webglcontextrestored', again);
};

/** Ground where the model has no terrain: dry grass and gravel from afar. */
const PLAIN_LAND = '#8b8d78';

/** The land that runs on past the model: like its largest terrain, at the height of that one's rim. */
const landOf = (m: Pick<SceneModel, 'terrains' | 'levels' | 'materials'>): { colour: string; z: number } => {
  let best: { area: number; z: number; materialId?: string | null } | null = null;
  for (const t of Object.values(m.terrains)) {
    const b = t.boundary ?? [];
    if (b.length < 3) continue;
    let area = 0;
    let z = 0;
    b.forEach((p, i) => {
      const q = b[(i + 1) % b.length];
      area += p[0] * q[1] - q[0] * p[1];
      z += p[2] / b.length;
    });
    if (!best || Math.abs(area) > best.area) best = { area: Math.abs(area), z, materialId: t.materialId };
  }
  if (!best) return { colour: PLAIN_LAND, z: shadowGroundZ(m) };
  return { colour: resolveOwnLook(m as SceneModel, best.materialId, { ...LOOK_BASE, color: PLAIN_LAND })?.color ?? PLAIN_LAND, z: best.z };
};

const RealLight3D = ({ light, shadows }: { light: ResolvedLight3D; shadows: boolean }) => {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const invalidate = useThree((s) => s.invalidate);
  const quality = useQuality3d();
  const { source, when, sun, clouds, toneMapping, exposure, glossy, roomLight } = light;
  const docSettings = useStore((s) => s.model.docSettings);
  const terrains = useStore((s) => s.model.terrains);
  const levels = useStore((s) => s.model.levels);
  const materials = useStore((s) => s.model.materials);

  const [memory, setMemory] = useState(0);
  useEffect(
    () =>
      onRestored(gl.domElement, () => {
        studioCache.delete(gl);
        setMemory((n) => n + 1);
      }),
    [gl],
  );

  const day = useMemo(() => daylight(sunDirection3d({ docSettings }, { when, sun }), source === 'sky' ? clouds : 0), [docSettings, when, sun, source, clouds]);
  const land = useMemo(() => landOf({ terrains, levels, materials }), [terrains, levels, materials]);
  const stops = 2 ** exposure * TONE_TRIM[toneMapping];
  const studio = source === 'studio';

  useEffect(() => {
    setSunLight({
      real: true,
      direction: day.direction,
      colour: studio ? [1, 1, 1] : day.colour,
      intensity: studio ? STUDIO.sun : day.intensity,
      sky: day.sky,
      haze: day.haze,
      exposure: studio ? STUDIO.exposure : day.exposure,
      night: studio ? 0 : day.night,
    });
    invalidate();
  }, [day, studio, invalidate]);

  // The sky: the dome in the scene, its environment map and the haze of distance.
  const sky = useMemo(() => (studio ? null : createDaySky(gl)), [gl, studio, memory]);
  useEffect(() => () => sky?.dispose(), [sky]);
  const { colour: landColour, z: landZ } = land;
  // Counts the times the sky is drawn again because not all its programs were there.
  const [skyTry, setSkyTry] = useState(0);
  useEffect(() => {
    let callOff: (() => void) | undefined;
    if (sky) {
      const at: Land = { colour: new THREE.Color(landColour), z: landZ };
      const gate = programGateOf(gl);
      if (!gate) sky.update(day, clouds, at);
      else if (!gate.run(() => sky.update(day, clouds, at))) callOff = gate.whenReady(() => setSkyTry((n) => n + 1));
      scene.environment = sky.environment;
      scene.environmentIntensity = skyFill(day.cover, day.direction[2]);
      scene.environmentRotation.set(0, 0, 0);
      const fog = new THREE.FogExp2(0xffffff, HAZE_DENSITY);
      fog.color.setRGB(...day.haze);
      scene.fog = fog;
    } else {
      scene.environment = studioEnvironment(gl);
      scene.environmentIntensity = STUDIO.environment;
      scene.environmentRotation.copy(STUDIO_ROTATION);
      scene.fog = null;
    }
    // Read by the composer: whether a frame can be complete (firstFrames.ts).
    scene.userData.lit = !callOff;
    invalidate();
    return callOff;
  }, [sky, day, clouds, landColour, landZ, gl, scene, memory, invalidate, skyTry]);

  const setHaze = (camera: THREE.Camera, model: THREE.Box3): void => {
    const fog = scene.fog as THREE.FogExp2 | null;
    if (!sky || !fog) return;
    const density = isFarEye(camera) ? HAZE_DENSITY : hazeAt(camera.position, model);
    // The air between would hide what a far eye looks at; a parallel view has no distance.
    fog.density = isFarEye(camera) ? 0 : density;
    sky.haze(density);
  };

  useEffect(() => {
    gl.toneMapping = TONE_MAPPING[toneMapping];
    invalidate();
  }, [toneMapping, gl, invalidate]);

  useEffect(() => {
    setFinishLight(true, glossy);
    invalidate();
  }, [glossy, invalidate]);

  // Leaving: the renderer as R3F made it (ACES Filmic, exposure 1) and a bare scene.
  useEffect(() => {
    const release = holdGloss();
    return () => {
      gl.toneMapping = THREE.ACESFilmicToneMapping;
      gl.toneMappingExposure = 1;
      scene.environment = null;
      scene.environmentIntensity = 1;
      scene.environmentRotation.set(0, 0, 0);
      scene.fog = null;
      delete scene.userData.lit;
      release();
      invalidate();
    };
  }, [gl, scene, invalidate]);

  // DEV: the verify driver reads the light.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as Record<string, unknown>).__caddSunLight = useSunLight;
  }, []);

  return (
    <>
      {sky && <primitive object={sky.dome} />}
      <SunShadow3D key={`${memory}|${studio}|${roomLight}`} studio={studio} rooms={roomLight && !studio} shadows={shadows} quality={quality} exposure={(studio ? STUDIO.exposure : day.exposure) * stops} onModel={setHaze} />
    </>
  );
};

export default RealLight3D;
