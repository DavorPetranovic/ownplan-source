/**
 * Deep value equality for input signatures and early cutoff (incremental
 * scale, stages 7 and 8). Moved here from mesh/elementMeshCache.ts so the 2D
 * derived runtime can use it without importing the mesh builders.
 */

/**
 * Deep value equality over what signatures hold: primitives (Object.is, so
 * -0 and NaN are told apart as a bit-exact builder would), arrays, typed
 * arrays and plain objects; any other object is equal only to itself.
 * Identity short-circuits at every level.
 */
export const sameValue = (a: unknown, b: unknown): boolean => {
  if (a === b) return Object.is(a, b) || typeof a !== 'number';
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return Object.is(a, b);
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameValue(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b) || a.constructor !== b.constructor) return false;
    const x = a as unknown as ArrayLike<number>;
    const y = b as unknown as ArrayLike<number>;
    if (x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) if (!Object.is(x[i], y[i])) return false;
    return true;
  }
  // Only plain objects compare by value; anything else (a geometry, a class
  // instance) is equal only to itself.
  if (!isPlain(a) || !isPlain(b)) return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  }
  return true;
};

const isPlain = (o: object): boolean => {
  const proto = Object.getPrototypeOf(o);
  return proto === Object.prototype || proto === null;
};

/** Two signatures are equal when every part is {@link sameValue}. */
export const sameSignature = (a: readonly unknown[], b: readonly unknown[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!sameValue(a[i], b[i])) return false;
  return true;
};
