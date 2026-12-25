/**
 * A factor on the light plants, blades and their ground send out. Their
 * albedos are measured ones, dark beside the colours of a working view, whose
 * lights are tuned for white walls; under daylight the factor is 1. One value
 * for all scenes: whoever draws sets it before the frame.
 */
const lift = { value: 1 };

export const setLift = (v: number): void => void (lift.value = v);

interface Shader {
  uniforms: Record<string, { value: unknown }>;
  fragmentShader: string;
}

export function addLift(s: Shader): void {
  const at = '#include <opaque_fragment>';
  if (!s.fragmentShader.includes(at)) throw new Error('vegetation material: shader chunk opaque_fragment not found');
  s.uniforms.uVgLift = lift;
  s.fragmentShader = `uniform float uVgLift;\n${s.fragmentShader.replace(at, `outgoingLight *= uVgLift;\n${at}`)}`;
}
