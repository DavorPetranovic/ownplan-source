/** The Plant tool's values (v124), apart from the slice so that `toolDefaults` reads them without a cycle. */
import { PLANT_SPECIES, genericSpecies, type PlantVary, type PlantingAreaKind } from '@core/index';

/** What the Plant tool places next. `vary`: how a placed or copied plant differs from its neighbour. */
export interface PlantToolDefaults {
  species: string;
  height: number;
  spread: number;
  vary: PlantVary;
}

export const initialPlantDefaults = (): PlantToolDefaults => {
  const s = genericSpecies('tree');
  return { species: s.id, height: s.height[1], spread: s.spread[1], vary: 'turn' };
};

/** The species ids a saved tool value may name. */
export const PLANT_SPECIES_IDS: readonly string[] = PLANT_SPECIES.map((s) => s.id);

/** What the Planting Area tool draws next; the recipe is the kind's own. */
export interface PlantingAreaToolDefaults {
  kind: PlantingAreaKind;
}
