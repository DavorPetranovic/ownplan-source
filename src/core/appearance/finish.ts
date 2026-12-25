/**
 * Surface finishes of materials: named presets over a material's roughness and
 * metalness, and the finish its name suggests ("Stainless steel" is brushed
 * metal, "Carpet" is matte). Pure data; the 3D view reads the two numbers.
 */
import type { SurfaceMaterial } from '../types';

export interface FinishPreset {
  id: string;
  label: string;
  roughness: number;
  metalness: number;
  /** See-through materials only: cloth, not glass. */
  cloth?: true;
}

/** The roughness a new material starts with. */
export const START_ROUGHNESS = 0.9;

/**
 * From dull to mirror. `matte` is what a new material has. Paint is no metal
 * whatever it covers, so painted metal reflects as paint does.
 *
 * `cloth` is the only thing that makes a see-through material cloth. No number
 * does: every new and imported material starts dull, glass included, and a
 * slider must not turn one into the other on its way.
 */
export const FINISH_PRESETS: readonly FinishPreset[] = [
  { id: 'matte', label: 'Matte', roughness: START_ROUGHNESS, metalness: 0 },
  { id: 'cloth', label: 'Cloth', roughness: 0.9, metalness: 0, cloth: true },
  { id: 'satin', label: 'Satin', roughness: 0.5, metalness: 0 },
  { id: 'painted-metal', label: 'Painted metal', roughness: 0.4, metalness: 0 },
  { id: 'semi-gloss', label: 'Semi-gloss', roughness: 0.3, metalness: 0 },
  { id: 'polished', label: 'Gloss', roughness: 0.12, metalness: 0 },
  { id: 'glass', label: 'Glass', roughness: 0.04, metalness: 0 },
  { id: 'brushed-metal', label: 'Brushed metal', roughness: 0.35, metalness: 1 },
  { id: 'polished-metal', label: 'Polished metal', roughness: 0.12, metalness: 1 },
  { id: 'mirror', label: 'Mirror', roughness: 0.02, metalness: 1 },
];

type Finish = Pick<SurfaceMaterial, 'roughness' | 'metalness' | 'cloth' | 'finishSet'>;

const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.005;

export const finishPreset = (id: string): FinishPreset | null => FINISH_PRESETS.find((p) => p.id === id) ?? null;

/** Whether a finish still has the roughness it started with: see-through, that is glass nobody gave a finish. */
export const startsUnset = (f: Pick<Finish, 'roughness' | 'finishSet'>): boolean => !f.finishSet && near(f.roughness, START_ROUGHNESS);

/**
 * Writes a patch into a material. A roughness in it was chosen: at the
 * starting number only `finishSet` tells, and at any other the number does.
 */
export const patchMaterial = (mat: SurfaceMaterial, patch: Partial<SurfaceMaterial>): void => {
  Object.assign(mat, patch, { id: mat.id });
  if (patch.roughness === undefined || 'finishSet' in patch) return;
  delete mat.finishSet;
  if (startsUnset(mat)) mat.finishSet = true;
};

/** The preset a material's numbers are, or null (custom). Cloth stays cloth whatever its numbers. */
export const finishPresetOf = (m: Finish): FinishPreset | null =>
  m.cloth ? finishPreset('cloth') : FINISH_PRESETS.find((p) => !p.cloth && near(p.roughness, m.roughness) && near(p.metalness, m.metalness)) ?? null;

/** What choosing a preset writes into a material. */
export const finishPatchOf = (p: FinishPreset): Finish => ({ roughness: p.roughness, metalness: p.metalness, cloth: p.cloth });

/**
 * Names to finishes, first match wins, whole words (plurals too). The dull
 * words come first: "carpet tile" and "steel trowelled render" are neither
 * glazed nor metal, and "glass wool" is not glass.
 */
const NAME_RULES: readonly [RegExp, string][] = [
  [/\b(carpet|insulation|wool|grass|lawn|turf|soil|earth|garden|mulch|gravel|sand|bitumen|asphalt|fabric|upholstery|linen|plasterboard|render|brick|brickwork|block|blockwork)s?\b/, 'matte'],
  [/\bmirrors?\b/, 'mirror'],
  [/\b(glass|glazing)\b/, 'glass'],
  [/\b(chrome|polished (?:steel|stainless|brass|metal|alumini?um))\b/, 'polished-metal'],
  [/\b(colorbond|zincalume|powder ?coat(?:ed)?|metal (?:deck|roof|sheet|cladding)(?:ing)?|paint(?:ed)? (?:steel|metal|alumini?um)|(?:steel|metal|alumini?um) paint(?:ed)?)\b/, 'painted-metal'],
  [/\b(polished|glazed|porcelain|ceramic|vitreous|marble|granite|terrazzo|epoxy|gloss)\b/, 'polished'],
  [/\b(stainless|steel|alumini?um|metal|zinc|copper|brass|bronze|anodi[sz]ed|galvani[sz]ed)\b/, 'brushed-metal'],
  [/\b(tile|tiling|vinyl|lacquer(?:ed)?|laminate)s?\b/, 'semi-gloss'],
  [/\b(timber|wood|oak|floorboard|hardwood|plywood|veneer|parquet|leather)s?\b/, 'satin'],
];

/**
 * Names of see-through cloth. A curtain wall and its glazing, panels and
 * mullions are no curtain, and a name that says glass is glass.
 */
const CLOTH_NAME =
  /\b(curtain(?!s?[ -]?(?:wall|glaz|panel|mullion))|drape|sheer|voile|scrim|net|netting|mesh|cloth|shade ?cloth|fabric|linen|blind|(?:roller|roman|sun) ?shade|shade ?sail|(?:fly|insect|sun) ?screen)s?\b/;
const GLASS_NAME = /\b(glass|glazing|glazed)\b/;

/** A name in words: files write `Sheer_Curtain-01` and `sheerCurtain2`. */
const words = (name: string): string =>
  name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_\-.\d\s]+/g, ' ')
    .toLowerCase();

/** Whether the name of a see-through material says it is cloth. */
export const clothByName = (name: string): boolean => {
  const n = words(name);
  return CLOTH_NAME.test(n) && !GLASS_NAME.test(n);
};

/** The preset a name (or a see-through opacity) suggests, or null when it says nothing. */
export const suggestedFinish = (m: Pick<SurfaceMaterial, 'name' | 'opacity'>): FinishPreset | null => {
  const name = m.name.toLowerCase();
  const seeThrough = m.opacity !== undefined && m.opacity < 1;
  if (seeThrough && clothByName(m.name)) return finishPreset('cloth');
  for (const [re, id] of NAME_RULES) if (re.test(name)) return finishPreset(id);
  return seeThrough ? finishPreset('glass') : null;
};

/**
 * Whether nobody has set this material's finish: rough and not metal, as every
 * importer and "+ Material" makes them. Only these take a suggestion.
 */
export const finishUnset = (m: Finish): boolean => !m.cloth && !m.finishSet && m.metalness < 0.1 && m.roughness >= 0.7;

/** Whether an image says how dull or metallic the surface is: its numbers then only scale it. */
const finishMapped = (m: SurfaceMaterial): boolean => {
  const maps = m.texture?.maps;
  return !!(maps?.roughness || maps?.metalness || maps?.arm);
};

/** What "Finishes from names" changes: unset materials without a finish image whose name suggests something other than matte. */
export const suggestFinishes = (materials: Record<string, SurfaceMaterial>): { id: string; preset: FinishPreset }[] =>
  Object.values(materials).flatMap((m) => {
    if (!finishUnset(m) || finishMapped(m)) return [];
    const preset = suggestedFinish(m);
    return preset && preset.id !== 'matte' ? [{ id: m.id, preset }] : [];
  });
