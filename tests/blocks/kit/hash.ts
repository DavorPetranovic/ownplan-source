/**
 * Content hashes over DECODED values (design section 5.1): numbers hash as
 * their float64 bytes, typed arrays as their element words, objects with
 * sorted keys. CRLF conversion or reformatting of a fixture file cannot change
 * a hash. Pure JS (no node:crypto), so lab hosts and the browser can use it.
 *
 * Two independent 32-bit lanes (FNV-1a and a multiply-xorshift) give a 64-bit
 * digest: ample for equality checks (determinism, dedupe, fixture ids), not a
 * cryptographic hash.
 */
const f64 = new Float64Array(1);
const f64b = new Uint8Array(f64.buffer);

class Hasher {
  private h1 = 0x811c9dc5;
  private h2 = 0x9747b28c;
  byte(b: number): void {
    this.h1 = Math.imul(this.h1 ^ b, 0x01000193);
    this.h2 = Math.imul(this.h2 ^ b, 0x5bd1e995);
    this.h2 ^= this.h2 >>> 15;
  }
  bytes(u: Uint8Array): void {
    for (let i = 0; i < u.length; i++) this.byte(u[i]);
  }
  num(x: number): void {
    f64[0] = x;
    this.bytes(f64b);
  }
  str(s: string): void {
    this.num(s.length);
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      this.byte(c & 255);
      this.byte(c >>> 8);
    }
  }
  digest(): string {
    return (this.h1 >>> 0).toString(16).padStart(8, '0') + (this.h2 >>> 0).toString(16).padStart(8, '0');
  }
}

const TAG = { undef: 1, nul: 2, f: 3, t: 4, num: 5, str: 6, arr: 7, obj: 8, f32: 9, f64: 10, u32: 11, i32: 12, u8: 13 } as const;

const feed = (h: Hasher, v: unknown): void => {
  if (v === undefined) return h.byte(TAG.undef);
  if (v === null) return h.byte(TAG.nul);
  if (typeof v === 'boolean') return h.byte(v ? TAG.t : TAG.f);
  if (typeof v === 'number') {
    h.byte(TAG.num);
    return h.num(v);
  }
  if (typeof v === 'string') {
    h.byte(TAG.str);
    return h.str(v);
  }
  if (ArrayBuffer.isView(v)) {
    const tag =
      v instanceof Float32Array ? TAG.f32 : v instanceof Float64Array ? TAG.f64 : v instanceof Uint32Array ? TAG.u32 : v instanceof Int32Array ? TAG.i32 : TAG.u8;
    h.byte(tag);
    h.num(v.byteLength);
    return h.bytes(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
  }
  if (Array.isArray(v)) {
    h.byte(TAG.arr);
    h.num(v.length);
    for (const x of v) feed(h, x);
    return;
  }
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
    h.byte(TAG.obj);
    h.num(keys.length);
    for (const k of keys) {
      h.str(k);
      feed(h, o[k]);
    }
    return;
  }
  throw new Error(`[kit/hash] cannot hash a ${typeof v}`);
};

/** 16 hex chars over the decoded value. */
export const hashValue = (v: unknown): string => {
  const h = new Hasher();
  feed(h, v);
  return h.digest();
};

/** First 8 hex chars: the `<hash8 of input>` part of a fixture id. */
export const hash8 = (v: unknown): string => hashValue(v).slice(0, 8);
