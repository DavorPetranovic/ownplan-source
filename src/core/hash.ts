/**
 * Content hashes for derived-geometry caches (32 bit: byte-wise FNV-1a for
 * `fnv1a` / `meshKey`, murmur3-style word mixing for `terrainKey`'s numbers).
 *
 * `meshKey` is the HLR cache key (re-exported by render/projection/hlr.ts as
 * `hlrKey`, unchanged output) and the boolean result cache's operand key;
 * `terrainKey` keys the terrain TIN cache and terrain operands. Both fold only
 * geometry inputs, so unrelated model commits (a rename, a pen change) hash
 * the same and hit.
 */
import type { MeshData } from './mesh/extrude';
import type { Terrain } from './types';

/** An FNV-1a accumulator over 32-bit words (folded byte by byte). */
export interface Fnv {
  /** Fold one 32-bit unsigned word. */
  word(v: number): void;
  /** Fold one float64 (its two 32-bit halves, bit-exact). */
  num(v: number): void;
  /** Fold a string (UTF-16 code units, then a terminator). */
  str(s: string): void;
  /** The hash so far, base 36. */
  digest(): string;
}

const F64 = new Float64Array(1);
const U32 = new Uint32Array(F64.buffer);

export const fnv1a = (): Fnv => {
  let h = 0x811c9dc5;
  const word = (v: number): void => {
    h ^= v & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (v >>> 8) & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (v >>> 16) & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= v >>> 24;
    h = Math.imul(h, 0x01000193);
  };
  return {
    word,
    num: (v: number) => {
      F64[0] = v;
      word(U32[0]);
      word(U32[1]);
    },
    str: (s: string) => {
      for (let i = 0; i < s.length; i++) word(s.charCodeAt(i));
      word(0xfffffffe);
    },
    digest: () => (h >>> 0).toString(36),
  };
};

/**
 * FNV-1a content hash over every mesh's positions + indices: any geometry
 * change (a moved vertex, a different tessellation) changes it; unrelated
 * model commits don't. O(n) over the floats.
 */
export const meshKey = (meshes: MeshData[]): string => {
  const f = fnv1a();
  for (const m of meshes) {
    const pos = new Uint32Array(m.positions.buffer, m.positions.byteOffset, m.positions.length);
    for (let i = 0; i < pos.length; i++) f.word(pos[i]);
    for (let i = 0; i < m.indices.length; i++) f.word(m.indices[i]);
    f.word(0xdeadbeef); // mesh separator so [AB] differs from [A,B]
  }
  return f.digest();
};

/**
 * Hash of a terrain's geometry inputs: boundary, spot points, contours, holes,
 * region outlines (with their ids, which tag the surface slices) and the
 * region / terrain materials. Name, pen, layer, fill and renovation are left
 * out: they never change the TIN or its slices.
 */
export const terrainKey = (t: Terrain): string => {
  // Numbers are folded a 32-bit word at a time (the float64's two halves),
  // murmur3-style: every cache lookup pays this hash, so it stays
  // allocation-free. Plain word-level FNV (`imul(h ^ w, p)`) is not enough: a
  // multiply never moves a changed high bit down, so a sign flip (bit 31) only
  // ever flipped bit 31 of the hash and two sign flips cancelled (2026-12-03: a
  // terrain with two z values negated got the other terrain's TIN).
  let h = 0x811c9dc5;
  const word = (w: number): void => {
    let k = Math.imul(w, 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    h ^= Math.imul(k, 0x1b873593);
    h = (h << 13) | (h >>> 19);
    h = (Math.imul(h, 5) + 0xe6546b64) | 0;
  };
  const num = (v: number): void => {
    F64[0] = v;
    word(U32[0]);
    word(U32[1]);
  };
  const pts = (ps: readonly (readonly number[])[]): void => {
    num(ps.length);
    for (const p of ps) for (let i = 0; i < p.length; i++) num(p[i]);
  };
  pts(t.boundary);
  num(-1);
  for (const k in t.points) {
    const p = t.points[k].position;
    num(p[0]);
    num(p[1]);
    num(p[2]);
  }
  num(-2);
  for (const c of Object.values(t.contours)) {
    num(c.closed ? 1 : 0);
    pts(c.points);
  }
  num(-3);
  for (const ring of t.holes ?? []) pts(ring);
  const f = fnv1a();
  f.str(t.materialId ?? '');
  for (const r of Object.values(t.regions ?? {})) {
    f.str(r.id);
    f.str(r.materialId ?? '');
    pts(r.outline);
  }
  // murmur3 fmix32: the last words' high bits reach the low bits too
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return `${f.digest()}.${(h >>> 0).toString(36)}`;
};
