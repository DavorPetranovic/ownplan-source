/**
 * The materials of a stair's parts (v121, `Stair.materials`): which parts a
 * stair has, and the links kept in order. A part without a link draws in its
 * own fixed colour.
 *
 * Pure core.
 */
import type { Id, SceneModel, Stair, StairPart } from '../types';
import { resolveStair } from './resolve';

/** Every part, in the order a card lists them, with its name. */
export const STAIR_PART_LABELS: Record<StairPart, string> = {
  tread: 'Treads',
  riser: 'Risers',
  stringer: 'Stringers',
  post: 'Posts',
  concrete: 'Concrete',
};
export const STAIR_PARTS = Object.keys(STAIR_PART_LABELS) as StairPart[];

/** The parts the body of a stair is built from, in {@link STAIR_PARTS} order. */
export const stairPartsOf = (m: Pick<SceneModel, 'levels'>, s: Stair): StairPart[] => {
  const has = new Set(resolveStair(m, s).parts().map((p) => p.part));
  return STAIR_PARTS.filter((p) => has.has(p));
};

/** The links of `raw` that name a part and a material the model has; undefined = none. */
export const cleanStairMaterials = (raw: unknown, materials: SceneModel['materials']): Stair['materials'] => {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Partial<Record<StairPart, Id>> = {};
  for (const part of STAIR_PARTS) {
    const id = (raw as Record<string, unknown>)[part];
    if (typeof id === 'string' && Object.prototype.hasOwnProperty.call(materials, id)) out[part] = id;
  }
  return Object.keys(out).length ? out : undefined;
};

/** Load step (absent-safe, idempotent): every stair's links cleaned. Mutates `m`. */
export const normalizeStairMaterials = (m: SceneModel): void => {
  for (const s of Object.values(m.stairs ?? {})) {
    if (!s || typeof s !== 'object' || s.materials === undefined) continue;
    const next = cleanStairMaterials(s.materials, m.materials);
    if (next) s.materials = next;
    else delete s.materials;
  }
};
