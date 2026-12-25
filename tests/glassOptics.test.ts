/**
 * Clear glass in numbers (scene3d/glassOptics.ts), the same numbers in the
 * shader code, and one owner of see-through blending when a face carries both
 * the finish patch and the mirror patch.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { GLASS_GLSL, faceDepth, faceMirror, glassFresnel, paneTransmission } from '../src/render/scene3d/glassOptics';
import { MirrorMaterials, patchMirrorFragment } from '../src/render/scene3d/mirrorMaterial';
import { isMirrored, markMirrored } from '../src/render/scene3d/mirrorHooks';
import { drawnRoughness, finishPatch, finishUniforms, patchFinishFragment } from '../src/render/scene3d/realGloss';
import { strengthOf } from '../src/render/scene3d/ssrReflectPass';

const cosOf = (degrees: number): number => Math.cos((degrees * Math.PI) / 180);

/** The three functions of the shader, run as script: scalars only, so the text is nearly the same. */
const shaderGlass = (): { glassMirror: (c: number, sheet: number) => number; glassDepth: (o: number, c: number, sheet: number) => number; glassVeil: (o: number, r: number) => number } => {
  const body = GLASS_GLSL.replace(/^#.*$/gm, '')
    .replace(/const in float /g, '')
    .replace(/^float (\w+)\(/gm, 'function $1(')
    .replace(/\tfloat /g, '\tconst ');
  return new Function(
    `const { pow, sqrt, min, max } = Math;
     const saturate = (x) => min(1, max(0, x));
     const mix = (a, b, t) => a + (b - a) * t;
     const smoothstep = (a, b, x) => { const t = saturate((x - a) / (b - a)); return t * t * (3 - 2 * t); };
     ${body}
     return { glassMirror, glassDepth, glassVeil };`,
  )();
};

describe('clear glass', () => {
  it('lets through what 6 mm of clear plate does, straight on and at an angle', () => {
    const through = (degrees: number) => paneTransmission(0.12, cosOf(degrees));
    expect(through(0)).toBeCloseTo(0.88, 3);
    expect(through(45)).toBeGreaterThan(0.84);
    expect(through(60)).toBeCloseTo(0.78, 1);
    expect(through(70)).toBeGreaterThan(0.6);
    expect(through(70)).toBeLessThan(0.7);
    expect(through(80)).toBeCloseTo(0.35, 1);
    expect(through(90)).toBeLessThan(1e-6);
  });

  it('dims a low view once, not twice', () => {
    // About eighty-one degrees off: the mirror laid on twice left 1.4 %.
    expect(paneTransmission(0.12, 0.15)).toBeGreaterThan(0.18);
  });

  it('mirrors 4 % at each surface straight on and everything at a grazing angle', () => {
    expect(glassFresnel(1)).toBeCloseTo(0.0426, 3);
    expect(glassFresnel(0)).toBeCloseTo(1, 6);
    expect(faceMirror(1, true)).toBeCloseTo(0.0817, 3);
    expect(faceMirror(1, false)).toBe(glassFresnel(1));
  });

  it('looks the same as one sheet as with both its faces', () => {
    for (const degrees of [0, 30, 60, 70]) expect(paneTransmission(0.12, cosOf(degrees), true)).toBeCloseTo(paneTransmission(0.12, cosOf(degrees)), 1);
    expect(paneTransmission(0.5, 1, true)).toBeCloseTo(0.5, 6);
    expect(paneTransmission(0.5, 1)).toBeCloseTo(0.5, 6);
  });

  it('holds at both ends: no body at all, and opaque', () => {
    expect(faceDepth(0, 1, false)).toBe(0);
    expect(paneTransmission(0, 1)).toBeCloseTo((1 - glassFresnel(1)) ** 2, 6);
    expect(paneTransmission(1, 1)).toBe(0);
    expect(faceDepth(1, 0.2, true)).toBe(1);
  });

  it('is the same in the shader', () => {
    const g = shaderGlass();
    for (const sheet of [0, 1])
      for (const cos of [0.02, 0.15, 0.5, 1]) {
        expect(g.glassMirror(cos, sheet)).toBeCloseTo(faceMirror(cos, sheet === 1), 4);
        for (const o of [0, 0.12, 0.6, 1]) expect(g.glassDepth(o, cos, sheet)).toBeCloseTo(faceDepth(o, cos, sheet === 1), 4);
      }
    expect(g.glassVeil(0.12, 0.04)).toBeCloseTo(0.1, 5);
    // Frosted and milky glass show their own colour.
    expect([g.glassVeil(0.12, 0.6), g.glassVeil(0.9, 0.04)]).toEqual([1, 1]);
  });
});

describe('finish and mirror on one face', () => {
  const std = THREE.ShaderLib.standard.fragmentShader;

  it('leave the blending to the mirror, and the finish still says how strong it is', () => {
    const f = patchMirrorFragment(patchFinishFragment(std));
    const at = (x: string) => f.indexOf(x);
    // The mirror says so before the finish asks.
    expect(at('#define MIRROR_GLASS')).toBeGreaterThan(-1);
    expect(at('#define MIRROR_GLASS')).toBeLessThan(at('#ifndef MIRROR_GLASS'));
    expect(at('#ifndef MIRROR_GLASS')).toBeLessThan(at('surfCover'));
    expect(at('#define SURF_FINISH')).toBeLessThan(at('#ifdef SURF_FINISH'));
    expect(at('mirF = saturate( mirF * surfMirror )')).toBeGreaterThan(at('#ifdef SURF_FINISH'));
    // Both bring the optics; the second copy is left out.
    expect(f.split('#ifndef GLASS_OPTICS')).toHaveLength(3);
    // The sky has the brightness the light set it to, with and without a background.
    expect(f).not.toContain('mirSky');
  });

  it('keep what a roughness image says', () => {
    const f = patchFinishFragment(std);
    const unset = f.indexOf('roughnessFactor = 0.0');
    expect(f.lastIndexOf('#ifndef USE_ROUGHNESSMAP', unset)).toBeGreaterThan(f.lastIndexOf('#endif', unset));
  });

  it('join in one program without losing a uniform', () => {
    const m = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.12 });
    const own = finishUniforms({ opacity: 0.12, surface: { reflection: 0.5 } });
    m.onBeforeCompile = finishPatch(own) as never;
    const all = new MirrorMaterials({});
    all.patch(m, false);
    const sh = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: std };
    m.onBeforeCompile(sh as never, {} as never);
    expect(sh.uniforms.surfReflect.value).toBe(0.5);
    expect(sh.uniforms.mirWater.value).toBe(0);
    // Water on the same material: the running program hears of it.
    all.patch(m, true);
    expect(sh.uniforms.mirWater.value).toBe(1);
    all.release();
  });
});

describe('what mirrors by plane', () => {
  it('leaves the screen-space reflection to every other face', () => {
    const glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.12, roughness: 0.04 });
    const frosted = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.12, roughness: 0.04 });
    const before = strengthOf(glass);
    expect(before).toBeGreaterThan(0);
    const undo = markMirrored(glass);
    expect([strengthOf(glass), strengthOf(frosted)]).toEqual([0, before]);
    undo();
    expect(isMirrored(glass)).toBe(false);
    expect(strengthOf(glass)).toBe(before);
  });

  it('reads glass without a stated finish as clear, frosted glass and cloth as they are', () => {
    expect(drawnRoughness({ opacity: 0.12, roughness: 0.9, metalness: 0 })).toBeLessThan(0.1);
    expect(drawnRoughness({ opacity: 0.12, roughness: 0.35, metalness: 0 })).toBe(0.35);
    expect(drawnRoughness({ opacity: 0.85, roughness: 0.85, metalness: 0 })).toBe(0.85);
    expect(drawnRoughness({ opacity: 1, roughness: 0.9, metalness: 0 })).toBe(0.9);
  });
});
