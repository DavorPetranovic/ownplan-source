/**
 * The optional surface properties of a material (v122), beyond colour,
 * roughness, metalness and opacity: how strongly it reflects, a clear coat over
 * it, its own glow, the tint of see-through glass, and whether a see-through
 * one is cloth, or rough because someone chose it (v127). An absent field draws as before it existed.
 */
import type { SurfaceMaterial } from '../types';

export type SurfaceField = 'reflection' | 'clearCoat' | 'clearCoatRoughness' | 'glow' | 'tint';
type SurfaceNumbers = Pick<SurfaceMaterial, SurfaceField>;

/** Roughness of a clear coat that sets none: a polished lacquer. */
export const CLEAR_COAT_ROUGHNESS = 0.05;

/** Each field: its range, and the value an absent one means. */
export const SURFACE_FIELDS: Readonly<Record<SurfaceField, { min: number; max: number; none: number }>> = {
  reflection: { min: 0, max: 2, none: 1 },
  clearCoat: { min: 0, max: 1, none: 0 },
  clearCoatRoughness: { min: 0, max: 1, none: CLEAR_COAT_ROUGHNESS },
  glow: { min: 0, max: 1, none: 0 },
  tint: { min: 0, max: 1, none: 0 },
};

export const SURFACE_KEYS = Object.keys(SURFACE_FIELDS) as SurfaceField[];

/** The surface properties a look sets. `key`: equal keys draw alike. */
export interface SurfaceExtras extends SurfaceNumbers {
  cloth?: true;
  finishSet?: true;
  key: string;
}

/** A field's stored value: clamped, and undefined when it does not read or says nothing. */
export const surfaceValue = (field: SurfaceField, v: unknown): number | undefined => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  const f = SURFACE_FIELDS[field];
  const c = Math.min(f.max, Math.max(f.min, v));
  return c === f.none ? undefined : c;
};

/** The properties `m` sets, or undefined when it sets none. */
export const surfaceExtras = (m: SurfaceNumbers & Pick<SurfaceMaterial, 'cloth' | 'finishSet' | 'opacity'>): SurfaceExtras | undefined => {
  let out: SurfaceNumbers | undefined;
  for (const k of SURFACE_KEYS) {
    const v = surfaceValue(k, m[k]);
    if (v !== undefined) (out ??= {})[k] = v;
  }
  const cloth = m.cloth === true;
  // An opaque face draws its roughness either way.
  const finishSet = !cloth && m.finishSet === true && (m.opacity ?? 1) < 1;
  if (!out && !cloth && !finishSet) return undefined;
  const set = out ?? {};
  return { ...set, ...(cloth ? { cloth } : {}), ...(finishSet ? { finishSet } : {}), key: SURFACE_KEYS.map((k) => set[k] ?? '').join(',') + (cloth ? ',cloth' : finishSet ? ',set' : '') };
};

/** Load: keep only the values that read, clamped. Mutates `m`. */
export const normalizeSurface = (m: SurfaceMaterial): void => {
  for (const k of SURFACE_KEYS) {
    if (!(k in m)) continue;
    const v = surfaceValue(k, m[k]);
    if (v === undefined) delete m[k];
    else m[k] = v;
  }
  if (m.cloth !== true) delete m.cloth;
  if (m.finishSet !== true) delete m.finishSet;
};
