/**
 * Plants and planting areas as a file holds them, cleaned on load (v124). A
 * record that cannot stand is dropped; a field that does not read is dropped or
 * falls back, so what is left draws. A valid record passes through unchanged.
 */
import {
  PLANT_FORMS,
  PLANTING_AREA_KINDS,
  type Plant,
  type PlantingArea,
  type PlantingMix,
  type RenovationStatus,
  type SceneModel,
} from '../types';
import type { Vec2 } from '../geometry/vec2';
import { fnv1a } from '../hash';
import { signedPolygonArea } from '../geometry/polygon';
import { plantSpecies } from './species';

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const positive = (v: unknown): v is number => num(v) && v > 0;
const isPt = (p: unknown): p is Vec2 => Array.isArray(p) && p.length >= 2 && num(p[0]) && num(p[1]);
const isRing = (r: unknown): r is Vec2[] => Array.isArray(r) && r.length >= 3 && r.every(isPt) && Math.abs(signedPolygonArea(r)) > 1;
const isRange = (r: unknown): r is [number, number] => Array.isArray(r) && r.length === 2 && positive(r[0]) && num(r[1]) && r[1] >= r[0];
const STATUSES: readonly RenovationStatus[] = ['existing', 'demolition', 'proposed'];

/** A seed in unsigned 32 bit; one that does not read comes from the id, so the same file always loads the same. */
const seedOf = (v: unknown, id: string): number => {
  if (num(v)) return Math.trunc(v) >>> 0;
  const h = fnv1a();
  h.str(id);
  return parseInt(h.digest(), 36) >>> 0;
};

/** Drop `key` from `rec` when it is set and does not read. */
const keepIf = (rec: object, key: string, ok: (v: unknown) => boolean): void => {
  const r = rec as Record<string, unknown>;
  if (r[key] !== undefined && !ok(r[key])) delete r[key];
};

const cleanShared = (rec: Plant | PlantingArea, levels: SceneModel['levels']): void => {
  keepIf(rec, 'renovation', (v) => STATUSES.includes(v as RenovationStatus));
  keepIf(rec, 'levelId', (v) => typeof v === 'string' && !!levels[v]);
  keepIf(rec, 'layerId', (v) => typeof v === 'string');
};

export const normalizePlants = (raw: unknown, levels: SceneModel['levels']): Record<string, Plant> => {
  const out: Record<string, Plant> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, p] of Object.entries(raw as Record<string, Plant>)) {
    if (!p || typeof p !== 'object' || !isPt(p.position) || !positive(p.height) || !positive(p.spread)) continue;
    const species = plantSpecies(p.speciesId);
    const form = PLANT_FORMS.includes(p.form) ? p.form : species?.form ?? 'tree';
    const rec: Plant = { ...p, id: k, form, speciesId: typeof p.speciesId === 'string' && p.speciesId ? p.speciesId : `generic-${form}`, seed: seedOf(p.seed, k) };
    keepIf(rec, 'name', (v) => typeof v === 'string');
    keepIf(rec, 'mark', (v) => typeof v === 'string');
    keepIf(rec, 'ground', (v) => v === 'drape' || v === 'level');
    keepIf(rec, 'baseOffset', num);
    keepIf(rec, 'trunkDiameter', positive);
    keepIf(rec, 'rotation', num);
    keepIf(rec, 'tint', num);
    keepIf(rec, 'planFill', (v) => v === 'none');
    keepIf(rec, 'lean', (v) => num((v as Plant['lean'])?.angle) && num((v as Plant['lean'])?.direction));
    cleanShared(rec, levels);
    out[k] = rec;
  }
  return out;
};

const cleanMix = (raw: unknown): PlantingMix[] | undefined => {
  if (!Array.isArray(raw)) return undefined;
  const out = (raw as PlantingMix[])
    .filter((e) => e && typeof e === 'object' && typeof e.speciesId === 'string' && !!e.speciesId && positive(e.weight))
    .map((e) => {
      const r = { ...e };
      keepIf(r, 'height', isRange);
      keepIf(r, 'clump', num);
      return r;
    });
  return out.length ? out : undefined;
};

/** `ring` turned counter-clockwise (or clockwise); the same array when it already runs that way. */
const wound = (ring: Vec2[], ccw: boolean): Vec2[] => (signedPolygonArea(ring) > 0 === ccw ? ring : [...ring].reverse());

export const normalizePlantingAreas = (raw: unknown, levels: SceneModel['levels']): Record<string, PlantingArea> => {
  const out: Record<string, PlantingArea> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let n = 0;
  for (const [k, a] of Object.entries(raw as Record<string, PlantingArea>)) {
    if (!a || typeof a !== 'object' || !isRing(a.boundary)) continue;
    n++;
    const rec: PlantingArea = {
      ...a,
      id: k,
      name: typeof a.name === 'string' && a.name.trim() ? a.name : `Planting ${n}`,
      kind: PLANTING_AREA_KINDS.includes(a.kind) ? a.kind : 'plants',
      boundary: wound(a.boundary, true),
      seed: seedOf(a.seed, k),
    };
    if (rec.holes !== undefined) {
      const holes = Array.isArray(rec.holes) ? rec.holes.filter(isRing).map((h) => wound(h, false)) : [];
      if (holes.length) rec.holes = holes;
      else delete rec.holes;
    }
    if (rec.mix !== undefined) {
      const mix = cleanMix(rec.mix);
      if (mix) rec.mix = mix;
      else delete rec.mix;
    }
    for (const key of ['density', 'cover', 'flowers', 'seedHeads', 'dryness', 'barePatches', 'leafLitter']) keepIf(rec, key, (v) => num(v) && v >= 0);
    keepIf(rec, 'edgeSoftness', (v) => num(v) && (rec.kind !== 'plants' || v >= 0));
    keepIf(rec, 'edgeDropoff', (v) => rec.kind !== 'plants' && num(v) && v >= 0);
    keepIf(rec, 'height', isRange);
    keepIf(rec, 'mow', (v) => {
      const m = v as PlantingArea['mow'];
      return !!m && positive(m.width) && num(m.angle) && num(m.strength);
    });
    keepIf(rec, 'ground', (v) => v === 'grass' || v === 'bed' || v === 'none');
    keepIf(rec, 'standsOn', (v) => v === 'drape' || v === 'level');
    cleanShared(rec, levels);
    out[k] = rec;
  }
  return out;
};
