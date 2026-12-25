/**
 * Bloom that no single pixel can put out.
 *
 * The blur behind the glow spreads every pixel over the whole picture. One that
 * is no number (a triangle seen edge on, a division by nothing in a shader)
 * makes the glow no number everywhere, and the frame turns black. Such a pixel
 * gives no glow here.
 *
 * It is told by its bits: Direct3D compilers take it that numbers are finite
 * and drop `isnan` and `isinf`.
 */
import type { BloomEffect } from 'postprocessing';

const READ = 'vec4 texel=texture2D(inputBuffer,vUv);';
const FINITE = 'if(any(equal(floatBitsToUint(texel)&0x7f800000u,uvec4(0x7f800000u))))texel=vec4(0.0);';

/** The library's shader for what glows, with pixels that are no number left out. */
export const patchLuminance = (src: string): string => {
  if (src.split(READ).length !== 2) throw new Error('glow shader patch: anchor not found once');
  return src.replace(READ, READ + FINITE);
};

export const finiteGlow = (glow: BloomEffect): BloomEffect => {
  const material = glow.luminanceMaterial;
  material.fragmentShader = patchLuminance(material.fragmentShader);
  material.needsUpdate = true;
  return glow;
};
