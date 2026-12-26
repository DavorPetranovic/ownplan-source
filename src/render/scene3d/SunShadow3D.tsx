/**
 * The sun under realistic light: its directional light with the near shadow
 * map, the light that carries the far one, and the camera's depth range, which
 * reads the same walk over the model (`scanCasters`). See `sunShadow.ts`.
 *
 * A map is drawn only when its key changes: the sun, what casts, or where the
 * map stands. An orbit that stays within the fitted ball draws none. The third
 * light carries how much of the sky each place sees (`skyOpen.ts`), drawn
 * when what is built changes; a fourth, in a model with lamps, what their
 * light reaches (`lampLight.ts`).
 */
import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { Quality3D } from '@state/realLight';
import { useStore } from '@state/store';
import { useSunLight } from '@state/sunLight';
import { afterMirror, beforeMirror } from './mirrorHooks';
import type { PanControls } from '../cameraBridge';
import { useShownLamps } from './Lamps3D';
import { lampEntries, lampKey, lampLift, lampsCarry } from './lampEntries';
import { LAMP_REACH_OF, createLampLight } from './lampLight';
import { installLampLights, lampKneeAt } from './lampShader';
import { lightUnderway } from './lightUnderway';
import { programGateOf } from './programGate';
import { MotionWatch, underPressure } from './renderScale';
import { RoomLight, lookKey, roomExposure, roomRows, type RoomStats, type RoomSun } from './roomLight';
import { createSkyOpen } from './skyOpen';
import { eyeUpClose, farEyeNear, isFarEye } from './farEye';
import { applySunFit, drawShadowMaps, fitKey, fitSun, installSunShadows, roomBall, scanCasters, setShadowSize, viewBall, type CasterScan, type ShadowBall } from './sunShadow';
import { sunPlaced } from './sunHooks';

const NEAR_SIZE: Record<Quality3D, number> = { high: 4096, laptop: 2048 };
const FAR_SIZE: Record<Quality3D, number> = { high: 2048, laptop: 1024 };
/** Round all that casts. */
const wholeBall = (all: THREE.Box3): ShadowBall => {
  const sphere = all.getBoundingSphere(new THREE.Sphere());
  return { centre: sphere.center, radius: Math.max(sphere.radius, 1000) };
};

/** While the model keeps changing (a drag), what is drawn for all of it waits until it has held still this long, ms. */
const QUIET = 250;
/** Pictures of the rooms are drawn between frames for this long at a time, ms. */
const ROOM_STEP = 7;

/** What one of the costly pictures was drawn for, the newest state seen and when, and the timer that comes back for it. */
interface Kept {
  light: THREE.Light | null;
  drawn: string;
  seen: string;
  at: number;
  timer: number;
  /** Its programs are being compiled: it is drawn when they are there. */
  waits: boolean;
}
const kept = (): Kept => ({ light: null, drawn: '', seen: '', at: -1e9, timer: 0, waits: false });

/** True when the picture has to be drawn now: the first change after a pause at once, a stream of them when it ends. */
const due = (s: Kept, light: THREE.Light, key: string, now: number, again: () => void): boolean => {
  if (s.waits) return false;
  if (s.light !== light) Object.assign(s, { light, drawn: '', at: -1e9 });
  if (key === s.drawn) return false;
  const quiet = now - s.at;
  if (key !== s.seen) Object.assign(s, { seen: key, at: now });
  window.clearTimeout(s.timer);
  if (s.drawn !== '' && quiet < QUIET) {
    s.timer = window.setTimeout(again, QUIET + 10);
    return false;
  }
  s.drawn = key;
  return true;
};

/**
 * The depth range that holds the model: the near plane moves out with the view,
 * the far plane only ever grows. `solid`: what stands on the ground, casting or not.
 */
export const depthRange = (eye: THREE.Vector3, distance: number, all: THREE.Box3, solid: THREE.Box3): { near: number; far: number } => {
  if (all.isEmpty()) return { near: 10, far: 0 };
  // Among the built parts something may stand right beside the eye.
  const beside = !solid.isEmpty() && solid.distanceToPoint(eye) < 1000;
  const near = beside ? Math.min(60, Math.max(10, distance / 100)) : Math.min(2000, Math.max(20, distance / 100, all.distanceToPoint(eye) * 0.5));
  const far = Math.hypot(
    Math.max(Math.abs(all.min.x - eye.x), Math.abs(all.max.x - eye.x)),
    Math.max(Math.abs(all.min.y - eye.y), Math.abs(all.max.y - eye.y)),
    Math.max(Math.abs(all.min.z - eye.z), Math.abs(all.max.z - eye.z)),
  );
  return { near: Math.min(near, 2000), far: far * 1.05 };
};

interface SunShadowStats {
  nearDraws: number;
  farDraws: number;
  skyDraws: number;
  lampDraws: number;
  lampMs: number;
  radius: number;
  scanMs: number;
  room?: RoomStats;
}

/**
 * `exposure`: the renderer's under the open sky; in a room the camera opens up from there.
 * `rooms`: light passed on inside rooms; off, the sky alone lights them. `studio`: an even room in place of the
 * sky, which lights every place alike. Mounted anew when either changes.
 * `onModel`: each frame, the camera and the bounds of all that stands in the scene.
 */
export const SunShadow3D = ({ shadows, quality, exposure, studio, rooms: lit, onModel }: {
  shadows: boolean;
  quality: Quality3D;
  exposure: number;
  studio: boolean;
  rooms: boolean;
  onModel: (camera: THREE.Camera, all: THREE.Box3) => void;
}) => {
  const colour = useSunLight((s) => s.colour);
  const intensity = useSunLight((s) => s.intensity);
  const invalidate = useThree((s) => s.invalidate);
  const near = useRef<THREE.DirectionalLight>(null);
  const far = useRef<THREE.DirectionalLight>(null);
  const open = useRef<THREE.DirectionalLight>(null);
  const lamp = useRef<THREE.DirectionalLight>(null);
  const gl = useThree((s) => s.gl);
  const get = useThree((s) => s.get);
  const gate = programGateOf(gl);
  const targets = useMemo(() => [new THREE.Object3D(), new THREE.Object3D()], []);
  const drawn = useRef({ near: '', far: '' });
  const stats = useRef<SunShadowStats>({ nearDraws: 0, farDraws: 0, skyDraws: 0, lampDraws: 0, lampMs: 0, radius: 0, scanMs: 0 });
  const skyOpen = useMemo(() => createSkyOpen(gl, quality, roomRows(quality)), [gl, quality]);
  const room = useMemo(() => new RoomLight(gl, skyOpen, quality, invalidate), [gl, skyOpen, quality, invalidate]);
  const roomsWait = useRef<(() => void) | null>(null);
  const rooms = useRef({ ...kept(), lit: '', loop: 0, watch: new MotionWatch(), picked: [] as unknown[], pickedAt: -1e9, model: null as unknown });
  useEffect(() => {
    const r = rooms.current;
    stats.current.room = room.stats;
    return () => {
      window.clearTimeout(r.timer);
      window.cancelAnimationFrame(r.loop);
      roomsWait.current?.();
      roomsWait.current = null;
      Object.assign(r, { loop: 0, drawn: '', lit: '' });
      lightUnderway.delete(r);
      room.dispose();
    };
  }, [room]);
  const relit = useRef(kept());
  const sky = useRef(kept());
  useEffect(
    () => () => {
      window.clearTimeout(sky.current.timer);
      sky.current.drawn = '';
      skyOpen.dispose();
    },
    [skyOpen],
  );
  const levels = useStore((s) => s.model.levels);
  // With a lamp in the model its light stays mounted, on or off: a switch compiles nothing.
  const anyLamp = useStore((s) => Object.keys(s.model.lamps ?? {}).length > 0);
  const shownLamps = useShownLamps();
  const lights = useMemo(() => lampEntries({ levels }, shownLamps, LAMP_REACH_OF[quality]), [levels, shownLamps, quality]);
  const lightsKey = useMemo(() => lampKey(lights), [lights]);
  const lampLight = useMemo(() => (anyLamp ? createLampLight(gl, quality) : null), [gl, quality, anyLamp]);
  const lampsKept = useRef(kept());
  useEffect(
    () => () => {
      window.clearTimeout(lampsKept.current.timer);
      lampsKept.current.drawn = '';
      lampLight?.dispose();
    },
    [lampLight],
  );
  useMemo(() => {
    installSunShadows();
    installLampLights();
  }, []);
  const maps = shadows || anyLamp;
  // The frame sets the exposure, so a new one needs a frame.
  useEffect(() => invalidate(), [exposure, invalidate]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as Record<string, unknown>).__caddSunShadow = stats.current;
  }, []);

  useEffect(() => {
    drawn.current = { near: '', far: '' };
    [near.current, far.current].forEach((l, i) => {
      if (!l) return;
      l.target = targets[i];
      l.shadow.autoUpdate = false;
      setShadowSize(l, (i ? FAR_SIZE : NEAR_SIZE)[quality]);
    });
    invalidate();
  }, [targets, quality, shadows, maps, intensity, colour, invalidate]);

  /** Draws one of the costly pictures; without all its programs it counts as not drawn, and comes again when they are there. */
  const complete = (k: Kept, draw: () => void): boolean => {
    if (!gate || gate.run(draw)) {
      if (!gate) draw();
      return true;
    }
    Object.assign(k, { drawn: '', waits: true });
    gate.owed.add(k);
    gate.whenReady(() => {
      k.waits = false;
      gate.owed.delete(k);
      invalidate();
    });
    return false;
  };

  /** The pictures of the rooms when what they show has changed, drawn between frames while the view is still. */
  const drawRooms = (scene: THREE.Scene, scan: CasterScan, now: number): void => {
    const r = rooms.current;
    const { model, selection, multiSelection } = useStore.getState();
    const picked = [selection, multiSelection];
    if (picked.some((p, i) => p !== r.picked[i])) Object.assign(r, { picked, pickedAt: now });
    const key = `${scan.placeKey}|${lookKey(scene)}`;
    const light = open.current;
    // They show the model as a frame draws it: after the first one with nothing left out.
    if (!light) return;
    if (gate && (!gate.whole || gate.busy)) {
      // Nothing else may ask for a frame once the view rests.
      roomsWait.current ??= gate.whenFinished(() => {
        roomsWait.current = null;
        invalidate();
      });
      return;
    }
    // A selection takes solids out of their bucket and colours them: the rooms stay as they are.
    if (r.light === light && key !== r.drawn && r.drawn !== '' && r.model === model && now - r.pickedAt < 2 * QUIET) {
      Object.assign(r, { drawn: key, seen: key, at: now });
      return;
    }
    if (!due(r, light, key, now, invalidate)) return;
    r.model = model;
    const eye = () => get().camera;
    room.begin({
      scene,
      casters: scan.casters,
      ground: scan.ground,
      built: scan.built,
      before: (camera) => beforeMirror(camera, scene),
      after: () => afterMirror(eye(), scene),
      quiet: [near, far, open, lamp].flatMap((l) => (l.current ? [l.current] : [])),
    });
    const step = (): void => {
      r.loop = 0;
      if (!gate?.busy && !r.watch.moving(eye(), performance.now()) && room.step(ROOM_STEP)) {
        invalidate();
        return;
      }
      if (room.busy) r.loop = window.requestAnimationFrame(step);
    };
    if (!r.loop) r.loop = window.requestAnimationFrame(step);
  };

  /** Light on those pictures when any of it has changed, before the frame is drawn. */
  const lightRooms = (scene: THREE.Scene, scan: CasterScan): void => {
    const above = open.current;
    const { direction, colour, intensity: strength } = useSunLight.getState();
    const env = scene.environment;
    if (!above?.shadow.map || !env) return;
    const s = stats.current;
    const key = [direction, colour, strength, env.id, scene.environmentIntensity, s.skyDraws, s.lampDraws, lamp.current?.shadow.intensity, room.stats.pictures, room.ready, drawn.current.far, shadows].join('|');
    const r = rooms.current;
    if (key === r.lit || relit.current.waits) return;
    r.lit = key;
    const sun = near.current;
    const coarse = shadows && strength > 0 ? far.current : null;
    if (room.ready && sun && coarse) {
      // The far map of a wide site is coarser than a roof is high, so for the rooms the sun's own map stands round the buildings.
      // The frame draws both again: the near one round what the eye looks at, the far one with what the plants cast by then.
      applySunFit(sun, fitSun(new THREE.Vector3(...direction), roomBall(scan.built, wholeBall(scan.all)), sun.shadow.mapSize.x, scan.all), 'plain');
      sunPlaced(scene);
      drawn.current.near = '';
      const again = coarse.shadow.needsUpdate;
      drawShadowMaps(gl, scene, again ? [sun, coarse] : [sun], []);
      coarse.shadow.needsUpdate = again;
    }
    const now: RoomSun = {
      direction,
      light: [colour[0] * strength, colour[1] * strength, colour[2] * strength],
      near: coarse && sun,
      far: coarse,
      open: above,
      lamp: lampLight ? lamp.current : null,
      environment: env,
      environmentIntensity: scene.environmentIntensity,
      environmentRotation: scene.environmentRotation,
    };
    if (!complete(relit.current, () => room.relight(now))) r.lit = '';
  };

  const openUp = (eye: THREE.Vector3): void => {
    gl.toneMappingExposure = exposure * roomExposure(room.lightAt(eye), lights.length ? lampsCarry(useSunLight.getState().night) : 0);
    // Not a depth to clear here: where the camera's knee sits for the light of lamps (`lampShader.ts`).
    if (lamp.current) lamp.current.shadow.bias = lampKneeAt(gl.toneMappingExposure);
  };

  useFrame(({ scene, camera, controls }) => {
    const sun = near.current;
    if (!sun) return;
    const t0 = performance.now();
    scene.updateMatrixWorld();
    const scan = scanCasters(scene);
    onModel(camera, scan.all);
    const { direction, intensity: strength } = useSunLight.getState();
    const dir = new THREE.Vector3(...direction);
    const target = ((controls as PanControls | null)?.target as THREE.Vector3 | undefined) ?? new THREE.Vector3();

    const cam = camera as THREE.PerspectiveCamera;
    if (cam.isPerspectiveCamera) {
      const away = cam.position.distanceTo(target);
      const r = depthRange(cam.position, away, scan.all, scan.solid);
      if (isFarEye(cam)) r.near = farEyeNear(away);
      if (Math.abs(cam.near - r.near) > cam.near * 0.1 || cam.far < r.far) {
        cam.near = r.near;
        cam.far = Math.max(cam.far, r.far);
        cam.updateProjectionMatrix();
      }
    }

    const above = open.current;
    // Without shadows nothing casts: the whole sky is seen, and a lamp shines through walls.
    if (above && due(sky.current, above, scan.builtKey, t0, invalidate)) {
      const done = complete(sky.current, () => skyOpen.update(above, studio ? [] : [...scan.casters, ...scan.ground], scan.built));
      room.weigh();
      if (done) stats.current.skyDraws++;
    }
    if (lit) drawRooms(scene, scan, t0);
    if (room.busy || (lit ? [rooms.current, sky.current] : [sky.current]).some((k) => k.drawn !== k.seen)) lightUnderway.add(rooms.current);
    else lightUnderway.delete(rooms.current);
    if (lamp.current) lamp.current.shadow.intensity = lampLift(useSunLight.getState().night);
    if (lampLight && lamp.current && due(lampsKept.current, lamp.current, `${scan.builtKey}|${lightsKey}`, t0, invalidate)) {
      const t = performance.now();
      const light = lamp.current;
      if (complete(lampsKept.current, () => lampLight.update(light, lights, [...scan.casters, ...scan.ground], scan.built))) stats.current.lampDraws++;
      stats.current.lampMs = performance.now() - t;
    }

    const coarse = far.current;
    if (!shadows || !coarse || scan.all.isEmpty() || strength <= 0) {
      sun.position.copy(dir);
      sun.target.position.set(0, 0, 0);
      sun.updateMatrixWorld();
      sun.target.updateMatrixWorld();
      sunPlaced(scene);
      lightRooms(scene, scan);
      openUp(cam.position);
      return;
    }
    // What the maps of an incomplete frame lack is in none of the keys.
    if (gate && !gate.whole) drawn.current = { near: '', far: '' };
    const whole = wholeBall(scan.all);
    const ball = viewBall(eyeUpClose(cam, target), target, scan.built, whole);
    const place = (light: THREE.DirectionalLight, b: ShadowBall, which: 'near' | 'far') => {
      // Keep the last complete map. Its key stays dirty until the settled frame.
      if (underPressure(gl) && drawn.current[which] && light.shadow.map) return;
      const fit = fitSun(dir, b, light.shadow.mapSize.x, scan.all);
      const key = `${scan.key}|${light.shadow.mapSize.x}|${fitKey(fit)}`;
      if (key === drawn.current[which]) return;
      drawn.current[which] = key;
      applySunFit(light, fit, which === 'far' ? 'plain' : quality === 'high' ? 'many' : 'few');
      light.shadow.needsUpdate = true;
      stats.current[which === 'near' ? 'nearDraws' : 'farDraws']++;
    };
    place(coarse, whole, 'far');
    lightRooms(scene, scan);
    place(sun, ball, 'near');
    sunPlaced(scene);
    openUp(cam.position);
    stats.current.radius = ball.radius;
    stats.current.scanMs = performance.now() - t0;
  });

  return (
    <>
      <directionalLight ref={near} color={new THREE.Color(...colour)} intensity={intensity} castShadow={maps} />
      {/* Carry the far map, the open sky and the lamps, in this order, and give no light. */}
      {maps && <directionalLight ref={far} color="#000000" castShadow />}
      {maps && <directionalLight ref={open} color="#000000" castShadow />}
      {anyLamp && <directionalLight ref={lamp} color="#000000" castShadow />}
      {/* Gives no light either: its being there picks the lamps' lighter shader (`lampShader.ts`). */}
      {anyLamp && quality === 'laptop' && <hemisphereLight args={['#000000', '#000000', 0]} />}
      <primitive object={targets[0]} />
      <primitive object={targets[1]} />
    </>
  );
};
