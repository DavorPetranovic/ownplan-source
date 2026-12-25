/**
 * The catalog step of the stress projects (PLAT-STRESS): door and window
 * types and catalog objects for the core generator (core/stress/generate.ts),
 * which must not import src/state. Everything here is pure over a
 * SceneModel; no store is created.
 *
 * Each catalog type is built the way the store builds one (an object editor
 * model with the kit definition built into it, then the commit pipeline), but
 * the editor stays a plain model in this module instead of becoming a Space:
 * - a door or window type is stamped onto its openings through the store's
 *   own `stampOpeningType`, so the host model carries the same type snapshot
 *   (`model.openingTypes`) the Door and Window tools write;
 * - a catalog object is placed through the store's own `buildObjectInstance`,
 *   so the host model carries the same sealed group the Object tool writes.
 * The saved model therefore holds no type Spaces: openings draw from their
 * snapshots and objects from their groups, as they do after their type Space
 * is deleted.
 */
import { emptyModel, LEVEL_0_ID, makeId, type Group, type Id, type SceneModel, type Space, type SpaceObject } from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import {
  generateStressModel,
  settleStressModel,
  type StressCatalog,
  type StressObjectRole,
  type StressOpeningRole,
  type StressProgress,
  type StressSize,
} from '@core/stress/generate';
import { catalogDefinitions } from '../slices/openingCatalog';
import { objectCatalogDefinitions } from '../slices/objectCatalog';
import { buildOpeningTypeInModel, definitionRevision, fitSize, type OpeningTypeDefinition } from '../slices/openingCatalog/kit';
import { buildObjectTypeInModel, objectTypeSpaceFields, type ObjectTypeDefinition } from '../slices/objectCatalog/kit';
import { ensureHostVariables, stampOpeningType } from '../slices/openingTypes';
import { buildObjectInstance, collectObjectDefinition, objectTypeFields, type ObjectDefinition } from '../slices/objectSpace';

/** Catalog ids per role, in the order variants cycle through them (ids the catalog lacks are skipped). */
const OPENING_IDS: Record<StressOpeningRole, string[]> = {
  entry: ['door-entry-sidelights-transom', 'door-six-panel'],
  interior: ['door-flush-grooved', 'door-half-glazed-9-lite', 'door-six-panel', 'door-ledged-braced', 'door-louvre'],
  patio: ['door-sliding-patio', 'door-french-pair'],
  window: [
    'window-sliding-two-panel',
    'window-casement-pair-open',
    'window-awning-over-fixed',
    'window-twin-double-hung',
    'window-timber-two-light-bars',
    'window-sash-six-over-six',
  ],
};

const OBJECT_IDS: Record<StressObjectRole, string[]> = {
  sofa: ['furniture-sofa-3-seat'],
  dining: ['furniture-dining-table-6'],
  bed: ['furniture-bed-queen'],
  'kitchen-sink': ['fixture-kitchen-sink'],
  cooktop: ['fitting-cooktop'],
  fridge: ['fitting-fridge-recess'],
  basin: ['fixture-basin'],
  wc: ['fixture-wc'],
  shower: ['fixture-shower-base'],
  bath: ['fixture-bath'],
  tree: ['landscape-tree-proposed-3m', 'landscape-tree-proposed-5m', 'landscape-tree-retain-8m', 'landscape-tree-proposed-8m'],
  shrub: ['landscape-shrub-1m', 'landscape-shrub-2m'],
};

/** The id of the (never saved) type Space a catalog entry stands in for. */
const typeSpaceId = (kind: 'opening' | 'object', catalogId: string): Id => `stress-${kind}-${catalogId}`;

interface BuiltOpeningType {
  def: OpeningTypeDefinition;
  space: Space;
  editor: SceneModel;
}

interface BuiltObjectType {
  def: ObjectTypeDefinition;
  spaceId: Id;
  object: SpaceObject;
  editor: SceneModel;
  od: ObjectDefinition;
}

/**
 * A {@link StressCatalog} over the registered door, window and object
 * catalogs. Types are built on first use; call it inside the generator run
 * (as {@link generateStressProject} does) so their ids are seeded too.
 */
export const createStressCatalog = (): StressCatalog => {
  const openingDefs = new Map(catalogDefinitions().map((d) => [d.id, d]));
  const objectDefs = new Map(objectCatalogDefinitions().map((d) => [d.id, d]));
  const openingTypes = new Map<string, BuiltOpeningType>();
  const objectTypes = new Map<string, BuiltObjectType>();

  const openingDef = (role: StressOpeningRole, variant: number): OpeningTypeDefinition | null => {
    const ids = OPENING_IDS[role].filter((id) => openingDefs.has(id));
    return ids.length ? openingDefs.get(ids[variant % ids.length])! : null;
  };
  const objectDef = (role: StressObjectRole, variant: number): ObjectTypeDefinition | null => {
    const ids = OBJECT_IDS[role].filter((id) => objectDefs.has(id));
    return ids.length ? objectDefs.get(ids[variant % ids.length])! : null;
  };

  const openingType = (def: OpeningTypeDefinition): BuiltOpeningType => {
    const had = openingTypes.get(def.id);
    if (had) return had;
    // As the store's addOpeningObjectSpace + buildType: host variables, then the kit build, then the commit pipeline.
    let editor = emptyModel();
    ensureHostVariables(editor, def.kind);
    buildOpeningTypeInModel(editor, def);
    editor = settleStressModel(editor);
    const id = typeSpaceId('opening', def.id);
    const space: Space = {
      id,
      name: def.name,
      kind: '2d3d',
      object: {
        host: def.kind,
        category: 'opening',
        ...(def.operation ? { operation: def.operation } : {}),
        ...(def.range ? { range: def.range } : {}),
        catalog: { id: def.id, rev: definitionRevision(def) },
      } as SpaceObject,
    };
    const built = { def, space, editor };
    openingTypes.set(def.id, built);
    return built;
  };

  const objectType = (def: ObjectTypeDefinition): BuiltObjectType | null => {
    const had = objectTypes.get(def.id);
    if (had) return had;
    let editor = emptyModel();
    buildObjectTypeInModel(editor, def);
    editor = settleStressModel(editor);
    const od = collectObjectDefinition(editor, def.name);
    if (!od) return null;
    const built = { def, spaceId: typeSpaceId('object', def.id), object: objectTypeSpaceFields(def) as SpaceObject, editor, od };
    objectTypes.set(def.id, built);
    return built;
  };

  return {
    fitOpening: (role, variant, want) => {
      const def = openingDef(role, variant);
      return def ? fitSize(def, want.width, want.height) : null;
    },

    stampOpening: (m, openingId, role, variant) => {
      const def = openingDef(role, variant);
      if (!def) return;
      const t = openingType(def);
      // The store's own stamp, over a store-shaped view holding just this type's Space.
      stampOpeningType(
        {
          spaces: { [t.space.id]: t.space },
          activeSpaceId: '',
          model: m,
          inactiveSpaceData: { [t.space.id]: { model: t.editor, history: { past: [], future: [] } } },
        },
        m,
        openingId,
        t.space.id,
      );
    },

    objectSize: (role, variant) => {
      const def = objectDef(role, variant);
      return def ? { width: def.nominal.width, depth: def.nominal.depth } : null;
    },

    placeObject: (m: SceneModel, role, variant, at: Vec2, rotation: number, levelId: Id) => {
      const def = objectDef(role, variant);
      const t = def ? objectType(def) : null;
      if (!t) return null;
      // As the store's placeObject + placeCatalogObject: mint the instance, then the group at its drop point.
      const gid = makeId('group');
      const { defId, variables } = buildObjectInstance(m, t.editor, t.od, gid, {});
      const g: Group = {
        id: gid,
        name: t.def.name,
        transform: { position: [at[0], at[1]], rotation },
        ...(m.levels[levelId] && levelId !== LEVEL_0_ID ? { levelId } : {}),
        defId,
        ...(variables ? { variables } : {}),
        source: { spaceId: t.spaceId, rev: t.od.hash },
        ...objectTypeFields(t.object),
      };
      m.groups[gid] = g;
      return gid;
    },
  };
};

/**
 * The stress project of `size` with catalog doors, windows and objects (see
 * core/stress/generate.ts). `extra` adds the stage 17 imported-model hook
 * and its size hook (a caller can supply models from a large imported model library).
 */
export const generateStressProject = (
  size: StressSize,
  seed = 1,
  onProgress?: StressProgress,
  extra?: Pick<StressCatalog, 'placeImported' | 'importedSize'>,
): SceneModel =>
  // The catalog builds each type on first use, inside the generator's seeded id scope.
  generateStressModel(size, seed, { ...createStressCatalog(), ...extra }, onProgress);
