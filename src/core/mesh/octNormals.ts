/**
 * Unit vectors in three bytes (v127): the vertex normals of imported models.
 *
 * A direction is projected onto an octahedron, whose eight faces unfold into a
 * square: two numbers of 12 bits each. The error stays under 0.06 degrees, so
 * a reflection on a car door still runs straight; two bytes would be off by
 * half a degree, which shows as ripples in a polished surface. The axes come
 * back exact, so a flat top stays flat. Three bytes are four characters of
 * base64.
 */

/** Steps from the middle of the square to its side: zero is a step of its own. */
const HALF = 2047;

/** The code of a vertex whose normal does not read (zero, not a number). */
export const OCT_NONE = 0xffff;

const sign = (v: number): number => (v < 0 ? -1 : 1);

/** Writes the code of a direction (any length) as two numbers at `at`. */
export const octEncode = (x: number, y: number, z: number, out: Uint16Array, at: number): void => {
  const l = Math.abs(x) + Math.abs(y) + Math.abs(z);
  if (!(l > 1e-12) || !Number.isFinite(l)) {
    out[at] = out[at + 1] = OCT_NONE;
    return;
  }
  let u = x / l;
  let v = y / l;
  if (z < 0) {
    const a = (1 - Math.abs(v)) * sign(u);
    v = (1 - Math.abs(u)) * sign(v);
    u = a;
  }
  let a = Math.round(u * HALF);
  let b = Math.round(v * HALF);
  // The two halves of each side of the square are one edge of the octahedron: one code for each place on it.
  if (Math.abs(b) === HALF) a = Math.abs(a);
  if (Math.abs(a) === HALF) b = Math.abs(b);
  out[at] = a + HALF;
  out[at + 1] = b + HALF;
};

/** Writes the unit vector of the code `a`, `b` at `at`. */
export const octDecode = (a: number, b: number, out: Float32Array | number[], at: number): void => {
  let u = (a - HALF) / HALF;
  let v = (b - HALF) / HALF;
  const z = 1 - Math.abs(u) - Math.abs(v);
  if (z < 0) {
    const t = (1 - Math.abs(v)) * sign(u);
    v = (1 - Math.abs(u)) * sign(v);
    u = t;
  }
  const l = Math.hypot(u, v, z) || 1;
  out[at] = u / l;
  out[at + 1] = v / l;
  out[at + 2] = z / l;
};

/** Codes (two a vertex) as bytes (three a vertex). */
export const packOct = (codes: Uint16Array): Uint8Array => {
  const n = codes.length >> 1;
  const out = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) {
    const a = codes[i * 2];
    const b = codes[i * 2 + 1];
    out[i * 3] = a & 255;
    out[i * 3 + 1] = ((a >> 8) & 15) | ((b & 15) << 4);
    out[i * 3 + 2] = (b >> 4) & 255;
  }
  return out;
};

/** The unit vectors (xyz a vertex) of packed codes. */
export const unpackOct = (bytes: Uint8Array): Float32Array => {
  const n = Math.floor(bytes.length / 3);
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const m = bytes[i * 3 + 1];
    octDecode(bytes[i * 3] | ((m & 15) << 8), (m >> 4) | (bytes[i * 3 + 2] << 4), out, i * 3);
  }
  return out;
};
