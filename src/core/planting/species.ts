/**
 * The plant species list (v124): botanical and common names, the form a plan
 * symbol and a body are drawn with, and the range of mature height and spread
 * (mm). Plain data. A record names a species by `id`; which picture a 3D view
 * draws for it is decided elsewhere. `fallback` names the species whose crown
 * is nearest, for a view that has no picture of this one.
 */
import type { PlantForm } from '../types';

export type PlantHabit = 'round' | 'column' | 'spreading' | 'cone' | 'clump';

/** [smallest, typical, largest] mature size (mm). */
export type SizeRange = [number, number, number];

export interface PlantSpecies {
  id: string;
  /** Empty for a generic plant. */
  botanical: string;
  common: string;
  form: PlantForm;
  height: SizeRange;
  spread: SizeRange;
  habit: PlantHabit;
  /** Summer crown colour. */
  crownColor: string;
  fallback: string[];
}

type Row = [id: string, botanical: string, common: string, height: SizeRange, spread: SizeRange, habit: PlantHabit, crownColor: string, fallback?: string[]];

/** Sizes in metres. */
const TREES: Row[] = [
  ['generic-tree', '', 'Broadleaf Tree', [4, 10, 25], [3, 8, 20], 'round', '#6f9a4f'],
  ['generic-conifer', '', 'Conifer', [4, 10, 25], [2, 5, 10], 'cone', '#4f7350'],
  ['acer-nigrum', 'Acer nigrum', 'Black Maple', [18, 22, 30], [12, 15, 20], 'round', '#4f7a3a', ['acer-saccharum']],
  ['acer-saccharum', 'Acer saccharum', 'Sugar Maple', [18, 22, 30], [12, 14, 20], 'round', '#5b8a3f', ['acer-nigrum']],
  ['acer-saccharinum', 'Acer saccharinum', 'Silver Maple', [15, 21, 30], [11, 15, 21], 'spreading', '#7d9d63', ['acer-saccharum']],
  ['acer-rubrum', 'Acer rubrum', 'Red Maple', [12, 18, 27], [9, 12, 15], 'round', '#5f8b45', ['acer-saccharum']],
  ['acer-palmatum', 'Acer palmatum', 'Japanese Maple', [3, 5, 8], [3, 5, 8], 'spreading', '#8a5a42', ['cercis-canadensis']],
  ['acer-negundo', 'Acer negundo', 'Box Elder', [9, 13, 18], [9, 12, 15], 'spreading', '#79a052', ['acer-saccharinum']],
  ['aesculus-glabra', 'Aesculus glabra', 'Ohio Buckeye', [6, 10, 18], [6, 9, 12], 'round', '#5c8540', ['acer-saccharum']],
  ['betula-pendula', 'Betula pendula', 'Silver Birch', [10, 15, 25], [5, 7, 10], 'column', '#86a85c', ['populus-deltoides']],
  ['carya-tomentosa', 'Carya tomentosa', 'Mockernut Hickory', [15, 20, 27], [9, 12, 18], 'column', '#678a3e', ['juglans-nigra']],
  ['celtis-occidentalis', 'Celtis occidentalis', 'Hackberry', [12, 18, 27], [12, 15, 18], 'round', '#6c9450', ['ulmus-americana']],
  ['cercis-canadensis', 'Cercis canadensis', 'Eastern Redbud', [6, 8, 10], [7, 9, 11], 'spreading', '#6a9a52', ['rhus-typhina']],
  ['cupressus-sempervirens', 'Cupressus sempervirens', 'Italian Cypress', [10, 15, 25], [1, 2, 4], 'column', '#3f5f3d', ['juniperus-virginiana']],
  ['eucalyptus-globulus', 'Eucalyptus globulus', 'Blue Gum', [20, 35, 55], [10, 15, 25], 'round', '#7a9273', ['platanus-occidentalis']],
  ['fraxinus-americana', 'Fraxinus americana', 'White Ash', [15, 20, 27], [12, 15, 20], 'round', '#5d8744', ['juglans-nigra']],
  ['fraxinus-pennsylvanica', 'Fraxinus pennsylvanica', 'Green Ash', [12, 18, 22], [9, 13, 16], 'round', '#648d46', ['fraxinus-americana']],
  ['gleditsia-triacanthos', 'Gleditsia triacanthos', 'Honey Locust', [10, 18, 24], [8, 12, 18], 'spreading', '#8fab55', ['juglans-nigra']],
  ['jacaranda-mimosifolia', 'Jacaranda mimosifolia', 'Jacaranda', [6, 10, 15], [6, 10, 13], 'spreading', '#7ea35a', ['gleditsia-triacanthos']],
  ['juglans-nigra', 'Juglans nigra', 'Black Walnut', [15, 22, 30], [15, 20, 25], 'round', '#6e9448', ['fraxinus-americana']],
  ['juniperus-virginiana', 'Juniperus virginiana', 'Eastern Red Cedar', [6, 12, 20], [2.5, 4, 7.5], 'cone', '#4a6546', ['generic-conifer']],
  ['lagerstroemia-indica', 'Lagerstroemia indica', 'Crepe Myrtle', [3, 6, 9], [3, 5, 7], 'round', '#648a4a', ['cercis-canadensis']],
  ['magnolia-grandiflora', 'Magnolia grandiflora', 'Southern Magnolia', [12, 18, 27], [8, 11, 15], 'round', '#3f6636', ['tilia-americana']],
  ['malus-domestica', 'Malus domestica', 'Apple', [3, 5, 9], [3, 5, 8], 'round', '#6b9049', ['prunus-serrulata']],
  ['olea-europaea', 'Olea europaea', 'Olive', [4, 7, 12], [4, 6, 10], 'round', '#8b9a78', ['salix-nigra']],
  ['pinus-sylvestris', 'Pinus sylvestris', 'Scots Pine', [12, 20, 35], [6, 9, 14], 'round', '#55724f', ['generic-conifer']],
  ['pinus-strobus', 'Pinus strobus', 'Eastern White Pine', [15, 24, 40], [6, 10, 14], 'cone', '#5a7d5c', ['pinus-sylvestris']],
  ['platanus-acerifolia', 'Platanus x acerifolia', 'London Plane', [18, 25, 35], [15, 20, 25], 'round', '#749a4e', ['platanus-occidentalis']],
  ['platanus-occidentalis', 'Platanus occidentalis', 'American Sycamore', [22, 28, 38], [18, 22, 30], 'round', '#79a04f', ['platanus-acerifolia']],
  ['populus-deltoides', 'Populus deltoides', 'Eastern Cottonwood', [18, 27, 35], [12, 17, 23], 'round', '#83a655', ['tilia-americana']],
  ['prunus-serrulata', 'Prunus serrulata', 'Japanese Cherry', [4, 7, 10], [4, 7, 10], 'spreading', '#6d9350', ['cercis-canadensis']],
  ['quercus-alba', 'Quercus alba', 'White Oak', [15, 23, 30], [15, 22, 27], 'spreading', '#5e8444', ['quercus-macrocarpa']],
  ['quercus-imbricaria', 'Quercus imbricaria', 'Shingle Oak', [12, 16, 20], [12, 16, 20], 'round', '#4d7638', ['quercus-rubra']],
  ['quercus-macrocarpa', 'Quercus macrocarpa', 'Bur Oak', [18, 24, 30], [18, 24, 30], 'spreading', '#557d3e', ['quercus-alba']],
  ['quercus-muehlenbergii', 'Quercus muehlenbergii', 'Chinkapin Oak', [12, 16, 24], [12, 17, 21], 'round', '#608846', ['quercus-alba']],
  ['quercus-robur', 'Quercus robur', 'English Oak', [15, 25, 35], [12, 20, 30], 'spreading', '#577d40', ['quercus-alba']],
  ['quercus-rubra', 'Quercus rubra', 'Northern Red Oak', [18, 23, 30], [15, 18, 23], 'round', '#4f7d3b', ['quercus-alba']],
  ['rhus-typhina', 'Rhus typhina', 'Staghorn Sumac', [3, 5, 8], [4, 6, 9], 'spreading', '#6f9a48', ['cercis-canadensis']],
  ['salix-nigra', 'Salix nigra', 'Black Willow', [9, 15, 24], [9, 13, 18], 'spreading', '#8aa860', ['populus-deltoides']],
  ['tilia-americana', 'Tilia americana', 'American Linden', [15, 22, 30], [9, 14, 18], 'round', '#5a8a3e', ['acer-saccharum']],
  ['ulmus-americana', 'Ulmus americana', 'American Elm', [18, 24, 33], [12, 18, 27], 'spreading', '#5f8a42', ['celtis-occidentalis']],
];

const SHRUBS: Row[] = [
  ['generic-shrub', '', 'Shrub', [0.5, 1.5, 4], [0.5, 1.5, 4], 'round', '#6f9a4f'],
  ['buxus-sempervirens', 'Buxus sempervirens', 'Common Box', [0.3, 1, 4], [0.3, 1, 3], 'round', '#476b37', ['generic-shrub']],
  ['cornus-racemosa', 'Cornus racemosa', 'Gray Dogwood', [1.5, 2.5, 4.5], [2, 3, 4.5], 'round', '#6b9150', ['cornus-sericea']],
  ['cornus-sericea', 'Cornus sericea', 'Red Osier Dogwood', [1.5, 2.2, 3], [2, 2.8, 4], 'round', '#709a52', ['viburnum-dentatum']],
  ['corylus-americana', 'Corylus americana', 'American Hazelnut', [2, 3, 4.5], [2, 3, 4], 'round', '#6d964a', ['viburnum-dentatum']],
  ['hydrangea-macrophylla', 'Hydrangea macrophylla', 'Bigleaf Hydrangea', [0.8, 1.3, 2], [1, 1.5, 2.2], 'round', '#5f8f48', ['viburnum-dentatum']],
  ['lavandula-angustifolia', 'Lavandula angustifolia', 'Lavender', [0.4, 0.6, 0.9], [0.4, 0.7, 1], 'clump', '#8f97a6', ['salvia-rosmarinus']],
  ['lindera-benzoin', 'Lindera benzoin', 'Spicebush', [2, 3, 4], [2, 3, 4], 'round', '#7ba252', ['corylus-americana']],
  ['rosa-carolina', 'Rosa carolina', 'Carolina Rose', [0.5, 1, 1.8], [0.6, 1.2, 1.8], 'round', '#6a9150', ['generic-shrub']],
  ['salvia-rosmarinus', 'Salvia rosmarinus', 'Rosemary', [0.5, 1.2, 1.8], [0.6, 1.2, 1.8], 'round', '#6f8468', ['lavandula-angustifolia']],
  ['sambucus-canadensis', 'Sambucus canadensis', 'American Elderberry', [1.5, 2.7, 3.7], [1.5, 2.7, 3.7], 'round', '#6c9a4a', ['viburnum-dentatum']],
  ['taxus-baccata', 'Taxus baccata', 'English Yew', [1, 3, 12], [1, 3, 8], 'round', '#34532f', ['buxus-sempervirens']],
  ['viburnum-dentatum', 'Viburnum dentatum', 'Arrowwood Viburnum', [1.8, 2.5, 3.5], [1.8, 2.5, 3.5], 'round', '#557f3e', ['cornus-racemosa']],
  ['viburnum-lentago', 'Viburnum lentago', 'Nannyberry', [3, 4.5, 6], [2, 3, 4.5], 'round', '#5c8842', ['viburnum-dentatum']],
  ['viburnum-prunifolium', 'Viburnum prunifolium', 'Blackhaw Viburnum', [3, 4, 5], [2, 3, 4], 'round', '#5a8542', ['viburnum-dentatum']],
];

const PLANTS: Row[] = [
  ['generic-plant', '', 'Perennial', [0.2, 0.6, 1.5], [0.2, 0.5, 1], 'clump', '#79a457'],
  ['agapanthus-praecox', 'Agapanthus praecox', 'Agapanthus', [0.5, 0.9, 1.2], [0.4, 0.6, 0.9], 'clump', '#6c9a4e', ['generic-plant']],
  ['asarum-canadense', 'Asarum canadense', 'Wild Ginger', [0.1, 0.15, 0.2], [0.2, 0.35, 0.5], 'spreading', '#5d8a44', ['generic-plant']],
  ['dryopteris-marginalis', 'Dryopteris marginalis', 'Marginal Wood Fern', [0.4, 0.6, 0.75], [0.4, 0.6, 0.75], 'clump', '#58833f', ['matteuccia-struthiopteris']],
  ['echinacea-purpurea', 'Echinacea purpurea', 'Purple Coneflower', [0.6, 0.9, 1.5], [0.3, 0.5, 0.6], 'clump', '#7f9a5b', ['rudbeckia-hirta']],
  ['impatiens-capensis', 'Impatiens capensis', 'Jewelweed', [0.6, 1.1, 1.5], [0.4, 0.6, 0.8], 'clump', '#8ab25c', ['urtica-dioica']],
  ['liatris-spicata', 'Liatris spicata', 'Dense Blazing Star', [0.6, 1, 1.5], [0.25, 0.35, 0.45], 'column', '#8a8fa0', ['echinacea-purpurea']],
  ['matteuccia-struthiopteris', 'Matteuccia struthiopteris', 'Ostrich Fern', [0.9, 1.2, 1.8], [0.6, 1, 1.4], 'clump', '#79a848', ['dryopteris-marginalis']],
  ['monarda-fistulosa', 'Monarda fistulosa', 'Wild Bergamot', [0.6, 0.9, 1.2], [0.5, 0.7, 0.9], 'clump', '#8f93a3', ['echinacea-purpurea']],
  ['podophyllum-peltatum', 'Podophyllum peltatum', 'Mayapple', [0.3, 0.4, 0.5], [0.25, 0.35, 0.5], 'spreading', '#77a44f', ['asarum-canadense']],
  ['rudbeckia-hirta', 'Rudbeckia hirta', 'Black-eyed Susan', [0.3, 0.7, 1], [0.3, 0.4, 0.6], 'clump', '#9a9a4e', ['echinacea-purpurea']],
  ['solidago-canadensis', 'Solidago canadensis', 'Canada Goldenrod', [0.6, 1.2, 1.8], [0.4, 0.7, 1], 'clump', '#95a04c', ['symphyotrichum-laeve']],
  ['symphyotrichum-laeve', 'Symphyotrichum laeve', 'Smooth Blue Aster', [0.6, 0.9, 1.2], [0.3, 0.5, 0.6], 'clump', '#8292a0', ['monarda-fistulosa']],
  ['urtica-dioica', 'Urtica dioica', 'Stinging Nettle', [0.8, 1.3, 2], [0.4, 0.6, 1], 'clump', '#5f8843', ['impatiens-capensis']],
];

const GRASSES: Row[] = [
  ['generic-grass', '', 'Tufted Grass', [0.2, 0.8, 1.8], [0.2, 0.5, 1], 'clump', '#95ab62'],
  ['andropogon-gerardii', 'Andropogon gerardii', 'Big Bluestem', [1.2, 1.8, 2.4], [0.6, 0.8, 1], 'clump', '#8fa368', ['panicum-virgatum']],
  ['carex-pensylvanica', 'Carex pensylvanica', 'Pennsylvania Sedge', [0.15, 0.2, 0.3], [0.2, 0.3, 0.45], 'clump', '#83a852', ['generic-grass']],
  ['carex-stricta', 'Carex stricta', 'Tussock Sedge', [0.4, 0.7, 1], [0.4, 0.6, 0.9], 'clump', '#86a455', ['carex-vulpinoidea']],
  ['carex-vulpinoidea', 'Carex vulpinoidea', 'Fox Sedge', [0.4, 0.7, 1], [0.4, 0.6, 0.9], 'clump', '#8aa65a', ['carex-pensylvanica']],
  ['elymus-canadensis', 'Elymus canadensis', 'Canada Wild Rye', [0.8, 1.1, 1.5], [0.5, 0.7, 0.9], 'clump', '#9cae74', ['elymus-virginicus']],
  ['elymus-virginicus', 'Elymus virginicus', 'Virginia Wild Rye', [0.6, 0.9, 1.2], [0.4, 0.6, 0.8], 'clump', '#93aa64', ['elymus-canadensis']],
  ['lomandra-longifolia', 'Lomandra longifolia', 'Spiny-head Mat-rush', [0.5, 0.9, 1.2], [0.6, 0.9, 1.2], 'clump', '#7b9c4d', ['carex-vulpinoidea']],
  ['miscanthus-sinensis', 'Miscanthus sinensis', 'Chinese Silver Grass', [1, 1.6, 2.4], [0.8, 1.2, 1.8], 'clump', '#93a871', ['panicum-virgatum']],
  ['nassella-tenuissima', 'Nassella tenuissima', 'Mexican Feather Grass', [0.3, 0.5, 0.7], [0.3, 0.45, 0.6], 'clump', '#b5b479', ['schizachyrium-scoparium']],
  ['panicum-virgatum', 'Panicum virgatum', 'Switchgrass', [0.9, 1.4, 2], [0.6, 0.8, 1], 'clump', '#8dab63', ['andropogon-gerardii']],
  ['pennisetum-alopecuroides', 'Pennisetum alopecuroides', 'Fountain Grass', [0.6, 0.9, 1.2], [0.6, 0.9, 1.2], 'clump', '#92a862', ['miscanthus-sinensis']],
  ['schizachyrium-scoparium', 'Schizachyrium scoparium', 'Little Bluestem', [0.6, 0.9, 1.2], [0.3, 0.45, 0.6], 'clump', '#8f9f78', ['andropogon-gerardii']],
  ['typha-latifolia', 'Typha latifolia', 'Broadleaf Cattail', [1.2, 2, 2.7], [0.4, 0.6, 1], 'column', '#7f9f58', ['panicum-virgatum']],
];

const mm = (r: SizeRange): SizeRange => [Math.round(r[0] * 1000), Math.round(r[1] * 1000), Math.round(r[2] * 1000)];
const rows = (form: PlantForm, list: Row[]): PlantSpecies[] =>
  list.map(([id, botanical, common, height, spread, habit, crownColor, fallback]) => ({
    id, botanical, common, form, height: mm(height), spread: mm(spread), habit, crownColor, fallback: fallback ?? [],
  }));

/** Every species, trees first, each form with its generic plant first. */
export const PLANT_SPECIES: readonly PlantSpecies[] = [...rows('tree', TREES), ...rows('shrub', SHRUBS), ...rows('plant', PLANTS), ...rows('grass', GRASSES)];

const BY_ID = new Map(PLANT_SPECIES.map((s) => [s.id, s]));

/** A species by id; undefined for one this build does not know. */
export const plantSpecies = (id: string | undefined): PlantSpecies | undefined => (id === undefined ? undefined : BY_ID.get(id));

/** The generic species of a form. */
export const genericSpecies = (form: PlantForm): PlantSpecies => BY_ID.get(`generic-${form}`)!;

/** The species of a record, or the generic one of its form when this build does not know it. */
export const speciesOr = (id: string | undefined, form: PlantForm): PlantSpecies => plantSpecies(id) ?? genericSpecies(form);

/** Species whose botanical or common name holds every word of `query`, in list order. */
export const searchSpecies = (query: string): PlantSpecies[] => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...PLANT_SPECIES];
  return PLANT_SPECIES.filter((s) => {
    const text = `${s.common} ${s.botanical}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
};

/** `id` and the species that may stand in for it, nearest first, each once. */
export const speciesFallbacks = (id: string): string[] => {
  const out: string[] = [];
  const queue = [id];
  while (queue.length) {
    const next = queue.shift()!;
    if (out.includes(next)) continue;
    out.push(next);
    queue.push(...(plantSpecies(next)?.fallback ?? []));
  }
  const s = plantSpecies(id);
  const generic = s ? genericSpecies(s.form).id : undefined;
  if (generic && !out.includes(generic)) out.push(generic);
  return out;
};
