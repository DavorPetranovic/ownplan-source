/**
 * STEP (ISO 10303-21) primitives for the IFC export (ifc.ts): reals, strings,
 * stable GlobalIds, reference formatting and the record writer.
 */

// ── STEP primitives ─────────────────────────────────────────────────────────

/** A STEP REAL: always with a decimal point, rounded to 1e-4. */
export const stepReal = (x: number): string => {
  if (!Number.isFinite(x)) return '0.';
  const r = Math.abs(x) < 1e12 ? Math.round(x * 1e4) / 1e4 : x;
  if (r === 0) return '0.';
  const s = String(r);
  if (s.includes('e')) {
    const [mant, exp] = s.split('e');
    return `${mant.includes('.') ? mant : `${mant}.`}E${exp}`;
  }
  return s.includes('.') ? s : `${s}.`;
};

/**
 * A STEP string: quotes doubled, backslashes doubled, anything outside
 * printable ASCII by code point: BMP runs as \X2\hhhh...\X0\ (UCS-2) and
 * characters above U+FFFF as \X4\hhhhhhhh\X0\ (UCS-4).
 */
export const stepString = (s: string): string => {
  let out = '';
  let wide = '';
  let width: 2 | 4 = 2;
  const flush = (): void => {
    if (wide) out += `\\X${width}\\${wide}\\X0\\`;
    wide = '';
  };
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c >= 0x20 && c <= 0x7e) {
      flush();
      out += ch === "'" ? "''" : ch === '\\' ? '\\\\' : ch;
      continue;
    }
    const w: 2 | 4 = c > 0xffff ? 4 : 2;
    if (w !== width) flush();
    width = w;
    wide += c.toString(16).toUpperCase().padStart(w * 2, '0');
  }
  flush();
  return `'${out}'`;
};

const IFC_B64 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';

/** 32-bit FNV-1a of `s` from `seed`. */
const fnv32 = (s: string, seed: number): number => {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i) & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= s.charCodeAt(i) >>> 8;
    h = Math.imul(h, 0x01000193);
  }
  // Final avalanche so close keys spread over all bits.
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
};

/**
 * A stable IFC GlobalId (22 characters, the IFC base-64 compression of a
 * 128-bit id) for `key`. The 128 bits are a hash of the key, stamped as a
 * version-4 UUID, so the same key always gives the same GUID.
 */
export const ifcGuid = (key: string): string => {
  const bytes: number[] = [];
  for (const seed of [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x7f4a7c15]) {
    const h = fnv32(key, seed);
    bytes.push((h >>> 24) & 0xff, (h >>> 16) & 0xff, (h >>> 8) & 0xff, h & 0xff);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  let out = IFC_B64[bytes[0] >> 6] + IFC_B64[bytes[0] & 63];
  for (let i = 1; i < 16; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += IFC_B64[(n >> 18) & 63] + IFC_B64[(n >> 12) & 63] + IFC_B64[(n >> 6) & 63] + IFC_B64[n & 63];
  }
  return out;
};

export const $ = '$';
export const ref = (n: number): string => `#${n}`;
export const refs = (ns: number[]): string => `(${ns.map(ref).join(',')})`;
export const en = (e: string): string => `.${e}.`;

export class StepWriter {
  readonly lines: string[] = [];
  private n = 0;
  private cache = new Map<string, number>();

  add(type: string, ...args: string[]): number {
    this.n += 1;
    this.lines.push(`#${this.n}=${type}(${args.join(',')});`);
    return this.n;
  }

  /** One shared entity per identical record (points, directions, placements). */
  shared(type: string, ...args: string[]): number {
    const key = `${type}(${args.join(',')})`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const id = this.add(type, ...args);
    this.cache.set(key, id);
    return id;
  }
}
