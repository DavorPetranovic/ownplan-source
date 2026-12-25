/** Which plant packs draw a species: the rule the app draws by and the Worker hands packs out by. */
import type { PlantForm } from '../types';
import { speciesFallbacks, speciesOr } from './species';

/** Species id to the ids of its packs, one per individual. */
export type PackSpecies = Record<string, string[]>;

/** The species whose packs stand for `speciesId`: itself, also one the app has no record of, then the nearest that may stand in. */
export const packSpeciesFor = (list: PackSpecies, speciesId: string, form: PlantForm): string | undefined =>
  [speciesId, ...speciesFallbacks(speciesOr(speciesId, form).id)].find((id) => Object.prototype.hasOwnProperty.call(list, id) && list[id].length > 0);
