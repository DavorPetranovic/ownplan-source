/**
 * Key directional light ("sun") of the plain 3D view (realistic light has its
 * own, SunShadow3D.tsx). Unlike a static light, it
 * re-anchors itself to the scene's mesh bounding sphere every rendered frame —
 * model coordinates here are real site coordinates (survey metres above datum,
 * in mm), so a fixed position/shadow frustum around the world origin can sit
 * *below* the site or miss it entirely. Following the scene keeps the light
 * angle constant while the shadow's orthographic frustum always brackets the
 * model tightly (tighter frustum = better shadow-map resolution too).
 *
 * The box traversal only runs while the sun casts a shadow, and only when the
 * demand frameloop actually draws a frame. Without a shadow the light just
 * keeps the same direction (`placeSunWithoutShadow`): a walk over every mesh
 * per frame cost tens of milliseconds on a large model and changed nothing on
 * screen.
 *
 * Stage 17 (decision 8): while it casts, the sun measures each frame's shadow
 * cost (the walk plus three's shadow pass, `shadowBudget.ts`) and switches
 * shadows off with a notice when the median of a few frames is over budget.
 */
import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useDisplayPrefs } from '@state/displayPrefs';
import { PLAIN_SUN } from '@state/sunLight';
import { useStore } from '@state/store';
import { underPressure } from './renderScale';
import { sceneMeshBox } from './sceneBox';
import { DEFAULT_SHADOW_BUDGET, ShadowBudgetMonitor, meterShadowPass, type ShadowSample } from './shadowBudget';

/** Fixed sun direction (from the scene toward the sun). */
export const SUN_DIR = new THREE.Vector3(...PLAIN_SUN.direction);

/**
 * Aims a light that casts no shadow: target at the origin, light one unit
 * along SUN_DIR. Same direction as the scene-following placement (the light
 * always sits at the target plus a positive multiple of SUN_DIR).
 */
export const placeSunWithoutShadow = (light: THREE.DirectionalLight, target: THREE.Object3D): void => {
  if (target.position.lengthSq() !== 0) target.position.set(0, 0, 0);
  if (!light.position.equals(SUN_DIR)) light.position.copy(SUN_DIR);
};

/** Tell the user why the shadows went (the toggle in 3D Styles brings them back). */
const shadowNotice = (s: ShadowSample): string =>
  `Shadows switched off: the shadow pass took ${s.ms.toFixed(1)} ms and ${Math.round(s.triangles / 1000).toLocaleString()}k triangles a frame ` +
  `(budget ${DEFAULT_SHADOW_BUDGET.ms} ms, ${DEFAULT_SHADOW_BUDGET.triangles / 1e6}M). Turn them back on in 3D Styles.`;

/** DEV: what the budget saw (the stress driver reads it). */
const exposeShadowBudget = (v: { suspended: number; last: ShadowSample | null }) => {
  if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__caddShadowBudget = v;
};
const budgetSeen = { suspended: 0, last: null as ShadowSample | null };

export const ShadowSun = ({ castShadow, intensity = 1.1 }: { castShadow: boolean; intensity?: number }) => {
  const lightRef = useRef<THREE.DirectionalLight>(null);
  const gl = useThree((s) => s.gl);
  const meter = useMemo(() => meterShadowPass(gl), [gl]);
  const monitor = useMemo(() => new ShadowBudgetMonitor(), []);
  const seen = useRef({ passes: meter.passes, walkMs: 0 });
  useEffect(() => {
    monitor.reset();
    seen.current = { passes: meter.passes, walkMs: 0 };
  }, [castShadow, monitor, meter]);
  // The light's target must be part of the scene graph for its matrix to update.
  const target = useMemo(() => new THREE.Object3D(), []);

  useEffect(() => {
    const light = lightRef.current;
    if (light) light.target = target;
  }, [target]);

  useFrame(({ scene }) => {
    const light = lightRef.current;
    if (!light) return;
    light.shadow.autoUpdate = !(castShadow && underPressure(gl) && light.shadow.map);
    if (!light.shadow.autoUpdate) return;
    if (!castShadow) {
      // Without a shadow the light's place does not show: a directional light
      // shades by its direction alone, which is SUN_DIR wherever the scene
      // sits. Skip the per-frame walk over every mesh (tens of ms on a large
      // model) and keep the same direction.
      placeSunWithoutShadow(light, target);
      return;
    }
    // The previous frame's shadow pass (this callback runs before the frame renders).
    if (meter.passes !== seen.current.passes) {
      seen.current.passes = meter.passes;
      const sample = { ms: meter.last.ms + seen.current.walkMs, triangles: meter.last.triangles };
      budgetSeen.last = sample;
      const over = monitor.push(sample);
      if (over && useDisplayPrefs.getState().suspendShadows()) {
        budgetSeen.suspended++;
        exposeShadowBudget(budgetSeen);
        useStore.getState().setNotice(shadowNotice(over));
        return;
      }
      exposeShadowBudget(budgetSeen);
    }
    const tWalk = performance.now();
    const box = sceneMeshBox(scene);
    seen.current.walkMs = performance.now() - tWalk;
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const radius = Math.max(sphere.radius, 1000);
    target.position.copy(sphere.center);
    light.position.copy(sphere.center).addScaledVector(SUN_DIR, radius * 2);
    if (castShadow) {
      const cam = light.shadow.camera;
      cam.left = -radius;
      cam.right = radius;
      cam.top = radius;
      cam.bottom = -radius;
      cam.near = radius * 0.5;
      cam.far = radius * 4;
      cam.updateProjectionMatrix();
      // Bias in world units (mm): scale with the scene so DoubleSide faces
      // don't acne on big sites yet small models don't get peter-panning.
      light.shadow.normalBias = Math.max(10, radius / 2000);
    }
  });

  return (
    <>
      <directionalLight ref={lightRef} intensity={intensity} castShadow={castShadow} shadow-mapSize={[2048, 2048]} />
      <primitive object={target} />
    </>
  );
};
