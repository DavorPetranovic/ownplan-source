/**
 * 3D screen effects composer, loaded on demand by PostEffects3D when Effects
 * are switched on.
 *
 * A postprocessing `EffectComposer` takes over the frame at useFrame
 * priority 1 (`onLive` tells PostEffects3D to move the gizmo's Hud to 2):
 *   RenderPass -> [N8AO (ambient occlusion)] -> [SsrReflectPass] -> [bloom] + tone mapping -> SMAA.
 * three tone-maps only when it renders to the screen, so inside the composer
 * the `ToneMappingEffect` does it, following the renderer's operator and
 * exposure (whatever the environment-light test sets on `gl`).
 *
 * Every effect is complete on its frame: N8AO with accumulation off, no TAA,
 * nothing temporal: no progressive render, no grain that settles.
 *
 * The canvas stays transparent: the composer clears to alpha 0 and keeps
 * alpha through every pass, so the CSS background shows as before.
 */
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import {
  BloomEffect,
  EffectComposer,
  EffectPass,
  RenderPass,
  SMAAEffect,
  SMAAPreset,
  ToneMappingEffect,
  ToneMappingMode,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import type { Effects3D } from '@core/index';
import type { Quality3D } from '@state/realLight';
import type { PreviewMode } from './adaptiveScale';
import { FirstFrames } from './firstFrames';
import { programGateOf } from './programGate';
import { drawnSize, renderScaleOf } from './renderScale';
import { finiteGlow } from './finiteGlow';
import { SsrReflectPass } from './ssrReflectPass';
import { useMovingScale } from './useMovingScale';

/** three's tone mapping operator -> the matching ToneMappingEffect mode. */
const toneModeOf = (t: THREE.ToneMapping): ToneMappingMode => {
  switch (t) {
    case THREE.AgXToneMapping:
      return ToneMappingMode.AGX;
    case THREE.NeutralToneMapping:
      return ToneMappingMode.NEUTRAL;
    case THREE.ReinhardToneMapping:
      return ToneMappingMode.REINHARD;
    case THREE.CineonToneMapping:
      return ToneMappingMode.CINEON;
    case THREE.LinearToneMapping:
    case THREE.NoToneMapping:
      return ToneMappingMode.LINEAR;
    default:
      return ToneMappingMode.ACES_FILMIC;
  }
};

/** N8AO in model units (mm): a room-scale radius, single frame. */
const configureAo = (ao: N8AOPostPass, daylight: boolean, quality: Quality3D): void => {
  const c = ao.configuration;
  // In daylight the soft shade under a chair or a car reaches as far as the thing is high.
  c.aoRadius = daylight ? 1200 : 600;
  c.distanceFalloff = daylight ? 2 : 1;
  // Daylight fills corners from the sky, so they darken less than under the plain rig.
  c.intensity = daylight ? 1.6 : 2.5;
  c.aoSamples = 16;
  c.denoiseSamples = 8;
  c.denoiseRadius = 12;
  c.halfRes = quality === 'laptop';
  c.accumulate = false;
  // The composer works in linear colour; the final pass encodes sRGB.
  c.gammaCorrection = false;
};

interface Built {
  composer: EffectComposer;
  ao: N8AOPostPass | null;
  ssr: SsrReflectPass | null;
  tone: ToneMappingEffect;
  glow: BloomEffect | null;
}

interface Composer3DProps {
  mode: Effects3D;
  /** Glow round what is brighter than white, 0 to 1. */
  bloom: number;
  /** Realistic light is on. */
  daylight: boolean;
  quality: Quality3D;
  preview: PreviewMode;
  /** Called with true once the composer draws the frame, false when it stops. */
  onLive: (live: boolean) => void;
}

/** Samples per pixel of a picture at rest; edges of a moving one are left to the last pass. */
const SAMPLES = 4;

/** Every buffer behind the picture at a size of its own; the last pass spreads it over the canvas. */
const sizeBuffers = (composer: EffectComposer, w: number, h: number): void => {
  if (composer.inputBuffer.width === w && composer.inputBuffer.height === h) return;
  composer.inputBuffer.setSize(w, h);
  composer.outputBuffer.setSize(w, h);
  // Of the passes' own: the depth they share, made by the composer on demand.
  (composer as unknown as { depthRenderTarget: THREE.WebGLRenderTarget | null }).depthRenderTarget?.setSize(w, h);
  for (const pass of composer.passes) pass.setSize(w, h);
};

/** Glow starts this far above white, measured after exposure. */
const GLOW_FROM = 1.6;

const Composer3D = ({ mode, bloom, daylight, quality, preview, onLive }: Composer3DProps) => {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const dpr = useThree((s) => s.viewport.dpr);
  const invalidate = useThree((s) => s.invalidate);

  const glows = bloom > 0;
  const both = useMemo<{ still: Built; moving: Built | null }>(() => {
    const build = (samples: number): Built => {
      const simplify = preview === 'adaptive' && samples === 0;
      const composer = new EffectComposer(gl, { frameBufferType: THREE.HalfFloatType, multisampling: samples });
      composer.autoRenderToScreen = true;
      composer.addPass(new RenderPass(scene, camera));
      const ao = mode === 'off' ? null : new N8AOPostPass(scene, camera, 1, 1);
      if (ao) {
        configureAo(ao, daylight, simplify ? 'laptop' : quality);
        composer.addPass(ao);
      }
      const ssr = mode === 'ao-ssr' && !simplify ? new SsrReflectPass(scene, camera) : null;
      if (ssr) composer.addPass(ssr);
      const tone = new ToneMappingEffect({ mode: toneModeOf(gl.toneMapping) });
      const glow = glows ? finiteGlow(new BloomEffect({ mipmapBlur: true, luminanceThreshold: GLOW_FROM, luminanceSmoothing: 0.2, radius: 0.7 })) : null;
      composer.addPass(glow ? new EffectPass(camera, glow, tone) : new EffectPass(camera, tone));
      composer.addPass(new EffectPass(camera, new SMAAEffect({ preset: SMAAPreset.HIGH })));
      return { composer, ao, ssr, tone, glow };
    };
    // Two sets of buffers where a moving picture has fewer pixels: sizing one set anew takes half a second on a small machine.
    return { still: build(SAMPLES), moving: preview !== 'full' ? build(0) : null };
  }, [gl, scene, camera, mode, glows, daylight, quality, preview]);

  useEffect(() => {
    both.still.composer.setSize(size.width, size.height, false);
    invalidate();
  }, [both, size.width, size.height, dpr, invalidate]);

  useEffect(() => {
    onLive(true);
    return () => {
      onLive(false);
      for (const b of [both.still, both.moving]) {
        b?.composer.dispose();
        b?.ao?.depthMipAtlas?.dispose();
      }
      invalidate();
    };
  }, [both, invalidate, onLive]);

  // Dev-only hook for scripted checks: the passes, and frame timing.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as Record<string, unknown>;
    w.__caddPost3d = { ...both.still, moving: both.moving, mode, scale: () => renderScaleOf(gl) };
    return () => {
      if ((w.__caddPost3d as Built | undefined)?.composer === both.still.composer) delete w.__caddPost3d;
    };
  }, [both, mode, gl]);

  useMovingScale(quality, preview);

  // A picture for a sheet has no gate: it is drawn when everything is there.
  const first = useRef<FirstFrames | null>(null);
  useLayoutEffect(() => {
    const gate = programGateOf(gl);
    if (!gate) return;
    const frames = (first.current = new FirstFrames(gl, gate, invalidate));
    return () => {
      first.current = null;
      frames.dispose();
    };
  }, [gl, invalidate]);

  useFrame((_, delta) => {
    const size = drawnSize(gl);
    const built = (renderScaleOf(gl) < 1 && both.moving) || both.still;
    sizeBuffers(built.composer, size.x, size.y);
    const mode = toneModeOf(gl.toneMapping);
    if (built.tone.mode !== mode) built.tone.mode = mode;
    if (built.glow) {
      // The pass sees the scene before exposure.
      built.glow.luminanceMaterial.threshold = GLOW_FROM / gl.toneMappingExposure;
      built.glow.luminanceMaterial.smoothing = 1 / gl.toneMappingExposure;
      built.glow.intensity = bloom;
    }
    // One walk for all the drawings of a frame: nothing moves between them.
    scene.updateMatrixWorld();
    const walks = scene.matrixWorldAutoUpdate;
    scene.matrixWorldAutoUpdate = false;
    const draw = (): void => built.composer.render(delta);
    const { lit } = scene.userData;
    try {
      if (first.current) first.current.draw({ scene, camera, target: built.composer.inputBuffer, light: !daylight || lit === true ? 'whole' : lit === false ? 'part' : 'none', daylight, draw });
      else draw();
    } finally {
      scene.matrixWorldAutoUpdate = walks;
    }
  }, 1);

  return null;
};

export default Composer3D;
