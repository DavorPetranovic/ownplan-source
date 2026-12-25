/**
 * Seeded PRNG for generators and oracle samples (design section 5.3:
 * mulberry32; seed and params are recorded in each generated fixture).
 */
export type Rng = () => number;

/** mulberry32: 32-bit state, uniform in [0, 1). */
export const mulberry32 = (seed: number): Rng => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** A 32-bit seed from a string (fixture ids seed their oracle samples). */
export const seedOf = (s: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
};

export const range = (rnd: Rng, lo: number, hi: number): number => lo + rnd() * (hi - lo);
export const int = (rnd: Rng, lo: number, hiInclusive: number): number => lo + Math.floor(rnd() * (hiInclusive - lo + 1));
