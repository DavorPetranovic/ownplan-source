/**
 * The door and window catalog registry (v81, AI-authored opening types).
 *
 * Every file `types/<id>.ts` whose default export is a definition made with
 * `defineOpeningType` (kit.ts) is in the catalog; files whose name starts with
 * an underscore are examples and stay out. Importing this module installs the
 * catalog as the store's source (see slice.ts for why the store does not
 * import it).
 */
import { isOpeningTypeDefinition, type OpeningTypeDefinition } from './kit';
import { setCatalogSource } from './slice';

const modules = import.meta.glob<{ default?: unknown }>('./types/*.ts', { eager: true });

/** The base name of a glob key ('./types/oak-door.ts' -> 'oak-door'). */
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.ts$/, '');

let cached: OpeningTypeDefinition[] | null = null;

/** Every registered definition, sorted by id (a repeated id keeps the first file). */
export const catalogDefinitions = (): OpeningTypeDefinition[] => {
  if (cached) return cached;
  const byId = new Map<string, OpeningTypeDefinition>();
  for (const path of Object.keys(modules).sort()) {
    const base = baseName(path);
    if (base.startsWith('_')) continue;
    const def = modules[path].default;
    if (!isOpeningTypeDefinition(def)) continue;
    if (byId.has(def.id)) {
      console.warn(`opening catalog: ${path} repeats the id "${def.id}"; skipped.`);
      continue;
    }
    byId.set(def.id, def);
  }
  cached = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return cached;
};

/** One registered definition by id. */
export const catalogDefinition = (id: string): OpeningTypeDefinition | undefined => catalogDefinitions().find((d) => d.id === id);

setCatalogSource(catalogDefinitions);

export { catalogDemoLayout, catalogDemoOnly, catalogDemoPlan, type CatalogDemoEntry } from './slice';
export { defineOpeningType, type OpeningTypeDefinition, type OpeningTypeSpec } from './kit';
