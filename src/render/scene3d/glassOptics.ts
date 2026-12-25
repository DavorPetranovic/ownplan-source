/**
 * What a pane of glass lets through and mirrors, as numbers and as shader code
 * (the same formulas twice, side by side). No three, no React.
 *
 * A material's opacity is what the whole pane hides from somebody looking
 * straight at it, reflection included: opacity 0.12 lets 0.88 of the light
 * through, as 6 mm of clear plate does. No glass lets more through than its two
 * surfaces do not mirror, so opacity below 0.08 looks like 0.08.
 *
 * A closed pane draws both its faces and each carries half of that: a mirror by
 * Fresnel's law, and behind it some of the body. A body modelled as one sheet
 * (many imported files) draws one face, which then stands for both surfaces.
 * Seen at an angle the light crosses more glass and more of it is mirrored.
 */

/** Refractive index of window glass. */
export const GLASS_INDEX = 1.52;
const N2 = GLASS_INDEX * GLASS_INDEX;

/** Share of the light one surface of glass mirrors, `cos` from its normal (Fresnel, light of no preferred direction). */
export const glassFresnel = (cos: number): number => {
  const c = Math.min(1, Math.max(0, cos));
  const g = Math.sqrt(N2 - 1 + c * c);
  const a = (g - c) / (g + c);
  const b = (c * (g + c) - 1) / (c * (g - c) + 1);
  return 0.5 * a * a * (1 + b * b);
};

/** The mirror of one drawn face: one surface of a pane, or both of a sheet with the light that goes back and forth between them. */
export const faceMirror = (cos: number, sheet: boolean): number => {
  const f = glassFresnel(cos);
  return sheet ? (2 * f) / (1 + f) : f;
};

/** Share of what passes the mirror of one drawn face that its body holds back. */
export const faceDepth = (opacity: number, cos: number, sheet: boolean): number => {
  const through = Math.pow(Math.min(1, Math.max(0, 1 - opacity)), sheet ? 1 : 0.5);
  const inner = Math.min(1, through / (1 - faceMirror(1, sheet)));
  return 1 - Math.pow(inner, 1 / Math.sqrt(1 - (1 - cos * cos) / N2));
};

/** Share of the light behind it that a pane as drawn lets through. */
export const paneTransmission = (opacity: number, cos: number, sheet = false): number => {
  const face = (1 - faceMirror(cos, sheet)) * (1 - faceDepth(opacity, cos, sheet));
  return sheet ? face : face * face;
};

/** Share of its own colour clear glass shows: it dims the view behind it and scatters almost no light. */
export const GLASS_VEIL = 0.1;

const n = (v: number): string => v.toFixed(6);

/** `glassMirror`, `glassDepth`, `glassVeil`: for both patches of a see-through face, declared once whichever comes first. */
export const GLASS_GLSL = /* glsl */ `
#ifndef GLASS_OPTICS
#define GLASS_OPTICS
float glassMirror( const in float cosine, const in float sheet ) {
	float g = sqrt( ${n(N2 - 1)} + cosine * cosine );
	float a = ( g - cosine ) / ( g + cosine );
	float b = ( cosine * ( g + cosine ) - 1.0 ) / ( cosine * ( g - cosine ) + 1.0 );
	float f = 0.5 * a * a * ( 1.0 + b * b );
	return mix( f, 2.0 * f / ( 1.0 + f ), sheet );
}
float glassDepth( const in float opacity, const in float cosine, const in float sheet ) {
	float through = pow( saturate( 1.0 - opacity ), mix( 0.5, 1.0, sheet ) );
	float inner = min( 1.0, through / ( 1.0 - glassMirror( 1.0, sheet ) ) );
	return 1.0 - pow( inner, 1.0 / sqrt( 1.0 - ( 1.0 - cosine * cosine ) / ${n(N2)} ) );
}
// Frosted and milky glass show their own colour, clear glass hardly any.
float glassVeil( const in float opacity, const in float rough ) {
	return mix( ${n(GLASS_VEIL)}, 1.0, max( smoothstep( 0.1, 0.6, rough ), smoothstep( 0.3, 0.9, opacity ) ) );
}
#endif
`;
