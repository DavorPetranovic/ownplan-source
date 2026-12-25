/**
 * One pixel that is no number turned whole 3D frames black: slivers in the
 * lawn's mesh gave such pixels, and the glow's blur spread them.
 */
import { BloomEffect } from 'postprocessing';
import { describe, expect, it } from 'vitest';
import { finiteGlow, patchLuminance } from '../src/render/scene3d/finiteGlow';
import { smoothGround, type Soup } from '../src/render/vegetation/groundMesh';

describe('smoothGround', () => {
  const face: Soup = [0, 0, 0, 1000, 0, 0, 0, 1000, 0];
  /** As measured on a lawn cut out of a terrain: 809 mm long, 0.0015 mm high. */
  const sliver: Soup = [
    4445.64990234375, -12672.8173828125, 19435.970703125,
    4511.81591796875, -12631.8671875, 19439.25390625,
    5133.046875, -12247.384765625, 19470.064453125,
  ];
  const faces = (soup: Soup): number => smoothGround(soup).index!.count / 3;

  it('leaves out slivers, wherever they lie among the faces', () => {
    expect(faces([...sliver, ...face])).toBe(1);
    expect(faces([...face, ...sliver])).toBe(1);
    expect(faces(sliver)).toBe(0);
  });

  it('leaves out faces whose corners become one', () => {
    expect(faces([...face, 0, 0, 0, 0.2, 0, 0, 0, 500, 0])).toBe(1);
  });

  it('keeps faces that are small or narrow but show', () => {
    expect(faces([0, 0, 0, 5, 0, 0, 0, 5, 0])).toBe(1);
    expect(faces([0, 0, 0, 4000, 0, 0, 0, 2, 0])).toBe(1);
  });
});

describe('finiteGlow', () => {
  it("fits the library's shader, and only once", () => {
    const glow = finiteGlow(new BloomEffect({ mipmapBlur: true }));
    const src = glow.luminanceMaterial.fragmentShader;
    const guard = src.indexOf('floatBitsToUint(texel)');
    expect(guard).toBeGreaterThan(src.indexOf('texture2D(inputBuffer,vUv)'));
    expect(guard).toBeLessThan(src.indexOf('luminance(texel.rgb)'));
    expect(src.split('floatBitsToUint').length).toBe(2);
  });

  it('says so when the shader is another one', () => {
    expect(() => patchLuminance('void main(){}')).toThrow('anchor');
  });
});
