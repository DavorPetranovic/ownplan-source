/**
 * Fixture value codec (design section 5.1). Rings are plain JSON numbers
 * (float64 round-trips exactly through JSON). Typed arrays are
 * `{ "$f32" | "$f64" | "$u32": base64 }`, through the app's own env-free
 * base64 (`core/mesh/imported.ts` encodeBinary / decodeBinary); meshes are
 * plain objects of typed arrays and need nothing more.
 */
import { decodeBinary, encodeBinary } from '@core/mesh/imported';

type Typed = Float32Array | Float64Array | Uint32Array;
const KINDS = { $f32: Float32Array, $f64: Float64Array, $u32: Uint32Array } as const;
type Kind = keyof typeof KINDS;

const kindOf = (v: ArrayBufferView): Kind | null =>
  v instanceof Float32Array ? '$f32' : v instanceof Float64Array ? '$f64' : v instanceof Uint32Array ? '$u32' : null;

const bytesOf = (v: Typed): Uint8Array => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);

/** Value -> JSON-safe value (typed arrays become tagged base64 objects). Throws on non-finite numbers. */
export const encodeValue = (v: unknown, at = '$'): unknown => {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`[kit/codec] ${at}: ${v} has no JSON form`);
    return Object.is(v, -0) ? 0 : v;
  }
  if (ArrayBuffer.isView(v)) {
    const k = kindOf(v);
    if (!k) throw new Error(`[kit/codec] ${at}: unsupported typed array ${v.constructor.name}`);
    return { [k]: encodeBinary(bytesOf(v as Typed)) };
  }
  if (Array.isArray(v)) return v.map((x, i) => encodeValue(x, `${at}[${i}]`));
  if (typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (x !== undefined) out[k] = encodeValue(x, `${at}.${k}`);
    return out;
  }
  throw new Error(`[kit/codec] ${at}: cannot encode a ${typeof v}`);
};

/** JSON value -> value (tagged base64 objects become typed arrays). */
export const decodeValue = (j: unknown): unknown => {
  if (j === null || typeof j !== 'object') return j;
  if (Array.isArray(j)) return j.map(decodeValue);
  const o = j as Record<string, unknown>;
  const keys = Object.keys(o);
  // Own keys only: `in` would take a one-key { constructor | toString | ...: string } for a tag and throw.
  if (keys.length === 1 && Object.prototype.hasOwnProperty.call(KINDS, keys[0]) && typeof o[keys[0]] === 'string') {
    const bytes = decodeBinary(o[keys[0]] as string);
    const Ctor = KINDS[keys[0] as Kind];
    if (bytes.byteLength % Ctor.BYTES_PER_ELEMENT !== 0) throw new Error(`[kit/codec] ${keys[0]}: ${bytes.byteLength} bytes is not whole elements`);
    // Copy into a fresh, aligned buffer (a decoded view may sit at an odd offset).
    const aligned = new Uint8Array(bytes.byteLength);
    aligned.set(bytes);
    return new Ctor(aligned.buffer as ArrayBuffer, 0, bytes.byteLength / Ctor.BYTES_PER_ELEMENT);
  }
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = decodeValue(o[k]);
  return out;
};

/** Stable JSON text: sorted keys at every level, typed arrays encoded, 2-space indent, LF, trailing newline. */
export const canonicalJson = (v: unknown, indent = 2): string => {
  const sortDeep = (x: unknown): unknown => {
    if (x === null || typeof x !== 'object') return x;
    if (Array.isArray(x)) return x.map(sortDeep);
    const o = x as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(o).sort()) out[k] = sortDeep(o[k]);
    return out;
  };
  return `${JSON.stringify(sortDeep(encodeValue(v)), null, indent)}\n`;
};
