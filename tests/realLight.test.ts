/**
 * How finishes show under realistic light. Off must leave every value as it was.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  GLOSS_UNIFORMS,
  SPREAD_GLSL,
  finishPatch,
  finishReflectivity,
  finishUniforms,
  drawnRoughness,
  isCloth,
  patchFinishVertex,
  patchFinishFragment,
  registerToneEdge,
  setEdgesUntoned,
  setFinishLight,
  setFinishUniforms,
} from '../src/render/scene3d/realGloss';
import { SsrReflectPass, paneRoughness, patchPaneRoughness, strengthOf } from '../src/render/scene3d/ssrReflectPass';
import { surfaceExtras } from '../src/core/index';

describe('finish under realistic light', () => {
  const std = THREE.ShaderLib.standard.fragmentShader;

  it('patches three 0.169 standard fragment once, each part in its place', () => {
    const f = patchFinishFragment(std);
    const at = (x: string) => f.indexOf(x);
    expect(at('realUp')).toBeGreaterThan(at('#include <normal_fragment_maps>'));
    expect(at('realUp')).toBeLessThan(at('#include <lights_physical_fragment>'));
    expect(at('* ( surfGlow')).toBeGreaterThan(at('#include <emissivemap_fragment>'));
    expect(at('directSpecular *= surfMirror')).toBeGreaterThan(at('#include <aomap_fragment>'));
    expect(at('directSpecular *= surfMirror')).toBeLessThan(at('vec3 totalSpecular'));
    expect(at('surfCover')).toBeLessThan(at('#include <opaque_fragment>'));
    expect(at('surfCover')).toBeGreaterThan(at('#include <transmission_fragment>'));
    expect(() => patchFinishFragment('void main() {}')).toThrow(/anchor/);
  });

  it('puts a finish in its own uniforms and shares the switches', () => {
    const u = finishUniforms({ opacity: 0.4, surface: { glow: 0.5, reflection: 2 } });
    expect([u.surfGlow.value, u.surfReflect.value, u.surfGlass.value]).toEqual([0.5, 2, 1]);
    expect(u.surfFloor.value).toBe(1); // the terrain sets 0
    expect(patchFinishFragment(std)).toContain('realFloorGloss * surfFloor *');
    const sh = { uniforms: {} as Record<string, THREE.IUniform>, fragmentShader: std };
    finishPatch(u)(sh);
    expect(sh.uniforms.surfGlow).toBe(u.surfGlow);
    expect(sh.uniforms.realLit).toBe(GLOSS_UNIFORMS.realLit);
    setFinishUniforms(u, { opacity: 1 });
    expect([u.surfGlow.value, u.surfReflect.value, u.surfGlass.value]).toEqual([0, 1, 0]);
  });

  it('is cloth when its material says so and at no other number, so no slider turns glass into cloth', () => {
    const steps = Array.from({ length: 20 }, (_, i) => i / 20);
    const numbers = steps.flatMap((opacity) => steps.concat(1).flatMap((roughness) => [0, 0.2, 1].map((metalness) => ({ opacity, roughness, metalness }))));
    expect(numbers.filter((f) => isCloth(f))).toEqual([]);
    const surface = surfaceExtras({ cloth: true });
    expect(numbers.filter((f) => !isCloth({ ...f, surface }))).toEqual([]);
    expect(isCloth({ opacity: 1, surface })).toBe(false);
    const u = finishUniforms({ opacity: 0.85, roughness: 0.3, surface });
    expect(u.surfCloth.value).toBeGreaterThan(0);
    setFinishUniforms(u, { opacity: 0.85, roughness: 1 });
    expect([u.surfCloth.value, u.surfGlass.value]).toEqual([0, 1]);
    expect(finishReflectivity({ opacity: 0.85, roughness: 0.04, metalness: 0, surface })).toBe(0);
  });

  it('rougher glass only gets more frosted: the starting value alone, when nobody chose it, is clear', () => {
    const glass = { opacity: 0.5, metalness: 0 };
    const steps = Array.from({ length: 101 }, (_, i) => i / 100);
    const chosen = surfaceExtras({ opacity: 0.5, finishSet: true });
    for (const roughness of steps) {
      expect(drawnRoughness({ ...glass, roughness, surface: chosen })).toBe(roughness);
      if (roughness !== 0.9) expect(drawnRoughness({ ...glass, roughness })).toBe(roughness);
    }
    const u = finishUniforms({ ...glass, roughness: 0.75 });
    expect([u.surfUnset.value, finishReflectivity({ ...glass, roughness: 0.75 })]).toEqual([0, 0]);
    setFinishUniforms(u, { ...glass, roughness: 0.9 });
    expect([u.surfUnset.value, drawnRoughness({ ...glass, roughness: 0.9 })]).toEqual([1, 0.04]);
    // An opaque matte face, and cloth, draw as rough as they are.
    expect(drawnRoughness({ opacity: 1, roughness: 0.9 })).toBe(0.9);
    expect(drawnRoughness({ ...glass, roughness: 0.9, surface: surfaceExtras({ cloth: true }) })).toBe(0.9);
    // A part of a model with no material at all.
    expect(drawnRoughness({ opacity: 0.5, roughness: 0.85, metalness: 0.05 })).toBe(0.04);
  });

  it('leaves the smoothness of a pane with a roughness image to the image, in its faces and in its reflections', () => {
    const f = patchFinishFragment(std);
    const rule = f.indexOf('if ( surfUnset * realLit > 0.5 )');
    expect(f.lastIndexOf('#ifndef USE_ROUGHNESSMAP', rule)).toBeGreaterThan(f.indexOf('#include <normal_fragment_maps>'));
    const image = new THREE.Texture();
    const pane = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.3, roughness: 1, roughnessMap: image });
    expect(paneRoughness(pane)).toBe(image);
    expect(strengthOf(pane)).toBeCloseTo(0.04);
    expect(paneRoughness(new THREE.MeshStandardMaterial({ roughness: 1, roughnessMap: image }))).toBeNull();
    pane.userData.finish = { opacity: 0.3, roughness: 1, metalness: 0, surface: { cloth: true } };
    expect([paneRoughness(pane), strengthOf(pane)]).toEqual([null, 0]);
    const normal = THREE.ShaderLib.normal;
    const sh = {
      uniforms: {} as Record<string, THREE.IUniform>,
      vertexShader: normal.vertexShader,
      fragmentShader: normal.fragmentShader.replace('gl_FragColor = vec4( packNormalToRGB( normal ), diffuseColor.a );', 'gl_FragColor = vec4( packNormalToRGB( normal ), ssrMask );'),
    };
    patchPaneRoughness(sh, image, { value: 1 });
    expect(sh.vertexShader).toContain('vSsrUv = ( ssrRoughUv * vec3( uv, 1.0 ) ).xy;');
    expect(sh.fragmentShader).toContain('ssrRough * texture2D( ssrRoughMap, vSsrUv ).g');
  });

  it('lights cloth from behind: by each light with its shadow, and by the surroundings', () => {
    const f = patchFinishFragment(std);
    expect(f.indexOf('#define RE_Direct surfDirect')).toBeGreaterThan(f.indexOf('#include <lights_physical_pars_fragment>'));
    expect(f.indexOf('#define RE_Direct surfDirect')).toBeLessThan(f.indexOf('#include <lights_fragment_begin>'));
    expect(f.split('#include <lights_fragment_maps>')).toHaveLength(3);
    const v = patchFinishVertex(THREE.ShaderLib.standard.vertexShader);
    expect(v.indexOf('vDirectionalShadowCoord[ 0 ].z -=')).toBeGreaterThan(v.indexOf('#include <shadowmap_vertex>'));
    expect(v).not.toContain('vDirectionalShadowCoord[ 2 ]');
  });

  it('spreads a highlight over the pixel in which the face turns, and leaves a flat face as it was', () => {
    const f = patchFinishFragment(std);
    const turn = f.indexOf('surfSpread = realLit * surfTurn( nonPerturbedNormal );');
    expect(turn).toBeGreaterThan(f.indexOf('#include <normal_fragment_maps>'));
    expect(turn).toBeLessThan(f.indexOf('#include <lights_fragment_begin>'));
    expect(f).toContain('geometryClearcoatNormal, spread, reflectedLight );');
    expect(f).toContain('spread.clearcoatRoughness = surfWiden( material.clearcoatRoughness, surfSpread );');
    // three's material has the fields the patch writes, and no others take part.
    expect(THREE.ShaderChunk.lights_physical_pars_fragment).toContain('float clearcoatRoughness;');
    const body = SPREAD_GLSL.split('float surfWiden')[1].split('{')[1].split('}')[0];
    const js = body.replace('float a', 'const a').replace(/min|sqrt/g, (x) => `Math.${x}`);
    const widen = new Function('roughness', 'turn', js) as (roughness: number, turn: number) => number;
    const turned = (perPixel: number) => Math.min(0.18, 0.5 * perPixel * perPixel);
    for (const r of [0.0525, 0.3, 1]) expect(widen(r, turned(0))).toBeCloseTo(r, 12);
    // A car's bonnet, two hundred pixels to a radian: the highlight stays as it is.
    expect(widen(0.1, turned(1 / 200))).toBeLessThan(0.103);
    // A tube six pixels wide: soft enough to show in each of them.
    expect(widen(0.1, turned(1 / 3))).toBeGreaterThan(0.45);
    expect(widen(0.1, turned(100))).toBeLessThan(0.66);
    expect(widen(1, turned(100))).toBe(1);
  });

  it('builds the reflection pass from the shaders of three it changes', () => {
    const pass = new SsrReflectPass(new THREE.Scene(), new THREE.PerspectiveCamera());
    pass.dispose();
  });

  it('turns a normal round on a back face only when it points away from the viewer', () => {
    const f = patchFinishFragment(std);
    const at = f.indexOf('if ( ! gl_FrontFacing && dot( normal,');
    expect(at).toBeGreaterThan(f.indexOf('#include <normal_fragment_begin>'));
    expect(at).toBeLessThan(f.indexOf('#include <normal_fragment_maps>'));
    // The names the patch reads are three's own.
    expect(THREE.ShaderChunk.normal_fragment_begin).toContain('vec3 nonPerturbedNormal = normal;');
    expect(THREE.ShaderChunk.normal_fragment_begin).toContain('mat3 tbn = ');
  });

  it('polishes every floor only when asked, and only under realistic light', () => {
    const edge = new THREE.LineBasicMaterial();
    registerToneEdge(edge);
    setFinishLight(true, false);
    setEdgesUntoned(true);
    expect([GLOSS_UNIFORMS.realLit.value, GLOSS_UNIFORMS.realFloorGloss.value]).toEqual([1, 0]);
    expect(edge.toneMapped).toBe(false);
    setFinishLight(true, true);
    expect(GLOSS_UNIFORMS.realFloorGloss.value).toBe(1);
    setFinishLight(false, true);
    setEdgesUntoned(false);
    expect([GLOSS_UNIFORMS.realLit.value, GLOSS_UNIFORMS.realFloorGloss.value]).toEqual([0, 0]);
    expect(edge.toneMapped).toBe(true);
    edge.dispose();
  });

  it('mirrors the scene as its finish says: carpet not, polished stone a little, a mirror fully', () => {
    const r = (roughness: number, metalness = 0, opacity = 1, surface = {}) => finishReflectivity({ roughness, metalness, opacity, surface });
    expect(r(0.9)).toBe(0);
    expect(r(0.04)).toBeCloseTo(0.04);
    expect(r(0.02, 1)).toBe(1);
    expect(r(0.9, 0, 0.3)).toBeCloseTo(0.04);
    expect(r(0.9, 0, 1, { clearCoat: 1 })).toBeCloseTo(0.04);
    expect(r(0.04, 0, 1, { reflection: 2 })).toBeCloseTo(0.08);
    expect(r(0.04, 0, 1, { reflection: 0 })).toBe(0);
  });
});
