/**
 * Opening catalog in the store (v81, AI-authored door and window types).
 *
 * `addOpeningTypeFromDefinition` turns one kit definition (kit.ts) into an
 * ordinary hosted object Space; `addCatalogType`, `addAllCatalogTypes` and
 * `insertCatalogDemo` do the same for the registered catalog.
 *
 * The store does not import the registry (index.ts) itself: the registry
 * imports every type file eagerly, and one author's broken file would then
 * break every test that loads the store. The registry installs itself here as
 * the catalog source when it is first imported (App.tsx and the Project tab
 * do), and tests may install their own with {@link setCatalogSource}.
 */
import { cloneData } from '@core/cloneData';
import {
  createOpening,
  createWall,
  emptyModel,
  forgetTypeLinks,
  type Id,
  type OpeningKind,
  type OpeningObjectType,
  type SceneModel,
  type WallOpening,
} from '@core/index';
import { ensureHostVariables, openingTypeEditableVariables, pruneOpeningTypes, stampOpeningType } from '../openingTypes';
import { fileItemCreation } from '../spaces';
import { MAX_HISTORY } from '../history';
import { clearedTransient } from '../clearTransient';
import { buildOpeningTypeInModel, definitionRevision, fitSize, type OpeningTypeDefinition } from './kit';
import type { AppState } from '../../store';
import type { StoreGet, StoreSet, StoreSlice, Commit } from '../types';
import { endGesture } from '../../gesture';

type OpeningCatalogSlice = Pick<
  AppState,
  'addOpeningTypeFromDefinition' | 'addCatalogType' | 'addAllCatalogTypes' | 'adoptCatalogType' | 'setToolOpeningType' | 'updateCatalogType' | 'insertCatalogDemo'
>;

let source: () => OpeningTypeDefinition[] = () => [];

/** Install the catalog the store's actions read (the registry does this on import). */
export const setCatalogSource = (fn: () => OpeningTypeDefinition[]): void => {
  source = fn;
};

/** The catalog definitions, sorted by id. */
export const catalogSource = (): OpeningTypeDefinition[] => [...source()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

/** Name prefix of the demo's four walls ('Catalog demo 1' to '4'). */
export const CATALOG_DEMO_WALL = 'Catalog demo';
export const isCatalogDemoWall = (w: { name: string }): boolean => w.name.startsWith(CATALOG_DEMO_WALL);

/** One opening of the catalog demo (mm): `x` is its centre along the wall, `y` the wall line. */
export interface CatalogDemoEntry {
  id: string;
  kind: OpeningKind;
  /** 0 doors nominal, 1 windows nominal, 2 doors wide and low, 3 windows narrow and tall. */
  row: 0 | 1 | 2 | 3;
  x: number;
  y: number;
  width: number;
  height: number;
  sill: number;
}

/** The demo rows: wall line, kind and scale of the nominal size. */
const ROWS: { row: 0 | 1 | 2 | 3; y: number; kind: OpeningKind; sw: number; sh: number }[] = [
  { row: 0, y: 0, kind: 'door', sw: 1, sh: 1 },
  { row: 1, y: 12000, kind: 'window', sw: 1, sh: 1 },
  { row: 2, y: 24000, kind: 'door', sw: 1.3, sh: 0.9 },
  { row: 3, y: 36000, kind: 'window', sw: 0.75, sh: 1.25 },
];
export const CATALOG_DEMO_WALL_LENGTH = 44000;
export const CATALOG_DEMO_WALL_HEIGHT = 3200;
export const CATALOG_DEMO_WALL_THICKNESS = 200;
const PITCH = 4400;

/** Where the demo puts every catalog entry (a caller can aim a camera with it). */
export const catalogDemoLayout = (defs: OpeningTypeDefinition[] = catalogSource()): CatalogDemoEntry[] => {
  const out: CatalogDemoEntry[] = [];
  for (const r of ROWS) {
    const ofKind = [...defs].filter((d) => d.kind === r.kind).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    ofKind.forEach((d, i) => {
      const size = fitSize(d, d.nominal.width * r.sw, d.nominal.height * r.sh);
      out.push({ id: d.id, kind: r.kind, row: r.row, x: 2200 + PITCH * i, y: r.y, ...size });
    });
  }
  return out;
};

/** The ids of `?demo=catalog&only=a,b` (trimmed, empty dropped), or undefined when the query names none. */
export const catalogDemoOnly = (search: string): string[] | undefined => {
  const raw = new URLSearchParams(search).get('only');
  const ids = (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return ids.length ? ids : undefined;
};

/** The gap between the rows of a focused demo (mm). */
const FOCUSED_ROW_GAP = 6000;

/**
 * The demo's walls and openings. Without `only` it is the full catalog on
 * four walls of at least 44 m, each as long as its row needs (catalogDemoLayout). With `only`, just those ids, each at its
 * nominal and stretched size: only the rows that hold an entry get a wall,
 * packed 6 m apart, each wall as long as its openings need (at least one
 * pitch). `missing` lists the ids of `only` the catalog does not have.
 */
export const catalogDemoPlan = (
  defs: OpeningTypeDefinition[] = catalogSource(),
  only?: string[],
): { defs: OpeningTypeDefinition[]; walls: { row: 0 | 1 | 2 | 3; y: number; length: number }[]; entries: CatalogDemoEntry[]; missing: string[] } => {
  if (!only) {
    const entries = catalogDemoLayout(defs);
    return {
      defs,
      // Each row as long as its entries need (2200 + PITCH * count), and at least the standard length.
      walls: ROWS.map((r) => ({
        row: r.row,
        y: r.y,
        length: Math.max(CATALOG_DEMO_WALL_LENGTH, 2200 + PITCH * entries.filter((e) => e.row === r.row).length),
      })),
      entries,
      missing: [],
    };
  }
  const want = new Set(only);
  const picked = defs.filter((d) => want.has(d.id));
  const missing = [...want].filter((id) => !picked.some((d) => d.id === id));
  const loose = catalogDemoLayout(picked);
  const rows = ROWS.filter((r) => loose.some((e) => e.row === r.row));
  const yOf = new Map(rows.map((r, i) => [r.row, i * FOCUSED_ROW_GAP]));
  const entries = loose.map((e) => ({ ...e, y: yOf.get(e.row)! }));
  const walls = rows.map((r) => ({
    row: r.row,
    y: yOf.get(r.row)!,
    length: Math.max(PITCH, ...entries.filter((e) => e.row === r.row).map((e) => e.x + PITCH / 2)),
  }));
  return { defs: picked, walls, entries, missing };
};

/** The hosted Space built from a definition (matched by catalog id and kind), if any. */
const existingSpace = (get: StoreGet, def: OpeningTypeDefinition): Id | undefined =>
  Object.values(get().spaces).find((sp) => sp.object?.catalog?.id === def.id && sp.object?.host === def.kind)?.id;

/** The Type select value of a catalog entry ('catalog:<id>'); project types use their Space id. */
export const CATALOG_OPTION_PREFIX = 'catalog:';
/** The Type select value of an "Update from catalog" entry ('catalog-update:<space id>'). */
export const CATALOG_UPDATE_PREFIX = 'catalog-update:';

/** The catalog id of a Type select value, or null for a project type. */
export const catalogIdOfOption = (value: string): string | null =>
  value.startsWith(CATALOG_OPTION_PREFIX) ? value.slice(CATALOG_OPTION_PREFIX.length) : null;

/** The project type Space an "Update from catalog" value names, or null. */
export const catalogUpdateOfOption = (value: string): Id | null =>
  value.startsWith(CATALOG_UPDATE_PREFIX) ? value.slice(CATALOG_UPDATE_PREFIX.length) : null;

/**
 * The Type select's "Catalog" group for `kind`: every catalog type of that kind
 * the project does not hold yet (matched by catalog id, as adding does), then
 * an "Update ... from catalog" entry for each project type whose catalog
 * definition has changed since it was built.
 */
export const catalogTypeOptions = (
  spaces: AppState['spaces'],
  kind: OpeningKind,
  defs: OpeningTypeDefinition[] = catalogSource(),
): { id: string; name: string }[] => {
  const held = Object.values(spaces).filter((sp) => sp.object?.host === kind && sp.object.catalog);
  const have = new Set(held.map((sp) => sp.object!.catalog!.id));
  const add = defs.filter((d) => d.kind === kind && !have.has(d.id)).map((d) => ({ id: `${CATALOG_OPTION_PREFIX}${d.id}`, name: d.name }));
  const update = held
    .filter((sp) => {
      const def = defs.find((d) => d.id === sp.object!.catalog!.id && d.kind === kind);
      return def && definitionRevision(def) !== sp.object!.catalog!.rev;
    })
    .map((sp) => ({ id: `${CATALOG_UPDATE_PREFIX}${sp.id}`, name: `Update ${sp.name} from catalog` }));
  return [...add, ...update];
};

/**
 * What a Space built from `def` states about itself: its K2 category
 * ('opening', the door, window and skylight kit's), operation, size range and
 * catalog origin.
 */
const catalogObjectFields = (def: OpeningTypeDefinition) => ({
  category: 'opening' as const,
  ...(def.operation ? { operation: def.operation } : {}),
  ...(def.range ? { range: def.range } : {}),
  catalog: { id: def.id, rev: definitionRevision(def) },
});

/** Write `def`'s operation, range and catalog origin onto Space `spaceId` (the snapshots carry them). */
const stateOrigin = (get: StoreGet, set: StoreSet, spaceId: Id, def: OpeningTypeDefinition): void => {
  const sp = get().spaces[spaceId];
  const { operation: _op, range: _range, catalog: _catalog, ...rest } = sp.object ?? {};
  set({ spaces: { ...get().spaces, [spaceId]: { ...sp, object: { ...rest, ...catalogObjectFields(def) } } } });
};

/**
 * Move one opening's overrides from the variables of `from` to the
 * same-named variables of `to` (a rebuilt type has new variable ids);
 * an override whose variable is gone is dropped.
 */
const remapOverrides = (o: WallOpening, from: OpeningObjectType | undefined, to: OpeningObjectType): void => {
  if (!o.values) return;
  const nameOf = new Map(Object.values(Object.values(from?.def.groups ?? {})[0]?.variables ?? {}).map((v) => [v.id, v.name]));
  const idOf = new Map(openingTypeEditableVariables(to).map((v) => [v.name, v.id]));
  const next: Record<Id, number> = {};
  for (const [id, value] of Object.entries(o.values)) {
    const nid = idOf.get(nameOf.get(id) ?? '');
    if (nid) next[nid] = value;
  }
  if (Object.keys(next).length) o.values = next;
  else delete o.values;
};

/** Build one definition as a new hosted Space (leaves that Space active). */
const buildType = (get: StoreGet, set: StoreSet, commit: Commit, def: OpeningTypeDefinition): Id => {
  const spaceId = get().addOpeningObjectSpace(def.kind);
  get().renameSpace(spaceId, def.name);
  // The type states its operation, sizes and origin; its snapshots carry them to every opening.
  stateOrigin(get, set, spaceId, def);
  let error: Error | null = null;
  commit((m) => {
    // On a copy, so a failure leaves the new editor as it was.
    const next = cloneData(m);
    try {
      buildOpeningTypeInModel(next, def);
      return next;
    } catch (e) {
      error = e as Error;
      return m;
    }
  }, 'opening.catalog.type');
  if (error) throw error;
  return spaceId;
};

export const createOpeningCatalogSlice: StoreSlice<OpeningCatalogSlice> = (set, get, commit) => {
  /** Add each definition not yet present, then return to the Space in hand. */
  const addAll = (defs: OpeningTypeDefinition[]): Record<string, Id> | null => {
    // A slider or scrub preview lands first (stage 11): new type Spaces park the model outside commit.
    endGesture(null, { close: true });
    get().ensureHostActive();
    const home = get().activeSpaceId;
    const out: Record<string, Id> = {};
    const built: Record<string, Id> = {};
    try {
      for (const def of defs) {
        const had = existingSpace(get, def);
        out[def.id] = had ?? (built[def.id] = buildType(get, set, commit, def));
      }
    } catch (e) {
      if (get().activeSpaceId !== home) get().switchSpace(home);
      get().setNotice(`Door and window catalog stopped: ${(e as Error).message}`);
      return null;
    }
    if (get().activeSpaceId !== home) get().switchSpace(home);
    repointOrphans(built);
    return out;
  };

  /**
   * Openings still drawing from the snapshot of a deleted type Space built
   * from one of these catalog ids move to the type just built from it
   * (overrides carried by variable name), so a re-added type is one type.
   */
  const repointOrphans = (built: Record<string, Id>): void => {
    const { model, spaces } = get();
    const stale = Object.values(model.openings ?? {}).filter((o) => {
      const snap = o.typeId ? model.openingTypes?.[o.typeId] : undefined;
      return snap?.catalog && !spaces[o.typeId!] && built[snap.catalog.id];
    });
    if (stale.length === 0) return;
    commit((m) => {
      const left = new Set(stale.map((o) => o.typeId!));
      for (const { id } of stale) {
        const o = m.openings![id];
        const old = m.openingTypes?.[o.typeId!];
        stampOpeningType(get(), m, id, built[old!.catalog!.id], old);
        const now = m.openingTypes?.[o.typeId!];
        if (now && now !== old) remapOverrides(o, old, now);
      }
      pruneOpeningTypes(m);
      // The new type has the links now; the old one has no Space to be placed from.
      for (const id of left) if (!m.openingTypes?.[id]) forgetTypeLinks(m, id);
      return m;
    }, 'opening.catalog.repoint');
  };

  return {
    addOpeningTypeFromDefinition: (def) => addAll([def])?.[def.id] ?? null,

    addCatalogType: (id) => {
      const def = catalogSource().find((d) => d.id === id);
      if (!def) {
        get().setNotice(`No catalog door or window "${id}".`);
        return null;
      }
      return addAll([def])?.[id] ?? null;
    },

    addAllCatalogTypes: () => addAll(catalogSource()) ?? {},

    adoptCatalogType: (catalogId, openingId, opts) => {
      const def = catalogSource().find((d) => d.id === catalogId);
      if (!def) {
        get().setNotice(`No catalog door or window "${catalogId}".`);
        return null;
      }
      // A slider or scrub preview lands first (stage 11): this may step the model outside commit.
      endGesture(null, { close: true });
      get().ensureHostActive();
      const had = existingSpace(get, def);
      // Building the type opens its editor and comes back, and each Space switch
      // wipes the selection, the armed tool, the storey and the views in hand:
      // put them back so the card the pick came from stays as it was.
      const context = had ? null : (Object.fromEntries(Object.keys(clearedTransient()).map((k) => [k, get()[k as keyof AppState]])) as Partial<AppState>);
      const home = get().activeSpaceId;
      const spaceId = had ?? addAll([def])?.[def.id];
      if (context && get().activeSpaceId === home) set(context);
      if (!spaceId) return null;
      const before = get().model;
      if (openingId) {
        get().setOpeningType(openingId, spaceId);
        if (get().model.openings?.[openingId] && get().model.openings![openingId].typeId !== spaceId)
          get().setNotice(`${get().spaces[spaceId]?.name ?? 'The catalog type'} could not be assigned to this opening.`);
      }
      if (had) return spaceId;
      // The caller files the new Space under the model step it commits next.
      if (opts?.fileLater) return spaceId;
      // A new Space lives outside the model: file it under the model step this
      // took (the assignment, or an identical copy when nothing was assigned),
      // so one Undo takes back the assignment and the new type together.
      const s = get();
      if (s.model === before) {
        set({ model: { ...before }, history: { past: [...s.history.past, before].slice(-MAX_HISTORY), future: [] } });
      }
      fileItemCreation(before, spaceId);
      return spaceId;
    },

    setToolOpeningType: (kind, spaceId) => {
      get().setToolDefaults('openingType', { [kind]: spaceId });
      const ref = spaceId ? get().spaces[spaceId]?.object?.catalog : undefined;
      const def = ref ? catalogSource().find((d) => d.id === ref.id && d.kind === kind) : undefined;
      if (!def) return;
      const { width, height, sill } = fitSize(def, def.nominal.width, def.nominal.height);
      get().setToolDefaults(kind, { width, headHeight: sill + height, ...(kind === 'window' ? { sillHeight: sill } : {}) });
      // A door waiting for its second click has the old size: it is placed again.
      const tool = get().openingTool;
      if (tool?.kind === kind && tool.pending) get().cancelOpeningTool(true);
    },

    updateCatalogType: (spaceId) => {
      const sp = get().spaces[spaceId];
      const ref = sp?.object?.catalog;
      const def = ref ? catalogSource().find((d) => d.id === ref.id) : undefined;
      if (!sp || !ref || !def || sp.object?.host !== def.kind) {
        get().setNotice(ref ? `The catalog no longer has "${ref.id}".` : `${sp?.name ?? 'This type'} was not built from the catalog.`);
        return false;
      }
      get().ensureHostActive();
      const home = get().activeSpaceId;
      // As in adopting: the Space switches wipe the selection and the tool in hand; put them back.
      const context = Object.fromEntries(Object.keys(clearedTransient()).map((k) => [k, get()[k as keyof AppState]])) as Partial<AppState>;
      const old = get().model.openingTypes?.[spaceId];
      get().switchSpace(spaceId);
      let error: Error | null = null;
      commit((m) => {
        // A fresh editor (what a new type Space starts from) with the definition built into it.
        const fresh: SceneModel = { ...emptyModel(), parameters: m.parameters, textStyles: m.textStyles };
        ensureHostVariables(fresh, def.kind);
        try {
          buildOpeningTypeInModel(fresh, def);
          return fresh;
        } catch (e) {
          error = e as Error;
          return m;
        }
      }, 'opening.catalog.update');
      if (!error) stateOrigin(get, set, spaceId, def);
      get().switchSpace(home); // syncs the snapshots of every type an opening references
      if (get().activeSpaceId === home) set(context);
      if (error) {
        get().setNotice(`Updating ${sp.name} from the catalog failed: ${(error as Error).message}`);
        return false;
      }
      // Fresh variable ids: carry each opening's overrides over by name.
      const now = get().model.openingTypes?.[spaceId];
      if (now && old && now !== old && Object.values(get().model.openings ?? {}).some((o) => o.typeId === spaceId && o.values)) {
        commit((m) => {
          for (const o of Object.values(m.openings ?? {})) if (o.typeId === spaceId) remapOverrides(o, old, now);
          return m;
        }, 'opening.catalog.update');
      }
      return true;
    },

    insertCatalogDemo: (only) => {
      get().ensureHostActive();
      if (Object.values(get().model.walls).some(isCatalogDemoWall)) {
        get().setNotice('The door and window catalog demo is already in the model.');
        return null;
      }
      const plan = catalogDemoPlan(catalogSource(), only);
      if (plan.missing.length) get().setNotice(`Not in the door and window catalog: ${plan.missing.join(', ')}.`);
      if (plan.entries.length === 0) return null;
      const spaces = addAll(plan.defs);
      if (!spaces) return null;
      const layout = plan.entries;
      const levelId = get().activeLevelId;
      let first: Id | null = null;
      const refused: string[] = [];
      commit((m) => {
        refused.length = 0; // the transform may run twice (store.ts runCommitTransform)
        first = null;
        const walls = new Map<number, Id>();
        for (const r of plan.walls) {
          const wid = createWall(
            m,
            [
              [0, r.y],
              [r.length, r.y],
            ],
            `${CATALOG_DEMO_WALL} ${r.row + 1}`,
            { thickness: CATALOG_DEMO_WALL_THICKNESS, ...(m.levels[levelId] ? { levelId } : {}) },
          );
          m.walls[wid].height = CATALOG_DEMO_WALL_HEIGHT;
          walls.set(r.row, wid);
          first ??= wid;
        }
        for (const e of layout) {
          const oid = createOpening(m, {
            wallId: walls.get(e.row)!,
            segIndex: 0,
            distance: e.x - e.width / 2,
            width: e.width,
            kind: e.kind,
            ...(e.sill > 0 || e.kind === 'window' ? { sillHeight: e.sill } : {}),
            headHeight: e.sill + e.height,
          });
          if (oid) stampOpeningType(get(), m, oid, spaces[e.id]);
          else refused.push(`${e.id} (${e.width} x ${e.height})`);
        }
        return m;
      }, 'opening.catalog.demo');
      if (refused.length) get().setNotice(`The catalog demo could not place: ${refused.join(', ')}.`);
      return first;
    },
  };
};
