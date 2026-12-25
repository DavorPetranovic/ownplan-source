/**
 * Object catalog in the store (v90, decision D4): fixtures, furniture and
 * fittings authored through the object kit (kit.ts).
 *
 * `addObjectTypeFromDefinition` builds one definition as an ordinary Object
 * Editor Space carrying the type's category, plan symbol and wall mount;
 * `placeCatalogObject` drops a copy into the active Space through the
 * ordinary Place Object route, so a placed fixture is a placed object like
 * any other (it re-syncs when its type changes).
 *
 * As with the door and window catalog, the store does not import the
 * registry (index.ts); the registry installs itself as the source when it is
 * first imported, and tests may install their own with
 * {@link setObjectCatalogSource}.
 */
import { cloneData } from '@core/cloneData';
import { createWall, rehostGroup, type Id, type SpaceObject } from '@core/index';
import { buildObjectTypeInModel, objectTypeSpaceFields, type ObjectTypeDefinition } from './kit';
import type { AppState } from '../../store';
import type { StoreGet, StoreSet, StoreSlice, Commit } from '../types';

type ObjectCatalogSlice = Pick<AppState, 'addObjectTypeFromDefinition' | 'addCatalogObjectType' | 'placeCatalogObject' | 'insertFixturesDemo'>;

let source: () => ObjectTypeDefinition[] = () => [];

/** Install the catalog the store's actions read (the registry does this on import). */
export const setObjectCatalogSource = (fn: () => ObjectTypeDefinition[]): void => {
  source = fn;
};

/** The object catalog definitions, sorted by id. */
export const objectCatalogSource = (): ObjectTypeDefinition[] => [...source()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

/** The catalog entries grouped by category (categories and entries sorted), for pickers. */
export const objectCatalogByCategory = (defs: ObjectTypeDefinition[] = objectCatalogSource()): { category: string; defs: ObjectTypeDefinition[] }[] => {
  const by = new Map<string, ObjectTypeDefinition[]>();
  for (const d of defs) by.set(d.category, [...(by.get(d.category) ?? []), d]);
  return [...by.keys()].sort().map((category) => ({ category, defs: by.get(category)!.sort((a, b) => a.name.localeCompare(b.name)) }));
};

/** The Object Editor Space built from a definition (matched by catalog id), if any. */
const existingSpace = (get: StoreGet, def: ObjectTypeDefinition): Id | undefined =>
  Object.values(get().spaces).find((sp) => sp.object?.catalog?.id === def.id && !sp.object.host)?.id;

/** Name prefix of the fixtures demo's four walls. */
export const FIXTURES_DEMO_WALL = 'Fixtures demo';
/** The demo room's inside size (mm) and its walls. */
export const FIXTURES_DEMO_ROOM = { width: 10000, depth: 7000, thickness: 110, height: 2700 } as const;

/** Build one definition as a new Object Editor Space, then return to `home`. */
const buildType = (get: StoreGet, set: StoreSet, commit: Commit, def: ObjectTypeDefinition, home: Id): Id => {
  const spaceId = get().addObjectSpace();
  get().renameSpace(spaceId, def.name);
  const sp = get().spaces[spaceId];
  const object: SpaceObject = { ...sp.object, targetSpaceId: home, ...objectTypeSpaceFields(def) };
  set({ spaces: { ...get().spaces, [spaceId]: { ...sp, object } } });
  let error: Error | null = null;
  commit((m) => {
    // On a copy, so a failure leaves the new editor as it was.
    const next = cloneData(m);
    try {
      buildObjectTypeInModel(next, def);
      return next;
    } catch (e) {
      error = e as Error;
      return m;
    }
  }, 'object.catalog.type');
  if (get().activeSpaceId !== home) get().switchSpace(home);
  if (error) throw error;
  return spaceId;
};

export const createObjectCatalogSlice: StoreSlice<ObjectCatalogSlice> = (set, get, commit) => {
  /** The Space of `def`, built when the project has none (null when the build failed, with a notice). */
  const ensureType = (def: ObjectTypeDefinition): Id | null => {
    get().ensureHostActive();
    const had = existingSpace(get, def);
    if (had) return had;
    try {
      return buildType(get, set, commit, def, get().activeSpaceId);
    } catch (e) {
      get().setNotice(`Object catalog stopped: ${(e as Error).message}`);
      return null;
    }
  };

  const place = (id: string, at?: [number, number], rotation?: number): Id | null => {
    const def = objectCatalogSource().find((d) => d.id === id);
    if (!def) {
      get().setNotice(`No catalog object "${id}".`);
      return null;
    }
    const spaceId = ensureType(def);
    if (!spaceId) return null;
    const gid = get().placeObject(spaceId);
    if (!gid) return null;
    if (at || rotation !== undefined) {
      commit((m) => {
        const g = m.groups[gid];
        if (g) g.transform = { position: at ? [at[0], at[1]] : g.transform.position, rotation: rotation ?? g.transform.rotation };
        // The drop is the placement: host here even when it lands on the origin.
        rehostGroup(m, gid);
        return m;
      }, 'object.catalog.place');
    }
    return gid;
  };

  return {
    addObjectTypeFromDefinition: (def) => ensureType(def),

    addCatalogObjectType: (id) => {
      const def = objectCatalogSource().find((d) => d.id === id);
      if (!def) {
        get().setNotice(`No catalog object "${id}".`);
        return null;
      }
      return ensureType(def);
    },

    placeCatalogObject: place,

    insertFixturesDemo: () => {
      get().ensureHostActive();
      if (Object.values(get().model.walls).some((w) => w.name.startsWith(FIXTURES_DEMO_WALL))) {
        get().setNotice('The fixtures demo is already in the model.');
        return null;
      }
      // The room shows the interior types; landscape types have their own site demo (v104).
      const defs = objectCatalogSource().filter((d) => d.category !== 'landscape');
      if (defs.length === 0) return null;
      const { width: W, depth: D, thickness: T, height: H } = FIXTURES_DEMO_ROOM;
      const levelId = get().activeLevelId;
      // Wall centre lines half a thickness outside the room, drawn counter-clockwise,
      // so every wall's left face is the room's inside face.
      const h = T / 2;
      const corners: [number, number][] = [
        [-h, -h],
        [W + h, -h],
        [W + h, D + h],
        [-h, D + h],
      ];
      let first: Id | null = null;
      commit((m) => {
        corners.forEach((a, i) => {
          const b = corners[(i + 1) % 4];
          const wid = createWall(m, [a, b], `${FIXTURES_DEMO_WALL} ${i + 1}`, { thickness: T, ...(m.levels[levelId] ? { levelId } : {}) });
          m.walls[wid].height = H;
          first ??= wid;
        });
        return m;
      }, 'object.catalog.demo');
      // Wall-mount types along the walls (bottom, top, left, right in turn, each
      // run left to right as seen from the room); free-standing ones in the middle.
      const runs: { start: [number, number]; dir: [number, number]; rot: number; len: number; at: number }[] = [
        { start: [0, 0], dir: [1, 0], rot: 0, len: W, at: 300 },
        { start: [W, D], dir: [-1, 0], rot: Math.PI, len: W, at: 300 },
        { start: [0, D], dir: [0, -1], rot: -Math.PI / 2, len: D, at: 300 },
        { start: [W, 0], dir: [0, 1], rot: Math.PI / 2, len: D, at: 300 },
      ];
      let run = 0;
      let freeX = 2500;
      const GAP = 300;
      for (const def of defs) {
        if (def.wallMount) {
          // The next run with room for it.
          while (run < runs.length && runs[run].at + def.nominal.width > runs[run].len - 300) run++;
          if (run >= runs.length) continue;
          const r = runs[run];
          const along = r.at + def.nominal.width / 2;
          r.at += def.nominal.width + GAP;
          // Just inside the face: the commit hosts it on the wall it is on.
          place(def.id, [r.start[0] + r.dir[0] * along - r.dir[1] * 10, r.start[1] + r.dir[1] * along + r.dir[0] * 10], r.rot);
        } else {
          place(def.id, [freeX + def.nominal.width / 2, D / 2 - def.nominal.depth / 2], 0);
          freeX += def.nominal.width + 600;
        }
      }
      return first;
    },
  };
};
