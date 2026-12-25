/**
 * The object catalog registry (v90): fixtures, furniture and fittings
 * authored through the object kit.
 *
 * Every file `types/<id>.ts` whose default export is a definition made with
 * `defineObjectType` (kit.ts) is in the catalog; files whose name starts with
 * an underscore stay out. Importing this module installs the catalog as the
 * store's source (see slice.ts for why the store does not import it).
 */
import { isObjectTypeDefinition, type ObjectTypeDefinition } from './kit';
import { setObjectCatalogSource } from './slice';

const modules = import.meta.glob<{ default?: unknown }>('./types/*.ts', { eager: true });

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.ts$/, '');

let cached: ObjectTypeDefinition[] | null = null;

/** Every registered definition, sorted by id (a repeated id keeps the first file). */
export const objectCatalogDefinitions = (): ObjectTypeDefinition[] => {
  if (cached) return cached;
  const byId = new Map<string, ObjectTypeDefinition>();
  for (const path of Object.keys(modules).sort()) {
    if (baseName(path).startsWith('_')) continue;
    const def = modules[path].default;
    if (!isObjectTypeDefinition(def)) continue;
    if (byId.has(def.id)) {
      console.warn(`object catalog: ${path} repeats the id "${def.id}"; skipped.`);
      continue;
    }
    byId.set(def.id, def);
  }
  cached = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return cached;
};

setObjectCatalogSource(objectCatalogDefinitions);

export { objectCatalogByCategory, objectCatalogSource, FIXTURES_DEMO_ROOM, FIXTURES_DEMO_WALL } from './slice';
export { defineObjectType, evaluateObjectType, type ObjectTypeDefinition, type ObjectTypeSpec } from './kit';
