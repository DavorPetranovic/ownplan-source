/**
 * Tolerance model (design section 5.6). An adapter's tolerance comes from the
 * fixture's floor, the adapter's declared numeric model (quantumMm) and the
 * float ulp at the input's largest coordinate, never from its output.
 *
 * At 6.25e9 mm a float64 port gets about 1.5e-5 mm (ulp ~9.5e-7 mm); a float32
 * MeshData port gets 16 x 512 mm there, which is why 3D survey fixtures are
 * `may-fail` + `float32-limit`. An integer clipper declares quantumMm = 1/scale
 * and its tolerance widens honestly.
 */
export interface InputMeasures {
  maxAbs: number;
  perimeterMm: number;
  surfaceAreaMm2: number;
}
export interface Tolerance {
  lengthMm: number;
  areaMm2: number;
  volumeMm3: number;
}

export const ulp = (x: number, bits: 52 | 23): number => 2 ** (Math.floor(Math.log2(Math.max(Math.abs(x), 2 ** -60))) - bits);

export const toleranceFor = (
  fx: { tolerance?: { lengthMm?: number } },
  caps: { quantumMm?: number },
  m: InputMeasures,
  float32: boolean, // MeshData ports
): Tolerance => {
  const lengthMm = Math.max(fx.tolerance?.lengthMm ?? 1e-6, caps.quantumMm ?? 0, 16 * ulp(m.maxAbs, float32 ? 23 : 52));
  // A boundary displaced by at most d changes area by at most ~2 * perimeter * d (volume: 2 * surface * d).
  return { lengthMm, areaMm2: 2 * lengthMm * m.perimeterMm, volumeMm3: 2 * lengthMm * m.surfaceAreaMm2 };
};
