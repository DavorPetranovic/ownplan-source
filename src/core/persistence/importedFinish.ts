/**
 * The finish of imported glTF parts (v125) as a file holds it, cleaned on load:
 * numbers in their range, colours as `#rrggbb`, image indexes the def has. A
 * finish with no readable metalness or roughness goes, and the part draws with
 * its placement's material. A valid part passes through unchanged.
 */
import type { ImportedModelDef, ImportedPartFinish } from '../types';

const HEX = /^#[0-9a-f]{6}$/i;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isHex = (v: unknown): boolean => typeof v === 'string' && HEX.test(v);

/** Every optional number of a finish, with its largest value (the smallest is 0). */
const NUMBERS = { clearCoat: 1, clearCoatRoughness: 1, glassTint: 1, emissiveStrength: Infinity, normalScale: Infinity } as const;
const MAPS = ['normal', 'metalRough', 'occlusion', 'emissive'] as const;

const cleanFinish = (raw: unknown, images: number): ImportedPartFinish | undefined => {
  if (!raw || typeof raw !== 'object') return undefined;
  const f = { ...(raw as ImportedPartFinish) };
  if (!num(f.metalness) || !num(f.roughness)) return undefined;
  f.metalness = Math.min(1, Math.max(0, f.metalness));
  f.roughness = Math.min(1, Math.max(0, f.roughness));
  for (const [k, most] of Object.entries(NUMBERS) as [keyof typeof NUMBERS, number][]) {
    const v: unknown = f[k];
    if (v === undefined) continue;
    if (num(v)) f[k] = Math.min(most, Math.max(0, v));
    else delete f[k];
  }
  if (f.emissive !== undefined && !isHex(f.emissive)) delete f.emissive;
  if (f.maps !== undefined) {
    const raws = (f.maps && typeof f.maps === 'object' ? f.maps : {}) as Record<string, unknown>;
    const maps: NonNullable<ImportedPartFinish['maps']> = {};
    for (const k of MAPS) {
      const i = raws[k];
      if (num(i) && Number.isInteger(i) && i >= 0 && i < images) maps[k] = i;
    }
    if (Object.keys(maps).length > 0) f.maps = maps;
    else delete f.maps;
  }
  return f;
};

/** Clean the name, image tint and finish of every part of `defs`, in place. */
export const normalizeImportedFinishes = (defs: Record<string, ImportedModelDef>): void => {
  for (const def of Object.values(defs)) {
    if (!Array.isArray(def?.parts)) continue;
    for (const p of def.parts) {
      if (!p || typeof p !== 'object') continue;
      if (p.material !== undefined && typeof p.material !== 'string') delete p.material;
      if (p.tint !== undefined && !isHex(p.tint)) delete p.tint;
      if (p.finish === undefined) continue;
      const finish = cleanFinish(p.finish, def.textures?.length ?? 0);
      if (finish) p.finish = finish;
      else delete p.finish;
    }
  }
};
