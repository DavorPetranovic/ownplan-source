/** What a schedule reads of a plant, beside the fields every element has. */
import type { Plant, PlantForm, PlantingArea, PlantingAreaKind, PlantingMix } from '../types';
import { plantCounts } from './areas';
import { plantTrunk } from './plantBody';
import { plantName } from './plan';
import { plantingAreaM2 } from './scatter';
import { speciesOr } from './species';

const FORM: Record<PlantForm, string> = { tree: 'Tree', shrub: 'Shrub', plant: 'Plant', grass: 'Grass' };

/** The Element value of a plant's row. */
export const plantElement = (p: Pick<Plant, 'form'>): string => FORM[p.form];

export const plantValues = (p: Plant) => ({
  mark: p.mark?.trim() ?? '',
  name: plantName(p),
  botanical: speciesOr(p.speciesId, p.form).botanical,
  height: p.height,
  heights: p.height,
  spread: p.spread,
  spreads: p.spread,
  trunk: plantTrunk(p) || undefined,
});

/** Plants in schedule order: by mark, then by name. */
export const plantsInOrder = (plants: Record<string, Plant> | undefined): Plant[] => {
  const natural = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  return Object.values(plants ?? {}).sort((a, b) => natural(a.mark ?? '', b.mark ?? '') || natural(plantName(a), plantName(b)));
};

/** The Element value of a planting area's rows. */
export const PLANTING_ELEMENT: Record<PlantingAreaKind, string> = { lawn: 'Lawn', meadow: 'Meadow', plants: 'Planting' };

/**
 * The rows of the planting areas, by name: one per species of the mix with its
 * estimated number of plants, or a single one for an area without a mix. The
 * area (m2) and the count stand on the first row alone, so both add up.
 */
export const plantingAreaRows = (areas: Record<string, PlantingArea> | undefined) =>
  Object.values(areas ?? {})
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
    .flatMap((area) => {
      const counts: ({ mix: PlantingMix; count: number } | null)[] = plantCounts(area);
      return (counts.length ? counts : [null]).map((c, i) => {
        const species = c ? speciesOr(c.mix.speciesId, 'plant') : undefined;
        return {
          area,
          element: PLANTING_ELEMENT[area.kind],
          values: {
            name: area.name,
            area: i === 0 ? plantingAreaM2(area) : undefined,
            count: i === 0 ? 1 : undefined,
            species: species?.common ?? '',
            botanical: species?.botanical ?? '',
            plants: c?.count,
          },
        };
      });
    });
